# Relay Architecture Boundaries

This document defines ownership boundaries that product and infrastructure code must preserve.

The rules are normative. Implementation may evolve, but a change that crosses one of these boundaries must either preserve the same ownership semantics or explicitly update this contract and its tests.

## 1. Recording lifecycle and recording history are different authorities

`TakeSession` owns exactly one live/current recording lifecycle:

- idle,
- recording,
- finalizing,
- ready or failed for the current Take.

It does **not** own durable recording history.

Durable finalized recordings belong to a recording-library/storage layer. That layer owns:

- listing previous recordings,
- reading recording metadata,
- persistence across Relay restarts,
- legacy artifact recovery,
- deletion/retention of artifact + metadata as one unit.

Starting a new Take is allowed to replace the current lifecycle record. It must not erase previously finalized recordings from durable history.

A product UI that needs comparison/history must read the recording library, not infer history from the current `TakeSession` payload or scan raw WAV files itself.

## 2. Realtime microphone evidence is local; mix health is diagnostic

The browser capture path owns realtime microphone level evidence.

The live meter may use evidence derived directly from the active local capture, such as peak/RMS measurements produced beside PCM capture. It must not depend on the server `mix-health` cadence for animation or realtime input feedback.

Server `mix-health` remains appropriate for slower derived/diagnostic information such as:

- gain recommendations,
- mix-path health,
- transport/drop evidence,
- operational diagnostics.

The server health cadence must not be increased merely to make a UI meter appear realtime.

A new microphone capture epoch must retire local level state and any server recommendation that belonged to the previous capture before accepting fresh evidence.

## 3. Product status and diagnostics are separate surfaces

Normal product UI consumes product-semantic state. Diagnostics consumes implementation evidence.

`ProductStatus` must be sufficient to tell a normal UI what user-visible problem exists without requiring that UI to read `/readyz`, raw subsystem state, logs, or technical diagnostics.

Rich product issues should carry product-facing semantics such as:

- issue code,
- severity,
- affected capability/capabilities,
- an observable cause that does not invent unavailable history,
- recovery ownership or action.

Diagnostics may expose implementation details such as routes, transport identities, sample/timing evidence, Robot lifecycle details, calibration evidence, and raw subsystem observations. Those details must not become a required intermediate navigation layer for normal product recovery.

If the product layer only knows current availability, it must describe current availability. Terms such as `disconnected`, `lost`, or other transition claims require actual transition/history evidence.

Missing song progress is timing uncertainty, not proof of inaudible or unplayable
media. PLAYING/BUFFERING needs continuing clock reports, including during handoff;
paused, cued, ended and unstarted songs do not become failed playback when the
controller leaves. Existing long-gap checks still protect new synchronized Takes
while the mix is active or recording. Handoff may display `preparing`, but
it cannot downgrade this protection for an active mix. Clock warnings affect timing; critical clock gaps also declare the restriction
on starting new recordings. Both ask users to check the playback page; they do not promise an unobserved automatic repair. System
summaries aggregate all declared issue impacts rather than infer audio failure
from the highest-priority scope. Missing current progress takes precedence over
a stored alignment result in the timing summary. The legacy room Song value
`unavailable` denotes missing clock observations; readable diagnostics describe
progress uncertainty rather than failed audio.

Hero and System issue titles share `product-issue-copy.js` and use the reported
cause before the broad compatibility code. A Robot page that is not connected, a rejected
video, delayed Mic audio and estimated timing must remain distinct. Generic
automatic guidance describes status refresh, not a recovery action without proof.

## 4. Compatibility projections stay compatibility projections

When a richer replacement is introduced for an existing product contract, the compatibility field must retain its previous runtime shape unless an intentional versioned breaking change is made.

For ProductStatus, the legacy `attention` field remains the compact highest-priority projection:

```text
{ code, scope, severity }
```

Richer issue semantics belong to `issues[]`; they must not silently widen `attention` and call that backward compatible.

## 5. UI must not reconstruct domain authority

The UI may render, localize, group, and prioritize domain output. It must not recreate authoritative domain decisions from lower-level telemetry when a product/domain contract already owns that decision.

Examples:

- recording history comes from the recording library, not filesystem guesses in the browser;
- realtime Mic level comes from local capture evidence, not a server health snapshot;
- product recovery comes from product issues/actions, not by scraping Diagnostics;
- technical evidence may explain a problem in developer tooling but does not replace the product issue contract.

## 6. Contract tests belong with the owning boundary

Architecture boundaries should be enforced at the narrowest owner rather than collected in one giant architecture test suite.

Examples:

