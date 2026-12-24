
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
 let rows=arr.filter(r=>r.some(v=>v!=null&&v!=='')).map(r=>{
 const g=(n,i=0)=>r[idx(n,i)]??null, t=n=>String(g(n)??'').trim();
 let start=hour(g('Heure Entrée Quai')),end=hour(g('Heure Sortie Quai'));
 let hours=start!=null&&end!=null&&end>start?end-start:null;
 return {date:date(g('Date')),bon:t('N° de bon'),partner:rec?t('Fournisseur'):t('Ville'),brand:rec?t('Brand'):'',quai:t('QUAI'),qty:num(g(rec?'Quantité réc':'PLT')),redo:rec?num(g('Quantité Pal refaite')):null,status:t(rec?'État de réception':'Etat'),unload:rec?t('Etat déchargement'):'',put:rec?t('Etat de rangement'):'',shift:rec?String(g('SHIFT',1)??''):t('Shift de Chargement'),shiftUnload:rec?String(g('SHIFT',0)??''):'',shiftPut:rec?String(g('SHIFT',2)??''):'',shiftPrep:rec?'':t('Shift de Préparation'),comment:t('Commentaire'),hours};
 });
 return rows;
}
let imports=[], loaded=false, tab='REC', draft=null, period='day', from='',to='',partner='',shift='',status='';
const card=(n,v)=>`<div class="card"><small>${esc(n)}</small><h2>${esc(v)}</h2></div>`;
function render(v){
 const store=window.LogiStore;
 if(!store){v.innerHTML='<div class="card">Connexion requise.</div>';return}
 v.innerHTML='<div class="card">Chargement des imports…</div>';
 if(!loaded){store.list().then(x=>{imports=x;loaded=true;if(v.isConnected&&location.hash==='#logistique')draw(v)}).catch(e=>{v.textContent='Erreur de chargement : '+e.message});}else draw(v);
}
function draw(v){
 const store=window.LogiStore, rec=tab==='REC', data=imports.filter(x=>x.type===tab).flatMap(x=>x.rows);
 let rows=data.filter(r=>(!from||r.date>=from)&&(!to||r.date&&r.date<=to)&&(!partner||r.partner===partner)&&(!shift||r.shift===shift)&&(!status||r.status===status));
 let opts=(a,sel)=>'<option value="">Tous</option>'+[...new Set(a.filter(Boolean))].sort().map(x=>`<option ${x===sel?'selected':''} value="${esc(x)}">${esc(x)}</option>`).join('');
 let grouped={};rows.forEach(r=>{let d=r.date;if(!d)return;if(period==='month')d=d.slice(0,7);if(period==='week'){let x=new Date(d+'T12:00:00Z');if(isNaN(x))return;x.setUTCDate(x.getUTCDate()-(x.getUTCDay()+6)%7);d=x.toISOString().slice(0,10)}(grouped[d]??=[]).push(r)});
 let valid=rows.filter(r=>r.qty!=null).length, comparable=rows.filter(r=>r.qty!=null&&r.redo!=null).length;
 let table=(rs)=>`<div style="overflow:auto"><table><thead><tr>${['Date','Bon',rec?'Fournisseur':'Ville','Quai','Shift','Palettes',...(rec?['Refaites','Taux']:[]),'Statut','Commentaire'].map(x=>'<th>'+x+'</th>').join('')}</tr></thead><tbody>${rs.map(r=>`<tr>${[r.date,r.bon,r.partner,r.quai,r.shift,fmt(r.qty),...(rec?[fmt(r.redo),r.qty>0&&r.redo!=null?fmt(r.redo/r.qty*100)+' %':'—']:[]),r.status,r.comment].map(x=>'<td>'+esc(x||'—')+'</td>').join('')}</tr>`).join('')}</tbody></table></div>`;
 v.innerHTML=`<div class="tabs"><button id="lr" class="${rec?'active':''}">Réceptions</button><button id="le" class="${!rec?'active':''}">Expéditions</button></div>
 <div class="card"><h2>Import ${tab}</h2>${store.canWrite?'<input type="file" id="lf" accept=".xlsx,.xls,.csv"><div id="preview"></div>':'Consultation uniquement'}</div>
 <div class="card"><h2>Filtres</h2><div style="display:flex;gap:10px;flex-wrap:wrap"><label>Du <input type="date" id="lfrom" value="${esc(from)}"></label><label>Au <input type="date" id="lto" value="${esc(to)}"></label><select id="lp">${opts(data.map(r=>r.partner),partner)}</select><select id="ls">${opts(data.map(r=>r.shift),shift)}</select><select id="lst">${opts(data.map(r=>r.status),status)}</select><button id="resetl">Réinitialiser</button></div></div>
 <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:12px">${card('Opérations',rows.length)}${card(rec?'Palettes déchargées':'Palettes chargées',fmt(sum(rows,'qty')))}${card('Palettes / heure au quai',fmt(débit(rows)))}${rec?card('Palettes refaites',fmt(sum(rows,'redo')))+card('Taux de reprise',rate(rows)==null?'Non disponible':fmt(rate(rows))+' %'):''}</div>
 <div class="card"><small>Quantités disponibles : ${valid}/${rows.length}. Débit calculé sur les durées valides le même jour ; inclut l’attente. ${rec?'Taux sur '+comparable+' lignes comparables. Une palette peut avoir plusieurs interventions.':''}</small></div>
 <div class="card"><h2>Évolution</h2><select id="lperiod">${[['day','Jour'],['week','Semaine'],['month','Mois']].map(([k,n])=>`<option value="${k}" ${period===k?'selected':''}>${n}</option>`).join('')}</select><div style="overflow:auto"><table><thead><tr><th>Période</th><th>Opérations</th><th>Palettes</th>${rec?'<th>Refaites</th><th>Taux</th>':''}</tr></thead><tbody>${Object.entries(grouped).sort().map(([d,rs])=>`<tr><td>${d}</td><td>${rs.length}</td><td>${fmt(sum(rs,'qty'))}</td>${rec?`<td>${fmt(sum(rs,'redo'))}</td><td>${rate(rs)==null?'—':fmt(rate(rs))+' %'}</td>`:''}</tr>`).join('')}</tbody></table></div></div>
 <div class="card"><h2>Comparaison des shifts</h2>${['1','2','3',''].map(s=>{let rs=rows.filter(r=>r.shift===s);return `<p>Shift ${s||'non renseigné'} : ${rs.length} opérations · ${fmt(sum(rs,'qty'))} palettes · ${fmt(débit(rs))} pal/h</p>`}).join('')}</div>
 <div class="card"><h2>Détail des opérations</h2><button id="lexport">Exporter CSV</button> <button id="lprint">Imprimer</button>${rows.length?table(rows):'<p>Aucune donnée pour cette période.</p>'}</div>
 <div class="card"><h2>Historique des imports</h2>${imports.filter(x=>x.type===tab).map(x=>`<p>${esc(x.name)} · ${esc(x.at)} · ${x.rows.length} lignes</p>`).join('')||'Aucun import'}</div>`;
 const el=id=>v.querySelector('#'+id);
 const redraw=()=>draw(v);
 el('lr').onclick=()=>{tab='REC';partner=shift=status='';draft=null;redraw()};el('le').onclick=()=>{tab='EXP';partner=shift=status='';draft=null;redraw()};
 for(let [id,fn] of [['lfrom',x=>from=x],['lto',x=>to=x],['lp',x=>partner=x],['ls',x=>shift=x],['lst',x=>status=x],['lperiod',x=>period=x]])el(id).onchange=e=>{fn(e.target.value);redraw()};
 el('resetl').onclick=()=>{from=to=partner=shift=status='';redraw()};
 el('lprint').onclick=()=>window.print();
 el('lexport').onclick=()=>{let fields=['date','bon','partner','brand','quai','shift','shiftUnload','shiftPut','shiftPrep','qty','redo','hours','status','unload','put','comment'];let csvCell=x=>{let s=String(x??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'};let csv=[fields.join(';'),...rows.map(r=>fields.map(k=>csvCell(r[k])).join(';'))].join('\r\n');let u=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));let a=document.createElement('a');a.href=u;a.download=tab+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)};
 if(el('lf'))el('lf').onchange=async e=>{let f=e.target.files[0],p=el('preview');if(!f)return;try{
 let bytes=await f.arrayBuffer(),rs=parse(XLSX.read(bytes,{type:'array'}),tab);if(!rs.length)throw Error('Aucune ligne');
 let hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(b=>b.toString(16).padStart(2,'0')).join('');
 let key=tab+'_'+hash;if(imports.some(x=>x.key===key))throw Error('Ce fichier est déjà importé.');
 let item={key,type:tab,name:f.name,at:new Date().toISOString(),rows:rs};
 p.innerHTML=`<p>${rs.length} lignes ; ${rs.filter(r=>r.qty==null).length} quantités absentes ou invalides ; ${rs.filter(r=>!r.date).length} dates absentes.</p>${table(rs.slice(0,5))}<button class="primary" id="lsave">Confirmer l’import</button>`;
 el('lsave').onclick=async()=>{el('lsave').disabled=true;try{await store.save(key,item);imports.unshift(item);redraw()}catch(err){p.textContent='Erreur : '+err.message}};
 }catch(err){p.textContent='Import impossible : '+err.message}};
}
window.LogiUI={render,parse,rate,débit};
})();
