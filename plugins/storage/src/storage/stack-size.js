function valid(n){return Number.isInteger(n)&&n>0&&n<=99?n:null;}
function stackSize(item,registry){
 const components=Array.isArray(item?.components)?item.components:[];
 const raw=components.find(c=>String(c.type).replace(/^minecraft:/,'')==='max_stack_size')?.data??item?.componentMap?.get?.('max_stack_size')?.data;
 return valid(raw?.value??raw)??valid(item?.stackSize)??valid(registry?.itemsByName?.[item?.name]?.stackSize)??null;
}
module.exports={stackSize};
