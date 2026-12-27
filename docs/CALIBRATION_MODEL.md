# Calibration model and verification

## Coordinates and sign

The room renders backing at session sample `s` and Mic at `s + advance`.
A positive advance reads later Mic samples; it does not add a playback delay.
Source sample counters are capture-local, generation-scoped and resampled onto
the room clock before measurement. Capture holes keep their positions and count
against evidence coverage; they must not collapse time.

`boot-calibration.ts` derives the wall-time target:

```text
advance = Mic path latency - backing path latency + Robot player delta / rate
```

The delta is Robot media position minus phone media position. Only that term
is divided by playback rate. Probe path latency is already wall time. Fine
tuning is subtracted from the resulting requested advance. Buffer budgets and
the actual arrival frontier can constrain it further.

## What each strategy knows

| Strategy | Evidence | What it cannot establish |
| --- | --- | --- |
| Boot | Separate known, nonrepeating probes through phone speaker/Mic and Robot/backing; player delta | Exact one-way transit: scheduling still assumes symmetric control transit after separating client preparation |
| Content | Matching music in raw Mic and backing capture; multiband features, distinct peaks and independent agreement windows | A unique lag for every song or a phone speaker path with no usable bleed |
| Sample/song fallback | Capture sample paired with each player's media position | Speaker-to-Mic latency, phone output latency and all capture buffering |

A Mic probe match under the correlation threshold is not a measurement on its
own. Two attempts of one run that find the probe within 50 ms of each other, at
a latency a Mic has been measured at, are one; the stronger of the two is used.
A Mic match of any strength has to land where a chime can be heard, with each of
its three notes louder than its pitch was just before.

That correlation follows the shape of the whole chime, which a singer talking
over it drowns. Failed attempts are therefore also searched, between 80 and
400 ms, for how much of each note's own 30 ms is that note; the attempts of a
run are averaged. It is found or not by that share, and its confidence stays the
weak correlation. A chime that never reaches the Mic, as with headphones, is
not found this way either.

Boot provides a bounded baseline. Success or exhaustion settles that preference
and lets eligible content work proceed. A failed replacement retains fresh
confirmed authority; a provisional candidate cannot overwrite an existing
confirmed result. Candidate strategy, confirmed result provenance and the target
currently handed to the mixer are separate facts.

What the fallback cannot establish, a calibration on the same path does. Once per
song, when both are known and their difference has held still for three seconds,
`FallbackPathOffset` learns it; the fallback adds it from then on. It matters
whenever a calibration is withdrawn while the path stays the same, above all
during the eight seconds or so a new song's player offset takes to settle. The
result is still a fallback: approximate, and never calibration authority. It is
dropped with the capture, session or singer it was learned on.

`MicPathMemory` keeps it for another evening, per participant and input device
(`<takeDir>/balance/mic-paths.json`): the median over the last five captures it
was learned on stands in until this capture learns its own. An offset past 250 ms
is left out until another of the five lies within 60 ms of it. The memory is what
places a singer whose Mic hears neither the probe nor the song. It cannot know that
the singer has since plugged in other speakers or headphones.

Content analysis searches the whole lag in one measurement. On the Robot route,
the backing evidence is mapped into a stable reference frame. The live target is
the reference lag plus the committed player-delta change divided by rate. Do
not add the absolute delta again: that would count it twice.

A new song makes the applied result stale but not the measured boot path. The path
is applied again once the Robot player offset has settled, and automatic content
collection waits for that: started first, it would hold the path back until it ended.

A follower seek changes media position without resetting capture sample indices.
The observed player delta can arrive before the new backing audio. The mapper
therefore retains committed content authority until PCM evidence proves the new
boundary. A rate change invalidates the old reference conversion rather than
reinterpreting it at the new rate.

