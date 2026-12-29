// The Get plugins page: every plugin there is, what each works best with, and updates (core/src/plugins/offers.js).
// Loaded after app.js, whose helpers ($, api, esc, toast, pluginState, renderPlugins) it uses.
(()=>{
 let data=null,busy=false;
 const box=$('gp-list'),dialog=$('gp-dialog'),find=n=>data?.offers.find(p=>p.name===n),there=p=>!!p?.installed&&!p.removing;
 const plural=n=>`${n} plugin${n===1?'':'s'}`;
 const take=d=>{data=d;pluginState=d;renderPlugins();render();};
 // What a plugin can't work without, and what those need in turn, as far as it isn't there yet.
 function needsOf(names){const out=[];(function walk(l){for(const n of l){const p=find(n);if(!p)continue;for(const x of p.needs)if(!out.some(o=>o.name===x.name)&&!there(find(x.name))){out.push(x);walk([x.name]);}}})(names);return out.filter(x=>!names.includes(x.name));}
 function card(p){
  const more=(l,label)=>l.length?`<p class="muted"><b>${label}:</b> ${l.map(x=>`${esc(x.title)}${there(find(x.name))?' <span class="gp-have" title="You have it">✓</span>':''}`).join(', ')}</p>`:'';
  const state=p.removing?'<span class="plugin-state pending">Removed after restart</span>':p.update?`<span class="plugin-state pending">Update to v${esc(p.version)}</span>`:p.waiting?`<span class="plugin-state pending">v${esc(p.waiting)} after restart</span>`:p.installed?'<span class="plugin-state running">Installed</span>':'';
  const button=p.removing?`<button type="button" class="action" data-get="${esc(p.name)}">Keep</button>`:p.update?`<button type="button" class="button" data-update="${esc(p.name)}">Update</button>`:p.installed?'':p.version?`<button type="button" class="button" data-get="${esc(p.name)}">Get</button>`:'';
  return `<article class="plugin-card"><div class="plugin-info"><div class="plugin-title"><b>${esc(p.title)}</b><small>v${esc(p.installed||p.version||'')}</small>${state}</div><p class="muted">${esc(p.summary)}</p>${more(p.needs,'Needs')}${more(p.recommends,'Works best with')}${p.blocked?`<p class="muted"><span class="warn">The newest version needs TorikBot ${esc(p.blocked)} or newer.</span></p>`:''}</div>${button}</article>`;
 }
 function render(){
  if(!data)return;
  const q=$('gp-search').value.trim().toLowerCase(),show=data.offers.filter(p=>!q||`${p.title} ${p.summary} ${p.about}`.toLowerCase().includes(q));
  const order=['Storage','Making things','Collecting','Trading','Staying alive','Control'],place=g=>order.includes(g)?order.indexOf(g):order.length;
  const groups=[...new Set(show.map(p=>p.group))].sort((a,b)=>place(a)-place(b)||(a<b?-1:1));
  box.innerHTML=groups.map(g=>`<h3>${esc(g||'Other')}</h3><div class="plugin-list">${show.filter(p=>p.group===g).map(card).join('')}</div>`).join('')||`<p class="muted">${data.offers.length?'No plugin matches that.':'There are no plugins to show. Check the internet connection of this computer.'}</p>`;
  const updates=data.offers.filter(p=>p.update&&!p.removing),missing=data.offers.filter(p=>!p.installed&&p.version);
  $('gp-update-all').hidden=!updates.length;$('gp-update-all').textContent=`Update ${plural(updates.length)}`;
  $('gp-all').hidden=missing.length<2;$('gp-all').textContent=`Get all ${missing.length}`;
  const s=data.store,pending=data.installed.length||data.plugins.some(p=>p.restartNeeded);
  $('gp-restart').hidden=!pending;$('gp-restart').disabled=!data.supervised;
  $('gp-note').textContent=(pending?(data.supervised?'Restart to use your changes. The bots reconnect by themselves. ':'Restart TorikBot to use your changes. '):'')+(!s.on?'These plugins came with TorikBot.':s.error?`The website could not be checked: ${s.error}. You can still get the plugins that came with TorikBot.`:'Every plugin is checked before it is used: only TorikBot\'s own are listed here.');
  $('gp-check').hidden=!s.on;
  for(const b of document.querySelectorAll('#get-plugins button[data-get],#get-plugins button[data-update],#gp-all,#gp-update-all,#gp-check'))b.disabled=busy;
 }
 async function get(names){
  if(busy||!names.length)return;
  busy=true;render();$('gp-note').textContent=`Getting ${plural(names.length)}…`;
  try{
   const d=await api('/api/plugins/offers',{method:'POST',body:JSON.stringify({names}),signal:AbortSignal.timeout(600000)});
   busy=false;take(d);const n=d.added.length+d.updated.length;
   toast(n?`${[...d.added,...d.updated].slice(0,3).map(x=>find(x)?.title||x).join(', ')}${n>3?` and ${n-3} more`:''} ready. Restart to use ${n===1?'it':'them'}.`:'Kept.');
  }catch(e){busy=false;render();toast(e.message);}
 }
 // Asks which of the plugins it works best with should come along. had: it was added already (a file from this computer).
 function ask(name,{had=false}={}){
  const p=find(name);if(!p)return;
  const extra=p.recommends.filter(x=>{const o=find(x.name);return o?.version&&!there(o);}),needs=needsOf([name]);
  if(!extra.length&&!needs.length)return had?null:get([name]);
  $('gp-title').textContent=extra.length?`${p.title} works best with ${extra.length===1?'this':'these'}`:`${p.title} needs ${needs.length===1?'another plugin':'other plugins'}`;
  const row=(x,fixed)=>`<label class="gp-row"><input type="checkbox" value="${esc(x.name)}" ${fixed?'checked disabled':'checked'}><span><b>${esc(x.title)}</b>${fixed?' <small>needed</small>':''}<br><span class="muted">${esc(x.why)}</span></span></label>`;
  $('gp-rows').innerHTML=(needs.length?`<p class="gp-head">Needs</p>${needs.map(x=>row(x,true)).join('')}`:'')+(extra.length?`<p class="gp-head">Recommended</p>${extra.map(x=>row(x,false)).join('')}`:'');
  const picked=()=>[...$('gp-rows').querySelectorAll('input:checked:not(:disabled)')].map(i=>i.value),own=had?[]:[name];
  const count=()=>{const names=[...own,...picked()],all=new Set([...names,...needsOf([name,...names]).map(x=>x.name)]);$('gp-yes').textContent=`Get ${plural(all.size)}`;$('gp-yes').disabled=!all.size;};
  $('gp-rows').onchange=count;count();
  $('gp-only').hidden=!had&&!extra.length;$('gp-only').textContent=had?'No thanks':needs.length?`Only ${p.title} and what it needs`:`Only ${p.title}`;
  $('gp-yes').onclick=()=>{dialog.close();get([...new Set([...own,...picked(),...(had?needs.map(x=>x.name):[])])]);};
  $('gp-only').onclick=()=>{dialog.close();if(!had)get([name]);};
  dialog.showModal();
 }
 $('gp-cancel').onclick=()=>dialog.close();
 box.addEventListener('click',e=>{const g=e.target.closest('[data-get]'),u=e.target.closest('[data-update]');if(u)get([u.dataset.update]);else if(g)find(g.dataset.get)?.removing?get([g.dataset.get]):ask(g.dataset.get);});
 $('gp-search').addEventListener('input',render);
 $('gp-all').onclick=()=>get(data.offers.filter(p=>!p.installed&&p.version).map(p=>p.name));
 $('gp-update-all').onclick=()=>get(data.offers.filter(p=>p.update&&!p.removing).map(p=>p.name));
 $('gp-restart').onclick=()=>$('restart-app').click();
 const load=how=>api('/api/plugins/offers'+how,{signal:AbortSignal.timeout(130000)});
 async function check(force){$('gp-check').disabled=true;try{const d=await load(force?'?check=1':'');if(!busy)take(d);}finally{$('gp-check').disabled=busy;}}
 $('gp-check').onclick=()=>check(true).catch(e=>toast(e.message));
 window.TorikGetPlugins={
  // What is known already shows at once; the website's answer follows.
  async show(){try{take(await load('?cached=1'));await check(false);}catch(e){toast(e.message);}},
  async added(name){try{take(await load('?cached=1'));ask(name,{had:true});}catch(e){toast(e.message);}}
 };
 if(currentPage==='get-plugins')window.TorikGetPlugins.show();
})();
