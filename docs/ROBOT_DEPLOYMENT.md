# Robot deployment contract

Relay's target product topology is **phone + robot**. The desktop used during development is only a stand-in for the robot-side browser host.

```text
Singer phone
├─ visible YouTube
├─ YouTube media timeline ───────────────┐
└─ microphone PCM ───────────────────────┤
                                         │
Robot                                    │
├─ Relay server <────────────────────────┘
├─ Xvfb + Chromium
│  └─ http://localhost:$PORT/source.html?robot=1
│     └─ mirrored YouTube
└─ PipeWire backing route
   └─ rendered song PCM ────────────────> Relay server

Relay server
└─ aligned song + microphone
   └─ Listen / Take
```

## Validated browser audio route

The robot route has been validated on Debian 13 arm64:

```text
Chromium
  PULSE_SINK=relay_browser
        ↓
PipeWire/PulseAudio null sink
        ↓
relay_browser.monitor
        ↓
parec --raw --format=s16le --rate=48000 --channels=1 --latency-msec=40
        ↓
npm run backing:stdin
        ↓
Relay
```

This proves both halves of the deployment seam: Chromium's rendered audio reaches raw PCM through PipeWire, and `backing:stdin` frames that PCM and publishes it as Relay's normal `backing` role. The Chrome extension remains useful for desktop development, but it is not part of the robot runtime.

## Localhost is a deployment requirement

The robot source URL **must use `localhost`**:

```text
✓ http://localhost:$PORT/source.html?robot=1
✗ http://127.0.0.1:$PORT/source.html?robot=1
```

On the validated installation, the same YouTube video played through the `localhost` origin and created the expected PipeWire sink input, while the `127.0.0.1` origin showed `Video unavailable`. Treat the hostname as part of the deployment contract, not as an interchangeable loopback spelling.

The port is not part of that contract. Relay defaults to `3000`; use another port when the host already reserves it.

Robot/backing authority is protected by a separate `RELAY_INFRA_KEY`, not by the human participant capability and not by the shared outer `RELAY_KEY`. Generate one 256-bit value once (for example `openssl rand -hex 32`) and put it in `~/.config/relay/robot.env` so the checked-in robot user units inherit the same deployment environment:

```bash
RELAY_INFRA_KEY=<64 lowercase hex characters>
```

The launcher passes this key to `source.html` in the URL **fragment** (`#infra=...`), which browsers do not send in HTTP requests or access logs. The backing bridge sends the same capability only after the WebSocket upgrade.

## Launcher

Before launching, the read-only doctor checks the main host dependencies, the PipeWire
server and sink monitor, and the required `localhost` Relay endpoints:

```bash
PORT=3100 npm run robot:doctor
```

It reports a missing sink as a warning because the launcher can create it;
missing commands, an unreachable Relay server, or a sink without its monitor
source are failures.

The checked-in launcher owns the complete browser backing route:

```bash
PORT=3100 npm run robot:source
```

It:

- verifies `pactl`, `parec`, `xvfb-run`, `npm`, Node.js, `flock`, and Chromium are available;
- holds a non-blocking `flock` per sink so a second launcher targeting the same sink fails instead of injecting duplicate Chromium audio;
- creates the `relay_browser` null sink only when it does not already exist;
- captures `relay_browser.monitor` as mono 16-bit little-endian PCM at 48 kHz by default;
- pipes the capture into `backing:stdin`;
- launches an isolated Chromium profile under Xvfb on a small screen, routed with `PULSE_SINK=relay_browser`;
- always opens `http://localhost:$PORT/source.html?robot=1`; and
- stops its child processes and unloads only a sink module it created itself.

`PORT` defaults to `3000`. `CHROMIUM_BIN` can select a nonstandard Chromium executable, and `RELAY_BROWSER_SINK` can select an existing sink with another name. The backing bridge requires `RELAY_INFRA_KEY` and continues to accept `RELAY_URL`, `RELAY_KEY`, `RELAY_BACKING_SAMPLE_RATE`, and `RELAY_BACKING_FRAME_MS`; see `npm run backing:stdin -- --help`. The launcher applies `RELAY_BACKING_SAMPLE_RATE` to both `parec` and the bridge so the declared rate always matches the PCM; the validated default remains 48 kHz. `RELAY_BACKING_CAPTURE_LATENCY_MS` controls `parec --latency-msec` and defaults to 40 ms; setting it explicitly avoids the roughly two-second default capture buffer observed on the robot. When `RELAY_KEY` is set, the launcher also adds it to the local source page URL so both browser and backing bridge can authenticate, without writing the key into its log line.

`RELAY_ROBOT_SCREEN` sizes the Xvfb screen (default `1920x1080x24`) and `RELAY_ROBOT_WINDOW` the Chromium window on it (default `500x420`). Nobody ever looks at this window — only its audio leaves the machine — and a desktop-sized YouTube player rendered in software costs decode headroom on a Raspberry Pi that hosts neither WebGL nor Vulkan. That cost is not only power: it shows up as jitter in the player position the mixer aligns the microphone against. Keep the window clearly smaller than the screen: one that fills it looks like a headless browser, and YouTube then stops sending media after 60 seconds (player error 5). For the same reason the source page reloads itself once, five seconds after its first player appears: YouTube often refuses the first page of a new browser profile.

