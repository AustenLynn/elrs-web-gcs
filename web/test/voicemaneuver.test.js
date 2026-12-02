import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHOICES, DISTANCE_CHOICES, INFO_CHOICES, TURN_CHOICES, distanceDurationMs, turnDurationMs, validatePresets, VoiceManeuver } from '../js/voicemaneuver.js';

const manual = Object.freeze({ roll: 0, pitch: 0, yaw: 0, throttle: 237, mode: 0 });
function fixture(presets) {
  let time = 0;
  const scheduler = new VoiceManeuver({ presets, now: () => time });
  return { scheduler, at: (value) => { time = value; } };
}

test('bounded_forward_preserves_throttle', () => {
  const { scheduler: s, at } = fixture();
  assert.equal(s.start('forward_short'), true);
  for (const time of [0, 100, 249]) {
    at(time);
    const out = s.apply(manual);
    assert.ok(out.pitch > 0 && out.pitch <= 50);
    assert.deepEqual(out, { ...manual, pitch: 50 });
  }
  at(250);
  assert.deepEqual(s.apply(manual), manual);
  assert.equal(s.busy, false);
  assert.equal(s.lastCompletedDirection, 'forward');
});

test('late_tick_expires', () => {
  const { scheduler: s, at } = fixture();
  s.start('right_medium');
  at(1001);
  assert.deepEqual(s.apply(manual), manual);
  assert.equal(s.busy, false);
});

test('repeat_only_after_completion', () => {
  const { scheduler: s, at } = fixture();
  assert.equal(s.start('repeat_short'), false);
  s.start('left_short');
  s.cancel();
  assert.equal(s.start('repeat_short'), false);
  s.start('backward_medium');
  at(500);
  // start itself must observe expiry, even with no intervening output tick.
  assert.equal(s.start('repeat_short'), true);
  assert.deepEqual(s.apply(manual), { ...manual, pitch: -50 });
  at(750);
  assert.equal(s.busy, false);
  assert.equal(s.lastCompletedDirection, 'backward');
  s.cancel({ clearRepeat: false });
  assert.equal(s.start('repeat_short'), true);
  s.reset();
  assert.equal(s.lastCompletedDirection, null);
  assert.equal(s.start('repeat_short'), false);
});

test('no_queue_or_mutation', () => {
  const { scheduler: s, at } = fixture();
  s.start('forward_short');
  assert.equal(s.start('right_short'), false);
  const input = Object.freeze({ roll: 14, pitch: -12, yaw: 6, throttle: 321, mode: 2 });
  assert.deepEqual(s.apply(input), { roll: 0, pitch: 50, yaw: 0, throttle: 321, mode: 2 });
  assert.deepEqual(input, { roll: 14, pitch: -12, yaw: 6, throttle: 321, mode: 2 });
  at(250);
  assert.deepEqual(s.apply(manual), manual);
  assert.equal(s.start('none'), false);
  for (const invalid of ['forward', 'constructor', '__proto__', '', null, 1]) {
    assert.equal(s.start(invalid), false);
  }
});

test('preset_caps', () => {
  for (const [key, values] of Object.entries({
    shortMs: [NaN, -1, 0, 1.5, Infinity, 1001, '250'],
    mediumMs: [NaN, -1, 0, 1.5, Infinity, 1001, '500'],
    strength: [NaN, -1, 0, 1.5, Infinity, 101, '50'],
  })) {
    for (const value of values) {
      const presets = { shortMs: 250, mediumMs: 500, strength: 50, [key]: value };
      assert.throws(() => validatePresets(presets));
      assert.throws(() => new VoiceManeuver({ presets }));
    }
  }
  assert.throws(() => validatePresets({ shortMs: 501, mediumMs: 500, strength: 50 }));
  const presets = { shortMs: 1000, mediumMs: 1000, strength: 100 };
  assert.deepEqual(validatePresets(presets), presets);
  const { scheduler: s, at } = fixture(presets);
  presets.strength = 999;
  s.start('turn_right_medium');
  assert.deepEqual(s.apply(manual), { ...manual, yaw: 100 });
  at(1000);
  assert.deepEqual(s.apply(manual), manual);
});

test('idle_passes_manual', () => {
  const { scheduler: s } = fixture();
  const input = Object.freeze({ roll: 19, pitch: -7, yaw: 41, throttle: 420, mode: 1 });
  assert.deepEqual(s.apply(input), input);
  assert.notEqual(s.apply(input), input);
  s.start('left_short');
  s.cancel();
  assert.deepEqual(s.apply(input), input);
  assert.equal(s.lastCompletedDirection, null);
});

