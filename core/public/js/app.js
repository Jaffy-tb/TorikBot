const socket = io();
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function api(url, options={}) {
  const res = await fetch(url, { headers:{"Content-Type":"application/json"}, signal:AbortSignal.timeout(15000), ...options });
  if (res.status === 401) { location.href = "/login?next=" + encodeURIComponent(location.pathname); throw new Error("Sign in first"); }
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || "Request failed"), { data });
  return data;
}
// A question with its own buttons: ask(title, text, [[value, label], ...]) gives the value, or null when closed.
function ask(title,text,buttons){
 const d=$('ask-dialog');$('ask-title').textContent=title;$('ask-text').textContent=text;
 $('ask-buttons').innerHTML=buttons.map(([v,l],i)=>`<button type="button" class="${i?'action':'button'}" value="${esc(v)}">${esc(l)}</button>`).join('');
 return new Promise(done=>{d.returnValue='';$('ask-buttons').onclick=e=>{const b=e.target.closest('button');if(b)d.close(b.value);};d.addEventListener('close',()=>done(d.returnValue||null),{once:true});d.showModal();});
}
// Plugins that loaded at startup, from /api/plugins.js (served before this file).
const torikPlugins = window.torikPlugins || { loaded: [], pages: {} };
const pluginOn = name => torikPlugins.loaded.includes(name);
for (const el of document.querySelectorAll('[data-plugin]')) if (!pluginOn(el.dataset.plugin)) el.hidden = true;
for (const el of document.querySelectorAll('[data-plugin-off]')) el.hidden = pluginOn(el.dataset.pluginOff);
function toast(message) { $("toast").textContent=message; $("toast").classList.add("show"); setTimeout(()=>$("toast").classList.remove("show"),2500); }
function consoleLine(message, kind="system", timestamp=new Date().toISOString(), sender=null) {
  const output=$("command-output");
  const line=document.createElement("div");
  line.className="console-line "+kind;
  const time=document.createElement("time");
  time.textContent=new Date(timestamp).toLocaleTimeString();
  const content=document.createElement("span");
  content.textContent=sender ? `[${sender}] ${message}` : message;
  line.append(time, content);
  output.appendChild(line);
  while (output.children.length > 250) output.removeChild(output.firstChild);
  output.scrollTop=output.scrollHeight;
}
function renderChatEntry(entry) {
  if (!entry) return;
  const kind = entry.kind === "outgoing" ? "input" : entry.kind === "player" ? "player" : entry.kind === "alert" ? "alert" : entry.kind === "info" ? "system" : "server";
  consoleLine(entry.text, kind, entry.timestamp, entry.kind === "player" ? entry.sender : null);
}
// ---- Which bot Bot Control is driving ----
let botsState={bots:[],storageBotId:null,vpns:[]};
let selectedBotId=Number(localStorage.getItem('torik-bot'))||null;
const storageBotShown=()=>TorikStorages.botId(botsState.storageBotId);   // of the storage this page shows (js/storages.js)
const selectedBot=()=>botsState.bots.find(b=>b.id===selectedBotId)||null;
const botBase=()=>selectedBot()?`/api/bots/${selectedBotId}`:'/api/bot';
const appControlNames = new Set(["help", "status", "stop", "halt", "come", "goto", "say", "scan", "sort"]);
async function sendBotCommand(command) {
  const first = command.trim().split(/\s+/, 1)[0].toLowerCase();
  const isAppControl = !command.trim().startsWith("/") && appControlNames.has(first);
  try {
    const result = await api(botBase() + (isAppControl ? "/command" : "/chat"), {
      method:"POST",
      body:JSON.stringify(isAppControl ? {command} : {message:command})
    });
    if (isAppControl) consoleLine(result.message || "Application command accepted.", "success");
  } catch(e) { consoleLine(e.message, "error"); }
}
async function controlBot(action) {
  try {
    const state=await api(botBase()+"/"+action,{method:"POST"});
    updateBotControls(state);
    consoleLine(action==="start"?"Bot start requested.":"Bot stop requested.","system");
    toast(action==="start"?"Bot start requested":"Bot stopped");
  } catch(e) { consoleLine(e.message,"error"); toast(e.message); }
}
function updateBotControls(state) {
  if (!$("bot-control-status")) return;
  $("bot-control-status").textContent=state.status || "Unknown";
  $("movement-diagnostics").textContent=state.movement ? JSON.stringify(state.movement, null, 2) : "Waiting for spawn";
  $("bot-control-detail").textContent=state.authCode ? `Microsoft sign-in needed: open ${state.authCode.url} and enter ${state.authCode.code}` : state.error || (state.position ? `Position: ${state.position.x.toFixed(1)}, ${state.position.y.toFixed(1)}, ${state.position.z.toFixed(1)}` : (state.enabled ? "Connection is starting or waiting for spawn." : "Bot is stopped."));
  $("bot-start").disabled=!!state.enabled;
  $("bot-stop").disabled=!state.enabled;
}
function updateStorageBotControls(state){$("storage-start").disabled=!!state.enabled;$("storage-stop").disabled=!state.enabled;}
async function loadStatus() {
  const s=await api("/api/status");
  $("unique").textContent=(s.totals?.unique_items??0).toLocaleString();
  $("total").textContent=(s.totals?.total_items??0).toLocaleString();
  $("position").textContent=s.bot.position ? `${s.bot.position.x.toFixed(1)}, ${s.bot.position.y.toFixed(1)}, ${s.bot.position.z.toFixed(1)}` : "Unknown";
  if(workspaceBot&&workspaceBot.id===s.bot.id){$("connection").textContent=`● ${s.bot.status}`;$("connection").className="pill "+(s.bot.status==="online"?"online":"offline");}
  updateStorageBotControls(s.bot);
  if(!selectedBot()||selectedBotId===storageBotShown())updateBotControls(s.bot);
  $("task-food-status").textContent = ["restocking","eating","waiting"].includes(s.autoEat?.phase) && s.bot.status === "online" ? "Food priority: " + s.autoEat.message : "";
  // rc.65: a storage helper's workspace shows that helper's transfer; others are listed by name.
  const hid=helperWorkspace(),holdsAll=s.transferHolds||[],held=hid?holdsAll.some(h=>h.botId===hid):s.transferHold,others=holdsAll.filter(h=>h.botId!==(hid??storageBotShown()));
  $('queue-status').textContent=[held?'Transfer recovery required; use Recover Sorting for sorting holds. Do not clear unverified transfers.':'',others.length?`${others.map(h=>h.name).join(', ')} ${others.length>1?'have':'has'} an unresolved transfer; it is cleaned up automatically, or open that bot's Task Queue`:'',s.queueBlocker||''].filter(Boolean).join(' · ');
  $('resume-dropoffs').hidden=!s.dropoffsPaused;
  $('recovery-panel').hidden=!held;
  $('storage-recovery').hidden=!held;
  $('storage-resume').hidden=!s.dropoffsPaused;
  $('sort-status').textContent=[s.dropoffsPaused?'Automatic sorting and checks paused':s.dropMonitorEnabled?'Dump inventory monitoring enabled':'Dump inventory monitoring disabled',s.autoEmptyInventory?'Bot inventory auto-empty enabled':'Bot inventory auto-empty disabled',s.autoSortEnabled?'Automatic sorting enabled':'Automatic sorting disabled; manual sorting available',s.transferHold?'Transfer recovery required (Task Queue)':'',s.queueBlocker||'',s.autoEat?.phase==='waiting'?'Food priority: '+s.autoEat.message:''].filter(Boolean).join(' · ');
  $('storage-control-status').textContent=$('sort-status').textContent;
  $("food-status").textContent = `Hunger: ${s.bot.status === "online" ? (s.bot.food ?? "Unknown")+" / 20" : "Offline"} · ${s.autoEat?.message || "Waiting"}`;
}
let cachedChests = [];
function renderChests() {
  const q = $("chest-search").value.trim().toLowerCase();
  const roleOptions = [["storage","Storage"],["dropoff","Drop-Off"],["bringto","Bring-To"],["destination","Destination"],["food","Food"],["ignore","Ignored"]];
  const roleLabel = role => roleOptions.find(([v])=>v===role)?.[1] || role;
  const chests = cachedChests.filter(c=>[c.detected_name,c.name,c.role,roleLabel(c.role),`${c.x}, ${c.y}, ${c.z}`].some(v=>String(v??"").toLowerCase().includes(q)));
  $("chests-list").innerHTML=chests.map(c=>`<tr><td><b>${esc(c.detected_name || (c.last_scanned_at ? "Unnamed / unavailable" : "Not scanned"))}</b></td><td>${esc(c.name)}</td><td>${c.x}, ${c.y}, ${c.z}</td><td><select class="chest-role" aria-label="Role for ${esc(c.detected_name || c.name)}" onchange="setChestRole(${c.id},this.value)"><option value="auto" ${!c.role_manual?"selected":""}>${esc(!c.role_manual?"Auto · "+roleLabel(c.role):"Auto (by name)")}</option>${roleOptions.map(([value,label])=>`<option value="${value}" ${c.role_manual&&c.role===value?"selected":""}>${label}</option>`).join("")}</select></td><td>${esc(c.excluded?"Excluded: below minimum Y":c.last_scanned_at||"Never")}</td><td>${c.role!=='ignore'?`<button class="action" onclick="scanChest(${c.id})">Scan</button>`:''}<button class="action" onclick="toggleIgnoreChest(${c.id},${c.role==='ignore'})">${c.role==='ignore'?'Unignore':'Ignore'}</button>${c.enabled&&c.role==='dropoff'?`<button class="action" onclick="sortDropoff(${c.id})">Sort</button>`:''}<button class="action" onclick="removeChest(${c.id})">Remove</button></td></tr>`).join("") || `<tr><td colspan="6" class="muted">No matching chests.</td></tr>`;
}
async function loadChests() {
  if (!pluginOn('storage')) return;
  cachedChests=await api("/api/chests"); $("chest-count").textContent=cachedChests.length;
  if (!document.activeElement?.classList.contains("chest-role")) renderChests();
}
$("chest-search").addEventListener("input",renderChests);
$("scan-registered").addEventListener("click",async()=>{try{await api("/api/scan-all",{method:"POST"});toast("Registered chest rescan queued");loadTasks();}catch(e){toast(e.message);}});
// ---- Pages and routing ----
// Global pages:       /  (pick a bot), /bots, /logs, /plugins
// Pages of one bot:   /bot/<id>/<page>, depending on the bot's role.
const pageTitles={home:'All bots',bots:'Manage bots',logs:'Activity Log',errors:'Errors',performance:'Performance',plugins:'Plugins','get-plugins':'Get plugins',overview:'Overview',storage:'Storage',chests:'Chest Manager','bot-control':'Bot Control',tasks:'Task Queue',settings:'Food & Settings'};
const globalPages=['home','bots','logs','errors','performance','plugins','get-plugins',...(pluginOn('storage')?['storage']:[])];
// Every bot gets these pages.
const basePages=['bot-control'];
// Roles add pages to a bot's menu. A role needs its plugin running. To add a role
// later: add an entry here (and its sections to index.html), and have the server
// list the role on the bot in /api/bots.
const rolePages={
 storage:{plugin:'storage',label:'Storage bot',home:'overview',pages:['overview','storage','chests','tasks','settings']},
 // rc.65: a storage helper shares the storage bot's work and settings; its Task Queue shows who runs what.
 'storage-helper':{plugin:'storage',label:'Storage helper',home:'tasks',pages:['storage','tasks']}
};
const sectionIds=Object.keys(pageTitles);
let botsLoaded=false;
function botRoles(bot){return (bot?.roles||[]).filter(r=>rolePages[r]&&pluginOn(rolePages[r].plugin));}
function botPages(bot){const pages=[];for(const r of botRoles(bot))pages.push(...rolePages[r].pages);pages.push(...basePages);return [...new Set(pages)];}
function botHome(bot){const r=botRoles(bot)[0];return r?rolePages[r].home:basePages[0];}
let currentPage='home',workspaceBot=null;
function route(){
 const parts=location.pathname.replace(/^\/|\/$/g,'').split('/').filter(Boolean);
 if(parts[0]==='bot'&&parts[1])return {botId:Number(parts[1]),page:parts[2]||null};
 const legacy=parts[0]||'home';
 // Old single-bot links (/overview, /storage, ...) open the storage bot's page.
 if(!globalPages.includes(legacy)&&pageTitles[legacy])return {botId:'storage',page:legacy};
 return {botId:null,page:globalPages.includes(legacy)?legacy:'home'};
}
function navLink(href,label,active){return `<a href="${href}" ${active?'class="active" aria-current="page"':''}>${esc(label)}</a>`;}
function showPage(){
 const r=route();
 if((r.botId!=null||r.page==='storage')&&!botsLoaded){loadBots().then(showPage).catch(e=>toast(e.message));return;}
 let page=r.page;workspaceBot=null;
 if(r.botId!=null){
  const id=r.botId==='storage'?botsState.storageBotId:r.botId;
  workspaceBot=botsState.bots.find(b=>b.id===id)||null;
  if(!workspaceBot){history.replaceState(null,'','/');return showPage();}
  const allowed=botPages(workspaceBot);
  if(!allowed.includes(page)||r.botId==='storage'){if(!allowed.includes(page))page=botHome(workspaceBot);history.replaceState(null,'',`/bot/${workspaceBot.id}/${page}`);}
  if(selectedBotId!==workspaceBot.id){selectedBotId=workspaceBot.id;localStorage.setItem('torik-bot',String(selectedBotId));loadSelectedChat().catch(()=>{});}
  updateBotControls(workspaceBot.state||{});
 }
 if(TorikStorages.show(page,workspaceBot))return;
 // The global Storage page works on the storage bot, so its Start, Stop and Come buttons must too.
 if(page==='storage'&&!workspaceBot&&storageBotShown()!=null&&selectedBotId!==storageBotShown()){selectedBotId=storageBotShown();localStorage.setItem('torik-bot',String(selectedBotId));loadSelectedChat().catch(()=>{});}
 currentPage=page;
 for(const key of sectionIds)$(key).hidden=key!==page;
 document.body.dataset.roles=workspaceBot?botRoles(workspaceBot).join(' ')||'none':'global';
 // Sidebar: global links always; the bot's own menu inside a bot page.
 renderSidebar(page);
 if(workspaceBot){
  $('nav-bot-name').textContent=workspaceBot.name;
  $('nav-bot-role').textContent=botRoles(workspaceBot).map(r=>rolePages[r].label).join(', ')||'No role';
   $('page-eyebrow').innerHTML=crumbs([['/','Home'],[`/bot/${workspaceBot.id}/${botHome(workspaceBot)}`,workspaceBot.name]]);
  $('connection').hidden=false;  $('connection').textContent=`● ${workspaceBot.state?.status||'offline'}`;$('connection').className='pill '+(workspaceBot.state?.status==='online'?'online':'offline');
 } else {const sec=sectionOf(page);$('page-eyebrow').innerHTML=page==='home'?crumbs([]):crumbs([['/','Home'],...(sec?[[`/${sec}`,sectionTitle(sec)]]:[])]);$('connection').hidden=true;}
 $('page-title').textContent=pageTitles[page];
 $('bot-picker').closest('label').hidden=true; // the bot is chosen by the page now
 // Scan and Sort belong to the storage role.
 for(const btn of document.querySelectorAll('[data-command=scan],[data-command=sort]'))btn.hidden=!(workspaceBot&&botRoles(workspaceBot).includes('storage'));
 const extra=pluginPageDefs[page];
 if(extra){const sec=$(page);try{if(!extra.mounted){extra.mounted=true;extra.mount?.(sec,{bot:workspaceBot});}extra.onShow?.(sec,{bot:workspaceBot});}catch(e){console.error(e);toast(`${extra.title}: ${e.message}`);}pageNote(page,sec);}
 markDuplicateHead(page);document.body.classList.remove('nav-open');
 window.TorikRequests?.pageShown(page);
 if(page==='home'){renderHome();loadSpeedMode();}
 if(sectionNav[page])renderSectionHub(page);
 if(page==='plugins')loadPlugins().catch(e=>toast(e.message));
 if(page==='get-plugins')window.TorikGetPlugins?.show();
 window.TorikPerformance?.[page==='performance'?'show':'hide']();
 if(page==='errors')openErrorsPage();
 updateErrorScope();
 if(page==='bots'){loadVpns().catch(e=>toast(e.message));loadStagger().catch(()=>{});loadGen().catch(()=>{});}
}
// ---- Shell: sidebar groups, breadcrumbs, icons, quick search ----
const ICON={home:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',bots:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
 logs:'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',getplugins:'M12 3v12M7 10l5 5 5-5M4 20h16',plugins:'M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4',jobs:'M3 7h18v13H3zM8 7V4h8v3M3 13h18',utility:'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z',
 config:'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6','bot-control':'M4 17l6-6-6-6M12 19h8',overview:'M3 3v18h18M7 15l4-4 3 3 6-6',storage:'M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8',
 chests:'M3 4h18v5H3zM5 9v11h14V9M10 13h4',tasks:'M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9',settings:'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 14.9H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
 search:'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',chev:'M9 6l6 6-6 6',dot:'M12 12m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0',bolt:'M13 2L3 14h9l-1 8 10-12h-9z',user:'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',errors:'M12 3l10 18H2zM12 10v5M12 18h.01',performance:'M3 12h4l3-8 4 16 3-8h4'};
