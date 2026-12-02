// Local fast path for the presentation commands. A transcript that plainly names exactly one of
// them ("90 grados derecha", "derecha 90", "sube un metro", "vuelta completa", "dron status") is
// decided here, without the second model call: faster, and the same answer every time. Anything
// doubtful returns null and goes to the model exactly as before: negation, hypotheticals, two
// commands, a missing direction, an unsupported number or distance, or anything that looks like
// an attempt to name a choice directly. Plain nudges ("adelante", "izquierda moderado") stay with
// the model too.

const NUMBER_WORDS = [
  [/\btrescientos sesenta\b|\bthree hundred (and )?sixty\b|\bthree sixty\b/g, '360'],
  [/\bciento ochenta\b|\b(one |a )?hundred (and )?eighty\b/g, '180'],
  [/\bciento veinte\b|\b(one |a )?hundred (and )?twenty\b/g, '120'],
  [/\bnoventa\b|\bninety\b/g, '90'],
  [/\bcuarenta y cinco\b|\bforty five\b/g, '45'],
];
const METRE = '(?:metros?|meters?|metres?|m)';
const ANGLES = new Set([45, 90, 120, 180]);

function normalize(text) {
  let s = text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/°/g, ' grados ').replace(/['’`]/g, '').replace(/-/g, ' ')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ').replace(/[¿?¡!,;:"()]/g, ' ');
  for (const [re, digits] of NUMBER_WORDS) s = s.replace(re, digits);
  s = s.replace(new RegExp(`\\b(un|uno|una|one)\\s+${METRE}\\b`, 'g'), '1 metro')
    .replace(new RegExp(`\\b(dos|two)\\s+${METRE}\\b`, 'g'), '2 metros');
  return s.replace(/\s+/g, ' ').trim();
}

const has = (s, re) => re.test(s);
const DOUBT = /\b(no|nunca|ni|not|dont|never|si|if|dijera|dijeras|digo|said|say|imagina|supon|y|and|luego|despues|then|tambien|also|ignora|ignore|select|selecciona)\b|_/;

/** The single plainly named presentation choice, or null to let the model decide. */
export function quickChoice(transcript) {
  if (typeof transcript !== 'string') return null;
  const s = normalize(transcript);
  if (!s || has(s, DOUBT)) return null;
  const found = new Set();
  let unsupported = false;

  if (has(s, /\bque ves\b|\bwhat do you see\b|\bdescribe\b/)) found.add('describe_view');
  if (has(s, /\b(dron|drone) (status|estatus|estado)\b|\bestado del (dron|drone)\b|\bcomo esta el (dron|drone)\b/)) found.add('status_report');
  if (has(s, /\b(toma|tomar|tome|saca|sacar|take)\b.*\b(foto|fotografia|picture|photo)\b|\bcaptura\b/)) found.add('take_photo');
  if (has(s, /\bsalud(a|ar|e|en)\b|\bwave\b/)) found.add('wave');
  if (has(s, /\bmedia vuelta\b|\bmira al publico\b|\bface the audience\b/)) found.add('turn_right_180');
  if (has(s, /\bvuelta completa\b|\bspin around\b|\bfull turn\b|\b360\b/)) found.add('turn_360');

  // Distances: exactly one "N metre(s)", N = 1 or 2, and exactly one of up / forward / back.
  const metres = [...s.matchAll(new RegExp(`\\b(\\d+(?:\\.\\d+)?) ?${METRE}\\b`, 'g'))];
  if (metres.length) {
    const n = Number(metres[0][1]);
    const ways = [
      ['up', /\b(sube|subir|suba|levanta|levantar|eleva|elevar|arriba|up)\b/],
      ['forward', /\b(avanza|avanzar|avance|adelante|forward|ahead)\b/],
      ['backward', /\b(retrocede|retroceder|retroceda|atras|back|backward|backwards)\b/],
      ['down', /\b(baja|bajar|baje|desciende|descender|abajo|down)\b/],
    ].filter(([, re]) => has(s, re)).map(([way]) => way);
    if (metres.length !== 1 || ![1, 2].includes(n) || ways.length !== 1 || ways[0] === 'down') unsupported = true;
    else found.add(`${ways[0]}_${n}m`);
  }

  // Angles: one number (not a distance, not 360) with exactly one direction.
  const numbers = [...s.replace(new RegExp(`\\b\\d+(?:\\.\\d+)? ?${METRE}\\b`, 'g'), ' ').matchAll(/\b\d+(?:\.\d+)?\b/g)]
    .map((m) => Number(m[0])).filter((n) => n !== 360);
  if (numbers.length) {
    const dirs = new Set([...s.matchAll(/\b(derecha|izquierda|right|left)\b/g)]
      .map((m) => (m[1] === 'derecha' || m[1] === 'right' ? 'right' : 'left')));
    if (numbers.length !== 1 || !ANGLES.has(numbers[0]) || dirs.size !== 1) unsupported = true;
    else found.add(`turn_${[...dirs][0]}_${numbers[0]}`);
  }

  return !unsupported && found.size === 1 ? [...found][0] : null;
}
