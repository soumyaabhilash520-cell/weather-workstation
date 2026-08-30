import { createClient } from 'npm:@supabase/supabase-js@2.99.1';

type IncomingReading = {
  station_id: number;
  observed_at: string;
  temperature_c: number;
  humidity_pct?: number | null;
  wind_speed_kmh?: number | null;
  pressure_hpa?: number | null;
  rainfall_mm?: number | null;
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

function getRuntimeKey(currentName: string, legacyName: string): string | undefined {
  const current = Deno.env.get(currentName);
  if (current) {
    try {
      const keys = JSON.parse(current) as Record<string, string>;
      return keys.default || Object.values(keys)[0];
    } catch { /* fall through to legacy environment variable */ }
  }
  return Deno.env.get(legacyName);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validateReading(reading: IncomingReading): string | null {
  if (!Number.isSafeInteger(reading.station_id) || reading.station_id < 1) return 'station_id must be a positive integer.';
  if (!reading.observed_at || Number.isNaN(new Date(reading.observed_at).getTime())) return 'observed_at must be a valid ISO timestamp.';
  if (!isFiniteNumber(reading.temperature_c) || reading.temperature_c < -90 || reading.temperature_c > 70) return 'temperature_c must be between -90 and 70.';
  if (reading.humidity_pct !== null && reading.humidity_pct !== undefined && (!isFiniteNumber(reading.humidity_pct) || reading.humidity_pct < 0 || reading.humidity_pct > 100)) return 'humidity_pct must be between 0 and 100.';
  if (reading.wind_speed_kmh !== null && reading.wind_speed_kmh !== undefined && (!isFiniteNumber(reading.wind_speed_kmh) || reading.wind_speed_kmh < 0 || reading.wind_speed_kmh > 450)) return 'wind_speed_kmh must be between 0 and 450.';
  return null;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

  const authorization = request.headers.get('Authorization');
  if (!authorization) return json({ error: 'Sign in is required.' }, 401);

  const url = Deno.env.get('SUPABASE_URL');
  const publishableKey = getRuntimeKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY');
  const serviceRoleKey = getRuntimeKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !publishableKey || !serviceRoleKey) return json({ error: 'Function secrets are not configured.' }, 500);

  const userClient = createClient(url, publishableKey, { global: { headers: { Authorization: authorization } } });
  const { data: { user }, error: userError } = await userClient.auth.getUser();
  if (userError || !user) return json({ error: 'Your sign-in session is invalid.' }, 401);

  let body: { readings?: IncomingReading[] };
  try { body = await request.json(); } catch { return json({ error: 'Request body must be JSON.' }, 400); }
  const readings = body.readings;
  if (!Array.isArray(readings) || readings.length === 0 || readings.length > 500) return json({ error: 'Send between 1 and 500 readings per request.' }, 400);
  for (const reading of readings) { const validationError = validateReading(reading); if (validationError) return json({ error: validationError }, 400); }

  // This RLS-protected query verifies that the signed-in user owns every target station.
  const stationIds = [...new Set(readings.map((reading) => reading.station_id))];
  const { data: ownedStations, error: ownershipError } = await userClient.from('stations').select('id').in('id', stationIds);
  if (ownershipError || (ownedStations?.length || 0) !== stationIds.length) return json({ error: 'You can only ingest readings for stations you own.' }, 403);

  const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false } });
  const rows = readings.map((reading) => ({ ...reading, observed_at: new Date(reading.observed_at).toISOString(), raw_payload: reading }));
  const { data: inserted, error: insertError } = await admin.from('weather_readings').upsert(rows, { onConflict: 'station_id,observed_at', ignoreDuplicates: true }).select('id, station_id, temperature_c, observed_at');
  if (insertError) return json({ error: insertError.message }, 500);

  // Baseline detection: compare each new temperature to the previous 24 readings
  // from the same station. Production ML workers can write to the same table.
  const anomalies = [];
  for (const reading of inserted || []) {
    const { data: history } = await admin.from('weather_readings').select('temperature_c').eq('station_id', reading.station_id).lt('observed_at', reading.observed_at).order('observed_at', { ascending: false }).limit(24);
    if (!history || history.length < 8) continue;
    const values = history.map((item) => Number(item.temperature_c));
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const deviation = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
    const zScore = deviation ? Math.abs((Number(reading.temperature_c) - mean) / deviation) : 0;
    if (zScore >= 3) {
      anomalies.push({
        station_id: reading.station_id,
        reading_id: reading.id,
        anomaly_type: Number(reading.temperature_c) > mean ? 'temperature_spike' : 'temperature_drift',
        severity: zScore >= 4 ? 4 : 3,
        confidence_score: Math.min(0.999, Number((0.75 + Math.min(zScore, 5) * 0.045).toFixed(3))),
        expected_value: Number(mean.toFixed(3)), actual_value: Number(reading.temperature_c),
        explanation: `Temperature deviated ${zScore.toFixed(1)} standard deviations from the preceding 24-reading baseline.`,
        model_version: 'baseline-zscore-v1',
      });
    }
  }
  if (anomalies.length) {
    const { error: anomalyError } = await admin.from('anomaly_detections').upsert(anomalies, { onConflict: 'reading_id,anomaly_type', ignoreDuplicates: true });
    if (anomalyError) return json({ error: anomalyError.message }, 500);
  }
  return json({ stored: inserted?.length || 0, anomalies_created: anomalies.length });
});
