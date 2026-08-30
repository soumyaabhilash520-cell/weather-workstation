import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.99.1';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';

const configured = SUPABASE_URL.startsWith('https://') && SUPABASE_PUBLISHABLE_KEY.length > 20;
const supabase = configured ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, detectSessionInUrl: true },
}) : null;

const state = { stations: [], readings: [], anomalies: [], user: null };
const $ = (selector) => document.querySelector(selector);
const formatNumber = (value) => new Intl.NumberFormat().format(value || 0);
const formatTime = (value) => value ? new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', month: 'short', day: 'numeric' }).format(new Date(value)) : 'No readings yet';

function setMessage(selector, message = '') { $(selector).textContent = message; }

function showDashboard() {
  $('#setup-screen').classList.add('hidden');
  $('#dashboard').classList.remove('hidden');
  $('.user-name').textContent = state.user?.email?.split('@')[0] || '';
}

function showSetup(message = '') {
  $('#dashboard').classList.add('hidden');
  $('#setup-screen').classList.remove('hidden');
  setMessage('#auth-message', message || 'Passwordless sign-in via Supabase Auth. Your email is never stored in this app.');
}

function renderChart() {
  const selectedStation = $('#chart-station').value;
  const readings = selectedStation === 'all' ? state.readings : state.readings.filter((reading) => String(reading.station_id) === selectedStation);
  const now = Date.now();
  const buckets = Array.from({ length: 12 }, (_, index) => ({ start: now - (12 - index) * 2 * 3600000, count: 0, stable: 0 }));
  readings.forEach((reading) => {
    const date = new Date(reading.observed_at).getTime();
    const bucket = buckets.find((item, index) => date >= item.start && (index === buckets.length - 1 || date < buckets[index + 1].start));
    if (bucket) { bucket.count += 1; bucket.stable += 1; }
  });
  const max = Math.max(1, ...buckets.map((bucket) => bucket.count));
  $('#activity-chart').innerHTML = buckets.map((bucket) => `<i class="${bucket.count === 0 ? 'low' : ''}" style="height:${Math.max(4, Math.round((bucket.count / max) * 100))}%" title="${bucket.count} readings"></i>`).join('');
}

function populateStationSelects() {
  const options = state.stations.map((station) => `<option value="${station.id}">${escapeHtml(station.station_code)} · ${escapeHtml(station.display_name)}</option>`).join('');
  const chartValue = $('#chart-station').value;
  $('#chart-station').innerHTML = `<option value="all">All stations</option>${options}`;
  $('#chart-station').value = state.stations.some((station) => String(station.id) === chartValue) ? chartValue : 'all';
  $('#reading-station').innerHTML = options || '<option value="">Add a station first</option>';
}

function renderStations() {
  const table = $('#station-table');
  if (!state.stations.length) { table.innerHTML = '<div class="empty-state">No stations yet. Add one to begin collecting weather data.</div>'; return; }
  const recentByStation = new Map();
  state.readings.forEach((reading) => {
    const current = recentByStation.get(reading.station_id);
    if (!current || new Date(reading.observed_at) > new Date(current.observed_at)) recentByStation.set(reading.station_id, reading);
  });
  table.innerHTML = state.stations.map((station) => {
    const reading = recentByStation.get(station.id);
    const location = station.latitude === null || station.longitude === null ? 'Location not set' : `${Number(station.latitude).toFixed(2)}°, ${Number(station.longitude).toFixed(2)}°`;
    const status = station.status === 'maintenance' ? 'Maintenance' : reading ? 'Online' : 'No data';
    return `<div class="station-row"><div class="station-name"><span class="station-marker"></span><div><b>${escapeHtml(station.display_name)}</b><small>${escapeHtml(station.station_code)}</small></div></div><span class="station-location">${location}</span><span class="station-last-reading">${formatTime(reading?.observed_at)}</span><span class="station-status ${status === 'Online' ? '' : 'warning'}">${status}</span></div>`;
  }).join('');
}

function renderAnomalies() {
  const list = $('#anomaly-list');
  const active = state.anomalies.filter((anomaly) => ['open', 'acknowledged'].includes(anomaly.status));
  $('#anomaly-count').textContent = active.length;
  if (!active.length) { list.innerHTML = '<div class="empty-state">No active anomalies. Your station signals look healthy.</div>'; return; }
  const names = new Map(state.stations.map((station) => [station.id, station.station_code]));
  list.innerHTML = active.slice(0, 5).map((anomaly) => `<div class="anomaly-row"><span class="severity-icon">!</span><div><b>${escapeHtml(humanize(anomaly.anomaly_type))}</b><small>${escapeHtml(names.get(anomaly.station_id) || 'Unknown station')} · ${formatTime(anomaly.detected_at)}</small></div><span class="anomaly-confidence">${Math.round(Number(anomaly.confidence_score) * 100)}% confidence</span><button type="button" class="ack-button" data-anomaly-id="${anomaly.id}">${anomaly.status === 'acknowledged' ? 'Acknowledged' : 'Acknowledge'}</button></div>`).join('');
}