const icon=k=>`<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[k]||ICON.dot}"/></svg>`;
const navIcon={home:'home',bots:'bots',logs:'logs',errors:'errors',performance:'performance',plugins:'plugins','get-plugins':'getplugins',jobs:'jobs',utility:'utility',config:'config','bot-control':'bot-control',overview:'overview',storage:'storage',chests:'chests',tasks:'tasks',settings:'settings'};
function crumbs(list){return `<nav class="crumbs" aria-label="Breadcrumb">${list.map(([h,l])=>`<a href="${h}">${esc(l)}</a><span aria-hidden="true">›</span>`).join('')}</nav>`;}
const openGroups=new Set(JSON.parse(localStorage.getItem('torik-nav-open')||'[]'));
function sideLink(h,l,active,k,sub){return `<a href="${h}" class="${active?'active':''}${sub?' sub':''}" ${active?'aria-current="page"':''}>${sub?'':icon(navIcon[k]||'dot')}<span>${esc(l)}</span></a>`;}
function renderSidebar(page){
 const g=!workspaceBot, act=k=>g&&page===k;
 const sections=navSections();
 const group=([key,title,items])=>{const here=g&&(page===key||items.some(i=>i[2]===page));const open=here||openGroups.has(key);
  return `<div class="nav-group ${open?'open':''}" data-group="${key}"><div class="nav-group-head">${sideLink(`/${key}`,title,g&&page===key,key)}<button class="nav-toggle" type="button" data-toggle-group="${key}" aria-expanded="${open}" aria-label="Show ${esc(title)} pages">${icon('chev')}</button></div>
  <div class="nav-children">${items.map(([h,l,k])=>sideLink(h,l,act(k),k,true)).join('')}</div></div>`;};
 const extras=extraGlobalNav.map(([h,l,k])=>sideLink(h,l,act(k),k)).join('');
 $('global-nav').innerHTML=`${pluginOn('storage')?sideLink('/storage','Storage',act('storage'),'storage'):''}${topNav.map(([h,l,k])=>sideLink(h,l,act(k),k)).join('')}<p class="nav-label">Bots</p>${sideLink('/','All bots',act('home'),'home')}${sideLink('/bots','Manage bots',act('bots'),'bots')}
  ${sections.filter(([k])=>k!=='config').length?`<p class="nav-label">Work</p>${sections.filter(([k])=>k!=='config').map(group).join('')}`:''}
  <p class="nav-label">System</p>${sections.filter(([k])=>k==='config').map(group).join('')}${extras}${sideLink('/plugins','Plugins',act('plugins'),'plugins')}${sideLink('/get-plugins','Get plugins',act('get-plugins'),'get-plugins')}${sideLink('/logs','Activity Log',act('logs'),'logs')}${sideLink('/errors','Errors',act('errors'),'errors')}${sideLink('/performance','Performance',act('performance'),'performance')}`;
 $('bot-nav-wrap').hidden=!workspaceBot;
 if(workspaceBot){
  const others=botsState.bots;
  $('nav-bot-switch').innerHTML=others.map(b=>`<option value="${b.id}" ${b.id===workspaceBot.id?'selected':''}>${esc(b.name)}${b.state?.status==='online'?'':' (offline)'}</option>`).join('');
  $('bot-nav').innerHTML=botPages(workspaceBot).map(k=>sideLink(`/bot/${workspaceBot.id}/${k}`,pageTitles[k],k===page,k)).join('');
 }
}
document.addEventListener('click',e=>{const t=e.target.closest('[data-toggle-group]');if(!t)return;e.preventDefault();const k=t.dataset.toggleGroup,gr=t.closest('.nav-group');const open=!gr.classList.contains('open');gr.classList.toggle('open',open);t.setAttribute('aria-expanded',open);open?openGroups.add(k):openGroups.delete(k);localStorage.setItem('torik-nav-open',JSON.stringify([...openGroups]));});
// Switch bot from the sidebar: same page on the new bot when it has it.
document.addEventListener('change',e=>{if(e.target.id!=='nav-bot-switch')return;const b=botsState.bots.find(x=>x.id===Number(e.target.value));if(!b)return;go(`/bot/${b.id}/${botPages(b).includes(currentPage)?currentPage:botHome(b)}`);});
// A page whose own first heading repeats the page title: hide the repeat (keep its buttons).
function markDuplicateHead(page){const run=()=>{const sec=$(page);if(!sec)return;const head=sec.querySelector(':scope > .section-head, :scope > div > .section-head');const h=head?.querySelector('h2');
 for(const el of sec.querySelectorAll('.dup-title,.dup-head'))el.classList.remove('dup-title','dup-head');
 if(!h||h.textContent.trim().toLowerCase()!==String(pageTitles[page]||'').trim().toLowerCase())return;
 const title=h.closest('.section-head > div')||h;if(head.children.length<=1)head.classList.add('dup-head');else title.classList.add('dup-title');};run();setTimeout(run,50);setTimeout(run,600);}
document.addEventListener('click',e=>{if(e.target.closest('#nav-menu')){document.body.classList.toggle('nav-open');}else if(document.body.classList.contains('nav-open')&&!e.target.closest('.sidebar'))document.body.classList.remove('nav-open');});
// Quick search (Ctrl+K or /): jump to any page, bot or bot page.
function paletteEntries(){
 const out=[];const add=(label,hint,href,ic,run)=>out.push({label,hint,href,ic,run});
 for(const [h,l,k] of globalNav())add(l,'Page',h,navIcon[k]||'dot');
 for(const [key,title,items] of navSections()){add(title,'Section',`/${key}`,key);for(const [h,l,k] of items)add(l,title,h,'dot');}
 for(const b of botsState.bots){add(b.name,`Bot · ${b.state?.status||'offline'}`,`/bot/${b.id}/${botHome(b)}`,'user');for(const k of botPages(b))add(`${b.name}: ${pageTitles[k]}`,'Bot page',`/bot/${b.id}/${k}`,navIcon[k]||'dot');}
 add('Log in all bots','Action',null,'bolt',()=>window.botLoginAll(true));add('Log out all bots','Action',null,'bolt',()=>window.botLoginAll(false));
 return out;
}
// Stored items show under the pages; picking one opens the request window (js/storage-requests.js).
let palSel=0,palList=[],palItems=[],palItemsOnly=false,palTimer=null,palSeq=0;
function searchPaletteItems(){clearTimeout(palTimer);const seq=++palSeq,q=$('palette-input').value.trim();
 if(!window.TorikRequests)return;
 if(q.length<2){palItems=palItemsOnly?window.TorikRequests.recentEntries():[];drawPalette();return;}
 palTimer=setTimeout(async()=>{try{const found=await window.TorikRequests.find(q);if(seq!==palSeq)return;palItems=found.slice(0,12).map(window.TorikRequests.entry);drawPalette();}catch(e){if(seq===palSeq)toast(e.message);}},200);}
function openPalette(itemsOnly=false){palItemsOnly=itemsOnly===true;palItems=[];const d=$('palette');if(!d)return;d.hidden=false;const i=$('palette-input');i.value='';i.placeholder=palItemsOnly?'What do you need from storage?':'Find an item, page or bot';drawPalette();searchPaletteItems();i.focus();}
function closePalette(){const d=$('palette');if(d)d.hidden=true;}
function drawPalette(){const q=$('palette-input').value.trim().toLowerCase();const words=q.split(/\s+/).filter(Boolean);
 palList=(palItemsOnly?[]:paletteEntries()).filter(e=>words.every(w=>(e.label+' '+e.hint).toLowerCase().includes(w))).slice(0,palItems.length?6:40).concat(palItems);palSel=Math.min(palSel,Math.max(0,palList.length-1));
 $('palette-list').innerHTML=palList.length?palList.map((e,i)=>`<li class="${i===palSel?'sel':''}" data-pal="${i}">${e.img?`<img class="pal-img" src="${esc(e.img)}" alt="" onerror="this.style.visibility='hidden'">`:icon(e.ic)}<span>${esc(e.label)}</span><small>${esc(e.hint)}</small></li>`).join(''):`<li class="empty">${palItemsOnly&&!q?'Type an item name':'Nothing matches'}</li>`;
 $('palette-list').querySelector('.sel')?.scrollIntoView({block:'nearest'});}
