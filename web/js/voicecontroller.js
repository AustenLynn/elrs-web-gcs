import { CHOICES, DISTANCE_CHOICES, INFO_CHOICES, TURN_CHOICES, distanceDurationMs, validatePresets } from './voicemaneuver.js';
const LIMITS = Object.freeze({recordingMs:5000,uploadBytes:524288,uploadMs:6000,processingMs:5000,resultMs:6000,statusMs:500});
const REASONS = new Set(['ready','core_stale','pilot_mismatch','not_armed','unsafe_state','not_normal','turtle_active','link_stale','link_lost','normal_unconfirmed']);
// A thumb resting on the sticks gives a few per mille of roll/pitch/yaw: up to 6 % counts as centred.
// A deliberate input beyond that still cancels at once.
const NEUTRAL_BAND = 60;
const neutral = manual => ['roll','pitch','yaw'].every(axis => Math.abs(manual[axis] ?? 0) <= NEUTRAL_BAND);
/** Held manual control for voice: any held flight key, or any held stick except the throttle stick,
 *  where the pilot's thumb rests to keep height (its yaw is still checked through neutral()). */
export const manualHeld = ({keys, pointers}) => keys > 0 || [...pointers].some(p => !p.throttle);
const validEpoch = value => Number.isSafeInteger(value) && value>=0;

