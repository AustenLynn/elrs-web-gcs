// Voice commands that never move the aircraft: a spoken status, a photo of the FPV video,
// and an AI description of what the camera sees (one frame sent to the gateway).
// Pure helpers plus thin browser wrappers; the page decides when to call them.

const WORDS = {
  es: {
    status: 'Estado del dron', unknown: 'sin datos',
    states: { ARMED: 'armado', DISARMED: 'desarmado', FAILSAFE: 'en failsafe', HOLD: 'manteniendo posición', LANDING: 'aterrizando' },
    battery: (v, pct) => `Batería ${v} voltios${pct ? `, ${pct} por ciento` : ''}`, noBattery: 'Sin datos de batería',
    link: (lq) => `Enlace de radio al ${lq} por ciento`, noLink: 'Sin enlace de radio',
    modes: { NORMAL: 'Modo Normal', SPORT: 'Modo Sport', MANUAL: 'Modo Manual' }, turtle: 'Modo tortuga',
    speeds: { S: 'velocidad lenta', M: 'velocidad media', F: 'velocidad rápida' },
    decimal: ',',
  },
  en: {
    status: 'Drone status', unknown: 'unknown',
    states: { ARMED: 'armed', DISARMED: 'disarmed', FAILSAFE: 'in failsafe', HOLD: 'holding position', LANDING: 'landing' },
    battery: (v, pct) => `Battery ${v} volts${pct ? `, ${pct} percent` : ''}`, noBattery: 'No battery data',
    link: (lq) => `Radio link ${lq} percent`, noLink: 'No radio link',
    modes: { NORMAL: 'Normal mode', SPORT: 'Sport mode', MANUAL: 'Manual mode' }, turtle: 'Turtle mode',
    speeds: { S: 'slow speed', M: 'medium speed', F: 'fast speed' },
    decimal: '.',
  },
};
const AQUILA_REPORT = /^([SMF])-(NORMAL|SPORT|MANUAL|TURTLE)$/;

/** One sentence per fact, read aloud. Missing telemetry is said, never guessed. */
export function statusSentence({ lang, state, battery, link, flightMode }) {
  const w = WORDS[lang] ?? WORDS.en;
  const parts = [`${w.status}: ${w.states[state] ?? w.unknown}`];
  if (Number.isFinite(battery?.voltage)) {
    const pct = Number.isFinite(battery.remainingPct) && battery.remainingPct > 0 ? Math.round(battery.remainingPct) : null;
    parts.push(w.battery(battery.voltage.toFixed(1).replace('.', w.decimal), pct));
  } else parts.push(w.noBattery);
  parts.push(Number.isFinite(link?.upLq) && link.upLq > 0 ? w.link(Math.round(link.upLq)) : w.noLink);
  const m = AQUILA_REPORT.exec(flightMode ?? '');
  if (m) parts.push(m[2] === 'TURTLE' ? w.turtle : `${w.modes[m[2]]}, ${w.speeds[m[1]]}`);
  return `${parts.join('. ')}.`;
}

const pad = (n) => String(n).padStart(2, '0');
export const photoName = (d) =>
  `dron-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.jpg`;

/** The current video picture as a JPEG, or null when no video is playing. */
export function grabFrame(video, { quality = 0.85, doc = globalThis.document } = {}) {
  if (!video?.videoWidth || !video.videoHeight) return Promise.resolve(null);
  const canvas = doc.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality));
}

/** Saves a blob through the browser's download (phones keep it in Downloads / Files). */
export function saveBlob(blob, name, { doc = globalThis.document, urls = globalThis.URL } = {}) {
  const href = urls.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = href;
  a.download = name;
  doc.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => urls.revokeObjectURL(href), 10000);
}

/** POST one frame to /voice/describe as the active pilot. Throws Error(code). */
export async function describeFrame({ blob, lang, session, fetchImpl = (...args) => globalThis.fetch(...args) }) {
  if (!session?.session || !session.capability) throw new Error('forbidden');
  const response = await fetchImpl('/voice/describe', {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg', 'X-Voice-Session': String(session.session), 'X-Voice-Capability': session.capability, 'X-Voice-Lang': lang },
    body: blob,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === 'string' && /^[a-z_]{1,64}$/.test(data.error) ? data.error : 'request_failed');
  if (typeof data.text !== 'string' || !data.text.trim() || data.text.length > 600) throw new Error('invalid_result');
  return data.text.trim();
}

const SPEECH_LANG = { es: 'es-MX', en: 'en-US' };
const speechApi = () => ({ synth: globalThis.speechSynthesis, Utterance: globalThis.SpeechSynthesisUtterance });

/** Reads text aloud in the page language. Returns false when the browser cannot speak. */
export function speak(text, lang, { synth, Utterance } = speechApi()) {
  if (!synth || !Utterance) return false;
  synth.cancel();
  const utterance = new Utterance(text);
  utterance.lang = SPEECH_LANG[lang] ?? 'en-US';
  const voices = synth.getVoices?.() ?? [];
  utterance.voice = voices.find((v) => v.lang === utterance.lang) ?? voices.find((v) => v.lang?.startsWith(`${lang}-`)) ?? null;
  synth.speak(utterance);
  return true;
}

/** Call from the tap that starts a recording. iOS only lets a page speak after speech was started
 *  by a user gesture, and the answer arrives seconds later: a silent utterance now unlocks it.
 *  It also stops any answer still playing, so the microphone does not hear the page. */
export function primeSpeech({ synth, Utterance } = speechApi()) {
  if (!synth || !Utterance) return false;
  synth.cancel();
  const silent = new Utterance(' ');
  silent.volume = 0;
  synth.speak(silent);
  return true;
}

/** Silences the page before the microphone records, so it does not hear itself. */
export function stopSpeaking({ synth } = speechApi()) {
  synth?.cancel();
}