`RELAY_ROBOT_PLAYER_RECORDER=1` records what the Robot's browser was doing when the YouTube player fails (error 5 says nothing by itself). It is off by default. The launcher then opens Chromium's DevTools on a loopback port and starts `src/robot-player-recorder-entry.ts`, which keeps the last two minutes in memory and writes one JSON file per failure to `~/.local/state/relay/robot-player-errors/` (`RELAY_ROBOT_PLAYER_RECORDER_DIR` changes it; the newest 50 are kept). A file holds buffer and playback samples, media requests with their outcome, decoder messages and the installed extension versions. URLs lose their signatures, addresses and tokens. While it is on, any process on the machine can control that browser, so turn it off when the question is answered.

Run the Relay server separately before starting the launcher. Robot mode automatically arms source audio, and Chromium is launched with the autoplay policy needed for that unattended local page; no source-page gesture or extension invocation is required.

## Optional direct WebTransport microphone path

Relay keeps the phone page and control WebSocket on the existing HTTPS origin, but microphone media can use a separate **direct HTTP/3/UDP endpoint**. This is optional: if it is not configured, or if the browser cannot establish it, AudioPacket v2 continues over the existing WebSocket binary path.

A Cloudflare Tunnel URL is **not** the WebTransport media endpoint. Cloudflare can accept HTTP/3 from the browser at its edge, but Tunnel published applications currently connect from `cloudflared` to the origin with HTTP/1.1 or HTTP/2 rather than forwarding an end-to-end HTTP/3 WebTransport session. The media hostname therefore has to reach the robot's UDP port directly (or through infrastructure that explicitly supports WebTransport end to end).

Configure the direct path in `~/.config/relay/robot.env` only after DNS, UDP forwarding/firewall, and a certificate are ready:

```bash
RELAY_WEBTRANSPORT_PUBLIC_URL=https://media.example.com:4433/media
RELAY_WEBTRANSPORT_CERT=/home/mochi/.config/relay/media-cert.pem
RELAY_WEBTRANSPORT_KEY=/home/mochi/.config/relay/media-key.pem
# Optional when the public UDP port differs from the local bind port:
# RELAY_WEBTRANSPORT_PORT=4433
# RELAY_WEBTRANSPORT_HOST=0.0.0.0
```

With a normal publicly trusted certificate, leave `RELAY_WEBTRANSPORT_PIN_CERT` unset. For a short-lived local/test certificate, `RELAY_WEBTRANSPORT_PIN_CERT=1` makes Relay advertise the SHA-256 certificate hash to the browser; pinned WebTransport certificates are deliberately restricted to a validity period shorter than 14 days and an EC/P-256-compatible key.

The WebTransport URL carries a random, capture-scoped media ticket issued only after publisher registration. A fresh capture or ownership change rotates it. A same-capture control reconnect preserves it until the existing microphone reconnect grace expires. This ticket is a narrow media capability, not a replacement for `RELAY_KEY` or participant ownership.

### Optional direct Mic socket

The Mic's control socket, and its WebSocket fallback audio, normally go through the HTTPS tunnel. From HiNet, Cloudflare routes that tunnel through San Jose, so a Taiwan Mic waits about 310 ms per control round trip even though its direct path is about 13 ms. With `RELAY_DIRECT_SOCKET_PORT` set, Relay also serves its WebSocket over TLS on that TCP port, using the WebTransport host name and certificate:

```bash
RELAY_DIRECT_SOCKET_PORT=4433   # TCP; may be the same number as the UDP WebTransport port
```

Forward that TCP port on the router to the Pi, and keep the media host DNS-only in Cloudflare. The Mic page tries `wss://<media host>:<port>/ws` first. If that socket does not open within 2.5 seconds, the page uses the tunnel socket for the rest of that page load. The page only names the direct socket while it is actually listening. `RELAY_KEY` and participant authentication apply to it exactly as on the tunnel. Status, Listen and the page itself stay on the tunnel.

## Optional Opus for Listen

Listen pages receive the room mix as 48 kHz mono PCM, about 800 kbps per listener. With `RELAY_LISTEN_OPUS=1`, Relay also encodes each mix frame once with Opus (`RELAY_LISTEN_OPUS_BITRATE`, default 96000 bps) and sends it to every Listen page whose browser can decode Opus through WebCodecs; other pages keep PCM, and a page whose decoder fails rejoins on PCM by itself. It is off by default. The codec comes from the `@evan/opus` package: prebuilt native code on x64 and arm64 Linux, WebAssembly elsewhere. If it cannot be loaded, Relay logs a warning and every listener stays on PCM.

```bash
RELAY_LISTEN_OPUS=1
# RELAY_LISTEN_OPUS_BITRATE=96000
```

## Optional compression for status sockets

Each page also keeps several sockets open for room status, and in a playing room that status adds up to tens of kbps per page. With `RELAY_STATUS_DEFLATE=1`, the status sockets negotiate WebSocket compression (permessage-deflate, 4 KB window). Status JSON repeats the same keys several times a second, so it shrinks about tenfold: one status socket measured 117 kbps uncompressed and 12 kbps compressed.

The sockets that carry audio (the singer's publisher socket and Listen's) never negotiate it, because a browser compresses everything it sends on a compressed socket.

The cost is Relay CPU, once per message per socket. On a desktop x64 CPU, 30 sockets receiving 20 messages a second took 16% of a core with compression and 3.5% without; expect several times that on a Pi. It is off by default. Before leaving it on, measure it on the Pi with the room's usual number of listeners.

```bash
RELAY_STATUS_DEFLATE=1
```

## Watching the route

The robot is unattended, so the interesting question is not only "is Relay running" but "is the route still carrying audio". `/healthz` cannot answer that — it stays `{"ok": true}` while Chromium is dead.

For an operator spot-check, `/statusz` is the richer route diagnostic:

```bash
curl -s http://<robot>:3100/statusz | jq '{ok, state, faults}'
```

