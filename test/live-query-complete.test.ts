import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { WebSocketServer } from 'ws';

const script = path.join(import.meta.dirname, '..', 'scripts', 'diagnostics', 'live-query.mjs');

async function run(answer: (send: (m: object) => void, close: () => void) => void) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => server.once('listening', resolve));
  server.on('connection', (socket) => {
    let answered = false;
    socket.on('message', () => {
      if (answered) return;
      answered = true;
      answer((m) => socket.send(JSON.stringify(m)), () => socket.close());
    });
  });
  const { port } = server.address() as { port: number };
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, RELAY_DIAGNOSTICS_URL: `ws://127.0.0.1:${port}/ws` },
  });
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  server.close();
  return { code, lines: stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line).type) };
}

const take = { type: 'take-status', lifecycle: 'idle', take: null };
const timing = { type: 'timing-calibration-status', sampleSongFallback: false, timingMode: 'measured' };

test('both statuses give a snapshot and exit 0', async () => {
  const result = await run((send) => { send(take); send(timing); });
  assert.deepEqual(result, { code: 0, lines: ['take-status', 'timing-calibration-status'] });
});

test('a second take-status does not stand in for the calibration status', async () => {
  const result = await run((send) => {
    send(take);
    send(take);
    setTimeout(() => send(timing), 60);
  });
  assert.deepEqual(result, { code: 0, lines: ['take-status', 'timing-calibration-status'] });
});

test('a connection closed before both statuses exits 1', async () => {
  const result = await run((send, close) => { send(take); close(); });
  assert.equal(result.code, 1);
  assert.deepEqual(result.lines, ['take-status']);
});