- recording tests prove that current Take lifecycle can advance while durable history retains earlier recordings;
- browser-audio tests prove that the Mic meter uses local capture evidence and that capture epochs cannot reuse stale server recommendations;
- product-status tests prove that rich issues are self-contained while legacy compatibility fields keep their exact runtime shape.

This keeps future failures close to the code that owns the rule and avoids turning architecture validation into another cross-cutting monolith.

## 7. Timing strategy, timing authority, and the Robot route are three different facts

Timing is measured by more than one strategy, and the parts of the system that
ask about it want different questions answered. Conflating them is what lets a
correct-looking change to one gate silently contradict another.

Keep these separate:

- **Route** is a physical fact: whether this room's backing and Source are the
  Robot pair. It must not be inferred from whether a strategy is *enabled*; a
  configuration flag that turns off boot probing cannot also turn off Robot
  content authority, mapping readiness, or Robot Take quality semantics.
- **Candidate strategy** is what is being measured right now.
- **Applied authority** is what produced the result currently serving the
  mixer. `CalibrationSession` deliberately keeps the previous confirmed result
  serving while a replacement is measured, so a candidate of one kind
  alongside confirmed authority of another kind is an ordinary state, not an
  error.
- **Fallback measurement** is a settled result being retained for later use.

Provenance decisions, such as which result a validator baselines against, read
applied authority. Reading the candidate there attributes one strategy's
measurement to another.
Applied-authority reads are queries, not settlement hooks: confirmed revision
provenance is synchronized when the measurement settles, before mixer/status
observers run. Reading provenance must never be required to mutate provenance.

`ContentCalibrationCoordinator` owns content admission, validation baseline
synchronization and the settlement transaction. It synchronizes confirmed
provenance before applying alignment or publishing status. Drift promotion
prepares its slew revision before synchronous settlement, then records the
validator baseline revision without reseeding its diagnostics. Measurement and
validation retain their own PCM windows, analysis cancellation and evidence
checks. `BootProbeCoordinator` owns the separate probe transaction; physical
transport and mapper readiness remain ports supplied by the server.

`CalibrationCoordinator` owns the shared schedule: service collection, expire
probe requests, retire inherited route authority, synchronize alignment, analyze
and request probes, reapply the boot baseline, reconcile content mapping, then
admit content work. It also owns manual boot replacement and immediate legacy
route retirement. The server takes its periodic mix-health snapshot after this
transaction so telemetry sees the alignment settled by that tick.

The same coordinator owns measurement/probe/validator invalidation when a
capture, Mic owner, source reference or session changes. Capture replacement
retires pending analysis immediately even without live backing, while retaining
confirmed history and retry metadata. Owner/route retirement also resets
strategy and retry metadata. Content mapping revocation leaves independent boot
pipeline evidence available. Physical adapters advance Source/capture identity
and reset mapper coordinates before invoking these transactions; they retain
transport, recording-quality and audio-session lifecycle authority.

`CalibrationAlignment` owns the last revision accepted by the mixer, validity
sampling, application/hold/revocation and boot-baseline reapplication. A revision
held by mapping readiness remains pending until that mapping becomes applicable.
The desired-lag query is read-only. An unchanged target acknowledges a new
revision only when both the current lag and pending slew target match it;
otherwise the old target must be retired. Ordinary same-revision Robot mapping
noise retains its jitter hold.

`MicReadHead` owns each singer's alignment requests, walk targets, quiet waits,
withdrawal, epoch retirement and emitted settlement receipts. `MicTrack` supplies
PCM/quiet evidence and frontier safety; it does not maintain a second correction
lifecycle. A fallback withdrawal freezes its last emitted component and cannot
withdraw acoustic authority. A new Mic owner resets that fallback baseline.
Queries return snapshots and cannot acknowledge output. A calibration receipt
names the accepted revision and the first complete emitted frame that settled
its effective target; accepting or planning a target alone cannot produce it.
Background fallback work cannot restart a foreground calibration's quiet wait.

A Take is a passive tap on the same room PCM sent to listeners. Starting or
stopping recording cannot force a read-head jump, stop a walk, or stand down
passive measurement. Main and secondary voices keep their normal live correction
policies during recording. Gaps, frontier safety and normal quiet-wait transitions
are recorded exactly as listeners receive them within the addressed sample range.

### A measurement is a stage only if it occupies the room

Timing is measured by strategies that cost the room very different things, and
product state must follow the cost, not the word "calibration".

- The **boot probe** plays its own chimes through the phone and the Robot
  output and needs both captures to itself. While it runs the room really is
  getting ready, so it is a preparation stage: the lifecycle says `preparing`
  and a Take waits for it.