`ok` is false only for a fault: a client that is connected but has stopped
sending audio, or a robot route missing its backing source or its source page.
Warnings such as a stale calibration are reported separately and leave `ok`
true, because audio still flows. With nothing connected the state is `idle`,
not a failure.

For a long-lived machine consumer, use `GET /api/status/v1` instead of scraping `/statusz`. It is Relay's stable, versioned, read-only observation contract; consumers should key on its `schema` and own their own fetch freshness. See [OBSERVATION_CONTRACT.md](OBSERVATION_CONTRACT.md).

Both `/statusz` and `/api/status/v1` are currently unauthenticated even when `RELAY_KEY` is set. `/statusz` therefore contains no nicknames or keys, while the v1 observation contract is explicitly identity-free and credential-free.

The observation endpoints themselves never perform recovery. The optional semantic recovery runner consumes a deliberately narrow subset of `/api/status/v1` plus the local `relay-robot-source.service` ActiveState; generic `/statusz` faults, phone-side faults, warning strings, and unrelated observation fields do not gain restart authority.

## Ownership boundaries

- `source.html` mirrors the phone's YouTube media timeline. It also reports YouTube player errors to Relay. A video the Robot cannot play (errors 2, 100, 101 and 150; a region-restricted video reports 150) becomes a product issue asking for another upload, and the page is not reloaded for it, since a reload cannot help.
- `scripts/robot-source.sh` owns robot-local browser audio capture and process cleanup.
- `src/backing-stdin.ts` owns PCM framing, its capture clock, and backing transport reconnection.
- `src/server.ts` owns WebSocket routing and source lifecycle orchestration.
- `AudioSession` owns the shared PCM timelines, alignment, mixer, and signal processing.
- `CalibrationSession` observes those timelines and owns measurement validity.
- `robot-semantic-recovery-live` owns the narrow, budgeted Robot-route restart effect and post-restart PCM proof; systemd only schedules the oneshot.

The launcher does not create a second mixer clock or alignment model. Observed follower deltas are diagnostics, not configuration: final audio alignment remains the calibration system's job.

## Boot services

`deploy/` holds the two core systemd **user** services, `relay-server.service` and
`relay-robot-source.service`, plus the optional
`relay-robot-semantic-recovery.service` oneshot and its timer. They are committed
so the boot and recovery design can be reviewed and rehearsed by hand; nothing
here enables them, and the first unattended boot should not also be the first
time the whole route or automatic recovery runs unattended.

### Why user units

The route reaches PipeWire through the per-user socket under
`/run/user/$UID`, and on this installation `pipewire`, `pipewire-pulse` and
`wireplumber` all run as user services. A system unit cannot reach that socket
without recreating the session around it.

The consequence is the step that is easy to miss: **without lingering the user
manager does not exist at boot**, so no user unit starts and `/run/user/$UID`
is never created. Check before anything else:

```bash
loginctl show-user "$USER" -p Linger      # Linger=no means nothing will start
sudo loginctl enable-linger "$USER"
```

### Install

```bash
mkdir -p ~/.config/systemd/user ~/.config/relay
cp deploy/*.service deploy/*.timer ~/.config/systemd/user/
printf 'PORT=3100\n' > ~/.config/relay/robot.env   # add RELAY_KEY= here if used
chmod 600 ~/.config/relay/robot.env
systemctl --user daemon-reload
```

The units read `~/.config/relay/robot.env`, which is optional and overrides
their built-in `PORT` default. The key belongs in that file rather than in a
unit: `~/.config/systemd/user` is readable, and the units are in the
repository. The same file may override the bounded recovery request,
verification, and sample intervals with
`RELAY_ROBOT_RECOVERY_REQUEST_TIMEOUT_MS`,
`RELAY_ROBOT_RECOVERY_VERIFICATION_TIMEOUT_MS`, and
`RELAY_ROBOT_RECOVERY_VERIFICATION_SAMPLE_INTERVAL_MS`.

### Rehearse before enabling

```bash
systemctl --user start relay-server.service
systemctl --user start relay-robot-source.service
curl -s http://localhost:3100/statusz | jq '{ok, state, faults}'

# Healthy route: a one-shot evaluation should make no restart attempt.
systemctl --user start relay-robot-semantic-recovery.service
journalctl --user -u relay-robot-semantic-recovery.service -n 50 --no-pager

systemctl --user stop relay-robot-source.service    # sink and Chromium go too
```

Only after the integrated phone-microphone + robot-backing + calibration test
passes on real devices, and the two core units have been exercised by hand:

```bash
systemctl --user enable relay-server.service relay-robot-source.service
```

Keep semantic recovery separate from that boot decision. Enable its timer only
after the real Robot route has also passed the injected-fault checks described
below:

```bash
systemctl --user enable --now relay-robot-semantic-recovery.timer
```

### What the core units add over running the scripts

- **A readiness gate, not just ordering.** `After=` sequences starts but does
  not wait for the port to listen, and Chromium does not retry a refused load.
  `ExecStartPre` polls `/healthz` the way `robot:doctor` does, so a boot race
  cannot leave the source page on an error screen while every process in the
  unit looks healthy.
- **A server stop that does not stick.** `relay-server` uses
  `Restart=always`, so it comes back from a clean `SIGTERM` as well as from a
  crash. `on-failure` was the earlier choice and it read well until
  2026-09-06, when something sent the server a TERM and the unit, having
  exited zero, stayed down for a day while the phone and the tunnel both saw a
  refused port. `relay-robot-source` deliberately keeps `on-failure`: stopping
  it by hand is how the sink and Chromium are released, and `always` would
  fight that. `StartLimitBurst` bounds both: five attempts in two minutes,
  then systemd gives up and leaves a failed unit behind rather than
  respawning Chromium indefinitely. A stopped unit reads the same on every
  `/statusz` poll; a thrashing one does not.
