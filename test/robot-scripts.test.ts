import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { accessSync, chmodSync, constants, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { afterEach, describe } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporaryDirectories: string[] = [];

function executable(directory: string, name: string, source: string) {
  const filename = path.join(directory, name);
  writeFileSync(filename, `#!/usr/bin/env bash\nset -u\n${source}`);
  chmodSync(filename, 0o755);
}

function mockedEnvironment() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'relay-robot-scripts-'));
  temporaryDirectories.push(directory);
  const bin = path.join(directory, 'bin');
  const state = path.join(directory, 'state');
  mkdirSync(bin);
  mkdirSync(state);

  executable(bin, 'pactl', `
case "\${1:-}" in
  info) exit 0 ;;
  list)
    if [[ "\${2:-} \${3:-}" == "short sinks" ]]; then
      printf '1\\trelay_browser\\tmodule-null-sink.c\\ts16le 2ch 48000Hz\\tIDLE\\n'
      exit 0
    fi
    if [[ "\${2:-} \${3:-}" == "short sources" ]]; then
      if [[ "\${MOCK_MISSING_MONITOR:-0}" != 1 ]]; then
        printf '2\\trelay_browser.monitor\\tmodule-null-sink.c\\ts16le 2ch 48000Hz\\tIDLE\\n'
      fi
      exit 0
    fi
    ;;
  unload-module)
    printf '%s' "\${2:-}" >"$TEST_STATE/unloaded-module"
    exit 0
    ;;
esac
exit 1
`);

  executable(bin, 'parec', `
for argument in "$@"; do
  if [[ "$argument" == --rate=* ]]; then
    printf '%s' "\${argument#--rate=}" >"$TEST_STATE/parec-rate"
  fi
  if [[ "$argument" == --latency-msec=* ]]; then
    printf '%s' "\${argument#--latency-msec=}" >"$TEST_STATE/parec-latency"
  fi
done
for _attempt in {1..100}; do
  [[ -f "$TEST_STATE/npm-ready" ]] && break
  sleep 0.01
done
# Ending the capture ends the whole route, so hold on until the browser has
# actually been launched. Otherwise what the launcher passed to Xvfb is a race.
for _attempt in {1..100}; do
  [[ -f "$TEST_STATE/browser-arguments" ]] && break
  sleep 0.01
done
printf '\\0\\0'
`);

  executable(bin, 'npm', `
printf '%s' "\${RELAY_BACKING_SAMPLE_RATE:-}" >"$TEST_STATE/npm-rate"
: >"$TEST_STATE/npm-ready"
dd of=/dev/null status=none
`);

  executable(bin, 'xvfb-run', `
printf '%s' "\${PULSE_SINK:-}" >"$TEST_STATE/browser-sink"
printf '%s\\n' "$@" >"$TEST_STATE/browser-arguments"
trap 'exit 0' TERM INT
while :; do sleep 1; done
`);

  executable(bin, 'chromium', 'exit 0\n');
  executable(bin, 'curl', `
printf '%s\\n' "$@" >>"$TEST_STATE/curl-arguments"
# A request that asks for its status (-w) gets the mocked answer.
for argument in "$@"; do
  if [[ "$argument" == "-w" ]]; then printf '%s' "\${MOCK_SOURCE_ANSWER:-200 }"; fi
done
exit 0
`);
  // Matches the pattern (an ERE, as for `pgrep -f`) against one fake command
  // line, so a test can stand up exactly the process the doctor looks for.
  executable(bin, 'pgrep', `
pattern="\${@: -1}"
[[ -n "\${MOCK_PROCESS_COMMAND:-}" && "$MOCK_PROCESS_COMMAND" =~ $pattern ]]
`);

  return {
    state,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      TEST_STATE: state,
      // The launcher takes a per-sink `flock` in `XDG_RUNTIME_DIR`. Pointed at
      // the real one, this test cannot run on a host where the robot route is
      // actually live: the launcher would exit on the lock instead of starting
      // the mocked route, and its failure exit status is the same 1 the test
      // expects from a child exiting. Give each run its own lock directory.
      XDG_RUNTIME_DIR: directory,
    },
  };
}

