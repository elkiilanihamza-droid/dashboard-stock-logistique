
(function(){
'use strict';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm=x=>String(x??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().replace(/\s+/g,' ');
const num=x=>{if(x==null||String(x).trim()==='')return null;let n=Number(String(x).replace(',','.'));return Number.isFinite(n)&&n>=0?n:null};
const fmt=x=>x==null?'Non disponible':Number(x).toLocaleString('fr-FR',{maximumFractionDigits:2});
const date=x=>{if(typeof x==='number'){let d=XLSX.SSF.parse_date_code(x);return d?`${d.y}-${String(d.m).padStart(2,'0')}-${String(d.d).padStart(2,'0')}`:''}let s=String(x??'').trim(),m=s.match(/^(\d{4})-(\d\d)-(\d\d)/);if(m)return m[0];m=s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);return m?`${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`:''};
const hour=x=>{if(typeof x==='number'&&x>=0&&x<1)return x*24;let m=String(x??'').match(/^(\d{1,2}):(\d\d)(?::(\d\d))?$/);return m&&+m[1]<24&&+m[2]<60?+m[1]+ +m[2]/60+(+m[3]||0)/3600:null};
const sum=(rs,k)=>{let a=rs.map(r=>r[k]).filter(v=>v!=null);return a.length?a.reduce((s,v)=>s+v,0):null};
const rate=(rs)=>{let a=rs.filter(r=>r.qty!=null&&r.redo!=null),q=sum(a,'qty');return q>0?sum(a,'redo')/q*100:null};
const débit=rs=>{let a=rs.filter(r=>r.qty!=null&&r.hours>0);return a.length?sum(a,'qty')/sum(a,'hours'):null};
function parse(w,type){
 let sheet=w.Sheets[w.SheetNames[0]], arr=XLSX.utils.sheet_to_json(sheet,{header:1,raw:true,defval:null});
 let h=(arr.shift()||[]).map(norm), idx=(n,occ=0)=>{let hits=h.map((v,i)=>v===norm(n)?i:-1).filter(i=>i>=0);return hits[occ]??-1};
 let rec=type==='REC', required=rec?['Quantité réc','Quantité Pal refaite']:['PLT'];if(required.some(n=>idx(n)<0)||idx('Date')<0)throw Error('En-têtes non reconnus pour '+type);
 let columns={date:idx('Date')>=0,qty:idx(rec?'Quantité réc':'PLT')>=0,redo:rec&&idx('Quantité Pal refaite')>=0,quai:idx('QUAI')>=0,shift:rec?idx('SHIFT',1)>=0:(idx('Shift de Chargement')>=0||idx('Shift de Préparation')>=0)};
 let rows=arr.filter(r=>r.some(v=>v!=null&&v!=='')).map(r=>{
 const g=(n,i=0)=>r[idx(n,i)]??null, t=n=>String(g(n)??'').trim();
 let start=hour(g('Heure Entrée Quai')),end=hour(g('Heure Sortie Quai'));
 let hours=start!=null&&end!=null&&end>start?end-start:null;
 return {date:date(g('Date')),bon:t('N° de bon'),partner:rec?t('Fournisseur'):t('Ville'),brand:rec?t('Brand'):'',quai:t('QUAI'),qty:num(g(rec?'Quantité réc':'PLT')),redo:rec?num(g('Quantité Pal refaite')):null,status:t(rec?'État de réception':'Etat'),unload:rec?t('Etat déchargement'):'',put:rec?t('Etat de rangement'):'',shift:rec?String(g('SHIFT',1)??''):t('Shift de Chargement'),shiftUnload:rec?String(g('SHIFT',0)??''):'',shiftPut:rec?String(g('SHIFT',2)??''):'',shiftPrep:rec?'':t('Shift de Préparation'),comment:t('Commentaire'),hours};
 });
 rows.columns=columns;
 return rows;
}
let imports=[], loaded=false, tab='REC', draft=null, period='day', from='',to='',partner='',shift='',status='',charts=[],pendingCharts=[];
const card=(n,v)=>`<div class="card"><small>${esc(n)}</small><h2>${esc(v)}</h2></div>`;
const destroyCharts=()=>{charts.forEach(c=>c.destroy());charts=[];pendingCharts=[]};
const groupDate=d=>{if(!d)return'';if(period==='month')return d.slice(0,7);if(period==='week'){let x=new Date(d+'T12:00:00Z');if(isNaN(x))return'';x.setUTCDate(x.getUTCDate()-(x.getUTCDay()+6)%7);return x.toISOString().slice(0,10)}return d};
const columnAvailable=(type,key)=>{let files=imports.filter(x=>x.type===type);return files.length>0&&files.every(x=>x.columns?x.columns[key]===true:x.rows.some(r=>key==='date'?!!r.date:key==='qty'?r.qty!=null:key==='redo'?r.redo!=null:key==='quai'?!!r.quai:!!r.shift))};
function makeChart(id,labels,datasets,options){pendingCharts.push({id,labels,datasets,options})}
function mountCharts(){
 if(!window.Chart)return;
 pendingCharts.forEach(c=>{
  let el=document.getElementById(c.id);if(!el)return;
  let cfg={type:'bar',data:{labels:c.labels,datasets:c.datasets},options:Object.assign({responsive:true,maintainAspectRatio:false,plugins:{legend:{position:'bottom'}},scales:{y:{beginAtZero:true}}},c.options||{})};
  if(window.ChartAnalytics)cfg=window.ChartAnalytics.enhanceConfig(cfg);
  charts.push(new Chart(el,cfg));
 });pendingCharts=[];
}
function chartsMarkup(rows,rec){
 destroyCharts();
 let missing=[], blocks=[], add=(key,title)=>blocks.push(`<div class="card chart-card"><h3>${esc(title)}</h3><div class="chart-wrap"><canvas id="${key}"></canvas></div></div>`);
 const type=tab, other=rec?'EXP':'REC';
 const withDate=columnAvailable(type,'date'),withQty=columnAvailable(type,'qty');
 const daily={};rows.filter(r=>r.date).forEach(r=>{let d=groupDate(r.date);(daily[d]??=[]).push(r)});
 if(withDate&&withQty){add('lkQtyDay',`Palettes ${rec?'réceptionnées':'expédiées'} par ${period==='day'?'jour':period==='week'?'semaine':'mois'}`);let labels=Object.keys(daily).sort();makeChart('lkQtyDay',labels,[{label:rec?'Palettes réceptionnées':'Palettes expédiées',data:labels.map(d=>sum(daily[d],'qty')),backgroundColor:'#2f7dd1'}])}
 else missing.push(`Palettes ${rec?'réceptionnées':'expédiées'} par jour (colonne Date ou ${rec?'Quantité réc':'PLT'} absente)`);
 if(withDate){add('lkOpsDay',`Nombre de ${rec?'réceptions':'expéditions'} par ${period==='day'?'jour':period==='week'?'semaine':'mois'}`);let labels=Object.keys(daily).sort();makeChart('lkOpsDay',labels,[{label:rec?'Réceptions':'Expéditions',data:labels.map(d=>daily[d].length),backgroundColor:'#1f9d6b'}])}
 else missing.push(`Nombre de ${rec?'réceptions':'expéditions'} par jour (colonne Date absente)`);
 if(rec){
  if(withDate&&columnAvailable(type,'redo')&&withQty){
   add('lkRedoDay','Palettes reconditionnées et taux de reconditionnement');
   let labels=Object.keys(daily).sort(), redo=labels.map(d=>sum(daily[d],'redo')), rates=labels.map(d=>rate(daily[d]));
   makeChart('lkRedoDay',labels,[{label:'Palettes reconditionnées',data:redo,backgroundColor:'#e8a317',yAxisID:'y'},{label:'Taux (%)',type:'line',data:rates,borderColor:'#d2576b',backgroundColor:'#d2576b',yAxisID:'y1'}],{scales:{y:{beginAtZero:true,position:'left'},y1:{beginAtZero:true,position:'right',grid:{drawOnChartArea:false},ticks:{callback:v=>v+' %'}}}});
  } else missing.push('Reconditionnement et taux (colonnes Quantité réc et Quantité Pal refaite requises)');
 }
 if(withQty&&columnAvailable(type,'shift')){
  let groups=[...new Set(rows.map(r=>r.shift).filter(Boolean))].sort();
  if(groups.length){add('lkByShift',`${rec?'Palettes réceptionnées':'Palettes expédiées'} par shift`);makeChart('lkByShift',groups,[{label:rec?'Palettes réceptionnées':'Palettes expédiées',data:groups.map(g=>sum(rows.filter(r=>r.shift===g),'qty')),backgroundColor:'#7b61d1'}])}
 } else missing.push('Répartition des palettes par shift (colonne shift ou quantité absente)');
 if(withQty&&columnAvailable(type,'quai')){
  let groups=[...new Set(rows.map(r=>r.quai).filter(Boolean))].sort();
  if(groups.length){add('lkByDock',`${rec?'Palettes réceptionnées':'Palettes expédiées'} par quai`);makeChart('lkByDock',groups,[{label:rec?'Palettes réceptionnées':'Palettes expédiées',data:groups.map(g=>sum(rows.filter(r=>r.quai===g),'qty')),backgroundColor:'#3fb5c4'}])}
 } else missing.push('Répartition des palettes par quai (colonne QUAI ou quantité absente)');
 let compare=(kind)=>imports.filter(x=>x.type===kind).flatMap(x=>x.rows).filter(r=>(!from||r.date>=from)&&(!to||r.date&&r.date<=to)&&(!shift||r.shift===shift));
 if(withDate&&withQty&&columnAvailable(other,'date')&&columnAvailable(other,'qty')){
  add('lkCompare','Palettes réceptionnées vs palettes expédiées');
  let sides=[compare('REC'),compare('EXP')], labels=[...new Set(sides.flatMap(rs=>rs.filter(r=>r.date).map(r=>groupDate(r.date))))].sort();
  makeChart('lkCompare',labels,[{label:'Palettes réceptionnées',data:labels.map(d=>sum(sides[0].filter(r=>groupDate(r.date)===d),'qty')),backgroundColor:'#1f9d6b'},{label:'Palettes expédiées',data:labels.map(d=>sum(sides[1].filter(r=>groupDate(r.date)===d),'qty')),backgroundColor:'#2f7dd1'}]);
 } else missing.push('Comparaison REC/EXP (colonnes Date et quantité requises dans les deux types)');
 return `<div class="grid cols2">${blocks.join('')}</div>${missing.length?`<div class="note info">Graphiques indisponibles faute de colonnes/données : ${missing.map(esc).join(' ; ')}.</div>`:''}`;
}
function render(v){
 const store=window.LogiStore;
 if(!store){v.innerHTML='<div class="card">Connexion requise.</div>';return}
 v.innerHTML='<div class="card">Chargement des imports…</div>';
 if(!loaded){store.list().then(x=>{imports=x;loaded=true;if(v.isConnected&&location.hash==='#logistique')draw(v)}).catch(e=>{v.textContent='Erreur de chargement : '+e.message});}else draw(v);
}
function draw(v){
 destroyCharts();
 const store=window.LogiStore, rec=tab==='REC', data=imports.filter(x=>x.type===tab).flatMap(x=>x.rows);
 let rows=data.filter(r=>(!from||r.date>=from)&&(!to||r.date&&r.date<=to)&&(!partner||r.partner===partner)&&(!shift||r.shift===shift)&&(!status||r.status===status));
 let opts=(a,sel)=>'<option value="">Tous</option>'+[...new Set(a.filter(Boolean))].sort().map(x=>`<option ${x===sel?'selected':''} value="${esc(x)}">${esc(x)}</option>`).join('');
 let grouped={};rows.forEach(r=>{let d=r.date;if(!d)return;if(period==='month')d=d.slice(0,7);if(period==='week'){let x=new Date(d+'T12:00:00Z');if(isNaN(x))return;x.setUTCDate(x.getUTCDate()-(x.getUTCDay()+6)%7);d=x.toISOString().slice(0,10)}(grouped[d]??=[]).push(r)});
 let valid=rows.filter(r=>r.qty!=null).length, comparable=rows.filter(r=>r.qty!=null&&r.redo!=null).length;
 let shifts=['1','2','3','',...[...new Set(rows.map(r=>String(r.shift??'')).filter(s=>s&&!['1','2','3'].includes(s)))].sort()];
 let shiftRows=shifts.map(s=>rows.filter(r=>String(r.shift??'')===s)),shiftOps=window.ChartAnalytics.percentages(shiftRows.map(rs=>rs.length)),shiftQty=window.ChartAnalytics.percentages(shiftRows.map(rs=>sum(rs,'qty')));
 const share=n=>n==null?'—':n.toFixed(1).replace('.',',')+' %';
 let table=(rs)=>`<div style="overflow:auto"><table><thead><tr>${['Date','Bon',rec?'Fournisseur':'Ville','Quai','Shift','Palettes',...(rec?['Refaites','Taux']:[]),'Statut','Commentaire'].map(x=>'<th>'+x+'</th>').join('')}</tr></thead><tbody>${rs.map(r=>`<tr>${[r.date,r.bon,r.partner,r.quai,r.shift,fmt(r.qty),...(rec?[fmt(r.redo),r.qty>0&&r.redo!=null?fmt(r.redo/r.qty*100)+' %':'—']:[]),r.status,r.comment].map(x=>'<td>'+esc(x||'—')+'</td>').join('')}</tr>`).join('')}</tbody></table></div>`;
 v.innerHTML=`<div class="tabs"><button id="lr" class="${rec?'active':''}">Réceptions</button><button id="le" class="${!rec?'active':''}">Expéditions</button></div>
 <div class="card"><h2>Import ${tab}</h2>${store.canImport?'<input type="file" id="lf" accept=".xlsx,.xls,.csv"><div id="preview"></div>':'Import indisponible pour ce compte.'}</div>
 <div class="card"><h2>Filtres</h2><div style="display:flex;gap:10px;flex-wrap:wrap"><label>Du <input type="date" id="lfrom" value="${esc(from)}"></label><label>Au <input type="date" id="lto" value="${esc(to)}"></label><select id="lp">${opts(data.map(r=>r.partner),partner)}</select><select id="ls">${opts(data.map(r=>r.shift),shift)}</select><select id="lst">${opts(data.map(r=>r.status),status)}</select><button id="resetl">Réinitialiser</button></div></div>
 <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:12px">${card('Opérations',rows.length)}${card(rec?'Palettes déchargées':'Palettes chargées',fmt(sum(rows,'qty')))}${card('Palettes / heure au quai',fmt(débit(rows)))}${rec?card('Palettes refaites',fmt(sum(rows,'redo')))+card('Taux de reprise',rate(rows)==null?'Non disponible':fmt(rate(rows))+' %'):''}</div>
 <div class="card"><small>Quantités disponibles : ${valid}/${rows.length}. Débit calculé sur les durées valides le même jour ; inclut l’attente. ${rec?'Taux sur '+comparable+' lignes comparables. Une palette peut avoir plusieurs interventions.':''}</small></div>
 <div class="card"><h2>Graphiques KPI logistiques</h2>${chartsMarkup(rows,rec)}</div>
 <div class="card"><h2>Évolution</h2><select id="lperiod">${[['day','Jour'],['week','Semaine'],['month','Mois']].map(([k,n])=>`<option value="${k}" ${period===k?'selected':''}>${n}</option>`).join('')}</select><div style="overflow:auto"><table><thead><tr><th>Période</th><th>Opérations</th><th>Palettes</th>${rec?'<th>Refaites</th><th>Taux</th>':''}</tr></thead><tbody>${Object.entries(grouped).sort().map(([d,rs])=>`<tr><td>${d}</td><td>${rs.length}</td><td>${fmt(sum(rs,'qty'))}</td>${rec?`<td>${fmt(sum(rs,'redo'))}</td><td>${rate(rs)==null?'—':fmt(rate(rs))+' %'}</td>`:''}</tr>`).join('')}</tbody></table></div></div>
 <div class="card"><h2>Comparaison des shifts</h2>${shifts.map((s,i)=>{let rs=shiftRows[i];return `<p>Shift ${esc(s||'non renseigné')} : ${rs.length} opérations (${share(shiftOps[i])}) · ${fmt(sum(rs,'qty'))} palettes (${share(shiftQty[i])}) · ${fmt(débit(rs))} pal/h</p>`}).join('')}</div>
 <div class="card"><h2>Détail des opérations</h2><button id="lexport">Exporter CSV</button> <button id="lprint">Imprimer</button>${rows.length?table(rows):'<p>Aucune donnée pour cette période.</p>'}</div>
 <div class="card"><h2>Historique des imports</h2>${imports.filter(x=>x.type===tab).map(x=>`<p>${esc(x.name)} · ${esc(x.at)} · ${x.rows.length} lignes${x.author?' · '+esc(x.author):''}</p>`).join('')||'Aucun import'}</div>`;
 mountCharts();
 const el=id=>v.querySelector('#'+id);
 const redraw=()=>draw(v);
 el('lr').onclick=()=>{tab='REC';partner=shift=status='';draft=null;redraw()};el('le').onclick=()=>{tab='EXP';partner=shift=status='';draft=null;redraw()};
 for(let [id,fn] of [['lfrom',x=>from=x],['lto',x=>to=x],['lp',x=>partner=x],['ls',x=>shift=x],['lst',x=>status=x],['lperiod',x=>period=x]])el(id).onchange=e=>{fn(e.target.value);redraw()};
 el('resetl').onclick=()=>{from=to=partner=shift=status='';redraw()};
 el('lprint').onclick=()=>window.print();
 el('lexport').onclick=()=>{let fields=['date','bon','partner','brand','quai','shift','shiftUnload','shiftPut','shiftPrep','qty','redo','hours','status','unload','put','comment'];let csvCell=x=>{let s=String(x??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'};let csv=[fields.join(';'),...rows.map(r=>fields.map(k=>csvCell(r[k])).join(';'))].join('\r\n');let u=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));let a=document.createElement('a');a.href=u;a.download=tab+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)};
 if(el('lf'))el('lf').onchange=async e=>{let f=e.target.files[0],p=el('preview');if(!f)return;try{
 if(!/\.(xlsx|xls|csv)$/i.test(f.name))throw Error('Format non pris en charge. Importez uniquement un fichier Excel ou CSV.');
 if(f.size===0)throw Error('Le fichier est vide.');
 if(f.size>25*1024*1024)throw Error('Fichier trop volumineux. Limite : 25 Mo.');
 let bytes=await f.arrayBuffer(),rs=parse(XLSX.read(bytes,{type:'array'}),tab);if(!rs.length)throw Error('Aucune ligne');
 let hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(b=>b.toString(16).padStart(2,'0')).join('');
 let key=tab+'_'+hash;if(imports.some(x=>x.key===key))throw Error('Ce fichier est déjà importé.');
 let item={key,type:tab,name:f.name,at:new Date().toISOString(),columns:rs.columns,rows:rs};
 p.innerHTML=`<p>${rs.length} lignes ; ${rs.filter(r=>r.qty==null).length} quantités absentes ou invalides ; ${rs.filter(r=>!r.date).length} dates absentes.</p>${table(rs.slice(0,5))}<button class="primary" id="lsave">Confirmer l’import</button>`;
 el('lsave').onclick=async()=>{el('lsave').disabled=true;try{await store.save(key,item);await store.audit('Import '+tab,f.name+' · '+rs.length+' lignes','Réussi');imports.unshift(item);redraw()}catch(err){await store.audit('Import '+tab,f.name||'', 'Échec : '+String(err.message||err).slice(0,200));p.textContent='Erreur : '+err.message}};
 }catch(err){p.textContent='Import impossible : '+err.message}};
}
window.LogiUI={render,parse,rate,débit,destroy:destroyCharts,open(type){tab=type;location.hash='logistique'}};
})();
