import test from 'node:test';
import assert from 'node:assert/strict';
import { VoiceCapture, encodeWav } from '../js/voicecapture.js';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function setup({pending=false,supported=true,bytes=5,delayedStop=false,stopThrows=false}={}) {let stopped=0,started=0,t=0;const recorders=[];const d=deferred();const stream={getTracks:()=>[{stop:()=>stopped++}]};class Recorder {static isTypeSupported(){return supported;} constructor(){this.state='inactive';recorders.push(this);} start(){started++;this.state='recording';} stop(){if(stopThrows)throw new Error('recorder stopped');this.state='inactive';this.ondataavailable?.({data:new Blob(['a'.repeat(bytes)])});if(!delayedStop)queueMicrotask(()=>this.onstop?.());}}const capture=new VoiceCapture({mediaDevices:{getUserMedia:()=>pending?d.promise:Promise.resolve(stream)},MediaRecorderClass:Recorder,now:()=>t});return {capture,d,stream,recorders,get stopped(){return stopped;},get started(){return started;},time:v=>t=v};}
test('permission resolving after release never records and stops tracks',async()=>{const s=setup({pending:true});const p=s.capture.press();assert.equal(await s.capture.release(),null);s.d.resolve(s.stream);await p;assert.equal(s.started,0);assert.equal(s.stopped,1);});
test('prepare releases tracks and repeated press records once',async()=>{const s=setup();await s.capture.prepare();assert.equal(s.stopped,1);await s.capture.press();await s.capture.press();assert.equal(s.started,1);const result=await s.capture.release();assert.equal(result.mime,'audio/webm;codecs=opus');assert.equal(s.stopped,2);});
test('cancel and overlong recordings discard chunks',async()=>{const s=setup();await s.capture.press();s.capture.cancel();assert.equal(await s.capture.release(),null);await s.capture.press();s.time(5001);assert.equal(await s.capture.release(),null);assert.equal(s.stopped,2);});
test('unsupported codecs explicitly fail',async()=>{await assert.rejects(setup({supported:false}).capture.prepare(),/unsupported_codec/);});

test('oversized chunks are discarded and tracks stopped',async()=>{const s=setup({bytes:524289});await s.capture.press();assert.equal(await s.capture.release(),null);assert.equal(s.stopped,1);});
test('late recorder stop cannot replace a new capture',async()=>{const s=setup({delayedStop:true});await s.capture.press();const old=s.capture.release();s.capture.cancel();assert.equal(await old,null);await s.capture.press();s.recorders[0].onstop();const fresh=s.capture.release();s.recorders[1].onstop();assert.ok(await fresh);assert.equal(s.stopped,2);});

test('recorder stop failure releases tracks and discards recording',async()=>{const s=setup({stopThrows:true});await s.capture.press();assert.equal(await s.capture.release(),null);assert.equal(s.stopped,1);});

test('queued error from canceled recorder cannot cancel a newer recording', async () => {
  const s = setup();
  await s.capture.press();
  const oldRecorder = s.recorders[0];
  s.capture.cancel();
  await s.capture.press();
  oldRecorder.onerror();
  assert.equal(s.stopped, 1, 'stale error must leave new microphone tracks running');
  assert.equal(s.recorders[1].state, 'recording');
  assert.ok(await s.capture.release());
  assert.equal(s.stopped, 2);
});

test('queued timeout from canceled press cannot cancel a newer recording', async (t) => {
  const callbacks = [];
  t.mock.method(globalThis, 'setTimeout', callback => {
    callbacks.push(callback);
    return 0;
  });
  const s = setup();
  await s.capture.press();
  s.capture.cancel();
  await s.capture.press();
  callbacks[0]();
  assert.equal(s.stopped, 1, 'stale timeout must leave new microphone tracks running');
  assert.equal(s.recorders[1].state, 'recording');
  assert.ok(await s.capture.release());
  assert.equal(s.stopped, 2);
});

