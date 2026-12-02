import { cookieToken } from './auth.js';
import { CHOICES, INFO_CHOICES } from '../../web/js/voicemaneuver.js';

export const VOICE_LIMITS = Object.freeze({ recordingMs:5000, uploadBytes:512*1024, uploadMs:6000, processingMs:5000, resultMs:6000, statusMs:500 });
// One JPEG video frame for /voice/describe; the answer is spoken by the page.
export const VISION_LIMITS = Object.freeze({ imageBytes:1024*1024, processingMs:10000, textChars:600, intervalMs:1000 });
// audio/wav: the pilot page's Web Audio capture (16 kHz mono PCM) from a microphone kept open.
const MIME = new Set(['audio/webm','audio/webm;codecs=opus','audio/mp4','audio/mp4;codecs=mp4a.40.2','audio/wav']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
class RouteError extends Error { constructor(status, code, reason) { super(code); this.status=status; this.code=code; this.reason=reason; } }
const fail = (status, code, reason) => new RouteError(status, code, reason);
function send(res, status, body) {
  res.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store', ...([408,413].includes(status)?{Connection:'close'}:{}) });
  res.end(JSON.stringify(body));
}
function sameOrigin(req) {
  try {
    const expected = `${req.socket?.encrypted ? 'https' : 'http'}://${req.headers.host}`;
    return typeof req.headers.origin === 'string' && new URL(req.headers.origin).origin === expected && req.headers.origin === expected;
  } catch { return false; }
}
function readBody(req, signal, maxBytes = VOICE_LIMITS.uploadBytes, tooLarge = 'audio_too_large', empty = 'invalid_audio') {
  return new Promise((resolve,reject)=>{
    let size=0;const chunks=[];
    const clean=()=>{req.off('data',data);req.off('end',end);req.off('aborted',aborted);req.off('error',aborted);signal.removeEventListener('abort',abort);clearTimeout(timer);};
    const done=(err,value)=>{clean();err?reject(err):resolve(value);};
    const data=chunk=>{size+=chunk.length;if(size>maxBytes){req.pause();done(fail(413,tooLarge));}else chunks.push(chunk);};
    const end=()=>done(size?null:fail(400,empty),Buffer.concat(chunks));
    const aborted=()=>done(fail(409,'aborted'));
    const abort=()=>done(signal.reason ?? fail(409,'aborted'));
    const timer=setTimeout(()=>done(fail(408,'upload_timeout')),VOICE_LIMITS.uploadMs);
    req.on('data',data);req.on('end',end);req.on('aborted',aborted);req.on('error',aborted);signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted)abort();
  });
}

