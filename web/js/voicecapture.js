const CODECS = ['audio/webm;codecs=opus', 'audio/mp4'];
const stopTracks = stream => stream?.getTracks().forEach(track => track.stop());
const WAV_RATE = 16000;            // speech recognition needs no more
const MIN_WAV_SECONDS = 0.3;       // shorter is a mis-tap, not a command
const MIN_RECORDED_BYTES = 1000;   // a MediaRecorder "recording" this small has no audio in it
// Peak below this (about -34 dBFS) is silence: never uploaded, because a model given silence may
// invent a command (seen: "Take a picture." after the phone had spoken an answer).
const SILENCE_PEAK = 0.02;

/** Mono float chunks at inputRate -> 16-bit PCM WAV at `rate` (window-averaged downsampling). */
export function encodeWav(chunks, inputRate, rate = WAV_RATE) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const all = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) { all.set(c, offset); offset += c.length; }
  const ratio = inputRate / rate;
  const count = Math.floor(total / ratio);
  const out = new Uint8Array(44 + count * 2);
  const v = new DataView(out.buffer);
  const text = (at, s) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  text(0, 'RIFF'); v.setUint32(4, 36 + count * 2, true); text(8, 'WAVE');
  text(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  text(36, 'data'); v.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * ratio), end = Math.max(start + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += all[j];
    const s = Math.max(-1, Math.min(1, sum / (end - start)));
    v.setInt16(44 + i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
  }
  return out;
}