A song change withdraws content authority and puts the probe back until content
has measured the new song. What content found is not lost with it: the lag less
the player delta it was confirmed at is the path, measured later and through the
song itself, and the probe is applied with that path from then on. A result more
than 100 ms from the probe stays with its own song, since a lag half a beat off
looks like that. Another probe, capture or session starts from the probe again.

## Evidence lifetime and authority

Collection and asynchronous results are fenced by session, capture generations,
source rates and source reference generation. Cancellation invalidates delayed
answers. Content collection and worker execution have separate bounded phases;
the production validator uses the same worker adapter with its own 20-second
analysis limit. A suspect drift needs a second independent agreeing window.
Read-only authority queries do not promote results or repair provenance.

Fresh Robot mapping noise keeps its jitter hold. A new confirmed revision
bypasses that hold once, but cannot consume itself during a mapping hold.
Applying an equal lag must still retire a different old slew target;
otherwise the next frame would walk away from the newly confirmed value.

## Measurement is not audible position

There are three relevant values: the requested alignment, the advance after
buffer/frontier constraints, and the advance used by the last emitted frame.
The latter is `heardMicAdvanceMs`. During a quiet wait it differs from
`appliedMicAdvanceMs`; neither an authority label nor a matching target proves
that the new alignment has been heard.

Small alignment corrections walk at 0.2% of real time. Corrections beyond
20 ms jump, waiting up to three seconds for both crossfade legs to be quiet.
After one second the jump also takes a moment as quiet as any it has heard in
that wait, if it is soft or well under the voice: a raised Mic's room noise and
a song's bleed never fall under the fixed level.
The frontier has its own faster safety correction and can override that wait
when holding would consume audio that has not arrived.

`MicReadHead` owns a correction from request through walk/quiet wait to emitted
settlement. `timing-calibration-status.micReadHead` distinguishes
`acceptedCalibration` (target admission), `renderedCalibration` (the revision
actually used by emitted frames), and `settled` (the first complete frame that
finished the walk/quiet wait for that request). `requestId` tracks replacements
and `epoch` fences retired audio history. Nearby target updates share a bounded
quiet wait; a substantially different destination starts a fresh wait. A read-only query or a planned
frame cannot acknowledge audible output. Epoch retirement fences old frames;
replacement requests retire old motion. Inactive fallback work cannot restart
an acoustic correction's quiet wait.

`freezeFallbackAtHeard` withdraws an unheard fallback jump and stops its walk at
the last emitted fallback component. It is not used while the estimate still asks for
nearly the same move: a waiting jump then lands, and the rest is corrected after. `resetFallbackForOwner` retires the previous
singer's baseline. These are distinct from retaining measurement authority while
its media mapping is unavailable.

Recording taps the same mixed PCM that Listen receives. It neither freezes
alignment nor forces a pending jump to land early. Content collection, validation,
fallback and the main/secondary read heads continue their normal live behavior.
Only audible test probes must wait until recording ends. A Take begun before
the probe could run therefore lets content calibrate in its place, and a result
confirmed that way stands after the Take, until the song or the capture changes. Recording quality observes
any real timing error during a quiet wait; it cannot fix the WAV independently.

## Verification and physical limits

`take-listen-parity.test.ts` compares rooms with and without recording through
walks and delayed jumps, at zero and normal prebuffer. Every emitted frame must
match, and the finalized WAV payload must equal the exact Listen frames in its
addressed range. The read-head owner tests cover request supersession, cancellation,
epoch retirement and distinct accepted/emitted calibration revisions. DSP and
policy tests separately cover actual quiet-window selection and frontier safety.

The calibration, timing, boot, content, Robot mapping/transition and fallback
suites exercise sign, rate conversion, ambiguity rejection, authority retention,
context fencing, asynchronous cancellation and actual server protocol behavior.
These are deterministic PCM/protocol proofs. They do not measure present-day
phone speaker latency, Bluetooth routing, real network asymmetry or the audible
quality of every physical room. Those remain device measurements; sample/song
fallback must continue to be presented as approximate.
