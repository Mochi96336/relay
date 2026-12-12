import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// rememberFollowedVoice() only queues the write since the loudness memories
// moved off the mixer's thread, and relay-runtime exits as soon as the
// graceful shutdown resolves. The last singer's voice must still reach disk.
test('graceful shutdown waits for the loudness memories after remembering the voice', async () => {
  const source = await readFile(new URL('../src/server.ts', import.meta.url), 'utf8');
  const start = source.indexOf('async function gracefulShutdown(');
  assert.ok(start >= 0, 'gracefulShutdown exists');
  const body = source.slice(start, source.indexOf('\n}\n', start));
  const remember = body.indexOf('rememberFollowedVoice();');
  const flush = body.indexOf('await Promise.all([voiceLoudnessMemory?.flush(), youtubeLoudness?.flush(), micPathMemory.flush()]);');
  assert.ok(remember >= 0, 'shutdown remembers the voice');
  assert.ok(flush > remember, 'shutdown waits for every writer after remembering');
  assert.ok(flush < body.indexOf('process.exit') || !body.includes('process.exit'));
  assert.ok(flush < body.indexOf('client.terminate()'), 'before sockets and the server close');
});