/** Raw authenticated audio only. No CORS, file storage, model numeric parameters or raw provider errors. */
// log: the connection log. One line per command/describe request: size, timing and result (choice or
// error code), and the heard text only with voice.logTranscripts (for debugging recognition).
export function voiceRoutes({cfg,hub,sessions,provider,now=()=>performance.now(),log=()=>{}}) {
  const states=new Map(), work=new Set(), looks=new Map();let pipeline=false,describing=false,closed=false;
  const invalidator=c=>{for(const task of work)if(task.record===c)task.controller.abort(fail(409,'session_changed'));for(const [key,state]of states)if(state.record===c)states.delete(key);};
  hub.voiceInvalidators.add(invalidator);
  const route=async(req,res)=>{
    let path;try{path=new URL(req.url,'http://local').pathname;}catch{return false;}
    if(path!=='/voice/config'&&path!=='/voice/command'&&path!=='/voice/describe')return false;
    // IncomingMessage can emit a transport error after abort cleanup has completed.
    // Keep a request-lifetime backstop; the upload listener still handles active errors.
    req.on('error', () => {});
    let task,state,timer,onDisconnect;
    const diag={ev:path==='/voice/describe'?'voice_describe':'voice',name:null,bytes:0,started:now()};
    try {
      const user=sessions.get(cookieToken(req));if(!user)throw fail(401,'unauthorized');
      diag.name=user.name??null;
      if(!cfg.voice||closed)throw fail(404,'voice_disabled');
      if(path==='/voice/config'){
        if(req.method!=='GET')throw fail(405,'method_not_allowed');
        if(req.headers.origin!==undefined&&!sameOrigin(req))throw fail(403,'forbidden');
        const {execution='dry-run',shortMs=250,mediumMs=500,strength=50,turn=null,move=null,climb=null}=cfg.voice;
        send(res,200,{execution,shortMs,mediumMs,strength,...(turn?{turn}:{}),...(move?{move}:{}),...(climb?{climb}:{}),limits:VOICE_LIMITS});return true;
      }
      if(req.method!=='POST')throw fail(405,'method_not_allowed');
      if(!sameOrigin(req))throw fail(403,'forbidden');
      const sessionText=req.headers['x-voice-session'],capability=req.headers['x-voice-capability'],requestId=req.headers['x-voice-request'];
      if(typeof sessionText!=='string'||!/^\d{1,10}$/.test(sessionText)||!Number.isInteger(Number(sessionText))||Number(sessionText)<1||Number(sessionText)>0xffffffff)throw fail(400,'invalid_session');
      const session=Number(sessionText);
      if(path==='/voice/describe'){
        // Never moves the aircraft: no flight readiness, only the exact active pilot.
        if(typeof capability!=='string'||capability.length>128||!hub.authorizeVoice({user,session,capability}))throw fail(403,'forbidden');
        const langText=req.headers['x-voice-lang']??'es';
        if(!['es','en'].includes(langText))throw fail(400,'invalid_language');
        const type=typeof req.headers['content-type']==='string'?req.headers['content-type'].toLowerCase().trim():'';
        if(type!=='image/jpeg')throw fail(415,'unsupported_image');
        const length=req.headers['content-length'];
        if(length!==undefined&&(typeof length!=='string'||!/^\d{1,10}$/.test(length)))throw fail(400,'invalid_length');
        if(length!==undefined&&Number(length)>VISION_LIMITS.imageBytes)throw fail(413,'image_too_large');
        const look=looks.get(capability)??{last:-Infinity};
        if(describing||now()-look.last<VISION_LIMITS.intervalMs)throw fail(409,'busy');
        look.last=now();looks.set(capability,look);describing=true;
        task={record:hub.clients.get(hub.authorizeVoice({user,session,capability})),controller:new AbortController(),describe:true};work.add(task);
        onDisconnect=()=>task.controller.abort(fail(409,'aborted'));
        req.on('aborted',onDisconnect);res.on?.('close',onDisconnect);
        const image=await readBody(req,task.controller.signal,VISION_LIMITS.imageBytes,'image_too_large','invalid_image');
        diag.bytes=image.length;
        if(task.controller.signal.aborted)throw task.controller.signal.reason;
        if(image.length<3||image[0]!==0xff||image[1]!==0xd8||image[2]!==0xff)throw fail(400,'invalid_image');
        if(!provider?.describe)throw fail(503,'provider_unconfigured');
        const canceled=new Promise((_,reject)=>{
          const abort=()=>reject(task.controller.signal.reason ?? fail(409,'aborted'));
          task.controller.signal.addEventListener('abort',abort,{once:true});
          timer=setTimeout(()=>task.controller.abort(fail(504,'processing_timeout')),VISION_LIMITS.processingMs);
          if(task.controller.signal.aborted)abort();
        });
        const pending=Promise.resolve().then(()=>provider.describe({image:new Uint8Array(image),lang:langText,signal:task.controller.signal}));
        pending.catch(()=>{});
        const result=await Promise.race([pending,canceled]);
        if(!sessions.get(cookieToken(req))||!hub.authorizeVoice({user:sessions.get(cookieToken(req)),session,capability}))throw fail(409,'session_changed');
        const text=typeof result?.text==='string'?result.text.trim():'';
        if(!text||text.length>VISION_LIMITS.textChars)throw fail(502,'provider_error');
        diag.result='ok';
        send(res,200,{text});return true;
      }
      const epochText=req.headers['x-voice-epoch'];
      const epoch=typeof epochText==='string' && /^\d{1,16}$/.test(epochText) && Number.isSafeInteger(Number(epochText)) ? Number(epochText) : null;
      // Only disarmed: a recording may still be recognized, because the result may be a command
      // that never moves (INFO_CHOICES), or practice on the ground: any other result is returned
      // marked practice:true so the pilot sees and hears what was understood; the page never executes it.
      let deferred=null;
      const checkLive=()=>{
        if(cfg.voice.execution!=='enabled')return;
        const readiness=hub.voiceReadiness(session);
        if(!readiness.ready)throw fail(409,'not_ready',readiness.reason);
        if(epoch===null || epoch!==hub.voiceEpoch)throw fail(409,'interrupted');
      };
      const checkLiveOrDefer=()=>{try{checkLive();}catch(err){if(err.code==='not_ready'&&err.reason==='not_armed'){deferred??=err;return;}throw err;}};
      if(typeof requestId!=='string'||!UUID.test(requestId))throw fail(400,'invalid_request');
      if(typeof capability!=='string'||capability.length>128)throw fail(403,'forbidden');
      const client=hub.authorizeVoice({user,session,capability});
      if(!client){
        const pilot = hub.clients.get(hub.pilot);
        if(pilot?.voiceCapability===capability && pilot.session!==session)throw fail(409,'session_changed');
        throw fail(403,'forbidden');
      }
      const mime=typeof req.headers['content-type']==='string'?req.headers['content-type'].toLowerCase().replace(/\s/g,'').replace(/codecs="([^"]+)"/,'codecs=$1'):'';
      if(!MIME.has(mime))throw fail(415,'unsupported_audio');
      const length=req.headers['content-length'];
      if(length!==undefined&&(typeof length!=='string'||!/^\d{1,10}$/.test(length)))throw fail(400,'invalid_length');
      if(length!==undefined&&Number(length)>VOICE_LIMITS.uploadBytes)throw fail(413,'audio_too_large');
      checkLiveOrDefer();
      state=states.get(capability);
      if(!state){state={ids:new Set(),last:-Infinity,busy:false,record:hub.clients.get(client)};states.set(capability,state);}
      if(state.busy||state.ids.has(requestId)||now()-state.last<1000||pipeline)throw fail(409,'busy');
      if(state.ids.size>=128){hub.renewVoice(client);throw fail(409,'capability_exhausted');}
      state.ids.add(requestId);state.last=now();state.busy=true;
      task={client,record:state.record,controller:new AbortController()};work.add(task);
      onDisconnect=()=>task.controller.abort(fail(409,'aborted'));
      req.on('aborted',onDisconnect);
      // A response socket closing after upload also cancels provider work.
      res.on?.('close',onDisconnect);
      diag.mime=mime;
      const audio=await readBody(req,task.controller.signal);
      diag.bytes=audio.length;
      if(task.controller.signal.aborted)throw task.controller.signal.reason;
      checkLiveOrDefer();
      if(pipeline)throw fail(409,'busy');
      if(!provider)throw fail(503,'provider_unconfigured');
      pipeline=true;
      const pending=Promise.resolve().then(()=>provider.recognize({audio,mime,signal:task.controller.signal}));
      pending.finally(()=>{pipeline=false;}).catch(()=>{});
      const canceled=new Promise((_,reject)=>{
        const abort=()=>reject(task.controller.signal.reason ?? fail(409,'aborted'));
        task.controller.signal.addEventListener('abort',abort,{once:true});
        timer=setTimeout(()=>task.controller.abort(fail(504,'processing_timeout')),VOICE_LIMITS.processingMs);
        if(task.controller.signal.aborted)abort();
      });
      const result=await Promise.race([pending,canceled]);
      if(!sessions.get(cookieToken(req))||hub.authorizeVoice({user:sessions.get(cookieToken(req)),session,capability})!==client)throw fail(409,'session_changed');
      if(!CHOICES.includes(result?.choice)||typeof result.transcript!=='string'||result.transcript.length>1000)throw fail(502,'provider_error');
      let practice=false;
      if(!INFO_CHOICES.includes(result.choice)){if(deferred)practice=true;else checkLive();}
      const timing={};for(const key of ['transcriptionMs','decisionMs']){const v=result.timing?.[key];timing[key]=Number.isFinite(v)&&v>=0?v:0;}
      Object.assign(diag,{result:result.choice,chars:result.transcript.length,quick:timing.decisionMs===0,transcriptionMs:Math.round(timing.transcriptionMs),decisionMs:Math.round(timing.decisionMs),...(practice?{practice:true}:{}),...(cfg.voice?.logTranscripts===true?{heard:result.transcript}:{})});
      send(res,200,{requestId,session,choice:result.choice,transcript:result.transcript,timing,...(practice?{practice:true}:{})});
    }catch(err){
      const own=err instanceof RouteError;
      const status=own?err.status:(err?.code==='provider_unconfigured'?503:502);
      // Only errors created in this module are allowed to carry response codes.
      diag.result=own?err.code:status===503?'provider_unconfigured':'provider_error';
      if(own&&err.code==='not_ready')diag.reason=err.reason;
      send(res,status,{error:own?err.code:status===503?'provider_unconfigured':'provider_error',...(own&&err.code==='not_ready'?{reason:err.reason}:{})});
    }finally{
      clearTimeout(timer);
      if(task){req.off('aborted',onDisconnect);res.off?.('close',onDisconnect);work.delete(task);if(task.describe)describing=false;else state.busy=false;}
      // Drain rejected bodies without buffering or affecting the independent WebSocket path.
      if(!req.readableEnded)req.resume();
      if((path==='/voice/command'||path==='/voice/describe')&&diag.result!==undefined){const {started,...line}=diag;log({...line,ms:Math.round(now()-started)});}
    }
    return true;
  };
  route.close=()=>{closed=true;hub.voiceInvalidators.delete(invalidator);for(const task of work)task.controller.abort(fail(409,'aborted'));states.clear();};
  return route;
}