// In flight, opening the microphone (getUserMedia) freezes an iPhone page for ~0.35 s: commands stop,
// the core enters HOLD and voice is cancelled. keepOpen opens it once at "Micrófono" (on the ground)
// and every recording reuses it; closeMic() releases it (page hidden, sign-out).
function keepOpenSetup() {
  let gum = 0, stopped = 0;
  const tracks = [];
  const newStream = () => { const track = { readyState: 'live', stop() { this.readyState = 'ended'; stopped++; } }; tracks.push(track); return { getTracks: () => [track] }; };
  class Recorder { static isTypeSupported() { return true; } constructor() { this.state = 'inactive'; } start() { this.state = 'recording'; } stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['a'.repeat(this.bytes ?? 2000)]) }); queueMicrotask(() => this.onstop?.()); } }
  Recorder.next = null;
  const capture = new VoiceCapture({ keepOpen: true, mediaDevices: { getUserMedia: async () => { gum++; return newStream(); } }, MediaRecorderClass: Recorder, now: () => 0 });
  return { capture, tracks, get gum() { return gum; }, get stopped() { return stopped; } };
}
test('keepOpen: the microphone opens once at prepare and every recording reuses it', async () => {
  const s = keepOpenSetup();
  await s.capture.prepare();
  assert.equal(s.gum, 1); assert.equal(s.stopped, 0);
  for (let i = 0; i < 3; i++) {
    await s.capture.press();
    assert.ok(await s.capture.release());
  }
  await s.capture.press(); s.capture.cancel();
  assert.equal(s.gum, 1, 'no getUserMedia per press'); assert.equal(s.stopped, 0, 'tracks stay open between recordings');
  s.capture.closeMic();
  assert.equal(s.stopped, 1);
});
test('keepOpen: an ended or closed microphone is opened again on the next press', async () => {
  const s = keepOpenSetup();
  await s.capture.prepare();
  s.tracks[0].readyState = 'ended';
  await s.capture.press(); assert.ok(await s.capture.release());
  assert.equal(s.gum, 2);
  s.capture.closeMic();
  await s.capture.press(); assert.ok(await s.capture.release());
  assert.equal(s.gum, 3);
  s.capture.dispose();
  assert.equal(s.tracks.every(t => t.readyState === 'ended'), true);
});
test('default (keepOpen off) still releases the microphone after each recording', async () => {
  const s = setup();
  await s.capture.press(); await s.capture.release();
  assert.equal(s.stopped, 1);
  s.capture.closeMic();
  assert.equal(s.stopped, 1);
});