function runPalette(i){const e=palList[i];if(!e)return;closePalette();if(e.run)e.run();else go(e.href);}
document.addEventListener('keydown',e=>{
 const typing=/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)||document.activeElement?.isContentEditable;
 if((e.key==='k'&&(e.ctrlKey||e.metaKey))||(e.key==='/'&&!typing)){e.preventDefault();$('palette')?.hidden?openPalette():closePalette();return;}
 if($('palette')&&!$('palette').hidden){if(e.key==='Escape')closePalette();else if(e.key==='ArrowDown'){palSel=Math.min(palList.length-1,palSel+1);drawPalette();e.preventDefault();}else if(e.key==='ArrowUp'){palSel=Math.max(0,palSel-1);drawPalette();e.preventDefault();}else if(e.key==='Enter'){runPalette(palSel);e.preventDefault();}}
});
document.addEventListener('input',e=>{if(e.target.id==='palette-input'){palSel=0;palItems=[];drawPalette();searchPaletteItems();}});
document.addEventListener('click',e=>{const li=e.target.closest('[data-pal]');if(li){runPalette(Number(li.dataset.pal));return;}if(e.target.closest('#open-palette')){openPalette();return;}if(e.target.id==='palette')closePalette();});
function go(href){history.pushState(null,'',href);showPage();window.scrollTo(0,0);}
// Same-page navigation for the dashboard's own links.
document.addEventListener('click',e=>{const a=e.target.closest('a[href^="/"]');if(!a||a.target||e.metaKey||e.ctrlKey||e.shiftKey||a.hasAttribute('download'))return;e.preventDefault();go(a.getAttribute('href'));});
window.addEventListener('popstate',showPage);
function renderHome(){
 if(!botsLoaded){$('home-bots').innerHTML='<p class="muted">Loading bots…</p>';return;}
 const {bots}=botsState;
 const bar=(v,max,cls,label)=>v==null?'':`<div class="meter ${cls}" title="${label} ${Math.round(v)}/${max}"><i style="width:${Math.max(0,Math.min(100,v/max*100))}%"></i></div>`;
 $('home-bots').innerHTML=bots.length?bots.map(b=>{const st=b.state||{};const roles=botRoles(b);const on=st.status==='online';
  const pos=st.position?`${Math.round(st.position.x)}, ${Math.round(st.position.y)}, ${Math.round(st.position.z)}`:'';
  return `<div class="home-card bot-tile ${st.enabled?'':'logged-out'} ${on?'is-online':''}"><a class="home-link" href="/bot/${b.id}/${botHome(b)}"><div class="bot-title"><span class="avatar">${esc((b.name||'?').slice(0,1).toUpperCase())}</span><b>${esc(b.name)}</b><span class="pill ${statusClass(st.status)}">● ${esc(st.status||'offline')}</span></div>
  <span class="home-role ${roles.length?'has-role':''}">${roles.length?roles.map(r=>esc(rolePages[r].label)).join(', '):'No job yet'}</span>
  ${on?`<div class="vitals">${bar(st.health,20,'hp','Health')}${bar(st.food,20,'food','Food')}</div>`:''}
  <small class="muted">${esc(b.username)}${b.vpn?` · ${viaWord} ${esc(vpnLabel(b))}`:''}${pos?` · ${pos}`:''}</small>${st.authCode?'<small class="warn">Needs Microsoft sign-in</small>':''}${!on&&st.error&&st.enabled?`<small class="err-line">${esc(String(st.error).slice(0,90))}</small>`:''}</a>
  <div class="home-login">${loginSwitch(b)}</div></div>`;}).join(''):'<div class="empty-state"><b>No bots yet</b><p class="muted">Add a Minecraft account to get started.</p><a class="button" href="/bots">Add your first bot</a></div>';
 const on=bots.filter(b=>b.state?.enabled).length, online=bots.filter(b=>b.state?.status==='online').length;$('home-login-count').textContent=bots.length?`${on} of ${bots.length} logged in`:'';
 const sum=$('home-summary');if(sum){const sp=window.__torikSpeed;const plugs=Array.isArray(window.TORIK_PLUGINS)?window.TORIK_PLUGINS.length:null;
  sum.innerHTML=`<div class="sum"><span>Online</span><b>${online}<small> / ${bots.length}</small></b></div><div class="sum"><span>Logged in</span><b>${on}</b></div><a class="sum" href="/general"><span>Bot speed</span><b>${sp?(sp==='fast'?'Fast':'Vanilla'):'…'}</b></a><a class="sum" href="/jobs"><span>Jobs</span><b>${(sectionNav.jobs||[]).length}</b></a>`;}
}
// The speed mode for the home summary (Settings → General).
function loadSpeedMode(){api('/api/settings/speed').then(d=>{window.__torikSpeed=d.mode;if(currentPage==='home')renderHome();}).catch(()=>{});}
socket.on('speed',d=>{window.__torikSpeed=d.mode;if(currentPage==='home')renderHome();});
// "Log in" switch: on = joins now and after every restart; off = leaves and stays out.
function loginSwitch(b){const on=!!b.state?.enabled;return `<label class="login-switch" title="${on?'Logged in. Switch off to log this bot out and keep it out':'Logged out. Switch on to log this bot in, now and after restarts'}"><input type="checkbox" ${on?'checked':''} onchange="botLogin(${b.id},this.checked,this)"><span class="ls-track"></span><span class="ls-text">${on?'Logged in':'Logged out'}</span></label>`;}
window.botLogin=async(id,on,input)=>{if(input)input.disabled=true;try{botsState=await api(`/api/bots/${id}/login`,{method:'POST',body:JSON.stringify({on})});document.activeElement?.blur();renderBots();if(currentPage==='home')renderHome();}catch(e){toast(e.message);loadBots().catch(()=>{});}};
window.botLoginAll=async on=>{const n=botsState.bots.filter(b=>!!b.state?.enabled!==on).length;if(!n)return toast(on?'All bots are already logged in':'All bots are already logged out');
 if(!on&&!confirm(`Log out ${n} bot(s)? They stay out until you switch them back on.`))return;
 try{botsState=await api('/api/bots-login',{method:'POST',body:JSON.stringify({on})});renderBots();if(currentPage==='home')renderHome();toast(on?`Logging in ${n} bot(s), one at a time`:`Logging out ${n} bot(s), one at a time`);}catch(e){toast(e.message);}};