test('catalog_directions_and_medium_duration', () => {
  assert.equal(CHOICES.length, 33);
  for (const [direction, axes] of [
    ['forward', { pitch: 50 }], ['backward', { pitch: -50 }],
    ['left', { roll: -50 }], ['right', { roll: 50 }],
    ['turn_left', { yaw: -50 }], ['turn_right', { yaw: 50 }],
  ]) {
    for (const tier of ['short', 'medium']) {
      const { scheduler: s, at } = fixture();
      const choice = `${direction}_${tier}`;
      assert.ok(CHOICES.includes(choice));
      assert.equal(s.start(choice), true);
      at(tier === 'short' ? 249 : 499);
      assert.deepEqual(s.apply(manual), { ...manual, ...axes });
      at(tier === 'short' ? 250 : 500);
      assert.deepEqual(s.apply(manual), manual);
    }
  }
});

test('configure validates before replacing presets and clears repeat', () => {
  let t=0;
  const maneuver = new VoiceManeuver({now:()=>t});
  maneuver.start('forward_short');t=250;
  assert.equal(maneuver.lastCompletedDirection,'forward');
  maneuver.configure({shortMs:100,mediumMs:200,strength:20});
  assert.equal(maneuver.lastCompletedDirection,null);
  assert.throws(()=>maneuver.configure({shortMs:100,mediumMs:200,strength:101}));
  maneuver.start('left_short');
  assert.equal(maneuver.apply({roll:0,pitch:0,yaw:0}).roll,-20);
});

// Presentation commands: calibrated yaw-only turns, a wave, and three commands that never move.
const TURN = Object.freeze({ strength: 300, degPerS: 90 });
const withTurn = { shortMs: 250, mediumMs: 500, strength: 50, turn: TURN };

test('presentation catalog: info commands, named turns and wave', () => {
  assert.deepEqual(INFO_CHOICES, ['describe_view', 'status_report', 'take_photo']);
  assert.deepEqual(TURN_CHOICES, ['turn_left_45', 'turn_right_45', 'turn_left_90', 'turn_right_90', 'turn_left_120', 'turn_right_120',
    'turn_left_180', 'turn_right_180', 'turn_360', 'wave']);
  for (const choice of [...INFO_CHOICES, ...TURN_CHOICES]) assert.ok(CHOICES.includes(choice), choice);
  assert.equal(CHOICES.at(-1), 'none');
});

test('turn calibration is optional, copied and bounded so a full turn stays under 12 s', () => {
  assert.deepEqual(validatePresets({ shortMs: 250, mediumMs: 500, strength: 50 }), { shortMs: 250, mediumMs: 500, strength: 50 });
  const turn = { strength: 300, degPerS: 90 };
  const out = validatePresets({ ...withTurn, turn });
  assert.deepEqual(out.turn, TURN);
  turn.strength = 999;
  assert.equal(out.turn.strength, 300);
  assert.deepEqual(validatePresets({ ...withTurn, turn: null }), { shortMs: 250, mediumMs: 500, strength: 50 });
  // Flight 2026-12-01 (speed Slow): 30 % yaw gave ~15 deg/s, so turns may use up to full stick.
  assert.deepEqual(validatePresets({ ...withTurn, turn: { strength: 1000, degPerS: 30 } }).turn, { strength: 1000, degPerS: 30 });
  for (const bad of [{ strength: 0, degPerS: 90 }, { strength: 1001, degPerS: 90 }, { strength: 1.5, degPerS: 90 },
    { strength: 300, degPerS: 29 }, { strength: 300, degPerS: 721 }, { strength: 300, degPerS: NaN },
    { strength: 300 }, { degPerS: 90 }, { strength: 300, degPerS: 90, extra: 1 }, [], 'fast']) {
    assert.throws(() => validatePresets({ ...withTurn, turn: bad }), JSON.stringify(bad));
  }
});

test('named turns are yaw-only, keep throttle and last deg / degPerS', () => {
  for (const [choice, yaw, ms] of [['turn_right_45', 300, 500], ['turn_right_90', 300, 1000], ['turn_left_90', -300, 1000], ['turn_left_120', -300, 1333],
    ['turn_right_120', 300, 1333], ['turn_left_180', -300, 2000], ['turn_right_180', 300, 2000], ['turn_360', 300, 4000]]) {
    const { scheduler: s, at } = fixture(withTurn);
    assert.equal(turnDurationMs(choice, TURN), ms);
    assert.equal(s.start(choice), true, choice);
    for (const time of [0, ms - 1]) {
      at(time);
      assert.deepEqual(s.apply({ ...manual, roll: 0 }), { ...manual, yaw }, `${choice} at ${time}`);
    }
    at(ms);
    assert.deepEqual(s.apply(manual), manual);
    assert.equal(s.busy, false);
  }
});

test('wave turns left, right twice as far, then left again to the starting heading', () => {
  const { scheduler: s, at } = fixture(withTurn);
  assert.equal(turnDurationMs('wave', TURN), 888);
  assert.equal(s.start('wave'), true);
  for (const [time, yaw] of [[0, -300], [221, -300], [222, 300], [665, 300], [666, -300], [887, -300]]) {
    at(time);
    assert.equal(s.apply(manual).yaw, yaw, `at ${time}`);
  }
  at(888);
  assert.deepEqual(s.apply(manual), manual);
});

