const defaults = Object.freeze({enabled:true, threshold:16, exclusions:Object.freeze(['golden_apple','enchanted_golden_apple']), useStorage:false});
function normalizeName(value){return String(value).trim().toLowerCase().replace(/^minecraft:/,'').replace(/\s+/g,'_');}
function validate(input){
 if(!input || typeof input.enabled !== 'boolean' || typeof input.useStorage !== 'boolean') throw Error('Choose valid auto-eat and food source options');
 if(!Number.isInteger(input.threshold)||input.threshold<1||input.threshold>19)throw Error('Hunger threshold must be an integer from 1 to 19');
 if(!Array.isArray(input.exclusions)||input.exclusions.length>256||input.exclusions.some(x=>typeof x!=='string'||! /^[a-z0-9_]+$/.test(normalizeName(x))||x.length>128))throw Error('Use item IDs or names, one per line');
 return {enabled:input.enabled,threshold:input.threshold,exclusions:[...new Set(input.exclusions.map(normalizeName))],useStorage:input.useStorage};
}
const risky=new Set(['rotten_flesh','spider_eye','poisonous_potato','pufferfish','chicken','chorus_fruit','suspicious_stew']);
function choices(items,foods,settings){
 return items.filter(i=>i && i.count>0 && foods[i.name]?.foodPoints>0 && !settings.exclusions.includes(normalizeName(i.name)))
 .sort((a,b)=>Number(risky.has(a.name))-Number(risky.has(b.name)) || (foods[b.name].foodPoints+Number(foods[b.name].saturation||0))-(foods[a.name].foodPoints+Number(foods[a.name].saturation||0)));
}
module.exports={defaults,validate,choices,normalizeName};
