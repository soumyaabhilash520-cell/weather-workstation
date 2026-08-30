-- Weather Station: Supabase database schema
-- Apply in the Supabase SQL Editor after creating the cloud project.
-- This schema keeps all application data in Supabase PostgreSQL and enables RLS
-- on every exposed table. It intentionally grants no access to anon users.

create type public.station_status as enum ('active', 'maintenance', 'offline');
create type public.anomaly_type as enum (
  'temperature_spike',
  'temperature_drift',
  'humidity_spike',
  'pressure_jump',
  'wind_outlier',
  'sensor_silence',
  'battery_low'
);
create type public.anomaly_status as enum ('open', 'acknowledged', 'resolved', 'false_positive');
create type public.alert_channel as enum ('dashboard', 'email', 'webhook');
create type public.alert_status as enum ('pending', 'delivered', 'failed');

create table public.stations (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  station_code text not null check (station_code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$'),
  display_name text not null check (char_length(display_name) between 1 and 120),
  latitude numeric(8, 5) check (latitude between -90 and 90),
  longitude numeric(8, 5) check (longitude between -180 and 180),
  elevation_m numeric(7, 1) check (elevation_m between -500 and 10000),
  timezone text not null default 'UTC' check (char_length(timezone) between 1 and 64),
  status public.station_status not null default 'active',
  created_at timestamptz not null default now(),
  unique (owner_id, station_code)
);

create table public.weather_readings (
  id bigint generated always as identity primary key,
  station_id bigint not null references public.stations(id) on delete cascade,
  observed_at timestamptz not null,
  received_at timestamptz not null default now(),
  temperature_c numeric(5, 2) not null check (temperature_c between -90 and 70),
  humidity_pct numeric(5, 2) check (humidity_pct between 0 and 100),
  wind_speed_kmh numeric(6, 2) check (wind_speed_kmh >= 0 and wind_speed_kmh <= 450),
  wind_direction_deg numeric(5, 2) check (wind_direction_deg between 0 and 360),
  pressure_hpa numeric(7, 2) check (pressure_hpa between 300 and 1200),
  rainfall_mm numeric(8, 2) check (rainfall_mm >= 0),
  solar_radiation_wm2 numeric(8, 2) check (solar_radiation_wm2 >= 0),
  battery_voltage numeric(5, 2) check (battery_voltage > 0 and battery_voltage <= 60),
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (station_id, observed_at)
);

create table public.anomaly_detections (
  id bigint generated always as identity primary key,
  station_id bigint not null references public.stations(id) on delete cascade,
  reading_id bigint not null references public.weather_readings(id) on delete cascade,
  anomaly_type public.anomaly_type not null,
  severity smallint not null check (severity between 1 and 4),
  confidence_score numeric(4, 3) not null check (confidence_score between 0 and 1),
  expected_value numeric(10, 3),
  actual_value numeric(10, 3),
  explanation text not null check (char_length(explanation) between 1 and 1000),
  model_version text not null check (char_length(model_version) between 1 and 64),
  status public.anomaly_status not null default 'open',
  acknowledged_by uuid references auth.users(id) on delete set null,
  acknowledged_at timestamptz,
  resolution_note text check (resolution_note is null or char_length(resolution_note) <= 1000),
  detected_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (reading_id, anomaly_type),
  check ((acknowledged_by is null) = (acknowledged_at is null))
);

create table public.alert_deliveries (
  id bigint generated always as identity primary key,
  station_id bigint not null references public.stations(id) on delete cascade,
  anomaly_id bigint references public.anomaly_detections(id) on delete set null,
  channel public.alert_channel not null default 'dashboard',
  delivery_status public.alert_status not null default 'pending',
  destination text,
  provider_message_id text,
  attempt_count smallint not null default 0 check (attempt_count >= 0 and attempt_count <= 20),
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz not null default now()
);

-- Index every foreign key and match the dashboard’s station/time filters.
create index stations_owner_id_idx on public.stations (owner_id);
create index weather_readings_station_observed_at_idx on public.weather_readings (station_id, observed_at desc);
create index weather_readings_observed_at_idx on public.weather_readings (observed_at desc);
create index anomaly_detections_station_detected_at_idx on public.anomaly_detections (station_id, detected_at desc);
create index anomaly_detections_open_station_detected_at_idx on public.anomaly_detections (station_id, detected_at desc)
  where status in ('open', 'acknowledged');
create index anomaly_detections_acknowledged_by_idx on public.anomaly_detections (acknowledged_by)
  where acknowledged_by is not null;
create index alert_deliveries_station_created_at_idx on public.alert_deliveries (station_id, created_at desc);
create index alert_deliveries_anomaly_id_idx on public.alert_deliveries (anomaly_id)
  where anomaly_id is not null;

-- Expose only the minimum application operations through the Data API.
revoke all on table public.stations, public.weather_readings, public.anomaly_detections, public.alert_deliveries from anon;
revoke all on table public.stations, public.weather_readings, public.anomaly_detections, public.alert_deliveries from authenticated;
grant select, insert, update, delete on public.stations to authenticated;
grant select on public.weather_readings to authenticated;
grant select on public.anomaly_detections to authenticated;
grant select on public.alert_deliveries to authenticated;
grant usage on all sequences in schema public to authenticated;

alter table public.stations enable row level security;
alter table public.weather_readings enable row level security;
alter table public.anomaly_detections enable row level security;
alter table public.alert_deliveries enable row level security;

create policy "Owners can view their stations"
  on public.stations for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "Owners can add their stations"
  on public.stations for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "Owners can update their stations"
  on public.stations for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
create policy "Owners can delete their stations"
  on public.stations for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy "Owners can view station readings"
  on public.weather_readings for select to authenticated
  using (exists (
    select 1 from public.stations
    where stations.id = weather_readings.station_id
      and stations.owner_id = (select auth.uid())
  ));

create policy "Owners can view anomaly detections"
  on public.anomaly_detections for select to authenticated
  using (exists (
    select 1 from public.stations
    where stations.id = anomaly_detections.station_id
      and stations.owner_id = (select auth.uid())
  ));
create policy "Owners can view alert deliveries"
  on public.alert_deliveries for select to authenticated
  using (exists (
    select 1 from public.stations
    where stations.id = alert_deliveries.station_id
      and stations.owner_id = (select auth.uid())
  ));