// ---- Pages from plugins ----
// A plugin's public/ui.js calls TorikUI.registerPage({ id, title, scope, role, label, mount, onShow }):
//   scope "global": a page in the top menu (e.g. Trusted players)
//   scope "role":   a page in the menu of bots that have `role`
// mount(section, {bot}) runs the first time the page opens, onShow(section, {bot}) every time.
const pluginPageDefs={};
const extraGlobalNav=[],topNav=[];
// Menu sections under the main links. A plugin page can pick one with section:"utility";
// these core-known pages go there by default.
// A section is one sidebar link that opens a hub page listing its pages.
const navSectionTitles={jobs:'Jobs',utility:'Utility',config:'Settings'};
const navSectionIntro={jobs:'Work your bots can do. Pick one to open it.',utility:'Extra tools for your bots. Pick one to open it.',config:'TorikBot settings. Pick one to open it.'};
// Sidebar order of the sections, and of the pages inside a section's hub.
const navSectionOrder=['jobs','utility','config'];
const hubOrder={jobs:['fishing','storage-job','gathering'],utility:['trusted-players','combat','inventory-drop','payout','ride'],config:['general','vpn','proxies']};
const defaultSection={fishing:'jobs',gathering:'jobs','trusted-players':'utility',combat:'utility','inventory-drop':'utility',payout:'utility',ride:'utility'};
const defaultBlurb={fishing:'Fish with your bots, by hand or AFK at the fishing warp.',gathering:'Send bots out to mine and gather blocks, then bring them home.','storage-job':'Open the storage bot: stored items, chests, sorting and its task queue.','trusted-players':'Players your bots trust: auto-accept their teleport requests and warn about strangers.',combat:'Kill aura, fall and fire safety, totems, eating and escaping players, per bot.','inventory-drop':'Empty a bot\'s inventory into a nearby chest or next to a trusted player, and choose items it never drops.',payout:'Check bot balances and pay money out to a player.',ride:'Sit bots in a minecart or boat and keep them seated.'};
const sectionNav={};
const sectionTitle=k=>navSectionTitles[k]||k.replace(/^./,c=>c.toUpperCase());
const sectionOf=page=>Object.keys(sectionNav).find(k=>sectionNav[k].some(i=>i[2]===page))||null;
const orderIdx=(list,k)=>{const i=list.indexOf(k);return i<0?999:i;};
function navSections(){return Object.keys(sectionNav).filter(k=>sectionNav[k].length).sort((a,b)=>orderIdx(navSectionOrder,a)-orderIdx(navSectionOrder,b)).map(k=>[k,sectionTitle(k),sectionNav[k]]);}
function addToSection(sec,link){addSectionHub(sec);const list=sectionNav[sec]||(sectionNav[sec]=[]);list.push(link);const order=hubOrder[sec]||[];list.sort((a,b)=>orderIdx(order,a[2])-orderIdx(order,b[2]));}
function addSectionHub(key){
 if(pageTitles[key])return;
 const sec=document.createElement('section');sec.className='panel';sec.id=key;sec.hidden=true;
 sec.innerHTML=`<div class="section-head"><div><p class="eyebrow">${esc(sectionTitle(key).toUpperCase())}</p><h2>${esc(sectionTitle(key))}</h2></div></div><p class="muted">${esc(navSectionIntro[key]||'Pick one to open it.')}</p><div class="home-grid" data-hub></div>`;
 document.querySelector('main').insertBefore(sec,document.querySelector('main > footer'));
 pageTitles[key]=sectionTitle(key);sectionIds.push(key);globalPages.push(key);
}
function renderSectionHub(key){
 $(key).querySelector('[data-hub]').innerHTML=sectionNav[key].map(([h,l,k])=>{const d=pluginPageDefs[k];const blurb=d?.description||defaultBlurb[k]||'';
  return `<div class="home-card hub-card"><a class="home-link" href="${h}"><span class="hub-icon">${esc(String(l).slice(0,1).toUpperCase())}</span><div class="bot-title"><b>${esc(l)}</b></div>${blurb?`<small class="muted">${esc(blurb)}</small>`:''}</a></div>`;}).join('');
}
function globalNav(){return [...(pluginOn('storage')?[['/storage','Storage','storage']]:[]),...topNav,['/','All bots','home'],['/bots','Manage bots','bots'],...extraGlobalNav,['/logs','Activity Log','logs'],['/errors','Errors','errors'],['/performance','Performance','performance'],['/plugins','Plugins','plugins'],['/get-plugins','Get plugins','get-plugins']];}
function registerPluginPage(def){
 if(!def||!/^[a-z][a-z0-9-]{1,40}$/.test(def.id||'')||pageTitles[def.id]){console.warn('TorikUI: bad or duplicate page id',def?.id);return;}
 const sec=document.createElement('section');sec.className='panel';sec.id=def.id;sec.hidden=true;sec.dataset.pluginPage=def.plugin||'1';
 document.querySelector('main').insertBefore(sec,document.querySelector('main > footer'));
 pageTitles[def.id]=def.title||def.id;sectionIds.push(def.id);pluginPageDefs[def.id]=def;
 if(def.scope==='role'){const r=rolePages[def.role]||(rolePages[def.role]={plugin:def.plugin,label:def.roleLabel||def.role,home:def.id,pages:[]});r.pages.push(def.id);}
 else{globalPages.push(def.id);const link=[`/${def.id}`,def.label||def.title||def.id,def.id];const sec=String(def.section||defaultSection[def.id]||'').toLowerCase().replace(/[^a-z0-9-]/g,'');
  if(ICON[def.icon])navIcon[def.id]=def.icon; // rc.125: icon, and top:true for a place next to Storage
  if(sec)addToSection(sec,link);else (def.top?topNav:extraGlobalNav).push(link);}
}
// Helpers plugin pages can use.
Object.assign(window.TorikUI||(window.TorikUI={queue:[]}),{
 api,esc,toast,socket,pluginOn,go,
 // Copy helpers (see js/copy.js): copy(text), copyButton(text,label), errorsButton({plugin,bot}).
 copy:t=>window.TorikCopy.copy(t),copyButton:(t,l)=>window.TorikCopy.button(t,l),errorsButton:(o,l)=>window.TorikCopy.errorsButton(o,l),
 bots:()=>botsState.bots,
 registerPage:registerPluginPage
});
for(const def of (window.TorikUI.queue||[]).splice(0))registerPluginPage(def);
// ---- Errors page: recent errors by bot and plugin, one-click copy ----
// The plugin a page belongs to (for the header badge and bot console links).
function pagePlugin(page){const d=pluginPageDefs[page];if(!d)return rolePages.storage.pages.includes(page)?'storage':null;if(d.plugin)return d.plugin;if(d.scope==='role'&&rolePages[d.role]?.plugin)return rolePages[d.role].plugin;return torikPlugins.loaded.find(n=>page===n||page.startsWith(n+'-'))||null;}
// A plugin page says what it does without the plugins it works with, and which chests it still needs.
async function pageNote(page,sec){
 const n=torikPlugins.pageNotes?.[pagePlugin(page)];if(!n)return;
 let el=sec.querySelector(':scope > .page-note');
 if(!el){el=document.createElement('div');el.className='page-note';const head=sec.querySelector(':scope > .section-head');if(head)head.after(el);else sec.prepend(el);}
 const list=n.notes.map(x=>`<li>Without ${x.without.map(esc).join(', ')}, it ${esc(x.text)}</li>`).join('');
 let need='';
 if(n.chests.length){
  const uses=await api('/api/your-chests').then(d=>new Set(d.chests.map(c=>c.use))).catch(()=>null);
  const lack=!uses?[]:n.chests.filter(k=>!(uses.has(k)||(k!=='food'&&uses.has('both'))));
  const words={take:'a chest to take items from',put:'a chest to put items into',food:'a chest with food'};
  need=lack.length?`<p class="warn">Still needed: ${lack.map(k=>words[k]).join(' and ')}. <a href="/your-chests">Pick it under Your chests</a></p>`:'<p class="muted">Where this page says storage or dumpchest, it means the chests you picked under <a href="/your-chests">Your chests</a>.</p>';
 }
 el.innerHTML=need+(list?`<details${need.includes('warn')?' open':''}><summary class="muted">What this does without other plugins</summary><ul class="muted">${list}</ul></details>`:'');
}
let errState={entries:[],bots:[],plugins:[]},errPending=false,errTimer=null,errLoadSeq=0;
const errSeenKey='torik-errors-seen';
function errFilters(){return {bot:$('errors-bot').value,plugin:$('errors-plugin').value,level:$('errors-level').value};}
function shownErrors(){const q=$('errors-search').value.trim().toLowerCase();return q?errState.entries.filter(e=>[e.message,e.details,e.plugin,e.botName].join(' ').toLowerCase().includes(q)):errState.entries;}
function fillErrorSelects(want){
 const bot=want?.bot??$('errors-bot').value, plugin=want?.plugin??$('errors-plugin').value;
 const names=[...new Set([...errState.plugins,...errState.entries.map(e=>e.plugin).filter(Boolean)])].sort();
 $('errors-bot').innerHTML=`<option value="">All bots</option><option value="none">Not about one bot</option>`+errState.bots.map(b=>`<option value="${b.id}">${esc(b.name)}</option>`).join('');
 $('errors-plugin').innerHTML=`<option value="">All plugins and core</option><option value="core">Core only</option>`+names.map(n=>`<option value="${esc(n)}">${esc(n)}</option>`).join('');
 $('errors-bot').value=[...$('errors-bot').options].some(o=>o.value===String(bot))?String(bot):'';
 $('errors-plugin').value=[...$('errors-plugin').options].some(o=>o.value===plugin)?plugin:'';
}
function renderErrors(){
 const list=shownErrors();errPending=false;$('errors-new').hidden=true;
 $('errors-copy').textContent=list.length?`Copy shown (${list.length})`:'Copy shown';$('errors-copy').disabled=!list.length;$('errors-clear').disabled=!list.length;
 $('errors-list').innerHTML=list.map(e=>`<div class="log err-row ${e.level==='error'?'is-error':'is-warn'}"><div class="err-main"><div class="err-tags"><b class="err-level">${esc(e.level)}</b><span class="err-tag">${esc(e.plugin||'core')}</span>${e.botName?`<span class="err-tag bot">${esc(e.botName)}</span>`:''}${e.count>1?`<span class="err-tag">x${e.count}</span>`:''}<small>${esc(new Date(e.last).toLocaleString())}</small></div><div class="err-msg">${esc(e.message)}</div>${e.details?`<details><summary>Details</summary><pre>${esc(e.details)}</pre></details>`:''}</div>${window.TorikCopy.button(window.TorikCopy.formatEntry(e),'Copy')}</div>`).join('')||`<p class="muted">No errors${errFilters().bot||errFilters().plugin||errFilters().level?' for this filter':''} since the last restart.</p>`;
}
async function loadErrors(want){
 const seq=++errLoadSeq;const f=want?{level:$('errors-level').value,...want}:errFilters();
 const data=await window.TorikCopy.fetchErrors(f);if(seq!==errLoadSeq)return;
 errState={...data,all:errState.all};fillErrorSelects(want);renderErrors();
 if(!f.bot&&!f.plugin&&data.entries[0])localStorage.setItem(errSeenKey,String(data.entries[0].id));
 updateErrorBadge();
}
function openErrorsPage(){const q=new URLSearchParams(location.search);loadErrors({bot:q.get('bot')||'',plugin:q.get('plugin')||''}).catch(e=>toast(e.message));}
// Redraw only when it can't get in the way: not while the mouse is over the
// list or text in it is selected. Otherwise offer a "show new" button.
function errorsBusy(){const l=$('errors-list');const sel=document.getSelection();return l.matches(':hover')||(sel&&!sel.isCollapsed&&l.contains(sel.anchorNode));}
function errorArrived(){if(currentPage!=='errors')return;if(errorsBusy()){errPending=true;$('errors-new').hidden=false;return;}clearTimeout(errTimer);errTimer=setTimeout(()=>loadErrors().catch(()=>{}),400);}
for(const id of ['errors-bot','errors-plugin','errors-level'])$(id).addEventListener('change',()=>{const f=errFilters();const q=window.TorikCopy.query({bot:f.bot,plugin:f.plugin});history.replaceState(null,'','/errors'+(q?'?'+q:''));loadErrors().catch(e=>toast(e.message));});
$('errors-search').addEventListener('input',renderErrors);
$('errors-show-new').onclick=()=>loadErrors().catch(e=>toast(e.message));
$('errors-list').addEventListener('mouseleave',()=>{if(errPending)setTimeout(()=>{if(errPending&&!errorsBusy())loadErrors().catch(()=>{});},800);});
$('errors-copy').onclick=()=>{const list=shownErrors();if(!list.length)return;const f=errFilters();const scope=[f.plugin==='core'?'core only':f.plugin,f.bot==='none'?'no bot':errState.bots.find(b=>String(b.id)===f.bot)?.name,f.level==='error'?'errors only':'',$('errors-search').value.trim()?`matching "${$('errors-search').value.trim()}"`:''].filter(Boolean).join(', ');window.TorikCopy.copy(window.TorikCopy.formatEntries(list,scope));};
$('errors-clear').onclick=async()=>{const f=errFilters();if(!confirm('Clear the errors shown by this filter?'))return;try{await api('/api/errors?'+window.TorikCopy.query({bot:f.bot,plugin:f.plugin}),{method:'DELETE'});await loadErrors();}catch(e){toast(e.message);}};
// Header badge: errors since you last looked. On a plugin or bot page it opens
// the Errors page already filtered to that plugin and bot.
let errBadgeCount=0;
function updateErrorBadge(){const seen=Number(localStorage.getItem(errSeenKey)||0);errBadgeCount=(errState.all||[]).filter(e=>e.level==='error'&&e.id>seen).length;const b=$('errors-badge');b.hidden=!errBadgeCount||currentPage==='errors';b.innerHTML=`${icon('errors')}<span>${errBadgeCount>99?'99+':errBadgeCount} error${errBadgeCount===1?'':'s'}</span>`;}
function updateErrorScope(){
 const plugin=pagePlugin(currentPage),bot=workspaceBot?.id;
 const q=window.TorikCopy.query({plugin,bot});$('errors-badge').href='/errors'+(q?'?'+q:'');
 $('bot-errors-copy').innerHTML=workspaceBot?window.TorikCopy.errorsButton({bot:workspaceBot.id},`Copy ${workspaceBot.name}'s errors`):'';
 updateErrorBadge();
}
async function refreshErrorBadge(){try{const d=await window.TorikCopy.fetchErrors({level:'error'});errState.all=d.entries;updateErrorBadge();}catch{}}
socket.on('error-log',e=>{if(e.level==='error'){errState.all=[e,...(errState.all||[]).filter(x=>x.id!==e.id)].slice(0,300);updateErrorBadge();}errorArrived();});
refreshErrorBadge();
// Storage is a bot role, not a global page: its Jobs card opens the storage bot.
if(pluginOn('storage'))addToSection('jobs',['/storage','Storage','storage-job']);
showPage();
let itemsPage=1,itemsPages=1,itemsRequest=0,cachedItems=[];
let lastIconMarkup=null;
let inventoryView='icons';try{inventoryView=localStorage.getItem('inventoryView')==='list'?'list':'icons'}catch{}
function setView(view){inventoryView=view;$('inventory-table').hidden=view!=='list';$('inventory-grid').hidden=view!=='icons';$('list-view').setAttribute('aria-pressed',String(view==='list'));$('icon-view').setAttribute('aria-pressed',String(view==='icons'));try{localStorage.setItem('inventoryView',view)}catch{};renderItems();}
function prettyEnchant(e){return String(e.name).replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase())+' '+e.level;}
function itemLines(i){const a=(i.enchants||[]).map(prettyEnchant);if(i.enchanted&&!a.length)a.push('Enchanted · detailed levels unavailable');if(i.maxDurability&&i.damage!=null)a.push(`Durability: ${Math.max(0,i.maxDurability-i.damage)}/${i.maxDurability}`);return a;}
// One item as an inventory slot: a click asks for it, or shows its details when none is sorted yet.
function slotButton(i){return `<button class="inventory-slot ${i.enchanted?'enchanted-slot':''}" onclick="${i.stored>0?'requestItem':'showItem'}('${i.fingerprint}')" title="${esc([i.display_name,...itemLines(i),...(i.lore||[]),Number(i.total).toLocaleString()+' total · '+Number(i.stored).toLocaleString()+' sorted · '+Number(i.pending).toLocaleString()+' incoming · '+Number(i.in_transit).toLocaleString()+' carried'].join('\n'))}" aria-label="${esc(i.display_name+', '+i.total+' total, '+itemLines(i).join(', ')+', variant '+i.fingerprint.slice(0,12))}"><span class="slot-art"><span class="icon-fallback" aria-hidden="true">?</span><img loading="lazy" decoding="async" src="${esc(i.icon)}" alt="" onload="this.classList.add('loaded')" onerror="this.hidden=true"/><span class="slot-count">${Number(i.total).toLocaleString()}</span></span><span class="slot-name">${esc(i.display_name)}</span><small>${esc(itemLines(i)[0]||i.fingerprint.slice(0,8))}</small></button>`;}
function renderItems(){
 const rows=cachedItems;
 $('items').innerHTML=rows.map(i=>`<tr><td><button class="item-name ${i.enchanted?'enchanted-text':''}" onclick="showItem('${i.fingerprint}')">${esc(i.display_name)}</button>${itemLines(i).map(x=>`<small class="item-meta">${esc(x)}</small>`).join('')}<small class="item-meta variant-id">Variant ${esc(i.fingerprint.slice(0,12))}</small></td><td>${esc(i.item_name)}</td><td>${Number(i.total).toLocaleString()}<small class="item-meta">${Number(i.stored).toLocaleString()} sorted · ${Number(i.pending).toLocaleString()} incoming · ${Number(i.in_transit).toLocaleString()} carried</small></td><td>${i.chest_count}</td><td>${esc(i.observed_at)}</td><td><button class="action" onclick="requestItem('${i.fingerprint}')" ${i.stored>0?'':'disabled'}>Request</button></td></tr>`).join('')||'<tr><td colspan="6" class="muted">No matching indexed items. Rescan registered chests after upgrading.</td></tr>';
 if(inventoryView==='icons'){
 const iconMarkup=rows.map(slotButton).join('')||'<p class="muted">No matching indexed items.</p>';
 if(iconMarkup!==lastIconMarkup){$('inventory-grid').innerHTML=iconMarkup;lastIconMarkup=iconMarkup;}
 }else if(lastIconMarkup!==null){$('inventory-grid').replaceChildren();lastIconMarkup=null;}
}
window.showItem=fingerprint=>{const i=window.TorikRequests?.get(fingerprint);if(!i)return;$('item-detail-title').textContent=i.display_name;$('item-detail-id').textContent=i.item_name+' · '+i.fingerprint.slice(0,12);$('item-detail-info').replaceChildren();for(const line of [Number(i.total).toLocaleString()+' total · '+Number(i.stored).toLocaleString()+' sorted · '+Number(i.pending).toLocaleString()+' incoming · '+Number(i.in_transit).toLocaleString()+' carried',...itemLines(i),...(i.lore||[])]){const p=document.createElement('p');p.textContent=line;$('item-detail-info').append(p);}$('item-detail-request').disabled=!i.stored;$('item-detail-request').onclick=()=>{$('item-detail').close();requestItem(i.fingerprint);};$('item-detail').showModal();};
$('list-view').onclick=()=>setView('list');$('icon-view').onclick=()=>setView('icons');setView(inventoryView);
$('items-prev').onclick=()=>{if(itemsPage>1){itemsPage--;loadItems().catch(console.error)}};
$('items-next').onclick=()=>{if(itemsPage<itemsPages){itemsPage++;loadItems().catch(console.error)}};
async function loadItems(){
 if(!pluginOn('storage'))return;
 const seq=++itemsRequest;const q=$('search').value;const data=await api('/api/items?q='+encodeURIComponent(q)+'&page='+itemsPage);
 if(seq!==itemsRequest)return;cachedItems=data.items;window.TorikRequests?.know(cachedItems);itemsPage=data.page;itemsPages=data.pages;
 $('inventory-count').textContent=data.total.toLocaleString()+' item variants';$('items-page').textContent=`Page ${itemsPage} / ${itemsPages}`;
 $('items-prev').disabled=itemsPage<=1;$('items-next').disabled=itemsPage>=itemsPages;renderItems();window.TorikStashes?.storageSearch(q);
}
const scanTypes=new Set(['scan_chest','scan_all','discover_scan','sort_dropoff','sort_dropoffs','sort_inventory','monitor_dropoffs','deliver','recover_sort','auto_eat']);
let liveScan=null;
function renderScan(task){
 if(!task){$('live-scan').hidden=true;return;}
 const cancelButton=$('cancel-active-task');cancelButton.hidden=!['running','queued'].includes(task.status);cancelButton.disabled=!!task.cancel_requested;cancelButton.textContent=task.cancel_requested?'Cancelling…':'Cancel task';cancelButton.onclick=()=>window.cancelTask(task.id);
 let p={};try{p=(typeof task.progress==='string'?JSON.parse(task.progress):task.progress)||{};}catch{};
 $('live-scan').hidden=false;
 const phase=task.type==='auto_eat'?'Auto-eat':p.phase==='starting'?'Starting task':p.phase==='registering'?'Registering containers':p.phase==='recovery'?'Reconciling affected chests':p.phase==='self_sort'||task.type==='sort_inventory'?'Emptying bot inventory':task.type.startsWith('sort_')?'Sorting Drop-Off chests':task.type==='monitor_dropoffs'?'Checking Dump inventory':task.type==='deliver'?'Delivering items':p.phase==='discovery'?'Discovering containers':'Inventory scan';
 $('scan-stage').textContent=`#${task.id} · ${phase} · ${task.cancel_requested&&task.status==='running'?'cancelling safely':task.status}`;
 const bar=$('scan-bar');const percent=p.total>0?Math.min(100,Math.floor(100*(p.done||0)/p.total)):p.total===0&&task.status==='completed'?100:null;
 if(task.cancel_requested&&task.status==='running'){bar.removeAttribute('value');$('scan-percent').textContent='Cancelling';}else if(percent===null){if(task.status==='running')bar.removeAttribute('value');else bar.value=0;$('scan-percent').textContent=task.status==='running'?'In progress':task.status;}else{bar.value=percent;$('scan-percent').textContent=percent+'%';}
 const detail=p.phase==='starting'||task.type==='auto_eat'?'':p.phase==='registering'?`${p.done||0}/${p.total??'?'} containers registered`:p.phase==='recovery'?`${p.done||0}/${p.total??'?'} affected chests checked`:p.phase==='delivery'?`${p.done||0}/${p.total??'?'} items delivered`:p.phase==='sort_all'?`${p.done||0}/${p.total??'?'} drop-off chests attempted · ${p.moved||0} items moved${p.currentTotal!=null?` · current chest: ${p.currentDone||0}/${p.currentTotal} items processed`:''}`:(p.phase==='sorting'||p.phase==='self_sort')?`${p.done||0}/${p.total??'?'} items processed · ${p.moved||0} moved`:p.phase==='discovery'?`${p.done||0}/${p.total??'?'} waypoints attempted · ${p.found||0} containers found · ${p.failed||0} skipped`:`${p.done||0}/${p.total??'?'} chests attempted · ${p.scanned||0} scanned · ${p.failed||0} failed`;
 $('scan-detail').textContent=[detail,p.stage?'Stage: '+p.stage:'',p.carried!=null?`${p.carried} carried`:'',p.picked!=null?`${p.picked} collected`:'',p.current?'Current: '+p.current:'',p.item?'Item: '+p.item:'',p.target?'Target: '+p.target:'',p.skippedWaypoints?`${p.skippedWaypoints} waypoints skipped`:'',p.registered!=null?`${p.registered} registered`:"",p.warning||'',p.navigationTarget?'Route: '+p.navigationTarget:'',task.cancel_requested?'Waiting for safe stop; session reset if necessary':'',p.updatedAt?'Last update: '+new Date(p.updatedAt).toLocaleTimeString():'',task.error||''].filter(Boolean).join(' · ');
 if(task.status==='failed'||task.status==='cancelled'){bar.classList.add('failed');}else bar.classList.remove('failed');
}
function updateScanFromTasks(tasks){const task=tasks.find(t=>scanTypes.has(t.type)&&t.status==='running')||tasks.find(t=>scanTypes.has(t.type)&&t.status==='queued')||tasks.find(t=>scanTypes.has(t.type));liveScan=task||null;renderScan(liveScan);}
let tasksRequest=0;
socket.on('scan-progress',task=>{if(!TorikStorages.mine(task))return;++tasksRequest;liveScan=task;renderScan(task);});
async function loadTasks() {
  const seq=++tasksRequest;const tasks=await api("/api/tasks");if(seq!==tasksRequest)return;
  updateScanFromTasks(tasks);window.TorikRequests?.showDeliveries(tasks);
  $("tasks-list").innerHTML=tasks.map(t=>{
    let summary=t.error || "";
    if (!summary && t.result) {
      try {
        const result=typeof t.result === "string" ? JSON.parse(t.result) : t.result;
        if(result?.message)summary=result.message;
        else if (result && Number.isFinite(result.discovered)) summary=result.message || `Found ${result.discovered} containers · scanned ${result.scanned || 0} · failed ${result.failed || 0}`;
      } catch {}
    }
    if(!summary&&t.progress){try{const p=typeof t.progress==='string'?JSON.parse(t.progress):t.progress;if(p.phase==='sorting'||p.phase==='sort_all'||p.phase==='self_sort')summary=[p.current,p.stage,p.carried!=null?`${p.carried} carried`:null,p.item,p.target?"Target: "+p.target:"",`${p.moved||0} moved`].filter(Boolean).join(' · ');}catch{}}
    return `<div class="task"><span><b>#${t.id} · ${esc(t.type)}</b>${t.bot_id!=null&&botsState.bots.some(b=>b.storageHelper)?` <small class="muted">· ${esc(botsState.bots.find(b=>b.id===t.bot_id)?.name||'bot '+t.bot_id)}</small>`:''}<br><small>${esc(t.created_at)}${summary?" · "+esc(summary):""}</small></span><b>${esc(t.status)}</b>${['queued','running'].includes(t.status)?`<button onclick="cancelTask(${t.id})" ${t.cancel_requested?'disabled':''}>${t.cancel_requested?'Cancelling…':'Cancel'}</button>`:''}</div>`;
  }).join("") || `<span class="muted">No tasks yet.</span>`;
}
async function loadLogs() {
  const logs=await api("/api/logs");
  $("logs-list").innerHTML=logs.map(l=>`<div class="log"><span>${esc(l.message)}<br><small>${esc(l.created_at)}</small></span><b>${esc(l.level)}</b></div>`).join("");
}
async function refresh(){try{await Promise.all([loadStatus(),loadChests(),loadItems(),loadTasks(),loadLogs()]);}catch(e){console.error(e);}}
// ---- Bots page ----
const openLogin=new Set();
const statusClass=st=>st==='online'?'online':['connecting','logged_in','awaiting_sign_in','authenticating'].includes(st)?'pending':'offline';
// Without VPNs (the Windows and Linux programs) the same field picks a SOCKS5 proxy (js/proxies.js).
const viaWord=torikPlugins.proxies?'proxy':'VPN',proxyOf=v=>(botsState.proxies||[]).find(p=>p.value===v),isFreeProxy=v=>!!proxyOf(v)?.free;
for(const el of document.querySelectorAll('.via-word'))el.textContent=viaWord.replace(/^p/,'P');
function vpnLabel(b){if(torikPlugins.proxies){const a=b.state?.vpnActive;return ['proxy:auto','proxy:free'].includes(b.vpn)?`any${b.vpn==='proxy:free'?' free':''} proxy${a?` (using ${a})`:''}`:proxyOf(b.vpn)?.label||(b.vpn?'(removed)':'');}
 const a=b.state?.vpnActive;return b.vpn==='auto'?`any VPN${a?` (using ${a})`:''}`:b.vpn;}
