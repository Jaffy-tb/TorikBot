// More than one storage (server: storages/index.js): which one this page shows. Loaded before app.js.
//
// A page shows one storage at a time: the one of the bot whose page it is, or on the Storage page the one
// picked at the top. Every request says which one, so the lists, tasks and buttons all mean the same
// storage. Going over to another one loads the page again, so nothing of the two can mix.
// With only the main storage nothing here shows or does anything.
window.TorikStorages=(function(){
 const KEY='torik-storage',PICK='torik-storage-pick';
 const get=k=>{try{return Number(sessionStorage.getItem(k))||null;}catch{return null;}};
 const put=(k,v)=>{try{v?sessionStorage.setItem(k,String(v)):sessionStorage.removeItem(k);return get(k)===(v||null);}catch{return false;}};
 const shown=get(KEY),plain=window.fetch.bind(window);
 let list=[],known=false;
 if(shown)window.fetch=async(url,options={})=>{
  if(typeof url!=='string'||!url.startsWith('/api/'))return plain(url,options);
  const headers=new Headers(options.headers);headers.set('X-Torik-Storage',String(shown));
  const res=await plain(url,{...options,headers});
  if(res.status===410&&put(KEY,null)){put(PICK,null);location.reload();}   // it was forgotten meanwhile
  return res;
 };
 const by=id=>list.find(s=>s.id===id)||null,ofBot=id=>list.find(s=>s.members.includes(Number(id)))||null;
 const name=id=>by(id)?.name||'Main storage';
 function update(state){if(Array.isArray(state?.storages)){list=state.storages;known=true;}}
 // Which storage a page is about. True: the page is being loaded again to show it.
 function show(page,bot){
  let want=bot?ofBot(bot.id)?.id||null:page==='storage'?get(PICK):null;
  if(want&&known&&!by(want)){put(PICK,null);want=null;}
  if(want!==shown&&put(KEY,want)){location.reload();return true;}
  label(page,bot);return false;
 }
 const about=['storage','overview','chests','tasks','settings','organize'];
 function label(page,bot){
  const el=document.getElementById('storage-shown');if(!el)return;
  const pick=page==='storage'&&!bot;el.hidden=!list.length||!(shown||pick||about.includes(page));if(el.hidden)return;
  if(!pick){el.textContent=shown?`Storage of ${name(shown)}`:'Main storage';return;}
  el.innerHTML=`<label>Storage <select>${[{id:'',name:'Main storage'},...list].map(s=>`<option value="${s.id}" ${(s.id||null)===shown?'selected':''}>${esc(s.name)}</option>`).join('')}</select></label>`;
  el.querySelector('select').onchange=e=>{put(PICK,Number(e.target.value)||null);show(page,bot);};
 }
 // The Manage bots page: what a bot uses, and the storages there are.
 const tag=b=>{const s=ofBot(b.id);return !s?'':s.storageBotId===b.id?`<span class="plugin-state running">Storage bot of ${esc(s.name)}</span>`:`<span class="plugin-state">Uses the storage of ${esc(s.name)}</span>`;};
 function controls(b,mainBot){
  if(!list.length||b.id===mainBot||b.storageHelper)return '';const s=ofBot(b.id);if(s&&s.storageBotId===b.id)return '';
  return `<label class="vpn-label">Storage <select onchange="TorikStorages.move(${b.id},this.value)"><option value="main">Main storage</option>${list.map(x=>`<option value="${x.id}" ${x===s?'selected':''}>${esc(x.name)}</option>`).join('')}</select></label>${s?`<button class="action" onclick="TorikStorages.setBot(${s.id},${b.id})">Make its storage bot</button>`:''}`;
 }
 function render(bots){
  const el=document.getElementById('storages-list');if(!el)return;el.hidden=!list.length;if(!list.length||el.contains(document.activeElement)&&document.activeElement.tagName==='INPUT')return;
  const bot=id=>bots.find(b=>b.id===id)?.name;
  el.innerHTML=`<div class="section-head"><h2>Storages</h2></div><p class="muted">Each storage has its own chests, tasks and bots. Nothing goes from one to another.</p>`+list.map(s=>`<article class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(s.name)}</b><span class="plugin-state ${s.ready?'running':''}">${s.ready?'In use':'Waits for its storage room'}</span></div><p class="muted">${s.storageBotId?`Storage bot: ${esc(bot(s.storageBotId)||'')}`:'No storage bot yet'} · ${s.members.length} bot${s.members.length===1?'':'s'}</p></div>
  <div class="bot-actions">${s.storageBotId?`<a class="action" href="/bot/${s.storageBotId}/storage">Open</a>`:''}<button class="action" onclick="TorikStorages.rename(${s.id})">Rename</button><button class="action danger" onclick="TorikStorages.forget(${s.id})">Forget</button></div></article>`).join('');
 }
 const send=async(url,method,body,done)=>{try{await api(url,{method,...(body?{body:JSON.stringify(body)}:{})});toast(done);}catch(e){toast(e.message);}document.activeElement?.blur();loadBots().catch(()=>{});};
 return {shown,update,show,tag,controls,render,name,ofBot,
  mine:t=>(t?.storage||null)===shown,
  botId:main=>shown?by(shown)?.storageBotId??null:main,
  move:(bot,to)=>send(`/api/bots/${bot}/storage-of`,'PUT',{storage:to==='main'?to:Number(to)},'Storage changed'),
  setBot:(id,bot)=>send(`/api/storages/${id}`,'PATCH',{storageBotId:bot},'Storage bot changed'),
  rename:id=>{const v=prompt('Name of this storage',name(id));if(v?.trim())send(`/api/storages/${id}`,'PATCH',{name:v.trim()},'Renamed');},
  forget:id=>{if(confirm(`Forget the storage ${name(id)}? Its bots use the main storage from then on. The chests and what is in them stay where they are. While a crew still builds there on its own, it is set up again by itself.`))send(`/api/storages/${id}`,'DELETE',null,'Storage forgotten');}
 };
})();