function renderMetrics() {
  const active = state.anomalies.filter((anomaly) => ['open', 'acknowledged'].includes(anomaly.status));
  const dayAgo = Date.now() - 24 * 3600000;
  const today = state.readings.filter((reading) => new Date(reading.observed_at).getTime() >= dayAgo);
  const online = state.stations.filter((station) => station.status === 'active').length;
  const health = state.stations.length ? Math.max(0, Math.round(100 - (active.length / state.stations.length) * 13)) : 0;
  $('#network-health').innerHTML = `${state.stations.length ? health : '—'}<small>%</small>`;
  $('#active-anomalies').textContent = active.length;
  $('#online-stations').innerHTML = `${online}<small id="station-total"> / ${state.stations.length}</small>`;
  $('#readings-today').textContent = formatNumber(today.length);
  $('#dial-value').textContent = state.stations.length ? `${health}%` : '—';
  $('.dial-value').style.strokeDashoffset = String(364 - (364 * health) / 100);
  $('#stable-readings').textContent = formatNumber(Math.max(0, today.length - active.length));
  $('#review-count').textContent = active.length;
  $('#health-detail').textContent = state.stations.length ? `${Math.max(0, online)} active station${online === 1 ? '' : 's'}` : 'Waiting for readings';
  $('#anomaly-detail').textContent = active.length ? 'Requires review' : 'No active signals';
  $('#station-detail').textContent = state.stations.length ? `${online ? 'Operating normally' : 'Check station status'}` : 'Add your first station';
}

function renderAll() { populateStationSelects(); renderChart(); renderStations(); renderAnomalies(); renderMetrics(); }

function humanize(value) { return value.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()); }
function escapeHtml(value = '') { const element = document.createElement('div'); element.textContent = value; return element.innerHTML; }

async function loadData() {
  const [stationsResult, readingsResult, anomaliesResult] = await Promise.all([
    supabase.from('stations').select('*').order('created_at', { ascending: false }),
    supabase.from('weather_readings').select('*').gte('observed_at', new Date(Date.now() - 24 * 3600000).toISOString()).order('observed_at', { ascending: false }).limit(500),
    supabase.from('anomaly_detections').select('*').in('status', ['open', 'acknowledged']).order('detected_at', { ascending: false }).limit(20),
  ]);
  const error = stationsResult.error || readingsResult.error || anomaliesResult.error;
  if (error) throw error;
  state.stations = stationsResult.data || [];
  state.readings = readingsResult.data || [];
  state.anomalies = anomaliesResult.data || [];
  renderAll();
}

async function handleAuth(event) {
  event.preventDefault();
  if (!supabase) { setMessage('#auth-message', 'Add your Supabase URL and publishable key to config.js first.'); return; }
  const email = new FormData(event.currentTarget).get('email');
  setMessage('#auth-message', 'Sending your secure sign-in link…');
  const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: window.location.href } });
  setMessage('#auth-message', error ? error.message : 'Check your inbox for your secure sign-in link.');
}

async function addStation(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const record = Object.fromEntries(form.entries());
  ['latitude', 'longitude', 'elevation_m'].forEach((field) => { record[field] = record[field] === '' ? null : Number(record[field]); });
  record.owner_id = state.user.id;
  setMessage('#station-error');
  const { error } = await supabase.from('stations').insert(record);
  if (error) { setMessage('#station-error', error.message); return; }
  event.currentTarget.reset(); $('#station-dialog').close(); await loadData();
}

async function logReading(event) {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.currentTarget).entries());
  const payload = {
    station_id: Number(values.station_id),
    observed_at: new Date(values.observed_at).toISOString(),
    temperature_c: Number(values.temperature_c),
    humidity_pct: values.humidity_pct === '' ? null : Number(values.humidity_pct),
    wind_speed_kmh: values.wind_speed_kmh === '' ? null : Number(values.wind_speed_kmh),
    pressure_hpa: values.pressure_hpa === '' ? null : Number(values.pressure_hpa),
    rainfall_mm: values.rainfall_mm === '' ? null : Number(values.rainfall_mm),
  };
  setMessage('#reading-error');
  const { data: { session } } = await supabase.auth.getSession();
  const response = await fetch(`${SUPABASE_URL}/functions/v1/ingest-reading`, { method: 'POST', headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${session?.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ readings: [payload] }) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) { setMessage('#reading-error', result.error || 'The reading could not be stored.'); return; }
  event.currentTarget.reset(); $('#reading-dialog').close(); await loadData();
}

async function acknowledgeAnomaly(id) {
  const { data: { session } } = await supabase.auth.getSession();
  const response = await fetch(`${SUPABASE_URL}/functions/v1/acknowledge-anomaly`, { method: 'POST', headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${session?.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ anomaly_id: id }) });
  if (response.ok) await loadData();
}

async function initialize() {
  if (!supabase) { showSetup('Setup required: copy the Weather Station project URL and publishable key into config.js.'); return; }
  try {
    const { data: { user } } = await supabase.auth.getUser();
    state.user = user;
    if (!user) { showSetup(); return; }
    showDashboard(); await loadData();
  } catch (error) { showSetup(`Setup required: ${error.message}. Copy config.example.js to config.js and add your Supabase project details.`); }
}

$('#auth-form').addEventListener('submit', handleAuth);
$('#station-form').addEventListener('submit', addStation);
$('#reading-form').addEventListener('submit', logReading);
$('#add-station-button').addEventListener('click', () => $('#station-dialog').showModal());
$('#open-reading-button').addEventListener('click', () => { if (!state.stations.length) { $('#station-dialog').showModal(); return; } $('#reading-form [name="observed_at"]').value = new Date().toISOString().slice(0, 16); $('#reading-dialog').showModal(); });
$('#refresh-button').addEventListener('click', () => loadData().catch((error) => alert(error.message)));
$('#sign-out-button').addEventListener('click', async () => { await supabase.auth.signOut(); state.user = null; showSetup('You are signed out.'); });
$('#chart-station').addEventListener('change', renderChart);
$('#anomaly-list').addEventListener('click', (event) => { const id = event.target.dataset.anomalyId; if (id) acknowledgeAnomaly(Number(id)); });
initialize();
