// Cooperative cancellation with bounded waits. Never release the queue while an
// abandoned inventory operation can still send packets on the active session.
// rc.65: every running task has its own entry (several storage bots run tasks at the same
// time). Code finds its own task through the task context (context.js); begin() outside the
// queue (tests, older callers) sets the one fallback entry used where there is no context.
const context=require('./context');
const actives=new Map();
let legacy=null, looseDepth=0;
const GRACE_MS=3000;
class CancelledError extends Error { constructor(){super('Cancelled by user; unresolved transfers remain protected');this.name='CancelledError';} }
// opts.botId: the bot the task runs on. opts.scoped: the queue runs the task inside
// context.run(..., {cancel: entry}), so this entry is not the fallback.
function begin(id,type,report,opts={}){
 const entry={id,type,report,botId:opts.botId??null,requested:false,requestedAt:0,depth:0,controller:new AbortController()};
 actives.set(id,entry);if(!opts.scoped)legacy=entry;return entry;
}
function cur(){const s=context.store();if(s&&'cancel' in s)return s.cancel||null;return legacy;}
function activity(stage,details={}){const a=cur();if(a&&!a.requested)a.report?.(stage,details);}
const pub=a=>a?{id:a.id,type:a.type,botId:a.botId,requestedAt:a.requestedAt}:null;
// This code's task, else (outside every task) the fallback or the first running task.
function current(){const a=cur();if(a)return pub(a);return pub(actives.values().next().value);}
function list(){return [...actives.values()].map(pub);}
function end(entry){
 const a=entry&&typeof entry==='object'?entry:(entry!=null?actives.get(entry):legacy);
 if(!a){legacy=null;looseDepth=0;return;}
 actives.delete(a.id);if(legacy===a)legacy=null;a.depth=0;
}
function find(id){return actives.get(id)||(legacy?.id===id?legacy:null);}
function request(id){const a=find(id);if(!a)return false;if(!a.requested){a.requested=true;a.requestedAt=Date.now();a.controller.abort();}return true;}
function requested(id){if(id!=null)return !!find(id)?.requested;return !!cur()?.requested;}
function check(){const a=cur();if(a?.requested&&!a.depth)throw new CancelledError();}
function navigationCheck(){if(cur()?.requested)throw new CancelledError();}
async function critical(fn){const a=cur();if(a)a.depth++;else looseDepth++;try{return await fn();}finally{if(a)a.depth=Math.max(0,a.depth-1);else looseDepth=Math.max(0,looseDepth-1);}}
// For network operations, permit a short grace period for server confirmation.
// If the operation is abandoned, invalidate the session before throwing.
async function bounded(fn,ms,message,{grace=0,onAbandon}={}){
 const task=cur();let timer,cancelTimer,listener,settled=false,abandoned=false;
 const stop=(reject,error)=>{if(settled||abandoned)return;abandoned=true;try{onAbandon?.(error);}catch{}reject(error);};
 try{
  return await Promise.race([new Promise((resolve,reject)=>{
   if(task){listener=()=>{const remaining=Math.max(0,grace-(Date.now()-task.requestedAt));if(!remaining)stop(reject,new CancelledError());else cancelTimer=setTimeout(()=>stop(reject,new CancelledError()),remaining);};task.controller.signal.addEventListener('abort',listener,{once:true});if(task.requested){listener();if(!grace||Date.now()-task.requestedAt>=grace)return;}}
   timer=setTimeout(()=>stop(reject,Error(message)),ms);
   Promise.resolve().then(()=>{if(!abandoned)return fn();}).then(value=>{if(!abandoned)resolve(value);},reject);
  })]);
 }finally{settled=true;clearTimeout(timer);clearTimeout(cancelTimer);if(task&&listener)task.controller.signal.removeEventListener('abort',listener);}
}
function abortSession(bot,reason){const connection=require('../bot/connection');if(connection.getBot()===bot)connection.resetSession?.(bot,reason);}
function network(fn,ms,message,bot,{grace=GRACE_MS}={}){return bounded(fn,ms,message,{grace,onAbandon:e=>abortSession(bot,e.message)});}
// rc.193: one timer and nothing that could run out. It used to be bounded() with a limit of a second more, and when
// the program was busy for that long right at the start, the limit came first: "Wait timed out", and the task failed.
function sleep(ms,{interruptible=true}={}){
 const signal=interruptible?cur()?.controller.signal:null;
 return new Promise((resolve,reject)=>{
  let timer;const stop=()=>{clearTimeout(timer);reject(new CancelledError());};
  if(signal?.aborted)return stop();
  timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},Math.max(0,Number(ms)||0));
  signal?.addEventListener('abort',stop,{once:true});
 });
}
module.exports={activity,current,list,begin,end,request,requested,check,navigationCheck,critical,bounded,network,sleep,abortSession,GRACE_MS,CancelledError};
