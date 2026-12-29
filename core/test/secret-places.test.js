const test=require('node:test'),assert=require('node:assert/strict');
const secret=require('../src/system/secret-places');
test('coordinates near a secret place are taken out, however they are written',()=>{
 assert.equal(secret.hide('at 1, 64, 2'),'at 1, 64, 2');
 const off=secret.add(()=>[{x:1000,z:-2000,r:100}]);
 try{
  for(const t of ['at 1010, 65, -2010','(1010.5 65.0 -2010.25)','x: 1010, y: 65, z: -2010','{"x":1010,"y":65,"z":-2010}'])assert.ok(!/1010/.test(secret.hide(t)),secret.hide(t));
  assert.equal(secret.hide('at 5000, 65, -2010'),'at 5000, 65, -2010');assert.equal(secret.hide('took 64, 12, 3 items'),'took 64, 12, 3 items');
  assert.ok(!JSON.stringify(secret.hideDetails({bot:'a',position:{x:1010,y:65,z:-2010}})).includes('1010'));assert.deepEqual(secret.hideDetails({a:1}),{a:1});
 }finally{off();}
 assert.equal(secret.hide('at 1010, 65, -2010'),'at 1010, 65, -2010');
});