export class VoiceController {
  // onInfo(choice): the page answers a command that never moves (photo, spoken status, AI view).
  constructor({capture,maneuver,fetchImpl=(...args)=>globalThis.fetch(...args),now=()=>performance.now(),onState=()=>{},onInfo=()=>{},trace=null}) {
    Object.assign(this,{capture,maneuver,fetchImpl,now,onState,onInfo,trace});
    this.generation=0;
    this.phase='idle';
    this.config=null;
    this.session=null;
    this.pending=null;
    const captureState = capture.onState;
    capture.onState = state => {
      captureState?.call(capture, state);
      if (state.error && ['recording','processing'].includes(this.phase)) {
        this.cancel('capture');
        this.emit('idle', state.error);
      }
    };
  }
  emit(phase,error=null,extra={}) { this.phase=phase;this.error=error;this.reason=extra.reason??null; this.onState({phase,error,transcript:this.transcript||'',choice:this.choice||'none',...extra}); }
  onReadiness(readiness) {
    this.readiness=readiness;
    if(this.config?.execution==='enabled' && this.busy){
      if(!validEpoch(readiness?.epoch) || readiness.epoch!==this.captureEpoch || (this.captureReady && readiness.ready!==true)){
        this.interrupt(readiness);return;
      }
      if(readiness.ready===true)this.captureReady=true;
    }
    if (this.phase!=='idle' || this.error!=='not_ready') return;
    if (readiness?.ready===true) {this.emit('idle');return;}
    const reason=REASONS.has(readiness?.reason) && readiness.reason!=='ready' ? readiness.reason : null;
    if (reason!==this.reason) this.emit('idle','not_ready',{reason});
  }
  interrupt(readiness) {
    this.cancel('interrupted');
    if(readiness?.ready===false)this.emit('idle','not_ready',{reason:REASONS.has(readiness.reason)?readiness.reason:null});
    else this.emit('idle','interrupted');
  }
  configure(config) {
    if (config !== null) {
      validatePresets(config);
      if (!['enabled','dry-run'].includes(config.execution)) throw new TypeError('invalid_config');
      if (config.limits && Object.keys(LIMITS).some(k=>config.limits[k]!==LIMITS[k])) throw new TypeError('invalid_config');
    }
    this.cancel('configured');
    this.config=config ? {...validatePresets(config),execution:config.execution,limits:LIMITS} : null;
    if (this.config) this.maneuver.configure(this.config);
  }
  setSession(value) {
    if (value?.session===this.session?.session && value?.capability===this.session?.capability) return;
    this.cancel('session_changed');
    this.session=value?.session && value?.capability ? {...value} : null;
  }
  get busy() { return this.phase !== 'idle' || this.maneuver.busy; }
  async press() {
    if (!this.config || !this.session || this.busy) return;
    this.captureEpoch=this.readiness?.epoch;
    this.captureReady=this.readiness?.ready===true;
    if(this.config.execution==='enabled' && !validEpoch(this.captureEpoch)){this.emit('idle','interrupted');return;}
    const generation=++this.generation;
    this.transcript=''; this.choice='none';
    this.emit('recording');
    try { await this.capture.press(); }
    catch (error) { if (generation===this.generation) this.emit('idle',error.message==='unsupported_codec'?'unsupported_codec':'capture_failed'); }
  }
  async release() {
    if (this.phase!=='recording') return;
    const generation=this.generation, session={...this.session}, releasedAt=this.now();
    this.trace?.record('release');
    this.emit('processing');
    let timer;
    try {
      const recording=await this.capture.release();
      if (generation!==this.generation) return;
      if (!recording || recording.audio.size>LIMITS.uploadBytes) { this.emit('idle','recording_discarded'); return; }
      const requestId=crypto.randomUUID();
      const abort=new AbortController(); this.abort=abort;
      timer=setTimeout(()=>{if(generation===this.generation){this.cancel('timeout');this.emit('idle','timeout');}},LIMITS.resultMs);
      this.trace?.record('recognition_start');
      const response=await this.fetchImpl('/voice/command',{method:'POST',headers:{'Content-Type':recording.mime,'X-Voice-Request':requestId,'X-Voice-Session':session.session,'X-Voice-Capability':session.capability,...(this.config.execution==='enabled'?{'X-Voice-Epoch':String(this.captureEpoch)}:{})},body:recording.audio,signal:abort.signal});
      const data=await response.json();
      if (generation!==this.generation || session.session!==this.session?.session || session.capability!==this.session?.capability) return;
      if (!response.ok) {this.emit('idle',typeof data.error==='string' && /^[a-z_]{1,64}$/.test(data.error)?data.error:'request_failed',{reason:REASONS.has(data.reason)?data.reason:null});return;}
      if (this.now()-releasedAt>=LIMITS.resultMs) {this.emit('idle','stale_result');return;}
      if (data.requestId!==requestId || data.session!==session.session || !CHOICES.includes(data.choice) || typeof data.transcript!=='string' || data.transcript.length>1000) {this.emit('idle','invalid_result');return;}
      this.trace?.record('transcription',{durationMs:data.timing?.transcriptionMs});
      this.trace?.record('decision',{durationMs:data.timing?.decisionMs});
      this.trace?.record('recognition_end');
      this.choice=data.choice;this.transcript=data.transcript;
      this.pending={choice:data.choice,releasedAt,generation,practice:data.practice===true};
      this.emit('ready');
    } catch { if(generation===this.generation) this.emit('idle','request_failed'); }
    finally {clearTimeout(timer);if(generation===this.generation)this.abort=null;}
  }
  cancel(reason,{clearRepeat=true,preserveReadiness=false}={}) {
    const readiness=preserveReadiness && this.phase==='idle' && this.error==='not_ready' ? {reason:this.reason} : null;
    if(this.phase!=='idle')this.trace?.record('cancel');
    ++this.generation;
    this.abort?.abort();this.abort=null;
    this.capture.cancel();this.pending=null;
    this.maneuver.cancel({clearRepeat});
    this.emit('idle',readiness?'not_ready':null,readiness??{});
  }
  /** Test/calibration menu: run a command as if it had been recognized, with no microphone and no
   *  provider. It then goes through apply() exactly like a voice result (readiness, hands off, practice
   *  when only disarmed, simulation in dry-run). Returns whether it was accepted. */
  runChoice(choice) {
    if (!this.config || !this.session || this.busy || !CHOICES.includes(choice) || choice==='none') return false;
    let practice=false;
    if (this.config.execution==='enabled') {
      // Bind the readiness epoch like a press does, info commands included (apply() checks it).
      const r=this.readiness;
      if (!validEpoch(r?.epoch)) {this.emit('idle','interrupted');return false;}
      if (r.ready!==true && !INFO_CHOICES.includes(choice)) {
        if (r.reason!=='not_armed') {this.emit('idle','not_ready',{reason:REASONS.has(r.reason)?r.reason:null});return false;}
        practice=true;
      }
      this.captureEpoch=r.epoch;this.captureReady=r.ready===true;
    }
    const generation=++this.generation;
    this.choice=choice;this.transcript='';
    this.pending={choice,releasedAt:this.now(),generation,practice};
    this.emit('ready');
    return true;
  }
  /** A deliberate stick or key input: stops a running movement (the pilot always wins) but never a
   *  recording or a recognition in progress. Returns whether a movement was stopped. */
  manualOverride() {
    if(!this.maneuver.busy) return false;
    this.cancel('manual');
    return true;
  }
  reset() {this.cancel('reset');this.session=null;this.transcript='';this.choice='none';this.maneuver.reset();this.emit('idle');}
  apply(manual,context={}) {
    // The engaged, visible, connected pilot page: losing it cancels everything, recording included.
    const sessionSafe=context.role==='pilot' && context.engaged===true && context.visible===true && context.focused===true && context.connected===true;
    // Hands off: sticks centred (within 6 %) and nothing held. Only a movement needs it: recording and
    // interpreting go on while the pilot flies; a result does not start, and a movement stops, under manual input.
    const handsOff=context.heldManual===false && neutral(manual);
    const age=this.now()-context.statusAt;
    const liveSafe=sessionSafe && context.voiceReady===true && context.armed===true && context.mode==='Normal' && age>=0 && age<LIMITS.statusMs;
    if(this.config?.execution==='enabled' && this.busy && (!validEpoch(context.voiceEpoch) || context.voiceEpoch!==this.captureEpoch || (this.captureReady && !liveSafe))){
      this.interrupt({ready:context.voiceReady,reason:this.readiness?.reason});return {...manual};
    }
    if ((this.phase!=='idle'||this.maneuver.busy) && !sessionSafe) {this.cancel('context');return {...manual};}
    const pending=this.pending;
    if(pending){
      this.pending=null;
      if(pending.generation!==this.generation || this.now()-pending.releasedAt>=LIMITS.resultMs){this.emit('idle','stale_result');return {...manual};}
      // Never moves, so it needs the engaged visible pilot page but not live flight readiness.
      if(INFO_CHOICES.includes(pending.choice)){this.emit('idle',null,{info:pending.choice});this.onInfo(pending.choice);return {...manual};}
      // Recognized while disarmed: shown and spoken back, never executed, whatever the state is now.
      if(pending.practice){this.emit('idle',null,{practice:true});return {...manual};}
      if(TURN_CHOICES.includes(pending.choice) && !this.config?.turn){this.emit('idle','turn_uncalibrated');return {...manual};}
      if(DISTANCE_CHOICES.includes(pending.choice) && distanceDurationMs(pending.choice,this.config)===null){this.emit('idle','distance_uncalibrated');return {...manual};}
      if(this.config?.execution==='dry-run'){this.emit('idle',null,{dryRun:true});return {...manual};}
      if(!liveSafe){this.cancel('context');return {...manual};}
      if(!handsOff){this.emit('idle','sticks_in_use');return {...manual};}
      if(pending.choice==='none' || !this.maneuver.start(pending.choice)){this.emit('idle');return {...manual};}
      this.trace?.record('maneuver_start');
      this.emit('executing');
    }
    if(this.maneuver.busy && !(liveSafe && handsOff)){this.cancel('context');return {...manual};}
    if(this.phase==='executing'&&!this.maneuver.busy){this.trace?.record('maneuver_end');this.emit('idle');}
    return this.maneuver.busy ? this.maneuver.apply(manual) : {...manual};
  }
}
