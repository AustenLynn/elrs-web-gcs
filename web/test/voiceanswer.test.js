// The answer caption sits inside the video box, so it can never end up under the stick pads.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');
test('voice answers are a caption inside the video box', () => {
  const video = html.slice(html.indexOf('<div class="video">'), html.indexOf('<dl class="telemetry">'));
  assert.match(video, /<div id="voice-answer" class="voice-answer" role="status" aria-live="polite" hidden><\/div>/);
  assert.match(css, /\.voice-answer \{[^}]*position: absolute;[^}]*bottom: /);
  assert.match(css, /\.voice-answer\[hidden\] \{ display: none; \}/);
});

test('while recording, the button and strip say plainly that it is listening and how to finish', async () => {
  const { CATALOGS } = await import('../js/i18n.js');
  assert.equal(CATALOGS.es.send, '■ Terminar');
  assert.equal(CATALOGS.en.send, '■ Stop');
  assert.equal(CATALOGS.es['listening.tap.send'], '🔴 Habla ahora… luego toca Terminar');
});
test('iPhone speech is unlocked from the Microphone tap, never while the microphone starts recording', () => {
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const press = app.slice(app.indexOf('function voicePress('), app.indexOf('\n}\n', app.indexOf('function voicePress(')));
  assert.doesNotMatch(press, /primeSpeech/);
  assert.match(press, /stopSpeaking\(\)/);
  const prepare = app.slice(app.indexOf("$('btn-voice-prepare').addEventListener"), app.indexOf('});', app.indexOf("$('btn-voice-prepare').addEventListener")));
  assert.match(prepare, /primeSpeech\(\);[\s\S]*capture\.prepare\(\)/);
});
test('the pilot page keeps the microphone open between recordings and closes it when hidden', () => {
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  assert.match(app, /new VoiceCapture\(\{ keepOpen: true \}\)/);
  const hidden = app.slice(app.indexOf("document.addEventListener('visibilitychange'"), app.indexOf('});', app.indexOf("document.addEventListener('visibilitychange'")));
  assert.match(hidden, /capture\.closeMic\(\)/);
});
test('a folded test/calibration menu sits over the video, opened from the voice strip', () => {
  assert.match(html, /<button id="btn-voice-tests" aria-expanded="false" aria-controls="voice-tests"/);
  assert.match(html, /<div id="voice-tests" class="voice-tests" hidden>/);
  for (const choice of ['turn_right_90', 'turn_left_90', 'turn_left_120', 'turn_360', 'wave', 'up_1m', 'forward_1m', 'backward_1m', 'status_report', 'take_photo', 'describe_view'])
    assert.match(html, new RegExp(`data-voice-choice="${choice}"`), choice);
  assert.match(css, /\.voice-tests \{[^}]*position: fixed;/);
  assert.match(css, /\.voice-tests\[hidden\] \{ display: none; \}/);
});
