// Per-mille input deflections only: these presets do not describe travel distance.
const DIRECTIONS = Object.freeze({
  forward: ['pitch', 1], backward: ['pitch', -1],
  left: ['roll', -1], right: ['roll', 1],
  turn_left: ['yaw', -1], turn_right: ['yaw', 1],
});
// Presentation turns: yaw-only, timed from a calibrated rate (turn.degPerS at turn.strength).
// Each step is [yaw sign, degrees]. The wave returns to the starting heading.
export const TURN_ANGLES = Object.freeze([45, 90, 120, 180]);
const TURNS = Object.freeze({
  ...Object.fromEntries(TURN_ANGLES.flatMap((deg) => [[`turn_left_${deg}`, [[-1, deg]]], [`turn_right_${deg}`, [[1, deg]]]])),
  turn_360: [[1, 360]],
  wave: [[-1, 20], [1, 40], [-1, 20]],
});
// Calibrated distances (open loop). In Normal mode the Aquila20 turns stick deflection into speed,
// so metres = seconds x the m/s measured in flight. Up pushes the throttle above the pilot's own
// hover stick (Normal holds height at that stick) and gives it back after. There is no "down":
// the drone reports no height, and a timed descent could hit the ground.
const DISTANCES = Object.freeze({
  forward_1m: ['move', 'pitch', 1, 1], forward_2m: ['move', 'pitch', 1, 2],
  backward_1m: ['move', 'pitch', -1, 1], backward_2m: ['move', 'pitch', -1, 2],
  up_1m: ['climb', 'throttle', 1, 1], up_2m: ['climb', 'throttle', 1, 2],
});
export const DISTANCE_CHOICES = Object.freeze(Object.keys(DISTANCES));
/** Commands that never move the aircraft: the page answers them (photo, spoken status, AI view). */
export const INFO_CHOICES = Object.freeze(['describe_view', 'status_report', 'take_photo']);
export const TURN_CHOICES = Object.freeze(Object.keys(TURNS));
export const CHOICES = Object.freeze([
  ...Object.keys(DIRECTIONS).flatMap((direction) => [`${direction}_short`, `${direction}_medium`]),
  'repeat_short', ...TURN_CHOICES, ...DISTANCE_CHOICES, ...INFO_CHOICES, 'none',
]);
const DEFAULTS = Object.freeze({ shortMs: 250, mediumMs: 500, strength: 50 });
// A full turn must finish within 12 s: degPerS >= 30. Up to full yaw stick: on the Aquila20 (speed
// Slow) 30 % gave only ~15 deg/s. A turn is yaw in place; any stick input stops it.
const TURN_LIMITS = Object.freeze({ strength: 1000, minDegPerS: 30, maxDegPerS: 720 });
// 2 m must finish within 8 s: mPerS >= 0.25. The climb push is capped lower than horizontal moves.
const RATE_LIMITS = Object.freeze({ move: { strength: 500, min: 0.25, max: 3 }, climb: { strength: 400, min: 0.25, max: 2 } });

function validateRate(rate, { strength: cap, min, max }) {
  if (!rate || typeof rate !== 'object' || Array.isArray(rate)) throw new TypeError('Invalid voice distance calibration');
  const { strength, mPerS } = rate;
  if (Object.keys(rate).some((key) => !['strength', 'mPerS'].includes(key)) ||
      !Number.isInteger(strength) || strength <= 0 || strength > cap ||
      !Number.isFinite(mPerS) || mPerS < min || mPerS > max) {
    throw new RangeError('Voice distance calibration must be within hard limits');
  }
  return { strength, mPerS };
}

function validateTurn(turn) {
  if (!turn || typeof turn !== 'object' || Array.isArray(turn)) throw new TypeError('Invalid voice turn calibration');
  const { strength, degPerS } = turn;
  if (Object.keys(turn).some((key) => !['strength', 'degPerS'].includes(key)) ||
      !Number.isInteger(strength) || strength <= 0 || strength > TURN_LIMITS.strength ||
      !Number.isFinite(degPerS) || degPerS < TURN_LIMITS.minDegPerS || degPerS > TURN_LIMITS.maxDegPerS) {
    throw new RangeError('Voice turn calibration must be within hard limits');
  }
  return { strength, degPerS };
}