function run(script: string, env: NodeJS.ProcessEnv) {
  return spawnSync('bash', [path.join(root, 'scripts', script)], {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 5_000,
  });
}

function systemdVerifySkip() {
  if (spawnSync('systemd-analyze', ['--version']).error) return 'systemd-analyze unavailable';
  try {
    accessSync('/usr/bin/npm', constants.X_OK);
  } catch {
    return '/usr/bin/npm unavailable on verifier host';
  }
  return false;
}

/**
 * The launcher refuses to start without `flock`, before it validates anything
 * else, and the doctor counts a missing one as a failed check. Git Bash on
 * Windows has none, so a launcher run or a clean doctor run cannot happen there.
 */
function flockSkip() {
  const probe = spawnSync('bash', ['-c', 'command -v flock'], { encoding: 'utf8' });
  return probe.status === 0 ? false : 'flock unavailable';
}
const FLOCK_SKIP = flockSkip();

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    rmSync(temporaryDirectories.pop()!, { recursive: true, force: true });
  }
});

describe('robot-source launcher', { skip: FLOCK_SKIP }, () => {
  test('uses one sample rate, hides deployment secrets, and treats a child exit as failure', () => {
    const { env, state } = mockedEnvironment();
    const infrastructureKey = 'cd'.repeat(32);
    const result = run('robot-source.sh', {
      ...env,
      PORT: '3100',
      RELAY_BACKING_SAMPLE_RATE: '44100',
      RELAY_BACKING_CAPTURE_LATENCY_MS: '60',
      RELAY_KEY: 'do-not-print-this-key',
      RELAY_INFRA_KEY: infrastructureKey,
    });

    assert.ifError(result.error);
    assert.equal(result.status, 1, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    assert.equal(readFileSync(path.join(state, 'parec-rate'), 'utf8'), '44100');
    assert.equal(readFileSync(path.join(state, 'parec-latency'), 'utf8'), '60');
    assert.equal(readFileSync(path.join(state, 'npm-rate'), 'utf8'), '44100');
    assert.doesNotMatch(result.stderr, /do-not-print-this-key/);
    assert.doesNotMatch(result.stderr, new RegExp(infrastructureKey));
    assert.match(result.stderr, /localhost:3100\/source\.html\?robot=1/);
    assert.match(result.stderr, /authenticated/);
    assert.match(result.stderr, /component exited unexpectedly/);
  });

  test('rejects an invalid capture rate before starting the route', () => {
    const { env } = mockedEnvironment();
    const result = run('robot-source.sh', {
      ...env,
      RELAY_BACKING_SAMPLE_RATE: '44.1k',
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /RELAY_BACKING_SAMPLE_RATE must be an integer/);
  });

  test('rejects an invalid capture latency before starting the route', () => {
    const { env } = mockedEnvironment();
    const result = run('robot-source.sh', {
      ...env,
      RELAY_BACKING_CAPTURE_LATENCY_MS: '2 seconds',
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /RELAY_BACKING_CAPTURE_LATENCY_MS must be an integer/);
  });

  /**
   * Nobody watches this window; only its audio leaves the machine. Rendering a
   * desktop-sized player in software costs decode headroom the player position
   * is measured against, and that measurement is what the mixer aligns the
   * microphone to. The screen stays desktop-sized all the same: YouTube stops
   * the media of a window that fills its screen after 60 seconds.
   */
  test('renders the unseen player in a small window on a normal screen', () => {
    const { env, state } = mockedEnvironment();
    const result = run('robot-source.sh', { ...env, RELAY_INFRA_KEY: 'ab'.repeat(32) });

    assert.ifError(result.error);
    const browserArguments = readFileSync(path.join(state, 'browser-arguments'), 'utf8');
    assert.match(browserArguments, /-screen 0 1920x1080x24/);
    assert.match(browserArguments, /^--window-size=500,420$/m);
    assert.match(browserArguments, /^--window-position=120,80$/m);
  });

  test('an operator can choose the screen and the window', () => {
    const { env, state } = mockedEnvironment();
    const result = run('robot-source.sh', {
      ...env,
      RELAY_INFRA_KEY: 'ab'.repeat(32),
      RELAY_ROBOT_SCREEN: '1280x720x24',
      RELAY_ROBOT_WINDOW: '640x480',
    });

    assert.ifError(result.error);
    const browserArguments = readFileSync(path.join(state, 'browser-arguments'), 'utf8');
    assert.match(browserArguments, /-screen 0 1280x720x24/);
    assert.match(browserArguments, /--window-size=640,480/);
  });

  test('opens the browser to DevTools only while the player recorder is on', () => {
    const off = mockedEnvironment();
    const key = 'ab'.repeat(32);
    run('robot-source.sh', { ...off.env, RELAY_INFRA_KEY: key, RELAY_ROBOT_PLAYER_RECORDER: '' });
    assert.doesNotMatch(readFileSync(path.join(off.state, 'browser-arguments'), 'utf8'), /remote-debugging/);

    const on = mockedEnvironment();
    const result = run('robot-source.sh', {
      ...on.env,
      RELAY_INFRA_KEY: key,
      RELAY_ROBOT_PLAYER_RECORDER: '1',
      RELAY_ROBOT_PLAYER_RECORDER_DIR: path.join(on.state, 'records'),
    });
    assert.ifError(result.error);
    const browserArguments = readFileSync(path.join(on.state, 'browser-arguments'), 'utf8');
    assert.match(browserArguments, /^--remote-debugging-address=127\.0\.0\.1$/m);
    // Port 0 would make Chromium announce itself to pages as automated.
    assert.match(browserArguments, /^--remote-debugging-port=[1-9]\d+$/m);
  });

  test('rejects a screen geometry Xvfb would not understand', () => {
    const { env } = mockedEnvironment();
    const result = run('robot-source.sh', {
      ...env,
      RELAY_INFRA_KEY: 'ab'.repeat(32),
      RELAY_ROBOT_SCREEN: '480x360',
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /RELAY_ROBOT_SCREEN must look like WIDTHxHEIGHTxDEPTH/);
  });

  test('rejects a window size Chromium would not understand', () => {
    const { env } = mockedEnvironment();
    const result = run('robot-source.sh', { ...env, RELAY_INFRA_KEY: 'ab'.repeat(32), RELAY_ROBOT_WINDOW: '500' });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /RELAY_ROBOT_WINDOW must look like WIDTHxHEIGHT/);
  });
});

describe('robot doctor', () => {
  test('checks the localhost route and an existing sink monitor without changing state', { skip: FLOCK_SKIP }, () => {
    const { env, state } = mockedEnvironment();
    const result = run('robot-doctor.sh', { ...env, PORT: '3100' });

    assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    assert.match(result.stdout, /sink exists: relay_browser/);
    assert.match(result.stdout, /monitor exists: relay_browser\.monitor/);
    assert.match(result.stdout, /RESULT ready for robot:source/);

    const curlArguments = readFileSync(path.join(state, 'curl-arguments'), 'utf8');
    assert.match(curlArguments, /http:\/\/localhost:3100\/healthz/);
    assert.match(curlArguments, /http:\/\/localhost:3100\/source\.html\?robot=1/);
    assert.doesNotMatch(curlArguments, /127\.0\.0\.1/);
  });

  test('a source page that redirects (to a login page, say) is not ready', { skip: FLOCK_SKIP }, () => {
    const { env } = mockedEnvironment();
    const result = run('robot-doctor.sh', { ...env, PORT: '3100', MOCK_SOURCE_ANSWER: '302 http://localhost:3100/login' });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /robot source page redirects \(302\) to http:\/\/localhost:3100\/login/);
    assert.doesNotMatch(result.stdout, /RESULT ready for robot:source/);
  });

  test('sees the backing bridge under the command npm starts it with', { skip: FLOCK_SKIP }, () => {
    const { env } = mockedEnvironment();
    const script = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts['backing:stdin'];
    const running = run('robot-doctor.sh', { ...env, MOCK_PROCESS_COMMAND: `node /relay/node_modules/.bin/${script}` });
    assert.match(running.stdout, /backing bridge process is running/);

    const stopped = run('robot-doctor.sh', env);
    assert.match(stopped.stderr + stopped.stdout, /backing bridge is not running/);
  });

  test('fails when a named sink has no monitor source', () => {
    const { env } = mockedEnvironment();
    const result = run('robot-doctor.sh', { ...env, MOCK_MISSING_MONITOR: '1' });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /sink exists but monitor is missing/);
  });
});

describe('unattended boot', () => {
  const unit = (name: string) => readFileSync(path.join(root, 'deploy', name), 'utf8');

  /**
   * The robot page is opened once, by a launcher, on a machine that may reach
   * Chromium before it reaches the network. A script tag that failed is never
   * retried by the browser, and nobody is there to reload the page.
   */
  test('the robot source page keeps asking for the YouTube API', () => {
    const source = readFileSync(path.join(root, 'public', 'source.js'), 'utf8');

    assert.match(source, /setInterval\(/, 'a one-shot script injection cannot survive a boot with no network');
    assert.ok(
      source.indexOf('function loadYouTubeApi') < source.indexOf('iframe_api'),
      'the API script must be injected from a function that can be called again',
    );
    assert.match(source, /if \(window\.YT\?\.Player\) return;/);
    assert.match(source, /clearInterval\(apiRetryTimer\)/, 'retrying must stop once a player exists');
  });

  test('the route unit waits for the server to answer before opening the page', () => {
    const route = unit('relay-robot-source.service');

    assert.match(route, /ExecStartPre=.*curl.*\/healthz/, 'After= orders the start but does not wait for the port');
    assert.match(route, /--retry 30/);
    assert.match(route, /Requires=relay-server\.service/);
    assert.match(route, /After=relay-server\.service/);
  });

  test('both units restart without thrashing, each under the policy it needs', () => {
    // The server comes back from a clean SIGTERM as well as a crash: on
    // 2026-09-06 something sent it a TERM and an on-failure unit, having exited
    // zero, stayed down for a day. The robot source keeps on-failure, because
    // stopping it by hand is how the sink and Chromium are released.
    const restartPolicy = {
      'relay-server.service': /Restart=always/,
      'relay-robot-source.service': /Restart=on-failure/,
    };
    for (const [name, policy] of Object.entries(restartPolicy)) {
      const text = unit(name);
      assert.match(text, policy, name);
      assert.match(text, /StartLimitBurst=/, `${name} would otherwise respawn indefinitely`);
      assert.match(text, /WantedBy=default\.target/, `${name} must install into the user manager`);
      assert.doesNotMatch(text, /RELAY_KEY=/, `${name} is in the repository and must not carry the key`);
    }
    assert.match(unit('relay-server.service'), /ExecStart=\/usr\/bin\/npm start/);
    // The launcher exits 143 from its TERM trap: a stop is clean, an outside TERM restarts.
    assert.match(unit('relay-robot-source.service'), /^SuccessExitStatus=143$/m);
    assert.match(unit('relay-robot-source.service'), /^RestartForceExitStatus=143$/m);
  });

  test('systemd accepts the unit files', { skip: systemdVerifySkip() }, () => {
    const result = spawnSync('systemd-analyze', [
      '--user',
      'verify',
      './relay-server.service',
      './relay-robot-source.service',
    ], { cwd: path.join(root, 'deploy'), encoding: 'utf8' });

    assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  });
});
