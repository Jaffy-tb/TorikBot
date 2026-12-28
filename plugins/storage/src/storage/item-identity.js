const crypto = require('crypto');
// Canonical object keys, lossless BigInts/Maps and ordered lists. Only the
// top-level component patch is a set; nested lists (lore, container slots) are not.
function canonical(v) {
  if (v == null) return null;
  if (typeof v === 'bigint') return {$bigint: v.toString()};
  if (v instanceof Map) return {$map: [...v].map(([k,x])=>[canonical(k),canonical(x)]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))};
  if (Buffer.isBuffer(v)) return {$buffer:v.toString('base64')};
  if (ArrayBuffer.isView(v)) return {$typed:v.constructor.name,values:Array.from(v,canonical)};
  if (Array.isArray(v)) return v.map(canonical);
  if (typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,canonical(v[k])]));
  return v;
}
const sorted = a => (Array.isArray(a)?a:[]).map(canonical).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
function get(item,key){try{return item[key]}catch{return undefined}}
function text(v,depth=0){
  if(v==null||depth>20)return '';
  if(typeof v==='string'){try{if(/^[{[\"]/.test(v.trim()))return text(JSON.parse(v),depth+1)}catch{}return v.replace(/§[0-9a-fk-or]/gi,'');}
  if(Array.isArray(v))return v.map(x=>text(x,depth+1)).join('');
  if(typeof v==='object'){
    if(v.type==='list'&&v.value?.value)return text(v.value.value,depth+1);
    if(v.type&&'value' in v)return text(v.value,depth+1);
    return text(v.text??v.translate??'',depth+1)+text(v.extra??'',depth+1);
  }return String(v);
}
function enchantments(item,registry){
  const result=[];
  const add=(id,level)=>{
    if(id&&typeof id==='object')id=id.value??id.name??id.id;
    if(level&&typeof level==='object')level=level.value;
    if(id==null||!Number.isFinite(Number(level)))return;
    const name=typeof id==='number'||/^\d+$/.test(String(id))?(registry?.enchantments?.[id]?.name??`#${id}`):String(id).replace(/^minecraft:/,'');
    if(!result.some(e=>e.name===name&&e.level===Number(level)))result.push({name,level:Number(level)});
  };
  const read=(v,depth=0)=>{
    if(!v||depth>12)return;
    if(Array.isArray(v)){v.forEach(x=>read(x,depth+1));return;}
    if(typeof v!=='object')return;
    if(v.type==='list'&&v.value?.value){read(v.value.value,depth+1);return;}
    if(v.type&&'value' in v){read(v.value,depth+1);return;}
    const id=v.name??v.id??v.enchantment??v.enchantmentId;
    const lvl=v.lvl??v.level;
    if(id!=null&&lvl!=null){add(id,lvl);return;}
    if(v.levels||v.enchantments){read(v.levels??v.enchantments,depth+1);return;}
    for(const [k,x] of Object.entries(v))if(k!=='showInTooltip'&&k!=='show_in_tooltip'&&typeof x==='number')add(k,x);
  };
  const components=Array.isArray(item.components)?item.components:[];
  for(const c of components)if(['enchantments','stored_enchantments'].includes(String(c.type).replace(/^minecraft:/,'')))read(c.data);
  for(const k of ['enchantments','stored_enchantments'])read(item.componentMap?.get?.(k)?.data);
  for(const k of ['Enchantments','StoredEnchantments','ench'])read(item.nbt?.value?.[k]);
  read(get(item,'enchants'));
  return result.sort((a,b)=>a.name.localeCompare(b.name)||a.level-b.level);
}
function describeItem(item,registry){
  const components=sorted(item.components), removedComponents=sorted(item.removedComponents);
  // Preserve componentMap too where libraries expose component data only through it.
  const map=item.componentMap instanceof Map?new Map([...item.componentMap].filter(([k])=>!components.some(c=>c.type===k))):null;
  const customName=item.components?.find?.(c=>c.type==='custom_name')?.data??item.componentMap?.get?.('custom_name')?.data??get(item,'customName')??null;
  const itemName=item.componentMap?.get?.('item_name')?.data??item.components?.find?.(c=>c.type==='item_name')?.data;
  const lore=item.components?.find?.(c=>c.type==='lore')?.data??item.componentMap?.get?.('lore')?.data??get(item,'customLore')??[];
  const damage=item.components?.find?.(c=>c.type==='damage')?.data??item.componentMap?.get?.('damage')?.data??get(item,'durabilityUsed')??item.damage??null;
  const maxDurability=item.components?.find?.(c=>c.type==='max_damage')?.data??item.maxDurability??null;
  const name=item.name||'unknown';
  const identity=canonical({version:2,name,unknownType:name==='unknown'?item.type:null,metadata:item.metadata??null,damage,nbt:item.nbt??null,components,removedComponents,componentMap:map?.size?map:null,customName,itemName:itemName??null,lore,legacyEnchants:!components.length&&!item.nbt&&!map?.size?get(item,'enchants')??[]:null});
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  const enchants=enchantments(item,registry);
  const enchanted=enchants.length>0||name==='enchanted_book'||components.some(c=>['enchantments','stored_enchantments'].includes(c.type)&&c.data!=null);
  return {fingerprint,name,displayName:text(customName)||text(itemName)||item.displayName||name,customName:text(customName)||null,count:item.count||0,stackSize:require('./stack-size').stackSize(item,registry),typeId:item.type??null,metadata:item.metadata??null,damage,maxDurability,nbt:identity.nbt,components,removedComponents,lore:Array.isArray(lore)?lore.map(x=>text(x)): [text(lore)],enchants,enchanted,identity};
}
// Why two stacks of the same item have different fingerprints: which parts of their
// identity differ (for the Activity Log, so identity drift can be diagnosed).
function explainDrift(a,b){
  const x=describeItem(a).identity,y=describeItem(b).identity,out=[];
  const show=v=>{const s=JSON.stringify(v);return s&&s.length>160?s.slice(0,160)+'…':s;};
  for(const k of new Set([...Object.keys(x),...Object.keys(y)])){
    if(JSON.stringify(x[k])===JSON.stringify(y[k]))continue;
    if(k==='components'&&Array.isArray(x[k])&&Array.isArray(y[k])){
      const m=l=>new Map(l.map(c=>[c?.type,c]));const mx=m(x[k]),my=m(y[k]);
      for(const t of new Set([...mx.keys(),...my.keys()]))if(JSON.stringify(mx.get(t))!==JSON.stringify(my.get(t)))out.push(`component ${t}: ${show(mx.get(t)?.data)} -> ${show(my.get(t)?.data)}`);
    }else out.push(`${k}: ${show(x[k])} -> ${show(y[k])}`);
  }
  return out.join('; ')||'no visible difference';
}
// Plain = no custom name, lore or enchantments, and no item components except wear. The
// server's custom items run actions when used, and a test server has reskinned vanilla items
// (paper with its own model/data, no name) that recipes and stacks don't treat as vanilla.
const HARMLESS_COMPONENTS=new Set(['damage','repair_cost']);
function plainDesc(d){
 if(!d||d.customName||(d.lore||[]).some(x=>x&&String(x).trim())||(d.enchants||[]).length||d.enchanted)return false;
 if((Array.isArray(d.components)?d.components:[]).some(c=>!HARMLESS_COMPONENTS.has(String(c?.type||'').replace(/^minecraft:/,''))))return false;
 if(d.nbt&&typeof d.nbt==='object'&&Object.keys(d.nbt.value||d.nbt).length)return false;   // pre-1.20.5 custom data
 return true;
}
module.exports={describeItem,canonical,enchantments,explainDrift,plainDesc};