- **Cleanup that survives SIGKILL.** The launcher's own trap handles signals,
  and systemd's cgroup sweep handles the case where the trap never runs.

Two core services rather than one because the phone talks to the server:
collapsing them would make a Chromium crash end the singer's session along with
the backing route.

### Optional bounded semantic recovery

`relay-robot-semantic-recovery.service` is a static `Type=oneshot` unit. It has
no `Restart=` policy and contains no restart command. It runs the audited
`scripts/robot-semantic-recovery-live.sh` wrapper (what `npm run
robot:recovery-live` runs, minus npm's startup) only when both the server and Robot source
services are already active. If either unit has been deliberately stopped, its
`ExecCondition` fails closed; the live runner also rechecks the source
ActiveState immediately before any effect to close the operator-stop race.

The wrapper runs the live entry as a single esbuild bundle in `$XDG_RUNTIME_DIR`
(`relay-robot-semantic-recovery-live.<hash>.mjs`), rather than through tsx, so a
healthy pass costs under 0.3 s of CPU instead of about 1 s. The bundle is keyed
by a hash of `src/`, `package-lock.json`, `tsconfig.json` and the wrapper
itself, so a pull or an edit builds a fresh one on the next run without a
deploy step. If hashing or the build fails, that run falls back to
`node --import tsx` and logs why.

The companion timer first evaluates 45 seconds after the timer itself is
activated (`OnActiveSec=45s`). After that it uses `OnUnitInactiveSec=10s`: the
next evaluation is not scheduled until the previous oneshot, including any
bounded post-restart verification, has fully exited. A timer enabled later in a
long-running user manager therefore still gets the same 45-second stabilization
window instead of inheriting an already-expired manager-start deadline. This is
intentionally different from an independent polling daemon or an
`OnUnitActiveSec` cadence that can bunch work after a long run.

Recovery authority is narrower than route health. The live policy waits for a
continuous 30-second allowlisted Robot physical fault, applies a 60-second
cooldown and a three-restarts-per-10-minute budget, durably commits that budget
before the restart side effect, and then requires continuing Backing PCM
progress from two monotonic Relay snapshots. An active process, an open socket,
or one reconnect frame is not enough to count as recovered. Evidence gaps reset
the proof rather than being bridged across blindness.

The checked-in service allows up to five minutes at the systemd boundary. That
is wider than the CLI's maximum configurable request/verification bounds, so
systemd cannot terminate a valid bounded proof at its default oneshot timeout.
The inner runner remains the authority for the actual logical deadlines.

Before enabling the timer unattended, exercise at least these cases on the real
Pi/Robot installation:

- healthy route: repeated evaluations do not restart anything;
- kill or stall the Robot backing route while the source unit is expected active: one bounded restart occurs;
- after restart, recovery becomes successful only after Backing PCM actually advances and mixer starvation does not increase;
- manually stop `relay-robot-source.service`: neither the timer nor the runner revives it;
- keep the route broken across retries: cooldown and the 10-minute restart budget prevent a restart storm;
- interrupt Wi-Fi / backing transport during a real phone + Robot session and verify evidence gaps cannot be mistaken for recovery.

Use the journal and timer state as the operator evidence surface:

```bash
systemctl --user status relay-robot-semantic-recovery.timer
journalctl --user -u relay-robot-semantic-recovery.service --since -2h --no-pager
```

A healthy run that looks like the last journaled one is not journaled; it is
counted, and the next line reports the count as `quietRuns`. A change, any run
that is not routine, and an hourly heartbeat are journaled. The unit keeps only
notice and above, so the user manager's own per-run lines are dropped as well;
a failed run still shows. The mark is `relay-robot-semantic-recovery-live.json.journal`
beside the state file; deleting it only adds a line.

## Uncalibrated voice placement

When no acoustic calibration is applied, the voice is placed by valid matching
phone/Robot sample-to-YouTube observations. The first estimate for a song is
accepted at once; later small corrections walk and large corrections require
agreement before a quiet jump. Missing evidence holds the last emitted fallback
placement. RTT/2 no longer places the voice: it measures neither the
players' offset nor the phone's own delay. `RELAY_SAMPLE_SONG_FALLBACK` is
retired and ignored. Boot/content authority retains priority. Existing YouTube
room-clock RTT estimation is unchanged.

The phone pairs Worklet capture timestamps with the local player observation.
The Robot pairs Chromium and stdin observations using their shared host wall
clock, bounded to 500 ms separation. This requires Chromium, bridge and Relay on
the same host. The mapping is approximate: player output latency and
PipeWire/FIFO buffering remain unmeasured. `uncertaintyMs` bounds the observation
pairing allowance, not the total acoustic-path error. It is not a replacement
for Boot/content calibration.

Three consistent observations per side are required. Stale evidence, changed
capture/rate/song or a player-clock discontinuity withdraws the estimate.
Recent source coordinates are mapped through the current ingest frontier;
historical coordinates more than one second old are rejected. An observation
whose sample has not arrived yet is awaited, not counted as missing evidence:
the PCM that brings it maps it, or the observation goes stale. The bridge sends
each song clock after the PCM frame it timestamps. Within that
short interval, individual sample insertions/removals are approximated by the
current transform. Later estimates within 20 ms are walked to at 0.2% of real
time; further ones, once they hold for a second, are jumped to at a quiet
moment. Missing or unconfirmed evidence stops a walk at its last emitted
placement and withdraws a fallback jump that has not yet been heard. A Take taps
that same live mix: it neither freezes walks nor forces quiet-wait jumps.
Passive calibration continues during recording; audible test probes wait.
Diagnostics in
`timing-calibration-status.sampleSongFallback` include candidate, selected,
held and active (a sample/song placement in force without acoustic
calibration). `[mic-read-head]` journals every read-head jump and walk.
`[mic-calibration]` journals which calibration places the voice (none, content
or boot probe), whether it applies, holds or is revoked, and the inputs of that
decision, each time one of them changes or the applied lag moves 20 ms.
Reload the phone after updating so it publishes capture anchors.
A provisional result that becomes confirmed has its own line (`change: "confirmed"`),
and `error` says why the last measurement ended without a result.

To capture concurrent shadow evidence without restarting services or changing
calibration, run `node scripts/sample-song-shadow.mjs 180 /absolute/path/run.jsonl`
with the deployment environment loaded. It requests read-only status once per
second, writes a mode-0600 JSONL file and a summary, and never registers an audio
role or starts a Take. Output paths must not already exist. The WebSocket URL is
`RELAY_URL` or `ws://localhost:${PORT:-3100}/ws`; the script derives `/statusz`
from that origin. It supports the shared outer key via `RELAY_KEY`.

Summaries split on capture/session, song, rate and calibration measurement
changes. `liveBootEstimateMs` recomputes the old measured path difference with
the current smoothed Robot offset; it is a comparison, not renewed Boot
validity. `shadowMinusRobotDeltaMs` is also only a comparison to that smoothed
tracker, not an exact decomposition of the two raw anchor pairs. The existing
content validator's window results are preserved, including their age and
outcome; an old result retained after an invalid window is not fresh proof.
No raw PCM is exported by this tool.

For a run where listening confirms Content alignment, compare the same stable
rows against that Content live advance with
`node scripts/sample-song-shadow-report.mjs run1.jsonl run2.jsonl > comparison.json`.
The offline report requires complete, nonprovisional Content and a matching
stable/drift-confirmed validation baseline no more than 60 seconds old. It
excludes recording/finalization, new gaps/folds, frontier correction, buffer
clamps and read-head movement, then waits five seconds for settling. All three
estimators use the same paired observations. It reports signed/absolute median,
absolute P95, worst deviation and the fraction within 25 ms. This threshold is
reported for comparison; it does not change runtime acceptance.

Capture/song counts are separate from row counts. Thirty-second block summaries
show persistence over time and are not claimed to be independent trials.

Timing diagnostics also expose `desiredCalibratedMicLagMs` (live-coordinate
calibration target before jitter hold, slew and quiet wait) and
`calibratedMicLagTargetMs` (the mixer's slew target). The collector saves the
Content target as `contentLiveTargetMs`, which the offline comparison prefers.
A Content authority label alone does not prove the read head moved. A newly
confirmed calibration revision now bypasses the Robot jitter hold once, while
Mapping holds retain the pending revision until it can apply. Recording does
not freeze the shared read head.
The same authority continues to use the normal jitter policy. Diagnostics expose
`confirmedCalibrationRevision` and `mixerCalibrationAuthority` so the confirmed
revision can be compared with the applied revision. For old logs without a live
Content target, the report conservatively excludes rows whose applied advance
still exactly equals the stored Boot result, rather than comparing Boot with
itself. An explicitly unavailable Content target is never replaced with the
applied value.

### Robot follow and Boot probe timing

Robot follow uses the publisher-projected `youtubeTime`, falling back to
`serverTime` when it is unavailable. A player error strictly greater than
450 media milliseconds triggers a seek when the route is armed and the seek
settling/report gates permit it. Exactly 450 ms does not trigger a seek. After
a seek, offset reports are suppressed for one second; a fresh eligible report
is required before the next correction. Sustained room-clock phase errors are
corrected after three fresh, advancing, same-sign observations beyond 450 ms.
The threshold is media time, including when playback rate differs from 1×.

Each report from the playback page carries the time the page sampled its
player, on the page's own clock. The room clock takes a report's travel time
from that: the smallest recent arrival-minus-sample value is the path's best,
taken to be half the smallest round trip the page reported in the same minute,
and a report's excess over it is how much longer it travelled. A report held
up on the way is therefore known to be older, and neither a congested uplink
nor a round trip that rises for a while moves the Robot's target. A new page
load, 1.5 s without reports, or a report older than the previous one could
have let it be (a stepped page clock) starts the estimate over. The player is
also checked for jumps between the times two reports were sampled, not the
times they arrived, so a connection that stalls and then floods is not read
as a seek. For six seconds after an anchor (play, pause, seek, new song,
handoff), reports that put the player more than 30 ms ahead of it move it
forward; this is not a correction and does not change the room song revision
(`refinements`, `lastRefinementMs` in the timeline status).
`[robot-offset-delay]` journals, every 30 s while a song plays, how stale the
Robot's target was when it measured its offset (median, 90th percentile and
maximum of the status's way to the page, the page's wait, and the report's way
back). Nothing subtracts that delay yet; the line says whether it is worth it.
`RELAY_SONG_REPORT_TRAVEL_TIME=0` turns both off: every report is again taken
to have travelled half the page's best round trip.

Boot probe scheduling separates browser preparation from network transit:
`sent + (RTT - processing) / 2 + schedulingDelay + lead`. Browser durations must
satisfy `0 <= schedulingDelay <= processing <= RTT`; missing or inconsistent
evidence uses the explicitly labeled `legacy-rtt-half` method. This still assumes
symmetric network transit. Completed probe evidence is retained separately from
the current attempt so probe IDs and capture generations do not label an older
measurement. A hidden publisher page plays its probe like a visible one: its
context keeps running and its capture keeps sending. A page that cannot start
the probe within 1 s (a suspended iOS context) fails it rather than letting the
tone sound in the next attempt's window, a context that stops after scheduling
silences the notes, and `pagehide` retires the probe outright.

Before the Song plays, a Mic probe waits for a pause in the singer's voice: 400 ms
of raw Mic below -55 dBFS, or near the quietest of the last 4 s on a Mic whose own
noise is above that, for up to 6 s
(`RELAY_CALIBRATION_PROBE_VOICE_HOLD_MS`, 0 turns it off).

When the singer's own page is the one whose playback reports drive the room
clock, the Mic probe is timed on that page's clock instead (`method:
page-clock` in the probe evidence): the room clock already knows how that
clock sits against the server's, from a minute of reports, so neither leg of
the probe exchange has to be assumed. The offset is used only if it is
consistent with the exchange (the request was not received before it was sent,
nor acknowledged after the reply arrived); otherwise the estimate above
applies. `RELAY_SONG_REPORT_TRAVEL_TIME=0` turns this off as well.

Each Mic probe writes a `[probe-output]` line: the name and latency of the output
the page played it through. Only Chrome names its default output; others give null.

### Timing diagnostics and capture restart evidence

The main timing surface shows the applied alignment and YouTube playback clocks.
The existing collapsed sound comparison contains Boot, Content, sample/YouTube
fallback and ongoing validation. Stored Boot results, current-coordinate
projections, raw Content lag, requested targets and actual Mixer advance are
different facts. Expired playback observations do not provide a current Boot
projection. The comparison UI omits the RTT/2 row and names the sample/YouTube
estimate by its method; `shadow` remains an internal configuration value.

Microphone health can include `captureGenerationReason` (for example
`publisher-start`, `context-clock-underfed`, `input-gap` or `processor-error`).
The server retains it in capture diagnostics and device logs. Older pages may
omit it; a generation change alone cannot establish whether the user retried
Mic or the browser rebuilt capture automatically. The field does not change
calibration or trigger recovery.

### Voice and song balance evidence

Measurement only; nothing here changes the mix.

`[mix-loudness]` journals, every 3 s while the Mic is live or the song plays,
BS.1770 loudness (LUFS) of the voice and the song as they sit in the mix, of
the song as the Robot delivered it (`songSourceShortTermLufs`, before the
Relay's song gain) and of the mix, with `vocalToBackingDb` (voice minus song,
short-term), the Mic gain and the song (`song`: the video ID, `local:<title>`
for a singer's local file, or null). `silent` is digital silence; `null` is
less than 3 s measured. `[room-song]` journals each change of song, since a
Take's own metadata names only the song it started with.

Each Take also gets two stems in `<takeDir>/stems/`: `<takeId>-voice.wav` (both
Mics after gain and limiter) and `<takeId>-backing.wav` (the song after its
gain), both after the summing headroom. The voice's reverb and the output level
are applied after them, so together they are the dry mix, not the Take to the
sample. Beside them,
`<takeId>.loudness.json` holds integrated loudness and the voice-minus-song
spread over the seconds the voice sang, for the whole Take and per song in the
order they played (`[take-stems]` journals the same).
`node scripts/take-balance.mjs` reports it from the stems and `--remix` renders
a Take again with other gains. When both were heard, and no premixed local file
played, Recordings offers them to download as the Take's voice and music
(`/takes/<takeId>/voice.wav`, `music.wav`). A stem that cannot be written never fails its
Take.

Stems leave with their Take, and on their own after
`RELAY_TAKE_STEM_RETENTION_DAYS` (default 7) or past `RELAY_TAKE_STEM_MAX_GIB`
(default 4), oldest first. None are started with less than
`RELAY_TAKE_STEM_MIN_FREE_GIB` (default 2) free. `RELAY_TAKE_STEMS=0` turns them
off.

### Voice that arrives too late for the room

When the phone's uplink stalls for longer than the prebuffer, the room hears a
hole, and the audio often arrives moments later. A Take and its voice stem get
it back as they are published (`late-voice.ts`): the late voice goes through
the same gain, compressor, limiters and reverb the hole would have had. The
room's own sound does not change, audio that never arrived stays silent, and
the Take's quality evidence still says what the room missed. The second Mic is
not repaired. A Take stopped during a stall takes up to 3.5 s longer to finish.

`[take-late-voice]` says per Take how much was missing, how much was put back
and how much never arrived, with the longest holes. `RELAY_TAKE_LATE_VOICE=0`
turns it off.

### The song follows the voice (opt-in)

`RELAY_BACKING_FOLLOWS_VOICE=1` holds the voice a target above the song,
whoever sings whatever song, instead of the fixed song gain alone:

- At a song change the song's gain starts from a prediction: YouTube's own
  loudness for the video (read once from its watch page and cached in
  `<takeDir>/balance/`; the player plays it no louder than -14 LKFS, and the
  mono capture reads it about `RELAY_BACKING_FOLLOW_YOUTUBE_OFFSET_DB`, -4,
  below that), against the singing loudness remembered for this participant
  and input device (`<takeDir>/balance/voices.json`).
- While the voice sings over the song, the gain moves at most
  `RELAY_BACKING_FOLLOW_RATE_DB_PER_S` (1) toward the voice
  `RELAY_BACKING_FOLLOW_TARGET_DB` (7) above the song, within
  `-RELAY_BACKING_FOLLOW_MAX_CUT_DB` (12) and `+RELAY_BACKING_FOLLOW_MAX_BOOST_DB`
  (6). Between phrases, through instrumentals and with no live Mic it holds.
  Singing is judged against the voice's own floor.
- It acts only under a voice (it scales the ducked song) and never on a
  local file's premixed song. The summing headroom follows the song gain in
  use, so a raised song cannot clip the sum.

`[backing-follow]` journals each song and owner change with its prediction;
`[mix-loudness]` carries the gain, whether the voice is singing and the
balance the room hears. `RELAY_BACKING_FOLLOW_YOUTUBE_LOUDNESS=0` starts every
song without a YouTube prediction.

### Voice compressor and output level (opt-in)

Two more stages around that balance, each off by default:

- `RELAY_VOICE_COMPRESSOR=1` compresses each voice 3:1 ahead of its peak
  limiter, with its threshold 6 dB under that voice's own singing level and
  make-up that restores the singing energy it took. Loud lines come down,
  soft ones come up, the voice stays as loud as the Mic gain set it, and the
  limiter has less to do. A premixed local-file capture skips it.
  It compresses a Mic that carries the song too: on the 2026-11-28 Takes the
  copy's movement shifted the song in the mix by about 1 dB, which was not
  heard, and the compressed voice was steadier.
- `RELAY_MIX_OUTPUT_LOUDNESS=1` holds the room's output near
  `RELAY_MIX_OUTPUT_TARGET_LUFS` (-18, where a YouTube-normalized song
  arrives on its own) while a voice sings over a song: one gain on the whole
  mix, so the balance is kept, moving at most `RELAY_MIX_OUTPUT_RATE_DB_PER_S`
  (1) within `-RELAY_MIX_OUTPUT_MAX_CUT_DB` (6) and
  `+RELAY_MIX_OUTPUT_MAX_BOOST_DB` (6: at 10 two of the 2026-11-28 Takes sat
  at the cap, and the Mic's own hiss rose with them). It holds between
  phrases and leaves
  with the duck when the singer does. A peak limiter at -1 dBFS follows it,
  which delays the whole output by 3 ms. Take stems are measured before it.

- `RELAY_VOICE_REVERB=1` adds a little room to the voice in the mix: about
  14 dB under the voice, decaying in about 1.2 s, after a 25 ms pre-delay,
  sending only 300 Hz-6 kHz (`voice-reverb.ts`). Chosen by ear on 2026-11-30
  from none, 20, 14 and 8 dB under. Take stems keep the dry voice, and a
  premixed local-file capture gets none.

`[mix-loudness]` carries `compressor` (singing level, reduction, make-up) and
`output` (gain, target, limited samples) while each is on.


### Bounded recovery for late microphone audio

Health ACKs optionally carry the newest accepted source `receivedEndSample` and
its `sampleRate`. The browser compares that source coordinate with a recent local
capture snapshot, using only ACKs received within 1.5 seconds of their health
request. Three consecutive eligible, advancing-capture observations more than
1.5 seconds behind trigger the existing bounded WT demotion / WS replacement
ladder even when throughput coverage is healthy. Hidden, muted and input-gap
captures are excluded. Legacy ACKs without coordinates retain coverage recovery.
This is an operational late-audio threshold, separate from the Robot's 450 ms
media seek threshold; it does not alter acoustic calibration or sample mapping.

WebSocket audio also checks for the oldest bytes remaining in the browser send queue
for more than one second (including while the queue slowly drains). It rejects more audio and, for a recent
eligible capture, requests the same bounded socket replacement without waiting
for a health ACK. The byte budget remains in force. This watchdog does not claim
to observe or cancel packets already handed to TCP or the network, and it does
not repeatedly reconnect a capture that has exhausted its recovery budget.


### Poor-network control recovery and acceptance

The 2026-10-10 retest did not establish stable recovery. A bounded reconnect
may restore flow temporarily while repeated jitter still makes Mic unplayable.
The control recovery changes below are implemented. Acoustic calibration and
Robot's 450 ms follow threshold remain outside the transport policy. Mixer
starvation is exposed as separate evidence; sustained-bandwidth adaptation is
not implemented by these control recovery changes.

1. Correlate health ACKs by `healthRequestId` within capture/socket/eligibility
   epochs. The server already echoes this optional ID; browser recovery still
   consumes the first queued health record. Bound pending records and retain
   explicit legacy FIFO behavior only for legacy ACKs. Unmatched, duplicate and
   retired-epoch ACKs must not consume a current observation or recovery budget.
2. Carry bounded diagnostic evidence in the existing transport health/status:
   recovery action/reason/sequence, phase and spent budgets, ACK round-trip age,
   local queue oldest-byte age, source-coordinate backlog and its availability.
   Distinguish unknown freshness from zero backlog. Preserve the last action
   separately from routine `none` observations. Server logging should record
   action changes rather than every health tick. Avoid expanding normal UI.
3. Add a capture-scoped control-progress watchdog that does not require a new
   ACK to execute. Local capture/source eligibility and socket epochs still
   fence actions. Control silence is evidence about the control path, not proof
   that audio is queued; combine it with available transport/PCM evidence and
   retain the bounded recovery budget. Never treat a delayed ACK as a new live
   measurement merely to bypass the freshness guard.
4. Evaluate repeated Mixer starvation independently of the severe 1.5-second
   transit threshold. Separate short jitter tolerance, sustained missing media,
   source clock failure and exhausted recovery. Do not lower thresholds or
   repeatedly reconnect solely because a status snapshot shows negative
   headroom. Persistent insufficient bandwidth requires a separate microphone
   bitrate/codec decision; socket replacement cannot create capacity.

Required production-code test scenarios:

| Scenario | Required outcome |
|---|---|
| Healthy audio; ACK delayed 2–5 s | No false upstream-lateness verdict or reconnect storm |
| Capture continues; both control and media stop | Watchdog executes without waiting for ACK, within its explicit deadline |
| One missing, duplicate or unmatched ACK ID | Later matching ACK uses its own snapshot; no FIFO age contamination |
| Same-capture reconnect; late old socket ACK | No consumption of current state or budget |
| Full throughput with constant 8 s lateness | Not considered recovered while freshness is still bad |
| 300–1000 ms jitter with repeated Mixer starvation | Recorded as such, not mislabeled healthy or automatically treated as clock loss |
| Hidden, muted, input-gap or stopped source | No transport recovery budget spent on source failure |
| Old browser/server without new fields | Unknown evidence remains explicit; compatible bounded behavior |
| Recovery budget exhausted; media later resumes | No infinite reconnect; recovery requires fresh usable evidence |

On Pi, run typecheck and the affected parser, runtime, browser-adapter and
recovery tests only. Deploy the receiver when Take is idle, then run the full
GitHub CI. For the next handset trial, load the new frontend and preserve one
read-only run in the existing evidence directory. Report action reasons and
stable usable intervals; raw sample counts or a successful reconnect alone are
not an acceptance criterion. Do not compare trials with different impairment
strength as a controlled A/B result.

Implementation details: at most 64 pending health records are retained. ACKs
with an ID match that record within the current capture/socket/source epoch;
a later matching ACK retires preceding requests whose replies are missing.
Legacy FIFO matching is suspended after eviction makes it ambiguous, until a
new physical socket binds. Missing or old evidence stays unknown.

While eligible capture continues, six seconds without health-ACK progress can
spend the existing one-socket-replacement budget without waiting for a reply.
A stopped source, source boundary or stale local capture observation resets or
pauses this control episode. This diagnoses control silence, not upstream
lateness. It does not guarantee service on a link without enough bandwidth.

`captureAndSender.transport.recovery` retains up to eight sequenced action
records, ACK round-trip time, control silence, queue age, optional fresh source
backlog and fresh Mixer playability/headroom. Last action survives routine
observations. Freshness-dependent fields expire after 1.5 seconds; negative
headroom is valid evidence. The server logs unseen action sequences under
`[mic-recovery]`, rather than treating each health tick as a new action.

### Robot catch-up and calibration authority

The Robot player seeks only when it is more than 450 ms off the room clock. Only
residual player offsets within ±450 ms feed the calibration tracker and content
mapping. A larger report stays in timing diagnostics but clears the tracker's
history and freshness instead of updating the mapping, so catch-up is never
taken for acoustic delay. Authority is rebuilt from fresh reports once the
offset is back in range; it does not reuse the pre-catch-up median. The
5-second reference revocation fence still applies.

### Mic Opus

`RELAY_MIC_OPUS_TRIAL=1` makes newly loaded phone pages send 48 kHz mono CBR
Opus instead of PCM16. It is off by default. Deploy the receiver before turning
it on; `/mic-codec-config` reports the flag, and an open phone keeps its codec
until it reloads. Turning the flag off and reloading the phone returns to PCM.

Opus uses the sequenced v2 registration with v3 audio packets and keeps
generation, sequence, `firstSampleIndex` and 960-sample frames. `sequence`
counts encoded frames; `firstSampleIndex` counts capture time, including PCM
dropped before encoding. The receiver orders and de-duplicates before decoding,
corrects sample positions by the encoder lookahead each packet carries, and runs
codec PLC only for lost encoded frames. The worker holds at most two pending
frames and drops a result older than 100 ms; the WebSocket audio queue budget is
about 200 ms.

The bitrate starts at 128 kbps and steps 128 → 64 → 32 kbps. It drops one step
after three seconds of new congestion rejects, media backlog over 300 ms or
queue age over 200 ms. It rises one step after 30 seconds with backlog under
100 ms, queue age under 50 ms, a playable mix and no new rejects. Changes are at
least five seconds apart, and a local-file (premixed) song stops at 64 kbps. RTT
alone never changes the bitrate. Backgrounding, input silence or loss, stale
capture, and a path or capture-generation change reset the observation window;
a new generation starts again at 128 kbps. The bitrate changes between frames
through an Opus ctl, without rebuilding the encoder or the capture. This tunes
only the Mic uplink; Listen keeps its own 96 kbps setting.

`captureAndSender.transport.codec`, `codecBitrate` and `codecBitrateReason`
(`startup`, `stable-delivery`, `congestion`, `media-backlog`) show the live
mode. `/statusz` `audio.receiverTransport.opus` reports `decodedPackets`,
`concealedPackets` and `decodeFailures` for the current Mic decoder. An invalid
payload counts as a gap in the mix and Take evidence; it does not rebuild the
decoder. The second Mic shares the decoder path, resets both codec histories on
each new media socket, and records codec rejects under
`audio.duetIngress.rejected["codec-error"]`.

Listen jumping back to live clears only its playback queue and keeps codec
history. Only a real mix-generation or transport replacement, or the PCM
fallback, retires the decoder.

`test/mic-audible-loss-matrix.test.ts` covers PCM and Opus at 32, 64 and
128 kbps under loss, burst loss, retransmission, path changes, reconnects and
loud input; concealed audio still counts as missing. On the Pi,
`RELAY_BROWSER_EXECUTABLE=/usr/bin/chromium` points the browser proofs at the
installed Chromium.