- **Content calibration** is a tap on audio the room is already making. It
  changes nothing the singer hears and holds nothing up, so presenting the room
  as preparing - or refusing a Take - would be describing a measurement rather
  than the room.

The same distinction decides what the timing surface reports. A background run
deliberately leaves the previous confirmed result serving the mixer, so the
room's timing state is that applied authority; `calibrating` is the honest
answer only while nothing trustworthy is applied, where it also outranks
`stale`/`fallback`, whose recovery is the recalibration already running.

Content collection and validation continue through a Take. Their confirmed
corrections reach the shared Listen/Take mix through the normal read-head policy.
Audible boot probes are different: they must not inject test sounds into an
active recording. Their start gate remains Take-aware, while reapplication of
already-measured pipeline evidence is passive and may follow live player drift.

### Strategy preference is bounded and terminates both ways

A bounded fast strategy is a baseline, not a gate on the strategies that
replace it. Anything that waits for such a strategy must wait for it to
**settle** - produce a usable result, or spend its bounded attempts - never for
it to *fail*. A gate keyed on failure never opens on the healthy path.

A bounded run must also be able to reach a terminal state from every topology
it is admitted in. Admitting one leg of a multi-leg measurement whose other leg
cannot exist produces a run that waits forever without spending an attempt.
Automatic scheduling and product-advertised actions must share one admission
policy rather than growing a second, laxer copy.

### Revoking a media mapping is one transaction

Every event that invalidates the Robot content mapping performs the *same*
teardown. Differences between callers belong in that transaction's parameters,
not in which steps each call site remembers.

Three of those steps are easy to omit and expensive to miss:

- **Invalidating the reference frame.** Clearing a mapping without advancing
  the generation it is scoped to leaves the confirmed result still matching the
  live context, so it becomes eligible to be re-applied as soon as new
  telemetry makes the mapper ready. A fail-closed fence has to fail closed.
- **Aborting a pending analysis.** Analysis is asynchronous and its promotion is
  stamped with the context that is live when the worker answers, not when the
  audio was captured. Any generation change that outlives a running analysis
  promotes evidence measured in a frame that no longer exists.
- **Resetting the second Mic's measurement.** It listens to the same backing, so
  a window left open across the change mixes two places in the song.

### Browser Mic resources belong to one session

PublisherSession owns the active track, context, encoder, capture graph and
control socket. Stop revokes their authority synchronously, then closes the
captured resources once. Prepared startup resources remain with MicStartupGate
until the session accepts them; cancelling never waits for a browser permission
prompt that cannot be aborted.

Graph and context recovery share one capture-scoped operation. A replacement
session may start while retired cleanup finishes. Terminal completion uses the
stable session identity as well as the revocation epoch, so an old close cannot
publish Mic ended for the replacement or unmute its Listen path. Lifecycle events
report that state; they do not allocate session identities.

### Playback handoff owns target preparation and audibility

PlaybackHandoff owns the target's preparation, readiness, commit, realignment,
rollback and completion. Its mute provenance belongs to a physical player and
survives replacement preparation. Commit must mute before it can load or play;
only the explicit matching completion packet may request restored audibility.
The local Take-review guard still has the final say about that device's sound.

Initialization checks identity before constructing a player. Delayed work is
scoped to both the handoff and the phase entry: retrying the same handoff cannot
revive an old commit watchdog. Fresh timeline samples replace pending samples
without extending the proof deadline. DOM, API construction, room commands and
outgoing-release authority remain adapters with their own boundaries.

### Room song intent and iframe preparation have separate clocks

`shared/song-playback-target.js` is the common handoff/reload target policy.
PLAYING/BUFFERING rooms transfer only with a real PLAYING media clock. Dormant
rooms transfer a CUED controller: preparing an iframe does not require decoding
the terminal seconds, restarting an ended song or changing PAUSED into ENDED.
If a song naturally ends during preparation or commit, the server refreshes the
target to CUED inside the original deadline. Moving holdover can buffer and
resume, while a dormant holdover cannot turn buffering into a new Play intent.
The next Play on an ended song prepares Replay from zero. Paused positions,
including short clips and positions near the end, keep their logical value.

SongSession retains the logical room state while the exact promoted transport is
parked. Its setup telemetry is projected before the room command gate; raw media
still proves a moving handoff. A parked iframe's zero-second CUED reading never
rewinds the room. Play applies the logical position explicitly; only authorized media proof
retires the dormant representation in the same accepted update; rejected telemetry
cannot consume it. An explicit position-bearing command supersedes reload
continuation, including reloading the same video. A failed Play keeps the dormant
representation available for retry. Only a newer generation of the same
logical transport can use dormant reload continuation.

