import WebSocket from 'ws';
const url = new URL(process.env.RELAY_DIAGNOSTICS_URL || 'ws://127.0.0.1:3100/ws');
if (process.env.RELAY_KEY) url.searchParams.set('key', process.env.RELAY_KEY);
const ws = new WebSocket(url);
const timeout = setTimeout(() => { console.error('live query timeout'); ws.terminate(); process.exitCode = 1; }, 8000);
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'take-status-request' }));
  ws.send(JSON.stringify({ type: 'timing-calibration-status-request' }));
});
// One of each, not two messages: the Relay may send take-status twice before
// the calibration answer, and a query missing either one is not a snapshot.
const seen = new Set();
ws.on('message', data => {
  const m = JSON.parse(data.toString());
  if (m.type === 'take-status' && !seen.has(m.type)) { console.log(JSON.stringify({ type: m.type, lifecycle: m.lifecycle, takeId: m.take?.takeId ?? null })); seen.add(m.type); }
  if (m.type === 'timing-calibration-status' && !seen.has(m.type)) { console.log(JSON.stringify({ type: m.type, sampleSongFallback: m.sampleSongFallback, timingMode: m.timingMode })); seen.add(m.type); }
  if (seen.size >= 2) { clearTimeout(timeout); ws.close(); }
});

ws.on('error', () => {
  clearTimeout(timeout);
  console.error('Live query connection failed');
  process.exitCode = 1;
});
ws.on('close', () => {
  clearTimeout(timeout);
  if (seen.size < 2 && !process.exitCode) {
    console.error('Live query closed before both statuses arrived');
    process.exitCode = 1;
  }
});
