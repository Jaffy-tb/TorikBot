const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');
const {make,problems,leaveOut,OUT}=require('../../packaging/store/quick-tips');
test('every plugin has quick tips, their buttons exist, and QUICK-TIPS.md is up to date',()=>assert.equal(fs.readFileSync(OUT,'utf8'),make()));
test('it notices a missing plugin, a button that is gone, a long text, Markdown and a refused word',()=>{
 const tip=text=>({title:'t',text}),tips=(steps,general=[tip('a'),tip('b'),tip('c')])=>({kind:'torikbot-tips',general,plugins:[{name:'one',use:steps,tips:[]}]});
 const of=(t,more={})=>problems(t,{names:['one'],screen:'jobs one start',...more}).join('\n');
 assert.equal(of(tips(['Open Jobs → One.','Press "Start".'])),'');
 assert.match(of(tips(['x']),{names:['one','two']}),/two: no entry/);
 assert.match(of(tips(['Press "Begin".'])),/"Begin" isn't in the program/);assert.match(of(tips(['Open Jobs → Two.'])),/"Two" isn't in/);
 assert.match(of(tips(['x'.repeat(301)])),/301 characters/);assert.match(of(tips(['a **b**'])),/plain text only/);
 assert.match(of(tips(['our secret plan']),{words:['secret']}),/1 of the words/);
});
test('a part that a release leaves out takes its own texts along and nothing else',()=>{
 const t=()=>({general:[{title:'Let bots fly out of trouble'},{title:'Other'}],plugins:[{name:'crafting',use:['a'],tips:['It can buy what no bot can get, and more','b']},{name:'shop',use:['Buy'],tips:[]}]});
 assert.deepEqual(leaveOut(t(),'flying'),{...t(),general:[{title:'Other'}]});
 const s=leaveOut(t(),'shop-buying');assert.equal(s.general.length,2);assert.deepEqual(s.plugins[0],{name:'crafting',use:['a'],tips:['b']});assert.match(s.plugins[1].use.join(),/nothing to set up/);
 assert.throws(()=>leaveOut(t(),'x'),/not x/);
});