function vpnOptions(selected){
 if(torikPlugins.proxies){const l=botsState.proxies||[];return ['<option value="">None (your own address)</option>',...(selected&&!proxyOf(selected)?[`<option value="${esc(selected)}" selected>Not available</option>`]:[]),...l.map(p=>`<option value="${esc(p.value)}" ${p.value===selected?'selected':''}>${esc(p.label)}</option>`)].join('');}
 return ['<option value="">None (this server\'s IP)</option>',...(botsState.vpns.length?[`<option value="auto" ${selected==='auto'?'selected':''}>Any available VPN (auto)</option>`]:[]),...botsState.vpns.map(v=>`<option value="${esc(v)}" ${v===selected?'selected':''}>${esc(v)}</option>`)].join('');}
function renderBots(){
 // Don't redraw under an open VPN dropdown (states arrive every second).
 if($('bots-list').contains(document.activeElement)&&(document.activeElement.tagName==='SELECT'||(document.activeElement.tagName==='INPUT'&&document.activeElement.type!=='checkbox')))return;
 for(const d of document.querySelectorAll('#bots-list details[data-bot]'))(d.open?openLogin.add(+d.dataset.bot):openLogin.delete(+d.dataset.bot));
 const {bots,storageBotId}=botsState;TorikStorages.update(botsState);TorikStorages.render(bots);
 document.documentElement.classList.toggle('no-proxies',!!torikPlugins.proxies&&!botsState.proxies?.length&&!bots.some(b=>b.vpn));
 const ipOf=b=>b.vpn==='auto'?(b.state?.vpnActive||'auto:'+b.id):(b.vpn||'');const counts={};for(const b of bots)counts[ipOf(b)]=(counts[ipOf(b)]||0)+1;
 $('bots-list').innerHTML=bots.length?bots.map(b=>{const st=b.state||{};const shared=counts[ipOf(b)]>1&&!torikPlugins.localOnly&&!torikPlugins.proxies;
  return `<article class="bot-card"><div class="bot-main"><div class="bot-title"><b>${esc(b.name)}</b>${!pluginOn('storage')?'':b.id===storageBotId?'<span class="plugin-state running">Storage bot</span>':b.storageHelper?'<span class="plugin-state running">Storage helper</span>':TorikStorages.tag(b)}<span class="pill ${statusClass(st.status)}">● ${esc(st.status||'offline')}</span></div>
  <p class="muted">${esc(b.username)} · ${b.auth==='offline'?'offline login':'Microsoft login'}${shared?` · <span class="warn">shares its IP with ${counts[ipOf(b)]-1} other bot(s)</span>`:''}${torikPlugins.proxies&&b.vpn?` · ${st.vpnActive?`using proxy ${esc(st.vpnActive)}`:'joins only through a proxy'}`:b.vpn==='auto'?` · ${st.vpnActive?`using VPN ${esc(st.vpnActive)}`:'picks a VPN when it connects'}`:''}${b.needsRegister?' · <span class="plugin-state">Registers on first join</span>':''}</p>
  ${st.authCode?`<p class="auth-code">Sign in this account: open <a href="${esc(st.authCode.url)}" target="_blank" rel="noopener">${esc(st.authCode.url)}</a> and enter <b>${esc(st.authCode.code)}</b></p>`:''}
  ${st.error&&!st.authCode?`<p class="plugin-error">${esc(st.error)}</p>`:''}
  <details class="login-box" data-bot="${b.id}" ${openLogin.has(b.id)?'open':''}><summary>Auto-login ${b.hasLoginPassword?'<span class="plugin-state running">On</span>':'<span class="plugin-state">Off</span>'}</summary>
   <p class="muted">For cracked servers that need a login. After joining, the bot clicks the login button if a menu appears, then sends the login message once. Tasks wait until the server confirms the login and the bot has spawned. The password stays on the server and is never shown here.</p>
   <div class="login-grid"><label>Password<input type="password" id="lp-${b.id}" autocomplete="new-password" maxlength="100" placeholder="${b.hasLoginPassword?'Saved. Type to replace':'Account password'}"></label>
   <label>Button text<input id="lb-${b.id}" maxlength="64" placeholder="login" value="${esc(b.loginButton||'')}"></label>
   <label>Send as<input id="lc-${b.id}" maxlength="200" placeholder="/login {password}" value="${esc(b.loginCommand||'')}"></label></div>
   <div class="login-actions"><button class="button" onclick="saveLogin(${b.id})">Save</button>${b.hasLoginPassword?`<button class="action danger" onclick="saveLogin(${b.id},true)">Turn off</button>`:''}<small class="muted">"Send as" defaults to <code>/login {password}</code>. Change it only if your server uses another command.</small></div>
  </details></div>
  <div class="bot-actions"><label class="vpn-label via-label">${viaWord.replace(/^p/,'P')} <select onchange="setBotVpn(${b.id},this.value,this)">${vpnOptions(b.vpn)}</select></label>
  ${loginSwitch(b)}
  ${TorikStorages.controls(b,storageBotId)}
  ${b.id===storageBotId||TorikStorages.ofBot(b.id)||!pluginOn('storage')?'':`<button class="action" onclick="makeStorageBot(${b.id})">Make storage bot</button>`}
  ${b.id===storageBotId||TorikStorages.ofBot(b.id)||!pluginOn('storage')?'':`<button class="action" title="Storage helpers share the storage work (Drop-Off sorting, trash and compacting, deliveries) with the storage bot. They use the storage bot's settings and never open the same chest at the same time." onclick="setStorageHelper(${b.id},${!b.storageHelper})">${b.storageHelper?'Stop helping storage':'Help with storage'}</button>`}
  <button class="action" onclick="controlThisBot(${b.id})">Control</button>
  <button class="action danger" onclick="removeBot(${b.id},'${esc(b.name)}')">Remove</button></div></article>`;}).join(''):'<p class="muted">No bots yet. Add your first account below.</p>';
 for(const id of ['bot-add-vpn','gen-vpn']){const sel=$(id);const keep=sel.dataset.touched?sel.value:(botsState.vpns.length?'auto':'');sel.innerHTML=vpnOptions(keep);if(!sel.dataset.bound){sel.dataset.bound=1;sel.addEventListener('change',()=>{sel.dataset.touched=1;ownPasswordBox();});}}
 ownPasswordBox();
 const picker=$('bot-picker');picker.innerHTML=bots.map(b=>`<option value="${b.id}" ${b.id===selectedBotId?'selected':''}>${esc(b.name)}${b.id===storageBotId&&pluginOn('storage')?' (storage)':''}</option>`).join('');picker.hidden=bots.length<2;
}
function ownPasswordBox(){$('gen-own-password-label').hidden=!isFreeProxy($('gen-vpn').value);}
// Generate new cracked account: random name (editable), password or the saved default.
let genDefaults=null;
function renderGenDefaults(){const d=genDefaults;if(!d)return;$('gen-default-state').textContent=d.hasPassword?'Default password saved':'No default password';$('gen-default-state').className='plugin-state'+(d.hasPassword?' running':'');$('gen-clear-password').hidden=!d.hasPassword;
 $('gen-password').placeholder=d.hasPassword?'Blank = your default password':'Account password (or save a default)';
 for(const [id,k] of [['gen-register-command','registerCommand'],['gen-login-command','loginCommand'],['gen-login-button','loginButton']])if(document.activeElement!==$(id))$(id).value=d[k]||'';}
