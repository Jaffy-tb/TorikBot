const {test,beforeEach,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const cancel=require('../src/tasks/cancellation');
const connectionPath=require.resolve('../src/bot/connection');
let current, resets;
beforeEach(()=>{cancel.end();current={};resets=[];require.cache[connectionPath]={id:connectionPath,filename:connectionPath,loaded:true,exports:{getBot:()=>current,resetSession:(old,reason)=>{assert.equal(old,current);resets.push(reason);current=null;}}};});
afterEach(()=>{cancel.end();});
test('cancel interrupts a never-ending inventory sync and invalidates old session',async()=>{
 cancel.begin(101,'recover_sort');const old=current;let started;const entered=new Promise(r=>started=r);
 const pending=cancel.network(()=>{started();return new Promise(()=>{});},60000,'Sync timeout',old,{grace:0});
 const rejected=assert.rejects(pending,cancel.CancelledError);await entered;cancel.request(101);await rejected;assert.equal(current,null);assert.equal(resets.length,1);
});
test('network cancellation allows an in-flight confirmed click to finish within grace',async()=>{
 cancel.begin(102,'sort_dropoff');let release;const old=current;
 const pending=cancel.network(()=>new Promise(r=>release=r),1000,'Click timeout',old,{grace:100});
 await Promise.resolve();cancel.request(102);release('confirmed');assert.equal(await pending,'confirmed');assert.equal(current,old);assert.equal(resets.length,0);
});
test('network timeout invalidates session before returning failure',async()=>{
 const old=current;await assert.rejects(cancel.network(()=>new Promise(()=>{}),15,'Sync timed out',old),/Sync timed out/);assert.equal(current,null);assert.equal(resets.length,1);
});
test('cancelling a long recovery wait does not wait for its timer',async()=>{
 cancel.begin(103,'recover_sort');const pending=cancel.sleep(60000);const rejected=assert.rejects(pending,cancel.CancelledError);cancel.request(103);await rejected;assert.equal(resets.length,0);
});
test('delivery navigation can be cancelled even inside transfer ownership',async()=>{
 cancel.begin(104,'deliver');await assert.rejects(cancel.critical(async()=>{cancel.request(104);cancel.navigationCheck();}),cancel.CancelledError);
});
test('an in-flight click that never confirms is abandoned after cancellation grace',async()=>{
 cancel.begin(106,'sort_dropoff');const old=current;let started;const entered=new Promise(r=>started=r);
 const pending=cancel.network(()=>{started();return new Promise(()=>{});},60000,'Click timeout',old,{grace:15});
 const rejection=assert.rejects(pending,cancel.CancelledError);await entered;cancel.request(106);await rejection;assert.equal(current,null);assert.equal(resets.length,1);
});

// rc.193, "Task failed: Wait timed out" ten times, for a wait of one second.
test('a wait never fails because the program was busy, or because its length is odd',async()=>{
 const busy=ms=>{const t=Date.now();while(Date.now()-t<ms);};
 queueMicrotask(()=>busy(1100));await cancel.sleep(20);
 for(const ms of [0,-5000,NaN,undefined])await cancel.sleep(ms);
 cancel.begin(107,'deliver');cancel.request(107);await assert.rejects(cancel.sleep(5),cancel.CancelledError);
});
