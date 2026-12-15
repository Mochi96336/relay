/**
 * How far behind real time Relay's live mix reads, by default
 * (`RELAY_LIVE_PREBUFFER_MS`): the room hears everything this much later, and
 * in exchange Mic audio may arrive this much late and still be heard.
 *
 * 400 ms until 2026-12-13. On 2026-12-12 a phone paused for longer than that
 * several times a song, and 275 of the 342 packets Relay asked to have
 * repeated came back too late, after about 430 ms. The 400 dated from when
 * singers heard themselves through the room; a singing page mutes it now.
 *
 * One value for both ends. The page drops audio the mix could no longer use,
 * so a page that still thought in 400 ms would throw away what a longer
 * buffer is for.
 */
export const LIVE_PREBUFFER_MS = 600;
