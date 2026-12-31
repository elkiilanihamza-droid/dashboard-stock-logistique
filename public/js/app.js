/* ==========================================================================
   Pilotage Stock – interface. Toutes les valeurs affichées proviennent du moteur
   (engine.js) calculé sur le fichier importé : aucune donnée fictive.
   ========================================================================== */
(function () {
  'use strict';
  const E = window.StockEngine;

  /* ---------------------------- utilitaires ---------------------------- */
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = s => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
  const fmt = n => (n === null || n === undefined || isNaN(n)) ? '—' : nf.format(n);
  const pct = n => (n === null || n === undefined || isNaN(n)) ? '—' : nf.format(Math.round(n * 100) / 100) + ' %';
  const plain = s => String(s).replace(/[\u202f\u00a0]/g, ' ');
  const fdate = iso => iso ? iso.split('-').reverse().join('/') : '';
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3200); }
  const LEVEL_LABEL = { normal: 'Normal', attention: 'Attention (≥ 90 %)', critique: 'Critique (≥ 95 %)', atteinte: 'Capacité atteinte (100 %)', depassement: 'Dépassement de capacité' };
  const COLORS = ['#2f7dd1', '#1f9d6b', '#e8a317', '#7b61d1', '#d2576b', '#3fb5c4', '#8a94a6', '#e2661f'];
  const EXP_COLORS = { 'Périmé': '#d23b3b', 'Critique': '#e2661f', 'Urgent': '#e8a317', 'À surveiller': '#f0cf65', 'Conforme': '#1f9d6b', 'Sans date': '#8a94a6' };

  /* ----------------------- stockage : base partagée ou navigateur ----------------------- */
  const CFG_KEY = 'pilotage_stock_config_v1';
  const waitNull = ms => new Promise(r => setTimeout(() => r(null), ms));
  const Store = {
    mode: 'local', db: null, canWrite: true, canImport: true, isAdmin: true, idb: null,
    async init() {
      if (window.PILOTAGE_BACKEND) { await window.PILOTAGE_BACKEND.init(Store, Audit, E); return; }
      let dbn = null;
      try { if (window.claude && window.claude.use) dbn = await Promise.race([window.claude.use('db'), waitNull(8000)]); } catch (e) { dbn = null; }
      if (dbn) {
        Store.db = dbn; Store.mode = 'shared';
        try { const u = await Promise.race([window.claude.use('user'), waitNull(4000)]); Store.canWrite = u ? !!(await u.canEdit()) : false; Audit.userNs = u || null; if (u) { try { Audit.uid = await u.id(); } catch (e2) { Audit.uid = null; } } } catch (e) { Store.canWrite = false; }
      }
    },
    idbOpen() {
      return new Promise((res, rej) => {
        if (Store.idb) return res(Store.idb);
        let rq; try { rq = indexedDB.open('pilotage_stock', 1); } catch (e) { return rej(e); }
        rq.onupgradeneeded = () => rq.result.createObjectStore('extractions', { keyPath: 'id' });
        rq.onsuccess = () => { Store.idb = rq.result; res(Store.idb); };
        rq.onerror = () => rej(rq.error);
      });
    },
    idbTx(mode, fn) { return Store.idbOpen().then(db => new Promise((res, rej) => { const t = db.transaction('extractions', mode); const r = fn(t.objectStore('extractions')); t.oncomplete = () => res(r && r.result !== undefined ? r.result : undefined); t.onerror = () => rej(t.error); })); },
    async list() {
      if (Store.mode === 'shared') { const snap = await Store.db.collection('extractions').get(); return snap.docs.map(d => JSON.parse(JSON.stringify(d.data()))); }
      const all = await Store.idbTx('readonly', s => s.getAll()); return all.map(e => { const c = Object.assign({}, e); delete c.rows; return c; });
    },
    async loadRows(id) {
      if (Store.mode === 'shared') {
        const snap = await Store.db.collection('extractions').doc(id).collection('rows').get();
        const docs = snap.docs.slice().sort((a, b) => a.id < b.id ? -1 : 1); let rows = [];
        docs.forEach(d => { rows = rows.concat(JSON.parse(d.data().json)); }); return rows;
      }
      const e = await Store.idbTx('readonly', s => s.get(id)); return e ? e.rows : [];
    },
    // entry : métadonnées (sans lignes) ; rows : lignes brutes du fichier importé
    async put(entry, rows) {
      if (Store.mode === 'shared') {
        const col = Store.db.collection('extractions').doc(entry.id).collection('rows');
        const chunks = []; let cur = [], len = 0;
        rows.forEach(r => { const j = JSON.stringify(r); if (len + j.length > 110000 && cur.length) { chunks.push(cur); cur = []; len = 0; } cur.push(r); len += j.length + 1; });
        if (cur.length) chunks.push(cur);
        for (let i = 0; i < chunks.length; i++) await col.doc('c' + String(i).padStart(4, '0')).set({ json: JSON.stringify(chunks[i]) });
        const old = await col.get(); for (const d of old.docs) { if (+d.id.slice(1) >= chunks.length) await col.doc(d.id).delete(); }
        entry.chunks = chunks.length;
        await Store.db.collection('extractions').doc(entry.id).set(entry); // écrit en dernier : l'extraction n'apparaît que complète
      } else await Store.idbTx('readwrite', s => s.put(Object.assign({}, entry, { rows })));
    },
    async putMeta(entry) {
      if (Store.mode === 'shared') { await Store.db.collection('extractions').doc(entry.id).set(entry); return; }
      const old = await Store.idbTx('readonly', s => s.get(entry.id)); await Store.idbTx('readwrite', s => s.put(Object.assign({}, entry, { rows: old ? old.rows : [] })));
    },
    async del(id) {
      if (Store.mode === 'shared') {
        const ref = Store.db.collection('extractions').doc(id); await ref.delete();
        const old = await ref.collection('rows').get(); for (const d of old.docs) await ref.collection('rows').doc(d.id).delete();
      } else await Store.idbTx('readwrite', s => s.delete(id));
    },
    async loadConfig() {
      try {
        if (Store.mode === 'shared') { const sn = await Store.db.doc('settings/config').get(); return sn.exists ? E.mergeConfig(JSON.parse(sn.data().json)) : E.defaultConfig(); }
        return E.mergeConfig(JSON.parse(localStorage.getItem(CFG_KEY) || 'null'));
      } catch (e) { return E.defaultConfig(); }
    },
    async saveConfig(c) {
      if (Store.mode === 'shared') { await Store.db.doc('settings/config').set({ json: JSON.stringify(c) }); return; }
      try { localStorage.setItem(CFG_KEY, JSON.stringify(c)); } catch (e) { throw new Error('stockage du navigateur indisponible'); }
    }
  };
  const snapCache = new Map();
  const profCache = new Map();

  /* ------------------ journal d'audit (append-only, lisible par l'administrateur) ------------------ */
  const Audit = {
    LKEY: 'pilotage_stock_audit_v1', uid: null, userNs: null,
    async log(op, detail, result) {
      const e = { ts: new Date().toISOString(), op, detail: String(detail || '').slice(0, 600), result: String(result || 'Réussi').slice(0, 300) };
      try {
        if (Store.mode === 'shared') {
          if (!Store.canWrite) return false; // la base refuse toute écriture aux comptes en consultation
          e.uid = Audit.uid || '';
          await Store.db.collection('audit').doc(e.ts.replace(/[^0-9]/g, '') + '_' + Math.random().toString(36).slice(2, 6)).set(e); return true;
        }
        e.uid = 'local'; const a = JSON.parse(localStorage.getItem(Audit.LKEY) || '[]'); a.push(e); localStorage.setItem(Audit.LKEY, JSON.stringify(a.slice(-200))); return true;
      } catch (er) { console.warn('journal d\'audit : écriture impossible', er); return false; }
    },
    async list() {
      if (Store.mode !== 'shared') { let a = []; try { a = JSON.parse(localStorage.getItem(Audit.LKEY) || '[]'); } catch (e) { a = []; } return a.map(r => Object.assign({ user: 'Ce navigateur (mode local)' }, r)).reverse(); }
      const sn = await Store.db.collection('audit').get(); const rows = sn.docs.map(d => JSON.parse(JSON.stringify(d.data()))).filter(r => r && r.ts);
      const ids = Array.from(new Set(rows.map(r => r.uid).filter(Boolean))), names = {};
      try { if (Audit.userNs && Audit.userNs.profiles && ids.length) { const ps = await Audit.userNs.profiles(ids); ids.forEach(i => { names[i] = (ps[i] && ps[i].name) || ''; }); } } catch (e) { /* noms indisponibles */ }
      rows.forEach(r => { r.user = names[r.uid] || ((r.uid && r.uid === Audit.uid ? 'Vous' : 'Utilisateur …' + String(r.uid || '?').slice(-4))); });
      return rows.sort((a, b) => a.ts < b.ts ? 1 : -1);
    }
  };
  let cfgSnap = null;
  const cfgDiff = (a, b) => { if (!a) return 'Paramètres enregistrés'; const k = Object.keys(b).filter(x => JSON.stringify(a[x]) !== JSON.stringify(b[x])); return k.length ? 'Champs modifiés : ' + k.join(', ') : 'Enregistrement sans changement'; };

  /* -------------------------------- état ------------------------------- */
  const state = { config: E.defaultConfig(), filter: E.emptyFilter(), cur: null, history: [], imp: null, sim: { per: 24, n: 1 }, tab: {}, compare: { a: null, b: null }, charts: [], tables: {}, expFilter: 'Tous', page: 'import' };
  const routeStateKey = 'pilotageRoute';
  const routeScrollPositions = new Map();
  let routeIndex = null, routeSequence = -1, routeHash = '', routeScrollTimer = null;
  let logisticsLoadPromise = null, navigationSequence = 0;

  const PAGES = [
    { id: 'import', label: 'Importation des fichiers', ico: '⇪' },
    { id: 'import-stock', label: 'Import Stock Excel', ico: '▤' },
    { id: 'dashboard', label: 'Dashboard général', ico: '◧', needs: true },
    { id: 'stock', label: 'Stock global', ico: '☰', needs: true },
    { id: 'contenants', label: 'Analyse des contenants', ico: '▣', needs: true },
    { id: 'blocage', label: 'Analyse des types de blocage', ico: '⛔', needs: true },
    { id: 'familles', label: 'Analyse des familles', ico: '❖', needs: true },
    { id: 'palettes', label: 'Palettes Euro / UK', ico: '▤', needs: true },
    { id: 'occupation', label: 'Occupation de l\'entrepôt', ico: '◔', needs: true },
    { id: 'emplacements', label: 'Emplacements', ico: '⌖', needs: true },
    { id: 'peremption', label: 'Dates de péremption', ico: '⏱', needs: true },
    { id: 'simulateur', label: 'Simulateur de réception', ico: '⇄', needs: true },
    { id: 'anomalies', label: 'Anomalies et exclusions', ico: '⚠', needs: true },
    { id: 'alertes', label: 'Centre d\'alertes', ico: '◉', needs: true },
    { id: 'logistique', label: 'KPI Logistique', ico: '▥' },
    { id: 'kpi-pilotage', label: 'Pilotage des KPI', ico: '▥' },
    { id: 'pilotage-logistique', label: 'Pilotage logistique avancé', ico: '⌑' },
    { id: 'logi-overview', label: 'Vue globale clients', ico: '◫' },
    { id: 'logi-operations', label: 'Réceptions et expéditions', ico: '⇄' },
    { id: 'logi-stock', label: 'Stock et ruptures', ico: '▤' },
    { id: 'logi-movements', label: 'Mouvements et rotation', ico: '↕' },
    { id: 'logi-clients', label: 'Clients et référentiel', ico: '♙' },
    { id: 'logi-history', label: 'Historique des imports', ico: '↺' },
    { id: 'historique', label: 'Historique', ico: '↺' },
    { id: 'administration', label: 'Administration', ico: '◆', admin: true },
    { id: 'journal', label: 'Journal d\'audit', ico: '✎', admin: true },
    { id: 'utilisateurs', label: 'Gestion des utilisateurs', ico: '♙', admin: true },
    { id: 'parametres', label: 'Paramètres', ico: '⚙' }
  ];

  function currentRouteEntry() {
    const current = history.state;
    return current && typeof current === 'object' ? current[routeStateKey] : null;
  }
  function saveRouteEntry(page, index, scrollY) {
    const current = history.state && typeof history.state === 'object' ? history.state : {};
    history.replaceState(Object.assign({}, current, {
      [routeStateKey]: { page, index, scrollY: Math.max(0, Number(scrollY) || 0) }
    }), '', location.href);
  }
  function saveRouteScroll() {
    if (routeIndex === null) return;
    const scrollY = window.scrollY;
    routeScrollPositions.set(routeIndex, scrollY);
    const entry = currentRouteEntry();
    if (entry && entry.index === routeIndex && entry.page === state.page) {
      saveRouteEntry(entry.page, entry.index, scrollY);
    }
  }

  function askConfirm(message, okLabel, cancelLabel) {
    return new Promise(res => {
      const back = document.createElement('div'); back.className = 'modal-back';
      back.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><p></p><div class="row"><button data-n></button><button class="primary" data-y></button></div></div>';
      $('p', back).textContent = message; $('[data-n]', back).textContent = cancelLabel || 'Annuler'; $('[data-y]', back).textContent = okLabel || 'OK';
      const done = v => { back.remove(); res(v); };
      $('[data-n]', back).onclick = () => done(false); $('[data-y]', back).onclick = () => done(true);
      back.onclick = e => { if (e.target === back) done(false); };
      document.body.appendChild(back); $('[data-y]', back).focus();
    });
  }

  /* ---------------------- composant tableau (tri/filtre) ---------------------- */
  // cols : [{key,label,num,html(r),val(r)}], rows : tableau d'objets
  function makeTable(host, name, cols, rows, o) {
    o = o || {};
    const st = { q: '', sk: null, sd: 1, page: 0, ps: o.pageSize || 50, f: {} };
    const val = (c, r) => c.val ? c.val(r) : r[c.key];
    function filtered() {
      let out = rows;
      (o.filters || []).forEach(f => { const v = st.f[f.key]; if (v && v !== '__all') out = out.filter(r => String(f.get ? f.get(r) : r[f.key]) === v); });
      if (st.q) { const q = E.normText(st.q); out = out.filter(r => cols.some(c => E.normText(val(c, r)).includes(q))); }
      if (st.sk) { const c = cols.find(x => x.key === st.sk); out = out.slice().sort((a, b) => { const x = val(c, a), y = val(c, b); if (typeof x === 'number' && typeof y === 'number') return (x - y) * st.sd; return String(x === undefined ? '' : x).localeCompare(String(y === undefined ? '' : y), 'fr', { numeric: true }) * st.sd; }); }
      return out;
    }
    function draw() {
      const data = filtered(); const pages = Math.max(1, Math.ceil(data.length / st.ps)); if (st.page >= pages) st.page = pages - 1;
      const slice = data.slice(st.page * st.ps, (st.page + 1) * st.ps);
      const tools = '<div class="tbl-tools"><input type="search" placeholder="Rechercher…" value="' + esc(st.q) + '">' +
        (o.filters || []).map(f => '<select data-f="' + f.key + '"><option value="__all">' + esc(f.label) + ' : tous</option>' + f.options.map(op => '<option value="' + esc(op) + '"' + (st.f[f.key] === op ? ' selected' : '') + '>' + esc(op) + '</option>').join('') + '</select>').join('') +
        '<span class="muted small">' + fmt(data.length) + ' ligne(s)' + (data.length !== rows.length ? ' sur ' + fmt(rows.length) : '') + '</span><span style="flex:1"></span>' +
        '<button data-exp>Exporter Excel</button></div>';
      const head = '<tr>' + cols.map(c => '<th data-k="' + c.key + '" class="' + (c.num ? 'num' : '') + '">' + esc(c.label) + (st.sk === c.key ? (st.sd > 0 ? ' ▲' : ' ▼') : '') + '</th>').join('') + '</tr>';
      const body = slice.length ? slice.map(r => '<tr class="' + (o.rowClass ? o.rowClass(r) : '') + '">' + cols.map(c => '<td class="' + (c.num ? 'num' : '') + '">' + (c.html ? c.html(r) : esc(c.num ? fmt(val(c, r)) : val(c, r))) + '</td>').join('') + '</tr>').join('') : '<tr><td colspan="' + cols.length + '" class="empty">' + esc(o.empty || 'Aucune donnée.') + '</td></tr>';
      host.innerHTML = tools + '<div class="tbl-wrap"><table class="t"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
        '<div class="pager"><button data-p="-1"' + (st.page === 0 ? ' disabled' : '') + '>◀</button><span class="small">Page ' + (st.page + 1) + ' / ' + pages + '</span><button data-p="1"' + (st.page >= pages - 1 ? ' disabled' : '') + '>▶</button></div>';
      const inp = $('input[type=search]', host);
      inp.oninput = () => { st.q = inp.value; st.page = 0; const pos = inp.selectionStart; draw(); const n = $('input[type=search]', host); n.focus(); n.setSelectionRange(pos, pos); };
      $$('select[data-f]', host).forEach(s => { s.onchange = () => { st.f[s.dataset.f] = s.value; st.page = 0; draw(); }; });
      $$('th', host).forEach(th => { th.onclick = () => { if (st.sk === th.dataset.k) st.sd *= -1; else { st.sk = th.dataset.k; st.sd = 1; } draw(); }; });
      $$('button[data-p]', host).forEach(b => { b.onclick = () => { st.page += +b.dataset.p; draw(); }; });
      $('[data-exp]', host).onclick = () => exportSheets([{ name: o.sheet || name, cols, rows: filtered() }], (o.sheet || name) + '.xlsx');
    }
    state.tables[name] = { cols, rows };
    draw();
    return { setFilter(k, v) { st.f[k] = v; st.page = 0; draw(); } };
  }

  /* ------------------------------ exports ------------------------------ */
  let DL = null;
  try { if (window.claude && window.claude.use) window.claude.use('downloads').then(d => { DL = d; }, () => {}); } catch (e) { /* hors viewer */ }
  function saveFile(filename, data) {
    if (!DL && window.PILOTAGE_BACKEND) { try { const blob = data instanceof Blob ? data : new Blob([data]); const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000); toast('Fichier enregistré : ' + filename); Audit.log('Exportation', filename, 'Réussi'); } catch (e) { toast('Téléchargement impossible : ' + (e && e.message || e)); Audit.log('Exportation', filename, 'Échec : ' + (e && e.message || e)); } return; }
    if (!DL) { toast('Téléchargement indisponible dans cette vue : ouvrez la page dans claude.ai.'); Audit.log('Exportation', filename, 'Échec : téléchargement indisponible'); return; }
    DL.save({ filename, data }).then(() => { toast('Fichier enregistré : ' + filename); Audit.log('Exportation', filename, 'Réussi'); }, e => { if (e && e.code === 'declined') { Audit.log('Exportation', filename, 'Annulé par l\'utilisateur'); return; } toast('Téléchargement impossible : ' + ((e && e.message) || e)); Audit.log('Exportation', filename, 'Échec : ' + ((e && e.message) || e)); });
  }
  function safeSheet(n) { return String(n).replace(/[\\\/\?\*\[\]:]/g, ' ').slice(0, 31); }
  function exportSheets(sheets, fileName) {
    const wb = XLSX.utils.book_new(); const used = new Set();
    sheets.forEach(s => {
      let aoa;
      if (s.aoa) aoa = s.aoa;
      else aoa = [s.cols.map(c => c.label)].concat(s.rows.map(r => s.cols.map(c => { const v = c.val ? c.val(r) : r[c.key]; return v === undefined || v === null ? '' : v; })));
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = (aoa[0] || []).map((_, i) => ({ wch: Math.min(48, Math.max(10, ...aoa.slice(0, 200).map(r => String(r[i] === undefined ? '' : r[i]).length))) }));
      let nm = safeSheet(s.name), k = 2; while (used.has(nm)) nm = safeSheet(s.name).slice(0, 28) + ' ' + (k++); used.add(nm);
      XLSX.utils.book_append_sheet(wb, ws, nm);
    });
    saveFile(fileName, XLSX.write(wb, { bookType: 'xlsx', type: 'array' }));
  }

  /* ------------------------- jeux de données dérivés ------------------------- */
  function datasets(res) {
    const c = res.capacity, n = res.counts, a = c.adjusted;
    const num = (k, l) => ({ key: k, label: l, num: true });
    const D = {};
    D.capacite = { title: 'Rapport de capacité', aoa: [
      ['Rapport de capacité', 'Extraction : ' + (state.cur.fileName || ''), 'Date : ' + fdate(state.cur.date)],
      ['Capacité de référence (palettes)', c.capacity], [],
      ['CALCUL 1 – STOCK RÉEL (contenants distincts valides)'],
      ['Lignes Excel', n.lignesExcel], ['Lignes valides', n.lignesValides], ['Lignes exclues', n.lignesExclues],
      ['Contenants distincts', n.contenantsDistincts], ['Palettes réellement occupées', n.palettes], ['Emplacements physiques occupés', n.emplacementsOccupes],
      ['Capacité restante avant forfait', c.real.remaining], ['Taux d\'occupation réel (%)', Math.round(c.real.rate * 100) / 100], [],
      ['CALCUL 2 – STOCK RÉEL + FORFAIT (calcul officiel)'],
      ['Stock réel', a.stockReel], ['Forfait supplémentaire' + (c.mode === 'zone' ? ' (non appliqué : mode zone détaillée)' : ' (estimation, non identifié physiquement)'), a.forfait],
      ['Occupation ajustée', a.occupation], ['Capacité restante ajustée', a.remaining], ['Taux d\'occupation officiel (%)', Math.round(a.rate * 100) / 100],
      ['Niveau d\'alerte', LEVEL_LABEL[c.level]], ['Dépassement (palettes)', c.overflow]
    ].concat(c.comparison ? [[], ['COMPARAISON DES MÉTHODES (7.4)'], ['Ancienne méthode (réel + forfait)', c.comparison.ancienne.occupation, Math.round(c.comparison.ancienne.rate * 100) / 100 + ' %'], ['Nouvelle méthode (zone détaillée)', c.comparison.nouvelle.occupation, Math.round(c.comparison.nouvelle.rate * 100) / 100 + ' %']] : []) };
    D.palettesOcc = { title: 'Palettes occupées', cols: [
      { key: 'id', label: 'Contenant (palette)' }, { key: 'loc', label: 'Emplacement(s)', val: r => r.locations.join(' | ') },
      num('nl', 'Lignes Excel'), num('na', 'Articles distincts'), num('qty', 'Quantité (toutes unités)'),
      { key: 'family', label: 'Famille' }, { key: 'ptype', label: 'Type de palette' }],
      rows: res.containers.map(x => ({ id: x.id, locations: x.locations, nl: x.lines.length, na: x.products.size, qty: x.lines.reduce((s, l) => s + (l.quantite || 0), 0), family: x.family, ptype: x.ptype })) };
    D.lignes = { title: 'Stock par contenant', cols: [
      { key: 'contenant', label: 'Contenant' }, { key: 'produit', label: 'Article' }, { key: 'description', label: 'Description' },
      num('quantite', 'Quantité'), { key: 'unite', label: 'Unité' }, { key: 'lot', label: 'Lot' }, { key: 'emplacement', label: 'Emplacement' }, { key: 'status', label: 'Statut' }],
      rows: res.valid.filter(r => r.contenant) };
    D.articles = { title: 'Stock global', cols: [
      { key: 'produit', label: 'Produit' }, { key: 'description', label: 'Description' }, { key: 'famille', label: 'Famille' },
      num('qty', 'Quantité'), { key: 'unite', label: 'Unité' }, num('palettes', 'Palettes'), num('lots', 'Lots'), num('lines', 'Lignes')], rows: res.articles };
    D.emplacements = { title: 'Stock par emplacement', cols: [
      { key: 'loc', label: 'Emplacement' }, { key: 'zone', label: 'Zone' }, num('containers', 'Contenants'), num('palettes', 'Palettes'),
      { key: 'capacity', label: 'Capacité autorisée', num: true, val: r => r.capacity === null ? '' : r.capacity, html: r => r.capacity === null ? '<span class="muted">non configurée</span>' : fmt(r.capacity) },
      { key: 'over', label: 'Contrôle', val: r => r.over ? 'Dépassement' : (r.capacity === null ? (r.containers > 1 ? 'Capacité à configurer' : 'OK') : 'OK'), html: r => r.over ? '<span class="pill erreur">Dépassement</span>' : (r.capacity === null && r.containers > 1 ? '<span class="pill info">Capacité à configurer</span>' : '<span class="pill ok">OK</span>') }],
      rows: res.locations };
    D.familles = { title: 'Stock par famille', cols: [
      { key: 'famille', label: 'Famille' }, num('palettes', 'Palettes'), num('pct', '% des palettes'), num('qty', 'Quantité totale (toutes unités)'), num('lines', 'Lignes'),
      { key: 'units', label: 'Détail par unité', val: r => Object.keys(r.units).map(u => u + ' : ' + fmt(r.units[u])).join(' ; ') }],
      rows: res.families };
    D.palettesType = { title: 'Palettes Euro-UK', cols: [
      { key: 'id', label: 'Contenant' }, { key: 'loc', label: 'Emplacement(s)', val: r => r.locations.join(' | ') }, { key: 'family', label: 'Famille' }, { key: 'ptype', label: 'Type de support' }], rows: res.containers };
    D.peremption = { title: 'Péremption', cols: [
      { key: 'produit', label: 'Code produit', val: r => r.rec.produit }, { key: 'description', label: 'Description', val: r => r.rec.description }, { key: 'lot', label: 'Lot', val: r => r.rec.lot },
      { key: 'contenant', label: 'Contenant', val: r => r.rec.contenant }, { key: 'emplacement', label: 'Emplacement', val: r => r.rec.emplacement },
      { key: 'qte', label: 'Quantité', num: true, val: r => r.rec.quantite === null ? '' : r.rec.quantite }, { key: 'dlc', label: 'Date de péremption', val: r => r.rec.dlc ? fdate(r.rec.dlc) : '' },
      { key: 'categorie', label: 'Catégorie d\'alerte', html: r => '<span class="pill ' + r.categorie.replace(/\s+/g, '-') + '">' + r.categorie + '</span>' }], rows: res.expiryLines };
    D.exclues = { title: 'Lignes exclues', cols: [
      { key: 'row', label: 'Ligne Excel', num: true, val: r => r.rec.row, html: r => r.rec.row }, { key: 'emplacement', label: 'Emplacement', val: r => r.rec.emplacement }, { key: 'produit', label: 'Produit', val: r => r.rec.produit },
      { key: 'description', label: 'Description', val: r => r.rec.description }, { key: 'status', label: 'Statut', val: r => r.rec.status },
      { key: 'quantite', label: 'Quantité', num: true, val: r => r.rec.quantite === null ? '' : r.rec.quantite }, { key: 'unite', label: 'Unité', val: r => r.rec.unite },
      { key: 'contenant', label: 'Contenant', val: r => r.rec.contenant }, { key: 'motif', label: 'Motif d\'exclusion' }], rows: res.excluded };
    D.vides = { title: 'Palettes vides exclues', cols: [
      { key: 'produit', label: 'Code produit', val: r => r.rec.produit }, { key: 'description', label: 'Désignation', val: r => r.rec.description }, { key: 'type', label: 'Type de palette' },
      { key: 'qte', label: 'Quantité', num: true, val: r => r.rec.quantite === null ? '' : r.rec.quantite }, { key: 'unite', label: 'Unité', val: r => r.rec.unite },
      { key: 'contenant', label: 'Contenant', val: r => r.rec.contenant }, { key: 'emplacement', label: 'Emplacement', val: r => r.rec.emplacement }, { key: 'lignes', label: 'Nb lignes concernées', num: true, val: () => 1 }],
      rows: res.emptyPalletLines };
    D.anomalies = { title: 'Anomalies', cols: [
      { key: 'type', label: 'Type' }, { key: 'severity', label: 'Gravité', html: r => '<span class="pill ' + r.severity + '">' + r.severity + '</span>' },
      { key: 'message', label: 'Détail' }, { key: 'container', label: 'Contenant' }, { key: 'location', label: 'Emplacement' }, { key: 'produit', label: 'Produit' }, { key: 'row', label: 'Ligne Excel', num: true }], rows: res.anomalies };
    const CA = E.analyzeContainers(res, null), BA = E.analyzeBlocking(res, null);
    D.ctypes = { title: 'Types de contenants', cols: [{ key: 'type', label: 'Type de contenant' }, num('containers', 'Contenants distincts'), num('palettes', 'Palettes'), { key: 'pct', label: '% du total', num: true, val: r => Math.round(r.pct * 100) / 100 }, num('qty', 'Quantité (toutes unités)'), { key: 'u', label: 'Détail par unité', val: r => brk(r.units) }, num('articles', 'Articles'), { key: 'fam', label: 'Par famille', val: r => brk(r.byFam, true) }, { key: 'zone', label: 'Par zone', val: r => brk(r.byZone, true) }], rows: CA.types };
    D.blocTypes = { title: 'Types de blocage', cols: [{ key: 'type', label: 'Type de blocage' }, num('palettes', 'Palettes'), { key: 'pct', label: '% des palettes bloquées', num: true, val: r => Math.round(r.pct * 100) / 100 }, num('articles', 'Produits'), num('lots', 'Lots'), num('qty', 'Quantité (toutes unités)'), { key: 'fam', label: 'Par famille', val: r => brk(r.byFam, true) }, { key: 'zone', label: 'Par zone', val: r => brk(r.byZone, true) }], rows: BA.available ? BA.types : [] };
    D.blocCont = { title: 'Contenants bloqués', cols: [{ key: 'contenant', label: 'Contenant' }, { key: 'ctype', label: 'Type de contenant' }, { key: 'famille', label: 'Famille' }, { key: 'blocage', label: 'Type(s) de blocage' }, num('produits', 'Produits'), num('lots', 'Lots'), num('lignes', 'Lignes'), { key: 'emplacement', label: 'Emplacement(s)' }, num('qty', 'Quantité')], rows: BA.available ? BA.contRows : [] };
    D.blocLignes = { title: 'Lignes bloquées', cols: [{ key: 'contenant', label: 'Contenant' }, { key: 'ctype', label: 'Type contenant' }, { key: 'produit', label: 'Produit' }, { key: 'description', label: 'Description' }, { key: 'famille', label: 'Famille' }, { key: 'lot', label: 'Lot' }, num('qty', 'Quantité'), { key: 'unite', label: 'Unité' }, { key: 'emplacement', label: 'Emplacement' }, { key: 'blocage', label: 'Type de blocage' }, { key: 'dr', label: 'Date de réception', val: r => r.dateReception ? fdate(r.dateReception) : '' }, { key: 'dlc', label: 'Date limite conso.', val: r => r.dlc ? fdate(r.dlc) : '' }], rows: BA.available ? BA.lineRows : [] };
    D.validation = { title: 'Validation des calculs', cols: [{ key: 'name', label: 'Contrôle' }, { key: 'res', label: 'Résultat', val: r => r.pass ? 'OK' : 'ÉCHEC' }, { key: 'detail', label: 'Détail' }], rows: res.checks };
    return D;
  }
  function simDataset() {
    const res = state.cur.res; const s = E.simulate(res.counts.palettes, res.config, state.sim.per, state.sim.n);
    return { aoa: [['Simulation de réceptions (calcul officiel : stock réel + forfait)'], ['Palettes réellement occupées', s.stockReel], ['Forfait supplémentaire', s.forfait], ['Occupation officielle actuelle', s.occupationActuelle],
      ['Palettes par réception', s.parReception], ['Nombre de réceptions prévues', s.nbReceptions], ['Total palettes supplémentaires', s.totalAjoute], ['Nouvelle occupation officielle estimée', s.occupationApres],
      ['Capacité restante après réception', s.restantApres], ['Nouveau taux d\'occupation (%)', Math.round(s.tauxApres * 100) / 100], ['Réceptions complètes encore possibles (avant ajout)', s.receptionsCompletesPossibles], ['Niveau d\'alerte après réception', LEVEL_LABEL[s.niveauApres]]] };
  }
  function reportSheets(key) {
    const res = state.cur.res, D = datasets(res);
    const S = k => D[k].aoa ? { name: D[k].title, aoa: D[k].aoa } : { name: D[k].title, cols: D[k].cols, rows: D[k].rows };
    return { capacite: [S('capacite')], palettesOcc: [S('palettesOcc')], emplacements: [S('emplacements')], familles: [S('familles')], peremption: [S('peremption')],
      exclues: [S('exclues')], vides: [S('vides')], contenants: [S('ctypes')], blocage: [S('blocTypes'), S('blocCont'), S('blocLignes')], anomalies: [S('anomalies')], simulation: [Object.assign({ name: 'Simulation réceptions' }, simDataset())], validation: [S('validation')],
      tout: [S('capacite'), S('articles'), S('palettesOcc'), S('lignes'), S('emplacements'), S('familles'), S('palettesType'), S('peremption'), S('exclues'), S('vides'), S('ctypes'), S('blocTypes'), S('blocCont'), S('blocLignes'), S('anomalies'), Object.assign({ name: 'Simulation réceptions' }, simDataset()), S('validation')] }[key];
  }
  const REPORTS = [['capacite', 'Capacité (réel / forfait / officiel)'], ['palettesOcc', 'Palettes occupées'], ['emplacements', 'Emplacements'], ['familles', 'Familles'], ['peremption', 'Péremption'],
    ['exclues', 'Lignes exclues'], ['vides', 'Palettes vides exclues'], ['contenants', 'Types de contenants'], ['blocage', 'Types de blocage'], ['anomalies', 'Anomalies'], ['simulation', 'Simulation des réceptions'], ['validation', 'Validation des calculs']];
  function reportButtons() {
    return '<div class="report-btns">' + REPORTS.map(r => '<button data-rep="' + r[0] + '">' + esc(r[1]) + '</button>').join('') + '<button class="primary" data-rep="tout">Excel complet</button><button class="primary" id="btnPdf">PDF du tableau de bord</button><button class="primary" id="btnDir">Rapport de direction (PDF)</button></div>';
  }
  function bindReports(root) {
    $$('[data-rep]', root).forEach(b => { b.onclick = () => { const k = b.dataset.rep; exportSheets(reportSheets(k), (k === 'tout' ? 'Analyse_stock_' : 'Rapport_' + k + '_') + state.cur.date + '.xlsx'); }; });
    const p = $('#btnPdf', root); if (p) p.onclick = exportPDF;
    const d = $('#btnDir', root); if (d) d.onclick = exportDirectionPDF;
  }

  function exportPDF() {
    const res = state.cur.res, D = datasets(res), c = res.capacity, a = c.adjusted, n = res.counts;
    const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' }); const W = doc.internal.pageSize.getWidth();
    doc.setFontSize(17); doc.text('Tableau de bord – Pilotage du stock', 40, 44);
    doc.setFontSize(10); doc.setTextColor(90); doc.text(plain('Extraction : ' + (state.cur.fileName || '') + '   |   Date : ' + fdate(state.cur.date) + '   |   Analyse du : ' + fdate(res.refDate)), 40, 62); doc.setTextColor(0);
    const T = (head, body, y, extra) => { doc.autoTable(Object.assign({ head: [head], body: body.map(r => r.map(x => plain(x))), startY: y, styles: { fontSize: 9, cellPadding: 3 }, headStyles: { fillColor: [31, 78, 140] }, margin: { left: 40, right: 40 } }, extra || {})); return doc.lastAutoTable.finalY + 14; };
    let y = T(['Calcul', 'Indicateur', 'Valeur'], [
      ['1 – Stock réel', 'Palettes réellement occupées', fmt(n.palettes)], ['', 'Capacité restante avant forfait', fmt(c.real.remaining)], ['', 'Taux d\'occupation réel', pct(c.real.rate)],
      ['2 – Réel + forfait (OFFICIEL)', 'Stock réel', fmt(a.stockReel)], ['', 'Forfait supplémentaire', fmt(a.forfait)], ['', 'Occupation ajustée', fmt(a.occupation)],
      ['', 'Capacité restante ajustée (sur ' + fmt(c.capacity) + ')', fmt(a.remaining)], ['', 'Taux d\'occupation officiel', pct(a.rate)], ['', 'Niveau d\'alerte', LEVEL_LABEL[c.level] + (c.overflow ? ' : ' + fmt(c.overflow) + ' palettes' : '')]], 80);
    doc.setFontSize(8); doc.setTextColor(90);
    const note = doc.splitTextToSize('Le calcul officiel intègre un forfait supplémentaire de 300 emplacements après le calcul du stock réel. Ce forfait représente une estimation d\'emplacements indisponibles et ne correspond pas à 300 palettes physiques identifiées.', W - 80);
    doc.text(note, 40, y - 4); y += note.length * 10 + 6; doc.setTextColor(0);
    y = T(['Volumes', 'Valeur'], [['Lignes Excel', fmt(n.lignesExcel)], ['Lignes valides', fmt(n.lignesValides)], ['Lignes exclues', fmt(n.lignesExclues)], ['Contenants distincts = palettes', fmt(n.palettes)], ['Emplacements physiques occupés', fmt(n.emplacementsOccupes)], ['Articles distincts', fmt(n.articlesDistincts)], ['Lots', fmt(n.lots)], ['Palettes Euro / UK / non identifiables', fmt(res.palletTypes.euro) + ' / ' + fmt(res.palletTypes.uk) + ' / ' + fmt(res.palletTypes.nonId)]], y);
    y = T(['Famille', 'Palettes', '% palettes', 'Quantité (toutes unités)'], res.families.map(f => [f.famille, fmt(f.palettes), pct(f.pct), fmt(f.qty)]), y);
    y = T(['Péremption', 'Lignes', 'Lots'], E.EXPIRY_ORDER.map(k => [k, fmt(res.expiryLinesCount[k]), fmt(res.expiryLotsCount[k])]), y);
    const imgs = state.charts.filter(ch => ch && ch.canvas).slice(0, 8);
    if (imgs.length) { doc.addPage(); let cy = 40, cx = 40; const w = (W - 100) / 2, h = w * 0.62; doc.setFontSize(13); doc.text('Graphiques', 40, 30); cy = 44;
      imgs.forEach((ch, i) => { try { const png = ch.canvas.toDataURL('image/png', 1); doc.addImage(png, 'PNG', cx, cy, w, h); } catch (e) { /* ignoré */ } if (i % 2 === 0) cx = 60 + w; else { cx = 40; cy += h + 12; if (cy + h > 800 && i < imgs.length - 1) { doc.addPage(); cy = 40; } } }); }
    doc.addPage(); T(['Contrôle de cohérence', 'Résultat'], res.checks.map(k => [k.name, k.pass ? 'OK' : 'ÉCHEC']), 40);
    saveFile('Tableau_de_bord_stock_' + state.cur.date + '.pdf', doc.output('arraybuffer'));
  }

  /* ------------------------------ RAPPORT DE DIRECTION (PDF) ------------------------------ */
  async function exportDirectionPDF() {
    if (!window.jspdf || !window.jspdf.jsPDF) { toast('Bibliothèque PDF indisponible.'); return; }
    const btn = $('#btnDir'); if (btn) { btn.disabled = true; btn.textContent = 'Génération du rapport…'; }
    try {
      try { await computeAlerts(); } catch (e) { /* alertes facultatives */ }
      const res = state.cur.res, c = res.capacity, a = c.adjusted, n = res.counts, cfg = res.config;
      const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' }), W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 40;
      const NAVY = [20, 33, 58], BLUE = [31, 78, 140], GREY = [102, 112, 133], AMBER = [232, 163, 23], LB = [47, 125, 209];
      const pt = x => plain(String(x === null || x === undefined ? '' : x)).replace(/≥/g, '>=').replace(/≤/g, '<=').replace(/→/g, '->').replace(/…/g, '...').replace(/×/g, 'x').replace(/[^\u0000-\u00ff\u2013\u2014\u2018\u2019\u201c\u201d\u20ac]/g, '');
      let y = 0;
      const need = h => { if (y + h > H - 50) { doc.addPage(); y = 50; } };
      const H1 = (t, sub) => { need(60); doc.setFillColor.apply(doc, BLUE); doc.rect(M, y, 4, 18, 'F'); doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor.apply(doc, NAVY); doc.text(pt(t), M + 12, y + 14); y += 26; if (sub) { doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor.apply(doc, GREY); const l = doc.splitTextToSize(pt(sub), W - 2 * M); doc.text(l, M, y); y += l.length * 11 + 4; } doc.setTextColor(0); };
      const P = (t, o) => { o = o || {}; doc.setFont('helvetica', o.bold ? 'bold' : 'normal'); doc.setFontSize(o.size || 9.5); doc.setTextColor.apply(doc, o.color || [40, 40, 40]); const l = doc.splitTextToSize(pt(t), W - 2 * M - (o.indent || 0)); need(l.length * 12 + 4); doc.text(l, M + (o.indent || 0), y); y += l.length * 12 + 4; doc.setTextColor(0); };
      const T = (head, body, o) => { o = o || {}; need(50); doc.autoTable({ head: [head.map(pt)], body: body.map(r => r.map(pt)), startY: y, styles: { fontSize: 9, cellPadding: 3.5, textColor: [30, 30, 30] }, headStyles: { fillColor: BLUE, textColor: 255 }, alternateRowStyles: { fillColor: [244, 247, 252] }, margin: { left: M, right: M, bottom: 50 }, columnStyles: o.cols || {} }); y = doc.lastAutoTable.finalY + 12; };
      const R = { halign: 'right' };
      const bar = (x, yy, w, h, parts, max) => { doc.setFillColor(232, 236, 243); doc.rect(x, yy, w, h, 'F'); let cx = x; parts.forEach(pp => { const pw = Math.max(0, Math.min(x + w - cx, pp.v / max * w)); if (pw > 0) { doc.setFillColor.apply(doc, pp.color); doc.rect(cx, yy, pw, h, 'F'); cx += pw; } }); };

      // En-tête
      doc.setFillColor.apply(doc, NAVY); doc.rect(0, 0, W, 92, 'F');
      doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.text('Rapport de direction', M, 42);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.text('Stock, capacité et qualité des données - Dashboard Analytics Stock', M, 60);
      doc.setFontSize(9); doc.setTextColor(190, 205, 230); doc.text(pt('Extraction : ' + (state.cur.fileName || '') + '  |  Date de l\'extraction : ' + fdate(state.cur.date) + '  |  Analyse arrêtée au ' + fdate(res.refDate)), M, 78);
      y = 116;

      // 1. Synthèse
      const levelTxt = { normal: 'Capacité maîtrisée', attention: 'ATTENTION - seuil de ' + cfg.thresholds.attention + ' % atteint', critique: 'CRITIQUE - seuil de ' + cfg.thresholds.critique + ' % atteint', atteinte: 'CAPACITÉ ATTEINTE (100 %)', depassement: 'DÉPASSEMENT DE CAPACITÉ' }[c.level];
      const lc = { normal: [31, 157, 107], attention: [232, 163, 23], critique: [226, 102, 31], atteinte: [210, 59, 59], depassement: [210, 59, 59] }[c.level];
      H1('1. Synthèse du stock');
      doc.setFillColor.apply(doc, lc); doc.roundedRect(M, y, W - 2 * M, 30, 4, 4, 'F'); doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
      doc.text(pt(levelTxt + ' : occupation officielle de ' + pct(a.rate) + (c.overflow ? ' (' + fmt(c.overflow) + ' palettes au-dessus de la capacité)' : '')), M + 12, y + 19); doc.setTextColor(0); y += 42;
      T(['Indicateur', 'Valeur'], [['Palettes réellement stockées (contenants distincts valides)', fmt(n.palettes)], ['Emplacements physiques occupés', fmt(n.emplacementsOccupes)], ['Articles distincts / lots', fmt(n.articlesDistincts) + ' / ' + fmt(n.lots)], ['Lignes de l\'extraction / valides / exclues', fmt(n.lignesExcel) + ' / ' + fmt(n.lignesValides) + ' / ' + fmt(n.lignesExclues)],
        ['Palettes vides exclues (lignes) : Europe / UK', fmt(res.emptyPalletLines.filter(x => x.type === 'Europe').length) + ' / ' + fmt(res.emptyPalletLines.filter(x => x.type === 'UK').length)]].map(r => r), { cols: { 1: R } });

      // 2. Capacité
      H1('2. Capacité et occupation officielle', 'Le stock réel et le forfait sont présentés séparément ; seule la ligne « Occupation officielle » est la référence.');
      T(['Calcul', 'Indicateur', 'Valeur'], [['1 - Stock réel', 'Palettes réellement occupées', fmt(n.palettes)], ['', 'Capacité restante avant forfait', fmt(c.real.remaining)], ['', 'Taux d\'occupation réel', pct(c.real.rate)],
        ['2 - Officiel', 'Stock réel', fmt(a.stockReel)], ['', 'Forfait ajouté une seule fois (' + (c.mode === 'zone' ? 'non appliqué : zone détaillée' : 'estimation') + ')', '+ ' + fmt(a.forfait)], ['', 'OCCUPATION OFFICIELLE', fmt(a.occupation) + ' / ' + fmt(c.capacity)], ['', 'Capacité restante', fmt(a.remaining)], ['', 'TAUX OFFICIEL', pct(a.rate)]], { cols: { 2: R } });
      need(60); const bw = W - 2 * M, mx = Math.max(c.capacity, a.occupation);
      bar(M, y, bw, 14, [{ v: a.stockReel, color: LB }, { v: a.forfait, color: AMBER }], mx);
      [cfg.thresholds.attention, cfg.thresholds.critique, 100].forEach(t => { const tx = M + bw * (c.capacity * t / 100) / mx; doc.setDrawColor(60); doc.setLineWidth(0.8); doc.line(tx, y - 3, tx, y + 17); doc.setFontSize(7); doc.setTextColor.apply(doc, GREY); doc.text(t + ' %', tx, y + 26, { align: 'center' }); });
      y += 36; doc.setFontSize(8.5); doc.setFillColor.apply(doc, LB); doc.rect(M, y - 7, 8, 8, 'F'); doc.setTextColor(60); doc.text(pt('Stock réel ' + fmt(a.stockReel)), M + 12, y); doc.setFillColor.apply(doc, AMBER); doc.rect(M + 130, y - 7, 8, 8, 'F'); doc.text(pt('Forfait ' + fmt(a.forfait)), M + 142, y); doc.text(pt('Capacité de référence : ' + fmt(c.capacity) + ' palettes'), M + 250, y); y += 14;
      P('Le forfait de ' + fmt(cfg.forfait) + ' est une estimation d\'emplacements indisponibles, ajoutée une seule fois après le calcul du stock réel. Il ne correspond pas à ' + fmt(cfg.forfait) + ' palettes physiques identifiées.' + (c.comparison ? ' Mode « zone détaillée » : ancienne méthode ' + fmt(c.comparison.ancienne.occupation) + ' (' + pct(c.comparison.ancienne.rate) + '), nouvelle méthode ' + fmt(c.comparison.nouvelle.occupation) + ' (' + pct(c.comparison.nouvelle.rate) + ').' : ''), { color: GREY, size: 8.5 });

      // 3. Familles
      need(40 + (res.families.length + 1) * 18 + res.families.filter(f => f.palettes).length * 14);
      H1('3. Répartition par famille');
      T(['Famille', 'Palettes', '% des palettes', 'Quantité (toutes unités)'], res.families.map(f => [f.famille, fmt(f.palettes), pct(f.pct), fmt(f.qty)]), { cols: { 1: R, 2: R, 3: R } });
      need(res.families.filter(f => f.palettes).length * 14 + 6); res.families.filter(f => f.palettes).forEach((f, i) => { doc.setFontSize(8.5); doc.setTextColor(60); doc.text(pt(f.famille), M, y + 8); bar(M + 100, y, W - 2 * M - 150, 9, [{ v: f.palettes, color: [[47, 125, 209], [31, 157, 107], [232, 163, 23], [123, 97, 209], [138, 148, 166], [210, 87, 107]][i % 6] }], n.palettes || 1); doc.text(pt(pct(f.pct)), W - M, y + 8, { align: 'right' }); y += 14; }); y += 6;

      // 4. Euro/UK et contenants
      const ptp = res.palletTypes, CA = E.analyzeContainers(res, null);
      H1('4. Palettes Euro / UK et types de contenants');
      T(['Type de palette', 'Palettes', '% des palettes identifiées'], [['Euro', fmt(ptp.euro), ptp.pctEuro === null ? 'indisponible' : pct(ptp.pctEuro)], ['UK', fmt(ptp.uk), ptp.pctUK === null ? 'indisponible' : pct(ptp.pctUK)], ['Non identifiable', fmt(ptp.nonId), '-'], ['Conflit de type', fmt(ptp.conflit), '-']], { cols: { 1: R, 2: R } });
      if (!res.ctypeConfigured) P('Types de contenants (EUR, UK, MP, HG...) : non identifiables, aucune règle de correspondance ni colonne de type dans les données. Les types ne sont jamais déduits sans règle (Paramètres).', { color: GREY });
      else T(['Type de contenant', 'Contenants distincts', '% du total', 'Quantité (toutes unités)'], CA.types.map(t => [t.type, fmt(t.containers), pct(t.pct), fmt(t.qty)]), { cols: { 1: R, 2: R, 3: R } });

      // 5. Blocages
      const BA = E.analyzeBlocking(res, null);
      H1('5. Analyse des blocages');
      if (!BA.available) P('Indisponible : la colonne « Type de blocage » n\'est pas présente dans cette extraction.', { color: GREY });
      else {
        T(['Indicateur', 'Valeur'], [['Palettes bloquées', fmt(BA.blockedPalettes) + (BA.totalContainers ? ' (' + pct(BA.blockedPalettes / BA.totalContainers * 100) + ' du stock)' : '')], ['Produits / lots concernés', fmt(BA.articles) + ' / ' + fmt(BA.lots)], ['Contenants à types de blocage multiples', fmt(BA.multiples)]], { cols: { 1: R } });
        if (BA.types.length) T(['Type de blocage', 'Palettes', '% des palettes bloquées', 'Produits', 'Lots'], BA.types.map(t => [t.type, fmt(t.palettes), pct(t.pct), fmt(t.articles), fmt(t.lots)]), { cols: { 1: R, 2: R, 3: R, 4: R } });
        const top = E.topBlockedProducts(res, null, 5); if (top.length) T(['Top produits bloqués', 'Description', 'Palettes bloquées'], top.map(r => [r.produit, r.description, fmt(r.palettes)]), { cols: { 2: R } });
        P('Durée de blocage : indisponible (l\'extraction ne contient pas de date de début de blocage ; aucune durée n\'est estimée).', { color: GREY, size: 8.5 });
      }

      // 6. Péremption
      H1('6. Péremption', 'Date de référence : ' + fdate(res.refDate) + '. Les lignes sans date ne sont jamais classées conformes.');
      T(['Catégorie', 'Lignes', 'Lots'], E.EXPIRY_ORDER.map(k => [k, fmt(res.expiryLinesCount[k]), fmt(res.expiryLotsCount[k])]), { cols: { 1: R, 2: R } });

      // 7. Comparaison historique
      H1('7. Comparaison avec l\'extraction précédente');
      const pe = prevEntry();
      if (!pe) P('Aucune extraction antérieure dans l\'historique : comparaison indisponible.', { color: GREY });
      else {
        const ps = pe.summary, d = (x, y2) => (y2 - x > 0 ? '+' : '') + fmt(y2 - x);
        const rows = [['Palettes stockées', fmt(ps.palettes), fmt(n.palettes), d(ps.palettes, n.palettes)], ['Occupation officielle', fmt(ps.occupationAjustee), fmt(a.occupation), d(ps.occupationAjustee, a.occupation)], ['Taux d\'occupation officiel', pct(ps.tauxOfficiel), pct(a.rate), (a.rate - ps.tauxOfficiel > 0 ? '+' : '') + (Math.round((a.rate - ps.tauxOfficiel) * 100) / 100).toString().replace('.', ',') + ' pt'], ['Articles distincts', fmt(ps.articles), fmt(n.articlesDistincts), d(ps.articles, n.articlesDistincts)]];
        try { const pp = await getProfile(pe); const cp = E.blockProfile(res); if (pp.available && cp.available) rows.push(['Palettes bloquées', fmt(pp.blocked), fmt(cp.blocked), d(pp.blocked, cp.blocked)]); else rows.push(['Palettes bloquées', 'indisponible', 'indisponible', '-']); } catch (e) { rows.push(['Palettes bloquées', 'indisponible', '-', '-']); }
        P('Extraction précédente : ' + (ps.fileName || '') + ' du ' + fdate(ps.date) + '. Chiffres de l\'ancienne extraction calculés avec les paramètres enregistrés avec elle.', { color: GREY, size: 8.5 });
        T(['Indicateur', 'Précédente', 'Actuelle', 'Évolution'], rows, { cols: { 1: R, 2: R, 3: R } });
      }

      // 8. Alertes et anomalies
      H1('8. Alertes et principales anomalies');
      const al = state.alerts ? state.alerts.list.filter(x => x.level !== 'info') : [];
      if (al.length) T(['Niveau', 'Alerte', 'Détail'], al.map(x => [x.level === 'critique' ? 'Critique' : 'Attention', x.title, x.detail]), { cols: { 0: { cellWidth: 55 }, 1: { cellWidth: 150 } } });
      else P('Aucune alerte critique ni avertissement sur les données disponibles.', { color: GREY });
      const ac = {}; res.anomalies.forEach(x => { const k = x.type + ' (' + x.severity + ')'; ac[k] = (ac[k] || 0) + 1; });
      const arows = Object.keys(ac).sort((p1, p2) => ac[p2] - ac[p1]).slice(0, 10).map(k => [k, fmt(ac[k])]);
      if (arows.length) T(['Type d\'anomalie', 'Occurrences'], arows, { cols: { 1: R } }); else P('Aucune anomalie détectée.', { color: GREY });
      const bad = res.checks.filter(k => !k.pass).length; P('Contrôles de cohérence des calculs : ' + (res.checks.length - bad) + ' / ' + res.checks.length + ' réussis' + (bad ? ' - ' + bad + ' ÉCHEC(S) À VÉRIFIER.' : '.'), { bold: true, size: 9 });

      const pages = doc.getNumberOfPages();
      for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor.apply(doc, GREY); doc.text(pt('Dashboard Analytics Stock - ' + (state.cur.fileName || '') + ' - extraction du ' + fdate(state.cur.date)), M, H - 24); doc.text('Page ' + i + ' / ' + pages, W - M, H - 24, { align: 'right' }); }
      saveFile('Rapport_de_direction_' + state.cur.date + '.pdf', doc.output('arraybuffer'));
    } catch (e) { console.error(e); toast('Rapport impossible : ' + (e && e.message || e)); Audit.log('Exportation', 'Rapport de direction', 'Échec : ' + (e && e.message || e)); }
    finally { if (btn) { btn.disabled = false; btn.textContent = 'Rapport de direction (PDF)'; } }
  }

  /* ------------------------------ graphiques ------------------------------ */
  function killCharts() { state.charts.forEach(c => { try { c.destroy(); } catch (e) { /* */ } }); state.charts = []; }
  const cssv = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  function chart(id, cfg) {
    const el = document.getElementById(id); if (!el) return;
    Chart.defaults.color = cssv('--muted'); Chart.defaults.borderColor = cssv('--line'); Chart.defaults.elements.arc.borderColor = cssv('--card'); Chart.defaults.font.family = cssv('--font');
    const enhanced = window.ChartAnalytics ? window.ChartAnalytics.enhanceConfig(cfg) : cfg;
    const ch = new Chart(el, enhanced); state.charts.push(ch); return ch;
  }
  function noData(id, msg) { const el = document.getElementById(id); if (el) el.parentNode.innerHTML = '<div class="empty">' + esc(msg) + '</div>'; }

  /* ------------------------------ navigation ------------------------------ */
  function buildNav() {
    const anomN = state.cur ? state.cur.res.anomalies.filter(a => a.severity === 'erreur').length : 0;
    const alN = state.alerts ? state.alerts.list.filter(a => a.level !== 'info').length : 0;
    $('#nav').innerHTML = PAGES.filter(p => !p.admin || Store.canWrite).map(p => '<a data-p="' + p.id + '" class="' + (state.page === p.id ? 'active' : '') + '"><span class="ico">' + p.ico + '</span>' + esc(p.label) + (p.id === 'anomalies' && anomN ? '<span class="badge">' + anomN + '</span>' : '') + (p.id === 'alertes' && alN ? '<span class="badge">' + alN + '</span>' : '') + '</a>').join('');
    $$('#nav a').forEach(a => { a.onclick = () => { location.hash = a.dataset.p; $('#sidebar').classList.remove('open'); }; });
    $('#sideFoot').innerHTML = state.cur ? '<b>' + esc(state.cur.fileName || 'Extraction') + '</b><br>Extraction du ' + fdate(state.cur.date) + '<br>' + fmt(state.cur.res.counts.palettes) + ' palettes' : 'Aucune extraction chargée';
  }
  function buildTopActions() {
    const H = state.history.slice().sort((a, b) => b.summary.date.localeCompare(a.summary.date) || b.created - a.created);
    $('#topActions').innerHTML = (Store.mode === 'shared' ? '' : '<span class="pill avertissement" title="La base partagée n\'est pas disponible : les données restent dans ce navigateur.">Mode local (ce navigateur)</span>') +
      (Store.mode === 'shared' ? '<button id="btnRefresh" type="button" title="Recharger les données depuis Supabase">Actualiser</button>' : '') +
      (H.length ? '<label class="small muted">Extraction <select id="extSel"><option value=""' + (!state.cur ? ' selected' : '') + '>Choisir dans l’historique…</option>' + H.map(h => '<option value="' + esc(h.id) + '"' + (state.cur && state.cur.id === h.id ? ' selected' : '') + '>' + fdate(h.summary.date) + ' – ' + esc(h.summary.fileName) + '</option>').join('') + '</select></label>' : '');
    const refresh = $('#btnRefresh');
    if (refresh) refresh.onclick = async () => {
      refresh.disabled = true;
      refresh.setAttribute('aria-busy', 'true');
      refresh.textContent = 'Actualisation…';
      try {
        state.history = await Store.list();
        state.cur = null;
        await ensureCur();
        if (logisticsLoadPromise) {
          const logistics = await logisticsLoadPromise;
          await logistics.reload();
        }
        if (window.KpiPilotageUI) window.KpiPilotageUI.invalidate();
        toast('Données actualisées depuis Supabase');
        go();
      } catch (error) {
        refresh.disabled = false;
        refresh.removeAttribute('aria-busy');
        refresh.textContent = 'Actualiser';
        toast('Actualisation impossible : ' + (error && error.message || error));
      }
    };
    const sel = $('#extSel'); if (sel) sel.onchange = () => { if (sel.value) openEntry(sel.value, true); };
    if (window.PILOTAGE_BACKEND && window.PILOTAGE_BACKEND.signOut) { const who = window.PILOTAGE_BACKEND.who ? window.PILOTAGE_BACKEND.who() : ''; $('#topActions').insertAdjacentHTML('beforeend', '<span class="small muted">' + esc(who) + '</span><button id="btnOut">Se déconnecter</button>'); $('#btnOut').onclick = async () => { try { await window.PILOTAGE_BACKEND.signOut(); } catch (e) { toast('Déconnexion impossible : ' + (e && e.message || e)); } }; }
  }
  function loadLogistics() {
    if (!logisticsLoadPromise) {
      logisticsLoadPromise = (async () => {
        const backend = window.PILOTAGE_BACKEND;
        if (!backend || !window.LogisticsExperimental || !window.LogisticsSupabaseStore) {
          throw new Error('Le module logistique avancé n’est pas chargé.');
        }
        const userId = backend.userId();
        const owners = Store.isAdmin ? await backend.listLogisticsOwners() : null;
        let ownerId = userId;
        if (owners) {
          try {
            const selected = sessionStorage.getItem('logistics-owner:' + userId);
            if (owners.some(owner => owner.id === selected)) ownerId = selected;
          } catch (error) { console.warn('Lecture du propriétaire logistique impossible :', error); }
        }
        await window.LogisticsExperimental.init(
          backend.createLogisticsStore(ownerId, { readOnly: ownerId !== userId }),
          ownerId, { owners, userId }
        );
        return window.LogisticsExperimental;
      })().catch(error => { logisticsLoadPromise = null; throw error; });
    }
    return logisticsLoadPromise;
  }
  function go() {
    const navigation = ++navigationSequence;
    const hash = location.hash || '#import';
    const id = hash.slice(1); const p = PAGES.find(x => x.id === id) || PAGES[0];
    const entry = currentRouteEntry();
    const sameEntry = !!(entry && entry.page === p.id && entry.index === routeIndex && hash === routeHash);
    if (routeIndex !== null) routeScrollPositions.set(routeIndex, window.scrollY);
    if (entry && entry.page === p.id && Number.isInteger(entry.index)) routeIndex = entry.index;
    else {
      routeIndex = routeIndex === null ? 0 : routeSequence + 1;
      saveRouteEntry(p.id, routeIndex, 0);
    }
    routeSequence = Math.max(routeSequence, routeIndex);
    const savedScroll = routeScrollPositions.has(routeIndex) ? routeScrollPositions.get(routeIndex)
      : entry && entry.page === p.id ? entry.scrollY : 0;
    const targetScroll = sameEntry ? window.scrollY : Math.max(0, Number(savedScroll) || 0);
    routeHash = hash;
    if (state.page === 'logistique' && p.id !== 'logistique' && window.LogiUI && window.LogiUI.destroy) window.LogiUI.destroy();
    if (state.page === 'kpi-pilotage' && p.id !== 'kpi-pilotage' && window.KpiPilotageUI) window.KpiPilotageUI.destroy();
    const isLogisticsPage = page => page === 'pilotage-logistique' || page.indexOf('logi-') === 0;
    if (isLogisticsPage(state.page) && !isLogisticsPage(p.id) && window.LogisticsExperimental) window.LogisticsExperimental.destroy();
    state.page = p.id; $('#pageTitle').textContent = p.label; killCharts(); buildNav(); buildTopActions();
    const pageBack = $('#pageBack');
    pageBack.hidden = !(p.needs || p.id === 'logistique' || p.id === 'kpi-pilotage' || isLogisticsPage(p.id));
    const current = currentRouteEntry();
    const hasAppPrevious = !!(current && current.index > 0);
    pageBack.title = hasAppPrevious ? 'Retour à la page précédente' : 'Retour à la liste des opérations';
    pageBack.setAttribute('aria-label', pageBack.title);
    pageBack.onclick = () => {
      const route = currentRouteEntry();
      if (route && route.page === state.page && route.index > 0) history.back();
      else if (state.page !== 'logi-operations') location.hash = 'logi-operations';
    };
    if (state.cur && p.id !== 'alertes') computeAlerts().then(() => { if (state.page !== 'alertes') buildNav(); }, () => {});
    const v = $('#view');
    if (p.admin && !Store.canWrite) { v.innerHTML = '<div class="card empty"><h2>Accès réservé</h2><p>Cette fonctionnalité est réservée aux administrateurs.</p></div>'; return; }
    if (p.needs && !state.cur) { v.innerHTML = '<div class="card empty"><h2>Aucune extraction sélectionnée</h2><p>Ouvrez une extraction depuis votre historique pour lancer les analyses.</p><button class="primary" id="goImport">Importer un fichier Stock Excel</button> <button id="goHistory">Choisir dans l’historique</button></div>'; $('#goImport').onclick = () => { location.hash = 'import-stock'; }; $('#goHistory').onclick = () => { location.hash = 'historique'; }; return; }
    if (isLogisticsPage(p.id)) {
      const page = p.id === 'pilotage-logistique' ? 'overview' : p.id.slice('logi-'.length);
      v.innerHTML = '<div class="loading-status" role="status">Chargement des données logistiques…</div>';
      loadLogistics().then(module => {
        if (navigation !== navigationSequence) return;
        module.render(page, v);
        window.scrollTo(0, targetScroll);
      }).catch(error => {
        if (navigation !== navigationSequence) return;
        v.innerHTML = '<div class="card"><h2>Chargement logistique impossible</h2><p>' + esc(error.message || error) + '</p><button id="retryLogistics">Réessayer</button></div>';
        $('#retryLogistics').onclick = go;
      });
      window.scrollTo(0, targetScroll);
      return;
    }
    ({ import: pImportHome, 'import-stock': pImport, logistique: v => window.LogiUI.render(v), 'kpi-pilotage': v => window.KpiPilotageUI.render(null, v), dashboard: pDashboard, stock: pStock, contenants: pContenants, blocage: pBlocage, occupation: pOccupation, emplacements: pEmplacements, familles: pFamilles, palettes: pPalettes, peremption: pPeremption, simulateur: pSimulateur, anomalies: pAnomalies, historique: pHistorique, parametres: pParametres, alertes: pAlertes, administration: pAdministration, journal: pJournal, utilisateurs: pUtilisateurs })[p.id](v);
    window.scrollTo(0, targetScroll);
  }
  function tabs(v, id, list, render) {
    const cur = state.tab[id] || list[0][0];
    v.insertAdjacentHTML('afterbegin', '<div class="tabs" id="tabs-' + id + '">' + list.map(t => '<button data-t="' + t[0] + '" class="' + (t[0] === cur ? 'active' : '') + '">' + esc(t[1]) + '</button>').join('') + '</div><div id="tabbody-' + id + '"></div>');
    const draw = () => { const t = state.tab[id] || list[0][0]; $$('#tabs-' + id + ' button').forEach(b => b.classList.toggle('active', b.dataset.t === t)); render(t, $('#tabbody-' + id)); };
    $$('#tabs-' + id + ' button').forEach(b => { b.onclick = () => { state.tab[id] = b.dataset.t; draw(); }; });
    draw();
  }

  /* ------------------------------ DASHBOARD ------------------------------ */
  function kpi(l, v, s, cls) { return '<div class="kpi ' + (cls || '') + '"><div class="l">' + esc(l) + '</div><div class="v">' + v + '</div>' + (s ? '<div class="s">' + s + '</div>' : '') + '</div>'; }
  function pDashboard(v) {
    const res = state.cur.res, c = res.capacity, a = c.adjusted, n = res.counts;
    const banner = { normal: ['✔', 'Capacité maîtrisée : ' + pct(a.rate) + ' d\'occupation officielle.'], attention: ['⚠', 'ATTENTION : occupation officielle de ' + pct(a.rate) + ' (seuil 90 %).'], critique: ['⛔', 'CRITIQUE : occupation officielle de ' + pct(a.rate) + ' (seuil 95 %).'], atteinte: ['⛔', 'CAPACITÉ ATTEINTE : 100 % de la capacité de ' + fmt(c.capacity) + ' palettes.'], depassement: ['⛔', 'DÉPASSEMENT DE CAPACITÉ : ' + fmt(c.overflow) + ' palette(s) au-delà de ' + fmt(c.capacity) + ' (' + pct(a.rate) + ').'] }[c.level];
    const pt = res.palletTypes;
    const CA = E.analyzeContainers(res, null), BA = E.analyzeBlocking(res, null);
    const extraK = kpi('Types de contenants', res.ctypeConfigured ? fmt(CA.types.filter(t => t.type !== 'Non identifié').length) : 'Non identifié', res.ctypeConfigured ? fmt(CA.nonIdentified) + ' contenant(s) non identifié(s)' : 'règles à configurer (page Analyse des contenants)') +
      kpi('Palettes bloquées', BA.available ? fmt(BA.blockedPalettes) : 'Indisponible', BA.available ? fmt(BA.lots) + ' lot(s) · ' + fmt(BA.articles) + ' produit(s)' : 'colonne « Type de blocage » absente', BA.blockedPalettes ? 'bad' : '');
    v.innerHTML =
      '<div class="banner ' + c.level + '"><span>' + banner[0] + '</span>' + banner[1] + '</div>' +
      (c.warning ? '<div class="note">' + esc(c.warning) + '</div>' : '') +
      (res.checks.some(k => !k.pass) ? '<div class="note bad"><b>Contrôle de cohérence en échec</b> – consultez Anomalies et exclusions &gt; Validation des calculs.</div>' : '') +
      '<div class="stat-row"><div class="st"><b>' + fmt(n.lignesExcel) + '</b>lignes Excel</div><div class="st"><b>' + fmt(n.lignesValides) + '</b>lignes valides</div><div class="st"><b>' + fmt(n.lignesExclues) + '</b>lignes exclues</div><div class="st"><b>' + fmt(n.contenantsDistincts) + '</b>contenants distincts</div><div class="st"><b>' + fmt(n.palettes) + '</b>palettes calculées</div><div class="st"><b>' + fmt(n.emplacementsOccupes) + '</b>emplacements physiques occupés</div></div>' +
      '<div class="grid kpis" style="margin:12px 0 18px">' +
      kpi('Capacité de référence', fmt(c.capacity), 'palettes') +
      kpi('Palettes réellement occupées', fmt(n.palettes), 'stock réel (contenants distincts)') +
      kpi('Forfait supplémentaire', fmt(a.forfait), c.mode === 'zone' ? 'non appliqué (zone détaillée)' : 'estimation, pas des palettes identifiées', 'forfait') +
      kpi('Occupation ajustée officielle', fmt(a.occupation), 'stock réel + forfait', 'official') +
      kpi('Capacité restante ajustée', fmt(a.remaining), 'sur ' + fmt(c.capacity), 'official') +
      kpi('Taux d\'occupation officiel', pct(a.rate), LEVEL_LABEL[c.level], 'official') +
      kpi('Dépassement de capacité', fmt(c.overflow), c.overflow ? 'palettes au-delà de la capacité' : 'aucun dépassement', c.overflow ? 'bad' : '') +
      kpi('Nombre de contenants', fmt(n.contenantsDistincts), 'distincts valides') +
      kpi('Emplacements physiques occupés', fmt(n.emplacementsOccupes), 'hors emplacements exclus') +
      kpi('Articles distincts', fmt(n.articlesDistincts), '') + kpi('Nombre de lots', fmt(n.lots), 'produit + lot') +
      kpi('Palettes Euro', pt.sourceDisponible ? fmt(pt.euro) : 'Indisponible', pt.sourceDisponible ? (pt.pctEuro === null ? '' : pct(pt.pctEuro) + ' des palettes identifiées') : 'à configurer (Paramètres)') +
      kpi('Palettes UK', pt.sourceDisponible ? fmt(pt.uk) : 'Indisponible', pt.sourceDisponible ? (pt.pctUK === null ? '' : pct(pt.pctUK) + ' des palettes identifiées') : 'à configurer (Paramètres)') + extraK + '</div>' +
      '<div class="grid cols2"><div class="calc"><h3>CALCUL 1 – STOCK RÉEL</h3><dl><dt>Palettes réellement occupées</dt><dd>' + fmt(n.palettes) + '</dd><dt>Capacité restante avant forfait</dt><dd>' + fmt(c.real.remaining) + '</dd><dt>Taux d\'occupation réel</dt><dd>' + pct(c.real.rate) + '</dd></dl></div>' +
      '<div class="calc official"><h3>CALCUL 2 – STOCK RÉEL + FORFAIT <span class="pill ' + c.level + '">OFFICIEL</span></h3><dl><dt>Stock réel</dt><dd>' + fmt(a.stockReel) + '</dd><dt>Forfait supplémentaire</dt><dd>+ ' + fmt(a.forfait) + '</dd><dt class="tot">Occupation ajustée</dt><dd class="tot">' + fmt(a.occupation) + '</dd><dt>Capacité restante ajustée</dt><dd>' + fmt(a.remaining) + '</dd><dt>Taux d\'occupation ajusté</dt><dd>' + pct(a.rate) + '</dd></dl></div></div>' +
      '<p class="muted small" style="margin:10px 0 18px">Le calcul officiel intègre un forfait supplémentaire de 300 emplacements après le calcul du stock réel. Ce forfait représente une estimation d\'emplacements indisponibles et ne correspond pas à 300 palettes physiques identifiées.</p>' +
      (c.comparison ? '<div class="card"><h3>Comparaison ancienne / nouvelle méthode</h3><p>Ancienne (réel + forfait de ' + fmt(res.config.forfait) + ') : <b>' + fmt(c.comparison.ancienne.occupation) + '</b> (' + pct(c.comparison.ancienne.rate) + ') — Nouvelle (zone détaillée) : <b>' + fmt(c.comparison.nouvelle.occupation) + '</b> (' + pct(c.comparison.nouvelle.rate) + ')</p></div>' : '') +
      '<div class="grid cols2">' + [['chFam', 'Répartition du stock par famille (palettes)'], ['chOcc', 'Taux d\'occupation officiel'], ['chCmp', 'Stock réel / stock ajusté'], ['chEU', 'Répartition Euro / UK'], ['chZone', 'Répartition du stock par zone (palettes)'], ['chTop', 'Top 10 des articles (quantité)'], ['chEvo', 'Évolution du stock entre les extractions'], ['chExp', 'Analyse des dates de péremption (lignes)'], ['chCt', 'Types de contenants (palettes)'], ['chBl', 'Palettes bloquées par type de blocage']].map(x => '<div class="card chart-card"><h3>' + x[1] + '</h3><div class="chart-wrap"><canvas id="' + x[0] + '"></canvas></div></div>').join('') + '</div>' +
      '<div class="card"><h2>Exports et rapports</h2>' + reportButtons() + '</div>';
    bindReports(v);
    // 1 familles
    const fam = res.families.filter(f => f.palettes > 0);
    if (fam.length) chart('chFam', { type: 'doughnut', data: { labels: fam.map(f => f.famille), datasets: [{ data: fam.map(f => f.palettes), backgroundColor: COLORS }] } }); else noData('chFam', 'Aucune famille identifiable.');
    // 2 occupation
    const rest = Math.max(0, a.remaining);
    chart('chOcc', { type: 'doughnut', data: { labels: ['Stock réel', 'Forfait', 'Capacité restante'], datasets: [{ data: [n.palettes, a.forfait, rest], backgroundColor: ['#2f7dd1', '#e8a317', cssv('--line2')] }] }, options: { circumference: 180, rotation: -90, cutout: '66%', plugins: { legend: { position: 'bottom' }, title: { display: true, text: pct(a.rate) + ' (officiel)', font: { size: 16 } } } } });
    // 3 comparaison
    chart('chCmp', { type: 'bar', data: { labels: ['Stock réel', 'Forfait', 'Occupation ajustée', 'Capacité'], datasets: [{ data: [n.palettes, a.forfait, a.occupation, c.capacity], backgroundColor: ['#2f7dd1', '#e8a317', '#1f4e8c', cssv('--line2')] }] }, options: { plugins: { legend: { display: false } } } });
    // 4 euro/uk
    if (pt.euro + pt.uk > 0) chart('chEU', { type: 'doughnut', data: { labels: ['Euro', 'UK', 'Non identifiables'].concat(pt.conflit ? ['Conflits'] : []), datasets: [{ data: [pt.euro, pt.uk, pt.nonId].concat(pt.conflit ? [pt.conflit] : []), backgroundColor: ['#2f7dd1', '#1f9d6b', cssv('--line2'), '#d23b3b'] }] } });
    else noData('chEU', 'Type de palette (Euro/UK) non identifiable dans ce fichier : configurez la correspondance dans Paramètres. Aucune valeur n\'est inventée.');
    // 5 zones
    const zs = res.zones.slice(0, 15);
    if (zs.length) chart('chZone', { type: 'bar', data: { labels: zs.map(z => z.zone), datasets: [{ label: 'Palettes', data: zs.map(z => z.palettes), backgroundColor: '#2f7dd1' }] }, options: { plugins: { legend: { display: false } } } }); else noData('chZone', 'Aucun emplacement.');
    // 6 top 10
    const top = res.articles.slice(0, 10);
    if (top.length) chart('chTop', { type: 'bar', data: { labels: top.map(t => t.produit + (t.unite ? ' (' + t.unite + ')' : '')), datasets: [{ label: 'Quantité', data: top.map(t => t.qty), backgroundColor: '#1f9d6b' }] }, options: { indexAxis: 'y', plugins: { legend: { display: false } } } }); else noData('chTop', 'Aucun article.');
    // 8 péremption
    if (res.columns.dlc === null || res.columns.dlc === undefined) noData('chExp', 'Colonne de date limite absente du fichier.');
    else chart('chExp', { type: 'bar', data: { labels: E.EXPIRY_ORDER, datasets: [{ label: 'Lignes', data: E.EXPIRY_ORDER.map(k => res.expiryLinesCount[k]), backgroundColor: E.EXPIRY_ORDER.map(k => EXP_COLORS[k]) }] }, options: { plugins: { legend: { display: false } } } });
    // 7 évolution
    const hist = state.history.slice().sort((x, y) => x.summary.date.localeCompare(y.summary.date) || x.created - y.created);
    if (hist.length >= 2) chart('chEvo', { type: 'line', data: { labels: hist.map(h => fdate(h.summary.date)), datasets: [{ label: 'Palettes réelles', data: hist.map(h => h.summary.palettes), borderColor: '#2f7dd1', tension: .25 }, { label: 'Occupation officielle (réel + forfait)', data: hist.map(h => h.summary.occupationAjustee), borderColor: '#1f4e8c', borderDash: [5, 4], tension: .25 }] } });
    else noData('chEvo', 'Importez au moins deux extractions pour voir l\'évolution.');
    // types de contenants et blocage
    if (CA.types.length && res.ctypeConfigured) chart('chCt', { type: 'doughnut', data: { labels: CA.types.map(t => t.type), datasets: [{ data: CA.types.map(t => t.palettes), backgroundColor: CA.types.map(colorFor) }] } });
    else noData('chCt', 'Type de contenant non identifiable : configurez les règles (Analyse des contenants). Aucun type n\'est inventé.');
    if (BA.available && BA.types.length) chart('chBl', { type: 'bar', data: { labels: BA.types.map(t => t.type), datasets: [{ label: 'Palettes', data: BA.types.map(t => t.palettes), backgroundColor: BA.types.map(colorFor) }] }, options: { plugins: { legend: { display: false } } } });
    else noData('chBl', BA.available ? 'Aucune palette bloquée dans cette extraction.' : 'Colonne « Type de blocage » absente du fichier.');
  }

  /* ------------------------------ IMPORTATION ------------------------------ */
  function pImportHome(v) {
    v.innerHTML = '<div class="card"><h2>Importation des fichiers</h2><p class="muted">Choisissez le type de fichier à traiter. Vos analyses restent disponibles dans votre historique pendant la navigation.</p><div class="grid cols2">' +
      '<div class="card"><h3>Stock Excel</h3><p>Importer un fichier de stock et lancer ses analyses.</p><button class="primary" id="homeStock">Importer Stock Excel</button></div>' +
      '<div class="card"><h3>REC · Réceptions</h3><p>Importer et consulter les indicateurs des réceptions.</p><button class="primary" id="homeRec">Importer un fichier REC</button></div>' +
      '<div class="card"><h3>EXP · Expéditions</h3><p>Importer et consulter les indicateurs des expéditions.</p><button class="primary" id="homeExp">Importer un fichier EXP</button></div>' +
      '<div class="card"><h3>Passation REC / EXP</h3><p>Importer ensemble les réceptions et les expéditions.</p><button class="primary" id="homePassation">Importer la passation</button></div>' +
      '<div class="card"><h3>Historique</h3><p>Consulter vos extractions conservées' + (Store.isAdmin ? ' et celles de tous les utilisateurs' : '') + ', puis choisir laquelle ouvrir.</p><button id="homeHistory">Accéder à l’historique</button></div></div></div>';
    $('#homeStock').onclick = () => { location.hash = 'import-stock'; };
    $('#homeRec').onclick = () => window.LogiUI.open('REC');
    $('#homeExp').onclick = () => window.LogiUI.open('EXP');
    $('#homePassation').onclick = () => { location.hash = 'logi-operations'; };
    $('#homeHistory').onclick = () => { location.hash = 'historique'; };
  }

  function pImport(v) {
    v.innerHTML = '<div class="card"><h2>1. Choisir le fichier Excel (.xlsx / .xls)</h2><div class="drop" id="drop"><p><b>Glissez le fichier ici</b> ou cliquez pour parcourir</p><p class="muted small">Le fichier est lu localement dans votre navigateur ; rien n\'est envoyé sur un serveur.</p><input type="file" id="file" accept=".xlsx,.xls,.xlsm" hidden></div></div><div id="impBody"></div>';
    const drop = $('#drop'), f = $('#file');
    drop.onclick = () => f.click(); f.onchange = () => f.files[0] && readFile(f.files[0]);
    drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); }; drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); e.dataTransfer.files[0] && readFile(e.dataTransfer.files[0]); };
    if (state.imp) renderImport();
  }
  function readFile(file) {
    const allowedExtensions = /\.(xlsx|xls)$/i;
    const maxBytes = 25 * 1024 * 1024;
    if (!allowedExtensions.test(file.name)) { toast('Format non pris en charge. Importez uniquement un fichier .xlsx ou .xls.'); return; }
    if (file.size > maxBytes) { toast('Fichier trop volumineux. Limite : 25 Mo.'); return; }
    if (file.size === 0) { toast('Le fichier est vide.'); return; }
    const rd = new FileReader();
    rd.onerror = () => toast('Lecture du fichier impossible.');
    rd.onload = async () => {
      try {
        const bytes = new Uint8Array(rd.result);
        const wb = XLSX.read(bytes, { type: 'array', cellDates: false });
        const sheets = wb.SheetNames.map(nm => { const rows = XLSX.utils.sheet_to_json(wb.Sheets[nm], { header: 1, raw: true, defval: '' }); const h = E.findHeaderRow(rows); const sc = Object.values(E.detectColumns((rows[h] || []).map(String))).filter(x => x !== null).length; return { name: nm, rows, h, score: sc }; });
        const best = sheets.reduce((b, s) => s.score > b.score ? s : b, sheets[0]);
        let fingerprint = '';
        if (window.crypto && window.crypto.subtle) {
          const digest = await window.crypto.subtle.digest('SHA-256', bytes);
          fingerprint = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
        }
        state.imp = { fileName: file.name, fileFingerprint: fingerprint, fileSize: file.size, sheets, sheet: best.name, headerRow: best.h, mapping: null, date: E.todayISO() };
        recomputeImport(true); renderImport();
      } catch (e) { toast('Fichier illisible : ' + e.message); }
    };
    rd.readAsArrayBuffer(file);
  }
  function curSheet() { return state.imp.sheets.find(s => s.name === state.imp.sheet); }
  function recomputeImport(autoMap) {
    const im = state.imp, sh = curSheet(); const headers = (sh.rows[im.headerRow] || []).map(x => String(x === undefined ? '' : x));
    im.headers = headers; if (autoMap || !im.mapping) im.mapping = E.detectColumns(headers);
    im.dataRows = sh.rows.slice(im.headerRow + 1); im.first = im.headerRow + 2;
    im.records = E.buildRecords(im.dataRows, im.mapping, im.first); im.val = E.validateImport(im.records, im.mapping);
  }
  function renderImport() {
    const im = state.imp, host = $('#impBody'); if (!host) return;
    const opt = (sel) => '<option value="">— non associée —</option>' + im.headers.map((h, i) => '<option value="' + i + '"' + (sel === i ? ' selected' : '') + '>' + esc((h || '(vide)') + '  [col. ' + (i + 1) + ']') + '</option>').join('');
    const fields = E.FIELDS.filter(f => f.key !== 'typePalette' || true);
    const prev = im.records.slice(0, 10);
    host.innerHTML =
      '<div class="card"><h2>2. Feuille et association des colonnes</h2><div class="row"><label>Feuille <select id="selSheet">' + im.sheets.map(s => '<option' + (s.name === im.sheet ? ' selected' : '') + '>' + esc(s.name) + '</option>').join('') + '</select></label>' +
      '<label>Ligne des en-têtes <input type="number" id="hdrRow" min="1" max="50" value="' + (im.headerRow + 1) + '" style="width:70px"></label><button id="btnRedetect">Re-détecter automatiquement</button><span class="muted small">' + esc(im.fileName) + ' – ' + fmt(im.dataRows.length) + ' ligne(s) de données</span></div>' +
      '<div class="map-grid" style="margin-top:12px">' + fields.map(f => '<div class="' + (f.required ? 'req' : '') + '"><label>' + esc(f.label) + '</label><select data-f="' + f.key + '">' + opt(im.mapping[f.key] === null ? null : im.mapping[f.key]) + '</select></div>').join('') + '</div></div>' +
      '<div class="card"><h2>3. Aperçu des données (10 premières lignes)</h2><div class="tbl-wrap"><table class="t"><thead><tr><th>Ligne</th>' + ['Emplacement', 'Produit', 'Description', 'Type produit', 'Statut', 'Quantité', 'Unité', 'DLC', 'Lot', 'Contenant'].map(h => '<th>' + h + '</th>').join('') + '</tr></thead><tbody>' +
      prev.map(r => '<tr><td>' + r.row + '</td><td>' + esc(r.emplacement) + '</td><td>' + esc(r.produit) + '</td><td>' + esc(r.description) + '</td><td>' + esc(r.typeProduit) + '</td><td>' + esc(r.status) + '</td><td class="num">' + (r.quantite === null ? '' : fmt(r.quantite)) + '</td><td>' + esc(r.unite) + '</td><td>' + esc(r.dlc ? fdate(r.dlc) : r.dlcRaw) + '</td><td>' + esc(r.lot) + '</td><td>' + esc(r.contenant) + '</td></tr>').join('') + '</tbody></table></div></div>' +
      '<div class="card"><h2>4. Rapport de validation</h2>' + (im.val.issues.length ? '<ul class="issues">' + im.val.issues.map(i => '<li><span class="pill ' + i.severity + '">' + i.severity + '</span> ' + esc(i.message) + '</li>').join('') + '</ul>' : '<p class="check-ok">✔ Aucune anomalie détectée dans les colonnes et formats.</p>') +
      '<div class="stat-row">' + Object.keys(im.val.stats.statuts).map(k => '<div class="st"><b>' + fmt(im.val.stats.statuts[k]) + '</b>statut : ' + esc(k) + '</div>').join('') + '</div>' +
      '<p class="muted small">Aucune donnée manquante n\'est remplacée par une valeur inventée.</p></div>' +
      '<div class="card"><h2>5. Lancer l\'analyse</h2><div class="row"><label>Date de l\'extraction ' + window.FrenchDateField.render('extDate', im.date, false) + '</label><button class="primary" id="btnRun"' + (im.val.blocking || !Store.canImport ? ' disabled' : '') + '>Calculer et enregistrer dans l\'historique</button>' + (im.val.blocking ? '<span class="check-ko">Associez les colonnes obligatoires (*) pour continuer.</span>' : '') + (!Store.canImport ? '<span class="check-ko">Votre compte ne peut pas importer de fichiers.</span>' : '') + '</div><p class="muted small">Chaque extraction est conservée dans l\'historique ; une ancienne extraction n\'est jamais écrasée sans votre confirmation.</p></div>';
    $('#selSheet').onchange = e => { const s = state.imp.sheets.find(x => x.name === e.target.value); im.sheet = s.name; im.headerRow = s.h; recomputeImport(true); renderImport(); };
    $('#hdrRow').onchange = e => { im.headerRow = Math.max(0, (+e.target.value || 1) - 1); recomputeImport(true); renderImport(); };
    $('#btnRedetect').onclick = () => { recomputeImport(true); renderImport(); };
    $$('select[data-f]', host).forEach(s => { s.onchange = () => { im.mapping[s.dataset.f] = s.value === '' ? null : +s.value; recomputeImport(false); renderImport(); }; });
    window.FrenchDateField.bind(host, 'extDate', iso => { im.date = iso || E.todayISO(); }, false);
    $('#btnRun').onclick = runAnalysis;
  }
  async function runAnalysis() {
    const im = state.imp;
    if (!Store.canImport) { toast('Votre compte ne peut pas importer de fichiers.'); return; }
    const btn = $('#btnRun'); if (btn) { btn.disabled = true; btn.textContent = 'Calcul et enregistrement…'; }
    try {
      const res = E.analyze(im.records, im.mapping, state.config);
      const summary = E.makeSummary(res, im.fileName, im.date);
      summary.fileFingerprint = im.fileFingerprint || '';
      summary.fileSize = im.fileSize || 0;
      const dup = state.history.find(h =>
        (im.fileFingerprint && h.summary.fileFingerprint === im.fileFingerprint) ||
        (!im.fileFingerprint && h.summary.fileName === im.fileName && h.summary.date === im.date)
      );
      let id = 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      if (dup && Store.canWrite && await askConfirm('Une extraction « ' + im.fileName + ' » du ' + fdate(im.date) + ' existe déjà dans l\'historique.', 'Remplacer', 'Conserver les deux')) id = dup.id;
      const entry = { id, created: Date.now(), summary, mapping: im.mapping, config: state.config, refDate: res.refDate, first: im.first };
      let saved = true;
      try { await Store.put(entry, im.dataRows); state.history = await Store.list(); (snapCache.delete(id), profCache.clear(), (state.alertsRes = null)); }
      catch (er) { saved = false; console.error(er); toast('Enregistrement impossible : ' + (er && er.message || er) + '. L\'analyse reste visible mais n\'est pas conservée.'); }
      state.cur = { id, fileName: im.fileName, date: im.date, rows: im.dataRows, first: im.first, mapping: im.mapping, res }; state.filter = E.emptyFilter();
      if (saved) toast('Analyse enregistrée : ' + fmt(res.counts.palettes) + ' palettes.');
      Audit.log('Importation d\'un fichier', im.fileName + ' · extraction du ' + fdate(im.date) + ' · ' + fmt(res.counts.lignesExcel) + ' lignes, ' + fmt(res.counts.palettes) + ' palettes', saved ? 'Réussi' : 'Échec de l\'enregistrement (analyse non conservée)');
      if (location.hash === '#dashboard') go(); else location.hash = 'dashboard';
    } catch (e) { console.error(e); Audit.log('Importation d\'un fichier', (im && im.fileName) || '', 'Échec d\'analyse : ' + e.message); toast('Erreur d\'analyse : ' + e.message); if (btn) { btn.disabled = false; btn.textContent = 'Calculer et enregistrer dans l\'historique'; } }
  }

  /* ------------------------------ STOCK GLOBAL ------------------------------ */
  function pStock(v) {
    const res = state.cur.res, D = datasets(res);
    v.innerHTML = '<div id="fbar"></div><div id="fbody"></div>';
    const draw = () => {
      const lines = E.filterLines(res, state.filter), arts = E.articlesFromLines(lines);
      $('#fbody').innerHTML = '';
      tabs($('#fbody'), 'stock', [['art', 'Stock global (articles) · ' + fmt(arts.length)], ['cont', 'Stock par contenant · ' + fmt(lines.length)]], (t, host) => {
        host.innerHTML = '<div class="card"><div id="tbl"></div></div>';
        if (t === 'art') makeTable($('#tbl'), 'articles', D.articles.cols, arts, { sheet: 'Stock global', empty: 'Aucun article pour ces filtres.' });
        else makeTable($('#tbl'), 'lignes', D.lignes.cols, lines, { sheet: 'Stock par contenant', empty: 'Aucune ligne pour ces filtres.' });
      });
      return new Set(lines.map(l => l.contenant)).size;
    };
    filterBar($('#fbar'), res, draw);
  }
  function pEmplacements(v) {
    const res = state.cur.res, D = datasets(res);
    const multi = res.locations.filter(l => l.containers > 1).length, over = res.locations.filter(l => l.over).length;
    v.innerHTML = '<div class="stat-row"><div class="st"><b>' + fmt(res.counts.emplacementsOccupes) + '</b>emplacements physiques occupés</div><div class="st"><b>' + fmt(res.counts.palettes) + '</b>contenants = palettes</div><div class="st"><b>' + fmt(multi) + '</b>emplacements multi-contenants</div><div class="st"><b>' + fmt(over) + '</b>dépassements de capacité</div></div>' +
      (multi && res.locations.some(l => l.containers > 1 && l.capacity === null) ? '<div class="note info">Certains emplacements d\'accumulation contiennent plusieurs contenants sans capacité configurée. Renseignez les capacités (2, 10, 35, 40…) dans <a href="#parametres">Paramètres</a> pour activer le contrôle de dépassement.</div>' : '') +
      '<div class="card"><div id="tbl"></div></div>';
    makeTable($('#tbl'), 'emplacements', D.emplacements.cols, D.emplacements.rows, { sheet: 'Stock par emplacement', rowClass: r => r.over ? 'row-bad' : '', filters: [{ key: 'ctrl', label: 'Contrôle', get: r => r.over ? 'Dépassement' : (r.capacity === null && r.containers > 1 ? 'Capacité à configurer' : 'OK'), options: ['OK', 'Dépassement', 'Capacité à configurer'] }, { key: 'zone', label: 'Zone', options: Array.from(new Set(res.locations.map(l => l.zone))).sort() }] });
  }
  function pFamilles(v) {
    const res = state.cur.res, D = datasets(res);
    v.innerHTML = (res.columns.typeProduit === null || res.columns.typeProduit === undefined ? '<div class="note">Colonne « Type de produit » absente : familles non identifiables.</div>' : '') +
      (res.mpAbsent ? '<div class="note info">Aucune valeur du fichier n\'est associée à la famille MP : aucune classification MP n\'est inventée. Associez-la dans Paramètres si elle existe.</div>' : '') +
      (Object.keys(res.unmappedTypes).length ? '<div class="note">Types de produit non classés (à associer dans Paramètres) : ' + Object.keys(res.unmappedTypes).map(k => '<b>' + esc(k) + '</b> (' + res.unmappedTypes[k] + ' lignes)').join(', ') + '</div>' : '') +
      '<div class="grid cols2"><div class="card"><h2>Répartition des palettes</h2><div class="chart-wrap"><canvas id="chF"></canvas></div></div><div class="card"><h2>Évolution entre deux extractions</h2><div id="evo"></div></div></div><div class="card"><div id="tbl"></div></div>';
    makeTable($('#tbl'), 'familles', D.familles.cols.map(c => c.key === 'pct' ? Object.assign({}, c, { html: r => pct(r.pct) }) : c), D.familles.rows, { sheet: 'Stock par famille' });
    const fam = res.families.filter(f => f.palettes > 0);
    if (fam.length) chart('chF', { type: 'doughnut', data: { labels: fam.map(f => f.famille), datasets: [{ data: fam.map(f => f.palettes), backgroundColor: COLORS }] } }); else noData('chF', 'Aucune famille identifiable.');
    const others = state.history.filter(h => h.id !== state.cur.id).sort((x, y) => y.summary.date.localeCompare(x.summary.date));
    if (!others.length) $('#evo').innerHTML = '<div class="empty">Importez une autre extraction pour comparer.</div>';
    else {
      $('#evo').innerHTML = '<label>Comparer à <select id="evoSel">' + others.map(h => '<option value="' + h.id + '">' + fdate(h.summary.date) + ' – ' + esc(h.summary.fileName) + '</option>').join('') + '</select></label><div id="evoT"></div>';
      const draw = async () => { const h = others.find(x => x.id === $('#evoSel').value); $('#evoT').innerHTML = '<div class="empty">Chargement…</div>'; let hs; try { hs = await getSnapshot(h.id); } catch (e) { $('#evoT').innerHTML = '<div class="note bad">Lecture impossible.</div>'; return; } const cur = E.makeSnapshot(res).families; const names = Array.from(new Set(Object.keys(hs.families).concat(Object.keys(cur))));
        $('#evoT').innerHTML = '<table class="t"><thead><tr><th>Famille</th><th class="num">Avant</th><th class="num">Maintenant</th><th class="num">Écart</th></tr></thead><tbody>' + names.map(nm => { const a = (hs.families[nm] || { palettes: 0 }).palettes, b = (cur[nm] || { palettes: 0 }).palettes; return '<tr><td>' + esc(nm) + '</td><td class="num">' + fmt(a) + '</td><td class="num">' + fmt(b) + '</td><td class="num">' + (b - a > 0 ? '+' : '') + fmt(b - a) + '</td></tr>'; }).join('') + '</tbody></table>'; };
      $('#evoSel').onchange = draw; draw();
    }
  }
  function pPalettes(v) {
    const res = state.cur.res, pt = res.palletTypes, D = datasets(res);
    v.innerHTML = (!pt.sourceDisponible ? '<div class="note bad"><b>Type de palette non identifiable.</b> Le fichier ne contient pas de colonne de type de support et aucune table de correspondance n\'est configurée. Les palettes 10180 / 10179 sont des palettes <u>vides</u> exclues : elles ne servent jamais à déduire le type. Configurez la correspondance dans <a href="#parametres">Paramètres</a> (code produit = Euro / UK).</div>' : (pt.nonId ? '<div class="note">' + fmt(pt.nonId) + ' palette(s) dont le type n\'est pas identifiable.</div>' : '')) +
      '<div class="grid kpis" style="margin-bottom:16px">' + kpi('Palettes Euro', fmt(pt.euro), pt.pctEuro === null ? '' : pct(pt.pctEuro) + ' des palettes identifiées') + kpi('Palettes UK', fmt(pt.uk), pt.pctUK === null ? '' : pct(pt.pctUK) + ' des palettes identifiées') + kpi('Non identifiables', fmt(pt.nonId), 'jamais inventées') + (pt.conflit ? kpi('Conflits', fmt(pt.conflit), 'types contradictoires', 'bad') : '') + '</div><div class="card"><div id="tbl"></div></div>';
    makeTable($('#tbl'), 'palettesType', D.palettesType.cols, D.palettesType.rows, { sheet: 'Palettes Euro-UK', filters: [{ key: 'ptype', label: 'Type', options: ['Euro', 'UK', 'Non identifiable', 'Conflit'] }, { key: 'family', label: 'Famille', options: Array.from(new Set(res.containers.map(c => c.family))).sort() }] });
  }
  function pPeremption(v) {
    const res = state.cur.res, D = datasets(res);
    if (res.columns.dlc === null || res.columns.dlc === undefined) { v.innerHTML = '<div class="note bad">Colonne « Date limite consom » absente du fichier : analyse de péremption indisponible.</div>'; return; }
    const expiryShares = window.ChartAnalytics.percentages(E.EXPIRY_ORDER.map(k => res.expiryLinesCount[k]));
    v.innerHTML = '<p class="muted small">Date de référence : ' + fdate(res.refDate) + '. Périmé : avant cette date ; Critique ≤ 30 j ; Urgent ≤ 90 j ; À surveiller ≤ 6 mois ; Conforme au-delà ; « Sans date » n\'est jamais considéré conforme.</p><div class="grid kpis" style="margin-bottom:16px">' +
      E.EXPIRY_ORDER.map((k, i) => '<div class="kpi" style="border-left-color:' + EXP_COLORS[k] + ';cursor:pointer" data-cat="' + k + '"><div class="l">' + k + '</div><div class="v">' + fmt(res.expiryLinesCount[k]) + '</div><div class="s">' + pct(expiryShares[i]) + ' des lignes · ' + fmt(res.expiryLotsCount[k]) + ' lot(s) distinct(s)</div></div>').join('') + '</div>' +
      '<div class="grid cols2"><div class="card"><div class="chart-wrap"><canvas id="chP"></canvas></div></div><div class="card"><div class="note info">Cliquez sur une catégorie pour filtrer le tableau.</div></div></div><div class="card"><div id="tbl"></div></div>';
    chart('chP', { type: 'bar', data: { labels: E.EXPIRY_ORDER, datasets: [{ label: 'Lignes', data: E.EXPIRY_ORDER.map(k => res.expiryLinesCount[k]), backgroundColor: E.EXPIRY_ORDER.map(k => EXP_COLORS[k]) }] }, options: { plugins: { legend: { display: false } } } });
    const t = makeTable($('#tbl'), 'peremption', D.peremption.cols, D.peremption.rows, { sheet: 'Péremption', rowClass: r => (r.categorie === 'Périmé' || r.categorie === 'Critique') ? 'row-bad' : (r.categorie === 'Urgent' ? 'row-warn' : ''), filters: [{ key: 'categorie', label: 'Catégorie', options: E.EXPIRY_ORDER }] });
    $$('[data-cat]', v).forEach(k => { k.onclick = () => t.setFilter('categorie', k.dataset.cat); });
  }

  /* ------------------------ filtres communs (vues, jamais les données) ------------------------ */
  function filterBar(host, res, onChange) {
    const o = E.filterOptions(res), f = state.filter;
    ['fam', 'ctype', 'bcat', 'zone'].forEach(k => { if (f[k] && !o[k].includes(f[k])) f[k] = ''; });
    const sel = (k, label, opts) => '<select data-k="' + k + '" aria-label="' + label + '"><option value="">' + label + ' : tous</option>' + opts.map(x => '<option value="' + esc(x) + '"' + (f[k] === x ? ' selected' : '') + '>' + esc(x) + '</option>').join('') + '</select>';
    const txt = (k, ph) => '<input data-k="' + k + '" type="search" placeholder="' + ph + '" value="' + esc(f[k]) + '" style="width:150px" aria-label="' + ph + '">';
    host.innerHTML = '<div class="card fbar"><div class="row">' + sel('fam', 'Famille', o.fam) + sel('ctype', 'Type de contenant', o.ctype) + (res.blockAvailable ? sel('bcat', 'Type de blocage', o.bcat) : '') + sel('zone', 'Zone', o.zone) +
      txt('loc', 'Emplacement contient…') + txt('prod', 'Produit / description…') + txt('lot', 'Lot…') + '<button data-reset>Réinitialiser</button><span class="small muted" id="fcount"></span></div></div>';
    const total = new Set(res.valid.filter(r => r.contenant).map(r => r.contenant)).size;
    const run = () => { killCharts(); const n = onChange(); $('#fcount').textContent = (n === undefined ? '' : fmt(n) + ' palette(s) sur ' + fmt(total)) + (Object.values(f).some(Boolean) ? ' · filtres actifs' : ''); };
    let t;
    $$('[data-k]', host).forEach(el => { const k = el.dataset.k; if (el.tagName === 'SELECT') el.onchange = () => { f[k] = el.value; run(); }; else el.oninput = () => { f[k] = el.value; clearTimeout(t); t = setTimeout(run, 250); }; });
    $('[data-reset]', host).onclick = () => { state.filter = E.emptyFilter(); filterBar(host, res, onChange); };
    run();
  }
  const brk = (o, shares) => {
    const keys = Object.keys(o || {}).sort((a, b) => o[b] - o[a]);
    const parts = shares ? window.ChartAnalytics.percentages(keys.map(k => o[k])) : [];
    return keys.map((k, i) => k + ' : ' + fmt(o[k]) + (shares ? ' (' + pct(parts[i]) + ')' : '')).join(' ; ');
  };
  const colorFor = (label, i) => label === 'Non identifié' ? '#8a94a6' : (label === 'Types multiples' ? '#d2576b' : (label === 'Sans blocage' ? '#1f9d6b' : (label === 'Non renseigné' ? '#b6bfcf' : COLORS[i % COLORS.length])));
  function cssCfg() { return Object.assign({}, state.config); }
  async function addCtRule(prefix) {
    if (!Store.canWrite) return toast('Réservé aux éditeurs.');
    state.config.containerTypeRules = (state.config.containerTypeRules || []).filter(r => !(r.match === prefix && (r.mode || 'prefix') === 'prefix')).concat([{ match: prefix, mode: 'prefix', type: prefix }]);
    if (await saveConfigNow()) applyConfig();
  }

  /* ----------------------------- ANALYSE DES CONTENANTS ----------------------------- */
  function pContenants(v) {
    const res = state.cur.res;
    const unid = !res.ctypeConfigured;
    const nonIdAll = Object.keys(res.containerMeta).filter(k => res.containerMeta[k].ctype === 'Non identifié').length;
    v.innerHTML = (unid ? '<div class="note"><b>Type de contenant non identifiable.</b> Le fichier ne contient pas de colonne de type et aucune règle n\'est configurée : tous les contenants sont classés « Non identifié ». Les types ne sont jamais déduits sans règle. ' +
      (res.containerPrefixes.length ? 'Préfixes présents dans la colonne « Contenant » (à valider par vous) :' : '') + '</div>' : '') +
      (res.containerPrefixes.length && (unid || nonIdAll > 0) ? '<details class="card"' + (nonIdAll > 0 ? ' open' : '') + '><summary><b>Préfixes détectés dans les codes contenant</b> <span class="muted small">(créer une règle de correspondance en un clic, modifiable dans Paramètres)</span></summary><div class="tbl-wrap" style="margin-top:10px"><table class="t"><thead><tr><th>Préfixe</th><th class="num">Contenants</th><th>Règle</th></tr></thead><tbody>' +
        res.containerPrefixes.map(p => '<tr><td>' + esc(p.prefix) + '</td><td class="num">' + fmt(p.containers) + '</td><td>' + (p.prefix.startsWith('(') ? '' : (Store.canWrite ? '<button data-pref="' + esc(p.prefix) + '">Utiliser « ' + esc(p.prefix) + ' » comme type</button>' : '<span class="muted small">éditeur requis</span>')) + '</td></tr>').join('') + '</tbody></table></div></details>' : '') +
      '<div id="fbar"></div><div id="fbody"></div>';
    $$('[data-pref]', v).forEach(b => { b.onclick = () => addCtRule(b.dataset.pref); });
    const draw = () => {
      const A = E.analyzeContainers(res, state.filter), top = A.types.slice(0, 6);
      $('#fbody').innerHTML = '<div class="grid kpis" style="margin-bottom:16px">' + kpi('Palettes (contenants distincts)', fmt(A.total), 'selon les filtres actifs') + top.map(t => kpi(t.type, fmt(t.palettes), pct(t.pct) + ' · ' + fmt(t.articles) + ' article(s)', t.type === 'Non identifié' ? 'bad' : '')).join('') + '</div>' +
        '<div class="grid cols2"><div class="card chart-card"><h3>Répartition des types de contenants</h3><div class="chart-wrap"><canvas id="chCtPie"></canvas></div></div><div class="card chart-card"><h3>Comparaison des types (palettes)</h3><div class="chart-wrap"><canvas id="chCtBar"></canvas></div></div></div>' +
        '<div class="card"><div id="ctTabs"></div></div>';
      if (A.types.length) {
        const labels = A.types.map(t => t.type), cols = labels.map(colorFor);
        chart('chCtPie', { type: 'doughnut', data: { labels, datasets: [{ data: A.types.map(t => t.palettes), backgroundColor: cols }] } });
        chart('chCtBar', { type: 'bar', data: { labels, datasets: [{ label: 'Palettes', data: A.types.map(t => t.palettes), backgroundColor: cols }] }, options: { plugins: { legend: { display: false } } } });
      } else { noData('chCtPie', 'Aucune donnée pour ces filtres.'); noData('chCtBar', 'Aucune donnée pour ces filtres.'); }
      tabs($('#ctTabs'), 'ct', [['types', 'Détail par type'], ['cross', 'Analyses croisées'], ['list', 'Liste des contenants']], (t, host) => {
        host.innerHTML = '<div id="tbl"></div>';
        if (t === 'types') makeTable($('#tbl'), 'ctypes', [
          { key: 'type', label: 'Code / type de contenant' }, { key: 'containers', label: 'Contenants distincts', num: true }, { key: 'palettes', label: 'Palettes', num: true }, { key: 'pct', label: '% du total', num: true, html: r => pct(r.pct) },
          { key: 'qty', label: 'Quantité (toutes unités)', num: true }, { key: 'u', label: 'Détail par unité', val: r => brk(r.units) }, { key: 'articles', label: 'Articles', num: true },
          { key: 'fam', label: 'Répartition par famille (palettes)', val: r => brk(r.byFam, true) }, { key: 'zone', label: 'Répartition par zone (palettes)', val: r => brk(r.byZone, true) }], A.types, { sheet: 'Types de contenants', empty: 'Aucun type.' });
        else if (t === 'cross') drawCross(host, res);
        else makeTable($('#tbl'), 'ctlist', [
          { key: 'id', label: 'Contenant' }, { key: 'type', label: 'Type', val: r => res.containerMeta[r.id].ctype }, { key: 'fam', label: 'Famille', val: r => r.fams.size === 1 ? Array.from(r.fams)[0] : 'MIXTE' },
          { key: 'locs', label: 'Emplacement(s)', val: r => Array.from(r.locs).join(' | ') }, { key: 'zone', label: 'Zone', val: r => Array.from(r.zones).join(' | ') }, { key: 'nl', label: 'Lignes', num: true, val: r => r.lines.length }, { key: 'qty', label: 'Quantité', num: true }, { key: 'u', label: 'Unités', val: r => brk(r.units) }],
          A.containers, { sheet: 'Contenants', filters: [{ key: 'type', label: 'Type', get: r => res.containerMeta[r.id].ctype, options: Array.from(new Set(A.containers.map(c => res.containerMeta[c.id].ctype))).sort() }, { key: 'fam', label: 'Famille', get: r => r.fams.size === 1 ? Array.from(r.fams)[0] : 'MIXTE', options: Array.from(new Set(A.containers.map(c => c.fams.size === 1 ? Array.from(c.fams)[0] : 'MIXTE'))).sort() }] });
      });
      return A.total;
    };
    filterBar($('#fbar'), res, draw);
  }

  /* --------------------------- ANALYSE DES TYPES DE BLOCAGE --------------------------- */
  function pBlocage(v) {
    const res = state.cur.res;
    if (!res.blockAvailable) { v.innerHTML = '<div class="note bad"><b>Donnée indisponible.</b> La colonne « Type de blocage » n\'est pas associée dans cette extraction. Associez-la dans Importation Excel pour activer cette analyse.</div>'; return; }
    v.innerHTML = '<div class="note info">Un contenant est compté une seule fois, même s\'il apparaît sur plusieurs lignes. S\'il porte plusieurs types de blocage, il est classé « Types multiples » (aucun type n\'est choisi arbitrairement) et signalé dans les anomalies. Cette analyse ne modifie pas le stock exploitable ni le calcul officiel.</div><div id="fbar"></div><div id="fbody"></div>';
    const draw = () => {
      const B = E.analyzeBlocking(res, state.filter), tot = B.totalContainers;
      $('#fbody').innerHTML = '<div class="grid kpis" style="margin-bottom:16px">' + kpi('Contenants bloqués', fmt(B.blockedContainers), 'distincts') + kpi('Palettes bloquées', fmt(B.blockedPalettes), tot ? pct(B.blockedPalettes / tot * 100) + ' des ' + fmt(tot) + ' palettes (filtres actifs)' : '', B.blockedPalettes ? 'bad' : '') +
        kpi('Produits concernés', fmt(B.articles), '') + kpi('Lots concernés', fmt(B.lots), 'produit + lot') + kpi('Quantité bloquée', fmt(B.qty), 'toutes unités confondues') + kpi('Types multiples', fmt(B.multiples), 'contenants à vérifier', B.multiples ? 'forfait' : '') +
        kpi('Sans blocage', fmt(B.other['Sans blocage'] || 0), 'valeurs déclarées « sans blocage »') + kpi('Non renseigné', fmt(B.other['Non renseigné'] || 0), 'cellule vide') + '</div>' +
        '<div class="grid cols2"><div class="card chart-card"><h3>Palettes bloquées par type de blocage</h3><div class="chart-wrap"><canvas id="chBlPie"></canvas></div></div><div class="card chart-card"><h3>Comparaison des types de blocage</h3><div class="chart-wrap"><canvas id="chBlBar"></canvas></div></div></div><div class="card"><div id="blTabs"></div></div>';
      if (B.types.length) {
        const labels = B.types.map(t => t.type), cols = labels.map(colorFor);
        chart('chBlPie', { type: 'doughnut', data: { labels, datasets: [{ data: B.types.map(t => t.palettes), backgroundColor: cols }] } });
        chart('chBlBar', { type: 'bar', data: { labels, datasets: [{ label: 'Palettes', data: B.types.map(t => t.palettes), backgroundColor: cols }, { label: 'Produits', data: B.types.map(t => t.articles), backgroundColor: '#8a94a6' }] } });
      } else { noData('chBlPie', 'Aucune palette bloquée pour ces filtres.'); noData('chBlBar', 'Aucune palette bloquée pour ces filtres.'); }
      tabs($('#blTabs'), 'bl', [['types', 'Classement des types'], ['top', 'Top 10 produits bloqués'], ['cmp', 'Comparaison avec une extraction antérieure'], ['dur', 'Durée de blocage'], ['cont', 'Contenants bloqués (' + fmt(B.contRows.length) + ')'], ['lines', 'Détail des lignes (' + fmt(B.lineRows.length) + ')'], ['art', 'Articles et lots (' + fmt(B.artRows.length) + ')']], (t, host) => {
        host.innerHTML = '<div id="tbl"></div>';
        if (t === 'types') makeTable($('#tbl'), 'bltypes', [{ key: 'rang', label: 'Rang', num: true }, { key: 'type', label: 'Type de blocage' }, { key: 'palettes', label: 'Palettes', num: true }, { key: 'pct', label: '% des palettes bloquées', num: true, html: r => pct(r.pct) }, { key: 'articles', label: 'Produits', num: true }, { key: 'lots', label: 'Lots', num: true },
          { key: 'qty', label: 'Quantité (toutes unités)', num: true }, { key: 'fam', label: 'Par famille', val: r => brk(r.byFam, true) }, { key: 'zone', label: 'Par zone', val: r => brk(r.byZone, true) }], B.types.map((t, i) => Object.assign({ rang: i + 1 }, t)), { sheet: 'Types de blocage', empty: 'Aucune palette bloquée.' });
        else if (t === 'top') makeTable($('#tbl'), 'bltop', [{ key: 'rang', label: 'Rang', num: true }, { key: 'produit', label: 'Produit' }, { key: 'description', label: 'Description' }, { key: 'famille', label: 'Famille' }, { key: 'palettes', label: 'Palettes bloquées', num: true }, { key: 'lots', label: 'Lots', num: true }, { key: 'qty', label: 'Quantité', num: true }, { key: 'blocages', label: 'Type(s) de blocage' }], E.topBlockedProducts(res, state.filter, 10).map((r, i) => Object.assign({ rang: i + 1 }, r)), { sheet: 'Top 10 produits bloqués', empty: 'Aucun produit bloqué pour ces filtres.', pageSize: 10 });
        else if (t === 'cmp') drawBlockCompare(host, res);
        else if (t === 'dur') drawBlockDuration(host, res, B);
        else if (t === 'cont') makeTable($('#tbl'), 'blcont', [{ key: 'contenant', label: 'Contenant' }, { key: 'ctype', label: 'Type de contenant' }, { key: 'famille', label: 'Famille' }, { key: 'blocage', label: 'Type(s) de blocage', html: r => esc(r.blocage) + (r.multiple ? ' <span class="pill avertissement">multiples</span>' : '') },
          { key: 'produits', label: 'Produits', num: true }, { key: 'lots', label: 'Lots', num: true }, { key: 'lignes', label: 'Lignes', num: true }, { key: 'emplacement', label: 'Emplacement(s)' }, { key: 'qty', label: 'Quantité', num: true }], B.contRows, { sheet: 'Contenants bloqués', empty: 'Aucun contenant bloqué.', rowClass: r => r.multiple ? 'row-warn' : '' });
        else if (t === 'lines') makeTable($('#tbl'), 'bllines', [{ key: 'contenant', label: 'Contenant' }, { key: 'ctype', label: 'Type contenant' }, { key: 'produit', label: 'Produit' }, { key: 'description', label: 'Description' }, { key: 'famille', label: 'Famille' }, { key: 'lot', label: 'Lot' }, { key: 'qty', label: 'Quantité', num: true }, { key: 'unite', label: 'Unité' },
          { key: 'emplacement', label: 'Emplacement' }, { key: 'blocage', label: 'Type de blocage' }, { key: 'dateReception', label: 'Date de réception', val: r => r.dateReception ? fdate(r.dateReception) : '' }, { key: 'dlc', label: 'Date limite conso.', val: r => r.dlc ? fdate(r.dlc) : '' }], B.lineRows, { sheet: 'Lignes bloquées', empty: 'Aucune ligne.' });
        else makeTable($('#tbl'), 'blart', [{ key: 'produit', label: 'Produit' }, { key: 'description', label: 'Description' }, { key: 'famille', label: 'Famille' }, { key: 'lot', label: 'Lot' }, { key: 'qty', label: 'Quantité', num: true }, { key: 'unite', label: 'Unité' }, { key: 'palettes', label: 'Palettes', num: true }, { key: 'blocages', label: 'Type(s) de blocage' }], B.artRows, { sheet: 'Articles et lots bloqués', empty: 'Aucun article.' });
      });
      return B.totalContainers;
    };
    filterBar($('#fbar'), res, draw);
  }

  /* ------------------------------ OCCUPATION DE L'ENTREPÔT ------------------------------ */
  function pOccupation(v) {
    const res = state.cur.res, c = res.capacity, a = c.adjusted, n = res.counts, cap = c.capacity;
    const w = x => Math.min(100, Math.max(0, x / cap * 100));
    const thr = [['Attention', res.config.thresholds.attention], ['Critique', res.config.thresholds.critique], ['Capacité atteinte', 100]];
    const hist = state.history.slice().sort((x, y) => x.summary.date.localeCompare(y.summary.date) || x.created - y.created);
    v.innerHTML = '<div class="banner ' + c.level + '"><span>' + (c.level === 'normal' ? '✔' : '⚠') + '</span>' + LEVEL_LABEL[c.level] + ' · occupation officielle ' + pct(a.rate) + (c.overflow ? ' · dépassement de ' + fmt(c.overflow) + ' palette(s)' : '') + '</div>' + (c.warning ? '<div class="note">' + esc(c.warning) + '</div>' : '') +
      '<div class="grid cols2"><div class="calc"><h3>CALCUL 1 – STOCK RÉEL</h3><dl><dt>Palettes réellement occupées</dt><dd>' + fmt(n.palettes) + '</dd><dt>Emplacements physiques occupés</dt><dd>' + fmt(n.emplacementsOccupes) + '</dd><dt>Capacité restante avant forfait</dt><dd>' + fmt(c.real.remaining) + '</dd><dt>Taux d\'occupation réel</dt><dd>' + pct(c.real.rate) + '</dd></dl></div>' +
      '<div class="calc official"><h3>CALCUL 2 – STOCK RÉEL + FORFAIT <span class="pill ' + c.level + '">OFFICIEL</span></h3><dl><dt>Stock réel</dt><dd>' + fmt(a.stockReel) + '</dd><dt>Forfait supplémentaire</dt><dd>+ ' + fmt(a.forfait) + '</dd><dt class="tot">Occupation ajustée</dt><dd class="tot">' + fmt(a.occupation) + '</dd><dt>Capacité restante ajustée</dt><dd>' + fmt(a.remaining) + '</dd><dt>Taux d\'occupation ajusté</dt><dd>' + pct(a.rate) + '</dd></dl></div></div>' +
      '<div class="card" style="margin-top:16px"><h2>Capacité de ' + fmt(cap) + ' palettes</h2><div class="progress" role="img" aria-label="Occupation de la capacité"><i class="real" style="width:' + w(a.stockReel) + '%"></i><i class="forf" style="width:' + Math.min(100 - w(a.stockReel), w(a.forfait)) + '%"></i></div><div class="muted small" style="margin-top:6px">■ stock réel (' + fmt(a.stockReel) + ') &nbsp;<span style="color:#e8a317">■</span> forfait (' + fmt(a.forfait) + ') &nbsp;□ capacité restante (' + fmt(Math.max(0, a.remaining)) + ')</div>' +
      '<div class="tbl-wrap" style="margin-top:12px"><table class="t"><thead><tr><th>Seuil d\'alerte</th><th class="num">Occupation correspondante</th><th class="num">Marge restante (palettes)</th><th>État</th></tr></thead><tbody>' +
      thr.map(t => { const lim = Math.ceil(cap * t[1] / 100); const marge = lim - a.occupation; return '<tr><td>' + t[0] + ' (' + t[1] + ' %)</td><td class="num">' + fmt(lim) + '</td><td class="num">' + fmt(marge) + '</td><td>' + (marge > 0 ? '<span class="pill ok">non atteint</span>' : '<span class="pill erreur">atteint</span>') + '</td></tr>'; }).join('') + '</tbody></table></div></div>' +
      '<div class="grid cols2"><div class="card chart-card"><h3>Palettes par zone</h3><div class="chart-wrap"><canvas id="chOz"></canvas></div></div><div class="card chart-card"><h3>Évolution du taux d\'occupation</h3><div class="chart-wrap"><canvas id="chOt"></canvas></div></div></div>' +
      '<div class="card"><h2>Occupation par zone</h2><div id="tbl"></div></div><div class="card"><h2>Rapport</h2><div class="report-btns"><button data-rep="capacite">Rapport de capacité (Excel)</button><button class="primary" id="btnPdf">PDF du tableau de bord</button><button class="primary" id="btnDir">Rapport de direction (PDF)</button></div></div>';
    bindReports(v);
    const zs = res.zones; const zrows = zs.map(z => ({ zone: z.zone, palettes: z.palettes, pct: n.palettes ? z.palettes / n.palettes * 100 : 0, pctCap: z.palettes / cap * 100, emplacements: res.locations.filter(l => l.zone === z.zone).length }));
    makeTable($('#tbl'), 'occzone', [{ key: 'zone', label: 'Zone' }, { key: 'palettes', label: 'Palettes', num: true }, { key: 'pct', label: '% du stock réel', num: true, html: r => pct(r.pct) }, { key: 'pctCap', label: '% de la capacité', num: true, html: r => pct(r.pctCap) }, { key: 'emplacements', label: 'Emplacements occupés', num: true }], zrows, { sheet: 'Occupation par zone' });
    if (zs.length) chart('chOz', { type: 'bar', data: { labels: zs.slice(0, 20).map(z => z.zone), datasets: [{ label: 'Palettes', data: zs.slice(0, 20).map(z => z.palettes), backgroundColor: '#2f7dd1' }] }, options: { plugins: { legend: { display: false } } } }); else noData('chOz', 'Aucun emplacement.');
    if (hist.length >= 2) chart('chOt', { type: 'line', data: { labels: hist.map(h => fdate(h.summary.date)), datasets: [{ label: 'Taux officiel (%)', data: hist.map(h => Math.round(h.summary.tauxOfficiel * 100) / 100), borderColor: '#1f4e8c', tension: .25 }, { label: 'Taux réel (%)', data: hist.map(h => Math.round(h.summary.tauxReel * 100) / 100), borderColor: '#2f7dd1', borderDash: [5, 4], tension: .25 }] } }); else noData('chOt', 'Importez au moins deux extractions pour voir l\'évolution.');
  }

  /* ------------------------------ SIMULATEUR ------------------------------ */
  function pSimulateur(v) {
    const res = state.cur.res;
    v.innerHTML = '<div class="note info">Le simulateur utilise obligatoirement le calcul officiel (stock réel + forfait) et ne modifie jamais les données de l\'extraction importée.</div><div class="sim-grid"><div class="card"><h2>Paramètres de simulation</h2><div class="seg" id="seg"><button data-v="24">24 palettes</button><button data-v="26">26 palettes</button><button data-v="c">Personnalisé</button></div>' +
      '<div class="row" style="margin-top:12px"><label class="f"><span>Palettes par réception</span><input type="number" id="simPer" min="0" step="1" style="width:110px"></label><label class="f"><span>Nombre de réceptions</span><input type="number" id="simN" min="0" step="1" style="width:110px"></label></div><div class="row"><button data-n="1">1</button><button data-n="5">5</button><button data-n="10">10</button><button data-n="20">20</button></div></div><div class="card" id="simOut"></div></div>';
    const per = $('#simPer'), nn = $('#simN'); per.value = state.sim.per; nn.value = state.sim.n;
    const upd = () => { state.sim.per = Math.max(0, Math.floor(+per.value || 0)); state.sim.n = Math.max(0, Math.floor(+nn.value || 0)); $$('#seg button').forEach(b => b.classList.toggle('active', b.dataset.v === String(state.sim.per) || (b.dataset.v === 'c' && ![24, 26].includes(state.sim.per)))); draw(); };
    function draw() {
      const s = E.simulate(res.counts.palettes, res.config, state.sim.per, state.sim.n), cap = res.config.capacity;
      const row = (l, x, b) => '<tr><td>' + l + '</td><td class="num">' + (b ? '<b>' + x + '</b>' : x) + '</td></tr>';
      const al = i => (s.atteintsApres[i] ? '<span class="pill ' + (['attention', 'critique', 'atteinte'][i]) + '">ATTEINT</span>' : '<span class="pill ok">non atteint</span>');
      const w = x => Math.min(100, Math.max(0, x / cap * 100));
      $('#simOut').innerHTML = '<h2>Résultat</h2><div class="progress" title="réel / forfait / réceptions"><i class="real" style="width:' + w(s.stockReel) + '%"></i><i class="forf" style="width:' + w(s.forfait) + '%"></i><i class="add" style="width:' + Math.min(100 - w(s.occupationActuelle), w(s.totalAjoute)) + '%"></i></div><div class="muted small" style="margin:4px 0 10px">■ stock réel &nbsp;<span style="color:#e8a317">■</span> forfait &nbsp;<span style="color:#7b61d1">■</span> réceptions simulées</div>' +
        '<table class="t"><tbody>' + row('Palettes réellement occupées', fmt(s.stockReel)) + row('Forfait supplémentaire', fmt(s.forfait)) + row('Occupation officielle actuelle', fmt(s.occupationActuelle) + ' (' + pct(s.tauxActuel) + ')') +
        row('Palettes par réception', fmt(s.parReception)) + row('Réceptions prévues', fmt(s.nbReceptions)) + row('Total de palettes supplémentaires', fmt(s.totalAjoute)) +
        row('Nouvelle occupation officielle estimée', fmt(s.occupationApres), true) + row('Capacité restante après réception', fmt(s.restantApres), true) + row('Nouveau taux d\'occupation', pct(s.tauxApres), true) +
        row('Réceptions complètes encore possibles (avant ajout)', fmt(s.receptionsCompletesPossibles)) + row('Alerte à 90 %', al(0)) + row('Alerte à 95 %', al(1)) + row('Alerte à 100 %', al(2)) + '</tbody></table>' +
        (s.depassement ? '<div class="note bad" style="margin-top:10px"><b>Dépassement de capacité : ' + fmt(s.depassement) + ' palette(s)</b> au-delà de ' + fmt(cap) + '.</div>' : '') +
        '<div class="row" style="margin-top:10px"><button id="simExp">Exporter la simulation (Excel)</button></div>';
      $('#simExp').onclick = () => exportSheets(reportSheets('simulation'), 'Simulation_receptions_' + state.cur.date + '.xlsx');
    }
    $$('#seg button').forEach(b => { b.onclick = () => { if (b.dataset.v !== 'c') per.value = b.dataset.v; else per.focus(); upd(); }; });
    $$('button[data-n]', v).forEach(b => { b.onclick = () => { nn.value = b.dataset.n; upd(); }; });
    per.oninput = upd; nn.oninput = upd; upd();
  }

  /* ------------------------- ANOMALIES ET EXCLUSIONS ------------------------- */
  function pAnomalies(v) {
    const res = state.cur.res, D = datasets(res);
    tabs(v, 'anom', [['anom', 'Anomalies (' + res.anomalies.length + ')'], ['excl', 'Lignes exclues (' + res.excluded.length + ')'], ['vides', 'Palettes vides exclues (' + res.emptyPalletLines.length + ')'], ['valid', 'Validation des calculs']], (t, host) => {
      if (t === 'anom') {
        host.innerHTML = '<div class="card"><div id="tbl"></div></div>';
        makeTable($('#tbl'), 'anomalies', D.anomalies.cols, D.anomalies.rows, { sheet: 'Anomalies', empty: 'Aucune anomalie détectée.', rowClass: r => r.severity === 'erreur' ? 'row-bad' : '', filters: [{ key: 'type', label: 'Type', options: Array.from(new Set(res.anomalies.map(a => a.type))) }, { key: 'severity', label: 'Gravité', options: ['erreur', 'avertissement', 'info'] }] });
      } else if (t === 'excl') {
        host.innerHTML = '<div class="stat-row">' + Object.keys(res.excludedByReason).map(k => '<div class="st"><b>' + fmt(res.excludedByReason[k]) + '</b>' + esc(k) + '</div>').join('') + '</div><div class="card"><div id="tbl"></div></div>';
        const motifs = Array.from(new Set(res.excluded.map(e => e.motif))).sort();
        makeTable($('#tbl'), 'exclues', D.exclues.cols, D.exclues.rows, { sheet: 'Lignes exclues', empty: 'Aucune ligne exclue.', filters: [{ key: 'motif', label: 'Motif', options: motifs }] });
      } else if (t === 'vides') {
        const eu = res.emptyPalletLines.filter(x => x.type === 'Europe'), uk = res.emptyPalletLines.filter(x => x.type === 'UK'), other = res.emptyPalletLines.filter(x => x.type !== 'Europe' && x.type !== 'UK');
        host.innerHTML = '<div class="note info">Ces lignes (codes ' + Object.keys(res.config.emptyPallets).join(', ') + ') sont exclues du stock exploitable, des familles et du taux d\'occupation. Elles ne sont jamais utilisées pour déduire le type de support Euro/UK des palettes chargées.</div><div class="stat-row"><div class="st"><b>' + fmt(eu.length) + '</b>lignes palettes Europe vides</div><div class="st"><b>' + fmt(uk.length) + '</b>lignes palettes UK vides</div><div class="st"><b>' + fmt(res.emptyPalletLines.length) + '</b>total lignes</div></div>' +
          '<div class="card"><h3>PALETTES VIDES EXCLUES – Récapitulatif</h3><table class="t"><thead><tr><th>Code produit</th><th>Type</th><th class="num">Lignes</th><th class="num">Quantité</th></tr></thead><tbody>' + (res.emptyPalletSummary.length ? res.emptyPalletSummary.map(s => '<tr><td>' + esc(s.produit) + '</td><td>' + esc(s.type) + '</td><td class="num">' + fmt(s.lignes) + '</td><td class="num">' + fmt(s.qty) + '</td></tr>').join('') : '<tr><td colspan="4" class="empty">Aucune palette vide dans cette extraction.</td></tr>') + '</tbody></table></div>' +
          '<div class="card"><h3>Palettes Europe vides</h3><div id="tEu"></div></div><div class="card"><h3>Palettes UK vides</h3><div id="tUk"></div></div>' + (other.length ? '<div class="card"><h3>Autres</h3><div id="tOt"></div></div>' : '');
        makeTable($('#tEu'), 'videsEu', D.vides.cols, eu, { sheet: 'Palettes Europe vides', empty: 'Aucune palette Europe vide.' });
        makeTable($('#tUk'), 'videsUk', D.vides.cols, uk, { sheet: 'Palettes UK vides', empty: 'Aucune palette UK vide.' });
        if (other.length) makeTable($('#tOt'), 'videsOt', D.vides.cols, other, { sheet: 'Palettes vides autres' });
      } else {
        const bad = res.checks.filter(k => !k.pass).length;
        host.innerHTML = '<div class="note ' + (bad ? 'bad' : 'ok') + '"><b>' + (bad ? bad + ' contrôle(s) en échec' : 'Tous les contrôles de cohérence sont réussis') + '</b> (' + res.checks.length + ' contrôles recalculés indépendamment du moteur principal).</div><div class="card"><table class="t"><thead><tr><th>Contrôle</th><th>Résultat</th><th>Détail</th></tr></thead><tbody>' + res.checks.map(k => '<tr><td>' + esc(k.name) + '</td><td class="' + (k.pass ? 'check-ok' : 'check-ko') + '">' + (k.pass ? '✔ OK' : '✘ ÉCHEC') + '</td><td>' + esc(k.detail) + '</td></tr>').join('') + '</tbody></table></div><button id="expVal">Exporter le rapport de validation</button>';
        $('#expVal').onclick = () => exportSheets(reportSheets('validation'), 'Validation_calculs_' + state.cur.date + '.xlsx');
      }
    });
  }



  /* ------------------ blocage : comparaison, durée ; contenants : croisements ------------------ */
  async function drawBlockCompare(host, res) {
    const others = state.history.filter(h => h.id !== state.cur.id).sort((a, b) => entryKey(b).localeCompare(entryKey(a)));
    if (!others.length) { host.innerHTML = '<div class="note info">Aucune autre extraction dans l\'historique : comparaison indisponible.</div>'; return; }
    host.innerHTML = '<label class="small muted">Comparer l\'extraction ouverte (' + fdate(state.cur.date) + ') à <select id="blCmpSel">' + others.map(h => '<option value="' + h.id + '">' + fdate(h.summary.date) + ' – ' + esc(h.summary.fileName) + '</option>').join('') + '</select></label><div id="blCmp" style="margin-top:12px"></div>';
    const run = async () => {
      const el = $('#blCmp'), e = others.find(x => x.id === $('#blCmpSel').value); el.innerHTML = '<div class="empty">Chargement de l\'extraction…</div>';
      let p; try { p = await getProfile(e); } catch (er) { el.innerHTML = '<div class="note bad">Lecture de l\'extraction impossible : ' + esc(er && er.message || er) + '</div>'; return; }
      const cur = E.blockProfile(res); cur.date = state.cur.date;
      const pair = e.summary.date <= state.cur.date ? [p, cur] : [cur, p], c = E.compareBlockProfiles(pair[0], pair[1]);
      if (!c) { el.innerHTML = '<div class="note">Comparaison indisponible : l\'une des deux extractions n\'a pas de colonne « Type de blocage ».</div>'; return; }
      const sg = x => (x > 0 ? '+' : '') + fmt(x);
      el.innerHTML = '<div class="grid kpis" style="margin-bottom:14px">' + kpi('Palettes bloquées au ' + fdate(pair[0].date), fmt(c.avant), pct(c.pctAvant) + ' du stock') + kpi('Palettes bloquées au ' + fdate(pair[1].date), fmt(c.apres), pct(c.pctApres) + ' du stock') + kpi('Évolution', sg(c.delta), 'palettes bloquées', c.delta > 0 ? 'bad' : '') + '</div>' +
        '<p class="muted small">Chaque extraction est analysée avec les paramètres enregistrés avec elle ; la comparaison porte sur l\'ensemble de l\'extraction (filtres communs non appliqués).</p><h3>Par type de blocage</h3><div id="blcT1"></div><h3 style="margin-top:14px">Produits dont le nombre de palettes bloquées a le plus changé</h3><div id="blcT2"></div>';
      makeTable($('#blcT1'), 'blcmpT', [{ key: 'type', label: 'Type de blocage' }, { key: 'avant', label: 'Au ' + fdate(pair[0].date), num: true }, { key: 'apres', label: 'Au ' + fdate(pair[1].date), num: true }, { key: 'delta', label: 'Évolution', num: true, html: r => sg(r.delta) }], c.types, { sheet: 'Comparaison blocages', empty: 'Aucun blocage dans les deux extractions.' });
      makeTable($('#blcT2'), 'blcmpP', [{ key: 'produit', label: 'Produit' }, { key: 'avant', label: 'Au ' + fdate(pair[0].date), num: true }, { key: 'apres', label: 'Au ' + fdate(pair[1].date), num: true }, { key: 'delta', label: 'Évolution', num: true, html: r => sg(r.delta) }], c.produits, { sheet: 'Comparaison produits', empty: 'Aucun changement par produit.', pageSize: 15 });
    };
    $('#blCmpSel').onchange = run; run();
  }
  function drawBlockDuration(host, res, B) {
    const ref = Date.parse(res.refDate), oldest = new Map();
    B.lineRows.forEach(r => { if (r.dateReception) { const o = oldest.get(r.contenant); if (!o || r.dateReception < o) oldest.set(r.contenant, r.dateReception); } });
    const bk = { '0 à 30 jours': 0, '31 à 90 jours': 0, '91 à 180 jours': 0, 'Plus de 180 jours': 0, 'Sans date de réception': 0 };
    B.contRows.forEach(c => { const d = oldest.get(c.contenant); if (!d) { bk['Sans date de réception']++; return; } const days = Math.floor((ref - Date.parse(d)) / 86400000); bk[days <= 30 ? '0 à 30 jours' : days <= 90 ? '31 à 90 jours' : days <= 180 ? '91 à 180 jours' : 'Plus de 180 jours']++; });
    const hasDates = oldest.size > 0;
    host.innerHTML = '<div class="note"><b>Durée de blocage indisponible.</b> L\'extraction ne contient aucune date de début de blocage : aucune durée de blocage n\'est calculée ni estimée. Pour l\'obtenir, ajoutez une colonne « Date de blocage » à l\'extraction du WMS.</div>' +
      (hasDates ? '<h3>Information complémentaire : ancienneté depuis la réception</h3><p class="muted small">Ce n\'est pas une durée de blocage : elle mesure le temps écoulé entre la plus ancienne date de réception du contenant bloqué et le ' + fdate(res.refDate) + '.</p><div class="tbl-wrap"><table class="t"><thead><tr><th>Ancienneté depuis la réception</th><th class="num">Palettes bloquées</th></tr></thead><tbody>' + Object.keys(bk).map(k => '<tr><td>' + k + '</td><td class="num">' + fmt(bk[k]) + '</td></tr>').join('') + '</tbody></table></div>' : '<p class="muted small">Aucune date de réception exploitable sur les palettes bloquées : pas d\'indicateur d\'ancienneté non plus.</p>');
  }
  function crossHTML(title, T, colLabel) {
    return '<h3 style="margin-top:14px">' + esc(title) + '</h3><div class="tbl-wrap"><table class="t"><thead><tr><th>Type de contenant</th>' + T.cols.map(c => '<th class="num">' + esc(c) + '</th>').join('') + '<th class="num">Total</th></tr></thead><tbody>' +
      (T.rows.length ? T.rows.map(r => '<tr><td>' + esc(r.type) + '</td>' + r.cells.map(x => '<td class="num">' + (x ? fmt(x) : '–') + '</td>').join('') + '<td class="num"><b>' + fmt(r.total) + '</b></td></tr>').join('') : '<tr><td class="empty" colspan="' + (T.cols.length + 2) + '">Aucune donnée.</td></tr>') + '</tbody></table></div>';
  }
  function drawCross(host, res) {
    const X = E.crossTables(res, state.filter);
    host.innerHTML = '<div class="note info small">Nombre de contenants distincts (= palettes). Un contenant n\'est compté qu\'une fois dans chaque tableau ; pour le croisement par zone, un contenant présent dans plusieurs zones apparaît dans chacune (le total peut dépasser le nombre de palettes). Filtres communs appliqués.</div><div class="row" style="margin-bottom:6px"><button id="crossExp">Exporter Excel</button></div>' +
      crossHTML('Type de contenant × famille', X.famille) + crossHTML('Type de contenant × zone', X.zone) + (X.blocage ? crossHTML('Type de contenant × type de blocage', X.blocage) : '<div class="note" style="margin-top:14px">Croisement avec le blocage indisponible : colonne « Type de blocage » absente.</div>');
    $('#crossExp').onclick = () => { const mk = (n, T) => ({ name: n, aoa: [['Type de contenant'].concat(T.cols, ['Total'])].concat(T.rows.map(r => [r.type].concat(r.cells, [r.total]))) }); exportSheets([mk('Contenants x famille', X.famille), mk('Contenants x zone', X.zone)].concat(X.blocage ? [mk('Contenants x blocage', X.blocage)] : []), 'Croisements_contenants_' + state.cur.date + '.xlsx'); };
  }

  /* ------------------------------ CENTRE D'ALERTES ------------------------------ */
  async function getProfile(e) {
    if (profCache.has(e.id)) return profCache.get(e.id);
    const a = await loadAnalysis(e), p = E.blockProfile(a.res); p.date = e.summary.date; p.fileName = e.summary.fileName; p.id = e.id; profCache.set(e.id, p); return p;
  }
  function entryKey(h) { return h.summary.date + '|' + String(h.created || 0).padStart(15, '0'); }
  function prevEntry() {
    if (!state.cur) return null; const cur = state.history.find(h => h.id === state.cur.id); const ck = cur ? entryKey(cur) : state.cur.date + '|~';
    return state.history.filter(h => h.id !== state.cur.id && entryKey(h) < ck).sort((a, b) => entryKey(b).localeCompare(entryKey(a)))[0] || null;
  }
  async function computeAlerts() {
    const res = state.cur && state.cur.res; if (!res) { state.alerts = null; return; }
    if (state.alertsRes === res && state.alertsHist === state.history.length) return;
    const pe = prevEntry(); let prev = null, err = false;
    if (pe) { try { prev = await getProfile(pe); } catch (e) { err = true; console.error(e); } }
    state.alerts = { list: E.buildAlerts(res, prev, state.config), prev: prev ? { date: prev.date, fileName: prev.fileName } : null, err };
    state.alertsRes = res; state.alertsHist = state.history.length;
  }
  async function pAlertes(v) {
    v.innerHTML = '<div class="empty">Analyse des alertes…</div>';
    try { await computeAlerts(); } catch (e) { v.innerHTML = '<div class="note bad">Calcul des alertes impossible : ' + esc(e && e.message || e) + '</div>'; return; }
    if (state.page !== 'alertes' || !state.alerts) return;
    const A = state.alerts, L = A.list, cfg = state.config, al = cfg.alerts, n = k => L.filter(a => a.level === k).length;
    buildNav();
    v.innerHTML = '<div class="note info">Chaque alerte est calculée uniquement à partir des données réelles de l\'extraction ouverte' + (A.prev ? ' et de l\'extraction précédente du <b>' + fdate(A.prev.date) + '</b> (' + esc(A.prev.fileName) + ')' : '') + '. Quand une donnée manque, l\'alerte correspondante est signalée « indisponible » au lieu d\'être estimée.' +
      (A.err ? ' <b>L\'extraction précédente n\'a pas pu être relue : les comparaisons sont indisponibles.</b>' : '') + '</div>' +
      '<div class="grid kpis" style="margin-bottom:16px">' + kpi('Critiques', fmt(n('critique')), 'action immédiate', n('critique') ? 'bad' : '') + kpi('Avertissements', fmt(n('avertissement')), 'à surveiller', n('avertissement') ? 'forfait' : '') + kpi('Informations', fmt(n('info')), 'données indisponibles ou comparaisons manquantes') + kpi('Occupation officielle', pct(state.cur.res.capacity.adjusted.rate), 'seuils ' + cfg.thresholds.attention + ' / ' + cfg.thresholds.critique + ' / 100 %') + '</div>' +
      '<div class="card"><div id="tbl"></div></div>' +
      '<div class="card"><h3>Seuils de détection</h3><p class="muted small">Occupation : ' + cfg.thresholds.attention + ' %, ' + cfg.thresholds.critique + ' % et 100 % de la capacité (calcul officiel, forfait inclus). Hausse des palettes bloquées : au moins ' + al.blockedIncreaseMin + ' palettes et ' + al.blockedIncreasePct + ' %. Variation de stock : au moins ' + al.stockChangeMin + ' palettes et ' + al.stockChangePct + ' %. Péremption : lots périmés, ≤ 30 jours, ≤ 90 jours. Modifiable dans <a href="#parametres">Paramètres</a>.</p></div>';
    makeTable($('#tbl'), 'alertes', [{ key: 'level', label: 'Niveau', html: r => '<span class="pill ' + r.level + '">' + { critique: 'Critique', avertissement: 'Attention', info: 'Info' }[r.level] + '</span>', val: r => r.level }, { key: 'cat', label: 'Domaine' }, { key: 'title', label: 'Alerte' }, { key: 'detail', label: 'Détail' }], L,
      { sheet: 'Alertes', empty: 'Aucune alerte détectée sur les données disponibles.', rowClass: r => r.level === 'critique' ? 'row-bad' : (r.level === 'avertissement' ? 'row-warn' : ''), filters: [{ key: 'cat', label: 'Domaine', options: Array.from(new Set(L.map(a => a.cat))).sort() }] });
  }

  /* ------------------------------ JOURNAL D'AUDIT ------------------------------ */
  async function pAdministration(v) {
    v.innerHTML = '<div class="empty">Chargement des indicateurs d’administration…</div>';
    try {
      const data = await window.PILOTAGE_BACKEND.adminDashboard();
      const activeAdmins = data.users.filter(u => u.role === 'admin').length;
      const activeUsers = data.users.filter(u => u.role === 'user').length;
      const recentImports = data.audit.filter(r => String(r.op || '').includes('Import')).length;
      v.innerHTML =
        '<div class="grid kpis" style="margin-bottom:16px">' +
        kpi('Utilisateurs', fmt(data.users.length), activeAdmins + ' admin · ' + activeUsers + ' user') +
        kpi('Utilisateurs actifs (30 j)', fmt(data.activeUsers30d), 'basé sur les connexions enregistrées') +
        kpi('Extractions stock', fmt(data.extractions.length), 'historique réel Supabase') +
        kpi('Imports REC/EXP', fmt(data.imports.length), 'imports conservés') +
        kpi('Imports récents', fmt(recentImports), 'dans les 100 dernières opérations') +
        kpi('Base de données', 'Connectée', data.databaseConnected ? 'authentifiée et accessible' : 'indisponible', data.databaseConnected ? 'ok' : 'bad') +
        '</div>' +
        '<div class="grid cols2">' +
        '<div class="card"><h2>Comptes</h2>' +
        '<div class="tbl-wrap"><table class="t"><thead><tr><th>Compte</th><th>Rôle</th><th>Création</th></tr></thead><tbody>' +
        data.users.map(u => '<tr><td>' + esc(u.full_name || u.email || 'Utilisateur') + '</td><td>' + esc(u.role === 'admin' ? 'Admin' : 'User') + '</td><td>' + esc(u.created_at ? new Date(u.created_at).toLocaleString('fr-FR') : '—') + '</td></tr>').join('') +
        '</tbody></table></div></div>' +
        '<div class="card"><h2>Dernières opérations</h2>' +
        '<div class="tbl-wrap"><table class="t"><thead><tr><th>Date</th><th>Utilisateur</th><th>Opération</th><th>Résultat</th></tr></thead><tbody>' +
        data.audit.slice(0, 20).map(r => '<tr><td>' + esc(new Date(r.ts).toLocaleString('fr-FR')) + '</td><td>' + esc(r.user_email || '—') + '</td><td>' + esc(r.op) + '</td><td>' + esc(r.result) + '</td></tr>').join('') +
        '</tbody></table></div></div></div>' +
        '<div class="card"><h2>Alertes de sécurité</h2>' +
        '<p class="note info">RLS actif côté Supabase. Cette vue ne remplace pas les vérifications externes des migrations, des secrets Edge Function, des sauvegardes et des URL autorisées.</p>' +
        '<p class="small muted">Dernière synchronisation : ' + esc(new Date().toLocaleString('fr-FR')) + '</p></div>';
      Audit.log('Consultation du tableau d’administration', 'Indicateurs d’administration affichés', 'Réussi');
    } catch (e) {
      v.innerHTML = '<div class="note bad">Tableau d’administration indisponible : ' + esc(e && e.message || 'Erreur inconnue') + '</div>';
    }
  }

  async function pUtilisateurs(v) {
    v.innerHTML = '<div class="card"><h2>Gestion des utilisateurs</h2><p class="muted">Vous pouvez inviter un nouveau compte User et modifier les rôles existants. La suppression de comptes est volontairement indisponible pour éviter de supprimer leurs extractions.</p>' +
      '<form id="inviteForm" class="row"><label class="f"><span>Adresse e-mail</span><input id="inviteEmail" type="email" autocomplete="email" required></label><label class="f"><span>Nom (facultatif)</span><input id="inviteName" maxlength="120"></label><button class="primary" id="inviteButton">Inviter un utilisateur</button></form><p id="inviteMsg" class="small" role="status"></p>' +
      '<div id="userList" class="empty">Chargement des comptes…</div></div>';
    const host = $('#userList');
    $('#inviteForm').onsubmit = async ev => {
      ev.preventDefault();
      const button = $('#inviteButton'), msg = $('#inviteMsg'), email = $('#inviteEmail').value, name = $('#inviteName').value;
      button.disabled = true; msg.textContent = '';
      try {
        const invited = await window.PILOTAGE_BACKEND.inviteUser(email, name);
        if (!v.isConnected) return;
        toast('Invitation envoyée à ' + invited.email + '.');
        await pUtilisateurs(v);
      } catch (e) { msg.textContent = 'Invitation impossible : ' + (e && e.message || e); }
      finally { if (button.isConnected) button.disabled = false; }
    };
    let users;
    try { users = await window.PILOTAGE_BACKEND.listUsers(); }
    catch (e) { host.innerHTML = '<div class="note bad">Lecture des utilisateurs impossible : ' + esc(e && e.message || e) + '</div>'; return; }
    if (!host.isConnected) return;
    host.innerHTML = '<div class="tbl-wrap"><table class="t"><thead><tr><th>Compte</th><th>Adresse e-mail</th><th>Rôle</th><th>Action</th></tr></thead><tbody>' + users.map(u =>
      '<tr><td>' + esc(u.full_name || u.email || 'Utilisateur') + (u.id === window.PILOTAGE_BACKEND.userId() ? ' (vous)' : '') + '</td><td>' + esc(u.email || '—') + '</td><td><select data-role="' + esc(u.id) + '"' + (u.id === window.PILOTAGE_BACKEND.userId() ? ' disabled' : '') + '><option value="user"' + (u.role !== 'admin' ? ' selected' : '') + '>User</option><option value="admin"' + (u.role === 'admin' ? ' selected' : '') + '>Admin</option></select></td><td><button data-save-role="' + esc(u.id) + '"' + (u.id === window.PILOTAGE_BACKEND.userId() ? ' disabled' : '') + '>Enregistrer</button></td></tr>'
    ).join('') + '</tbody></table></div><p id="userMsg" class="small" aria-live="polite"></p>';
    host.querySelectorAll('[data-save-role]').forEach(button => {
      button.onclick = async () => {
        const id = button.dataset.saveRole, select = host.querySelector('[data-role="' + id + '"]'), msg = $('#userMsg');
        button.disabled = true; msg.textContent = '';
        try { await window.PILOTAGE_BACKEND.setUserRole(id, select.value); msg.textContent = 'Rôle mis à jour.'; }
        catch (e) { msg.textContent = 'Modification impossible : ' + (e && e.message || e); }
        finally { button.disabled = false; }
      };
    });
  }

  async function pJournal(v) {
    v.innerHTML = '<div class="empty">Lecture du journal…</div>';
    let rows; try { rows = await Audit.list(); } catch (e) { v.innerHTML = '<div class="note bad">Lecture du journal impossible : ' + esc(e && e.message || e) + '</div>'; return; }
    v.innerHTML = '<div class="note info">Le journal est en ajout seul : l\'application ne propose aucune modification ni suppression d\'entrée. ' + (Store.mode === 'shared' ? 'Il est enregistré dans la base partagée et réservé aux administrateurs (comptes en édition). Les actions effectuées par un compte en consultation (exports) ne peuvent pas y être inscrites : la base refuse toute écriture à ce rôle.' : 'Mode local : le journal est limité aux 200 dernières opérations de ce navigateur.') + '</div><div class="card"><div id="tbl"></div></div>';
    const ops = Array.from(new Set(rows.map(r => r.op))).sort();
    makeTable($('#tbl'), 'journal', [{ key: 'ts', label: 'Date et heure', val: r => r.ts, html: r => esc(new Date(r.ts).toLocaleString('fr-FR')) }, { key: 'user', label: 'Utilisateur' }, { key: 'op', label: 'Opération' }, { key: 'detail', label: 'Détail' },
      { key: 'result', label: 'Résultat', html: r => '<span class="pill ' + (/^Réussi/.test(r.result) ? 'ok' : (/^Annul/.test(r.result) ? 'neutral' : 'erreur')) + '">' + esc(r.result) + '</span>', val: r => r.result }], rows,
      { sheet: 'Journal d\'audit', pageSize: 30, empty: 'Aucune opération enregistrée pour le moment.', filters: [{ key: 'op', label: 'Opération', options: ops }] });
  }

  /* ------------------------------ HISTORIQUE ------------------------------ */
  async function loadAnalysis(e) {
    const rows = await Store.loadRows(e.id);
    const cfg = Object.assign({}, E.mergeConfig(e.config), { refDate: e.refDate });
    const recs = E.buildRecords(rows, e.mapping, e.first);
    return { id: e.id, fileName: e.summary.fileName, date: e.summary.date, rows, first: e.first, mapping: e.mapping, res: E.analyze(recs, e.mapping, cfg) };
  }
  async function openEntry(id, stay) {
    const e = state.history.find(h => h.id === id); if (!e) return toast('Extraction introuvable.');
    try { state.cur = await loadAnalysis(e); } catch (er) { console.error(er); return toast('Lecture de l\'extraction impossible : ' + (er && er.message || er)); }
    state.filter = E.emptyFilter();
    toast('Extraction du ' + fdate(e.summary.date) + ' ouverte.');
    if (stay || location.hash === '#dashboard') go(); else location.hash = 'dashboard';
  }
  async function getSnapshot(id) {
    if (snapCache.has(id)) return snapCache.get(id);
    const e = state.history.find(h => h.id === id); const a = await loadAnalysis(e); const sn = E.makeSnapshot(a.res); snapCache.set(id, sn); return sn;
  }
  function pHistorique(v) {
    const H = state.history.slice().sort((a, b) => b.summary.date.localeCompare(a.summary.date) || b.created - a.created);
    if (!H.length) { v.innerHTML = '<div class="card empty"><h2>Historique vide</h2><p>Chaque fichier importé est conservé ici avec son analyse.</p></div><div class="card" id="bkp"></div>'; renderBackup($('#bkp')); return; }
    const cols = [{ key: 'date', label: 'Date', val: h => h.summary.date, html: h => fdate(h.summary.date) }, { key: 'f', label: 'Fichier', val: h => h.summary.fileName }, ...(Store.isAdmin ? [{ key: 'owner', label: 'Utilisateur', val: h => h.ownerName || 'Non identifié' }] : []), { key: 'l', label: 'Lignes', num: true, val: h => h.summary.lignes },
      { key: 'a', label: 'Articles', num: true, val: h => h.summary.articles }, { key: 'c', label: 'Contenants', num: true, val: h => h.summary.contenants }, { key: 'p', label: 'Palettes', num: true, val: h => h.summary.palettes },
      { key: 'fo', label: 'Forfait', num: true, val: h => h.summary.forfait }, { key: 'o', label: 'Occupation ajustée', num: true, val: h => h.summary.occupationAjustee }, { key: 't', label: 'Taux officiel', num: true, val: h => h.summary.tauxOfficiel, html: h => pct(h.summary.tauxOfficiel) },
      { key: 'r', label: 'Capacité restante', num: true, val: h => h.summary.capaciteRestante },
      { key: 'act', label: 'Actions', val: () => '', html: h => '<button data-o="' + h.id + '">Ouvrir</button> ' + (Store.canWrite ? '<button class="danger" data-d="' + h.id + '">Supprimer</button>' : '') + '' + (state.cur && state.cur.id === h.id ? ' <span class="pill ok">affichée</span>' : '') }];
    const opts = H.map(h => '<option value="' + h.id + '">' + fdate(h.summary.date) + ' – ' + esc(h.summary.fileName) + '</option>').join('');
    if (!state.compare.a || !state.compare.b || state.compare.a === state.compare.b || !H.find(h => h.id === state.compare.a) || !H.find(h => h.id === state.compare.b)) { state.compare.a = (H[1] || H[0]).id; state.compare.b = H[0].id; }
    v.innerHTML = '<div class="card"><h2>Extractions conservées</h2><div id="tbl"></div></div><div class="card" id="bkp"></div><div class="card"><h2>Comparer deux extractions</h2><div class="row"><label>Ancienne <select id="cmpA">' + opts + '</select></label><label>Récente <select id="cmpB">' + opts + '</select></label></div><div id="cmp" style="margin-top:12px"></div></div>';
    makeTable($('#tbl'), 'historique', cols, H, { sheet: 'Historique', pageSize: 20 });
    $('#tbl').addEventListener('click', async ev => {
      const o = ev.target.dataset.o, d = ev.target.dataset.d;
      if (o) openEntry(o);
      if (d && await askConfirm('Supprimer définitivement cette extraction de l\'historique ?\nPensez à exporter une sauvegarde avant.', 'Supprimer', 'Annuler')) { const de = state.history.find(h => h.id === d), dn = de ? de.summary.fileName + ' · extraction du ' + fdate(de.summary.date) : d; try { await Store.del(d); state.history = await Store.list(); (snapCache.delete(d), profCache.clear(), (state.alertsRes = null)); Audit.log('Suppression d\'une extraction', dn, 'Réussi'); } catch (e) { Audit.log('Suppression d\'une extraction', dn, 'Échec : ' + (e && e.message || e)); toast('Suppression impossible : ' + (e && e.message || e)); return; } if (state.cur && state.cur.id === d) state.cur = null; await ensureCur(); go(); }
    });
    renderBackup($('#bkp'));
    $('#cmpA').value = state.compare.a; $('#cmpB').value = state.compare.b;
    const draw = () => { state.compare.a = $('#cmpA').value; state.compare.b = $('#cmpB').value; renderCompare(H); };
    $('#cmpA').onchange = draw; $('#cmpB').onchange = draw; draw();
  }
  async function renderCompare(H) {
    const A = H.find(h => h.id === state.compare.a), B = H.find(h => h.id === state.compare.b), host = $('#cmp');
    if (!A || !B || A.id === B.id) { host.innerHTML = '<div class="empty">Choisissez deux extractions différentes.</div>'; return; }
    host.innerHTML = '<div class="empty">Chargement des deux extractions…</div>';
    let snA, snB; try { snA = await getSnapshot(A.id); snB = await getSnapshot(B.id); } catch (e) { host.innerHTML = '<div class="note bad">Comparaison impossible : ' + esc(e && e.message || e) + '</div>'; return; }
    if (state.compare.a !== A.id || state.compare.b !== B.id || !$('#cmp')) return;
    const d = E.compareSnapshots(snA, snB), sa = A.summary, sb = B.summary;
    const dl = (x, y) => (y - x > 0 ? '+' : '') + fmt(y - x);
    host.innerHTML = '<table class="t"><thead><tr><th>Indicateur</th><th class="num">' + fdate(sa.date) + '</th><th class="num">' + fdate(sb.date) + '</th><th class="num">Évolution</th></tr></thead><tbody>' +
      [['Palettes réelles', sa.palettes, sb.palettes], ['Occupation officielle (réel + forfait)', sa.occupationAjustee, sb.occupationAjustee], ['Taux d\'occupation réel (%)', sa.tauxReel, sb.tauxReel], ['Taux d\'occupation officiel (%)', sa.tauxOfficiel, sb.tauxOfficiel], ['Capacité restante ajustée', sa.capaciteRestante, sb.capaciteRestante], ['Articles distincts', sa.articles, sb.articles], ['Emplacements occupés', sa.emplacements, sb.emplacements]]
        .map(r => '<tr><td>' + r[0] + '</td><td class="num">' + fmt(r[1]) + '</td><td class="num">' + fmt(r[2]) + '</td><td class="num">' + dl(r[1], r[2]) + '</td></tr>').join('') + '</tbody></table>' +
      '<div class="stat-row" style="margin-top:12px"><div class="st"><b>' + d.nouveaux.length + '</b>nouveaux articles</div><div class="st"><b>' + d.disparus.length + '</b>articles disparus</div><div class="st"><b>' + d.hausses.length + '</b>hausses de stock</div><div class="st"><b>' + d.baisses.length + '</b>baisses de stock</div><div class="st"><b>' + d.contenantsNouveaux.length + '</b>nouveaux contenants</div><div class="st"><b>' + d.contenantsDisparus.length + '</b>contenants disparus</div><div class="st"><b>' + d.deplacements.length + '</b>changements d\'emplacement</div></div><div id="cmpTabs"></div>';
    const art = [{ key: 'produit', label: 'Produit' }, { key: 'description', label: 'Description' }, { key: 'unite', label: 'Unité' }];
    const qa = [{ key: 'avant', label: 'Avant', num: true }, { key: 'apres', label: 'Après', num: true }, { key: 'delta', label: 'Écart', num: true }];
    const sets = { nouveaux: ['Nouveaux articles', art.concat([{ key: 'qty', label: 'Quantité', num: true }]), d.nouveaux], disparus: ['Articles disparus', art.concat([{ key: 'qty', label: 'Dernière quantité', num: true }]), d.disparus], hausses: ['Augmentations', art.concat(qa), d.hausses], baisses: ['Diminutions', art.concat(qa), d.baisses],
      cn: ['Nouveaux contenants', [{ key: 'contenant', label: 'Contenant' }, { key: 'emplacement', label: 'Emplacement' }], d.contenantsNouveaux], cd: ['Contenants disparus', [{ key: 'contenant', label: 'Contenant' }, { key: 'emplacement', label: 'Dernier emplacement' }], d.contenantsDisparus], dep: ['Changements d\'emplacement', [{ key: 'contenant', label: 'Contenant' }, { key: 'avant', label: 'Avant' }, { key: 'apres', label: 'Après' }], d.deplacements] };
    const keys = Object.keys(sets); const holder = $('#cmpTabs'); let cur = state.tab.cmp && sets[state.tab.cmp] ? state.tab.cmp : 'hausses';
    const drawT = () => { holder.innerHTML = '<div class="tabs">' + keys.map(k => '<button data-k="' + k + '" class="' + (k === cur ? 'active' : '') + '">' + sets[k][0] + ' (' + sets[k][2].length + ')</button>').join('') + '</div><div id="cmpT"></div>';
      $$('button[data-k]', holder).forEach(b => { b.onclick = () => { cur = b.dataset.k; state.tab.cmp = cur; drawT(); }; }); makeTable($('#cmpT'), 'cmp_' + cur, sets[cur][1], sets[cur][2], { sheet: sets[cur][0], empty: 'Aucun élément.' }); };
    drawT();
  }

  function renderBackup(host) {
    host.innerHTML = '<h2>Sauvegarde et restauration</h2><p class="muted small">Chaque import crée une nouvelle version et aucune extraction n\'est supprimée automatiquement. La sauvegarde complète regroupe toutes les extractions (lignes importées comprises) et les paramètres dans un fichier JSON à conserver en lieu sûr.</p><div class="row"><button class="primary" id="bkpExp">Exporter toutes les données (JSON)</button>' +
      (Store.canWrite ? '<button id="bkpImp">Restaurer depuis une sauvegarde…</button><input type="file" id="bkpFile" accept=".json,application/json" hidden>' : '<span class="muted small">La restauration est réservée aux éditeurs.</span>') + '</div><div id="bkpMsg" class="small muted" style="margin-top:8px"></div>';
    $('#bkpExp').onclick = async () => {
      const msg = $('#bkpMsg'); msg.textContent = 'Préparation de la sauvegarde…';
      try {
        const out = { app: 'dashboard-analytics-stock', version: 1, exported: new Date().toISOString(), config: state.config, extractions: [] };
        for (const e of state.history) { const rows = await Store.loadRows(e.id); out.extractions.push(Object.assign({}, e, { rows })); msg.textContent = 'Lecture ' + out.extractions.length + ' / ' + state.history.length + '…'; }
        saveFile('Sauvegarde_Dashboard_Analytics_Stock_' + E.todayISO() + '.json', new Blob([JSON.stringify(out)], { type: 'application/json' })); msg.textContent = out.extractions.length + ' extraction(s) exportée(s).';
      } catch (er) { msg.textContent = 'Sauvegarde impossible : ' + (er && er.message || er); }
    };
    const bi = $('#bkpImp'); if (bi) { bi.onclick = () => $('#bkpFile').click(); $('#bkpFile').onchange = ev => restoreBackup(ev.target.files[0]); }
  }
  async function restoreBackup(file) {
    if (!file) return; const msg = $('#bkpMsg');
    try {
      const data = JSON.parse(await file.text());
      if (!data || data.app !== 'dashboard-analytics-stock' || !Array.isArray(data.extractions)) throw new Error('fichier de sauvegarde non reconnu');
      const known = new Set(state.history.map(h => h.id)); const toAdd = data.extractions.filter(x => x && x.id && Array.isArray(x.rows) && x.summary && !known.has(x.id));
      if (!(await askConfirm('La sauvegarde contient ' + data.extractions.length + ' extraction(s) dont ' + toAdd.length + ' absente(s) de la base.\nLes extractions existantes ne sont jamais écrasées ni supprimées.', 'Restaurer ' + toAdd.length, 'Annuler'))) return;
      for (let i = 0; i < toAdd.length; i++) { const x = toAdd[i]; const rows = x.rows; const meta = Object.assign({}, x); delete meta.rows; delete meta.chunks; msg.textContent = 'Restauration ' + (i + 1) + ' / ' + toAdd.length + '…'; await Store.put(meta, rows); }
      if (data.config && await askConfirm('Remplacer aussi les paramètres actuels par ceux de la sauvegarde ?', 'Remplacer les paramètres', 'Garder les paramètres actuels')) { state.config = E.mergeConfig(data.config); await Store.saveConfig(state.config); cfgSnap = JSON.parse(JSON.stringify(state.config)); Audit.log('Modification des paramètres', 'Paramètres remplacés par ceux de la sauvegarde ' + file.name, 'Réussi'); }
      state.history = await Store.list(); snapCache.clear(); profCache.clear(); state.alertsRes = null; await ensureCur(); Audit.log('Restauration d\'une sauvegarde', file.name + ' · ' + toAdd.length + ' extraction(s) ajoutée(s), aucune existante modifiée', 'Réussi'); toast('Restauration terminée.'); go();
    } catch (er) { Audit.log('Restauration d\'une sauvegarde', file && file.name || '', 'Échec : ' + (er && er.message || er)); msg.textContent = 'Restauration impossible : ' + (er && er.message || er); }
  }

  /* ------------------------------ PARAMÈTRES ------------------------------ */
  const kvText = obj => Object.keys(obj || {}).map(k => k + ' = ' + obj[k]).join('\n');
  const kvParse = t => { const o = {}; String(t).split(/\n/).forEach(l => { const m = l.match(/^\s*(.+?)\s*[=;\t]\s*(.+?)\s*$/); if (m) o[m[1]] = m[2]; }); return o; };
  const listParse = t => String(t).split(/\n/).map(s => s.trim()).filter(Boolean);
  function pParametres(v) {
    const c = state.config;
    const rules = (c.capacityRules || []).map(r => r.match + (r.mode === 'prefix' ? '*' : '') + ' = ' + r.capacity).join('\n');
    v.innerHTML = '<div class="note info">Ces paramètres sont partagés entre tous les utilisateurs de la plateforme (ou mémorisés dans ce navigateur en mode local). Les règles métier (statuts Reçu/Stocké, exclusions, CTN 0 à 5, palettes vides, forfait de 300, capacité de 10 000) sont préconfigurées conformément au cahier des charges.</div>' +
      '<div class="grid cols2"><div class="card"><h2>Capacité et calcul officiel</h2>' +
      '<label class="f"><span>Capacité de référence (palettes)</span><input type="number" id="cCap" value="' + c.capacity + '"></label>' +
      '<label class="f"><span>Forfait supplémentaire (emplacements)</span><input type="number" id="cFor" value="' + c.forfait + '"></label>' +
      '<label class="f"><span>Méthode</span><select id="cMode"><option value="forfait"' + (c.forfaitMode === 'forfait' ? ' selected' : '') + '>Stock réel + forfait (officiel)</option><option value="zone"' + (c.forfaitMode === 'zone' ? ' selected' : '') + '>Zone des 300 emplacements détaillée dans les données (sans forfait)</option></select><small>Le mode « zone » supprime le forfait pour éviter un double comptage et affiche la comparaison ancienne / nouvelle méthode.</small></label>' +
      '<label class="f"><span>Emplacements de la zone (mode zone, un par ligne, « * » final = préfixe)</span><textarea id="cZone" rows="3">' + esc((c.zoneLocations || []).join('\n')) + '</textarea></label>' +
      '<div class="row"><label class="f"><span>Seuil attention (%)</span><input type="number" id="cT1" value="' + c.thresholds.attention + '" style="width:90px"></label><label class="f"><span>Seuil critique (%)</span><input type="number" id="cT2" value="' + c.thresholds.critique + '" style="width:90px"></label></div>' +
      '<label class="f"><span>Date de référence de la péremption</span>' + window.FrenchDateField.render('cRef', c.refDate || '', true) + '<small>Vide = date du jour.</small></label></div>' +
      '<div class="card"><h2>Règles d\'exclusion</h2>' +
      '<label class="f"><span>Statuts pris en compte (un par ligne)</span><textarea id="cSt" rows="2">' + esc(c.statusesIncluded.join('\n')) + '</textarea></label>' +
      '<label class="f"><span>Emplacements non conformes (un par ligne)</span><textarea id="cExc" rows="6">' + esc(c.excludedLocations.join('\n')) + '</textarea><small>Insensible à la casse, aux espaces, tirets et underscores. Ajoutez « * » en fin de ligne pour exclure tout un préfixe (ex. TRF*).</small></label>' +
      '<div class="row"><label class="f"><span>Unité des petites quantités</span><input id="cCtn" value="' + esc(c.ctnUnit.toUpperCase()) + '" style="width:90px"></label><label class="f"><span>Quantité min.</span><input type="number" id="cMin" value="' + c.ctnMin + '" style="width:80px"></label><label class="f"><span>Quantité max. (incluse)</span><input type="number" id="cMax" value="' + c.ctnMax + '" style="width:80px"></label></div>' +
      '<label class="f"><span>Codes des palettes vides (code = type)</span><textarea id="cEmp" rows="3">' + esc(kvText(c.emptyPallets)) + '</textarea></label></div></div>' +
      '<div class="grid cols2"><div class="card"><h2>Capacité des emplacements</h2><label class="f"><span>Règles (emplacement = capacité)</span><textarea id="cRules" rows="6" placeholder="1A-01 = 6&#10;2B-* = 10">' + esc(rules) + '</textarea><small>Un emplacement exact par ligne, ou un préfixe avec « * » (ex. 2B-* = 10). Exemples de capacités : 2, 10, 35, 40.</small></label>' +
      '<label class="f"><span>Capacité par défaut des autres emplacements</span><input type="number" id="cDef" value="' + (c.defaultLocationCapacity === null ? '' : c.defaultLocationCapacity) + '" placeholder="vide = non configurée" style="width:160px"><small>Standard = 1 contenant. Laissez vide pour ne pas contrôler les emplacements non listés.</small></label>' +
      '<label class="f"><span>Zone d\'un emplacement</span><select id="cZm">' + [['dash', 'Texte avant le premier tiret / espace'], ['first1', '1er caractère'], ['first2', '2 premiers caractères'], ['first3', '3 premiers caractères']].map(o => '<option value="' + o[0] + '"' + (c.zoneMode === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></label></div>' +
      '<div class="card"><h2>Correspondances</h2><label class="f"><span>Familles : valeur de « Type de produit » = famille</span><textarea id="cFam" rows="6">' + esc(kvText(c.familyMap)) + '</textarea><small>Familles : FOOD, NON FOOD, MP, EMBALLAGE.' + (state.cur && Object.keys(state.cur.res.unmappedTypes).length ? ' Valeurs non classées dans le fichier actuel : <b>' + Object.keys(state.cur.res.unmappedTypes).map(esc).join(', ') + '</b>' : '') + '</small></label>' +
      '<label class="f"><span>Type de palette chargée : code produit = Euro ou UK</span><textarea id="cPal" rows="4" placeholder="CODE123 = Euro">' + esc(kvText(c.productPalletMap)) + '</textarea><small>Utilisé uniquement si le fichier n\'a pas de colonne de type de palette. Ne jamais y mettre 10180 / 10179 (palettes vides).</small></label></div></div>' +
      '<div class="grid cols2"><div class="card"><h2>Types de contenants</h2><label class="f"><span>Règles de correspondance (motif = type)</span><textarea id="cCt" rows="5" placeholder="EUR* = EUR&#10;UK* = UK&#10;MP* = MP&#10;HG* = HG">' + esc((c.containerTypeRules || []).map(r => (r.mode === 'contains' ? '*' + r.match + '*' : (r.mode === 'exact' ? r.match : r.match + '*')) + ' = ' + r.type).join('\n')) + '</textarea><small>« EUR* » = le code contenant commence par EUR ; « *EUR* » = contient ; « EUR001 » = code exact. Sans règle (ni colonne de type), le type reste « Non identifié ». Un type nommé EUR ou UK sert aussi à identifier les palettes Euro / UK.</small></label></div>' +
      '<div class="card"><h2>Types de blocage</h2><label class="f"><span>Valeurs signifiant « sans blocage » (une par ligne)</span><textarea id="cNb" rows="3">' + esc((c.noBlockValues || []).join('\n')) + '</textarea><small>Les types de blocage sont lus tels quels dans la colonne « Type de blocage ». Une cellule vide est classée « Non renseigné ». Les valeurs listées ici sont classées « Sans blocage » et ne comptent pas comme palettes bloquées.</small></label></div></div>' +
      '<div class="card"><h2>Seuils du centre d\'alertes</h2><div class="row"><label class="f"><span>Hausse des palettes bloquées : min. palettes</span><input type="number" id="cA2" value="' + c.alerts.blockedIncreaseMin + '" style="width:90px"></label><label class="f"><span>et min. %</span><input type="number" id="cA1" value="' + c.alerts.blockedIncreasePct + '" style="width:90px"></label></div><div class="row"><label class="f"><span>Variation de stock : min. palettes</span><input type="number" id="cA4" value="' + c.alerts.stockChangeMin + '" style="width:90px"></label><label class="f"><span>et min. %</span><input type="number" id="cA3" value="' + c.alerts.stockChangePct + '" style="width:90px"></label></div><small class="muted">Les seuils d\'occupation (90 / 95 / 100 %) sont réglés dans « Capacité et calcul officiel ».</small></div>' +
      '<div class="card"><h2>Stockage et accès</h2><p>' + (Store.mode === 'shared' ? 'Données conservées dans la <b>base Supabase</b> : les extractions sont privées par compte, sauf pour l’administrateur.' : 'Base partagée indisponible dans cette vue : données conservées dans <b>ce navigateur</b> uniquement.') + '</p><p class="muted small">Votre rôle : <b>' + (Store.isAdmin ? 'Admin (accès global et gestion)' : 'User (imports et analyses personnels)') + '</b>. La gestion des comptes et des rôles est réservée à l’administrateur.</p></div>' +
      '<div class="row"><button class="primary" id="saveCfg">Enregistrer et recalculer</button><button id="resetCfg" class="danger">Rétablir les valeurs du cahier des charges</button></div>';
    $('#saveCfg').onclick = saveSettings;
    window.FrenchDateField.bind(v, 'cRef', null, true);
    if (!Store.canWrite) { $$('input,select,textarea', v).forEach(x => { x.disabled = true; }); $('#saveCfg').disabled = true; $('#resetCfg').disabled = true; v.insertAdjacentHTML('afterbegin', '<div class="note">Accès en consultation : les paramètres sont affichés en lecture seule.</div>'); }
    $('#resetCfg').onclick = async () => { if (await askConfirm('Rétablir tous les paramètres par défaut ?', 'Rétablir', 'Annuler')) { state.config = E.defaultConfig(); if (await saveConfigNow()) applyConfig(); } };
  }
  function saveSettings() {
    const num = (id, d) => { const x = +$(id).value; return isNaN(x) || $(id).value === '' ? d : x; };
    const rules = listParse($('#cRules').value).map(l => { const m = l.match(/^(.+?)\s*=\s*(\d+)$/); if (!m) return null; const pre = m[1].trim().endsWith('*'); return { match: pre ? m[1].trim().slice(0, -1) : m[1].trim(), mode: pre ? 'prefix' : 'exact', capacity: +m[2] }; }).filter(Boolean);
    const pal = kvParse($('#cPal').value); const emp = kvParse($('#cEmp').value);
    Object.keys(emp).forEach(k => { delete pal[k]; });
    state.config = E.mergeConfig({
      capacity: num('#cCap', 10000), forfait: num('#cFor', 300), forfaitMode: $('#cMode').value, zoneLocations: listParse($('#cZone').value),
      thresholds: { attention: num('#cT1', 90), critique: num('#cT2', 95) }, refDate: window.FrenchDateField.getISO(document, 'cRef') || null,
      statusesIncluded: listParse($('#cSt').value), excludedLocations: listParse($('#cExc').value), ctnUnit: ($('#cCtn').value || 'CTN').trim(), ctnMin: num('#cMin', 0), ctnMax: num('#cMax', 5),
      containerTypeRules: listParse($('#cCt').value).map(l => { const m = l.match(/^(.+?)\s*=\s*(.+)$/); if (!m) return null; let k = m[1].trim(), mode = 'exact'; if (k.length > 2 && k.startsWith('*') && k.endsWith('*')) { mode = 'contains'; k = k.slice(1, -1); } else if (k.endsWith('*')) { mode = 'prefix'; k = k.slice(0, -1); } return { match: k, mode, type: m[2].trim() }; }).filter(Boolean),
      noBlockValues: listParse($('#cNb').value),
      alerts: { blockedIncreasePct: num('#cA1', 20), blockedIncreaseMin: num('#cA2', 5), stockChangePct: num('#cA3', 10), stockChangeMin: num('#cA4', 20) },
      emptyPallets: emp, capacityRules: rules, defaultLocationCapacity: $('#cDef').value === '' ? null : +$('#cDef').value, zoneMode: $('#cZm').value, familyMap: kvParse($('#cFam').value), productPalletMap: pal
    });
    saveConfigNow().then(ok => { if (ok) applyConfig(); });
  }
  async function applyConfig() {
    let msg = 'Paramètres enregistrés.';
    if (state.cur) {
      const recs = E.buildRecords(state.cur.rows, state.cur.mapping, state.cur.first);
      state.cur.res = E.analyze(recs, state.cur.mapping, state.config);
      if (Store.canWrite && await askConfirm('Paramètres enregistrés et analyse recalculée.\n\nMettre aussi à jour l\'extraction conservée dans l\'historique avec ce nouveau calcul ?', 'Mettre à jour l\'historique', 'Garder l\'historique tel quel')) {
        const e = state.history.find(h => h.id === state.cur.id);
        if (e) { e.summary = E.makeSummary(state.cur.res, e.summary.fileName, e.summary.date); e.config = state.config; e.refDate = state.cur.res.refDate; try { await Store.putMeta(e); (snapCache.delete(e.id), profCache.clear(), (state.alertsRes = null)); msg = 'Paramètres enregistrés, historique mis à jour.'; } catch (er) { msg = 'Historique non mis à jour : ' + (er && er.message || er); } }
      }
    }
    state.filter = E.emptyFilter(); toast(msg); go();
  }
  async function saveConfigNow() {
    const d = cfgDiff(cfgSnap, state.config);
    try { await Store.saveConfig(state.config); cfgSnap = JSON.parse(JSON.stringify(state.config)); Audit.log('Modification des paramètres', d, 'Réussi'); return true; }
    catch (e) { Audit.log('Modification des paramètres', d, 'Échec : ' + (e && e.message || e)); toast('Paramètres non enregistrés : ' + (e && e.message || e)); return false; }
  }

  /* ------------------------------ démarrage ------------------------------ */
  async function ensureCur() {
    if (state.cur || !state.history.length) return;
    const last = state.history.slice().sort((a, b) => b.created - a.created)[0];
    try { state.cur = await loadAnalysis(last); } catch (e) { console.error(e); toast('Dernière extraction illisible : ' + (e && e.message || e)); }
  }
  async function init() {
    $('#burger').onclick = () => $('#sidebar').classList.toggle('open');
    history.scrollRestoration = 'manual';
    window.addEventListener('scroll', () => {
      if (routeIndex === null) return;
      routeScrollPositions.set(routeIndex, window.scrollY);
      clearTimeout(routeScrollTimer);
      routeScrollTimer = setTimeout(saveRouteScroll, 150);
    }, { passive: true });
    window.addEventListener('hashchange', go);
    let tt; const retheme = () => { clearTimeout(tt); tt = setTimeout(go, 150); };
    try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', retheme); new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); } catch (e) { /* ignoré */ }
    $('#view').innerHTML = '<div class="empty">Connexion à la base de données…</div>';
    try {
      await Store.init();
      state.config = await Store.loadConfig(); cfgSnap = JSON.parse(JSON.stringify(state.config));
      state.history = await Store.list();
      if (window.PILOTAGE_BACKEND && window.PILOTAGE_BACKEND.justSignedIn()) location.hash = 'import';
      go();
    } catch (e) {
      console.error('Initialisation du tableau de bord impossible', e);
      const detail = String(e && e.message || e);
      const schemaHint = /owner_id.*does not exist|logistics_imports.*does not exist|column .* does not exist/i.test(detail)
        ? ' Le schéma Supabase doit être mis à jour avant cette version : vérifiez les migrations 01 puis 02 dans le dossier supabase/.'
        : '';
      $('#view').innerHTML = '<div class="card"><h2>Chargement impossible</h2><p id="startupError">' + esc(detail + schemaHint) + '</p><p class="muted">Vérifiez votre connexion réseau, la disponibilité de Supabase et la configuration du site. Si ce poste est géré par votre entreprise, contactez son support informatique ; cette page ne contourne aucune restriction.</p><button id="retryApp">Réessayer</button> <button id="errorSignout">Se déconnecter</button></div>';
      $('#retryApp').onclick = () => location.reload();
      $('#errorSignout').onclick = async () => {
        try { await window.PILOTAGE_BACKEND.signOut(); }
        catch (logoutError) { $('#startupError').textContent = 'Déconnexion impossible : ' + (logoutError && logoutError.message || logoutError); }
      };
    }
  }
  window.PilotageStock = { state, E };
  init();
})();
