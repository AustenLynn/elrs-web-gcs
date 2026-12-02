import assert from 'node:assert/strict';
import { test } from 'node:test';
const info = await import('../js/voiceinfo.js').catch(() => ({}));

test('spoken status in Spanish and English from the page telemetry', () => {
  assert.equal(typeof info.statusSentence, 'function');
  const telemetry = { state: 'DISARMED', battery: { voltage: 7.38, remainingPct: 82 }, link: { upLq: 100 }, flightMode: 'S-NORMAL' };
  assert.equal(info.statusSentence({ lang: 'es', ...telemetry }),
    'Estado del dron: desarmado. Batería 7,4 voltios, 82 por ciento. Enlace de radio al 100 por ciento. Modo Normal, velocidad lenta.');
  assert.equal(info.statusSentence({ lang: 'en', ...telemetry, state: 'ARMED', flightMode: 'F-SPORT' }),
    'Drone status: armed. Battery 7.4 volts, 82 percent. Radio link 100 percent. Sport mode, fast speed.');
});
test('spoken status says what is missing instead of inventing values', () => {
  assert.equal(info.statusSentence({ lang: 'es', state: undefined, battery: null, link: null, flightMode: null }),
    'Estado del dron: sin datos. Sin datos de batería. Sin enlace de radio.');
  assert.equal(info.statusSentence({ lang: 'en', state: 'FAILSAFE', battery: { voltage: 7.0, remainingPct: 0 }, link: { upLq: 0 }, flightMode: 'S-TURTLE' }),
    'Drone status: in failsafe. Battery 7.0 volts. No radio link. Turtle mode.');
});
test('photo names are sortable local timestamps', () => {
  assert.equal(info.photoName(new Date(2026, 11, 1, 9, 5, 7)), 'dron-20261201-090507.jpg');
});
test('describeFrame posts the JPEG with the pilot voice session and returns the text', async () => {
  assert.equal(typeof info.describeFrame, 'function');
  let seen;
  const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });
  const text = await info.describeFrame({ blob, lang: 'en', session: { session: 42, capability: 'cap' },
    fetchImpl: async (url, init) => { seen = { url, ...init }; return { ok: true, json: async () => ({ text: 'A table.' }) }; } });
  assert.equal(text, 'A table.');
  assert.equal(seen.url, '/voice/describe');
  assert.equal(seen.method, 'POST');
  assert.deepEqual(seen.headers, { 'Content-Type': 'image/jpeg', 'X-Voice-Session': '42', 'X-Voice-Capability': 'cap', 'X-Voice-Lang': 'en' });
  assert.equal(seen.body, blob);
});
test('describeFrame turns failures into short error codes', async () => {
  const blob = new Blob(['x']);
  const run = (reply) => info.describeFrame({ blob, lang: 'es', session: { session: 1, capability: 'c' }, fetchImpl: async () => reply });
  await assert.rejects(run({ ok: false, json: async () => ({ error: 'provider_unconfigured' }) }), { message: 'provider_unconfigured' });
  await assert.rejects(run({ ok: false, json: async () => ({ error: '<script>' }) }), { message: 'request_failed' });
  await assert.rejects(run({ ok: true, json: async () => ({ text: '' }) }), { message: 'invalid_result' });
  await assert.rejects(info.describeFrame({ blob, lang: 'es', session: null, fetchImpl: async () => assert.fail() }), { message: 'forbidden' });
});
test('speak uses the page language and a matching voice, and stops what was playing', () => {
  const spoken = [];
  let canceled = 0;
  class Utterance { constructor(text) { this.text = text; } }
  const synth = { cancel: () => canceled++, speak: (u) => spoken.push(u), getVoices: () => [{ lang: 'en-US', name: 'E' }, { lang: 'es-MX', name: 'M' }] };
  assert.equal(info.speak('Hola', 'es', { synth, Utterance }), true);
  assert.deepEqual([spoken[0].text, spoken[0].lang, spoken[0].voice.name, canceled], ['Hola', 'es-MX', 'M', 1]);
  assert.equal(info.speak('Hi', 'en', { synth: undefined, Utterance }), false);
  info.stopSpeaking({ synth });
  assert.equal(canceled, 2);
});
test('primeSpeech unlocks iPhone speech from the tap: stops what plays, then a silent utterance', () => {
  assert.equal(typeof info.primeSpeech, 'function');
  const calls = [];
  class Utterance { constructor(text) { this.text = text; } }
  const synth = { cancel: () => calls.push('cancel'), speak: (u) => calls.push(['speak', u.text, u.volume]) };
  assert.equal(info.primeSpeech({ synth, Utterance }), true);
  assert.deepEqual(calls, ['cancel', ['speak', ' ', 0]]);
  assert.equal(info.primeSpeech({ synth: undefined, Utterance }), false);
});
