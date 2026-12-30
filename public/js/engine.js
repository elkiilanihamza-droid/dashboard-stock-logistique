/* ==========================================================================
   StockEngine – moteur de calcul (aucune dépendance, fonctionne navigateur + Node)
   Ordre de traitement conforme au cahier des charges (section 17).
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StockEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Utilitaires                                                         */
  /* ------------------------------------------------------------------ */
  function normText(s) {
    return String(s === null || s === undefined ? '' : s)
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/\s+/g, ' ').trim();
  }
  function headerKey(s) { return normText(s).replace(/[^a-z0-9]+/g, ' ').trim(); }
  function locKey(s) { return normText(s).replace(/[\s\-_.\/\\]/g, ''); }

  function cleanId(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') {
      if (Number.isFinite(v) && Math.abs(v) < 1e21 && Number.isInteger(v)) return v.toFixed(0);
      return String(v);
    }
    let s = String(v).trim();
    if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
    return s;
  }

  function parseNumber(v) {
    if (v === null || v === undefined || v === '') return { value: null, invalid: false };
    if (typeof v === 'number') return Number.isFinite(v) ? { value: v, invalid: false } : { value: null, invalid: true };
    let s = String(v).trim().replace(/\s/g, '').replace(/\u00a0/g, '');
    if (s === '') return { value: null, invalid: false };
    if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(',', '.');
    const n = Number(s);
    return Number.isFinite(n) ? { value: n, invalid: false } : { value: null, invalid: true };
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function isoFromYMD(y, m, d) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return y + '-' + pad(m) + '-' + pad(d);
  }
  // Retourne { iso, invalid } ; iso = 'YYYY-MM-DD' ou null
  function parseDate(v) {
    if (v === null || v === undefined || v === '') return { iso: null, invalid: false };
    if (v instanceof Date) {
      if (isNaN(v)) return { iso: null, invalid: true };
      return { iso: isoFromYMD(v.getFullYear(), v.getMonth() + 1, v.getDate()), invalid: false };
    }
    if (typeof v === 'number') {
      if (v > 20000 && v < 80000) {
        const dt = new Date(Math.round(((v - Math.floor(v) > 0.999 ? Math.ceil(v) : Math.floor(v)) - 25569) * 86400000));
        return { iso: isoFromYMD(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()), invalid: false };
      }
      return { iso: null, invalid: true };
    }
    const s = String(v).trim();
    if (!s) return { iso: null, invalid: false };
    let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})(?:[ T].*)?$/);
    if (m) { const iso = isoFromYMD(+m[3], +m[2], +m[1]); return { iso, invalid: !iso }; }
    m = s.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})(?:[ T].*)?$/);
    if (m) { const iso = isoFromYMD(+m[1], +m[2], +m[3]); return { iso, invalid: !iso }; }
    m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2})$/);
    if (m) { const iso = isoFromYMD(2000 + +m[3], +m[2], +m[1]); return { iso, invalid: !iso }; }
    return { iso: null, invalid: true };
  }
  function isoToUTC(iso) { const p = iso.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function todayISO() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function addDaysISO(iso, n) { const t = new Date(isoToUTC(iso) + n * 86400000); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()); }
  function addMonthsISO(iso, n) {
    const p = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(p[0], p[1] - 1 + n, 1));
    const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
    const d = Math.min(p[2], last);
    return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(d);
  }

  /* ------------------------------------------------------------------ */
  /* Champs et détection des colonnes                                    */
  /* ------------------------------------------------------------------ */
  const FIELDS = [
    { key: 'emplacement', label: 'Emplacement du produit', required: true,
      aliases: ['emplacement du produit', 'emplacement', 'emplacement produit', 'location', 'adresse', 'empl'] },
    { key: 'produit', label: 'Produit', required: true,
      aliases: ['produit', 'code produit', 'code article', 'article', 'reference', 'ref', 'sku', 'product'] },
    { key: 'description', label: 'Description', required: false,
      aliases: ['description', 'designation', 'libelle', 'description produit'] },
    { key: 'typeProduit', label: 'Type de produit', required: false,
      aliases: ['type de produit', 'type produit', 'famille', 'categorie', 'product type'] },
    { key: 'status', label: 'Status', required: false,
      aliases: ['status', 'statut', 'etat'] },
    { key: 'quantite', label: 'Quantité', required: true,
      aliases: ['quantite', 'qte', 'qty', 'quantity'] },
    { key: 'unite', label: 'Unité', required: false,
      aliases: ['unite', 'uom', 'um', 'unite de mesure'] },
    { key: 'reception', label: 'Réception', required: false,
      aliases: ['reception', 'n reception', 'numero reception', 'no reception'] },
    { key: 'dlc', label: 'Date limite consom', required: false,
      aliases: ['date limite consom', 'date limite consommation', 'date limite de consommation', 'dlc', 'dluo', 'dlu', 'date de peremption', 'date peremption', 'peremption', 'expiry', 'date limite'] },
    { key: 'lot', label: 'Lot', required: false,
      aliases: ['lot', 'n lot', 'numero lot', 'numero de lot', 'batch'] },
    { key: 'blocage', label: 'Type de blocage', required: false,
      aliases: ['type de blocage', 'blocage', 'type blocage'] },
    { key: 'contenant', label: 'Contenant', required: true,
      aliases: ['contenant', 'container', 'n contenant', 'numero contenant', 'palette', 'sscc'] },
    { key: 'dateReception', label: 'Date de réception', required: false,
      aliases: ['date de reception', 'date reception'] },
    { key: 'typePalette', label: 'Type de palette (support Euro/UK, optionnel)', required: false,
      aliases: ['type palette', 'type de palette', 'type de support', 'support', 'type support'] }
  ];

  // headers : tableau de libellés. Retourne { key: indexColonne | null }
  function detectColumns(headers) {
    const hk = headers.map(headerKey);
    const mapping = {}; const used = new Set();
    FIELDS.forEach(f => { mapping[f.key] = null; });
    // 1) correspondance exacte
    FIELDS.forEach(f => {
      for (const a of f.aliases) {
        const i = hk.findIndex((h, idx) => !used.has(idx) && h === headerKey(a));
        if (i >= 0) { mapping[f.key] = i; used.add(i); break; }
      }
    });
    // 2) correspondance partielle (alias de 4 lettres minimum contenu dans l'en-tête)
    FIELDS.forEach(f => {
      if (mapping[f.key] !== null) return;
      for (const a of f.aliases) {
        const ak = headerKey(a); if (ak.length < 4) continue;
        const i = hk.findIndex((h, idx) => !used.has(idx) && h.includes(ak));
        if (i >= 0) { mapping[f.key] = i; used.add(i); break; }
      }
    });
    return mapping;
  }

  // Cherche la ligne d'en-têtes parmi les premières lignes d'une feuille (tableau de tableaux)
  function findHeaderRow(rows, maxScan) {
    let best = 0, bestScore = -1;
    const n = Math.min(rows.length, maxScan || 20);
    for (let r = 0; r < n; r++) {
      const m = detectColumns((rows[r] || []).map(x => x === null || x === undefined ? '' : String(x)));
      const score = Object.keys(m).filter(k => m[k] !== null).length;
      if (score > bestScore) { bestScore = score; best = r; }
    }
    return best;
  }

  /* ------------------------------------------------------------------ */
  /* Configuration par défaut                                            */
  /* ------------------------------------------------------------------ */
  function defaultConfig() {
    return {
      capacity: 10000,
      forfait: 300,
      forfaitMode: 'forfait',            // 'forfait' | 'zone' (7.4 : zone détaillée, plus de forfait)
      zoneLocations: [],                 // emplacements de la zone des 300 (mode 'zone'), '*' en fin = préfixe
      statusesIncluded: ['Reçu', 'Stocké'],
      excludedLocations: ['9M', 'Manuel', 'TRF Agence', 'TRF', 'GDS', 'Anomalie stock', 'Mezzanine-9', 'MEZZANINE-M9'],
      ctnUnit: 'ctn', ctnMin: 0, ctnMax: 5,
      emptyPallets: { '10180': 'Europe', '10179': 'UK' },
      familyMap: { 'food': 'FOOD', 'non food': 'NON FOOD', 'nonfood': 'NON FOOD', 'non-food': 'NON FOOD', 'mp': 'MP', 'emballage': 'EMBALLAGE' },
      productPalletMap: {},              // { 'CODE': 'Euro' | 'UK' } – table de correspondance configurable
      capacityRules: [],                 // [{ match:'1A-01', mode:'exact'|'prefix', capacity: 6 }]
      defaultLocationCapacity: null,     // null = non configurée
      zoneMode: 'dash',                  // 'dash' | 'first1' | 'first2' | 'first3'
      thresholds: { attention: 90, critique: 95 },
      containerTypeRules: [],            // [{ match:'EUR', mode:'prefix'|'exact'|'contains', type:'EUR' }] – jamais déduit sans règle
      noBlockValues: [],                 // valeurs de « Type de blocage » signifiant « pas de blocage »
      alerts: { blockedIncreasePct: 20, blockedIncreaseMin: 5, stockChangePct: 10, stockChangeMin: 20 },
      refDate: null                      // 'YYYY-MM-DD' (défaut : aujourd'hui)
    };
  }
  function mergeConfig(c) {
    const d = defaultConfig();
    const o = Object.assign({}, d, c || {});
    o.thresholds = Object.assign({}, d.thresholds, (c && c.thresholds) || {});
    o.alerts = Object.assign({}, d.alerts, (c && c.alerts) || {});
    return o;
  }
  const FAMILIES = ['FOOD', 'NON FOOD', 'MP', 'EMBALLAGE'];

  /* ------------------------------------------------------------------ */
  /* Construction des enregistrements normalisés                         */
  /* ------------------------------------------------------------------ */
  // rawRows : tableau de tableaux (lignes de données, sans en-tête)
  // mapping : { champ: indexColonne|null } ; firstRowNumber : n° de ligne Excel de rawRows[0]
  function buildRecords(rawRows, mapping, firstRowNumber) {
    const recs = [];
    const get = (row, k) => (mapping[k] === null || mapping[k] === undefined) ? undefined : row[mapping[k]];
    rawRows.forEach((row, i) => {
      if (!row || row.every(c => c === '' || c === null || c === undefined)) return; // ligne vide ignorée
      const q = parseNumber(get(row, 'quantite'));
      const dlc = parseDate(get(row, 'dlc'));
      const dr = parseDate(get(row, 'dateReception'));
      const txt = k => { const v = get(row, k); return v === undefined || v === null ? '' : String(v).trim(); };
      const rec = {
        row: (firstRowNumber || 2) + i,
        emplacement: txt('emplacement'),
        produit: cleanId(get(row, 'produit')),
        description: txt('description'),
        typeProduit: txt('typeProduit'),
        status: txt('status'),
        quantite: q.value, qtyInvalid: q.invalid,
        unite: txt('unite'),
        reception: txt('reception'),
        dlc: dlc.iso, dlcRaw: txt('dlc'), dlcInvalid: dlc.invalid,
        lot: cleanId(get(row, 'lot')),
        blocage: txt('blocage'),
        contenant: cleanId(get(row, 'contenant')).toUpperCase(),
        dateReception: dr.iso || '',
        typePalette: txt('typePalette')
      };
      rec.locKey = locKey(rec.emplacement);
      rec.statusKey = normText(rec.status);
      rec.uniteKey = normText(rec.unite);
      recs.push(rec);
    });
    return recs;
  }

  /* ------------------------------------------------------------------ */
  /* Validation avant calcul (section 2.5-2.6)                           */
  /* ------------------------------------------------------------------ */
  function validateImport(recs, mapping) {
    const issues = []; const stats = {};
    const missingCols = FIELDS.filter(f => f.required && (mapping[f.key] === null || mapping[f.key] === undefined));
    missingCols.forEach(f => issues.push({ severity: 'erreur', message: 'Colonne obligatoire non associée : « ' + f.label + ' ». Associez-la manuellement.' }));
    FIELDS.filter(f => !f.required && (mapping[f.key] === null || mapping[f.key] === undefined)).forEach(f => {
      const note = {
        status: 'Sans colonne Status, aucune ligne n\'est exclue sur le statut.',
        unite: 'Sans colonne Unité, la règle CTN (0 à 5) ne peut pas s\'appliquer.',
        typeProduit: 'Sans colonne Type de produit, les familles ne sont pas identifiables.',
        dlc: 'Sans colonne Date limite consom, l\'analyse de péremption est indisponible.',
        lot: 'Sans colonne Lot, le nombre de lots est indisponible.',
        typePalette: 'Aucune colonne de type de palette : Euro/UK déterminé uniquement par la table de correspondance (Paramètres).'
      }[f.key];
      if (note) issues.push({ severity: 'avertissement', message: 'Colonne « ' + f.label + ' » absente. ' + note });
    });
    const count = (fn) => recs.filter(fn).length;
    stats.lignes = recs.length;
    stats.contenantVide = count(r => !r.contenant);
    stats.emplacementVide = count(r => !r.emplacement);
    stats.produitVide = count(r => !r.produit);
    stats.quantiteVide = count(r => r.quantite === null && !r.qtyInvalid);
    stats.quantiteInvalide = count(r => r.qtyInvalid);
    stats.dlcVide = count(r => !r.dlc && !r.dlcInvalid);
    stats.dlcInvalide = count(r => r.dlcInvalid);
    stats.uniteVide = count(r => !r.unite);
    stats.lotVide = count(r => !r.lot);
    const add = (n, sev, msg) => { if (n > 0) issues.push({ severity: sev, message: n + ' ligne(s) : ' + msg }); };
    if (mapping.contenant !== null && mapping.contenant !== undefined) add(stats.contenantVide, 'erreur', 'contenant manquant (non comptabilisable en palette).');
    if (mapping.emplacement !== null && mapping.emplacement !== undefined) add(stats.emplacementVide, 'avertissement', 'emplacement manquant.');
    add(stats.produitVide, 'avertissement', 'code produit manquant.');
    add(stats.quantiteVide, 'avertissement', 'quantité manquante (non remplacée par une valeur inventée).');
    add(stats.quantiteInvalide, 'erreur', 'quantité non numérique.');
    add(stats.dlcInvalide, 'avertissement', 'format de date limite incorrect (classée « Sans date »).');
    const sc = {};
    recs.forEach(r => { const k = r.status || '(vide)'; sc[k] = (sc[k] || 0) + 1; });
    stats.statuts = sc;
    return { issues, stats, blocking: missingCols.length > 0 };
  }

  /* ------------------------------------------------------------------ */
  /* Règles métier                                                       */
  /* ------------------------------------------------------------------ */
  function makeLocationExclusionTester(list) {
    const exact = new Set(); const prefixes = [];
    (list || []).forEach(e => {
      const s = String(e).trim(); if (!s) return;
      if (s.endsWith('*')) prefixes.push(locKey(s.slice(0, -1))); else exact.add(locKey(s));
    });
    return key => key !== '' && (exact.has(key) || prefixes.some(p => p && key.startsWith(p)));
  }
  function matchLocPattern(loc, key, pat, mode) {
    if (mode === 'prefix') return key.startsWith(locKey(pat));
    return key === locKey(pat);
  }
  function locationCapacity(loc, key, cfg) {
    for (const r of cfg.capacityRules || []) if (matchLocPattern(loc, key, r.match, 'exact') && r.mode !== 'prefix') return r.capacity;
    for (const r of cfg.capacityRules || []) if (r.mode === 'prefix' && matchLocPattern(loc, key, r.match, 'prefix')) return r.capacity;
    return cfg.defaultLocationCapacity === undefined ? null : cfg.defaultLocationCapacity;
  }
  function zoneOf(loc, mode) {
    const s = String(loc || '').trim(); if (!s) return '(sans emplacement)';
    if (mode === 'first1') return s.slice(0, 1).toUpperCase();
    if (mode === 'first2') return s.slice(0, 2).toUpperCase();
    if (mode === 'first3') return s.slice(0, 3).toUpperCase();
    const p = s.split(/[\-\s]/)[0]; return (p || s).toUpperCase();
  }
  function familyOf(rec, cfg, hasTypeCol) {
    if (!hasTypeCol) return 'Non identifiable';
    const k = normText(rec.typeProduit);
    if (!k) return 'Non classé';
    const map = {}; Object.keys(cfg.familyMap || {}).forEach(x => { map[normText(x)] = cfg.familyMap[x]; });
    return map[k] || 'Non classé';
  }
  function palletTypeFromValue(v) {
    const n = normText(v); if (!n) return null;
    if (/\b(euro|epal|eur)\b/.test(n)) return 'Euro';
    if (/\b(uk|gb|gbr)\b/.test(n)) return 'UK';
    return null;
  }

  function expiryCategory(iso, refISO) {
    if (!iso) return 'Sans date';
    if (iso < refISO) return 'Périmé';
    if (iso <= addDaysISO(refISO, 30)) return 'Critique';
    if (iso <= addDaysISO(refISO, 90)) return 'Urgent';
    if (iso <= addMonthsISO(refISO, 6)) return 'À surveiller';
    return 'Conforme';
  }
  const EXPIRY_ORDER = ['Périmé', 'Critique', 'Urgent', 'À surveiller', 'Conforme', 'Sans date'];

  function alertLevel(occupation, capacity, th) {
    const rate = capacity > 0 ? occupation / capacity * 100 : 0;
    if (occupation > capacity) return 'depassement';
    if (occupation === capacity) return 'atteinte';
    if (rate >= th.critique) return 'critique';
    if (rate >= th.attention) return 'attention';
    return 'normal';
  }

  function computeCapacity(realStock, cfg) {
    const cap = cfg.capacity;
    const forfait = cfg.forfaitMode === 'forfait' ? cfg.forfait : 0;
    const occ = realStock + forfait;
    const out = {
      capacity: cap,
      mode: cfg.forfaitMode,
      real: { palettes: realStock, remaining: cap - realStock, rate: cap > 0 ? realStock / cap * 100 : 0 },
      adjusted: { stockReel: realStock, forfait: forfait, occupation: occ, remaining: cap - occ, rate: cap > 0 ? occ / cap * 100 : 0 },
      level: alertLevel(occ, cap, cfg.thresholds),
      overflow: Math.max(0, occ - cap)
    };
    if (cfg.forfaitMode === 'zone') {
      const oldOcc = realStock + cfg.forfait;
      out.comparison = {
        ancienne: { occupation: oldOcc, remaining: cap - oldOcc, rate: oldOcc / cap * 100 },
        nouvelle: { occupation: occ, remaining: cap - occ, rate: occ / cap * 100 }
      };
      out.warning = 'Méthode de calcul modifiée : la zone des 300 emplacements est analysée directement dans les données, le forfait de ' + cfg.forfait + ' n\'est plus ajouté (aucun double comptage).';
    }
    return out;
  }

  /* Simulateur : utilise obligatoirement le calcul officiel (stock réel + forfait) ; ne modifie jamais l'extraction */
  function simulate(realStock, cfg, perReception, nbReceptions) {
    const cap = cfg.capacity;
    const forfait = cfg.forfaitMode === 'forfait' ? cfg.forfait : 0;
    const cur = realStock + forfait;
    const per = Math.max(0, Math.floor(+perReception || 0));
    const n = Math.max(0, Math.floor(+nbReceptions || 0));
    const added = per * n;
    const after = cur + added;
    const thr = [cfg.thresholds.attention, cfg.thresholds.critique, 100];
    const reached = occ => thr.map(t => (occ / cap * 100) >= t);
    return {
      stockReel: realStock, forfait, occupationActuelle: cur,
      parReception: per, nbReceptions: n, totalAjoute: added,
      occupationApres: after, restantApres: cap - after,
      tauxActuel: cap > 0 ? cur / cap * 100 : 0,
      tauxApres: cap > 0 ? after / cap * 100 : 0,
      receptionsCompletesPossibles: per > 0 ? Math.floor(Math.max(0, cap - cur) / per) : 0,
      seuils: thr,
      atteintsAvant: reached(cur), atteintsApres: reached(after),
      niveauApres: alertLevel(after, cap, cfg.thresholds),
      depassement: Math.max(0, after - cap)
    };
  }

  /* ------------------------------------------------------------------ */
  /* Analyse principale                                                  */
  /* ------------------------------------------------------------------ */
  function analyze(records, mapping, userConfig) {
    const cfg = mergeConfig(userConfig);
    const refISO = cfg.refDate || todayISO();
    const hasCol = k => mapping[k] !== null && mapping[k] !== undefined;
    const isExcludedLoc = makeLocationExclusionTester(cfg.excludedLocations);
    const statusOK = new Set((cfg.statusesIncluded || []).map(normText));
    const ctRules = (cfg.containerTypeRules || []).map(r => ({ m: String(r.match || '').trim().toUpperCase(), mode: r.mode || 'prefix', type: String(r.type || '').trim() })).filter(r => r.m && r.type);
    const NOID = 'Non identifié';
    function ctypeOf(rec) {
      const id = rec.contenant;
      for (const r of ctRules) {
        if ((r.mode === 'exact' && id === r.m) || (r.mode === 'contains' && id.includes(r.m)) || (r.mode !== 'exact' && r.mode !== 'contains' && id.startsWith(r.m))) return r.type;
      }
      if (hasCol('typePalette') && rec.typePalette) return String(rec.typePalette).trim().toUpperCase();
      return NOID;
    }
    const emptyMap = {}; Object.keys(cfg.emptyPallets || {}).forEach(k => { emptyMap[String(k).trim().toUpperCase()] = cfg.emptyPallets[k]; });

    // --- Étapes 3 à 6 : classement ligne par ligne (avant toute agrégation) ---
    const valid = [], excluded = [], emptyPalletLines = [];
    const excludedByReason = {};
    records.forEach(rec => {
      const reasons = [];
      if (hasCol('status') && !statusOK.has(rec.statusKey))
        reasons.push({ code: 'STATUT', label: 'Statut non pris en compte (' + (rec.status || 'vide') + ')' });
      if (isExcludedLoc(rec.locKey))
        reasons.push({ code: 'EMPLACEMENT', label: 'Emplacement non conforme (' + rec.emplacement + ')' });
      if (hasCol('unite') && rec.uniteKey === normText(cfg.ctnUnit) && rec.quantite !== null && rec.quantite >= cfg.ctnMin && rec.quantite <= cfg.ctnMax)
        reasons.push({ code: 'CTN', label: 'Petite quantité CTN (0 à 5)' });
      const pcode = rec.produit.toUpperCase();
      if (Object.prototype.hasOwnProperty.call(emptyMap, pcode)) {
        reasons.push({ code: 'PALETTE_VIDE', label: 'Palette vide ' + rec.produit + ' (' + emptyMap[pcode] + ')' });
        emptyPalletLines.push({ rec, type: emptyMap[pcode] });
      }
      if (reasons.length) {
        excluded.push({ rec, reasons, motif: reasons.map(r => r.label).join(' + '), code: reasons[0].code });
        const k = { STATUT: 'Statut non pris en compte', EMPLACEMENT: 'Emplacement non conforme', CTN: 'Petite quantité CTN (0 à 5)', PALETTE_VIDE: 'Palette vide' }[reasons[0].code];
        excludedByReason[k] = (excludedByReason[k] || 0) + 1;
      } else valid.push(rec);
    });

    // --- Étapes 7-10 : contenants, palettes, emplacements ---
    const anomalies = [];
    const addAnom = (type, severity, message, extra) => anomalies.push(Object.assign({ type, severity, message }, extra || {}));
    const containers = new Map();
    valid.forEach(rec => {
      if (!rec.contenant) { addAnom('Données manquantes', 'erreur', 'Ligne valide sans contenant : non comptabilisée en palette.', { row: rec.row, produit: rec.produit, location: rec.emplacement }); return; }
      let c = containers.get(rec.contenant);
      if (!c) { c = { id: rec.contenant, locations: new Set(), lines: [], qtyLines: 0, products: new Set(), families: new Set(), ptypes: new Set(), lots: new Set() }; containers.set(rec.contenant, c); }
      if (rec.emplacement) c.locations.add(rec.emplacement.trim());
      c.lines.push(rec); c.products.add(rec.produit);
      if (rec.lot) c.lots.add(rec.lot);
      c.families.add(familyOf(rec, cfg, hasCol('typeProduit')));
      let pt = hasCol('typePalette') ? palletTypeFromValue(rec.typePalette) : null;
      if (!pt) pt = cfg.productPalletMap && cfg.productPalletMap[rec.produit] ? palletTypeFromValue(cfg.productPalletMap[rec.produit]) : null;
      if (!pt) { const ct = ctypeOf(rec); if (ct !== NOID) pt = palletTypeFromValue(ct); }
      if (pt) c.ptypes.add(pt);
    });
    const containerList = [];
    containers.forEach(c => {
      c.locations = Array.from(c.locations);
      c.family = c.families.size === 1 ? Array.from(c.families)[0] : 'MIXTE';
      c.ptype = c.ptypes.size === 1 ? Array.from(c.ptypes)[0] : (c.ptypes.size > 1 ? 'Conflit' : 'Non identifiable');
      if (c.locations.length > 1) addAnom('Contenant dans plusieurs emplacements', 'erreur', 'Le contenant ' + c.id + ' est présent dans ' + c.locations.length + ' emplacements : ' + c.locations.join(', ') + '.', { container: c.id, location: c.locations.join(' | ') });
      if (c.ptype === 'Conflit') addAnom('Type de palette incohérent', 'avertissement', 'Le contenant ' + c.id + ' porte des types de palette contradictoires.', { container: c.id });
      if (c.family === 'MIXTE') addAnom('Informations incohérentes', 'info', 'Le contenant ' + c.id + ' mélange plusieurs familles de produits.', { container: c.id });
      containerList.push(c);
    });
    const palettes = containerList.length;

    // --- Annotation des lignes valides et métadonnées par contenant (types de contenants, blocage) ---
    const hasBlk = hasCol('blocage');
    const noBlk = new Set((cfg.noBlockValues || []).map(normText));
    valid.forEach(rec => {
      rec.fam = familyOf(rec, cfg, hasCol('typeProduit')); rec.zone = zoneOf(rec.emplacement, cfg.zoneMode); rec.ctype = ctypeOf(rec);
      rec.bval = !hasBlk ? null : (!rec.blocage ? '' : (noBlk.has(normText(rec.blocage)) ? '__none' : rec.blocage.trim()));
    });
    const containerMeta = {};
    containerList.forEach(c => {
      const cts = new Set(), bset = new Set(); let none = false, empty = false;
      c.lines.forEach(l => { cts.add(l.ctype); if (hasBlk) { if (l.bval === '') empty = true; else if (l.bval === '__none') none = true; else bset.add(l.bval); } });
      const ctype = cts.size === 1 ? Array.from(cts)[0] : 'Types multiples';
      const blocked = bset.size > 0;
      const bcat = !hasBlk ? null : (bset.size === 0 ? (none ? 'Sans blocage' : 'Non renseigné') : (bset.size === 1 ? Array.from(bset)[0] : 'Types multiples'));
      containerMeta[c.id] = { ctype, blocked, bcat, btypes: Array.from(bset).sort(), mixedLines: blocked && (empty || none) };
      if (bset.size > 1) addAnom('Blocages multiples', 'avertissement', 'Le contenant ' + c.id + ' porte plusieurs types de blocage : ' + Array.from(bset).sort().join(', ') + '.', { container: c.id, location: c.locations.join(' | ') });
    });
    const prefMap = {};
    containerList.forEach(c => { const m = c.id.match(/^[A-Z]+/); const k = m ? m[0].slice(0, 6) : '(sans préfixe lettres)'; prefMap[k] = (prefMap[k] || 0) + 1; });
    const containerPrefixes = Object.keys(prefMap).map(k => ({ prefix: k, containers: prefMap[k] })).sort((a, b) => b.containers - a.containers).slice(0, 30);

    // contenants présents à la fois dans une ligne exclue (autre emplacement) et valide : information
    const excludedContainerSet = new Map();
    excluded.forEach(e => { if (e.rec.contenant && e.code !== 'PALETTE_VIDE') excludedContainerSet.set(e.rec.contenant, e.rec.emplacement); });
    let mixedValidExcluded = 0;
    containers.forEach((c, id) => { if (excludedContainerSet.has(id)) mixedValidExcluded++; });
    if (mixedValidExcluded > 0) addAnom('Informations incohérentes', 'info', mixedValidExcluded + ' contenant(s) possèdent à la fois des lignes valides et des lignes exclues : compté(s) une seule fois (règle section 17).', {});

    // emplacements
    const locMap = new Map();
    containerList.forEach(c => c.locations.forEach(l => {
      const key = locKey(l);
      let o = locMap.get(key);
      if (!o) { o = { loc: l, key, zone: zoneOf(l, cfg.zoneMode), containers: new Set(), lines: 0, qty: 0 }; locMap.set(key, o); }
      o.containers.add(c.id);
    }));
    valid.forEach(rec => { if (rec.contenant && rec.emplacement) { const o = locMap.get(rec.locKey); if (o) { o.lines++; o.qty += rec.quantite || 0; } } });
    let multiNoCap = 0;
    const locations = Array.from(locMap.values()).map(o => {
      const cap = locationCapacity(o.loc, o.key, cfg);
      const n = o.containers.size;
      const over = cap !== null && cap !== undefined && n > cap;
      if (over) addAnom('Dépassement de capacité d\'emplacement', 'erreur', 'Emplacement ' + o.loc + ' : ' + n + ' contenants pour une capacité autorisée de ' + cap + '.', { location: o.loc });
      if ((cap === null || cap === undefined) && n > 1) multiNoCap++;
      return { loc: o.loc, zone: o.zone, containers: n, palettes: n, lines: o.lines, qty: o.qty, capacity: (cap === undefined ? null : cap), over };
    }).sort((a, b) => b.containers - a.containers || a.loc.localeCompare(b.loc));
    if (multiNoCap > 0) addAnom('Informations incohérentes', 'info', multiNoCap + ' emplacement(s) contiennent plusieurs contenants sans capacité configurée (Paramètres > Capacité des emplacements) : contrôle de dépassement impossible.', {});
    const occupiedLocations = locations.length;

    // données manquantes sur lignes valides
    valid.forEach(rec => {
      if (!rec.emplacement) addAnom('Données manquantes', 'avertissement', 'Emplacement manquant.', { row: rec.row, container: rec.contenant, produit: rec.produit });
      if (rec.qtyInvalid) addAnom('Données manquantes', 'erreur', 'Quantité non numérique.', { row: rec.row, container: rec.contenant, produit: rec.produit });
      else if (rec.quantite === null) addAnom('Données manquantes', 'avertissement', 'Quantité manquante.', { row: rec.row, container: rec.contenant, produit: rec.produit });
      if (!rec.produit) addAnom('Données manquantes', 'avertissement', 'Code produit manquant.', { row: rec.row, container: rec.contenant });
      if (rec.dlcInvalid) addAnom('Données manquantes', 'avertissement', 'Date limite au format incorrect : « ' + rec.dlcRaw + ' ».', { row: rec.row, container: rec.contenant, produit: rec.produit });
    });

    // --- Articles et lots ---
    const artMap = new Map(); const lotSet = new Set(); const productSet = new Set();
    valid.forEach(rec => {
      if (!rec.produit) return;
      productSet.add(rec.produit);
      const key = rec.produit + '||' + rec.uniteKey;
      let a = artMap.get(key);
      if (!a) { a = { produit: rec.produit, description: rec.description, unite: rec.unite, qty: 0, lines: 0, containers: new Set(), lots: new Set(), famille: familyOf(rec, cfg, hasCol('typeProduit')) }; artMap.set(key, a); }
      if (!a.description && rec.description) a.description = rec.description;
      a.qty += rec.quantite || 0; a.lines++;
      if (rec.contenant) a.containers.add(rec.contenant);
      if (rec.lot) { a.lots.add(rec.lot); lotSet.add(rec.produit + '||' + rec.lot); }
    });
    const articles = Array.from(artMap.values()).map(a => ({ produit: a.produit, description: a.description, unite: a.unite, famille: a.famille, qty: a.qty, lines: a.lines, palettes: a.containers.size, lots: a.lots.size }))
      .sort((x, y) => y.qty - x.qty);

    // --- Familles ---
    const famMap = {}; const famNames = FAMILIES.concat(['Non classé', 'MIXTE', 'Non identifiable']);
    famNames.forEach(n => { famMap[n] = { famille: n, palettes: 0, lines: 0, qty: 0, units: {} }; });
    containerList.forEach(c => { famMap[c.family] = famMap[c.family] || { famille: c.family, palettes: 0, lines: 0, qty: 0, units: {} }; famMap[c.family].palettes++; });
    valid.forEach(rec => {
      if (!rec.contenant) return;
      const f = familyOf(rec, cfg, hasCol('typeProduit'));
      const o = famMap[f]; o.lines++; o.qty += rec.quantite || 0;
      const u = rec.unite || '(sans unité)'; o.units[u] = (o.units[u] || 0) + (rec.quantite || 0);
    });
    const families = Object.values(famMap).filter(f => FAMILIES.includes(f.famille) || f.palettes > 0 || f.lines > 0)
      .map(f => Object.assign(f, { pct: palettes ? f.palettes / palettes * 100 : 0 }));
    const unmappedTypes = {};
    if (hasCol('typeProduit')) valid.forEach(rec => { if (familyOf(rec, cfg, true) === 'Non classé') { const k = rec.typeProduit || '(vide)'; unmappedTypes[k] = (unmappedTypes[k] || 0) + 1; } });
    const mpAbsent = !valid.some(r => hasCol('typeProduit') && familyOf(r, cfg, true) === 'MP');

    // --- Euro / UK ---
    const pt = { Euro: 0, UK: 0, 'Non identifiable': 0, Conflit: 0 };
    containerList.forEach(c => { pt[c.ptype]++; });
    const identified = pt.Euro + pt.UK;
    const palletTypes = {
      euro: pt.Euro, uk: pt.UK, nonId: pt['Non identifiable'], conflit: pt.Conflit,
      pctEuro: identified ? pt.Euro / identified * 100 : null, pctUK: identified ? pt.UK / identified * 100 : null,
      sourceDisponible: hasCol('typePalette') || Object.keys(cfg.productPalletMap || {}).length > 0
    };
    if (palletTypes.nonId > 0) addAnom('Type de palette non identifiable', 'avertissement', palletTypes.nonId + ' palette(s) dont le type (Euro/UK) n\'est pas identifiable' + (palletTypes.sourceDisponible ? '.' : ' : aucune colonne ni table de correspondance. Configurez la correspondance dans Paramètres.'), {});

    // --- Péremption ---
    const expiryLines = valid.map(rec => ({ rec, categorie: expiryCategory(rec.dlc, refISO) }));
    const expiryLinesCount = {}; EXPIRY_ORDER.forEach(c => { expiryLinesCount[c] = 0; });
    expiryLines.forEach(e => { expiryLinesCount[e.categorie]++; });
    const lotCat = new Map();
    expiryLines.forEach(e => { const k = e.rec.produit + '||' + (e.rec.lot || '(sans lot)') + '||' + (e.rec.dlc || ''); if (!lotCat.has(k)) lotCat.set(k, e.categorie); });
    const expiryLotsCount = {}; EXPIRY_ORDER.forEach(c => { expiryLotsCount[c] = 0; });
    lotCat.forEach(v => { expiryLotsCount[v]++; });

    // --- Zones ---
    const zoneMap = {};
    locations.forEach(l => { zoneMap[l.zone] = (zoneMap[l.zone] || 0) + l.containers; });
    const zones = Object.keys(zoneMap).map(z => ({ zone: z, palettes: zoneMap[z] })).sort((a, b) => b.palettes - a.palettes);

    // --- Zone des 300 (mode zone) ---
    let zone300 = null;
    if (cfg.forfaitMode === 'zone') {
      const t = makeLocationExclusionTester(cfg.zoneLocations);
      const ids = new Set(); containerList.forEach(c => { if (c.locations.some(l => t(locKey(l)))) ids.add(c.id); });
      zone300 = { palettes: ids.size, emplacements: locations.filter(l => t(locKey(l.loc))).length };
    }

    // --- Capacité ---
    const capacity = computeCapacity(palettes, cfg);

    // --- Statuts pris en compte ---
    const statusCount = {}; valid.forEach(r => { const k = r.status || '(sans statut)'; statusCount[k] = (statusCount[k] || 0) + 1; });

    const result = {
      config: cfg, refDate: refISO, columns: mapping,
      counts: {
        lignesExcel: records.length, lignesValides: valid.length, lignesExclues: excluded.length,
        contenantsDistincts: palettes, palettes, emplacementsOccupes: occupiedLocations,
        articlesDistincts: productSet.size, lots: lotSet.size
      },
      valid, excluded, excludedByReason, emptyPalletLines, containers: containerList, locations, articles, families,
      unmappedTypes, mpAbsent, palletTypes, expiryLines, expiryLinesCount, expiryLotsCount, zones, zone300,
      anomalies, capacity, statusCount, containerMeta, containerPrefixes, blockAvailable: hasBlk, ctypeConfigured: ctRules.length > 0 || hasCol('typePalette')
    };
    result.emptyPalletSummary = summarizeEmptyPallets(emptyPalletLines);
    result.checks = runChecks(result, records);
    return result;
  }

  function summarizeEmptyPallets(list) {
    const m = {};
    list.forEach(({ rec, type }) => {
      const k = rec.produit + '|' + type;
      m[k] = m[k] || { produit: rec.produit, type, lignes: 0, qty: 0 };
      m[k].lignes++; m[k].qty += rec.quantite || 0;
    });
    return Object.values(m);
  }

  /* ------------------------------------------------------------------ */
  /* Contrôles de cohérence (recalculés indépendamment)                  */
  /* ------------------------------------------------------------------ */
  function runChecks(res, records) {
    const cfg = res.config; const out = [];
    const chk = (name, pass, detail) => out.push({ name, pass: !!pass, detail });
    const exTest = makeLocationExclusionTester(cfg.excludedLocations);
    chk('Lignes Excel = lignes valides + lignes exclues', res.counts.lignesExcel === res.counts.lignesValides + res.counts.lignesExclues, res.counts.lignesExcel + ' = ' + res.counts.lignesValides + ' + ' + res.counts.lignesExclues);
    chk('Chaque ligne exclue a un motif identifiable', res.excluded.every(e => e.reasons.length > 0 && e.motif), res.excluded.length + ' ligne(s) exclue(s)');
    const ids = new Set(); res.valid.forEach(r => { if (r.contenant) ids.add(r.contenant); });
    chk('Palettes = contenants distincts des lignes valides (jamais le nombre de lignes)', res.counts.palettes === ids.size, res.counts.palettes + ' palette(s) pour ' + res.counts.lignesValides + ' ligne(s) valide(s)');
    chk('Aucun emplacement non conforme dans le stock exploitable', res.valid.every(r => !exTest(r.locKey)), '');
    const ctn = normText(cfg.ctnUnit);
    chk('Aucune ligne CTN de 0 à 5 dans le stock exploitable', res.valid.every(r => !(r.uniteKey === ctn && r.quantite !== null && r.quantite >= cfg.ctnMin && r.quantite <= cfg.ctnMax)), '');
    const ec = Object.keys(cfg.emptyPallets || {}).map(x => String(x).toUpperCase());
    chk('Codes palettes vides (' + ec.join(', ') + ') exclus du stock exploitable', res.valid.every(r => !ec.includes(r.produit.toUpperCase())), '');
    const keep = new Set((cfg.statusesIncluded || []).map(normText));
    const hasStatus = res.columns.status !== null && res.columns.status !== undefined;
    chk('Statuts Reçu et Stocké pris en compte', !hasStatus || res.valid.every(r => keep.has(r.statusKey)), Object.keys(res.statusCount).map(k => k + ' : ' + res.statusCount[k]).join(' ; '));
    const adj = res.capacity.adjusted;
    const f = cfg.forfaitMode === 'forfait' ? cfg.forfait : 0;
    chk('Forfait ajouté une seule fois après le stock réel', adj.occupation === res.counts.palettes + f && adj.forfait === f, res.counts.palettes + ' + ' + f + ' = ' + adj.occupation);
    chk('Contenants réels non modifiés par le forfait', res.counts.contenantsDistincts === res.counts.palettes && res.capacity.real.palettes === res.counts.palettes, '');
    chk('Taux officiel calculé sur ' + cfg.capacity + ' palettes', Math.abs(adj.rate - adj.occupation / cfg.capacity * 100) < 1e-9 && adj.remaining === cfg.capacity - adj.occupation, adj.rate.toFixed(2) + ' %');
    const sumLoc = res.locations.reduce((s, l) => s + l.containers, 0);
    const multi = res.containers.filter(c => c.locations.length > 1).length;
    chk('Somme des contenants par emplacement cohérente avec les palettes', multi === 0 ? sumLoc === res.counts.palettes : sumLoc >= res.counts.palettes, 'Σ emplacements = ' + sumLoc + ', palettes = ' + res.counts.palettes + (multi ? ' (' + multi + ' contenant(s) multi-emplacements)' : ''));
    chk('Somme des palettes par famille = palettes', res.families.reduce((s, x) => s + x.palettes, 0) === res.counts.palettes, '');
    chk('Euro + UK + non identifiables + conflits = palettes', res.palletTypes.euro + res.palletTypes.uk + res.palletTypes.nonId + res.palletTypes.conflit === res.counts.palettes, '');
    chk('Somme des catégories de péremption = lignes valides', Object.values(res.expiryLinesCount).reduce((a, b) => a + b, 0) === res.counts.lignesValides, '');
    chk('Les lignes sans date ne sont jamais classées « Conforme »', res.expiryLines.every(e => e.rec.dlc || e.categorie === 'Sans date'), '');
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Analyses filtrées : types de contenants et types de blocage         */
  /* Les filtres ne modifient jamais les données : ils produisent des vues. */
  /* ------------------------------------------------------------------ */
  function filterOptions(res) {
    const u = a => Array.from(new Set(a.filter(x => x !== '' && x !== null && x !== undefined))).sort((x, y) => String(x).localeCompare(String(y), 'fr', { numeric: true }));
    const ml = res.valid.filter(r => r.contenant);
    return {
      fam: u(ml.map(r => r.fam)), ctype: u(Object.keys(res.containerMeta).map(k => res.containerMeta[k].ctype)),
      bcat: res.blockAvailable ? u(Object.keys(res.containerMeta).map(k => res.containerMeta[k].bcat)) : [],
      zone: u(ml.map(r => r.zone))
    };
  }
  function emptyFilter() { return { fam: '', ctype: '', bcat: '', zone: '', loc: '', prod: '', lot: '' }; }
  function filterLines(res, f) {
    f = f || emptyFilter();
    const nl = f.loc ? locKey(f.loc) : '', np = f.prod ? normText(f.prod) : '', nlo = f.lot ? normText(f.lot) : '';
    return res.valid.filter(r => {
      if (!r.contenant) return false;
      const m = res.containerMeta[r.contenant]; if (!m) return false;
      if (f.fam && r.fam !== f.fam) return false;
      if (f.ctype && m.ctype !== f.ctype) return false;
      if (f.bcat && m.bcat !== f.bcat) return false;
      if (f.zone && r.zone !== f.zone) return false;
      if (nl && !r.locKey.includes(nl)) return false;
      if (np && !(normText(r.produit).includes(np) || normText(r.description).includes(np))) return false;
      if (nlo && !normText(r.lot).includes(nlo)) return false;
      return true;
    });
  }
  function groupContainers(lines) {
    const m = new Map();
    lines.forEach(r => {
      let c = m.get(r.contenant);
      if (!c) { c = { id: r.contenant, lines: [], qty: 0, units: {}, fams: new Set(), zones: new Set(), locs: new Set(), prods: new Set(), lots: new Set() }; m.set(r.contenant, c); }
      c.lines.push(r); const q = r.quantite || 0; c.qty += q; const u = r.unite || '(sans unité)'; c.units[u] = (c.units[u] || 0) + q;
      c.fams.add(r.fam); c.zones.add(r.zone); if (r.emplacement) c.locs.add(r.emplacement); if (r.produit) c.prods.add(r.produit); if (r.lot) c.lots.add(r.produit + '||' + r.lot);
    });
    return Array.from(m.values());
  }
  function bump(o, k, n) { o[k] = (o[k] || 0) + (n === undefined ? 1 : n); }
  function analyzeContainers(res, f) {
    const lines = filterLines(res, f), cs = groupContainers(lines), by = {};
    cs.forEach(c => {
      const t = res.containerMeta[c.id].ctype;
      const o = by[t] || (by[t] = { type: t, containers: 0, qty: 0, units: {}, byFam: {}, byZone: {}, prods: new Set() });
      o.containers++; o.qty += c.qty; Object.keys(c.units).forEach(u => bump(o.units, u, c.units[u]));
      bump(o.byFam, c.fams.size === 1 ? Array.from(c.fams)[0] : 'MIXTE'); c.zones.forEach(z => bump(o.byZone, z)); c.prods.forEach(p => o.prods.add(p));
    });
    const total = cs.length;
    const types = Object.values(by).map(o => ({ type: o.type, containers: o.containers, palettes: o.containers, qty: o.qty, units: o.units, pct: total ? o.containers / total * 100 : 0, byFam: o.byFam, byZone: o.byZone, articles: o.prods.size }))
      .sort((a, b) => (a.type === 'Non identifié') - (b.type === 'Non identifié') || b.containers - a.containers);
    return { total, lines, containers: cs, types, nonIdentified: (by['Non identifié'] || { containers: 0 }).containers };
  }
  function analyzeBlocking(res, f) {
    const lines = filterLines(res, f), cs = groupContainers(lines), by = {}, other = { 'Sans blocage': 0, 'Non renseigné': 0 };
    const blocked = [];
    cs.forEach(c => {
      const m = res.containerMeta[c.id]; c.meta = m;
      if (!m.blocked) { if (m.bcat) other[m.bcat] = (other[m.bcat] || 0) + 1; return; }
      blocked.push(c);
      const o = by[m.bcat] || (by[m.bcat] = { type: m.bcat, containers: 0, qty: 0, units: {}, prods: new Set(), lots: new Set(), byFam: {}, byZone: {} });
      o.containers++; o.qty += c.qty; Object.keys(c.units).forEach(u => bump(o.units, u, c.units[u]));
      c.prods.forEach(p => o.prods.add(p)); c.lots.forEach(l => o.lots.add(l));
      bump(o.byFam, c.fams.size === 1 ? Array.from(c.fams)[0] : 'MIXTE'); c.zones.forEach(z => bump(o.byZone, z));
    });
    const nb = blocked.length;
    const types = Object.values(by).map(o => ({ type: o.type, containers: o.containers, palettes: o.containers, pct: nb ? o.containers / nb * 100 : 0, articles: o.prods.size, lots: o.lots.size, qty: o.qty, units: o.units, byFam: o.byFam, byZone: o.byZone }))
      .sort((a, b) => (a.type === 'Types multiples') - (b.type === 'Types multiples') || b.containers - a.containers);
    const allProd = new Set(), allLot = new Set(); let qty = 0;
    blocked.forEach(c => { c.prods.forEach(p => allProd.add(p)); c.lots.forEach(l => allLot.add(l)); qty += c.qty; });
    // contenants bloqués (une ligne par contenant) et articles/lots concernés
    const contRows = blocked.map(c => ({ contenant: c.id, ctype: c.meta.ctype, famille: c.fams.size === 1 ? Array.from(c.fams)[0] : 'MIXTE', blocage: c.meta.btypes.join(' | '), multiple: c.meta.btypes.length > 1, produits: c.prods.size, lots: c.lots.size, lignes: c.lines.length, emplacement: Array.from(c.locs).join(' | '), qty: c.qty }));
    const lineRows = [];
    blocked.forEach(c => c.lines.forEach(r => lineRows.push({ contenant: c.id, ctype: c.meta.ctype, produit: r.produit, description: r.description, famille: r.fam, lot: r.lot, qty: r.quantite, unite: r.unite, emplacement: r.emplacement, blocage: r.bval === '__none' ? 'Sans blocage' : (r.bval || 'Non renseigné'), dateReception: r.dateReception, dlc: r.dlc })));
    const al = new Map();
    lineRows.forEach(r => { const k = r.produit + '||' + r.lot; let o = al.get(k); if (!o) { o = { produit: r.produit, description: r.description, famille: r.famille, lot: r.lot, qty: 0, unite: r.unite, conts: new Set(), types: new Set() }; al.set(k, o); } o.qty += r.qty || 0; o.conts.add(r.contenant); if (r.blocage !== 'Non renseigné' && r.blocage !== 'Sans blocage') o.types.add(r.blocage); });
    const artRows = Array.from(al.values()).map(o => ({ produit: o.produit, description: o.description, famille: o.famille, lot: o.lot, qty: o.qty, unite: o.unite, palettes: o.conts.size, blocages: Array.from(o.types).sort().join(' | ') })).sort((a, b) => b.palettes - a.palettes);
    return { available: res.blockAvailable, totalContainers: cs.length, blockedContainers: nb, blockedPalettes: nb, articles: allProd.size, lots: allLot.size, qty, types, other, multiples: blocked.filter(c => c.meta.btypes.length > 1).length, contRows, lineRows, artRows };
  }
  function articlesFromLines(lines) {
    const m = new Map();
    lines.forEach(r => {
      if (!r.produit) return; const k = r.produit + '||' + r.uniteKey; let a = m.get(k);
      if (!a) { a = { produit: r.produit, description: r.description, unite: r.unite, famille: r.fam, qty: 0, lines: 0, conts: new Set(), lots: new Set() }; m.set(k, a); }
      a.qty += r.quantite || 0; a.lines++; if (r.contenant) a.conts.add(r.contenant); if (r.lot) a.lots.add(r.lot);
    });
    return Array.from(m.values()).map(a => ({ produit: a.produit, description: a.description, unite: a.unite, famille: a.famille, qty: a.qty, lines: a.lines, palettes: a.conts.size, lots: a.lots.size })).sort((x, y) => y.qty - x.qty);
  }


  /* ------------------------------------------------------------------ */
  /* Profils comparables, analyses croisées, centre d'alertes            */
  /* Tout est calculé sur les données réelles ; une donnée absente donne  */
  /* « indisponible » (null), jamais une valeur inventée.                 */
  /* ------------------------------------------------------------------ */
  function blockProfile(res) {
    const meta = res.containerMeta || {}, ids = Object.keys(meta);
    const out = { available: !!res.blockAvailable, date: null, palettes: res.counts.palettes, blocked: null, pct: null, types: {}, products: {}, taux: res.capacity.adjusted.rate };
    if (!res.blockAvailable) return out;
    const blockedSet = new Set();
    ids.forEach(id => { const m = meta[id]; if (m.blocked) { blockedSet.add(id); out.types[m.bcat] = (out.types[m.bcat] || 0) + 1; } });
    out.blocked = blockedSet.size; out.pct = ids.length ? blockedSet.size / ids.length * 100 : 0;
    const pm = {};
    res.valid.forEach(r => { if (r.contenant && blockedSet.has(r.contenant) && r.produit) { (pm[r.produit] = pm[r.produit] || new Set()).add(r.contenant); } });
    Object.keys(pm).forEach(k => { out.products[k] = pm[k].size; });
    return out;
  }
  // Top N des produits les plus bloqués (par nombre de palettes bloquées contenant le produit)
  function topBlockedProducts(res, f, n) {
    const B = analyzeBlocking(res, f), m = new Map();
    B.lineRows.forEach(r => {
      if (!r.produit) return; let o = m.get(r.produit);
      if (!o) { o = { produit: r.produit, description: r.description, famille: r.famille, conts: new Set(), lots: new Set(), qty: 0, types: new Set() }; m.set(r.produit, o); }
      o.conts.add(r.contenant); if (r.lot) o.lots.add(r.lot); o.qty += r.qty || 0; if (r.blocage !== 'Non renseigné' && r.blocage !== 'Sans blocage') o.types.add(r.blocage);
    });
    return Array.from(m.values()).map(o => ({ produit: o.produit, description: o.description, famille: o.famille, palettes: o.conts.size, lots: o.lots.size, qty: o.qty, blocages: Array.from(o.types).sort().join(' | ') }))
      .sort((a, b) => b.palettes - a.palettes || b.qty - a.qty).slice(0, n || 10);
  }
  // Comparaison de deux profils (ancien A, récent B) : null si l'un des deux n'a pas la donnée
  function compareBlockProfiles(A, B) {
    if (!A || !B || !A.available || !B.available) return null;
    const names = Array.from(new Set(Object.keys(A.types).concat(Object.keys(B.types)))).sort();
    const types = names.map(t => ({ type: t, avant: A.types[t] || 0, apres: B.types[t] || 0, delta: (B.types[t] || 0) - (A.types[t] || 0) })).sort((x, y) => y.apres - x.apres);
    const prods = Array.from(new Set(Object.keys(A.products).concat(Object.keys(B.products)))).map(p => ({ produit: p, avant: A.products[p] || 0, apres: B.products[p] || 0, delta: (B.products[p] || 0) - (A.products[p] || 0) }))
      .filter(x => x.delta !== 0).sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta)).slice(0, 15);
    return { avant: A.blocked, apres: B.blocked, delta: B.blocked - A.blocked, pctAvant: A.pct, pctApres: B.pct, types, produits: prods };
  }
  // Tableaux croisés par contenant distinct : type de contenant × famille / zone / type de blocage
  function crossTables(res, f) {
    const cs = groupContainers(filterLines(res, f));
    const mk = (rowFn, colFn) => {
      const rows = {}, cols = new Set();
      cs.forEach(c => { const r = rowFn(c); (colFn(c) || []).forEach(k => { cols.add(k); rows[r] = rows[r] || {}; rows[r][k] = (rows[r][k] || 0) + 1; }); if (!rows[r]) rows[r] = {}; });
      const cl = Array.from(cols).sort((a, b) => String(a).localeCompare(String(b), 'fr', { numeric: true }));
      const rl = Object.keys(rows).sort((a, b) => (a === 'Non identifié') - (b === 'Non identifié') || a.localeCompare(b, 'fr'));
      return { cols: cl, rows: rl.map(r => ({ type: r, cells: cl.map(k => rows[r][k] || 0), total: cl.reduce((s, k) => s + (rows[r][k] || 0), 0) })) };
    };
    const ct = c => res.containerMeta[c.id].ctype;
    return {
      famille: mk(ct, c => [c.fams.size === 1 ? Array.from(c.fams)[0] : 'MIXTE']),
      zone: mk(ct, c => Array.from(c.zones)),          // un contenant sur plusieurs zones est compté dans chacune (note affichée)
      blocage: res.blockAvailable ? mk(ct, c => [res.containerMeta[c.id].bcat]) : null
    };
  }
  // Centre d'alertes. prev = profil (blockProfile) de l'extraction précédente, ou null.
  function buildAlerts(res, prev, userCfg) {
    const fd = iso => iso ? String(iso).split('-').reverse().join('/') : '?', nn = x => Number(x).toLocaleString('fr-FR'), dc = (x, k) => x.toFixed(k).replace('.', ',');
    const cfg = mergeConfig(userCfg || res.config), A = cfg.alerts, out = [];
    const add = (level, cat, title, detail) => out.push({ level, cat, title, detail });
    const c = res.capacity, a = c.adjusted, cap = c.capacity;
    const lv = { attention: ['avertissement', 'Occupation ≥ ' + cfg.thresholds.attention + ' %'], critique: ['critique', 'Occupation ≥ ' + cfg.thresholds.critique + ' %'], atteinte: ['critique', 'Capacité atteinte (100 %)'], depassement: ['critique', 'Dépassement de capacité'] }[c.level];
    if (lv) add(lv[0], 'Occupation', lv[1], 'Occupation officielle ' + a.occupation + ' / ' + cap + ' palettes (' + dc(a.rate, 2) + ' %) = stock réel ' + a.stockReel + ' + forfait ' + a.forfait + '.' + (c.overflow ? ' Dépassement : ' + c.overflow + ' palette(s).' : ''));
    // blocages
    if (!res.blockAvailable) add('info', 'Blocages', 'Analyse des blocages indisponible', 'La colonne « Type de blocage » est absente de cette extraction.');
    else {
      const cur = blockProfile(res);
      if (!prev || !prev.available) add('info', 'Blocages', 'Comparaison des blocages indisponible', prev ? 'L\'extraction précédente n\'a pas de colonne « Type de blocage ».' : 'Aucune extraction antérieure à comparer.');
      else {
        const d = cur.blocked - prev.blocked, p = prev.blocked > 0 ? d / prev.blocked * 100 : null;
        if (d >= A.blockedIncreaseMin && (p === null || p >= A.blockedIncreasePct))
          add(p !== null && p >= 2 * A.blockedIncreasePct ? 'critique' : 'avertissement', 'Blocages', 'Hausse importante des palettes bloquées', prev.blocked + ' → ' + cur.blocked + ' palettes bloquées (+' + d + (p === null ? ', aucune palette bloquée auparavant' : ', +' + dc(p, 1) + ' %') + ') depuis l\'extraction du ' + fd(prev.date) + '.');
      }
    }
    // péremption
    const withDate = res.counts.lignesValides - res.expiryLinesCount['Sans date'];
    if (withDate <= 0) add('info', 'Péremption', 'Analyse de péremption indisponible', 'Aucune date limite exploitable dans cette extraction.');
    else {
      const L = res.expiryLotsCount;
      if (L['Périmé']) add('critique', 'Péremption', L['Périmé'] + ' lot(s) périmé(s)', 'Date limite dépassée au ' + fd(res.refDate) + '. À traiter en priorité (page Dates de péremption).');
      if (L['Critique']) add('critique', 'Péremption', L['Critique'] + ' lot(s) critique(s) (≤ 30 jours)', 'Échéance dans les 30 jours après le ' + fd(res.refDate) + '.');
      if (L['Urgent']) add('avertissement', 'Péremption', L['Urgent'] + ' lot(s) urgent(s) (≤ 90 jours)', 'Échéance entre 31 et 90 jours.');
    }
    // variation de stock
    if (!prev) add('info', 'Stock', 'Variation de stock indisponible', 'Aucune extraction antérieure à comparer.');
    else {
      const d = res.counts.palettes - prev.palettes, p = prev.palettes > 0 ? d / prev.palettes * 100 : null;
      if (Math.abs(d) >= A.stockChangeMin && (p === null || Math.abs(p) >= A.stockChangePct))
        add('avertissement', 'Stock', 'Variation inhabituelle du stock (' + (d > 0 ? 'hausse' : 'baisse') + ')', prev.palettes + ' → ' + res.counts.palettes + ' palettes (' + (d > 0 ? '+' : '') + d + (p === null ? '' : ', ' + (p > 0 ? '+' : '') + dc(p, 1) + ' %') + ') depuis l\'extraction du ' + fd(prev.date) + '.');
    }
    // anomalies de contenants
    const cnt = t => res.anomalies.filter(x => x.type === t).length;
    const multi = cnt('Contenant dans plusieurs emplacements'); if (multi) add('critique', 'Contenants', multi + ' contenant(s) dans plusieurs emplacements', 'Un contenant doit n\'être que dans un seul emplacement.');
    const bm = cnt('Blocages multiples'); if (bm) add('avertissement', 'Contenants', bm + ' contenant(s) avec plusieurs types de blocage', 'Classés « Types multiples », à vérifier.');
    const tp = cnt('Type de palette incohérent'); if (tp) add('avertissement', 'Contenants', tp + ' contenant(s) avec types Euro/UK contradictoires', '');
    const miss = res.anomalies.filter(x => x.type === 'Données manquantes' && x.severity === 'erreur').length; if (miss) add('avertissement', 'Contenants', miss + ' ligne(s) valide(s) avec donnée obligatoire invalide', 'Voir la page Anomalies et exclusions.');
    // accumulation
    const over = res.locations.filter(l => l.over), hasCap = res.locations.some(l => l.capacity !== null && l.capacity !== undefined);
    if (over.length) add('critique', 'Emplacements', over.length + ' emplacement(s) au-dessus de leur capacité', over.slice(0, 5).map(l => l.loc + ' (' + l.containers + '/' + l.capacity + ')').join(', ') + (over.length > 5 ? '…' : ''));
    else if (!hasCap) add('info', 'Emplacements', 'Contrôle de capacité des emplacements impossible', 'Aucune capacité d\'emplacement configurée (Paramètres).');
    const ord = { critique: 0, avertissement: 1, info: 2 };
    return out.sort((x, y) => ord[x.level] - ord[y.level]);
  }

  /* ------------------------------------------------------------------ */
  /* Historique : instantané et comparaison                              */
  /* ------------------------------------------------------------------ */
  function makeSnapshot(res) {
    const arts = {};
    res.articles.forEach(a => { arts[a.produit + '||' + normText(a.unite)] = { produit: a.produit, description: a.description, unite: a.unite, qty: a.qty }; });
    const cont = {}; res.containers.forEach(c => { cont[c.id] = c.locations.slice().sort(); });
    const fam = {}; res.families.forEach(f => { fam[f.famille] = { palettes: f.palettes, qty: f.qty }; });
    return { articles: arts, containers: cont, families: fam };
  }
  function makeSummary(res, fileName, extractionDate) {
    const a = res.capacity.adjusted;
    return {
      date: extractionDate, fileName, lignes: res.counts.lignesExcel, lignesValides: res.counts.lignesValides,
      articles: res.counts.articlesDistincts, contenants: res.counts.contenantsDistincts, palettes: res.counts.palettes,
      emplacements: res.counts.emplacementsOccupes, forfait: a.forfait, occupationAjustee: a.occupation,
      tauxOfficiel: a.rate, tauxReel: res.capacity.real.rate, capaciteRestante: a.remaining
    };
  }
  function compareSnapshots(A, B) { // A = ancienne, B = récente
    const out = { nouveaux: [], disparus: [], hausses: [], baisses: [], contenantsNouveaux: [], contenantsDisparus: [], deplacements: [], familles: [] };
    Object.keys(B.articles).forEach(k => {
      const b = B.articles[k], a = A.articles[k];
      if (!a) out.nouveaux.push(Object.assign({}, b));
      else if (b.qty > a.qty) out.hausses.push({ produit: b.produit, description: b.description, unite: b.unite, avant: a.qty, apres: b.qty, delta: b.qty - a.qty });
      else if (b.qty < a.qty) out.baisses.push({ produit: b.produit, description: b.description, unite: b.unite, avant: a.qty, apres: b.qty, delta: b.qty - a.qty });
    });
    Object.keys(A.articles).forEach(k => { if (!B.articles[k]) out.disparus.push(Object.assign({}, A.articles[k])); });
    Object.keys(B.containers).forEach(id => {
      if (!A.containers[id]) out.contenantsNouveaux.push({ contenant: id, emplacement: B.containers[id].join(' | ') });
      else if (A.containers[id].join('|') !== B.containers[id].join('|')) out.deplacements.push({ contenant: id, avant: A.containers[id].join(' | '), apres: B.containers[id].join(' | ') });
    });
    Object.keys(A.containers).forEach(id => { if (!B.containers[id]) out.contenantsDisparus.push({ contenant: id, emplacement: A.containers[id].join(' | ') }); });
    const names = new Set(Object.keys(A.families).concat(Object.keys(B.families)));
    names.forEach(n => {
      const a = A.families[n] || { palettes: 0, qty: 0 }, b = B.families[n] || { palettes: 0, qty: 0 };
      out.familles.push({ famille: n, palettesAvant: a.palettes, palettesApres: b.palettes, delta: b.palettes - a.palettes });
    });
    return out;
  }

  return {
    FIELDS, FAMILIES, EXPIRY_ORDER, defaultConfig, mergeConfig, normText, locKey, parseNumber, parseDate, todayISO,
    detectColumns, findHeaderRow, buildRecords, validateImport, analyze, computeCapacity, simulate, alertLevel,
    filterOptions, emptyFilter, filterLines, analyzeContainers, analyzeBlocking, articlesFromLines,
    blockProfile, topBlockedProducts, compareBlockProfiles, crossTables, buildAlerts,
    expiryCategory, makeSnapshot, makeSummary, compareSnapshots, runChecks, addDaysISO, addMonthsISO
  };
});