export class VoiceCapture {
  // keepOpen: open the microphone once (prepare) and reuse it for every recording. Opening it
  // (getUserMedia) freezes an iPhone page for ~0.35 s, long enough for the core to enter HOLD in
  // flight. The pilot page closes it with closeMic() when hidden. Off: one stream per recording.
  //
  // With keepOpen the open microphone is read through Web Audio and each recording is encoded as
  // WAV: on an iPhone a second MediaRecorder on a microphone kept open records only its 5-byte
  // header (seen in the gateway's voice log). MediaRecorder stays as the fallback.
  constructor({mediaDevices = navigator.mediaDevices, MediaRecorderClass = globalThis.MediaRecorder, now = () => performance.now(), onState = () => {}, keepOpen = false,
    AudioContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext} = {}) {
    Object.assign(this, {mediaDevices, MediaRecorderClass, now, onState, keepOpen, AudioContextClass});
    this.generation = 0;
    this.current = null;
    this.mic = null;
    this.ctx = null;
    this.graph = null;
    this.sink = null;          // samples of the recording in progress (Web Audio)
    this.pcmFailed = false;
  }
  usePcm() { return this.keepOpen && !!this.AudioContextClass && !this.pcmFailed; }
  liveMic() {
    return this.mic && this.mic.getTracks().every(track => track.readyState !== 'ended') ? this.mic : null;
  }
  async openMic() {
    if (!this.liveMic()) this.mic = await this.mediaDevices.getUserMedia({audio:true});
    return this.mic;
  }
  teardownGraph() {
    if (!this.graph) return;
    this.graph.proc.onaudioprocess = null;
    try { this.graph.source.disconnect(); this.graph.proc.disconnect(); } catch { /* already gone */ }
    this.graph = null;
  }
  closeMic() {
    this.teardownGraph();
    stopTracks(this.mic);
    this.mic = null;
  }
  /** Web Audio: the open microphone -> a processor that copies samples only while recording. */
  ensureGraph() {
    if (this.graph?.mic === this.mic) return true;
    this.teardownGraph();
    try {
      const source = this.ctx.createMediaStreamSource(this.mic);
      const proc = this.ctx.createScriptProcessor(4096, 1, 1);
      proc.onaudioprocess = event => { if (this.sink) this.sink.push(new Float32Array(event.inputBuffer.getChannelData(0))); };
      source.connect(proc);
      proc.connect(this.ctx.destination);   // needed for the processor to run; its output stays silent
      this.graph = {mic: this.mic, source, proc};
      return true;
    } catch {
      this.pcmFailed = true;
      return false;
    }
  }
  startContext() {
    // Created and resumed inside a tap (Micrófono / Hablar): browsers only start audio from a gesture.
    try { this.ctx ??= new this.AudioContextClass(); this.ctx.resume?.()?.catch?.(() => {}); }
    catch { this.pcmFailed = true; }
  }
  releaseStream(state) {
    if (state.owned) stopTracks(state.stream);
    state.stream = null;
  }
  codec() {
    const mime = CODECS.find(type => this.MediaRecorderClass?.isTypeSupported(type));
    if (!mime) throw new Error('unsupported_codec');
    return mime;
  }
  async prepare() {
    if (this.usePcm()) this.startContext();
    if (!this.usePcm()) this.codec();
    if (this.keepOpen) {
      await this.openMic();
      if (this.usePcm() && !this.ensureGraph()) this.codec();
      return;
    }
    const stream = await this.mediaDevices.getUserMedia({audio:true});
    stopTracks(stream);
  }
  async press() {
    if (this.current) return;
    if (this.usePcm()) return this.pressPcm();
    const mime = this.codec();
    const state = {generation:++this.generation, chunks:[], size:0, mime, owned:!this.keepOpen};
    this.current = state;
    try {
      const stream = this.keepOpen ? await this.openMic() : await this.mediaDevices.getUserMedia({audio:true});
      if (this.current !== state || state.generation !== this.generation) { if (state.owned) stopTracks(stream); return; }
      state.stream = stream;
      state.recorder = new this.MediaRecorderClass(stream, {mimeType:mime});
      state.recorder.ondataavailable = ({data}) => {
        if (this.current !== state || state.generation !== this.generation) return;
        state.size += data.size;
        if (state.size > 524288) { state.invalid = true; state.chunks = []; }
        else if (!state.invalid) state.chunks.push(data);
      };
      const cancelCurrent = error => {
        if (this.current === state && state.generation === this.generation) this.cancel(error);
      };
      state.recorder.onerror = () => cancelCurrent('capture_failed');
      state.startedAt = this.now();
      state.recorder.start();
      state.timer = setTimeout(() => cancelCurrent('recording_timeout'), 5000);
      this.onState({phase:'recording', error:null});
    } catch (error) {
      if (this.current === state) this.cancel();
      throw error;
    }
  }
  async pressPcm() {
    this.startContext();
    const state = {generation:++this.generation, samples:[], mime:'audio/wav'};
    this.current = state;
    try {
      await this.openMic();
      if (this.current !== state || state.generation !== this.generation) return;
      if (!this.ensureGraph()) { this.current = null; return this.press(); }   // fall back to MediaRecorder
      state.startedAt = this.now();
      this.sink = state.samples;
      state.timer = setTimeout(() => { if (this.current === state && state.generation === this.generation) this.cancel('recording_timeout'); }, 5000);
      this.onState({phase:'recording', error:null});
    } catch (error) {
      if (this.current === state) this.cancel();
      throw error;
    }
  }
  releasePcm(state) {
    clearTimeout(state.timer);
    const elapsed = this.now() - state.startedAt;
    if (this.sink === state.samples) this.sink = null;
    this.current = null;
    const rate = this.ctx?.sampleRate ?? 48000;
    const count = state.samples.reduce((n, c) => n + c.length, 0);
    if (!(elapsed < 5000) || count < MIN_WAV_SECONDS * rate) return null;
    let peak = 0;
    for (const c of state.samples) for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > peak) peak = a; }
    if (peak < SILENCE_PEAK) { this.closeMic(); return null; }   // a silent microphone: reopened on the next press
    const wav = encodeWav(state.samples, rate);
    state.samples = [];
    return wav.byteLength > 524288 ? null : {audio:new Blob([wav], {type:'audio/wav'}), mime:'audio/wav'};
  }
  async release() {
    const state = this.current;
    if (!state) return null;
    if (state.samples) return state.startedAt === undefined ? (this.cancel(), null) : this.releasePcm(state);
    if (!state.recorder) { this.cancel(); return null; }
    clearTimeout(state.timer);
    const elapsed = this.now() - state.startedAt;
    return new Promise(resolve => {
      state.resolve = resolve;
      state.recorder.onstop = () => {
        this.releaseStream(state);
        if (this.current !== state || this.generation !== state.generation) { state.chunks=[]; resolve(null); return; }
        // A kept-open microphone that produced (almost) nothing is broken: close it, the next press reopens it.
        const empty = this.keepOpen && state.size < MIN_RECORDED_BYTES;
        if (empty) this.closeMic();
        const result = !state.invalid && !empty && elapsed < 5000 && state.size > 0
          ? {audio:new Blob(state.chunks, {type:state.mime}), mime:state.mime} : null;
        state.chunks=[];
        this.current=null;
        resolve(result);
      };
      try {
        state.recorder.stop();
      } catch {
        state.chunks = [];
        if (this.current === state) this.current = null;
        resolve(null);
      } finally {
        this.releaseStream(state);
      }
    });
  }
  cancel(error = null) {
    const state=this.current;
    this.current=null;
    ++this.generation;
    if (!state) return;
    clearTimeout(state.timer);
    if (state.samples) { if (this.sink === state.samples) this.sink = null; state.samples = []; }
    state.chunks=[];
    try {
      if (state.recorder && state.recorder.state !== 'inactive') state.recorder.stop();
    } catch {
      // A failed recorder still requires microphone cleanup and invalidation.
    }
    this.releaseStream(state);
    state.resolve?.(null);
    this.onState({phase:'idle',error});
  }
  dispose() { this.cancel(); this.closeMic(); try { this.ctx?.close?.(); } catch { /* closed */ } this.ctx = null; }
}