test('turns need a calibration; info commands never move; turns leave repeat alone', () => {
  const { scheduler: plain } = fixture();
  for (const choice of TURN_CHOICES) assert.equal(plain.start(choice), false, choice);
  assert.equal(turnDurationMs('turn_360', undefined), null);
  const { scheduler: s, at } = fixture(withTurn);
  for (const choice of INFO_CHOICES) assert.equal(s.start(choice), false, choice);
  assert.equal(turnDurationMs('describe_view', TURN), null);
  s.start('forward_short'); at(250);
  s.start('turn_right_180'); at(2250);
  assert.equal(s.busy, false);
  assert.equal(s.lastCompletedDirection, 'forward');
});

// Calibrated distances: forward/backward with pitch, up with a throttle push on top of the pilot's
// hover throttle. Normal mode commands speed, so metres = seconds x calibrated m/s (open loop).
const MOVE = Object.freeze({ strength: 300, mPerS: 1 });
const CLIMB = Object.freeze({ strength: 250, mPerS: 0.5 });
const withDistance = { shortMs: 250, mediumMs: 500, strength: 50, move: MOVE, climb: CLIMB };

test('distance catalog: 1 and 2 m forward, backward and up; never down', () => {
  assert.deepEqual(DISTANCE_CHOICES, ['forward_1m', 'forward_2m', 'backward_1m', 'backward_2m', 'up_1m', 'up_2m']);
  for (const choice of DISTANCE_CHOICES) assert.ok(CHOICES.includes(choice));
  assert.equal(CHOICES.some((c) => c.startsWith('down')), false);
});

test('move and climb calibrations are optional, copied and bounded to 8 s for 2 m', () => {
  const out = validatePresets(withDistance);
  assert.deepEqual([out.move, out.climb], [MOVE, CLIMB]);
  assert.notEqual(out.move, MOVE);
  assert.deepEqual(validatePresets({ shortMs: 250, mediumMs: 500, strength: 50, move: null, climb: undefined }), { shortMs: 250, mediumMs: 500, strength: 50 });
  for (const [key, bad] of [['move', { strength: 501, mPerS: 1 }], ['move', { strength: 300, mPerS: 0.2 }], ['move', { strength: 300, mPerS: 3.5 }],
    ['climb', { strength: 401, mPerS: 0.5 }], ['climb', { strength: 250, mPerS: 0.2 }], ['climb', { strength: 250, mPerS: 2.5 }],
    ['climb', { strength: 250 }], ['move', { strength: 300, mPerS: 1, x: 1 }], ['move', 'fast']]) {
    assert.throws(() => validatePresets({ ...withDistance, [key]: bad }), `${key} ${JSON.stringify(bad)}`);
  }
});

test('forward and backward metres are timed pitch with throttle kept', () => {
  for (const [choice, pitch, ms] of [['forward_1m', 300, 1000], ['forward_2m', 300, 2000], ['backward_1m', -300, 1000], ['backward_2m', -300, 2000]]) {
    const { scheduler: s, at } = fixture(withDistance);
    assert.equal(distanceDurationMs(choice, withDistance), ms);
    assert.equal(s.start(choice), true);
    for (const time of [0, ms - 1]) { at(time); assert.deepEqual(s.apply(manual), { ...manual, pitch }, `${choice} ${time}`); }
    at(ms);
    assert.deepEqual(s.apply(manual), manual);
  }
});

test('up adds the calibrated push to the live hover throttle, clamped, then gives it back', () => {
  const { scheduler: s, at } = fixture(withDistance);
  assert.equal(distanceDurationMs('up_2m', withDistance), 4000);
  assert.equal(s.start('up_2m'), true);
  at(0);
  assert.deepEqual(s.apply({ ...manual, throttle: 500 }), { ...manual, throttle: 750 });
  at(3999);
  assert.deepEqual(s.apply({ ...manual, throttle: 520 }), { ...manual, throttle: 770 });
  assert.equal(s.apply({ ...manual, throttle: 900 }).throttle, 1000);
  at(4000);
  assert.deepEqual(s.apply({ ...manual, throttle: 500 }), { ...manual, throttle: 500 });
  const { scheduler: one } = fixture(withDistance);
  one.start('up_1m');
  assert.equal(one.apply({ ...manual, throttle: 500 }).throttle, 750);
});

test('distances need their own calibration and leave repeat alone', () => {
  const { scheduler: moveOnly } = fixture({ ...withDistance, climb: undefined });
  assert.equal(moveOnly.start('up_1m'), false);
  assert.equal(moveOnly.start('forward_1m'), true);
  const { scheduler: none } = fixture();
  for (const choice of DISTANCE_CHOICES) assert.equal(none.start(choice), false, choice);
  assert.equal(distanceDurationMs('up_1m', {}), null);
  assert.equal(distanceDurationMs('turn_360', withDistance), null);
  const { scheduler: s, at } = fixture(withDistance);
  s.start('left_short'); at(250);
  s.start('forward_2m'); at(2250);
  assert.equal(s.lastCompletedDirection, 'left');
});
