// Asking for stored items from anywhere: the request window, the search on All bots, the item
// results in quick search, "Ask again", and the deliveries under way. Loaded after app.js and
// uses its helpers (api, esc, toast, itemLines, slotButton...).
(function(){
 if(!pluginOn('storage'))return;
 const RECENT='torik-recent-requests',DEST='torik-request-chest';
 const known=new Map(); // fingerprint → the item as last listed by the server
 const num=n=>Number(n||0).toLocaleString();
 const recents=()=>{try{const a=JSON.parse(localStorage.getItem(RECENT)||'[]');return Array.isArray(a)?a:[];}catch{return [];}};
 const save=(k,v)=>{try{localStorage.setItem(k,v);}catch{}};
 const know=items=>{for(const i of items)known.set(i.fingerprint,i);};

 // Every word must match the name, id, enchantments ("Sharpness 5") or lore. The server matches one
 // phrase, so it gets the longest word and the rest is checked here. Stocked and closest names first.
 async function find(q){
  const words=q.toLowerCase().split(/\s+/).filter(Boolean);if(!words.length)return [];
  const longest=[...words].sort((a,b)=>b.length-a.length)[0];
  const {items}=await api('/api/items?pageSize=250&q='+encodeURIComponent(longest));know(items);
  const text=i=>[i.display_name,i.item_name.replace(/_/g,' '),i.item_name,...itemLines(i),...(i.lore||[])].join(' ').toLowerCase();
  const phrase=words.join(' ');
  const rank=i=>{const n=i.display_name.toLowerCase();return (i.stored>0?0:4)+(n===phrase?0:n.startsWith(phrase)?1:n.includes(phrase)?2:3);};
  return items.filter(i=>{const t=text(i);return words.every(w=>t.includes(w));}).sort((a,b)=>rank(a)-rank(b)||b.stored-a.stored);
 }
 const describe=i=>[itemLines(i)[0],i.stored>0?`${num(i.stored)} in storage`:'none sorted yet'].filter(Boolean).join(' · ');
 const entry=i=>({label:i.display_name,hint:describe(i),img:i.icon,run:()=>open(i)});
 const recentEntries=()=>recents().map(r=>({label:r.name,hint:`last time ${num(r.quantity)}`,img:r.icon,run:()=>again(r.fingerprint)}));

 // ---- Request window ----
 let item=null,available=0,stack=0;
 const inStacks=()=>$('delivery-unit').value==='stacks';
 const amount=()=>Number($('delivery-quantity').value||0)*(inStacks()?stack:1);
 function describeAmount(){
  const n=amount(),full=stack>1?Math.floor(n/stack):0,rest=full?n%stack:0;
  $('delivery-quantity').max=Math.floor(available/(inStacks()?stack:1));
  $('delivery-total').textContent=`${num(n)} item${n===1?'':'s'}${full?` (${num(full)} stack${full===1?'':'s'}${rest?` and ${rest}`:''})`:''} of ${num(available)} in storage`;
  for(const b of $('delivery-presets').children)b.setAttribute('aria-pressed',String(Number(b.dataset.amount)===n));
 }
 function setAmount(n){$('delivery-unit').value='items';$('delivery-quantity').value=n;describeAmount();}
 function presets(){
  const list=[[1,'1'],[16,'16']];
  if(stack>1)list.push([stack,'1 stack'],[stack*2,'2 stacks'],[stack*5,'5 stacks'],[stack*27,'Shulker box (27 stacks)']);
  const seen=new Set();
  return list.filter(([n])=>n<available&&!seen.has(n)&&seen.add(n)).concat([[available,`All ${num(available)}`]]);
 }
 async function open(i,quantity){
  try{
   if(!(i.stored>0)){toast(`No ${i.display_name} is sorted into storage right now`);return;}
   if(!cachedChests.length)await loadChests();
   const to=cachedChests.filter(c=>c.enabled&&['bringto','destination'].includes(c.role));
   if(!to.length){toast('Give a chest the Bring-To or Destination role in Chests first');return;}
   item=i;available=Number(i.stored);stack=Number(i.stack_size)||0;
   $('delivery-title').textContent=i.display_name;$('delivery-title').classList.toggle('enchanted-text',!!i.enchanted);
   const img=$('delivery-icon');img.hidden=false;img.classList.remove('loaded');img.onload=()=>img.classList.add('loaded');img.onerror=()=>{img.hidden=true;};img.src=i.icon||'';
   $('delivery-info').innerHTML=[...itemLines(i),...(i.lore||[])].map(l=>`<div>${esc(l)}</div>`).join('');
   $('delivery-unit').options[1].disabled=!(stack>1)||available<stack;
   $('delivery-presets').innerHTML=presets().map(([n,l])=>`<button type="button" class="action" data-amount="${n}">${esc(l)}</button>`).join('');
   setAmount(Math.min(available,quantity||stack||1));
   $('delivery-destination').innerHTML=to.map(c=>`<option value="${c.id}">${esc(c.detected_name||c.name)} · ${c.x}, ${c.y}, ${c.z}</option>`).join('');
   const last=to.find(c=>String(c.id)===localStorage.getItem(DEST));
   $('delivery-destination').value=String((last||to.find(c=>c.role==='bringto')||to[0]).id);
   const bot=botsState.bots.find(b=>b.id===storageBotShown()),off=bot&&bot.state?.status!=='online';
   $('delivery-offline').hidden=!off;$('delivery-offline').textContent=off?`${bot.name} is offline. The delivery waits until it is back.`:'';
   if(!$('delivery-dialog').open)$('delivery-dialog').showModal();
   $('delivery-quantity').focus();$('delivery-quantity').select();
  }catch(e){toast(e.message);}
 }
 // The stock has likely changed since last time, so look the item up again.
 async function again(fingerprint){
  const r=recents().find(x=>x.fingerprint===fingerprint);if(!r)return;
  try{
   const {items}=await api('/api/items?pageSize=250&q='+encodeURIComponent(r.name));know(items);
   const i=items.find(x=>x.fingerprint===fingerprint);
   if(i)open(i,r.quantity);else toast(`${r.name} is not in storage any more`);
  }catch(e){toast(e.message);}
 }
 window.requestItem=fingerprint=>{const i=known.get(fingerprint);if(i)open(i);};
 $('delivery-presets').addEventListener('click',e=>{const b=e.target.closest('[data-amount]');if(b)setAmount(Number(b.dataset.amount));});
 $('delivery-unit').addEventListener('change',()=>{$('delivery-quantity').value=inStacks()?1:Math.min(available,stack||1);describeAmount();});
 $('delivery-quantity').addEventListener('input',describeAmount);
 $('delivery-cancel').addEventListener('click',()=>$('delivery-dialog').close());
 $('delivery-dialog').addEventListener('click',e=>{if(e.target===e.currentTarget)e.currentTarget.close();});
 $('delivery-form').addEventListener('submit',async e=>{
  e.preventDefault();const submit=e.currentTarget.querySelector('button[type=submit]');if(submit.disabled)return;submit.disabled=true;
  const quantity=amount(),chest=$('delivery-destination').value;
  try{
   await api('/api/requests',{method:'POST',body:JSON.stringify({fingerprint:item.fingerprint,quantity,destinationChestId:Number(chest)})});
   save(DEST,chest);
   save(RECENT,JSON.stringify([{fingerprint:item.fingerprint,name:item.display_name,icon:item.icon,quantity},...recents().filter(r=>r.fingerprint!==item.fingerprint)].slice(0,10)));
   $('delivery-dialog').close();toast(`${num(quantity)} ${item.display_name} requested`);drawRecents();loadTasks();
  }catch(err){toast(err.message);}finally{submit.disabled=false;}
 });

 // ---- Ask again, deliveries under way ----
 function drawRecents(){
  const list=recents();
  for(const box of document.querySelectorAll('[data-again]')){box.hidden=!list.length;box.innerHTML='<span class="muted">Ask again</span>'+list.map(r=>`<button type="button" class="action" data-again-item="${esc(r.fingerprint)}">${r.icon?`<img src="${esc(r.icon)}" alt="" onerror="this.hidden=true">`:''}${esc(r.name)} <small>×${num(r.quantity)}</small></button>`).join('');}
 }
 document.addEventListener('click',e=>{const b=e.target.closest('[data-again-item]');if(b)again(b.dataset.againItem);});
 let liveMarkup='';
 function showDeliveries(tasks){
  const read=v=>{try{return (typeof v==='string'?JSON.parse(v):v)||{};}catch{return {};}};
  const list=tasks.filter(t=>t.type==='deliver'&&['queued','running'].includes(t.status)).sort((a,b)=>a.id-b.id);
  const html=list.slice(0,6).map(t=>{const p=read(t.payload),g=read(t.progress),name=known.get(p.fingerprint)?.display_name||recents().find(r=>r.fingerprint===p.fingerprint)?.name||'Items',total=Number(p.quantity)||0,done=Number(g.done)||0;
   const chest=cachedChests.find(c=>c.id===Number(p.destinationChestId));
   return `<div class="rq-delivery"><span><b>${num(total)} ${esc(name)}</b>${chest?` to ${esc(chest.detected_name||chest.name)}`:''}<small class="muted">${t.cancel_requested?'Cancelling':t.status==='queued'?'Waiting its turn':`Delivering, ${num(done)} of ${num(total)} there`}</small></span><progress max="${total||1}" value="${done}"></progress><button type="button" class="action" onclick="cancelTask(${t.id})" ${t.cancel_requested?'disabled':''}>Cancel</button></div>`;}).join('')+(list.length>6?`<a href="/bot/${storageBotShown()}/tasks">${list.length-6} more in the Task Queue</a>`:'');
  if(html===liveMarkup)return;liveMarkup=html;
  for(const box of document.querySelectorAll('[data-deliveries]')){box.hidden=!html;box.innerHTML=html;}
 }

 // ---- Search on All bots ----
 let timer=null,seq=0;
 function homeSearch(){
  clearTimeout(timer);const mine=++seq,q=$('home-search').value.trim(),box=$('home-results');
  if(q.length<2){box.hidden=true;box.replaceChildren();return;}
  timer=setTimeout(async()=>{
   try{
    const found=await find(q);if(mine!==seq)return;box.hidden=false;
    box.innerHTML=found.length?`<div class="inventory-grid">${found.slice(0,12).map(slotButton).join('')}</div>${found.length>12?`<a href="/storage?q=${encodeURIComponent(q)}">See everything matching in Storage</a>`:''}`:`<p class="muted">Nothing in storage matches "${esc(q)}".</p>`;
   }catch(e){if(mine===seq)toast(e.message);}
  },200);
 }
 $('home-search').addEventListener('input',homeSearch);
 // preventDefault: without it the same Enter also submits the request window it just opened.
 $('home-search').addEventListener('keydown',e=>{if(e.key!=='Enter')return;e.preventDefault();$('home-results').querySelector('.inventory-slot')?.click();});

 // ---- Getting there ----
 const mouse=matchMedia('(hover:hover) and (pointer:fine)').matches;
 $('open-request').onclick=()=>openPalette(true);
 // The storage pages as tabs, on each of them.
 const tabNames={storage:'Items',chests:'Chests',organize:'Organize','storage-upkeep':'Trash & compacting',tasks:'Task Queue',settings:'Food & Settings',overview:'Overview'};
 function drawTabs(page){
  const id=storageBotShown(),pages=rolePages.storage.pages,nav=$('storage-tabs');
  nav.hidden=!pages.includes(page)||(workspaceBot&&workspaceBot.id!==id);if(nav.hidden)return;
  const order=Object.keys(tabNames);
  nav.innerHTML=(id==null?['storage']:[...order.filter(k=>pages.includes(k)),...pages.filter(k=>!order.includes(k))]).map(k=>navLink(k==='storage'&&!TorikStorages.shown?'/storage':`/bot/${id}/${k}`,tabNames[k]||pageTitles[k],k===page)).join('');
  nav.querySelector('.active')?.scrollIntoView({block:'nearest',inline:'center'});
 }
 let shown=null;
 function pageShown(page){
  drawTabs(page);drawRecents();
  $('open-request').hidden=page==='home'||page==='storage'; // those pages have the search on them
  if(page==='storage'){
   const q=new URLSearchParams(location.search).get('q');
   if(q!=null&&$('search').value!==q){$('search').value=q;$('search').dispatchEvent(new Event('input'));}
   if(shown!==page&&mouse)$('search').focus();
  }
  shown=page;
 }
 window.TorikRequests={know,get:f=>known.get(f),find,entry,recentEntries,showDeliveries,pageShown};
 know(cachedItems);pageShown(currentPage);
})();
