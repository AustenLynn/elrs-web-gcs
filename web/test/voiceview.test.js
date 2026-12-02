import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setLanguage } from '../js/i18n.js';
const view = await import('../js/voiceview.js').catch(()=>({}));
test('visible readiness and errors follow locale while transcript stays literal', () => {
  assert.equal(typeof view.voiceFeedback,'function');
  const state={phase:'idle',error:'not_ready',reason:'not_normal',transcript:'<b>avanza</b>',choice:'none'};
  setLanguage('es');
  assert.equal(view.voiceFeedback(state).text,'Sin acción: Selecciona Normal');
  setLanguage('en');
  const result=view.voiceFeedback(state);
  assert.equal(result.text,'No action: Select Normal');
  assert.equal(result.title,'Select Normal mode and wait for confirmation.');
  assert.equal(result.transcript,'<b>avanza</b>');
  assert.equal(view.voiceFeedback({...state,error:'capture_failed'}).text,'No action: Microphone recording failed');
  assert.equal(view.voiceFeedback({...state,error:'unexpected_code'}).text,'No action: Voice request failed; try again');
});
test('recording guidance and interpreted choices translate without altering choices', () => {
  assert.equal(typeof view.voiceFeedback,'function');
  setLanguage('en');
  const state={phase:'recording',choice:'forward_short',transcript:'avanza'};
  assert.equal(view.voiceFeedback(state,{owner:'button',config:{shortMs:250}}).text,'🔴 Speak now… then tap Stop');
  assert.equal(view.voiceFeedback(state,{config:{shortMs:250}}).action,'Forward · short · 250 ms');
  assert.equal(state.choice,'forward_short');
});
test('presentation commands are labelled, with turn durations from the calibration', () => {
  setLanguage('es');
  const turn = { strength: 300, degPerS: 90 };
  const action = (choice, config) => view.voiceFeedback({ phase: 'ready', choice, transcript: 'x' }, { config }).action;
  assert.equal(action('turn_360', { turn }), 'Vuelta completa (360°) · 4000 ms');
  assert.equal(action('wave', { turn }), 'Saludo · 888 ms');
  assert.equal(action('turn_left_90', {}), 'Gira 90° a la izquierda · sin calibrar');
  assert.equal(action('describe_view', {}), '¿Qué ves? (IA)');
  setLanguage('en');
  assert.equal(action('turn_right_180', { turn }), 'Turn right 180° · 2000 ms');
  assert.equal(action('turn_left_120', { turn }), 'Turn left 120° · 1333 ms');
  assert.equal(action('status_report', {}), 'Drone status');
  assert.equal(action('take_photo', {}), 'Photo');
  assert.equal(view.voiceFeedback({ phase: 'idle', error: 'turn_uncalibrated', choice: 'turn_360' }).text, 'No action: Turn not calibrated (voice.turn)');
});
test('distance commands are labelled with their calibrated duration', () => {
  const action = (choice, config) => view.voiceFeedback({ phase: 'ready', choice, transcript: 'x' }, { config }).action;
  const config = { move: { strength: 300, mPerS: 1 }, climb: { strength: 250, mPerS: 0.5 } };
  setLanguage('es');
  assert.equal(action('forward_2m', config), 'Avanza 2 m · 2000 ms');
  assert.equal(action('up_1m', config), 'Sube 1 m · 2000 ms');
  assert.equal(action('backward_1m', {}), 'Retrocede 1 m · sin calibrar');
  setLanguage('en');
  assert.equal(action('up_2m', config), 'Up 2 m · 4000 ms');
  assert.equal(view.voiceFeedback({ phase: 'idle', error: 'distance_uncalibrated', choice: 'up_1m' }).text, 'No action: Distance not calibrated (voice.move / voice.climb)');
});
test('practice and simulation results are spoken back so recognition can be checked on the ground', () => {
  const turn = { strength: 300, degPerS: 90 };
  setLanguage('es');
  assert.equal(view.spokenFeedback({ phase: 'idle', practice: true, choice: 'turn_right_90', transcript: '90 grados derecha' }),
    'Entendí: Gira 90° a la derecha. Práctica: el dron está desarmado, no se mueve.');
  assert.equal(view.spokenFeedback({ phase: 'idle', dryRun: true, choice: 'forward_1m', transcript: 'x' }), 'Entendí: Avanza 1 m. Simulación: no se mueve.');
  assert.equal(view.spokenFeedback({ phase: 'idle', practice: true, choice: 'forward_short', transcript: 'x' }),
    'Entendí: Adelante · corto. Práctica: el dron está desarmado, no se mueve.');
  assert.equal(view.spokenFeedback({ phase: 'idle', practice: true, choice: 'none', transcript: 'hola dron' }), 'No entendí un comando. Escuché: hola dron.');
  assert.equal(view.spokenFeedback({ phase: 'idle', dryRun: true, choice: 'none', transcript: '' }), 'No escuché nada.');
  assert.equal(view.spokenFeedback({ phase: 'idle', choice: 'turn_right_90', transcript: 'x' }), null);
  assert.equal(view.voiceFeedback({ phase: 'idle', practice: true, choice: 'turn_360' }, { config: { turn } }).text, 'Práctica (desarmado): sin movimiento');
  setLanguage('en');
  assert.equal(view.spokenFeedback({ phase: 'idle', practice: true, choice: 'up_1m', transcript: 'x' }),
    'Understood: Up 1 m. Practice: the drone is disarmed, it will not move.');
  assert.equal(view.spokenFeedback({ phase: 'idle', dryRun: true, choice: 'none', transcript: 'hello' }), 'No command understood. I heard: hello.');
});