async function loadGen(){const r=await api('/api/new-account');genDefaults=r;renderGenDefaults();if(!$('gen-username').value)$('gen-username').value=r.suggestedName;}
$('gen-reroll').addEventListener('click',async()=>{try{const r=await api('/api/new-account');$('gen-username').value=r.suggestedName;}catch(e){toast(e.message);}});
$('gen-account').addEventListener('submit',async e=>{e.preventDefault();const btn=e.submitter;if(btn)btn.disabled=true;
 try{const r=await api('/api/new-account',{method:'POST',body:JSON.stringify({username:$('gen-username').value.trim()||undefined,password:$('gen-password').value||undefined,vpn:$('gen-vpn').value||null,ownPassword:isFreeProxy($('gen-vpn').value)&&$('gen-own-password').checked,start:$('gen-start').checked})});
  botsState=r;renderBots();loadVpns().catch(()=>{});$('gen-password').value='';$('gen-username').value='';loadGen().catch(()=>{});
  toast(`Created ${r.created.name}. ${$('gen-start').checked?'It registers when it joins, then logs back in.':'It registers on its first join.'}`);}
 catch(err){toast(err.message);}finally{if(btn)btn.disabled=false;}});
async function saveGenDefaults(body){try{genDefaults={...genDefaults,...await api('/api/new-account',{method:'PUT',body:JSON.stringify(body)})};$('gen-default-password').value='';renderGenDefaults();toast('Saved');}catch(e){toast(e.message);}}
$('gen-defaults').addEventListener('submit',e=>{e.preventDefault();const body={registerCommand:$('gen-register-command').value,loginCommand:$('gen-login-command').value,loginButton:$('gen-login-button').value};const pw=$('gen-default-password').value;if(pw)body.password=pw;document.activeElement?.blur();saveGenDefaults(body);});
$('gen-clear-password').addEventListener('click',()=>{if(confirm('Clear the default password? New accounts will need one typed in.'))saveGenDefaults({password:''});});
async function loadStagger(){const r=await api('/api/bots-stagger');$('stagger-min').value=r.min;$('stagger-max').value=r.max;}
$('bot-stagger').addEventListener('submit',async e=>{e.preventDefault();try{const r=await api('/api/bots-stagger',{method:'PUT',body:JSON.stringify({min:Number($('stagger-min').value),max:Number($('stagger-max').value)})});$('stagger-min').value=r.min;$('stagger-max').value=r.max;toast(`Bots join and leave ${r.min}-${r.max}s apart`);}catch(err){toast(err.message);}});
async function loadBots(){
 botsState=await api('/api/bots');botsLoaded=true;TorikStorages.update(botsState);
 if(!selectedBot())selectedBotId=botsState.storageBotId;
 renderBots();const b=selectedBot();if(b)updateBotControls(b.state);
 if(currentPage==='home')renderHome();
 // A role change (e.g. a new storage bot) changes this bot's menu.
 if(workspaceBot){const fresh=botsState.bots.find(x=>x.id===workspaceBot.id);if(!fresh||botPages(fresh).join()!==botPages(workspaceBot).join())showPage();else workspaceBot=fresh;}
}
async function loadSelectedChat(){const output=$("command-output");output.replaceChildren();if(!selectedBot())return;(await api(botBase()+'/chat')).forEach(renderChatEntry);}
async function selectBot(id){selectedBotId=Number(id);localStorage.setItem('torik-bot',String(selectedBotId));renderBots();const b=selectedBot();if(b)updateBotControls(b.state);await loadSelectedChat();}
$('bot-picker').addEventListener('change',e=>selectBot(e.target.value).catch(err=>toast(err.message)));
window.controlThisBot=async id=>{go(`/bot/${id}/bot-control`);};
window.botPower=async(id,action)=>{try{await api(`/api/bots/${id}/${action}`,{method:'POST'});await loadBots();}catch(e){toast(e.message);}};
// Set to a free proxy with a password other bots have too: TorikBot asks first (core/src/bot/bots.js freeProxyQuestion).
async function toFreeProxy(id,vpn,question){
 const pick=await ask('This bot shares its login password',question+' Give this bot a random password of its own first? It changes the password on the server with /changepassword, so it has to be logged in.',[['own','Give it its own password'],['anyway','Use the shared password anyway'],['','Cancel']]);
 if(!pick){document.activeElement?.blur();return loadBots();}
 if(pick==='own'){toast('Changing the password on the server...');
  const {password:r}=await api(`/api/bots/${id}/own-password`,{method:'POST',signal:AbortSignal.timeout(30000)});
  if(r.result!=='changed'){document.activeElement?.blur();await loadBots();await ask('The password may not have changed',r.result==='refused'?`The server didn't change it: "${r.text}". The bot keeps its old password and stays on its present connection.`:"The server didn't confirm the change. The bot stays on its present connection; at its next login TorikBot tries the old password, then the new one. After that you can pick the free proxy again.",[['ok','OK']]);return;}}
 return setBotVpn(id,vpn,null,true);
}
window.setBotVpn=async(id,vpn,select,sharedOk)=>{if(torikPlugins.proxies){
 try{botsState=await api(`/api/bots/${id}`,{method:'PATCH',body:JSON.stringify({vpn:vpn||null,sharedOk})});document.activeElement?.blur();renderBots();toast(vpn?'Joins only through a proxy from now on':'Joins from your own address from now on');}
 catch(e){if(e.data?.sharedPassword)return toFreeProxy(id,vpn,e.data.error).catch(x=>{toast(x.message);document.activeElement?.blur();loadBots();});toast(e.message);document.activeElement?.blur();loadBots();}return;}
 try{botsState=await api(`/api/bots/${id}`,{method:'PATCH',body:JSON.stringify({vpn:vpn||null})});renderBots();loadVpns().catch(()=>{});toast(vpn==='auto'?'Uses any available VPN from its next connection':vpn?`Uses VPN ${vpn} from its next connection`:'Uses this server\'s IP from its next connection');}catch(e){toast(e.message);loadBots();}};
window.saveLogin=async(id,clear=false)=>{const body=clear?{loginPassword:''}:{loginButton:$('lb-'+id).value,loginCommand:$('lc-'+id).value};const pw=$('lp-'+id)?.value;if(!clear&&pw)body.loginPassword=pw;
 try{document.activeElement?.blur();botsState=await api(`/api/bots/${id}`,{method:'PATCH',body:JSON.stringify(body)});renderBots();toast(clear?'Auto-login turned off':'Auto-login saved. It runs the next time this bot joins');}catch(e){toast(e.message);}};
window.setStorageHelper=async(id,on)=>{try{botsState=await api(`/api/bots/${id}/storage-helper`,{method:'POST',body:JSON.stringify({on})});renderBots();toast(on?'This bot now helps with storage work':'This bot no longer helps with storage work');loadStatus();}catch(e){toast(e.message);}};
window.makeStorageBot=async id=>{try{botsState=await api(`/api/bots/${id}/storage`,{method:'POST'});renderBots();toast('Storage bot changed');loadStatus();}catch(e){toast(e.message);}};
window.removeBot=async(id,name)=>{if(!confirm(`Remove ${name}? It disconnects now. Its Microsoft sign-in stays cached on the server.`))return;try{botsState=await api(`/api/bots/${id}`,{method:'DELETE'});renderBots();loadVpns().catch(()=>{});}catch(e){toast(e.message);}};
$('bot-add').addEventListener('submit',async e=>{e.preventDefault();const add=async sharedOk=>{botsState=await api('/api/bots',{method:'POST',body:JSON.stringify({sharedOk,name:$('bot-add-name').value,username:$('bot-add-username').value,auth:$('bot-add-auth').value,vpn:$('bot-add-vpn').value||null,start:$('bot-add-start').checked,loginPassword:$('bot-add-password').value||undefined})});renderBots();loadVpns().catch(()=>{});e.target.reset();$('bot-add-start').checked=true;toast('Bot added');};
 try{await add();}catch(err){if(!err.data?.sharedPassword)return toast(err.message);
  if(await ask('This bot shares its login password',err.message+' It is safer to give it a password you use nowhere else.',[['back','Change the password'],['anyway','Use it anyway']])==='anyway')add(true).catch(x=>toast(x.message));}});
