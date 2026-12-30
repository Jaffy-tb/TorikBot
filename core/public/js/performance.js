// The Performance page (core rc.148): which bots and plugins use the processor, when TorikBot stood still, and
// how the computer is doing. Numbers: core/src/system/load, GET /api/system/load.
// Loaded after app.js, whose helpers ($, api, esc) it uses.
(()=>{
 const body=$('pf-body'),pick=$('pf-minutes'),open=new Set();
 const TOP=10;
 let timer=null,shown=false,asked=0,every=false;
 const pct=s=>s>=.095?`${Math.round(s*100)}%`:s>=.001?`${(s*100).toFixed(1)}%`:s>0?'<0.1%':'0%';
 const secs=ms=>ms>=1000?`${(ms/1000).toFixed(1)} s`:`${Math.round(ms)} ms`,gb=mb=>mb>=1024?`${(mb/1024).toFixed(1)} GB`:`${mb} MB`;
 const clock=(t,s)=>new Date(t).toLocaleTimeString([],{hour:'numeric',minute:'2-digit',...(s?{second:'2-digit'}:{})});
 const when=t=>Date.now()-t>20*3600000?new Date(t).toLocaleString([],{weekday:'short',hour:'numeric',minute:'2-digit'}):clock(t,true);
 const WORD={bad:'Problem',warn:'Watch',good:'Fine',info:'Note'};
 const meter=(s,most)=>`<span class="pf-meter" aria-hidden="true"><i style="width:${Math.max(0,Math.min(100,s/(most||1)*100)).toFixed(1)}%"></i></span>`;
 const plain=(name,s,most,note='')=>`<div class="pf-plain"><b>${esc(name)}</b>${meter(s,most)}<span class="num">${pct(s)}</span><small class="muted">${esc(note)}</small></div>`;
 const label=p=>p.kind==='plugin'?`${p.title} plugin`:p.title;
 function bot(b,most,key){
  const first=b.parts[0];
  return `<details class="pf-row" data-key="${esc(key)}" ${open.has(key)?'open':''}><summary><b>${esc(b.name)}</b>${meter(b.share,most)}<span class="num">${pct(b.share)}</span><small class="muted">${first?`Mostly ${esc(first.kind==='plugin'?`the ${first.title} plugin`:first.title.charAt(0).toLowerCase()+first.title.slice(1))}`:''}${b.online?'':' (offline now)'}</small></summary>
   <div class="pf-inner">${b.parts.filter(p=>p.share>=.0005).map(p=>plain(label(p),p.share,most,p.why)).join('')||'<p class="muted">Next to nothing.</p>'}${first?.help?`<p class="muted">${esc(first.help)}</p>`:''}</div></details>`;
 }
 function tiles(r,main){
  const tile=(t,v,s)=>`<div class="stat"><span>${t}</span><strong>${v}</strong><small>${s}</small></div>`,m=r.machine.memory,c=r.machine.cores,out=[];
  out.push(tile(main?'TorikBot is busy':'This group is busy',pct(r.busy),'of the time; at 100% every bot is late'));
  out.push(tile('Longest wait',secs(r.late),'time in which no bot could react'));
  if(main){
   if(c)out.push(tile('Computer\'s processor',pct(c.reduce((a,b)=>a+b,0)/c.length),`${c.length} core${c.length>1?'s':''}, all programs together`));
   out.push(tile('TorikBot\'s memory',gb(r.memory.rssMb),m?`${gb(m.freeMb)} of ${gb(m.limitMb||m.totalMb)} free on this computer`:''));
   if(r.disk)out.push(tile('Free disk space',gb(r.disk.freeMb),`of ${gb(r.disk.totalMb)}`));
  }
  return `<div class="pf-tiles">${out.join('')}</div>`;
 }
 // One line: how busy TorikBot was. The rest of what is known about a moment shows when pointing at it.
 function chart(r,i){
  const l=r.line;if(l.length<2)return '<p class="muted">The line starts after a few seconds.</p>';
  const W=1000,H=130,x=k=>k/(l.length-1)*W,y=v=>H-Math.min(1,v)*(H-10);
  return `<div class="pf-chart" data-chart="${i}"><svg viewBox="0 0 ${W} 150" preserveAspectRatio="none" role="img" aria-label="How busy TorikBot was, ${pct(l[0].busy)} at first and ${pct(l.at(-1).busy)} at the end">
   ${[0,.5,1].map(v=>`<line x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="var(--border)" vector-effect="non-scaling-stroke"/>`).join('')}
   <polyline fill="none" stroke="var(--accent-2)" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${l.map((p,k)=>`${x(k).toFixed(1)},${y(p.busy).toFixed(1)}`).join(' ')}"/>
   <line data-cross y1="0" y2="${H}" stroke="var(--muted)" vector-effect="non-scaling-stroke" visibility="hidden"/></svg>
   <div style="display:flex;justify-content:space-between" class="muted"><small>${clock(l[0].at,r.minutes===1)}</small><small>lines at 0, 50 and 100%</small><small>${clock(l.at(-1).at,r.minutes===1)}</small></div><div class="pf-tip" hidden></div></div>`;
 }
 function one(r,i,all){
  const main=!r.name,most=Math.max(.05,...all.filter(t=>!t.silent).flatMap(t=>[...t.bots.map(b=>b.share),...t.plugins.map(p=>p.share)]));
  if(r.silent)return `<h3>${esc(r.name)}</h3><p class="muted">This group of bots doesn't answer right now.</p>`;
  const rest=[...r.shared.map(p=>[label(p),p.share,p.kind==='plugin'?'Work that is not for one single bot':p.why]),['Everything else',r.other,'Work that can\'t be put down to anyone']].filter(p=>p[1]>=.0005).sort((a,b)=>b[1]-a[1]);
  const stops=r.freezes.slice().sort((a,b)=>b.ms-a.ms).slice(0,10);
  return `${main?'':`<h3>${esc(r.name)}</h3>`}<ul class="pf-says">${r.findings.map(f=>`<li class="${f.level}"><b>${WORD[f.level]}</b><span>${esc(f.text)}</span></li>`).join('')}</ul>${tiles(r,main)}
   <h3>Bots</h3><p class="muted">Share of one processor core. ${all.length>1?'Each group of bots has a core of its own.':'All bots share one core.'} Open a bot to see what it is busy with.</p>${r.bots.slice(0,every?undefined:TOP).map(b=>bot(b,most,`${r.name||''}:${b.id}`)).join('')}${r.bots.length>TOP?`<p><button type="button" class="action" data-every>${every?`Show only the first ${TOP}`:`Show all ${r.bots.length} bots`}</button></p>`:''}${r.bots.length?'':'<p class="muted">No bot has done anything in this time.</p>'}
   <h3>Plugins, over all bots</h3>${r.plugins.filter(p=>p.share>=.0005).map(p=>plain(p.title,p.share,most)).join('')||'<p class="muted">Next to nothing.</p>'}
   ${rest.length?`<h3>Not for one bot</h3>${rest.map(p=>plain(...[p[0],p[1],most,p[2]])).join('')}`:''}
   <h3>When everything stood still</h3>${stops.length?`<p class="muted">${r.freezes.length} time${r.freezes.length>1?'s':''} for a quarter of a second or longer${r.freezes.length>10?'; the 10 longest':''}. Several a minute feel like lag.</p><div class="table-wrap"><table><thead><tr><th>When</th><th>How long</th><th>Busy with</th></tr></thead><tbody>${stops.map(f=>`<tr><td>${when(f.at)}</td><td>${secs(f.ms)}</td><td>${esc(f.by||'many small things')}</td></tr>`).join('')}</tbody></table></div>`:'<p class="muted">Not once for longer than a quarter of a second.</p>'}
   <h3>How busy ${main?'TorikBot':'this group'} was</h3>${chart(r,i)}
   ${main&&r.machine.cores?`<h3>This computer's processor</h3><p class="muted">${esc(data.processor||'')}</p><div class="pf-cores">${r.machine.cores.map((c,k)=>`<div><span>Core ${k+1} <b>${pct(c)}</b></span>${meter(c)}</div>`).join('')}</div>`:''}`;
 }
 let data=null;
 function draw(){
  if(!data)return;
  if(getSelection()?.toString()&&body.contains(getSelection().anchorNode))return;   // somebody is copying
  const focus=document.activeElement?.closest?.('.pf-row')?.dataset.key,ago=data.threads[0].covers,want=data.minutes*60000;
  body.innerHTML=(ago<want*.9?`<p class="muted">${ago<1000?'Measuring just started; the first numbers come in a few seconds.':`Covers ${ago<90000?`${Math.round(ago/1000)} seconds`:ago<5400000?`${Math.round(ago/60000)} minutes`:`${Math.round(ago/3600000)} hours`} so far: the numbers start again when TorikBot restarts.`}</p>`:'')+data.threads.map(one).join('');
  if(focus)[...body.querySelectorAll('.pf-row')].find(d=>d.dataset.key===focus)?.querySelector('summary').focus({preventScroll:true});
 }
 body.addEventListener('toggle',e=>{const k=e.target.dataset?.key;if(k===undefined)return;e.target.open?open.add(k):open.delete(k);},true);
 body.addEventListener('click',e=>{if(e.target.closest('[data-every]')){every=!every;draw();}});
 body.addEventListener('pointermove',e=>{
  const box=e.target.closest('.pf-chart');if(!box)return;
  const l=data.threads[box.dataset.chart].line,r=box.getBoundingClientRect(),k=Math.round(Math.max(0,Math.min(1,(e.clientX-r.left)/r.width))*(l.length-1)),p=l[k],tip=box.querySelector('.pf-tip'),cross=box.querySelector('[data-cross]'),at=k/(l.length-1);
  cross.setAttribute('x1',at*1000);cross.setAttribute('x2',at*1000);cross.setAttribute('visibility','visible');
  tip.hidden=false;tip.innerHTML=`<b>${pct(p.busy)} busy</b> at ${clock(p.at,data.minutes===1)}<br>Longest wait ${secs(p.late)}${p.machine===null?'':`<br>Computer ${pct(p.machine)}`}<br>Memory ${gb(p.rssMb)}`;
  tip.style.left=at<.5?`calc(${at*100}% + 12px)`:'auto';tip.style.right=at<.5?'auto':`calc(${(1-at)*100}% + 12px)`;
 });
 body.addEventListener('pointerout',e=>{const box=e.target.closest('.pf-chart');if(!box||box.contains(e.relatedTarget))return;box.querySelector('.pf-tip').hidden=true;box.querySelector('[data-cross]').setAttribute('visibility','hidden');});
 async function look(){
  clearTimeout(timer);const mine=++asked;
  if(!document.hidden)try{const d=await api(`/api/system/load?minutes=${pick.value}`);if(mine!==asked||!shown)return;data=d;if(!body.querySelector('.pf-tip:not([hidden])'))draw();}catch(e){if(mine===asked&&!data)body.innerHTML=`<p class="muted">${esc(e.message)}</p>`;}
  if(shown&&mine===asked)timer=setTimeout(look,pick.value==='1'?5000:30000);
 }
 pick.onchange=look;
 window.TorikPerformance={show(){shown=true;look();},hide(){shown=false;clearTimeout(timer);}};
 if(currentPage==='performance')window.TorikPerformance.show();
})();
