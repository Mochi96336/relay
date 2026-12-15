import { PROBE_NOTES } from '../../src/calibration-probe.js';

/** Peak of a voice talked or sung over the chime, as in the captures that failed on 2026-12-12. */
const VOICE_PEAK = 3_700;

/**
 * 3.5 s of someone talking over the chime: syllables on a gliding pitch with
 * harmonics through the chime's range, breath between them, and the chime the
 * page plays, `belowVoiceDb` under the voice's peak, if any.
 */
export function talkingOver({ sampleRate, seed, targetOffset, chime }: {
  sampleRate: number; seed: number; targetOffset: number;
  chime: { latencyMs: number; belowVoiceDb: number } | null;
}) {
  let state = (seed * 2_654_435_761) >>> 0;
  const random = () => { state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0; return state / 2 ** 32; };
  const sound = new Float64Array(Math.round(sampleRate * 3.5));
  for (let at = Math.round(random() * 0.1 * sampleRate); at < sound.length;) {
    const length = Math.round((0.12 + random() * 0.3) * sampleRate);
    const pitch = 110 + random() * 260, glide = (random() - 0.5) * 60, loud = 0.3 + random() * 0.7;
    let phase = 0;
    for (let i = 0; i < length && at + i < sound.length; i++) {
      phase += 2 * Math.PI * (pitch + glide * i / length) / sampleRate;
      let value = (random() - 0.5) * 0.3;
      for (let harmonic = 1; harmonic <= 12; harmonic++) value += Math.sin(phase * harmonic + harmonic) / harmonic ** 0.8;
      sound[at + i]! += value * loud * Math.sin(Math.PI * i / length);
    }
    at += length + Math.round(random() * 0.12 * sampleRate);
  }
  const peak = sound.reduce((highest, value) => Math.max(highest, Math.abs(value)), 0);
  for (let i = 0; i < sound.length; i++) sound[i] = sound[i]! * VOICE_PEAK / peak + (random() - 0.5) * 20;
  if (chime) {
    const loudest = Math.max(...PROBE_NOTES.map((note) => note.gain));
    const level = VOICE_PEAK * 10 ** (-chime.belowVoiceDb / 20) / loudest;
    for (const note of PROBE_NOTES) {
      const start = targetOffset + Math.round((chime.latencyMs + note.offsetMs) * sampleRate / 1000);
      // The page's envelope: 4 ms up, then down to nothing at 105 ms.
      for (let i = 0; i < sampleRate * 0.105; i++) {
        const seconds = i / sampleRate;
        const envelope = seconds < 0.004 ? 1e-4 * (note.gain / 1e-4) ** (seconds / 0.004)
          : note.gain * (1e-4 / note.gain) ** ((seconds - 0.004) / 0.101);
        sound[start + i]! += level * envelope * Math.sin(2 * Math.PI * note.frequencyHz * seconds);
      }
    }
  }
  return Int16Array.from(sound, (value) => Math.max(-32_768, Math.min(32_767, Math.round(value))));
}