/** Validate independently of gateway limits and return an owned preset snapshot. */
export function validatePresets(presets = DEFAULTS) {
  if (!presets || typeof presets !== 'object') throw new TypeError('Invalid voice presets');
  const { shortMs, mediumMs, strength, turn, move, climb } = presets;
  for (const [value, cap] of [[shortMs, 1000], [mediumMs, 1000], [strength, 100]]) {
    if (!Number.isInteger(value) || value <= 0 || value > cap) {
      throw new RangeError('Voice presets must be positive integers within hard limits');
    }
  }
  if (shortMs > mediumMs) throw new RangeError('Short duration exceeds medium duration');
  const out = { shortMs, mediumMs, strength };
  if (turn != null) out.turn = validateTurn(turn);
  if (move != null) out.move = validateRate(move, RATE_LIMITS.move);
  if (climb != null) out.climb = validateRate(climb, RATE_LIMITS.climb);
  return out;
}

const stepMs = (degrees, turn) => Math.round((degrees / turn.degPerS) * 1000);
/** Total duration of a named turn or the wave, or null (not a turn, or no calibration). */
export function turnDurationMs(choice, turn) {
  if (!Object.hasOwn(TURNS, choice) || !turn) return null;
  return TURNS[choice].reduce((sum, [, degrees]) => sum + stepMs(degrees, turn), 0);
}

/** Duration of a calibrated distance command, or null (not one, or its calibration is missing). */
export function distanceDurationMs(choice, presets) {
  if (!Object.hasOwn(DISTANCES, choice)) return null;
  const [kind, , , metres] = DISTANCES[choice];
  const rate = presets?.[kind];
  return rate ? Math.round((metres / rate.mPerS) * 1000) : null;
}

export class VoiceManeuver {
  #presets;
  #now;
  #active = null;
  #lastCompletedDirection = null;

  constructor({ presets, now = () => performance.now() } = {}) {
    this.#presets = validatePresets(presets);
    this.#now = now;
  }

  #expire() {
    if (this.#active && this.#now() >= this.#active.deadline) {
      // Only the plain directions can be repeated; a turn leaves the history alone.
      if (this.#active.direction) this.#lastCompletedDirection = this.#active.direction;
      this.#active = null;
    }
  }

  get busy() {
    this.#expire();
    return this.#active !== null;
  }

  get lastCompletedDirection() {
    this.#expire();
    return this.#lastCompletedDirection;
  }

  start(choice) {
    this.#expire();
    if (this.#active || !CHOICES.includes(choice) || choice === 'none' || INFO_CHOICES.includes(choice)) return false;
    if (Object.hasOwn(TURNS, choice)) return this.#startTurn(choice);
    if (Object.hasOwn(DISTANCES, choice)) return this.#startDistance(choice);
    const tier = choice.endsWith('_medium') ? 'medium' : 'short';
    const direction = choice === 'repeat_short'
      ? this.#lastCompletedDirection
      : choice.slice(0, -(tier.length + 1));
    if (!direction) return false;
    const [axis, sign] = DIRECTIONS[direction];
    const deadline = this.#now() + this.#presets[`${tier}Ms`];
    this.#active = { direction, deadline, steps: [{ axis, value: sign * this.#presets.strength, end: deadline }] };
    return true;
  }

  #startTurn(choice) {
    const { turn } = this.#presets;
    if (!turn) return false;
    let end = this.#now();
    const steps = TURNS[choice].map(([sign, degrees]) => {
      end += stepMs(degrees, turn);
      return { axis: 'yaw', value: sign * turn.strength, end };
    });
    this.#active = { direction: null, deadline: end, steps };
    return true;
  }

  #startDistance(choice) {
    const ms = distanceDurationMs(choice, this.#presets);
    if (ms === null) return false;
    const [kind, axis, sign] = DISTANCES[choice];
    const { strength } = this.#presets[kind];
    const end = this.#now() + ms;
    const step = axis === 'throttle' ? { axis, delta: sign * strength, end } : { axis, value: sign * strength, end };
    this.#active = { direction: null, deadline: end, steps: [step] };
    return true;
  }

  apply(manualCommand) {
    this.#expire();
    if (!this.#active) return { ...manualCommand };
    const now = this.#now();
    const step = this.#active.steps.find((s) => now < s.end) ?? this.#active.steps.at(-1);
    if (step.axis === 'throttle') {
      // relative to the live hover stick, so the push ends exactly where the pilot left it
      const throttle = Math.min(1000, Math.max(0, (manualCommand.throttle ?? 0) + step.delta));
      return { ...manualCommand, roll: 0, pitch: 0, yaw: 0, throttle };
    }
    return {
      ...manualCommand, roll: 0, pitch: 0, yaw: 0,
      [step.axis]: step.value,
    };
  }

  cancel({ clearRepeat = true } = {}) {
    this.#active = null;
    if (clearRepeat) this.#lastCompletedDirection = null;
  }

  reset() {
    this.cancel();
  }

  configure(presets) {
    const validated = validatePresets(presets);
    this.reset();
    this.#presets = validated;
  }
}