// iPhone: a second MediaRecorder on a microphone kept open records only the 5-byte header (seen in
// the gateway's voice log). With Web Audio the open microphone is read directly and encoded as WAV.
test('encodeWav: 16 kHz mono 16-bit PCM with a correct header, downsampled from 48 kHz', () => {
  const second = new Float32Array(48000).fill(0.5);
  const wav = encodeWav([second], 48000);
  const view = new DataView(wav.buffer);
  const text = (o, n) => String.fromCharCode(...wav.slice(o, o + n));
  assert.deepEqual([text(0, 4), text(8, 4), text(12, 4), text(36, 4)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.deepEqual([view.getUint16(20, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true)], [1, 1, 16000, 16]);
  assert.equal(view.getUint32(40, true), 16000 * 2);
  assert.equal(wav.byteLength, 44 + 16000 * 2);
  assert.equal(view.getInt16(44, true), Math.round(0.5 * 32767));
  assert.equal(view.getUint32(4, true), wav.byteLength - 8);
});
function pcmSetup({ failGraph = false } = {}) {
  let gum = 0;
  const contexts = [];
  class FakeContext {
    constructor() { this.sampleRate = 48000; this.state = 'suspended'; this.destination = {}; contexts.push(this); }
    resume() { this.state = 'running'; return Promise.resolve(); }
    createMediaStreamSource(stream) { if (failGraph) throw new Error('not a real stream'); return { connect() {}, disconnect() {}, stream }; }
    createScriptProcessor() { const node = { connect() {}, disconnect() {}, onaudioprocess: null }; this.processor = node; return node; }
  }
  const tracks = [];
  const mediaDevices = { getUserMedia: async () => { gum++; const track = { readyState: 'live', stop() { this.readyState = 'ended'; } }; tracks.push(track); return { getTracks: () => [track] }; } };
  class Recorder { static isTypeSupported() { return true; } constructor() { this.state = 'inactive'; } start() { this.state = 'recording'; } stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['b'.repeat(3000)]) }); queueMicrotask(() => this.onstop?.()); } }
  const capture = new VoiceCapture({ keepOpen: true, mediaDevices, MediaRecorderClass: Recorder, AudioContextClass: FakeContext, now: () => 0 });
  const feed = (seconds) => { const p = contexts.at(-1).processor; for (let i = 0; i < Math.round(seconds * 48000 / 4096); i++) p.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(0.1) } }); };
  return { capture, contexts, tracks, feed, get gum() { return gum; } };
}
test('Web Audio capture: every recording from the open microphone is a full WAV, no new getUserMedia', async () => {
  const s = pcmSetup();
  await s.capture.prepare();
  s.feed(1);   // sound before press is not recorded
  for (let i = 0; i < 3; i++) {
    await s.capture.press();
    assert.equal(s.contexts[0].state, 'running');
    s.feed(1.5);
    const r = await s.capture.release();
    assert.equal(r.mime, 'audio/wav');
    assert.ok(r.audio.size > 40000 && r.audio.size < 52000, `recording ${i}: ${r.audio.size} bytes`);
  }
  s.feed(1);
  assert.equal(s.gum, 1); assert.equal(s.contexts.length, 1);
});
test('Web Audio capture: too short is discarded, cancel drops samples, a closed microphone reopens', async () => {
  const s = pcmSetup();
  await s.capture.prepare();
  await s.capture.press(); s.feed(0.1);
  assert.equal(await s.capture.release(), null);
  await s.capture.press(); s.feed(1); s.capture.cancel();
  await s.capture.press(); s.feed(1); assert.ok(await s.capture.release());
  s.capture.closeMic();
  assert.equal(s.tracks[0].readyState, 'ended');
  await s.capture.press(); s.feed(1); assert.ok(await s.capture.release());
  assert.equal(s.gum, 2);
});
test('if the Web Audio graph cannot be built, it falls back to MediaRecorder', async () => {
  const s = pcmSetup({ failGraph: true });
  await s.capture.prepare();
  await s.capture.press();
  const r = await s.capture.release();
  assert.equal(r.mime, 'audio/webm;codecs=opus');
});
test('keepOpen MediaRecorder: an almost empty recording is discarded and the microphone reopened', async () => {
  const s = keepOpenSetup();
  await s.capture.prepare();
  await s.capture.press();
  s.capture.current.recorder.bytes = 5;
  assert.equal(await s.capture.release(), null);
  assert.equal(s.stopped, 1, 'the broken microphone is closed');
  await s.capture.press(); assert.ok(await s.capture.release());
  assert.equal(s.gum, 2);
});

// Flight 2026-12-01: right after the phone spoke an answer, recordings came back as silence and the
// model answered "" or invented "Take a picture." Silence is never uploaded, and the microphone is
// reopened on the next press.
test('Web Audio capture: a silent recording is discarded and the microphone reopened', async () => {
  const s = pcmSetup();
  await s.capture.prepare();
  await s.capture.press();
  const p = s.contexts.at(-1).processor;
  for (let i = 0; i < 20; i++) p.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(0.004) } });
  assert.equal(await s.capture.release(), null);
  assert.equal(s.tracks[0].readyState, 'ended', 'the silent microphone is closed');
  await s.capture.press(); s.feed(1); assert.ok(await s.capture.release());
  assert.equal(s.gum, 2);
});
