# Weather Station

A Supabase-backed dashboard for automatic weather stations (AWS). Station metadata, weather observations, anomaly detections, alert delivery records, and user sessions are persisted in Supabase—there is no application database or browser-local data store.

## What is included

- Secure passwordless sign-in with Supabase Auth
- Row-level-security protected stations, readings, anomalies, and alert deliveries
- A PostgreSQL schema optimized for station/time-series dashboard queries
- `ingest-reading` and `acknowledge-anomaly` Supabase Edge Functions. They validate data and authorization server-side before writing readings or changing anomaly state.
- A responsive operations dashboard for adding stations, logging readings, and acknowledging detected anomalies

## Create the Supabase project

1. Create a Supabase cloud project named **Weather Station**.
2. In its SQL Editor, run [`supabase/schema.sql`](supabase/schema.sql).
3. Deploy [`supabase/functions/ingest-reading/index.ts`](supabase/functions/ingest-reading/index.ts) as the `ingest-reading` Edge Function and [`supabase/functions/acknowledge-anomaly/index.ts`](supabase/functions/acknowledge-anomaly/index.ts) as the `acknowledge-anomaly` Edge Function.
4. Fill in `config.js` (or copy `config.example.js` over it) with the project URL and **publishable** key from the project’s API settings. `config.js` is ignored by Git.
5. Serve this directory with any static HTTP server and open `index.html`.

### Important security boundaries

- The browser only uses a publishable/anon key. Never place a `service_role` key in `config.js`.
- The Edge Function uses the server-side service role key that Supabase provides in its runtime; it is not sent to the browser.
- Every exposed database table has RLS enabled. `anon` receives no data privileges and authenticated users can only access rows belonging to stations they own.
- Observations are immutable from the browser. They are written through the Edge Function after it checks station ownership.

## Ingestion payload

The Edge Function accepts up to 500 readings per call:

```json
{
  "readings": [
    {
      "station_id": 1,
      "observed_at": "2026-08-30T06:00:00Z",
      "temperature_c": 25.4,
      "humidity_pct": 73.1,
      "wind_speed_kmh": 10.5,
      "pressure_hpa": 1009.6,
      "rainfall_mm": 0
    }
  ]
}
```

Send an authenticated bearer token with the request. The function calculates a transparent baseline z-score for temperature once a station has at least eight prior observations; it stores any flagged event in `anomaly_detections`.
