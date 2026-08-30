import { createClient } from 'npm:@supabase/supabase-js@2.99.1';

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
    } catch { /* legacy variable is used below */ }
  }
  return Deno.env.get(legacyName);
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const authorization = request.headers.get('Authorization');
  if (!authorization) return json({ error: 'Sign in is required.' }, 401);

  const url = Deno.env.get('SUPABASE_URL');
  const publishableKey = getRuntimeKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY');
  const secretKey = getRuntimeKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !publishableKey || !secretKey) return json({ error: 'Function secrets are not configured.' }, 500);

  let body: { anomaly_id?: number };
  try { body = await request.json(); } catch { return json({ error: 'Request body must be JSON.' }, 400); }
  if (!Number.isSafeInteger(body.anomaly_id) || body.anomaly_id < 1) return json({ error: 'anomaly_id must be a positive integer.' }, 400);

  const userClient = createClient(url, publishableKey, { global: { headers: { Authorization: authorization } } });
  const { data: { user }, error: userError } = await userClient.auth.getUser();
  if (userError || !user) return json({ error: 'Your sign-in session is invalid.' }, 401);

  // A read through RLS proves the caller owns the station behind this anomaly.
  const { data: anomaly, error: accessError } = await userClient.from('anomaly_detections').select('id, status').eq('id', body.anomaly_id).maybeSingle();
  if (accessError || !anomaly) return json({ error: 'Anomaly not found.' }, 404);
  if (anomaly.status !== 'open') return json({ acknowledged: false, status: anomaly.status });

  const admin = createClient(url, secretKey, { auth: { persistSession: false } });
  const { error: updateError } = await admin.from('anomaly_detections').update({ status: 'acknowledged', acknowledged_by: user.id, acknowledged_at: new Date().toISOString() }).eq('id', anomaly.id);
  if (updateError) return json({ error: updateError.message }, 500);
  return json({ acknowledged: true });
});
