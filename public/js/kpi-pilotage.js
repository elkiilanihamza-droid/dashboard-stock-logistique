(function () {
  'use strict';

  let imports = [];
  let workspace = null;
  let sources = null;
  let loaded = false;
  let loading = null;
  let category = 'global';
  let preset = 'month';
  let anchor = todayISO();
  let customFrom = '';
  let customTo = '';
  let charts = [];
  let filterKey = 'kpi-pilotage-filter';

  function todayISO() {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
  }

  function fmt(value) {
    return value == null || !Number.isFinite(Number(value))
      ? 'N/A'
      : Number(value).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
  }

  function pct(value) {
    return value == null || !Number.isFinite(Number(value)) ? 'N/A' : `${fmt(value)} %`;
  }

  function loadScript(src) {
    if (src.includes('kpi-engine') && window.KpiEngine) return Promise.resolve();
    if (src.includes('logistics-engine') && window.LogisticsEngine) return Promise.resolve();
    if (src.includes('logistics-supabase-store') && window.LogisticsSupabaseStore) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src + '?v=20261227-kpi';
      script.onload = resolve;
      script.onerror = () => reject(new Error(`Chargement impossible : ${src}`));
      document.head.appendChild(script);
    });
  }

  async function loadData(force) {
    if (loading) return loading;
    loading = (async () => {
      await Promise.all([
        loadScript('js/kpi-engine.js'),
        loadScript('js/logistics-engine.js'),
        loadScript('js/logistics-supabase-store.js')
      ]);
      if (!window.PILOTAGE_BACKEND || !window.LogiStore) throw new Error('Connexion Supabase requise.');
      const ownerId = window.PILOTAGE_BACKEND.userId();
      const store = window.PILOTAGE_BACKEND.createLogisticsStore(ownerId);
      workspace = await store.load();
      imports = await window.LogiStore.list();
      if (window.PILOTAGE_BACKEND.listKpiSources) {
        sources = await window.PILOTAGE_BACKEND.listKpiSources();
      } else {
        sources = { extractions: [], config: null, latestStockRows: [] };
      }
      loaded = true;
    })();
    try { await loading; }
    catch (error) { loading = null; throw error; }
    loading = null;
  }

  async function reload() {
    loaded = false;
    workspace = null;
    sources = null;
    await loadData(true);
  }

  function filterPersist() {
    try {
      sessionStorage.setItem(filterKey, JSON.stringify({ preset, anchor, customFrom, customTo, category }));
    } catch (error) {
      console.warn('Filtres KPI non conservés :', error);
    }
  }

  function filterRestore() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(filterKey) || '{}');
      if (saved && typeof saved === 'object') {
        preset = saved.preset || 'month';
        anchor = window.KpiEngine.parseISO(saved.anchor) || todayISO();
        customFrom = window.KpiEngine.parseISO(saved.customFrom) || '';
        customTo = window.KpiEngine.parseISO(saved.customTo) || '';
        category = ['global', 'stock', 'movements', 'receipts', 'expeditions'].includes(saved.category) ? saved.category : 'global';
      }
    } catch (error) {
      console.warn('Lecture des filtres KPI impossible :', error);
    }
  }

  function normalizeLegacyOperations(items) {
    const rows = [];
    (items || []).forEach(item => {
      const payloadRows = Array.isArray(item.rows) ? item.rows
        : Array.isArray(item.payload && item.payload.rows) ? item.payload.rows
          : Array.isArray(item.data) ? item.data : [];
      payloadRows.forEach(row => {
        if (!row) return;
        const kind = String(row.kind || item.type || '').toUpperCase();
        if (!['REC', 'EXP'].includes(kind)) return;
        rows.push({
          id: row.id || `${item.key || item.name || 'legacy'}:${rows.length}`,
          importId: item.key || item.id || item.name || 'legacy',
          clientId: row.clientId || '',
          client: row.client || row.partner || '',
          kind,
          date: window.KpiEngine.parseISO(row.date) || window.LogisticsEngine.parseDate(row.date),
          number: row.bon || row.number || '',
          qty: window.LogisticsEngine.parseNumber(row.qty),
          reworkedQty: kind === 'REC' ? window.LogisticsEngine.parseNumber(row.redo ?? row.reworkedQty) : null,
          status: row.status || '',
          shift: row.shift || '',
          shiftPrep: row.shiftPrep || '',
          shiftUnload: row.shiftUnload || '',
          shiftPut: row.shiftPut || '',
          startTime: row.startTime || '',
          endTime: row.endTime || '',
          durationMinutes: row.hours != null ? window.LogisticsEngine.parseNumber(row.hours) * 60 : row.durationMinutes,
          partner: row.partner || row.fournisseur || row.ville || ''
        });
      });
    });
    return rows;
  }

  function operationRows() {
    const current = workspace && Array.isArray(workspace.operations) ? workspace.operations : [];
    const legacy = normalizeLegacyOperations(imports);
    const merged = current.concat(legacy);
    const unique = new Map();
    merged.forEach(row => {
      if (!row || !row.kind) return;
      const key = window.LogisticsEngine.operationKey(row);
      if (!unique.has(key)) unique.set(key, Object.assign({}, row));
    });
    return Array.from(unique.values());
  }

  function movementRows() {
    const rows = workspace && Array.isArray(workspace.movements) ? workspace.movements : [];
    const unique = new Map();
    rows.forEach(row => {
      if (!row) return;
      const key = [
        row.clientId || '',
        row.date || row.dateTime || '',
        row.productId || row.productCode || '',
        row.type || '',
        row.signedQuantity ?? row.quantity ?? '',
        row.unit || row.unitOriginal || '',
        row.lot || ''
      ].join('|');
      if (!unique.has(key)) unique.set(key, Object.assign({}, row));
    });
    return Array.from(unique.values()).map(row => {
      const date = window.LogisticsEngine.parseDate(row.date || row.dateTime);
      return Object.assign({}, row, { date });
    });
  }

  function filteredOperationRows(range) {
    return operationRows().filter(row => window.KpiEngine.inRange(row.date, range));
  }

  function filteredMovementRows(range) {
    return movementRows().filter(row => window.KpiEngine.inRange(row.date, range));
  }

  function stockSnapshotRows(range) {
    const snapshots = workspace && Array.isArray(workspace.stockSnapshots) ? workspace.stockSnapshots : [];
    const filtered = snapshots.filter(snapshot => {
      const date = window.KpiEngine.parseISO(snapshot.importedAt || snapshot.stockDate);
      return window.KpiEngine.inRange(date, range);
    });
    return filtered;
  }

  function latestStockContext(range) {
    const snapshots = stockSnapshotRows(range);
    if (!snapshots.length) return null;
    snapshots.sort((a, b) => String(b.importedAt || b.stockDate || '').localeCompare(String(a.importedAt || a.stockDate || '')));
    return snapshots[0];
  }

  function destroyCharts() {
    charts.forEach(chart => {
      try { chart.destroy(); } catch (error) { /* no-op */ }
    });
    charts = [];
  }

  function mountChart(id, type, labels, datasets, options) {
    if (!window.Chart) return;
    const canvas = document.getElementById(id);
    if (!canvas) return;
    charts.push(new Chart(canvas, window.ChartAnalytics.enhanceConfig({
      type,
      data: { labels, datasets },
      options: Object.assign({
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom' } },
        scales: type === 'doughnut' ? {} : { y: { beginAtZero: true } }
      }, options || {})
    })));
  }

  function card(title, value, unit, formula, source, status, detail) {
    const level = status === 'bad' ? 'bad' : status === 'warn' ? 'warn' : status === 'good' ? 'good' : 'neutral';
    return `<article class="kpi-pilot-card kpi-pilot-${level}" title="${esc(detail || '')}">
      <div class="kpi-pilot-card-title">${esc(title)}</div>
      <div class="kpi-pilot-value">${esc(value)}${unit ? `<span>${esc(unit)}</span>` : ''}</div>
      <div class="kpi-pilot-explain"><b>Formule:</b> ${esc(formula)}</div>
      <div class="kpi-pilot-source"><b>Source:</b> ${esc(source)}</div>
    </article>`;
  }

  function tableMarkup(columns, rows) {
    if (!rows.length) return '<p class="kpi-pilot-empty">Aucune donnée pour la période.</p>';
    return `<div class="kpi-pilot-table-wrap"><table class="kpi-pilot-table"><thead><tr>${columns.map(column => `<th>${esc(column.label)}</th>`).join('')}</tr></thead><tbody>${rows.map(row =>
      `<tr>${columns.map(column => `<td>${esc(column.value ? column.value(row) : row[column.key])}</td>`).join('')}</tr>`
    ).join('')}</tbody></table></div>`;
  }

  function stockCategorySummary(range) {
    const snapshot = latestStockContext(range);
    if (!snapshot) return null;
    const results = workspace && Array.isArray(workspace.stockResults)
      ? workspace.stockResults.filter(result => result.importId === snapshot.importId && result.clientId === snapshot.clientId)
      : [];
    if (!results.length) return null;
    const result = results[0];
    const rows = Array.isArray(result.rows) ? result.rows : [];
    const counts = {
      rupture: rows.filter(row => row.status === 'Rupture').length,
      low: rows.filter(row => row.status === 'Stock faible').length,
      available: rows.filter(row => row.status === 'Disponible').length,
      unverifiable: rows.filter(row => row.status === 'Non vérifiable').length,
      anomaly: rows.filter(row => row.status === 'Anomalie à vérifier').length,
      unreferenced: rows.filter(row => row.status === 'Hors référentiel').length
    };
    const total = counts.rupture + counts.low + counts.available;
    return Object.assign({}, counts, {
      total,
      ruptureRate: window.KpiEngine.percentage(counts.rupture, total),
      snapshot,
      rows
    });
  }

  function ctnStockQuantity(rows) {
    let total = 0;
    let valid = 0;
    (rows || []).forEach(row => {
      const unit = window.LogisticsEngine.normalizeUnit(row.unit || row.unitOriginal);
      if (unit !== 'CTN') return;
      const quantity = window.LogisticsEngine.parseNumber(row.quantity);
      if (quantity != null) {
        total += quantity;
        valid += 1;
      }
    });
    return valid ? total : null;
  }

  function stockCapacitySummary() {
    const source = sources || { extractions: [], config: null, latestStockRows: [] };
    const extraction = source.extractions && source.extractions[0];
    const capacity = source.config && source.config.capacity != null
      ? Number(source.config.capacity)
      : (window.StockEngine && window.StockEngine.defaultConfig ? Number(window.StockEngine.defaultConfig().capacity) : 10000);
    const occupied = extraction && extraction.occupied_locations != null
      ? Number(extraction.occupied_locations) : null;
    if (!extraction || occupied == null || !Number.isFinite(capacity) || capacity <= 0) return null;
    return {
      extraction,
      occupied,
      capacity,
      rate: window.KpiEngine.percentage(occupied, capacity)
    };
  }

  function dormantSummary(range) {
    const complete = workspace && Array.isArray(workspace.imports)
      ? workspace.imports.some(item => item.type === 'movements' && item.completeCoverage &&
        window.KpiEngine.inRange(item.period && item.period.from, range) &&
        window.KpiEngine.inRange(item.period && item.period.to, range))
      : false;
    if (!complete) return null;
    const snapshots = stockSnapshotRows(range);
    if (!snapshots.length) return null;
    const snapshot = snapshots[0];
    const stockRows = (workspace.stockRows || []).filter(row => row.importId === snapshot.importId);
    const productIds = new Set(stockRows.map(row => `${row.clientId}|${row.productCode}`).filter(Boolean));
    const movementIds = new Set(filteredMovementRows(range).map(row => `${row.clientId}|${row.productId}`).filter(Boolean));
    const dormant = Array.from(productIds).filter(key => !movementIds.has(key)).length;
    return { complete: true, total: productIds.size, dormant, rate: window.KpiEngine.percentage(dormant, productIds.size) };
  }

  function blockedStockSummary() {
    const rows = sources && Array.isArray(sources.latestStockRows) ? sources.latestStockRows : [];
    if (!rows.length) return null;
    const groups = new Map();
    rows.forEach(row => {
      const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
      const type = String(row.type_blocage ?? raw.typeBlocage ?? raw.type_blocage ?? 'Non renseigné').trim() || 'Non renseigné';
      if (/sans\s*blocage|aucun|non bloq/i.test(type)) return;
      if (!groups.has(type)) groups.set(type, { type, count: 0 });
      groups.get(type).count += 1;
    });
    return Array.from(groups.values()).sort((a, b) => b.count - a.count);
  }

  function stockSummary(range) {
    const snapshot = latestStockContext(range);
    const stockRows = snapshot
      ? (workspace && Array.isArray(workspace.stockRows) ? workspace.stockRows.filter(row => row.importId === snapshot.importId) : [])
      : [];
    const ctn = ctnStockQuantity(stockRows);
    const category = stockCategorySummary(range);
    const capacity = stockCapacitySummary();
    const dormant = dormantSummary(range);
    const blocked = blockedStockSummary();
    const extractions = (sources && Array.isArray(sources.extractions) ? sources.extractions : [])
      .filter(item => window.KpiEngine.inRange(String(item.extraction_date || '').slice(0, 10), range))
      .slice().sort((a, b) => String(a.extraction_date).localeCompare(String(b.extraction_date)));
    return { snapshot, stockRows, ctn, category, capacity, dormant, blocked, extractions };
  }

  function movementSummary(range) {
    const rows = filteredMovementRows(range);
    const inbound = rows.filter(row => row.flow === 'in');
    const outbound = rows.filter(row => row.flow === 'out');
    const review = rows.filter(row => row.needsReview);
    const ctnInbound = inbound.filter(row => window.LogisticsEngine.normalizeUnit(row.unit || row.unitOriginal) === 'CTN')
      .reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
    const ctnOutbound = outbound.filter(row => window.LogisticsEngine.normalizeUnit(row.unit || row.unitOriginal) === 'CTN')
      .reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
    const top = new Map();
    rows.forEach(row => {
      const label = row.productId || row.productCode || 'Produit non renseigné';
      if (!top.has(label)) top.set(label, { label, count: 0, quantity: 0 });
      const item = top.get(label);
      item.count += 1;
      if (row.amount != null) item.quantity += Number(row.amount) || 0;
    });
    const trend = window.KpiEngine.trend(rows, 'date', 'day', 'amount');
    return {
      rows, total: rows.length, inbound: inbound.length, outbound: outbound.length, review: review.length,
      ctnBalance: ctnInbound - ctnOutbound, ctnInbound, ctnOutbound,
      top: Array.from(top.values()).sort((a, b) => b.quantity - a.quantity || b.count - a.count).slice(0, 10),
      trend
    };
  }

  function operationSummary(range) {
    const rows = filteredOperationRows(range);
    const rec = rows.filter(row => row.kind === 'REC');
    const exp = rows.filter(row => row.kind === 'EXP');
    const uniqueRec = window.LogisticsEngine.uniqueOperations(rec);
    const uniqueExp = window.LogisticsEngine.uniqueOperations(exp);
    const recQty = uniqueRec.reduce((sum, row) => sum + (row.qty != null ? Number(row.qty) : 0), 0);
    const expQty = uniqueExp.reduce((sum, row) => sum + (row.qty != null ? Number(row.qty) : 0), 0);
    const receivedValid = uniqueRec.filter(row => row.validQty > 0);
    const reworkedValid = uniqueRec.filter(row => row.validReworkedQty > 0);
    const reworked = reworkedValid.reduce((sum, row) => sum + Number(row.reworkedQty || 0), 0);
    const reworkedRate = reworkedValid.length === uniqueRec.length && receivedValid.length === uniqueRec.length && recQty > 0
      ? window.KpiEngine.percentage(reworked, recQty) : null;
    const recDurations = uniqueRec.filter(row => row.durationMinutes != null).map(row => row.durationMinutes);
    const expLoaded = uniqueExp.filter(row => row.status && window.LogisticsEngine.normalize(row.status) === 'chargee');
    const expDurations = expLoaded.filter(row => row.durationMinutes != null).map(row => row.durationMinutes);
    const recCompliant = recDurations.filter(value => value <= 60).length;
    const expCompliant = expDurations.filter(value => value <= 120).length;
    const supplierMap = new Map();
    uniqueRec.forEach(row => {
      const label = row.partner || 'Fournisseur non renseigné';
      if (!supplierMap.has(label)) supplierMap.set(label, { label, count: 0, quantity: 0 });
      const item = supplierMap.get(label);
      item.count += 1;
      if (row.qty != null) item.quantity += Number(row.qty);
    });
    const clientMap = new Map();
    uniqueExp.forEach(row => {
      const label = row.client || 'Client non renseigné';
      if (!clientMap.has(label)) clientMap.set(label, { label, count: 0, quantity: 0 });
      const item = clientMap.get(label);
      item.count += 1;
      if (row.qty != null) item.quantity += Number(row.qty);
    });
    const recTrend = window.KpiEngine.trend(uniqueRec, 'date', 'day', 'qty');
    const expTrend = window.KpiEngine.trend(uniqueExp, 'date', 'day', 'qty');
    return {
      rows, rec, exp, uniqueRec, uniqueExp,
      recCount: uniqueRec.length, expCount: uniqueExp.length,
      recQty, expQty,
      recAverage: uniqueRec.length ? recQty / uniqueRec.length : null,
      expAverage: uniqueExp.length ? expQty / uniqueExp.length : null,
      reworked, reworkedRate,
      recCompliantRate: window.KpiEngine.percentage(recCompliant, recDurations.length),
      expCompliantRate: window.KpiEngine.percentage(expCompliant, expDurations.length),
      recMissingDuration: uniqueRec.length - recDurations.length,
      expMissingDuration: expLoaded.length - expDurations.length,
      suppliers: Array.from(supplierMap.values()).sort((a, b) => b.quantity - a.quantity),
      clients: Array.from(clientMap.values()).sort((a, b) => b.quantity - a.quantity),
      recTrend, expTrend
    };
  }

  function destroyedCharts() {
    return;
  }

  function renderFilter(host) {
    const presets = [
      ['today', 'Aujourd’hui'], ['yesterday', 'Hier'], ['week', 'Cette semaine'],
      ['month', 'Ce mois'], ['previous-month', 'Mois précédent'], ['year', 'Année'],
      ['custom', 'Période personnalisée'], ['all', 'Toute la période']
    ];
    host.innerHTML = `<div class="kpi-pilot-toolbar">
      <div class="kpi-pilot-presets">${presets.map(([value, label]) =>
        `<button type="button" data-kpi-preset="${value}" class="${preset === value ? 'active' : ''}">${esc(label)}</button>`
      ).join('')}</div>
      <label>Date de référence ${window.FrenchDateField.render('kpiAnchor', anchor, false)}</label>
      <label>Du ${window.FrenchDateField.render('kpiCustomFrom', customFrom, true)}</label>
      <label>Au ${window.FrenchDateField.render('kpiCustomTo', customTo, true)}</label>
      <button type="button" id="kpiRefresh" class="primary">Actualiser</button>
    </div>
    <div class="kpi-pilot-tabs" role="tablist">
      ${[
        ['global', 'Vue globale'], ['stock', 'Stock'], ['movements', 'Mouvements'],
        ['receipts', 'Réceptions'], ['expeditions', 'Expéditions']
      ].map(([value, label]) => `<button type="button" role="tab" data-kpi-category="${value}" class="${category === value ? 'active' : ''}">${esc(label)}</button>`).join('')}
    </div>`;
  }

  function bindFilter(host, rerender) {
    host.querySelectorAll('[data-kpi-preset]').forEach(button => {
      button.onclick = () => {
        preset = button.dataset.kpiPreset;
        filterPersist();
        rerender();
      };
    });
    host.querySelectorAll('[data-kpi-category]').forEach(button => {
      button.onclick = () => {
        category = button.dataset.kpiCategory;
        filterPersist();
        rerender();
      };
    });
    window.FrenchDateField.bind(host, 'kpiAnchor', iso => {
      if (!iso) return;
      anchor = iso;
      filterPersist();
      rerender();
    }, false);
    window.FrenchDateField.bind(host, 'kpiCustomFrom', iso => {
      preset = 'custom';
      customFrom = iso || '';
      filterPersist();
      rerender();
    }, true);
    window.FrenchDateField.bind(host, 'kpiCustomTo', iso => {
      preset = 'custom';
      customTo = iso || '';
      filterPersist();
      rerender();
    }, true);
    const refresh = host.querySelector('#kpiRefresh');
    if (refresh) refresh.onclick = async () => {
      refresh.disabled = true;
      refresh.textContent = 'Actualisation…';
      try {
        await reload();
        rerender();
      } catch (error) {
        host.insertAdjacentHTML('afterbegin', `<div class="kpi-pilot-error">Actualisation impossible : ${esc(error.message || error)}</div>`);
      } finally {
        refresh.disabled = false;
        refresh.textContent = 'Actualiser';
      }
    };
  }

  function trendCard(title, data, label1, label2) {
    const id = `kpi-chart-${title.replace(/[^a-z0-9]/gi, '').toLowerCase()}-${Math.random().toString(36).slice(2)}`;
    const labels = data.map(item => item.label);
    return {
      id,
      html: `<div class="kpi-pilot-chart"><h3>${esc(title)}</h3><div class="kpi-pilot-chart-wrap"><canvas id="${esc(id)}"></canvas></div></div>`,
      mount: () => mountChart(id, 'line', labels, [
        { label: label1, data: data.map(item => item.quantity), borderColor: '#2f7dd1', backgroundColor: 'rgba(47,125,209,.12)', tension: .25 },
        { label: label2 || 'Nombre', data: data.map(item => item.count), borderColor: '#1f9d6b', backgroundColor: 'rgba(31,157,107,.12)', tension: .25 }
      ])
    };
  }

  function renderStock(host, range) {
    const summary = stockSummary(range);
    const capacity = summary.capacity;
    const category = summary.category;
    const dormant = summary.dormant;
    const blocked = summary.blocked;
    const cards = [
      card('Taux d’occupation', capacity ? fmt(capacity.rate) : 'N/A', capacity ? '%' : '', 'Emplacements occupés / capacité × 100', capacity ? `extraction ${esc(capacity.extraction.file_name || '')}, extraction stock` : 'Extraction ou capacité absente', capacity ? (capacity.rate >= 95 ? 'bad' : capacity.rate >= 90 ? 'warn' : 'good') : 'neutral'),
      card('Stock CTN', summary.ctn == null ? 'N/A' : fmt(summary.ctn), 'CTN', 'Somme des quantités normalisées CT/CTN', 'Référentiel workspace: stockRows', summary.ctn == null ? 'neutral' : 'good'),
      card('Taux de rupture', category ? pct(category.ruptureRate) : 'N/A', category ? '' : '', 'Articles en rupture / articles évaluables', 'workspace: stockResults', category && category.ruptureRate >= 10 ? 'bad' : 'neutral'),
      card('Stock dormants', dormant ? fmt(dormant.dormant) : 'N/A', dormant ? 'articles' : '', 'Articles du stock sans mouvement / articles suivis', dormant ? 'stockRows + mouvements complets' : 'Couverture mouvements complète absente', dormant ? (dormant.rate >= 20 ? 'bad' : 'warn') : 'neutral'),
      card('Stock bloqué', blocked ? fmt(blocked.reduce((sum, row) => sum + row.count, 0)) : 'N/A', blocked ? 'lignes' : '', 'Nombre de lignes par type de blocage', blocked ? 'extraction: stock_details.type_blocage/status' : 'Colonne blocage absente', blocked ? 'warn' : 'neutral'),
      card('Taux rotation', 'N/A', '', 'Sorties CTN sur stock moyen CTN — non calculable', 'Données début/fin de stock insuffisantes', 'neutral'),
      card('Couverture stock', 'N/A', '', 'Stock disponible / consommation moyenne — non calculable', 'Historique consommation insuffisant', 'neutral'),
      card('Taux surstock', 'N/A', '', 'Articles au-dessus du seuil métier — seuil absent', 'Référentiel et seuil surstock requis', 'neutral')
    ];
    let html = `<section class="kpi-pilot-category"><h2>Stock</h2><div class="kpi-pilot-grid">${cards.join('')}</div>`;
    html += `<div class="kpi-pilot-grid kpi-pilot-two">
      <div class="kpi-pilot-card-panel"><h3>Répartition des articles en stock</h3>${category ? tableMarkup([
        { key: 'label', label: 'Statut', value: row => row.label },
        { key: 'count', label: 'Nombre', value: row => fmt(row.count) },
        { key: 'share', label: 'Part', value: row => pct(row.share) }
      ], [
        { label: 'Rupture', count: category.rupture, share: window.KpiEngine.percentage(category.rupture, category.total) },
        { label: 'Stock faible', count: category.low, share: window.KpiEngine.percentage(category.low, category.total) },
        { label: 'Disponible', count: category.available, share: window.KpiEngine.percentage(category.available, category.total) },
        { label: 'Non vérifiable', count: category.unverifiable, share: null },
        { label: 'Anomalie', count: category.anomaly, share: null }
      ]) : '<p class="kpi-pilot-empty">Aucun snapshot stock calculé.</p>'}</div>
      <div class="kpi-pilot-card-panel"><h3>Stock bloqué par type</h3>${blocked ? tableMarkup([
        { key: 'type', label: 'Type de blocage' },
        { key: 'count', label: 'Lignes', value: row => fmt(row.count) }
      ], blocked) : '<p class="kpi-pilot-empty">Type de blocage ou extraction stock indisponible.</p>'}</div></div>`;
    const evolution = summary.extractions.map(row => ({
      label: String(row.extraction_date || '').slice(0, 10),
      count: Number(row.total_rows) || 0,
      quantity: Number(row.total_palets) || 0
    }));
    if (evolution.length) {
      const trend = trendCard('Évolution du volume stock', evolution, 'Palettes', 'Lignes');
      html += trend.html;
      html += '</section>';
      return { html, trends: [trend] };
    }
    html += '</section>';
    return { html, trends: [] };
  }

  function renderMovements(host, range) {
    const summary = movementSummary(range);
    const totalValid = summary.inbound + summary.outbound;
    const cards = [
      card('Mouvements totaux', fmt(summary.total), 'mouvements', 'Nombre de lignes mouvement dédupliquées', 'workspace: movements', summary.total ? 'good' : 'neutral'),
      card('Entrées', fmt(summary.inbound), 'lignes', 'Nombre de mouvements avec sens entrée', 'workspace: movements.flow=in', 'good'),
      card('Sorties', fmt(summary.outbound), 'lignes', 'Nombre de mouvements avec sens sortie', 'workspace: movements.flow=out', 'good'),
      card('Solde CTN', fmt(summary.ctnBalance), 'CTN', 'Entrées CTN - sorties CTN', 'workspace: movements (unités CT/CTN uniquement)', 'neutral'),
      card('Lignes à vérifier', fmt(summary.review), 'lignes', 'Nombre de mouvements avec signe/type contradictoires', 'workspace: movements.needsReview', summary.review ? 'bad' : 'good')
    ];
    const trend = trendCard('Évolution quotidienne des mouvements', summary.trend, 'Quantité', 'Nombre');
    const html = `<section class="kpi-pilot-category"><h2>Mouvements</h2><div class="kpi-pilot-grid">${cards.join('')}</div>
      <div class="kpi-pilot-grid kpi-pilot-two">
        <div class="kpi-pilot-card-panel"><h3>Articles les plus mouvementés</h3>${tableMarkup([
          { key: 'label', label: 'Produit' }, { key: 'count', label: 'Mouvements', value: row => fmt(row.count) },
          { key: 'quantity', label: 'Quantité absolue', value: row => fmt(row.quantity) }
        ], summary.top)}</div>
        <div class="kpi-pilot-card-panel"><h3>Emplacements les plus sollicités</h3><p class="kpi-pilot-empty">Indicateur indisponible: le fichier mouvements ne fournit pas d’emplacement exploitable.</p></div>
      </div>${trend.html}</section>`;
    return { html, trends: [trend] };
  }

  function renderOperations(host, range) {
    const summary = operationSummary(range);
    const cards = [
      card('Réceptions', fmt(summary.recCount), 'opérations', 'Nombre d’opérations REC distinctes', 'workspace operations + historique REC/EXP', 'good'),
      card('Quantité reçue', fmt(summary.recQty), 'palettes', 'Somme des quantités valide des réceptions', 'workspace operations.qty', 'good'),
      card('Moyenne par réception', fmt(summary.recAverage), 'palettes', 'Quantité reçue / nombre de réceptions', 'workspace operations.qty', 'neutral'),
      card('Conformité réception', pct(summary.recCompliantRate), '', 'Durées <= 60 min / durées valides', 'operation durationMinutes', summary.recCompliantRate != null && summary.recCompliantRate < 80 ? 'bad' : 'neutral'),
      card('Palettes refaites', fmt(summary.reworked), 'palettes', 'Somme reworkedQty des réceptions', 'operation reworkedQty', 'warn'),
      card('Taux refaites', pct(summary.reworkedRate), '', 'Palettes refaites / palettes reçues', 'reworkedQty / qty', summary.reworkedRate != null && summary.reworkedRate >= 10 ? 'warn' : 'neutral')
    ];
    const trend = trendCard('Évolution journalière des réceptions', summary.recTrend, 'Quantité reçue', 'Nombre');
    const html = `<section class="kpi-pilot-category"><h2>Réceptions</h2><div class="kpi-pilot-grid">${cards.join('')}</div>
      <div class="kpi-pilot-grid kpi-pilot-two">
        <div class="kpi-pilot-card-panel"><h3>Classement fournisseurs</h3>${tableMarkup([
          { key: 'label', label: 'Fournisseur' }, { key: 'count', label: 'Réceptions', value: row => fmt(row.count) },
          { key: 'quantity', label: 'Palettes', value: row => fmt(row.quantity) }
        ], summary.suppliers)}</div>
        <div class="kpi-pilot-card-panel"><h3>Indicateurs indisponibles</h3><p class="kpi-pilot-empty">Retards, quantité attendue vs reçue et conformité qualité ne sont pas calculables: les colonnes prévues/réelles qualité sont absentes.</p></div>
      </div>${trend.html}</section>`;
    return { html, trends: [trend] };
  }

  function renderExpeditions(host, range) {
    const summary = operationSummary(range);
    const cards = [
      card('Expéditions', fmt(summary.expCount), 'opérations', 'Nombre d’opérations EXP distinctes', 'workspace operations + historique REC/EXP', 'good'),
      card('Quantité expédiée', fmt(summary.expQty), 'palettes', 'Somme des quantités valides des expéditions', 'workspace operations.qty', 'good'),
      card('Moyenne par expédition', fmt(summary.expAverage), 'palettes', 'Quantité expédiée / nombre d’expéditions', 'workspace operations.qty', 'neutral'),
      card('Respect des délais', pct(summary.expCompliantRate), '', 'Durées chargement <= 120 min / durées valides', 'operation durationMinutes + status Chargée', summary.expCompliantRate != null && summary.expCompliantRate < 80 ? 'bad' : 'neutral'),
      card('Expédition complète', 'N/A', '', 'Quantité expédiée / quantité commandée - non calculable', 'Colonne quantité commandée absente', 'neutral'),
      card('Dépassements / données manquantes', fmt(summary.expMissingDuration), 'durées', 'Chargements déclarés sans durée calculable', 'workspace operations.durationMinutes', summary.expMissingDuration ? 'warn' : 'good')
    ];
    const trend = trendCard('Évolution journalière des expéditions', summary.expTrend, 'Quantité expédiée', 'Nombre');
    const html = `<section class="kpi-pilot-category"><h2>Expéditions</h2><div class="kpi-pilot-grid">${cards.join('')}</div>
      <div class="kpi-pilot-grid kpi-pilot-two">
        <div class="kpi-pilot-card-panel"><h3>Classement clients</h3>${tableMarkup([
          { key: 'label', label: 'Client' }, { key: 'count', label: 'Expéditions', value: row => fmt(row.count) },
          { key: 'quantity', label: 'Palettes', value: row => fmt(row.quantity) }
        ], summary.clients)}</div>
        <div class="kpi-pilot-card-panel"><h3>Indicateurs indisponibles</h3><p class="kpi-pilot-empty">Écart quantité commandée/expédiée et taux d’expédition complète nécessitent une colonne commande ou attendu.</p></div>
      </div>${trend.html}</section>`;
    return { html, trends: [trend] };
  }

  function renderGlobal(host, range) {
    const movements = movementSummary(range);
    const operations = operationSummary(range);
    const stock = stockSummary(range);
    const previousRange = window.KpiEngine.previousRange(range);
    const previousMovements = movementSummary(previousRange);
    const previousOperations = operationSummary(previousRange);
    const recChange = window.KpiEngine.changePercentage(operations.recCount, previousOperations.recCount);
    const expChange = window.KpiEngine.changePercentage(operations.expCount, previousOperations.expCount);
    const movementChange = window.KpiEngine.changePercentage(movements.total, previousMovements.total);
    const alerts = [];
    if (recChange != null && Math.abs(recChange) >= 20) alerts.push(`Réceptions: ${recChange >= 0 ? '+' : ''}${fmt(recChange)} %`);
    if (expChange != null && Math.abs(expChange) >= 20) alerts.push(`Expéditions: ${expChange >= 0 ? '+' : ''}${fmt(expChange)} %`);
    if (movementChange != null && Math.abs(movementChange) >= 20) alerts.push(`Mouvements: ${movementChange >= 0 ? '+' : ''}${fmt(movementChange)} %`);
    if (operations.recMissingDuration) alerts.push(`${operations.recMissingDuration} réception(s) sans durée`);
    if (operations.expMissingDuration) alerts.push(`${operations.expMissingDuration} expédition(s) chargée(s) sans durée`);
    if (movements.review) alerts.push(`${movements.review} mouvement(s) à vérifier`);
    const cards = [
      card('Réceptions', fmt(operations.recCount), 'opérations', 'Nombre d’opérations REC distinctes', 'workspace operations', recChange == null ? 'neutral' : (recChange < -20 ? 'bad' : recChange > 20 ? 'warn' : 'good')),
      card('Expéditions', fmt(operations.expCount), 'opérations', 'Nombre d’opérations EXP distinctes', 'workspace operations', expChange == null ? 'neutral' : (expChange < -20 ? 'bad' : expChange > 20 ? 'warn' : 'good')),
      card('Activité mouvements', fmt(movements.total), 'lignes', 'Nombre de lignes mouvement dédupliquées', 'workspace movements', movementChange == null ? 'neutral' : (Math.abs(movementChange) >= 20 ? 'warn' : 'good')),
      card('Stock CTN', stock.ctn == null ? 'N/A' : fmt(stock.ctn), 'CTN', 'Somme CT/CTN sur le snapshot sélectionné', 'workspace stockRows', 'neutral'),
      card('Anomalies mouvements', fmt(movements.review), 'lignes', 'Nombre de mouvements à vérifier', 'workspace movements.needsReview', movements.review ? 'bad' : 'good'),
      card('Alertes période', fmt(alerts.length), 'alertes', 'Variations >= 20 % ou données manquantes/anomalies', 'Calcul croisé KPI', alerts.length ? 'bad' : 'good')
    ];
    const trendData = [];
    const labels = new Set();
    operations.recTrend.forEach(item => labels.add(item.label));
    operations.expTrend.forEach(item => labels.add(item.label));
    const sortedLabels = Array.from(labels).sort();
    const recMap = new Map(operations.recTrend.map(item => [item.label, item]));
    const expMap = new Map(operations.expTrend.map(item => [item.label, item]));
    const trend = {
      id: 'kpiGlobalTrend',
      html: `<div class="kpi-pilot-chart"><h3>Activité REC / EXP par jour</h3><div class="kpi-pilot-chart-wrap"><canvas id="kpiGlobalTrend"></canvas></div></div>`,
      mount: () => mountChart('kpiGlobalTrend', 'line', sortedLabels, [
        { label: 'Réceptions', data: sortedLabels.map(label => recMap.get(label)?.count || 0), borderColor: '#1f9d6b', tension: .25 },
        { label: 'Expéditions', data: sortedLabels.map(label => expMap.get(label)?.count || 0), borderColor: '#2f7dd1', tension: .25 }
      ])
    };
    const alertHtml = alerts.length
      ? `<div class="kpi-pilot-alerts">${alerts.map(alert => `<div class="kpi-pilot-alert">${esc(alert)}</div>`).join('')}</div>`
      : '<p class="kpi-pilot-empty">Aucune alerte sur les données disponibles.</p>';
    const html = `<section class="kpi-pilot-category"><h2>Vue globale</h2>
      <div class="kpi-pilot-grid">${cards.join('')}</div>
      <div class="kpi-pilot-grid kpi-pilot-two">
        <div class="kpi-pilot-card-panel"><h3>Variations par rapport à la période précédente</h3>
          <p>Réceptions: ${recChange == null ? 'N/A' : `${fmt(recChange)} %`}</p>
          <p>Expéditions: ${expChange == null ? 'N/A' : `${fmt(expChange)} %`}</p>
          <p>Mouvements: ${movementChange == null ? 'N/A' : `${fmt(movementChange)} %`}</p>
        </div>
        <div class="kpi-pilot-card-panel"><h3>Anomalies et alertes</h3>${alertHtml}</div>
      </div>${trend.html}</section>`;
    return { html, trends: [trend] };
  }

  function destroy() {
    destroyCharts();
  }

  function render(page, host) {
    host = host || document.getElementById('view');
    if (!host) return;
    if (!loaded) {
      host.innerHTML = '<div class="kpi-pilot-loading" role="status">Chargement des indicateurs…</div>';
      loadData(false).then(() => {
        if (host.isConnected && location.hash === '#kpi-pilotage') render(page, host);
      }).catch(error => {
        if (host.isConnected && location.hash === '#kpi-pilotage') {
          host.innerHTML = `<div class="kpi-pilot-error">Chargement KPI impossible : ${esc(error.message || error)}</div>`;
        }
      });
      return;
    }
    filterRestore();
    const range = window.KpiEngine.rangeForPreset(preset, anchor, customFrom, customTo);
    destroyCharts();
    host.innerHTML = '<div id="kpiPilotRoot"></div>';
    const root = host.querySelector('#kpiPilotRoot');
    renderFilter(root);
    const rerender = () => render(page, host);
    bindFilter(root, rerender);
    let output;
    if (category === 'stock') output = renderStock(root, range);
    else if (category === 'movements') output = renderMovements(root, range);
    else if (category === 'receipts') output = renderOperations(root, range);
    else if (category === 'expeditions') output = renderExpeditions(root, range);
    else output = renderGlobal(root, range);
    root.insertAdjacentHTML('beforeend', `<div class="kpi-pilot-period">${esc(range.from ? `${range.from} → ${range.to}` : 'Toute la période')}</div>${output.html}`);
    (output.trends || []).forEach(trend => {
      if (trend.mount) trend.mount();
    });
  }

  window.KpiPilotageUI = {
    render,
    destroy,
    reload,
    invalidate() { loaded = false; workspace = null; sources = null; },
    parse: () => null,
    rate: rows => window.KpiEngine.percentage(
      (rows || []).reduce((sum, row) => sum + (row.redo != null ? Number(row.redo) : 0), 0),
      (rows || []).reduce((sum, row) => sum + (row.qty != null ? Number(row.qty) : 0), 0)
    ),
    débit: rows => {
      const valid = (rows || []).filter(row => row.qty != null && row.hours > 0);
      if (!valid.length) return null;
      const qty = valid.reduce((sum, row) => sum + Number(row.qty), 0);
      const hours = valid.reduce((sum, row) => sum + Number(row.hours), 0);
      return hours > 0 ? qty / hours : null;
    },
    open(type) {
      category = type === 'REC' ? 'receipts' : type === 'EXP' ? 'expeditions' : 'global';
      location.hash = 'kpi-pilotage';
    }
  };
})();