async function loadVpns(refresh=false){
 $('vpn-list').innerHTML='<p class="muted">Checking VPNs…</p>';
 const {vpns}=await api('/api/vpns'+(refresh?'?refresh=1':''));
 $('vpn-list').innerHTML=vpns.length?vpns.map(v=>`<article class="vpn-card"><b>${esc(v.name)}</b><span class="${v.ip?'ok':'plugin-error'}">${v.ip?'Exit IP '+esc(v.ip):esc(v.error||'Unknown')}</span><small class="muted">${v.bots.length?'Used by '+v.bots.map(esc).join(', '):'Not used by any bot'}</small></article>`).join(''):'<p class="muted">No VPNs set up yet. All bots connect from this server\'s own IP.</p>';
}
$('vpn-refresh').onclick=()=>loadVpns(true).catch(e=>toast(e.message));
// ---- Plugins page ----
var pluginState=null;
function renderPlugins(){
 const {plugins,supervised,busy}=pluginState;
 $('plugins-list').innerHTML=plugins.length?plugins.map(p=>{
  const state=p.error&&p.enabled&&!p.restartNeeded?['failed','Failed to load']:p.removing?['pending','Removed after restart']:p.restartNeeded?['pending',p.enabled?'On after restart':'Off after restart']:p.loaded?['running','Running']:['off','Off'];
  return `<article class="plugin-card"><div class="plugin-info"><div class="plugin-title"><b>${esc(p.title||p.name)}</b>${p.version?`<small>v${esc(p.version)}</small>`:''}<span class="plugin-state ${state[0]}">${state[1]}</span></div><p class="muted">${esc(p.description||'No description')}</p>${p.error?`<p class="plugin-error">${esc(p.error)}</p>`:''}</div><div class="bot-actions"><label class="switch" title="${p.enabled?'Turn off':'Turn on'}"><input type="checkbox" ${p.enabled?'checked':''} onchange="togglePlugin('${esc(p.name)}',this.checked,this)" aria-label="Enable ${esc(p.name)}"><span></span></label>${pluginState.library&&!p.removing?`<button type="button" class="action danger" onclick="removePlugin('${esc(p.name)}')">Remove</button>`:p.removing?`<button type="button" class="action" onclick="keepPlugin('${esc(p.name)}')">Keep</button>`:''}</div></article>`;
 }).join(''):'<p class="muted">'+(pluginState.library?'No plugins yet. Add the ones you want on the Get plugins page.':'No plugins found. Put plugin folders in plugins/.')+'</p>';
 const installed=[...new Set(pluginState.installed||[])];
 const pending=plugins.some(p=>p.restartNeeded)||installed.length>0;
 $('restart-app').hidden=!pending;$('restart-app').disabled=!supervised;
 $('plugins-note').textContent=pending?(supervised?(busy?'Restart needed. The running task stops at a safe point and carries on after the restart.':'Restart needed to apply your changes. The bot reconnects automatically.'):'Restart needed to apply your changes. Run "docker compose restart" (or restart the app) on the server.'):'Turning a plugin on or off takes effect after TorikBot restarts. Its data is kept while it is off.';
 if(installed.length)$('plugins-note').textContent=`Added since the last start: ${installed.map(n=>pluginState.library?.find(p=>p.name===n)?.title||n).join(', ')}. `+$('plugins-note').textContent;
 const up=pluginState.upload||{},may=up.enabled||up.own;$('plugin-zip').disabled=$('plugin-upload-btn').disabled=!may;
 const how=torikPlugins.localOnly?'Set one in <a href="/general">Settings → General</a>.':'Add <code>DASHBOARD_PASSWORD=something-long</code> to <code>.env</code> on the server and restart.';
 if(!up.enabled&&!$('plugin-upload-note').dataset.result)$('plugin-upload-note').innerHTML=may?`TorikBot's own plugins can be added right away. Plugins from anyone else need a dashboard password first. ${how}`:`<span class="warn">Uploads are off until the dashboard has a password. ${how} Uploading a plugin runs its code on your ${torikPlugins.localOnly?'computer':'server'}, so it needs a password.</span>`;
 if(may&&up.mounted===false&&!$('plugin-upload-note').dataset.result)$('plugin-upload-note').innerHTML='<span class="warn">plugins/ is not shared with the server folder, so uploads are lost when the container is rebuilt. Add <code>./plugins:/app/plugins</code> under volumes in docker-compose.yml.</span>';
 $('sign-out').hidden=!pluginState.auth;
 renderLibrary();renderCore();
}
// ---- Adding plugins has its own page (js/get-plugins.js) ----
function renderLibrary(){
 const n=pluginState.updates||0,all=pluginState.library;$('plugin-library').hidden=!all&&!pluginState.storeOn;
 $('plugin-library-note').textContent=n?`${n===1?'One plugin has':n+' plugins have'} an update.`:'See every plugin, what it works best with, and add the ones you want.';
}
window.keepPlugin=async name=>{try{pluginState=await api('/api/plugins/library/'+encodeURIComponent(name)+'/keep',{method:'POST'});renderPlugins();}catch(e){toast(e.message);}};
window.removePlugin=async name=>{
 const p=pluginState.plugins.find(x=>x.name===name),t=p?.title||name;
 if(!confirm(`Remove ${t}? Its pages and jobs stop after the restart. Its saved settings are kept, so you can add it again later.`))return;
 try{pluginState=await api('/api/plugins/library/'+encodeURIComponent(name),{method:'DELETE'});renderPlugins();toast(`${t} is removed at the next restart`);}catch(e){toast(e.message);}
};
// ---- Core updates ----
const fmtWhen=t=>t?new Date(t).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'';
const coreLabel=(v,b)=>`${v?'v'+esc(v):'unknown version'}${b?` <small>build ${esc(b)}</small>`:''}`;
function renderCore(){
 const c=pluginState.core||{},up=pluginState.upload||{};
 $('core-current').innerHTML=`Running core ${coreLabel(c.version,c.build)}.`;
 const last=c.last,lastEl=$('core-last');lastEl.hidden=!last;
 if(last)lastEl.innerHTML=last.ok?`<span class="core-ok">Last update (${fmtWhen(last.at)}): ${last.fromBackup?'went back to':'installed'} ${coreLabel(last.version,last.build)}.</span>`
  :`<span class="core-fail">Last update (${fmtWhen(last.at)}) to ${coreLabel(last.version,last.build)} failed${last.rolledBack?', so the previous core was put back':''}.</span>${last.error?`<br><small class="muted">${esc(last.error)}</small>`:''}`;
 const allowed=up.enabled&&c.supervised;
 $('core-zip').disabled=$('core-upload-btn').disabled=!allowed;
 const note=$('core-note');
 if(!up.enabled)note.innerHTML='<span class="warn">Core updates need the dashboard password. '+(torikPlugins.localOnly?'Set one in <a href="/general">Settings → General</a>.':'Add <code>DASHBOARD_PASSWORD=something-long</code> to <code>.env</code> and restart.')+'</span>';
 else if(!c.supervised)note.innerHTML='<span class="warn">Core updates need TorikBot to restart itself. In <code>docker-compose.yml</code>, keep <code>TORIKBOT_SUPERVISED: "true"</code> under environment.</span>';
 else if(c.mounted===false)note.innerHTML='<span class="warn">core/ is not shared with the server folder, so an update would be lost when the container is rebuilt. Add <code>./core:/app/core</code> under volumes in docker-compose.yml.</span>';
 else if(!note.dataset.result)note.textContent='';
 const s=c.staged,box=$('core-staged');box.hidden=!s;
 if(s)box.innerHTML=`<span><b>Ready to install:</b> ${coreLabel(s.version,s.build)}${s.fromBackup?' (the previous core, from backup)':''}, uploaded ${fmtWhen(s.uploadedAt)}. Press <b>Restart to apply</b>.`
  +(s.missingPackages?.length?` <span class="warn">It needs packages that aren't installed (${esc(s.missingPackages.join(', '))}). Rebuild instead: <code>docker compose up -d --build</code>, or it will fail and be rolled back.</span>`:s.dependenciesChanged?' <span class="warn">Its package list changed. If it fails to start, rebuild with <code>docker compose up -d --build</code>.</span>':'')
  +`</span><button type="button" class="action" onclick="discardCore()">Discard</button>`;
 $('core-rollback').hidden=!(allowed&&c.backups?.length&&!s);
 if(c.backups?.length)$('core-rollback').textContent=`Go back to the previous core (${c.backups[0].version?'v'+c.backups[0].version:'backup'}, from ${fmtWhen(c.backups[0].at)})`;
 if(s){$('restart-app').hidden=false;$('restart-app').disabled=!pluginState.supervised;}
}
$('core-upload').onsubmit=async e=>{
 e.preventDefault();const file=$('core-zip').files[0];if(!file)return toast('Choose core.zip first');
 const note=$('core-note');note.textContent='Uploading and checking…';$('core-upload-btn').disabled=true;
 try{
  const res=await fetch('/api/system/core/upload',{method:'POST',headers:{'Content-Type':'application/zip'},body:file});
  if(res.status===401){location.href='/login?next=/plugins';return;}
  const data=await res.json();if(!res.ok)throw new Error(data.error||'Upload failed');
  pluginState=data;note.dataset.result='1';note.textContent=`Core ${data.result.version?'v'+data.result.version:''} (build ${data.result.build}) checked and ready. Restart to install it.`;
  $('core-zip').value='';renderPlugins();
 }catch(err){note.dataset.result='1';note.textContent=err.message;toast(err.message);renderPlugins();}
};
window.discardCore=async()=>{try{pluginState=await api('/api/system/core/staged',{method:'DELETE'});$('core-note').dataset.result='';renderPlugins();toast('Core update discarded');}catch(e){toast(e.message);}};
$('core-rollback').onclick=async()=>{
 if(!confirm('Go back to the core that ran before the last update? It is installed when you restart.'))return;
 try{const data=await api('/api/system/core/rollback',{method:'POST',body:JSON.stringify({})});pluginState=data;renderPlugins();toast('Previous core staged. Restart to apply.');}catch(e){toast(e.message);}
};
$('plugin-upload').onsubmit=async e=>{
 e.preventDefault();const files=[...$('plugin-zip').files];if(!files.length)return toast('Choose a .zip file first');
 const note=$('plugin-upload-note'),told=[],names=[];note.textContent='Uploading…';$('plugin-upload-btn').disabled=true;
 try{
  for(const file of files){
   const send=trust=>fetch('/api/plugins/upload'+(trust?'?trust=1':''),{method:'POST',headers:{'Content-Type':'application/zip'},body:file}),many=files.length>1?`${file.name}: `:'';
   let res=await send();
   if(res.status===401){location.href='/login?next=/plugins';return;}
   let data=await res.json();
   if(data.unknown){if(!confirm(many+data.error+'\n\nAdd it?')){told.push(esc(many)+'Not added.');continue;}res=await send(true);data=await res.json();}
   if(!res.ok){if(!many)throw new Error(data.error||'Upload failed');told.push(`<span class="warn">${esc(many+(data.error||'Upload failed'))}</span>`);continue;}
   const r=data.result;pluginState=data;names.push(r.name);
   told.push(`<b>${esc(r.name)}</b> ${r.replaced?`updated${r.previousVersion?` from v${esc(r.previousVersion)}`:''}`:'installed'}${r.version?` to v${esc(r.version)}`:''}.`+(r.missingPackages.length?` <span class="warn">It needs packages that aren't installed (${esc(r.missingPackages.join(', '))}), so it will fail to load until the image is rebuilt with them.</span>`:''));
  }
  note.dataset.result='1';note.innerHTML=told.join('<br>')+(names.length?' '+(pluginState.supervised?'Press <b>Restart to apply</b> to load it.':'Restart TorikBot to load it.'):'');
  $('plugin-zip').value='';renderPlugins();if(names.length===1)window.TorikGetPlugins?.added(names[0]);
 }catch(err){note.textContent=err.message;toast(err.message);}
 finally{$('plugin-upload-btn').disabled=!(pluginState?.upload?.enabled||pluginState?.upload?.own);}
};
$('sign-out').onclick=async()=>{try{await fetch('/api/logout',{method:'POST'});}catch{}location.href='/login';};
$('sign-out').hidden=!torikPlugins.auth;
async function loadPlugins(){pluginState=await api('/api/plugins');renderPlugins();}
window.togglePlugin=async(name,enabled,input)=>{
 if(!enabled&&!confirm(`Turn off ${name}? Its pages, tasks and automation stop after restart. Saved data is kept.`)){input.checked=true;return;}
 try{pluginState=await api('/api/plugins/'+encodeURIComponent(name),{method:'PUT',body:JSON.stringify({enabled})});renderPlugins();toast(`${name} will be ${enabled?'on':'off'} after restart`);}
 catch(e){input.checked=!enabled;toast(e.message);}
};
$('restart-app').onclick=async()=>{
 if(!confirm('Restart TorikBot now? The bot disconnects and reconnects.'))return;
 try{const r=await api('/api/system/restart',{method:'POST'});toast(r.message);$('restart-app').disabled=true;
  const oldBoot=pluginState?.bootId;const wait=setInterval(async()=>{try{const r=await fetch('/api/plugins',{cache:'no-store'});if(!r.ok)return;const j=await r.json();if(j.bootId!==oldBoot){clearInterval(wait);location.reload();}}catch{}},1500);
 }catch(e){toast(e.message);}
};
window.sortDropoff=async id=>{try{const r=await api('/api/dropoff/sort',{method:'POST',body:JSON.stringify(id==null?{}:{dropoffChestId:id})});toast(r.message);$('sort-status').textContent=r.message;loadTasks();}catch(e){toast(e.message);$('sort-status').textContent=e.message;}};
$('sort-all').addEventListener('click',()=>sortDropoff());
window.scanChest=async id=>{try{await api(`/api/chests/${id}/scan`,{method:"POST"});toast("Chest scan queued");loadTasks();}catch(e){toast(e.message);}};
window.removeChest=async id=>{if(!confirm("Remove this chest registration?"))return;try{await api(`/api/chests/${id}`,{method:"DELETE"});refresh();}catch(e){toast(e.message);}};
window.toggleIgnoreChest=(id,ignored)=>{
 if(ignored&&!confirm('Restore automatic role based on chest name? Use the role selector instead to choose a specific role.'))return;
 return window.setChestRole(id,ignored?'auto':'ignore');
};
window.setChestRole=async (id,role)=>{
  document.activeElement?.blur();
  try{
    const updated=await api(`/api/chests/${id}`,{method:"PATCH",body:JSON.stringify({role})});
    toast(`${updated.detected_name || updated.name} assigned as ${updated.role.replace("dropoff","Drop-Off").replace("bringto","Bring-To")}${updated.role_manual ? "" : " (automatic)"}`);
    refresh();
  }catch(e){toast(e.message);loadChests().catch(console.error);}
};
$("chest-form").addEventListener("submit",async e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.target));["x","y","z"].forEach(k=>data[k]=Number(data[k]));try{await api("/api/chests",{method:"POST",body:JSON.stringify(data)});e.target.reset();toast("Chest registered");refresh();}catch(err){toast(err.message);}});
$("scan-all").addEventListener("click",async()=>{
  const radius=Number($("scan-radius").value);
  $("scan-all").disabled=true;
  try{
    const result=await api("/api/discover-scan",{method:"POST",body:JSON.stringify({radius})});
    toast(result.message || "Base discovery queued");
    consoleLine(result.message || "Base discovery queued.","success");
    consoleLine("The bot will physically walk the search grid, discover containers in the selected horizontal radius, then visit and inventory each one.","system");
    loadTasks();
  }catch(e){toast(e.message);consoleLine(e.message,"error");}finally{$("scan-all").disabled=false;}
});
let searchTimer;$("search").addEventListener("input",()=>{itemsPage=1;clearTimeout(searchTimer);searchTimer=setTimeout(()=>loadItems().catch(console.error),200);});
$("bot-start").addEventListener("click",()=>controlBot("start"));
$("bot-stop").addEventListener("click",()=>controlBot("stop"));
$("command-form").addEventListener("submit",e=>{
  e.preventDefault();
  const input=$("command-input");
  const command=input.value.trim();
  if(!command)return;
  input.value="";
  rememberCommand(command);
  sendBotCommand(command);
});
document.querySelectorAll("[data-command]").forEach(button=>button.addEventListener("click",()=>sendBotCommand(button.dataset.command)));
const commandHistory = [];
let commandHistoryIndex = 0;
function rememberCommand(command) {
  if (commandHistory[commandHistory.length - 1] !== command) commandHistory.push(command);
  if (commandHistory.length > 100) commandHistory.shift();
  commandHistoryIndex = commandHistory.length;
}
$("command-input").addEventListener("keydown", event => {
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    event.preventDefault();
    if (!commandHistory.length) return;
    commandHistoryIndex = event.key === "ArrowUp"
      ? Math.max(0, commandHistoryIndex - 1)
      : Math.min(commandHistory.length, commandHistoryIndex + 1);
    $("command-input").value = commandHistory[commandHistoryIndex] || "";
  }
});
$("clear-chat").addEventListener("click", async () => {
  try {
    await api(botBase()+"/chat", {method:"DELETE"});
    $("command-output").replaceChildren();
    consoleLine("Chat history cleared. New server messages will appear here.", "system");
  } catch (e) { toast(e.message); }
});
socket.on("status",data=>{if(!TorikStorages.mine(data))return;const b=data.bot;if(workspaceBot&&workspaceBot.id===b.id){$("connection").textContent=`● ${b.status}`;$("connection").className="pill "+(b.status==="online"?"online":"offline");}if(b.position)$("position").textContent=`${b.position.x.toFixed(1)}, ${b.position.y.toFixed(1)}, ${b.position.z.toFixed(1)}`;$("unique").textContent=(data.totals?.unique_items??0).toLocaleString();$("total").textContent=(data.totals?.total_items??0).toLocaleString();updateBotControls(b);});
// rc.64: a burst of task updates (or 20 bots' states every second) redrew the page and asked
// the server again for every single event. Now they are gathered and handled together.
const torikLater=(fn,ms)=>{let t=null;return()=>{if(!t)t=setTimeout(()=>{t=null;fn();},ms);};};
const tasksSoon=torikLater(()=>loadTasks().catch(console.error),400);
const finishedSoon=torikLater(()=>{if(document.hidden){staleWhileHidden=true;return;}loadItems().catch(console.error);loadChests().catch(console.error);loadStatus().catch(console.error);},1500);
let staleWhileHidden=false;
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&staleWhileHidden){staleWhileHidden=false;finishedSoon();}});
const botsSoon=torikLater(()=>{renderBots();if(currentPage==='home')renderHome();},500);
socket.on("task", task=>{
  if(!TorikStorages.mine(task))return;
  ++tasksRequest;
  if(scanTypes.has(task.type)&&(task.status==='running'||task.id===liveScan?.id)){liveScan={...task};renderScan(liveScan);}
  tasksSoon();
  if (task.status === "completed" || task.status === "failed" || task.status === "cancelled") finishedSoon();
});
let logRefreshTimer;socket.on("log",()=>{if(!logRefreshTimer)logRefreshTimer=setTimeout(()=>{logRefreshTimer=null;loadLogs().catch(console.error);},500);});
// Chat for the bot picked in Bot Control (any bot, not only the storage bot).
socket.on("bot-chat", ({botId, entry}) => { if (botId === selectedBotId) renderChatEntry(entry); });
socket.on("bot-chat-cleared", ({botId}) => { if (botId === selectedBotId) $("command-output").replaceChildren(); });
socket.on("bot-state", state => { const b=botsState.bots.find(x=>x.id===state.id); if(b){b.state=state;botsSoon();} if(state.id===selectedBotId)updateBotControls(state); if(workspaceBot&&state.id===workspaceBot.id){$('connection').textContent=`● ${state.status}`;$('connection').className='pill '+(state.status==='online'?'online':'offline');} });
socket.on("bots-changed", () => loadBots().catch(console.error));
socket.on("connect",()=>{loadTasks().catch(console.error);loadBots().then(loadSelectedChat).catch(console.error);});
refresh(); setInterval(()=>{if(!document.hidden)loadStatus().catch(()=>{});},5000);setInterval(()=>{if(!document.hidden)loadTasks().catch(()=>{});},3000);
let chestRefreshTimer = null;
socket.on("log", entry=>{if ((entry?.message?.startsWith("Scanned ")||entry?.message?.startsWith("Chest sweep ")) && !chestRefreshTimer) chestRefreshTimer=setTimeout(()=>{chestRefreshTimer=null;loadChests().catch(console.error);loadItems().catch(console.error);},3000);});
window.cancelTask=async id=>{if(liveScan?.id===id){liveScan={...liveScan,cancel_requested:true};renderScan(liveScan);}try{const r=await api(`/api/tasks/${id}`,{method:"DELETE"});toast(r.message);await loadTasks();await loadStatus();}catch(e){toast(e.message);}};
$('resume-dropoffs').onclick=async()=>{try{await api('/api/dropoff/resume',{method:'POST'});toast('Automatic sorting and checks resumed');loadStatus();}catch(e){toast(e.message);}};

