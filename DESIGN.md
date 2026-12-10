# Relay Design Principles

This document records how the Live page is meant to look and behave, and why.

The rules are normative, in the same way as [ARCHITECTURE_BOUNDARIES.md](ARCHITECTURE_BOUNDARIES.md). A change that breaks one must either keep the reason it protects or update this document.

Values such as sizes and colours are not repeated here. They live as tokens in `public/style.css`, and `npm run lint:css` holds the CSS to them, so this file and the CSS cannot drift apart.

Most rules apply the owner's cross-project design constitution (`Mochi96336/design-constitution`, cited below as *Constitution §n*) to a live, phone-first singing room. Rules marked *owner* are decisions the owner made for Relay itself.

## 0. Precise and pure

Solve each problem with the smallest exact change. Add nothing that makes something new: no processing that creates new sound, no element that only exists to look consistent. Prefer removing to adding. Each thing appears in one place.

*Constitution §0; owner, 2026-11-30.*

## 1. One protagonist, chosen by the room's state

At any moment the page has one subject. Everything else takes the weight its relation to that subject earns.

| State | Protagonist |
|---|---|
| Listening to a song | the song: its card, artwork and title |
| Singing (own Mic live) | the voice: the Mic state and its live waveform |
| Changing the song | the link field and Load |
| Lyrics open | the lyrics |
| Empty room | taking the Mic |

Large type and the accent belong to the current protagonist only (§4).

*Constitution §1.*

## 2. One card

The song card is the only boxed surface on the page. It reads as the protagonist while listening and as a small player.

Everything else is open and typographic. Separate things with spacing first, then alignment, then type, and only then with a hairline rule. A new region of content does not get a border, a fill and a radius of its own.

- Buttons are controls, not surfaces; §3 decides their shape.
- Sheets and popovers that someone opens float over the page and are not part of it.
- A field stays underlined even when a filled commit button sits beside it.
- Do not box a status, a hint or a group of settings to set it apart.

*Constitution §2; owner, 2026-12-02 ("not a second card").*

## 3. A difference in look is a difference in meaning

Two controls look different only if they do different kinds of things, and they look alike only if they do the same kind of thing.

- **Commit actions** change who holds the room or what the room plays: Take Mic, Take second Mic, confirm takeover, Load. Each is the one strong mark of its place, never a pill. Take Mic is the line the Mic is drawn on, with the whole band to press. When this phone still holds the Mic but its capture has stopped, the same line says Retry Mic. Take second Mic and Release second Mic are strong words at the end of the sentence that names who sings. Load is the link field's own arrow. A takeover is confirmed inside the More menu, under the item that asked, as the commit word in full ink beside a muted Cancel: the menu is already the surface, so neither gets a fill.
- **Taking over lives in the More menu.** Take over Mic and Take over second Mic stop someone who is singing, so they never sit on the stage beside that singer's band.
- **Record is the deliberate exception.** It commits too, but it is pressed while someone sings, when the voice is the protagonist (§1). So it stays visually quiet: a typographic action in a stable 44 px row. Stop becomes a text action once elapsed time shows.
- **Context and mode actions** change only this device's view, or enter or leave a mode: Lyrics, Change song and its Cancel, Release Mic, Cancel, the room-sound toggle and language. They are typographic text actions, with no fill and no capsule. They get a 44 px touch area, but their visible shape stays text.
- **Playing a sound on this phone** is one transport wherever it is, for the local file and for a recording under review (`media-transport.js`): a play glyph, the sound's waveform lit up to the position, and the muted time played and time left under the line's two ends. The waveform is the thing itself (§5), so it takes the line's place rather than adding to it; until the shape is known it is a plain line. The browser's own audio player never shows: the browser decides its look, a light capsule on a dark page, and its menu repeats Download.
- Change song affects the whole room, but pressing it only opens the editor. The commit is Load, so the weight belongs on Load.

`test/action-language-contract.test.ts` pins the commit buttons, Record, Stop and most of the text actions.

*Constitution §6.*

## 4. The accent is scarce

The accent colour marks the one thing the protagonist asks for now: the commit action of the moment, or the state a person must act on. It is not used to decorate, to show that something is healthy, or for two equal things at once. Muted ink carries support text, coordinates and provenance.

*Constitution §5.*

## 5. Object first, readout second