`YouTubePlaybackTarget` owns the physical load/cue/seek/rate/play/pause sequence
for preparation, prewarm, commands and reload. Commands request state; subsequent
observations establish it. Outstanding requests are bounded, phase retirement
invalidates future work, and state-only commands have no implicit seek authority. Observed convergence
releases native Pause/rate changes and natural completion; a newer user intent
retires the older target before its next callback can apply anything. Sampling
detects native mutations before reconciliation can overwrite their evidence,
including gestures while the older target has not yet converged.
Audibility, authority and deadlines stay with their owners. Player construction
checks the operation's identity after API loading, and cold commands wait for
`onReady` instead of treating an initializing iframe as a failure.

Retiring JavaScript does not cancel media requests already posted to YouTube.
When CUED replaces a player that requested media, the browser owner mutes and
destroys the old iframe and mounts a fresh one. This also applies when natural
completion refreshes a moving commit; readiness is acknowledged again inside
the original server deadline. The handoff's original mute preference survives
replacement. All iframe callbacks are generation-fenced, including Ready, Error
and AutoplayBlocked. Completion releases the handoff mutation context so native
Play can immediately create the next intent. This isolation avoids guessing
whether PLAYING came from an obsolete Load or a user's native Play gesture.

The Mic owner may replace the song during or after a failed transfer. Load still
checks identity, revision and causal command ordering. Only acceptance cancels
the old handoff, and cancellation precedes the new apply on the target socket.
Other participants and ordinary playback mutations keep their authority gates.
Choosing a replacement remains visible while the old video is preparing.

The deterministic contract tests exercise both domain and browser owners. The
opt-in `test/browser/youtube-playback.spec.mjs` checks the physical adapter against
YouTube's real iframe, including a one-second clip and autoplay recovery through
the visible native Play button. It requires `RELAY_REAL_YOUTUBE=1` and browser tools.
The reverse-order fault tests deliberately finish an old Load after a successful
new CUED, even after destroying its fake iframe. Real-YouTube owner tests use the
production browser module to check iframe removal, video/state/mute before and
after completion, and native Play on the new iframe. These real tests verify
physical isolation; they do not claim YouTube reproduced the injected ordering.

The server and browser must be updated together for CUED dormant handoffs.
Reload pages carrying the previous build before exercising this protocol change;
the existing build notification identifies them. No active Mic is interrupted
automatically.

### Evidence length is not evidence

Capture collectors keep missing PCM as zeros so sample positions stay truthful.
A window's length is therefore its span, not the amount of audio in it. Every
consumer that hands a window to a correlator must bound the gap as well as the
span, and all of them must use the same bound.

### A room has one source discontinuity authority

Only the transport that currently owns playback may report a seek that
invalidates mapping and calibration. A development adapter holds that authority
only while no production Source does.

## 8. Codec history, capture time and playback queues have separate boundaries

Mic Opus packet sequence counts encoder calls. Capture sample positions also
include PCM dropped before encoding. Only a missing encoded packet advances
decoder loss concealment; a capture-time hole alone cannot make that decision.
`OpusMicDecoder` owns that history, decoder failure accounting and look-ahead
placement for both singers. Invalid codec data rolls back the decode attempt
and conceals that encoded slot, without resetting the next good packet or
presenting concealment as received audio.

Transport admission precedes stateful decoding. Identity, generation, sequence,
sample overlap and live authority must all pass before touching codec state.
The primary receiver orders and deduplicates before decoding. B's single
WebSocket refuses late Opus packets rather than rewinding its decoder. Each
newly claimed B socket starts both encoder and decoder history afresh, while
the acoustic capture clock and its positions continue.

A listener-specific gap abandons queued playback, not the shared room encoder's
history. Listen retains its decoder across that gap and maps returned samples
through bounded, admitted input spans: WebCodecs timestamps may compress a
gap and cannot own the mix position. Pending pre-gap output is consumed for
codec continuity but never played after the live-edge jump. Stream/transport
retirement and a switch to PCM discard the instance and all its pending spans.

Audible concealment has the same separation internally: LPC prediction history
stays linear; output energy matching and peak limits do not feed back into the
filter. Concealed noise must remain noise rather than a clipping limit cycle.
Every concealed sample remains missing evidence for calibration and Take.

Realtime transport budgets measure time at the active codec rate, including the
next packet before it is queued. B uses the same WebSocket budget as the primary
Mic rather than retaining a PCM-sized byte ceiling after switching to Opus.