async function testMovement(direction){try{const r=await api(botBase()+'/movement-test',{method:'POST',body:JSON.stringify({direction})});$('movement-test-result').textContent=JSON.stringify(r,null,2);}catch(e){toast(e.message);}}

async function loadFoodSettings(){
 if(!pluginOn('storage'))return;
 const {settings:s}=await api('/api/settings/food');
 $('food-enabled').checked=s.enabled;
 $('food-threshold').value=s.threshold;
 $('food-exclusions').value=s.exclusions.join('\n');
 $('food-use-storage').checked=s.useStorage;
}
$('food-settings').addEventListener('submit',async e=>{
 e.preventDefault();
 try{
  await api('/api/settings/food',{method:'PUT',body:JSON.stringify({enabled:$('food-enabled').checked,threshold:Number($('food-threshold').value),exclusions:$('food-exclusions').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean),useStorage:$('food-use-storage').checked})});
  await loadFoodSettings();toast('Food settings saved');
 }catch(e){toast(e.message);}
});
loadFoodSettings().catch(e=>toast(e.message));

// The storage helper whose workspace is open (its own transfer journal), else null.
function helperWorkspace(){const b=workspaceBot&&botsState.bots.find(x=>x.id===workspaceBot.id);return b?.storageHelper?b.id:null;}
const recoveryQuery=()=>{const h=helperWorkspace();return h?`?bot=${h}`:'';};
$('view-recovery').onclick=async()=>{try{const r=await api('/api/recovery'+recoveryQuery());let j;try{j=JSON.parse(r.hold);}catch{j=r.hold;}const chests=await api('/api/chests');const relevant=typeof j==='object'&&j?chests.filter(c=>[j.source,j.destination,...(j.affected||[])].includes(c.id)):[];$('recovery-details').hidden=false;$('recovery-details').textContent=JSON.stringify({hold:j,chests:relevant},null,2);}catch(e){toast(e.message);}};
$('clear-recovery').onclick=async()=>{if(!confirm('Confirm ONLY after inspecting and reconciling the physical bot inventory and affected containers. This does not recover items automatically. Rescan affected chests afterward.'))return;try{await api('/api/recovery/clear'+recoveryQuery(),{method:'POST',body:JSON.stringify({confirmed:true})});toast('Hold cleared. Automatic checks paused. Rescan affected chests before resuming.');$('recovery-details').hidden=true;refresh();}catch(e){toast(e.message);}};

$('empty-bot-inventory').onclick=async()=>{try{const t=await api('/api/inventory/empty',{method:'POST'});toast(`Queued inventory emptying #${t.id}`);loadTasks();}catch(e){toast(e.message);}};

$('storage-start').onclick=()=>controlBot('start');$('storage-stop').onclick=()=>controlBot('stop');
$('storage-sort').onclick=()=>sortDropoff();$('storage-empty').onclick=()=>$('empty-bot-inventory').click();
$('storage-rescan').onclick=()=>$('scan-registered').click();$('storage-resume').onclick=()=>$('resume-dropoffs').click();
async function cancelAllTasks(){try{const r=await api('/api/tasks/cancel-all',{method:'POST'});toast(r.message);await loadTasks();await loadStatus();}catch(e){toast(e.message);}}
$('cancel-all-tasks').onclick=cancelAllTasks;$('storage-cancel-all').onclick=cancelAllTasks;
async function recoverSorting(){try{const t=await api('/api/recovery/auto'+recoveryQuery(),{method:'POST'});toast(`Queued sorting recovery #${t.id}`);await loadTasks();await loadStatus();}catch(e){toast(e.message);}}
$('auto-recovery').onclick=recoverSorting;$('storage-recovery').onclick=recoverSorting;

$('bot-add-auth').addEventListener('change',e=>{$('bot-add-password-label').hidden=e.target.value!=='offline';});