Show the thing before its numbers. The song comes before its time and playback status, and the voice before its level. The Live page shows product status. Implementation diagnostics belong to System, as [ARCHITECTURE_BOUNDARIES.md](ARCHITECTURE_BOUNDARIES.md) §3 requires.

*Constitution §4.*

## 6. Transient state does not move the page

A state that comes and goes, such as a hint, a warning or a recovery note, does not push content down and pull it back.

- **Put it on the thing it is about.** When the browser holds room sound back, the silent thing says so, the way a muted video does: a speaker over the song artwork and a line under the time. With no song, the line sits under the live Mic copy. It does not sit in a banner above the stage.
- **Show it once, in its final place.** If the page does not yet know where a state belongs, for example before the song stage has its first room state, it waits. It does not show the state in one place and then move it to another.
- **Fade at scroll edges.** Content cut at a scroll edge fades there, at both the top and the bottom, so no line is cut in half against a control.

*Owner, 2026-12-02.*

## 7. Motion follows state

No state change means no autonomous motion. A change of state may fade or ease. Live audio may drive its own trace, as the Mic waveform does, because the motion is the signal. Nothing pulses, loops or drifts while the room is still.

*Constitution §6.*

## 8. Nothing stops the room

The page never opens anything on its own that blocks it. Sheets and popovers open only when someone presses for them, and close the same way. Someone who arrives to sing reaches Take Mic without dismissing anything. A press anywhere on the page counts as the first interaction a browser requires before it plays sound.

## 9. Words state the cause

A warning or status names what is happening and why. It does not add advice text. For example, the narrowband Mic warning (#755) says the Mic is narrowband and does not tell the singer what to buy. Every visible string exists in both locales in `public/live-i18n.js`.

*Owner, 2026-12-01.*

## 10. Touch first

- The page is composed for a phone first. A wider screen gets its own arrangement, not a scaled phone.
- Every control a person presses is at least 44 px in both directions, including text actions.
- Spacing between neighbours is deliberate. A control never sits flush against the card or another control.
- A device's first tap anywhere starts room sound. The tap does not have to land on the sound control.

*Constitution §7.*

## 11. Tokens

A visual value that repeats across the page is a token on `:root` in `public/style.css`, and `.stylelintrc.json` rejects any other value for it.

| Token family | Steps | Used for |
|---|---|---|
| Corner radius | `--radius-card`, `--radius-control`, `--radius-sheet`, `--radius-round`; `0` for square corners on purpose | card: the song card, the player, popovers; control: buttons, fields, notices, thumbnails; sheet: the top corners of bottom sheets; round: pills, avatars, slider thumbs |

To add a family (colour, font size, spacing):

1. Define its few steps on `:root` and name each step for its use, not its value.
2. Move every existing declaration onto a step.
3. Add the property to `.stylelintrc.json`.

Choosing which step each place belongs to is the design decision. The lint only keeps that decision from eroding.

## 12. Checking a change

- Look at every state the change touches, at phone width, before calling it done. The states include an empty room, a listener during a song, changing the song, lyrics open and scrolled, singing, and sound held back.
- `/design-lab` shows the Live page in every state the CI fixture driver knows, one at a time or side by side, with long names or a crowded room. Open it on a phone. A state the Lab lacks belongs in `test/fixtures/live-visual-bootstrap.js`, which adds it to CI's screenshots as well.
- The Lab's check mode marks controls under 44 px, capsules, boxes besides the song card, every use of the accent, and content past the screen edge. A mark is a place to look, not a verdict.
- Check on a real phone whenever typography matters. The Pi's headless fonts are not the phone's: letter spacing and CJK glyph widths differ.
- A sound-changing change still needs its offline A/B. This document covers only what people see.

## Known departures

The page does not meet these rules everywhere yet. Fix one, then remove it from this list.

- **Change song is a capsule** (`song-surface.css`), against §3. It should be a text action like Lyrics.
- **The name button in People** (`#identity-name`) measures 16 × 14 px, against §10.
- **Release Mic is 29 px tall** while singing, against §10. Text actions keep their visible shape but still get a 44 px touch area.
- **Record is 40 px wide**, against §10.
- **Done in System is a capsule**, against §3, and 34 px wide, against §10.
- **The People popover starts 2 px past the left edge of the screen.**
- **A wide screen shows the phone column**, 520 px and centred, against §10. Only lyrics use the width: when fewer than six lines fit in the column, they sit beside the room, from the Song row down to the Mic's sentence.
