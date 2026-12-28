require('./helpers/host');const {test}=require('node:test');const assert=require('node:assert/strict');
const {checkLost}=require('../src/automation/sort-recovery');const {fp}=require('../src/storage/transfer');const {explainDrift}=require('../src/storage/item-identity');
const potion=(extra)=>({name:'splash_potion',displayName:'Splash Potion',count:1,components:[{type:'potion_contents',data:{potionId:24,...extra}}]});
test('the same item with new item data is not treated as lost, and the difference is explained',()=>{
 const a=potion({}),b=potion({customColor:5});assert.notEqual(fp(a),fp(b));
 assert.match(explainDrift(a,b),/potion_contents/);
 const q=l=>{const m=new Map();for(const i of l)m.set(fp(i),(m.get(fp(i))||0)+i.count);return m;};
 checkLost(q([a]),q([b]),[a],[b]);
 assert.throws(()=>checkLost(q([a]),q([]),[a],[]),/lost items.*1 Splash Potion/);
});
