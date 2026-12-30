(function () {
  'use strict';

  const E = window.LogisticsEngine;
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const norm = E.normalize;
  const numberFormat = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
  const fmt = value => value == null || !Number.isFinite(Number(value)) ? 'Donnée manquante' : numberFormat.format(Number(value));
  const today = () => {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  const defaults = () => ({
    clients: [{ id: 'client-lesieur', name: 'LESIEUR' }, { id: 'client-lg', name: 'LG' }],
    products: [],
    operations: [],
    legacyImports: [],
    stockRows: [],
    stockSnapshots: [],
    stockResults: [],
    movements: [],
    imports: [],
    settings: { stockThreshold: 60, rotation: { veryLow: 19, low: 60, medium: 120 }, shiftOptions: [] },
    filter: { clientId: '', period: 'all', anchor: today(), from: '', to: '', shift: '', stockImportId: '' }
  });

  let store;
  let workspace = {};
  let filterKey;
  let data = defaults();
  let charts = [];
  let chartObservers = [];
  let tableSequence = 0;
  const pendingTables = new Map();
  let recordFilterCache = new WeakMap();
  let operationFilterCache = new WeakMap();
  let activePage = 'overview';
  let movementTypeFilter = '';
  let stockCategoryFilter = '';
  const stockCalculationJobs = new Set();
  const stockCalculationQueue = new Set();

  async function init(workspaceStore, userId, options) {
    store = workspaceStore;
    workspace = Object.assign({ owners: null, userId }, options || {}, { ownerId: userId });
    filterKey = `logistics-filter:${userId}`;
    const saved = await store.load();
    let savedFilter = {};
    try { savedFilter = JSON.parse(sessionStorage.getItem(filterKey) || '{}'); }
    catch (error) { console.warn('Lecture des filtres logistiques impossible :', error); }
    data = Object.assign(defaults(), saved, {
      clients: saved.clients.length || workspace.ownerId !== workspace.userId ? saved.clients : defaults().clients,
      settings: workspace.ownerId !== workspace.userId ? saved.settings || {} : Object.assign(defaults().settings, saved.settings || {}, {
        rotation: Object.assign(defaults().settings.rotation, saved.settings && saved.settings.rotation || {})
      }),
      filter: Object.assign(defaults().filter, savedFilter)
    });
    if (workspace.ownerId === workspace.userId) data.imports.filter(item => item.type === 'stock').forEach(item => {
      if (item.stockStatus === 'En cours de calcul') {
        item.stockStatus = 'Erreur';
        item.stockError = item.stockError || 'Calcul interrompu avant l’enregistrement des résultats. Relancez le calcul.';
      } else if (!item.stockStatus) {
        item.stockStatus = (data.stockResults || []).some(result => result.importId === item.id) ? 'Calculé' : 'Importé';
      }
    });
  }
  async function persist() {
    try {
      await store.save(data);
      persistFilter();
    } catch (error) {
      const host = document.getElementById('view');
      if (host) host.insertAdjacentHTML('afterbegin', `<div class="note bad" role="alert">Données non enregistrées : ${esc(error.message || error)}. Rechargez la page avant de continuer.</div>`);
      throw error;
    }
  }
  function persistFilter() {
    try { sessionStorage.setItem(filterKey, JSON.stringify(data.filter)); }
    catch (error) {
      console.warn('Enregistrement des filtres logistiques impossible :', error);
      const host = document.getElementById('view');
      if (host) host.insertAdjacentHTML('afterbegin', '<div class="note bad" role="alert">Les filtres ne peuvent pas être conservés dans ce navigateur.</div>');
    }
  }
  function id() {
    return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
  function clientName(clientId) {
    const client = data.clients.find(item => item.id === clientId);
    return client ? client.name : '';
  }
  function ensureClient(name) {
    const cleanName = String(name || '').trim();
    if (!cleanName) return '';
    const existing = data.clients.find(client => norm(client.name) === norm(cleanName));
    if (existing) return existing.id;
    const client = { id: id(), name: cleanName };
    data.clients.push(client);
    return client.id;
  }
  function clientOptions(selected, allLabel) {
    return (allLabel ? `<option value="">${esc(allLabel)}</option>` : '<option value="">Choisir…</option>') +
      data.clients.slice().sort((a, b) => a.name.localeCompare(b.name, 'fr')).map(client =>
        `<option value="${esc(client.id)}"${client.id === selected ? ' selected' : ''}>${esc(client.name)}</option>`).join('');
  }
  function escapeCell(value) {
    return value == null || value === '' ? '—' : esc(value);
  }
  function sheetExport(name, columns, rows) {
    if (!window.XLSX) throw new Error('La bibliothèque Excel XLSX est indisponible.');
    const sheet = XLSX.utils.aoa_to_sheet([columns.map(column => column.label)].concat(rows.map(row => columns.map(column => {
      const value = typeof column.value === 'function' ? column.value(row) : row[column.key];
      return value == null ? '' : value;
    }))));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Données');
    XLSX.writeFile(book, name);
  }
  function kpi(label, value, detail, detailKey) {
    const action = detailKey ? ` class="kpi kpi-clickable" role="button" tabindex="0" data-kpi-detail="${esc(detailKey)}"` : ' class="kpi"';
    return `<div${action}><div class="l">${esc(label)}</div><div class="v">${esc(value)}</div><div class="s">${esc(detail || '')}</div></div>`;
  }
  function tableMarkup(columns, rows, emptyText) {
    if (!rows.length) return `<p class="empty">${esc(emptyText || 'Aucune donnée pour les filtres choisis.')}</p>`;
    const tableId = `logi-table-${++tableSequence}`;
    const searchable = rows.length > 25;
    const deferred = searchable && !columns.some(column => column.html);
    if (deferred) pendingTables.set(tableId, { columns, rows });
    return `<div class="data-table" data-data-table="${tableId}" data-page-size="25">
      <div class="table-controls">${searchable ? '<label>Rechercher <input type="search" data-table-search aria-label="Rechercher dans le tableau"></label>' : ''}
        <span data-table-status>${rows.length} ligne(s)</span>
        ${searchable ? '<button type="button" data-table-prev disabled>Précédent</button><button type="button" data-table-next>Suivant</button>' : ''}</div>
      <div class="tbl-wrap"><table class="t"><thead><tr>${columns.map((column, index) =>
        `<th><button type="button" class="table-sort" data-sort-column="${index}">${esc(column.label)} <span aria-hidden="true">↕</span></button></th>`).join('')}</tr></thead><tbody>${(deferred ? [] : rows).map(row =>
      `<tr>${columns.map(column => {
        const value = typeof column.value === 'function' ? column.value(row) : row[column.key];
        return `<td data-sort="${esc(value == null ? '' : value)}">${column.html ? column.html(row) : escapeCell(value)}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table></div></div>`;
  }
  function bindInteractiveTables(container) {
    container.querySelectorAll('[data-data-table]').forEach(root => {
      if (root.dataset.bound === 'true') return;
      root.dataset.bound = 'true';
      const body = root.querySelector('tbody');
      const search = root.querySelector('[data-table-search]');
      const status = root.querySelector('[data-table-status]');
      const previous = root.querySelector('[data-table-prev]');
      const next = root.querySelector('[data-table-next]');
      const definition = pendingTables.get(root.dataset.dataTable);
      pendingTables.delete(root.dataset.dataTable);
      const rows = definition ? definition.rows.map(row => ({ row, values: [] })) : Array.from(body.rows);
      const valueAt = (entry, index) => {
        if (!(index in entry.values)) {
          const column = definition.columns[index];
          const value = typeof column.value === 'function' ? column.value(entry.row) : entry.row[column.key];
          entry.values[index] = value == null ? '' : String(value).replace(/\r\n?/g, '\n').replace(/\0/g, '\uFFFD');
        }
        return entry.values[index];
      };
      const pageSize = Number(root.dataset.pageSize) || 25;
      let page = 0, sortColumn = -1, sortDirection = 1, query = '';
      let orderedRows = null;
      const draw = () => {
        if (!orderedRows) {
          orderedRows = rows.filter(row => !query || (definition
            ? definition.columns.map((column, index) => valueAt(row, index) || '—').join('')
            : row.textContent).toLocaleLowerCase('fr').includes(query));
          if (sortColumn >= 0) orderedRows.sort((left, right) => {
            const a = definition ? valueAt(left, sortColumn) : left.cells[sortColumn].dataset.sort || '';
            const b = definition ? valueAt(right, sortColumn) : right.cells[sortColumn].dataset.sort || '';
            const numberA = Number(a), numberB = Number(b);
            const comparison = a && b && Number.isFinite(numberA) && Number.isFinite(numberB)
              ? numberA - numberB : a.localeCompare(b, 'fr', { numeric: true, sensitivity: 'base' });
            return comparison * sortDirection;
          });
        }
        const filtered = orderedRows;
        const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
        page = Math.min(page, pages - 1);
        const visible = filtered.slice(page * pageSize, (page + 1) * pageSize);
        if (definition) {
          body.innerHTML = visible.map(entry => `<tr>${definition.columns.map((column, index) => {
            const value = valueAt(entry, index);
            return `<td data-sort="${esc(value)}">${escapeCell(value)}</td>`;
          }).join('')}</tr>`).join('');
        } else body.replaceChildren(...visible);
        if (status) status.textContent = `${filtered.length ? page * pageSize + 1 : 0}–${Math.min((page + 1) * pageSize, filtered.length)} sur ${filtered.length}`;
        if (previous) previous.disabled = page === 0;
        if (next) next.disabled = page >= pages - 1;
      };
      if (search) search.addEventListener('input', () => { query = search.value.trim().toLocaleLowerCase('fr'); page = 0; orderedRows = null; draw(); });
      root.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const sort = target.closest('[data-sort-column]');
        if (sort) {
          const selected = Number(sort.dataset.sortColumn);
          sortDirection = sortColumn === selected ? -sortDirection : 1;
          sortColumn = selected;
          page = 0;
          orderedRows = null;
          draw();
        } else if (target.closest('[data-table-prev]')) {
          page = Math.max(0, page - 1);
          draw();
        } else if (target.closest('[data-table-next]')) {
          page += 1;
          draw();
        }
      });
      draw();
    });
  }
  function exportButton(idValue, label) {
    return `<button id="${idValue}">${esc(label || 'Exporter Excel')}</button>`;
  }
  function destroyCharts() {
    charts.forEach(chart => chart.destroy());
    charts = [];
    chartObservers.forEach(observer => observer.disconnect());
    chartObservers = [];
  }
  function mountWhenVisible(canvasId, createConfig) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || !window.Chart) return;
    const mount = () => {
      if (canvas.isConnected) charts.push(new Chart(canvas, window.ChartAnalytics.enhanceConfig(createConfig())));
    };
    if (!window.IntersectionObserver) {
      mount();
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        mount();
      }
    }, { rootMargin: '180px 0px' });
    chartObservers.push(observer);
    observer.observe(canvas);
  }
  function mountChart(canvasId, labels, datasets, horizontal) {
    mountWhenVisible(canvasId, () => ({
      type: 'bar',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: horizontal ? 'y' : 'x',
        plugins: { legend: { position: 'bottom' } },
        scales: { y: { beginAtZero: true } }
      }
    }));
  }
  function mountDoughnutChart(canvasId, labels, values, colors) {
    mountWhenVisible(canvasId, () => ({
      type: 'doughnut',
      data: { labels, datasets: [{ data: values, backgroundColor: colors, borderWidth: 1 }] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom' },
          tooltip: { callbacks: { label: context => {
            const total = context.dataset.data.reduce((sum, value) => sum + Number(value || 0), 0);
            const share = E.percentage(Number(context.raw) || 0, total);
            return `${context.label}: ${fmt(context.raw)} (${share == null ? 'N/A' : `${fmt(share)} %`})`;
          } } }
        }
      }
    }));
  }
  function mountLineChart(canvasId, labels, datasets) {
    mountWhenVisible(canvasId, () => ({
      type: 'line',
      data: { labels, datasets: datasets.map((dataset, index) => Object.assign({
        fill: false, tension: 0.2, pointRadius: labels.length > 45 ? 0 : 2,
        borderColor: ['#1f9d6b', '#2f7dd1'][index % 2],
        backgroundColor: ['#1f9d6b', '#2f7dd1'][index % 2]
      }, dataset)) },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom' } },
        scales: { y: { beginAtZero: true } }
      }
    }));
  }

  function bounds() {
    const f = data.filter;
    if (f.period === 'all') return { from: '', to: '' };
    if (f.period === 'custom') return { from: f.from, to: f.to };
    const anchor = E.parseDate(f.anchor) || today();
    if (f.period === 'day') return { from: anchor, to: anchor };
    if (f.period === 'month') return { from: `${anchor.slice(0, 7)}-01`, to: `${anchor.slice(0, 7)}-${new Date(Date.UTC(+anchor.slice(0, 4), +anchor.slice(5, 7), 0)).getUTCDate()}` };
    const date = new Date(`${anchor}T12:00:00Z`);
    const weekday = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - weekday);
    const start = date.toISOString().slice(0, 10);
    date.setUTCDate(date.getUTCDate() + 6);
    return { from: start, to: date.toISOString().slice(0, 10) };
  }
  function inRange(date, range) {
    if (!range.from && !range.to) return true;
    return !!date && (!range.from || date >= range.from) && (!range.to || date <= range.to);
  }
  function cachedRows(cache, rows, key, build) {
    let entries = cache.get(rows);
    if (!entries) {
      entries = new Map();
      cache.set(rows, entries);
    }
    if (entries.has(key)) return entries.get(key);
    const result = build();
    entries.set(key, result);
    if (entries.size > 16) entries.delete(entries.keys().next().value);
    return result;
  }
  function clearFilterCaches() {
    recordFilterCache = new WeakMap();
    operationFilterCache = new WeakMap();
  }
  function filterMarkup() {
    const range = bounds();
    const shiftValues = Array.from(new Set((data.settings.shiftOptions || [])
      .concat(data.operations.map(operation => operation.shift).filter(Boolean)))).sort((a, b) => String(a).localeCompare(String(b), 'fr'));
    const shiftFilter = activePage === 'overview' || activePage === 'operations'
      ? `<label>Shift <select id="operationShiftFilter"><option value="">Tous les shifts</option>${shiftValues.map(value => `<option value="${esc(value)}"${data.filter.shift === value ? ' selected' : ''}>${esc(value)}</option>`).join('')}<option value="__missing__"${data.filter.shift === '__missing__' ? ' selected' : ''}>Non renseigné</option></select></label>`
      : '';
    return `<div class="card"><h2>Filtres communs</h2><div class="tbl-tools">
      <label>Client <select id="logiClientFilter">${clientOptions(data.filter.clientId, 'Tous les clients')}</select></label>
      <label>Période <select id="expPeriod">${[['all', 'Toute la période'], ['day', 'Jour'], ['week', 'Semaine'], ['month', 'Mois'], ['custom', 'Période personnalisée']].map(([key, label]) => `<option value="${key}"${data.filter.period === key ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Date de référence ${window.FrenchDateField.render('expAnchor', data.filter.anchor, false)}</label>
      <label>Du ${window.FrenchDateField.render('expFrom', range.from, true)}</label>
      <label>Au ${window.FrenchDateField.render('expTo', range.to, true)}</label>
      ${shiftFilter}
    </div></div>`;
  }
  function attachCommonFilters(host) {
    host.querySelector('#logiClientFilter').onchange = async event => {
      data.filter.clientId = event.target.value;
      persistFilter();
      render(activePage, host);
    };
    host.querySelector('#expPeriod').onchange = async event => {
      data.filter.period = event.target.value;
      if (event.target.value === 'custom') {
        data.filter.from = '';
        data.filter.to = '';
      }
      persistFilter();
      render(activePage, host);
    };
    window.FrenchDateField.bind(host, 'expAnchor', iso => {
      if (!iso) return;
      data.filter.anchor = iso;
      persistFilter();
      render(activePage, host);
    }, false);
    window.FrenchDateField.bind(host, 'expFrom', iso => {
      data.filter.period = 'custom';
      data.filter.from = iso || '';
      persistFilter();
      render(activePage, host);
    }, true);
    window.FrenchDateField.bind(host, 'expTo', iso => {
      data.filter.period = 'custom';
      data.filter.to = iso || '';
      persistFilter();
      render(activePage, host);
    }, true);
    const shift = host.querySelector('#operationShiftFilter');
    if (shift) shift.onchange = async event => {
      data.filter.shift = event.target.value;
      persistFilter();
      render(activePage, host);
    };
  }
  function filteredRecords(rows, dateProperty) {
    const range = bounds();
    const dateKey = dateProperty || 'date';
    const key = JSON.stringify([rows.length, dateKey, data.filter.clientId, range.from, range.to]);
    return cachedRows(recordFilterCache, rows, key, () => rows.filter(row =>
      (!data.filter.clientId || row.clientId === data.filter.clientId) &&
      inRange(row[dateKey], range)));
  }
  function filteredOperations(rows) {
    const base = filteredRecords(rows, 'date');
    const key = JSON.stringify([rows.length, data.filter.clientId, data.filter.period, data.filter.anchor,
      data.filter.from, data.filter.to, data.filter.shift]);
    return cachedRows(operationFilterCache, rows, key, () => base.filter(row =>
      !data.filter.shift || (data.filter.shift === '__missing__' ? !row.shift : row.shift === data.filter.shift)));
  }
  function pageIntro(title, description) {
    return `<div class="card"><h2>${esc(title)}</h2><p class="muted">${esc(description)}</p></div>`;
  }
  function importHistory(item) {
    data.imports.unshift(item);
  }
  async function readWorkbook(file) {
    const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
    if (!workbook.SheetNames.length) throw new Error('Le classeur ne contient aucune feuille.');
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null });
    const formattedMatrix = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: null });
    const headers = (matrix[0] || []).map(value => String(value == null ? '' : value).trim());
    const rows = [], formattedRows = [];
    matrix.slice(1).forEach((row, index) => {
      if (row.some(value => value != null && value !== '')) {
        rows.push(row);
        formattedRows.push(formattedMatrix[index + 1] || []);
      }
    });
    if (!headers.some(Boolean) || !rows.length) throw new Error('La première feuille ne contient pas de ligne d’en-tête et de données.');
    return { headers, rows, formattedRows, sheet: workbook.SheetNames[0] };
  }
  async function readWorkbookSheets(file) {
    const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
    if (!workbook.SheetNames.length) throw new Error('Le classeur ne contient aucune feuille.');
    return workbook.SheetNames.map(name => {
      const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true, defval: null });
      const headers = (matrix.shift() || []).map(value => String(value == null ? '' : value).trim());
      const rows = matrix.filter(row => row.some(value => value != null && String(value).trim() !== ''));
      return { name, headers, rows };
    });
  }
  function headerIndex(headers, candidates, occurrence) {
    const keys = headers.map(norm);
    for (const candidate of candidates) {
      const matches = keys.map((key, index) => key === norm(candidate) ? index : -1).filter(index => index >= 0);
      if (matches.length) return matches[occurrence || 0];
    }
    return -1;
  }
  function workbookCode(book, row, rowIndex, columnIndex) {
    const formatted = book.formattedRows && book.formattedRows[rowIndex];
    const displayValue = formatted && formatted[columnIndex];
    return E.cleanCode(displayValue == null || String(displayValue).trim() === '' ? row[columnIndex] : displayValue);
  }
  function digest(file) {
    return file.arrayBuffer().then(buffer => crypto.subtle.digest('SHA-256', buffer))
      .then(hash => Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join(''));
  }
  function duplicateFile(hash, type) {
    return data.imports.find(item => item.hash === hash && item.type === type);
  }
  function previewRows(headers, rows) {
    return `<p>${rows.length.toLocaleString('fr-FR')} lignes · colonnes détectées : ${headers.map(esc).join(' · ')}</p>` +
      tableMarkup(headers.slice(0, 8).map((label, index) => ({ label, value: row => row[index] })), rows.slice(0, 5), '');
  }
  function fileInput(idValue, accept) {
    return `<label class="f"><span>Fichier Excel</span><input id="${idValue}" type="file" accept="${accept || '.xls,.xlsx'}"></label><div id="${idValue}Preview"></div>`;
  }
  function metadata(type, file, hash, records, clients, period, extra) {
    return Object.assign({
      id: id(), type, name: file.name, hash, importedAt: new Date().toISOString(),
      rows: records.length, clients: Array.from(new Set(clients.filter(Boolean))),
      period: { from: period.from || '', to: period.to || '' }
    }, extra || {});
  }
  function dateRange(rows, property) {
    const dates = rows.map(row => row[property]).filter(Boolean).sort();
    return { from: dates[0] || '', to: dates[dates.length - 1] || '' };
  }
  function clockText(value) {
    const milliseconds = E.parseClock(value);
    if (milliseconds == null) return '';
    const seconds = Math.floor(milliseconds / 1000);
    return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  }
  function clientFromRow(value, fallbackClientId) {
    if (value != null && String(value).trim()) return ensureClient(value);
    return fallbackClientId || '';
  }
  function loadInput(host, inputId, handler, sheetsOnly) {
    const input = host.querySelector('#' + inputId);
    if (input) input.onchange = async () => {
      const preview = host.querySelector('#' + inputId + 'Preview');
      const file = input.files && input.files[0];
      if (!file) return;
      preview.innerHTML = '<div class="loading-status" role="status" aria-live="polite">Lecture et préparation du classeur…</div>';
      preview.setAttribute('aria-busy', 'true');
      try {
        const workbook = sheetsOnly ? null : await readWorkbook(file);
        await handler(file, workbook, preview);
        if (preview.isConnected) bindInteractiveTables(preview);
      } catch (error) {
        preview.innerHTML = `<div class="note bad">Import impossible : ${esc(error.message || error)}</div>`;
      } finally {
        preview.removeAttribute('aria-busy');
      }
    };
  }
  function importClientControl(idValue, selected) {
    return `<label>Attribuer au client <select id="${idValue}">${clientOptions(selected)}</select></label>`;
  }
  function submitImport(preview, button, commit) {
    button.onclick = async () => {
      const originalLabel = button.textContent;
      button.disabled = true;
      button.textContent = 'Import en cours…';
      button.setAttribute('aria-busy', 'true');
      const before = JSON.parse(JSON.stringify(data));
      try {
        await commit();
        await persist();
        clearFilterCaches();
      } catch (error) {
        data = before;
        button.disabled = false;
        button.textContent = originalLabel;
        button.removeAttribute('aria-busy');
        clearFilterCaches();
        preview.insertAdjacentHTML('afterbegin', `<div class="note bad">Enregistrement impossible : ${esc(error.message || error)}</div>`);
        return;
      }
      try {
        render(activePage, document.getElementById('view'));
      } catch (error) {
        const host = document.getElementById('view');
        if (host) host.insertAdjacentHTML('afterbegin', `<div class="note bad">Les données ont été enregistrées, mais l’affichage a échoué : ${esc(error.message || error)}. Actualisez la page ou relancez le calcul.</div>`);
      }
    };
  }

  function operationSheetMap(kind, headers) {
    const rec = kind === 'REC';
    const map = rec ? {
      date: headerIndex(headers, ['Date']),
      operationDate: headerIndex(headers, ['Date']),
      startDate: headerIndex(headers, ['Date']),
      endDate: -1,
      number: headerIndex(headers, ['N° de bon', 'No de bon', 'N de bon']),
      quantity: headerIndex(headers, ['Quantité réc', 'Quantite rec']),
      reworkedQty: headerIndex(headers, ['Quantité Pal refaite', 'Quantité palettes refaites', 'Palettes refaites', 'Nombre de palettes refaites', 'Palettes refaites en réception']),
      start: headerIndex(headers, ['Heure pointage']),
      end: headerIndex(headers, ['Heure Sortie Quai']),
      status: headerIndex(headers, ['État de réception', 'Etat de reception']),
      shiftMain: headerIndex(headers, ['SHIFT'], 1),
      shiftUnload: headerIndex(headers, ['SHIFT'], 0),
      shiftPut: headerIndex(headers, ['SHIFT'], 2),
      shiftPrep: -1,
      partner: headerIndex(headers, ['Fournisseur']),
      comment: headerIndex(headers, ['Commentaire']),
      owner: headerIndex(headers, ['Client', 'Propriétaire'])
    } : {
      date: headerIndex(headers, ['DATE', 'Date']),
      operationDate: headerIndex(headers, ['DATE de sortie', 'Date de sortie', 'Date Appel Camion', 'DATE', 'Date']),
      startDate: headerIndex(headers, ['Date Appel Camion', 'DATE', 'Date']),
      endDate: headerIndex(headers, ['DATE de sortie', 'Date de sortie']),
      number: headerIndex(headers, ['N° de bon', 'No de bon', 'N de bon']),
      quantity: headerIndex(headers, ['PLT']),
      start: headerIndex(headers, ['Heure Entrée Quai']),
      end: headerIndex(headers, ['Heure Sortie Quai']),
      status: headerIndex(headers, ['Etat', 'État']),
      shiftMain: headerIndex(headers, ['Shift de Chargement']),
      shiftUnload: -1,
      shiftPut: -1,
      shiftPrep: headerIndex(headers, ['Shift de Préparation']),
      partner: headerIndex(headers, ['Ville']),
      comment: headerIndex(headers, ['Commentaire']),
      owner: headerIndex(headers, ['Client', 'Propriétaire'])
    };
    const missing = [];
    if (map.date < 0) missing.push('Date');
    if (map.number < 0) missing.push('N° de bon');
    if (map.start < 0) missing.push(rec ? 'Heure pointage' : 'Heure Entrée Quai');
    if (map.end < 0) missing.push('Heure Sortie Quai');
    return { ...map, missing };
  }

  function operationRecords(sheet, kind, map, fileName) {
    const read = (row, key) => map[key] >= 0 ? row[map[key]] : null;
    const rec = kind === 'REC';
    const records = [];
    let skipped = 0;
    sheet.rows.forEach((row, index) => {
      const number = E.cleanCode(read(row, 'number'));
      const sourceDate = E.parseDate(read(row, 'date'));
      const startDate = E.parseDate(read(row, 'startDate')) || sourceDate;
      const operationDate = E.parseDate(read(row, 'operationDate')) || startDate || sourceDate;
      if (!number || !operationDate) {
        skipped += 1;
        return;
      }
      const status = String(read(row, 'status') == null ? '' : read(row, 'status')).trim();
      const isLoaded = rec || norm(status) === 'chargee';
      const duration = isLoaded
        ? E.durationMinutes(startDate || operationDate, read(row, 'start'), read(row, 'end'), read(row, 'endDate'))
        : null;
      const reworkedValue = rec ? read(row, 'reworkedQty') : null;
      const reworkedParsed = reworkedValue == null || String(reworkedValue).trim() === ''
        ? null : E.parseNumber(reworkedValue);
      const reworkedInvalid = reworkedParsed != null && (!Number.isInteger(reworkedParsed) || reworkedParsed < 0);
      const owner = String(read(row, 'owner') == null ? '' : read(row, 'owner')).trim();
      records.push({
        id: `${fileName}:${kind}:${index + 2}`, clientId: '', client: '', owner,
        kind, date: operationDate, startDate, number,
        qty: E.parseNumber(read(row, 'quantity')),
        reworkedQty: reworkedParsed != null && !reworkedInvalid ? reworkedParsed : null,
        reworkedInvalid,
        startTime: clockText(read(row, 'start')), endTime: clockText(read(row, 'end')),
        durationMinutes: duration, durationMissing: isLoaded && duration == null,
        status, shift: String(read(row, 'shiftMain') == null ? '' : read(row, 'shiftMain')).trim(),
        shiftUnload: String(read(row, 'shiftUnload') == null ? '' : read(row, 'shiftUnload')).trim(),
        shiftPut: String(read(row, 'shiftPut') == null ? '' : read(row, 'shiftPut')).trim(),
        shiftPrep: String(read(row, 'shiftPrep') == null ? '' : read(row, 'shiftPrep')).trim(),
        partner: String(read(row, 'partner') == null ? '' : read(row, 'partner')).trim(),
        comment: String(read(row, 'comment') == null ? '' : read(row, 'comment')).trim(),
        importId: ''
      });
    });
    return { records, skipped };
  }

  function operationMappingMarkup(sheet, kind, map) {
    const name = index => {
      if (index < 0) return 'Donnée manquante';
      const header = sheet.headers[index];
      const matches = sheet.headers.map((value, position) => norm(value) === norm(header) ? position : -1).filter(position => position >= 0);
      return matches.length > 1 ? `${header} (colonne ${matches.indexOf(index) + 1}/${matches.length})` : header;
    };
    const labels = kind === 'REC'
      ? [['Date opération', map.operationDate], ['N° opération', map.number], ['Pointage parking', map.start], ['Sortie camion', map.end], ['Palettes reçues', map.quantity], ['Palettes refaites', map.reworkedQty], ['Shift réception', map.shiftMain], ['Client', map.owner]]
      : [['Date opération', map.operationDate], ['Date de début', map.startDate], ['Date de sortie', map.endDate], ['N° opération', map.number], ['Entrée quai', map.start], ['Sortie quai', map.end], ['Palettes', map.quantity], ['Shift chargement', map.shiftMain], ['Client', map.owner]];
    return `<ul class="small">${labels.map(([label, index]) => `<li><b>${esc(label)} :</b> ${esc(name(index))}</li>`).join('')}</ul>`;
  }

  function operationImport(host) {
    loadInput(host, 'handoverFile', async (file, unused, preview) => {
      const hash = await digest(file);
      const sheets = await readWorkbookSheets(file);
      const listSheet = sheets.find(sheet => norm(sheet.name) === 'listes');
      const candidateSheets = sheets.filter(sheet => sheet !== listSheet);
      const recData = { records: [], skipped: 0 };
      const expData = { records: [], skipped: 0 };
      const reviewRows = [];
      const errors = [];

      candidateSheets.forEach(sheet => {
        const detectedKind = E.detectOperationSheetKind(sheet.name, sheet.headers);
        if (detectedKind === 'REC') {
          const map = operationSheetMap('REC', sheet.headers);
          if (map.missing.length) {
            sheet.rows.forEach((row, index) => reviewRows.push({
              sheet: sheet.name, line: index + 2, reason: `Colonnes REC manquantes : ${map.missing.join(', ')}`,
              row
            }));
            errors.push(...map.missing);
            return;
          }
          const parsed = operationRecords(sheet, 'REC', map, file.name);
          recData.records.push(...parsed.records);
          recData.skipped += parsed.skipped;
        } else if (detectedKind === 'EXP') {
          const map = operationSheetMap('EXP', sheet.headers);
          if (map.missing.length) {
            sheet.rows.forEach((row, index) => reviewRows.push({
              sheet: sheet.name, line: index + 2, reason: `Colonnes EXP manquantes : ${map.missing.join(', ')}`,
              row
            }));
            errors.push(...map.missing);
            return;
          }
          const parsed = operationRecords(sheet, 'EXP', map, file.name);
          expData.records.push(...parsed.records);
          expData.skipped += parsed.skipped;
        } else if (detectedKind === 'MIXED') {
          const recMap = operationSheetMap('REC', sheet.headers);
          const expMap = operationSheetMap('EXP', sheet.headers);
          const recRows = [];
          const expRows = [];
          sheet.rows.forEach((row, index) => {
            const kind = E.detectOperationRowKind(sheet.headers, row, '');
            if (kind === 'REC') recRows.push(row);
            else if (kind === 'EXP') expRows.push(row);
            else reviewRows.push({ sheet: sheet.name, line: index + 2, reason: 'Type réception/expédition non identifiable', row });
          });
          if (recRows.length) {
            const parsed = operationRecords({ name: sheet.name, headers: sheet.headers, rows: recRows }, 'REC', recMap, file.name);
            recData.records.push(...parsed.records);
            recData.skipped += parsed.skipped;
          }
          if (expRows.length) {
            const parsed = operationRecords({ name: sheet.name, headers: sheet.headers, rows: expRows }, 'EXP', expMap, file.name);
            expData.records.push(...parsed.records);
            expData.skipped += parsed.skipped;
          }
        } else {
          sheet.rows.forEach((row, index) => reviewRows.push({
            sheet: sheet.name, line: index + 2,
            reason: 'Feuille ou en-têtes non identifiés comme Réception ou Expédition', row
          }));
        }
      });
      if (!recData.records.length && !expData.records.length && !reviewRows.length) {
        throw new Error('Aucune opération identifiable. Vérifiez les en-têtes Date, N° de bon et les colonnes propres aux réceptions ou expéditions.');
      }
      const shiftIndex = listSheet ? headerIndex(listSheet.headers, ['Shift (1-2-3)']) : -1;
      const listShifts = shiftIndex < 0 ? [] : Array.from(new Set(listSheet.rows.map(row => String(row[shiftIndex] == null ? '' : row[shiftIndex]).trim()).filter(Boolean)));
      const recFallback = clientOptions('');
      const expFallback = clientOptions('');
      const ownerValues = candidateSheets.flatMap(sheet => {
        const map = operationSheetMap(E.detectOperationSheetKind(sheet.name, sheet.headers) === 'EXP' ? 'EXP' : 'REC', sheet.headers);
        if (map.owner < 0) return [];
        return sheet.rows.map(row => String(row[map.owner] == null ? '' : row[map.owner]).trim()).filter(Boolean);
      });
      const recWarning = recData.skipped ? `<p class="note info">${recData.skipped} lignes Réceptions ignorées : date ou numéro d’opération manquant.</p>` : '';
      const expWarning = expData.skipped ? `<p class="note info">${expData.skipped} lignes Expéditions ignorées : date ou numéro d’opération manquant.</p>` : '';
      const previousImport = duplicateFile(hash, 'operations-handover');
      const candidatePreview = recData.records.concat(expData.records);
      preview.innerHTML = `<h3>Rapport d’analyse du fichier Excel</h3>
        <div class="stat-row">
          <div class="st"><b>${fmt(recData.records.length)}</b>Réceptions identifiées</div>
          <div class="st"><b>${fmt(expData.records.length)}</b>Expéditions identifiées</div>
          <div class="st"><b>${fmt(recData.skipped + expData.skipped + reviewRows.length)}</b>Lignes ignorées / à vérifier</div>
          <div class="st"><b>${fmt(previousImport ? candidatePreview.length : 0)}</b>Doublons détectés</div>
          <div class="st"><b>${fmt(errors.length)}</b>Erreur(s) de colonnes</div>
        </div>
        ${previousImport ? '<p class="note info">Ce fichier exact est déjà importé. Aucun doublon ne sera créé.</p>' : ''}
        ${reviewRows.length ? `<div class="card"><h3>À vérifier</h3>${tableMarkup([
          { key: 'sheet', label: 'Feuille' }, { key: 'line', label: 'Ligne' },
          { key: 'reason', label: 'Motif' }
        ], reviewRows.map(item => ({ sheet: item.sheet, line: item.line, reason: item.reason })))} </div>` : ''}
        <div class="grid cols2">
          <div class="card"><h3>Réceptions détectées automatiquement</h3>${recData.records.length ? tableMarkup([
            { key: 'number', label: 'N° opération' }, { key: 'date', label: 'Date' },
            { key: 'qty', label: 'Palettes reçues' }, { key: 'reworkedQty', label: 'Palettes refaites' }
          ], recData.records) : '<p class="muted">Aucune réception détectée.</p>'}</div>
          <div class="card"><h3>Expéditions détectées automatiquement</h3>${expData.records.length ? tableMarkup([
            { key: 'number', label: 'N° opération' }, { key: 'date', label: 'Date' },
            { key: 'qty', label: 'Palettes' }
          ], expData.records) : '<p class="muted">Aucune expédition détectée.</p>'}</div>
        </div>
        ${ownerValues.length ? `<p class="muted small">Clients détectés : ${Array.from(new Set(ownerValues)).map(esc).join(', ')}</p>` : ''}
        ${candidatePreview.some(row => row.owner == null || row.owner === '') ? `<div class="row">
          <label>Client de secours pour les réceptions <select id="handoverRECClient">${recFallback}</select></label>
          <label>Client de secours pour les expéditions <select id="handoverEXPClient">${expFallback}</select></label>
        </div>` : ''}
        ${recWarning}${expWarning}
        <p id="handoverDuplicateNotice" class="muted"></p>
        ${previousImport ? '' : '<button class="primary" id="handoverConfirm">Importer Excel</button>'}`;
      const duplicateNotice = () => {
        const previewRowsFor = (rows, kind) => {
          const fallbackElement = preview.querySelector(`#handover${kind}Client`);
          const fallback = fallbackElement ? fallbackElement.value : '';
          return rows.map(row => {
            const known = row.owner ? data.clients.find(client => norm(client.name) === norm(row.owner)) : null;
            const clientId = row.owner ? known ? known.id : `owner:${norm(row.owner)}` : fallback;
            return Object.assign({}, row, { clientId, client: known ? known.name : row.owner });
          }, true);
        };
        const candidates = previewRowsFor(recData.records, 'REC').concat(previewRowsFor(expData.records, 'EXP'));
        const notice = preview.querySelector('#handoverDuplicateNotice');
        if (candidates.some(row => !row.clientId)) {
          notice.textContent = 'Choisissez le client de chaque feuille pour vérifier les doublons par client, date et numéro.';
          return;
        }
        const duplicates = E.withoutExistingOperations(data.operations, candidates).duplicateKeys.length;
        notice.textContent = `${duplicates} opération(s) déjà importée(s) seront actualisée(s) depuis ce classeur; les lignes d’une même opération restent regroupées.`;
      };
      ['REC', 'EXP'].forEach(kind => {
        const select = preview.querySelector(`#handover${kind}Client`);
        if (select) select.onchange = duplicateNotice;
      });
      duplicateNotice();
      const confirmButton = preview.querySelector('#handoverConfirm');
      if (confirmButton) submitImport(preview, confirmButton, async () => {
        const assignClients = (records, kind) => {
          const fallbackElement = preview.querySelector(`#handover${kind}Client`);
          const fallback = fallbackElement ? fallbackElement.value : '';
          records.forEach((row, index) => {
            row.clientId = row.owner ? ensureClient(row.owner) : fallback;
            if (!row.clientId) throw new Error(`Choisissez le client pour la feuille ${kind === 'REC' ? 'Réceptions' : 'Expéditions'} (ligne ${index + 2}).`);
            row.client = clientName(row.clientId);
          });
        };
        assignClients(recData.records, 'REC');
        assignClients(expData.records, 'EXP');
        const candidates = recData.records.concat(expData.records);
        const deduplicated = E.withoutExistingOperations(data.operations, candidates);
        const overlappingKeys = new Set(deduplicated.duplicateKeys);
        data.operations = data.operations.filter(row => !overlappingKeys.has(E.operationKey(row)));
        const period = dateRange(candidates, 'date');
        const clients = candidates.map(row => row.clientId);
        const imported = candidates;
        const item = metadata('operations-handover', file, hash, imported, imported.map(row => row.clientId), period, {
          candidateRows: candidates.length, duplicateOperations: overlappingKeys.size,
          skippedRows: recData.skipped + expData.skipped,
          reviewRows: reviewRows.length,
          columnErrors: errors.length,
          sheetRows: { REC: recData.records.length, EXP: expData.records.length },
          listShifts, sheetNames: sheets.map(sheet => sheet.name)
        });
        imported.forEach(row => { row.importId = item.id; });
        data.operations.push(...imported);
        if (listShifts.length) data.settings.shiftOptions = Array.from(new Set((data.settings.shiftOptions || []).concat(listShifts)));
        item.clients = Array.from(new Set(clients));
        importHistory(item);
      });
    });
  }

  function percentText(numerator, denominator) {
    const value = E.percentage(numerator, denominator);
    return value == null ? 'N/A' : `${fmt(value)} %`;
  }

  function bindKpiDetails(host, definitions, panelId) {
    const panel = host.querySelector('#' + panelId);
    if (!panel) return;
    const open = card => {
      const definition = definitions[card.dataset.kpiDetail];
      if (!definition) return;
      panel.hidden = false;
      panel.innerHTML = `<h3>${esc(definition.title)}</h3><p class="muted">${esc(definition.summary || '')}</p>${tableMarkup(definition.columns, definition.rows)}`;
      bindInteractiveTables(panel);
      panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    host.querySelectorAll('[data-kpi-detail]').forEach(card => {
      card.onclick = () => open(card);
      card.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open(card);
        }
      };
    });
  }

  function trendBuckets(operations, grain) {
    const grouped = new Map();
    operations.forEach(operation => {
      if (!operation.date) return;
      let key = operation.date;
      if (grain === 'week') {
        const date = new Date(`${operation.date}T12:00:00Z`);
        date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
        key = date.toISOString().slice(0, 10);
      } else if (grain === 'month') key = operation.date.slice(0, 7);
      if (!grouped.has(key)) grouped.set(key, { REC: 0, EXP: 0 });
      grouped.get(key)[operation.kind] += 1;
    });
    const labels = Array.from(grouped.keys()).sort();
    return {
      labels,
      datasets: [
        { label: 'Réceptions', data: labels.map(label => grouped.get(label).REC) },
        { label: 'Expéditions', data: labels.map(label => grouped.get(label).EXP) }
      ]
    };
  }

  function operationDashboard(host) {
    const all = filteredOperations(data.operations);
    const recOps = E.uniqueOperations(all.filter(row => row.kind === 'REC'));
    const expOps = E.uniqueOperations(all.filter(row => row.kind === 'EXP'));
    const allOps = recOps.concat(expOps);
    const totalOps = allOps.length;
    const recDurations = E.durationSummary(recOps, 60);
    const loadedExp = expOps.filter(operation => norm(operation.status) === 'chargee');
    const expDurations = E.durationSummary(loadedExp, 120);
    const average = rows => {
      const valid = rows.filter(row => row.durationMinutes != null);
      return valid.length ? valid.reduce((sum, row) => sum + row.durationMinutes, 0) / valid.length : null;
    };
    const recAverage = average(recOps), expAverage = average(loadedExp);
    const totalValidDurations = recDurations.valid + expDurations.valid;
    const totalExceedances = recDurations.exceeded + expDurations.exceeded;
    const reworkedValid = recOps.filter(operation => operation.validReworkedQty > 0);
    const reworkedMissing = recOps.filter(operation => operation.validReworkedQty === 0).length;
    const reworkedInvalid = recOps.reduce((sum, operation) =>
      sum + operation.rows.filter(row => row.reworkedInvalid).length, 0);
    const reworkedTotal = reworkedValid.reduce((sum, operation) => sum + operation.reworkedQty, 0);
    const receivedValid = recOps.filter(operation => operation.validQty > 0);
    const receivedMissing = recOps.length - receivedValid.length;
    const receivedTotal = receivedValid.reduce((sum, operation) => sum + operation.qty, 0);
    const reworkedComplete = reworkedMissing === 0 && receivedMissing === 0 && reworkedInvalid === 0;
    const reworkedRate = reworkedComplete && receivedTotal > 0
      ? E.percentage(reworkedTotal, receivedTotal) : null;
    const byShift = new Map();
    allOps.forEach(operation => {
      const shift = operation.shift || 'Non renseigné';
      if (!byShift.has(shift)) byShift.set(shift, { operations: 0, pallets: 0, validPallets: 0 });
      const item = byShift.get(shift);
      item.operations += 1;
      if (operation.validQty) {
        item.pallets += operation.qty;
        item.validPallets += operation.validQty;
      }
    });
    const totalValidPallets = Array.from(byShift.values()).reduce((sum, row) => sum + row.pallets, 0);
    const shifts = Array.from(byShift.entries()).map(([shift, value]) => ({
      shift, ...value, operationShare: E.percentage(value.operations, totalOps),
      palletShare: E.percentage(value.pallets, totalValidPallets)
    })).sort((a, b) => b.operations - a.operations);
    const dominant = shifts[0];
    const leaders = dominant ? shifts.filter(row => row.operations === dominant.operations) : [];
    const columns = [
      { key: 'kind', label: 'Opération' },
      { key: 'number', label: 'N° opération', value: operation => operation.number || 'Donnée manquante' },
      { key: 'client', label: 'Client', value: operation => clientName(operation.clientId) },
      { key: 'shift', label: 'Shift', value: operation => operation.shift || 'Non renseigné' },
      { key: 'date', label: 'Date' },
      { key: 'startTime', label: 'Heure de début', value: operation => operation.startTime || 'Donnée manquante' },
      { key: 'endTime', label: 'Heure de fin', value: operation => operation.endTime || 'Donnée manquante' },
      { key: 'durationMinutes', label: 'Durée (min)', value: operation => operation.durationMinutes == null ? 'Donnée manquante' : fmt(operation.durationMinutes) },
      { key: 'qty', label: 'Palettes', value: operation => operation.validQty ? fmt(operation.qty) : 'Donnée manquante' },
      { key: 'reworkedQty', label: 'Palettes refaites', value: operation => operation.validReworkedQty ? fmt(operation.reworkedQty) : 'Donnée manquante' },
      { key: 'limit', label: 'Seuil', value: operation => operation.kind === 'REC' ? '60 min' : '120 min' },
      { key: 'alert', label: 'Dépassement', value: operation => operation.durationMinutes == null ? 'Donnée manquante' : operation.durationMinutes > (operation.kind === 'REC' ? 60 : 120) ? 'Oui' : 'Non' },
      { key: 'partner', label: 'Fournisseur / Ville' },
      { key: 'status', label: 'État' }
    ];
    const detail = (title, summary, rows) => ({ title, summary, columns, rows });
    const details = {
      'rec-share': detail('Détail — réceptions', `${recOps.length} / ${totalOps} opérations distinctes`, recOps),
      'exp-share': detail('Détail — expéditions', `${expOps.length} / ${totalOps} opérations distinctes`, expOps),
      'rec-reworked': detail('Palettes refaites en réception', `${fmt(reworkedTotal)} palette(s) refaites · ${reworkedRate == null ? 'taux N/A' : `${percentText(reworkedTotal, receivedTotal)} · ${fmt(reworkedTotal)} / ${fmt(receivedTotal)} palettes réceptionnées`}`, recOps),
      'rec-compliance': detail('Réceptions conformes (≤ 60 min)', `${recDurations.within} / ${recDurations.valid} durées valides`, recOps.filter(row => row.durationMinutes != null && row.durationMinutes <= 60)),
      'rec-exceed': detail('Réceptions en dépassement (> 60 min)', `${recDurations.exceeded} / ${recDurations.valid} durées valides`, recOps.filter(row => row.durationMinutes != null && row.durationMinutes > 60)),
      'rec-missing': detail('Réceptions sans durée calculable', `${recDurations.missing} / ${recDurations.total} opérations`, recOps.filter(row => row.durationMinutes == null)),
      'rec-average': detail('Durées de réception valides', `${recDurations.valid} durée(s) · moyenne ${recAverage == null ? 'N/A' : `${fmt(recAverage)} min`}`, recOps.filter(row => row.durationMinutes != null)),
      'exp-compliance': detail('Chargements conformes (≤ 120 min)', `${expDurations.within} / ${expDurations.valid} durées valides`, loadedExp.filter(row => row.durationMinutes != null && row.durationMinutes <= 120)),
      'exp-exceed': detail('Chargements en dépassement (> 120 min)', `${expDurations.exceeded} / ${expDurations.valid} durées valides`, loadedExp.filter(row => row.durationMinutes != null && row.durationMinutes > 120)),
      'exp-missing': detail('Chargements sans durée calculable', `${expDurations.missing} / ${loadedExp.length} chargements déclarés`, loadedExp.filter(row => row.durationMinutes == null)),
      'exp-average': detail('Durées de chargement valides', `${expDurations.valid} durée(s) · moyenne ${expAverage == null ? 'N/A' : `${fmt(expAverage)} min`}`, loadedExp.filter(row => row.durationMinutes != null)),
      'all-exceed': detail('Dépassements REC + EXP', `${totalExceedances} / ${totalValidDurations} durées valides`, recOps.filter(row => row.durationMinutes > 60).concat(loadedExp.filter(row => row.durationMinutes > 120))),
      'dominant-shift': detail('Opérations par shift dominant', `${dominant ? dominant.operations : 0} / ${totalOps} opérations · ${leaders.map(row => row.shift).join(', ')}`, allOps.filter(row => leaders.some(leader => leader.shift === (row.shift || 'Non renseigné'))))
    };
    const percentageDetails = (numerator, denominator, unit) => `${percentText(numerator, denominator)} · ${fmt(numerator)} / ${fmt(denominator)} ${unit}`;
    const shiftColumns = [
      { key: 'shift', label: 'Shift' },
      { key: 'operations', label: 'Opérations distinctes' },
      { key: 'operationShare', label: 'Part des opérations', value: row => percentText(row.operations, totalOps) },
      { key: 'pallets', label: 'Palettes' },
      { key: 'palletShare', label: 'Part des palettes', value: row => percentText(row.pallets, totalValidPallets) }
    ];
    const dateRangeSelected = bounds();
    const trendData = grain => trendBuckets(allOps, grain);
    const recRateColor = ['#1f9d6b', '#d94b4b'];
    const expRateColor = ['#2f7dd1', '#d94b4b'];
    const latestHandover = data.imports.filter(item => item.type === 'operations-handover')
      .slice().sort((a, b) => String(b.importedAt || '').localeCompare(String(a.importedAt || '')))[0];
    const latestImportReport = latestHandover ? `<div class="card"><h3>Dernier rapport d’import Excel</h3>
      <p><b>${esc(latestHandover.name)}</b></p><div class="stat-row">
        <div class="st"><b>${fmt(latestHandover.sheetRows ? latestHandover.sheetRows.REC : 0)}</b>Réceptions importées</div>
        <div class="st"><b>${fmt(latestHandover.sheetRows ? latestHandover.sheetRows.EXP : 0)}</b>Expéditions importées</div>
        <div class="st"><b>${fmt((latestHandover.skippedRows || 0) + (latestHandover.reviewRows || 0))}</b>Lignes ignorées / à vérifier</div>
        <div class="st"><b>${fmt(latestHandover.duplicateOperations || 0)}</b>Doublons détectés</div>
        <div class="st"><b>${fmt(latestHandover.columnErrors || 0)}</b>Erreur(s)</div>
      </div></div>` : '';
    host.insertAdjacentHTML('beforeend', `${pageIntro('Réceptions et expéditions', `Filtre client, période et shift appliqué. Une opération est distincte par date, client, type et numéro de bon. Période : ${dateRangeSelected.from || 'toute date'} → ${dateRangeSelected.to || 'toute date'}.`)}
      ${latestImportReport}
      <div class="grid kpis">
        ${kpi('Part des réceptions', fmt(recOps.length), percentageDetails(recOps.length, totalOps, 'opérations'), 'rec-share')}
        ${kpi('Part des expéditions', fmt(expOps.length), percentageDetails(expOps.length, totalOps, 'opérations'), 'exp-share')}
        ${kpi('Palettes refaites en réception', fmt(reworkedTotal), reworkedRate == null ? `${reworkedMissing} réception(s) sans donnée; taux N/A` : `${percentText(reworkedTotal, receivedTotal)} · ${fmt(reworkedTotal)} / ${fmt(receivedTotal)} palettes réceptionnées`, 'rec-reworked')}
        ${kpi('Conformité réception', `${fmt(recDurations.within)} / ${fmt(recDurations.valid)}`, `${percentText(recDurations.within, recDurations.valid)} · dénominateur : durées valides`, 'rec-compliance')}
        ${kpi('Dépassement réception', fmt(recDurations.exceeded), percentageDetails(recDurations.exceeded, recDurations.valid, 'durées valides'), 'rec-exceed')}
        ${kpi('Durées manquantes REC', fmt(recDurations.missing), `${recDurations.missing} / ${recDurations.total} opérations; exclues des taux`, 'rec-missing')}
        ${kpi('Durée moyenne réception', recAverage == null ? 'N/A' : `${fmt(recAverage)} min`, `${recDurations.valid} durées valides`, 'rec-average')}
        ${kpi('Conformité chargement', `${fmt(expDurations.within)} / ${fmt(expDurations.valid)}`, `${percentText(expDurations.within, expDurations.valid)} · dénominateur : chargements avec durée valide`, 'exp-compliance')}
        ${kpi('Dépassement chargement', fmt(expDurations.exceeded), percentageDetails(expDurations.exceeded, expDurations.valid, 'durées valides'), 'exp-exceed')}
        ${kpi('Durées manquantes chargement', fmt(expDurations.missing), `${expDurations.missing} / ${loadedExp.length} chargements déclarés; exclus des taux`, 'exp-missing')}
        ${kpi('Durée moyenne chargement', expAverage == null ? 'N/A' : `${fmt(expAverage)} min`, `${expDurations.valid} durées valides`, 'exp-average')}
        ${kpi('Dépassements totaux', fmt(totalExceedances), percentageDetails(totalExceedances, totalValidDurations, 'durées valides'), 'all-exceed')}
        ${kpi('Shift le plus actif', leaders.length > 1 ? 'Ex æquo' : dominant ? dominant.shift : 'N/A', dominant ? percentageDetails(dominant.operations, totalOps, 'opérations') : 'Aucune opération', 'dominant-shift')}
      </div>
      <div class="card" id="opsKpiDetails" hidden aria-live="polite"></div>
      <div class="grid cols2">
        <div class="card chart-card"><h3>Réceptions / expéditions — part du nombre d’opérations</h3><div class="chart-wrap"><canvas id="opCompareChart"></canvas></div></div>
        <div class="card chart-card"><h3>Conformité des réceptions — durées valides seulement</h3><div class="chart-wrap"><canvas id="recComplianceChart"></canvas></div></div>
        <div class="card chart-card"><h3>Conformité des chargements — durées valides seulement</h3><div class="chart-wrap"><canvas id="expComplianceChart"></canvas></div></div>
        <div class="card chart-card"><h3>Part des opérations par shift</h3><div class="chart-wrap"><canvas id="shiftShareChart"></canvas></div></div>
      </div>
      <div class="grid cols2">
        <div class="card chart-card"><h3>Nombre d’opérations distinctes par shift</h3><div class="chart-wrap"><canvas id="shiftOperationsChart"></canvas></div></div>
        <div class="card chart-card"><h3>Palettes traitées par shift</h3><div class="chart-wrap"><canvas id="shiftPalletsChart"></canvas></div></div>
      </div>
      <div class="grid cols2">
        <div class="card chart-card"><h3>Évolution quotidienne des opérations</h3><div class="chart-wrap"><canvas id="dailyTrendChart"></canvas></div></div>
        <div class="card chart-card"><h3>Évolution hebdomadaire des opérations</h3><div class="chart-wrap"><canvas id="weeklyTrendChart"></canvas></div></div>
        <div class="card chart-card"><h3>Évolution mensuelle des opérations</h3><div class="chart-wrap"><canvas id="monthlyTrendChart"></canvas></div></div>
      </div>
      <div class="card"><h3>Parts par shift — opérations et palettes calculées séparément</h3>${tableMarkup(shiftColumns, shifts)}</div>
      <div class="card"><h3>Détails et dépassements</h3>${exportButton('expExportOperations')} ${tableMarkup(columns, allOps)}</div>
      <div class="card"><h3>Palettes refaites par réception</h3>
        <p class="muted small">Saisie manuelle uniquement si la colonne du fichier est absente ou vide. Une valeur manquante reste manquante, jamais zéro.</p>
        ${tableMarkup([
          { key: 'number', label: 'N° opération' },
          { key: 'date', label: 'Date' },
          { key: 'client', label: 'Client', value: row => clientName(row.clientId) },
          { key: 'qty', label: 'Palettes réceptionnées', value: row => row.validQty ? fmt(row.qty) : 'Donnée manquante' },
          { key: 'reworkedQty', label: 'Palettes refaites', value: row => row.validReworkedQty ? fmt(row.reworkedQty) : 'Donnée manquante' }
        ], recOps)}
        ${recOps.length ? `<div class="tbl-tools">${recOps.map(row => `<label>${esc(row.number || 'Réception')} · ${esc(row.date)} · ${esc(clientName(row.clientId))}<input type="number" min="0" step="1" data-reworked-key="${esc(row.key)}" value="${row.validReworkedQty ? esc(row.reworkedQty) : ''}" placeholder="Manquant"></label>`).join('')}</div>` : ''}
      </div>
      <div class="card"><h3>Importer Excel</h3>${fileInput('handoverFile')}<p>Un seul fichier XLS/XLSX peut contenir les feuilles ou colonnes des Réceptions et des Expéditions. Les feuilles « Listes » sont utilisées comme références et ne sont jamais comptées comme opérations.</p><p class="muted small">L’application détecte automatiquement les deux types. Attribuez seulement un client de secours si le fichier ne contient aucune colonne Client/Propriétaire. Fournisseur et Ville ne sont pas des correspondances client.</p></div>`);
    mountDoughnutChart('opCompareChart', ['Réceptions', 'Expéditions'], [recOps.length, expOps.length], ['#1f9d6b', '#2f7dd1']);
    mountDoughnutChart('recComplianceChart', ['Conformes (≤ 60 min)', 'Dépassements (> 60 min)'], [recDurations.within, recDurations.exceeded], recRateColor);
    mountDoughnutChart('expComplianceChart', ['Conformes (≤ 120 min)', 'Dépassements (> 120 min)'], [expDurations.within, expDurations.exceeded], expRateColor);
    mountDoughnutChart('shiftShareChart', shifts.map(row => `Shift ${row.shift}`), shifts.map(row => row.operations), ['#7b61d1', '#31a5a0', '#e1a136', '#c75b87']);
    mountChart('shiftOperationsChart', shifts.map(row => row.shift), [{ label: 'Opérations distinctes', data: shifts.map(row => row.operations), backgroundColor: '#7b61d1' }]);
    mountChart('shiftPalletsChart', shifts.map(row => row.shift), [{ label: 'Palettes', data: shifts.map(row => row.pallets), backgroundColor: '#31a5a0' }]);
    const daily = trendData('day'), weekly = trendData('week'), monthly = trendData('month');
    mountLineChart('dailyTrendChart', daily.labels, daily.datasets);
    mountLineChart('weeklyTrendChart', weekly.labels, weekly.datasets);
    mountLineChart('monthlyTrendChart', monthly.labels, monthly.datasets);
    bindKpiDetails(host, details, 'opsKpiDetails');
    host.querySelectorAll('[data-reworked-key]').forEach(input => {
      input.onchange = async () => {
        const text = input.value.trim();
        if (text !== '' && (!/^\d+$/.test(text) || Number(text) < 0)) {
          input.value = '';
          host.insertAdjacentHTML('afterbegin', '<div class="note bad">Nombre de palettes refaites invalide : saisissez un entier positif ou laissez vide si la donnée est manquante.</div>');
          return;
        }
        const value = text === '' ? null : Number(text);
        const operationKey = input.dataset.reworkedKey;
        data.operations.filter(row => E.operationKey(row) === operationKey).forEach(row => {
          row.reworkedQty = value;
          row.reworkedInvalid = false;
        });
        try {
          await persist();
          render(activePage, host);
        } catch (error) {
          host.insertAdjacentHTML('afterbegin', `<div class="note bad">Saisie des palettes refaites non enregistrée : ${esc(error.message || error)}</div>`);
        }
      };
    });
    operationImport(host);
    host.querySelector('#expExportOperations').onclick = () => sheetExport('operations-filtrees.xlsx', columns, allOps);
  }

  function stockResultId(importId, clientId) {
    return `${importId}|${clientId}`;
  }
  function stockReferenceFingerprint(clientId) {
    return JSON.stringify(data.products.filter(product => product.clientId === clientId &&
      product.active !== false && product.isActive !== false)
      .map(product => [E.cleanCode(product.code), product.description || '', E.normalizeUnit(product.unit)])
      .filter(row => row[0]).sort((a, b) => a[0].localeCompare(b[0], 'fr')));
  }
  function findStockResult(snapshot) {
    return data.stockResults.find(result => result.id === stockResultId(snapshot.importId, snapshot.clientId));
  }
  function stockSnapshotIsStale(snapshot, result) {
    return !result || result.threshold !== data.settings.stockThreshold ||
      result.complete !== !!snapshot.complete ||
      result.referenceFingerprint !== stockReferenceFingerprint(snapshot.clientId);
  }
  function stockCalculationStatus(importItem, snapshots) {
    if (importItem && importItem.stockStatus) return importItem.stockStatus;
    return snapshots.every(findStockResult) ? 'Calculé' : 'Importé';
  }
  function displayStockCalculationError(host, message) {
    const status = host && host.querySelector('#stockCalculationStatus');
    if (status) status.innerHTML = `<span class="note bad">${esc(message)}</span>`;
    else if (host) host.insertAdjacentHTML('afterbegin', `<div class="note bad">${esc(message)}</div>`);
  }
  async function calculateStockImport(importId, host) {
    if (stockCalculationJobs.has(importId)) return false;
    const item = data.imports.find(record => record.type === 'stock' && record.id === importId);
    if (!item) {
      displayStockCalculationError(host, `Calcul impossible : import Stock ${importId} absent de l’historique.`);
      return false;
    }
    const snapshots = data.stockSnapshots.filter(snapshot => snapshot.importId === importId);
    if (!snapshots.length) {
      item.stockStatus = 'Erreur';
      item.stockError = 'Validation : aucune association client/état de stock n’a été conservée.';
      try { await persist(); }
      catch (error) { item.stockError += ` Enregistrement du statut impossible : ${error.message || error}`; }
      displayStockCalculationError(host, item.stockError);
      return false;
    }
    stockCalculationJobs.add(importId);
    let phase = 'initialisation';
    let previousResults = data.stockResults;
    try {
      item.stockStatus = 'En cours de calcul';
      item.stockError = '';
      phase = 'enregistrement du statut';
      await persist();
      try { render('stock', document.getElementById('view') || host); }
      catch (displayError) { displayStockCalculationError(host, `Calcul en cours; affichage du statut impossible : ${displayError.message || displayError}`); }
      await new Promise(resolve => window.requestAnimationFrame ? window.requestAnimationFrame(resolve) : setTimeout(resolve, 0));

      phase = 'calcul et validation des lignes';
      const nextResults = snapshots.map(snapshot => {
        const clientRows = data.stockRows.filter(row => row.importId === importId && row.clientId === snapshot.clientId);
        if (!clientRows.length) throw new Error(`Aucune ligne de stock enregistrée pour ${clientName(snapshot.clientId)}.`);
        const calculated = E.calculateStockSnapshot(data.products, clientRows, {
          clientId: snapshot.clientId, clientName: clientName(snapshot.clientId),
          stockDate: snapshot.importedAt.slice(0, 10), complete: !!snapshot.complete,
          threshold: data.settings.stockThreshold
        });
        return Object.assign(calculated, {
          id: stockResultId(importId, snapshot.clientId), importId, complete: !!snapshot.complete,
          threshold: data.settings.stockThreshold, calculatedAt: new Date().toISOString(),
          sourceRowCount: clientRows.length, referenceFingerprint: stockReferenceFingerprint(snapshot.clientId)
        });
      });
      phase = 'préparation de l’enregistrement des résultats';
      const replacedIds = new Set(nextResults.map(result => result.id));
      previousResults = data.stockResults;
      data.stockResults = previousResults.filter(result => !replacedIds.has(result.id)).concat(nextResults);
      item.stockStatus = 'Calculé';
      item.stockError = '';
      item.calculatedAt = new Date().toISOString();
      phase = 'enregistrement des résultats';
      await persist();
      clearFilterCaches();
    } catch (error) {
      data.stockResults = previousResults;
      item.stockStatus = 'Erreur';
      item.stockError = `${phase} : ${error && error.message ? error.message : error}`;
      try { await persist(); }
      catch (persistError) { item.stockError += `; enregistrement de l’erreur impossible : ${persistError.message || persistError}`; }
      clearFilterCaches();
      try { render('stock', document.getElementById('view') || host); }
      catch (displayError) { displayStockCalculationError(host, `${item.stockError}. Affichage de l’erreur impossible : ${displayError.message || displayError}`); }
      if (host && host.querySelector('#stockCalculationStatus')) displayStockCalculationError(host, item.stockError);
      stockCalculationJobs.delete(importId);
      return false;
    }
    stockCalculationJobs.delete(importId);
    try { render('stock', document.getElementById('view') || host); }
    catch (error) {
      displayStockCalculationError(host, `Résultats enregistrés, mais leur affichage a échoué : ${error.message || error}`);
      return false;
    }
    return true;
  }
  async function runStockCalculations(importIds, host) {
    const pending = Array.from(new Set(importIds)).filter(importId =>
      !stockCalculationJobs.has(importId) && !stockCalculationQueue.has(importId));
    pending.forEach(importId => stockCalculationQueue.add(importId));
    let succeeded = true;
    for (const importId of pending) {
      stockCalculationQueue.delete(importId);
      if (!await calculateStockImport(importId, host)) succeeded = false;
    }
    pending.forEach(importId => stockCalculationQueue.delete(importId));
    return succeeded;
  }

  function stockView(host) {
    const selectedClients = data.filter.clientId ? [data.filter.clientId] : data.clients.map(client => client.id);
    const range = bounds();
    const latest = new Map();
    const availableImports = new Map();
    data.stockSnapshots.forEach(snapshot => {
      if (!selectedClients.includes(snapshot.clientId)) return;
      const old = availableImports.get(snapshot.importId);
      if (!old || old.importedAt < snapshot.importedAt) availableImports.set(snapshot.importId, snapshot);
    });
    const selectedImportId = data.filter.stockImportId || '';
    const eligibleSnapshots = data.stockSnapshots.filter(snapshot =>
      selectedClients.includes(snapshot.clientId) && inRange(snapshot.importedAt.slice(0, 10), range));
    if (selectedImportId) {
      eligibleSnapshots.filter(snapshot => snapshot.importId === selectedImportId)
        .forEach(snapshot => latest.set(snapshot.clientId, snapshot));
    } else {
      eligibleSnapshots.forEach(snapshot => {
        const old = latest.get(snapshot.clientId);
        if (!old || old.importedAt < snapshot.importedAt) latest.set(snapshot.clientId, snapshot);
      });
    }
    const targetSnapshots = Array.from(latest.values());
    const resultEntries = targetSnapshots.map(snapshot => ({ snapshot, result: findStockResult(snapshot) }));
    const savedResults = resultEntries.map(entry => entry.result).filter(Boolean);
    const resultRows = savedResults.flatMap(result => result.rows || []);
    const referenceRows = resultRows.filter(row => row.inReference);
    const selectedStockRows = data.stockRows.filter(row => targetSnapshots.some(snapshot =>
      snapshot.importId === row.importId && snapshot.clientId === row.clientId));
    const referenceCount = clientId => new Set(data.products.filter(product => product.clientId === clientId &&
      product.active !== false && product.isActive !== false).map(product => E.cleanCode(product.code)).filter(Boolean)).size;
    const totalReferences = targetSnapshots.reduce((sum, snapshot) => {
      const result = findStockResult(snapshot);
      return sum + (result ? result.totalReferences : referenceCount(snapshot.clientId));
    }, targetSnapshots.length ? 0 : new Set(data.products.filter(product => selectedClients.includes(product.clientId) &&
      product.active !== false && product.isActive !== false).map(product => `${product.clientId}|${E.cleanCode(product.code)}`).filter(Boolean)).size);
    const countStatus = status => referenceRows.filter(row => row.status === status).length;
    const counts = {
      rupture: countStatus('Rupture'), low: countStatus('Stock faible'),
      available: countStatus('Disponible'), unverifiable: countStatus('Non vérifiable'),
      anomalies: countStatus('Anomalie à vérifier'),
      unreferenced: resultRows.filter(row => row.status === 'Hors référentiel').length
    };
    const evaluable = counts.rupture + counts.low + counts.available;
    const percentageDetails = count => `${percentText(count, evaluable)} · ${fmt(count)} / ${fmt(evaluable)} articles évaluables`;
    const resultColumns = [
      { key: 'client', label: 'Client' }, { key: 'code', label: 'Code article' },
      { key: 'description', label: 'Désignation' },
      { key: 'quantity', label: 'Quantité totale CTN', value: row => row.quantity == null ? 'Non vérifiable' : fmt(row.quantity) },
      { key: 'status', label: 'Statut' }, { key: 'presence', label: 'Présence dans l’extraction' },
      { key: 'stockDate', label: 'Date de l’état de stock' },
      { key: 'sourceUnits', label: 'Unités source', value: row => (row.sourceUnits || []).join(', ') },
      { key: 'issues', label: 'Anomalie', value: row => (row.issues || []).join('; ') },
      { key: 'rowCount', label: 'Lignes agrégées' }
    ];
    const visibleResultRows = stockCategoryFilter
      ? resultRows.filter(row => row.status === stockCategoryFilter) : resultRows;
    const detailDefinitions = [
      ['stock-zero', 'Articles en rupture', 'Rupture'],
      ['stock-low', 'Articles en stock faible', 'Stock faible'],
      ['stock-available', 'Articles disponibles', 'Disponible'],
      ['stock-unverifiable', 'Articles non vérifiables', 'Non vérifiable'],
      ['stock-anomalies', 'Anomalies à vérifier', 'Anomalie à vérifier'],
      ['stock-unreferenced', 'Articles du stock hors référentiel', 'Hors référentiel']
    ];
    const stockDetails = Object.fromEntries(detailDefinitions.map(([key, title, status]) => {
      const rows = resultRows.filter(row => row.status === status);
      return [key, { title, summary: `${rows.length} ligne(s) · seuil ${fmt(data.settings.stockThreshold)} CTN`, columns: resultColumns, rows }];
    }));
    const targetImportIds = Array.from(new Set(targetSnapshots.map(snapshot => snapshot.importId)));
    const targetImports = targetImportIds.map(importId => data.imports.find(item => item.id === importId)).filter(Boolean);
    const calculatedForAll = resultEntries.length > 0 && resultEntries.every(entry =>
      entry.result && !stockSnapshotIsStale(entry.snapshot, entry.result));
    const statusLabel = !targetSnapshots.length ? 'Aucun état de stock pour ces filtres'
      : targetImports.some(item => item.stockStatus === 'Erreur') ? 'Erreur'
        : targetImports.some(item => item.stockStatus === 'En cours de calcul') ? 'En cours de calcul'
          : calculatedForAll ? 'Calculé' : 'Importé';
    const statusErrors = targetImports.filter(item => item.stockStatus === 'Erreur' && item.stockError)
      .map(item => `${item.name} : ${item.stockError}`);
    const staleImportIds = Array.from(new Set(resultEntries.filter(entry => stockSnapshotIsStale(entry.snapshot, entry.result))
      .filter(entry => {
        const item = data.imports.find(record => record.id === entry.snapshot.importId);
        return !item || (item.stockStatus !== 'En cours de calcul' &&
          (item.stockStatus !== 'Erreur' || /calcul interrompu/i.test(item.stockError || '')));
      }).map(entry => entry.snapshot.importId)));
    const incompleteLatest = targetSnapshots.filter(snapshot => !snapshot.complete);
    const importOptions = Array.from(availableImports.entries()).sort((a, b) => b[1].importedAt.localeCompare(a[1].importedAt))
      .map(([importId, snapshot]) => {
        const item = data.imports.find(record => record.id === importId);
        const clients = data.stockSnapshots.filter(row => row.importId === importId).map(row => clientName(row.clientId)).join(', ');
        const label = `${item ? item.name : snapshot.fileName} · ${snapshot.importedAt.slice(0, 10)} · ${clients}`;
        return `<option value="${esc(importId)}"${importId === selectedImportId ? ' selected' : ''}>${esc(label)}</option>`;
      }).join('');
    const selectedClientLabel = data.filter.clientId ? clientName(data.filter.clientId) : 'Tous les clients';
    const stockDateLabel = targetSnapshots.map(snapshot => snapshot.importedAt.slice(0, 10)).filter((date, index, dates) => dates.indexOf(date) === index).join(', ') || '—';
    host.insertAdjacentHTML('beforeend', `${pageIntro('Stock et ruptures', `Référentiel de ${selectedClientLabel} · état de stock du ${stockDateLabel}. Les résultats sont enregistrés par extraction et client.`)}
      ${incompleteLatest.length ? `<div class="card"><p class="note info">L’état de ${incompleteLatest.map(snapshot => esc(clientName(snapshot.clientId))).join(', ')} est partiel. Les références absentes restent « Non vérifiable ».</p><button type="button" id="stockMarkComplete">Confirmer comme complète et recalculer</button></div>` : ''}
      <div class="card"><div class="tbl-tools"><label>État de stock <select id="stockSnapshotSelect"><option value="">Dernier état par client</option>${importOptions}</select></label><label>Seuil faible CTN <input id="stockThreshold" type="number" min="0" step="1" value="${esc(data.settings.stockThreshold)}"></label>${exportButton('stockExport')}</div></div>
      <div class="card" id="stockCalculationStatus" role="status" aria-live="polite"><b>Statut : ${esc(statusLabel)}</b>${targetImports.length ? `<p class="muted small">${targetImports.map(item => {
        const snapshots = targetSnapshots.filter(snapshot => snapshot.importId === item.id);
        const stale = snapshots.some(snapshot => stockSnapshotIsStale(snapshot, findStockResult(snapshot)));
        const itemStatus = stale && !['Erreur', 'En cours de calcul'].includes(item.stockStatus) ? 'Importé' : stockCalculationStatus(item, snapshots);
        return `${esc(item.name)} — ${esc(itemStatus)}`;
      }).join(' · ')}</p>` : '<p class="muted small">Importez un état de stock pour comparer le référentiel.</p>'}
        ${statusErrors.map(message => `<p class="note bad">${esc(message)}</p>`).join('')}
        <div class="row">${targetImportIds.length ? '<button type="button" id="stockRecalculate">Recalculer le stock</button>' : ''}
          ${savedResults.length ? '<button type="button" id="stockViewResults">Voir les résultats</button>' : ''}</div></div>
      <div class="grid kpis">
        ${kpi('Articles du référentiel', fmt(totalReferences), `${selectedClientLabel} · état ${stockDateLabel}`)}
        ${kpi('Rupture', fmt(counts.rupture), percentageDetails(counts.rupture), 'stock-zero')}
        ${kpi(`Stock faible (1 à ${Math.max(0, data.settings.stockThreshold - 1)} CTN)`, fmt(counts.low), percentageDetails(counts.low), 'stock-low')}
        ${kpi(`Stock disponible (≥ ${fmt(data.settings.stockThreshold)} CTN)`, fmt(counts.available), percentageDetails(counts.available), 'stock-available')}
        ${kpi('Non vérifiables', fmt(counts.unverifiable), `${fmt(counts.unverifiable)} référence(s) absente(s) d’un état partiel`, 'stock-unverifiable')}
        ${kpi('Anomalies à vérifier', fmt(counts.anomalies), 'Quantité négative, invalide ou unité non convertible', 'stock-anomalies')}
        ${kpi('Hors référentiel', fmt(counts.unreferenced), 'Présents dans le stock, absents du référentiel', 'stock-unreferenced')}
      </div>
      <div class="card" id="stockKpiDetails" hidden aria-live="polite"></div>
      <div class="card chart-card"><h3>Répartition des références évaluables (${fmt(evaluable)})</h3><div class="chart-wrap"><canvas id="stockDistributionChart"></canvas></div></div>
      <div class="card" id="stockResultsPanel"><h3>Résultats du calcul enregistré</h3><div class="tbl-tools"><label>Statut <select id="stockCategory"><option value="">Tous les statuts</option>${['Rupture', 'Stock faible', 'Disponible', 'Non vérifiable', 'Anomalie à vérifier', 'Hors référentiel'].map(value => `<option${value === stockCategoryFilter ? ' selected' : ''}>${esc(value)}</option>`).join('')}</select></label></div>
        ${tableMarkup(resultColumns, visibleResultRows, savedResults.length ? 'Aucune ligne ne correspond au statut sélectionné.' : 'Aucun résultat calculé pour cet état. Le calcul va reprendre automatiquement si les lignes importées sont disponibles.')}</div>
      <div class="card"><h3>Importer un état de stock Excel</h3>${fileInput('stockFile')}<div class="tbl-tools">${importClientControl('stockFallback', data.filter.clientId)}<label>Couverture <select id="stockCompleteness"><option value="complete" selected>Complète</option><option value="partial">Partielle</option></select></label></div><small>Une extraction complète classe les références CT/CTN absentes en rupture. Une extraction partielle les marque « Non vérifiable ». Les articles PIE et autres unités sont signalés comme anomalies, sans conversion. Les fichiers sans Propriétaire exigent une attribution manuelle.</small></div>
      <div class="card"><h3>Importer un référentiel articles</h3>${fileInput('productFile')}<p class="muted small">Choisissez explicitement les colonnes Code/Produit, Désignation et Client/Propriétaire avant de confirmer.</p><button id="stockImportArticles">Ajouter les articles du stock importé au référentiel</button></div>`);
    mountDoughnutChart('stockDistributionChart', ['Rupture', 'Stock faible', 'Disponible', 'Non vérifiable', 'Anomalie'],
      [counts.rupture, counts.low, counts.available, counts.unverifiable, counts.anomalies], ['#d94b4b', '#e1a136', '#1f9d6b', '#8993a4', '#7b61d1']);
    bindKpiDetails(host, stockDetails, 'stockKpiDetails');
    host.querySelector('#stockSnapshotSelect').onchange = async event => {
      data.filter.stockImportId = event.target.value;
      if (data.filter.stockImportId) data.filter.period = 'all';
      persistFilter();
      render('stock', host);
    };
    host.querySelector('#stockThreshold').onchange = async event => {
      const threshold = E.parseNumber(event.target.value);
      if (threshold == null || threshold < 0) { event.target.value = data.settings.stockThreshold; return; }
      data.settings.stockThreshold = threshold;
      await persist();
      render('stock', host);
    };
    host.querySelector('#stockCategory').onchange = event => { stockCategoryFilter = event.target.value; render('stock', host); };
    host.querySelector('#stockExport').onclick = () => sheetExport('resultats-stock-ruptures.xlsx', resultColumns, visibleResultRows);
    const viewResultsButton = host.querySelector('#stockViewResults');
    if (viewResultsButton) viewResultsButton.onclick = () => host.querySelector('#stockResultsPanel').scrollIntoView({ block: 'start', behavior: 'smooth' });
    const recalculateButton = host.querySelector('#stockRecalculate');
    if (recalculateButton) recalculateButton.onclick = async () => {
      recalculateButton.disabled = true;
      await runStockCalculations(targetImportIds, host);
    };
    const markCompleteButton = host.querySelector('#stockMarkComplete');
    if (markCompleteButton) markCompleteButton.onclick = async () => {
      markCompleteButton.disabled = true;
      const previous = incompleteLatest.map(snapshot => {
        const importItem = data.imports.find(item => item.id === snapshot.importId);
        return {
          snapshot, complete: snapshot.complete, importItem,
          importComplete: importItem && importItem.complete,
          importCompleteness: importItem && importItem.completeness
        };
      });
      try {
        incompleteLatest.forEach(snapshot => {
          snapshot.complete = true;
          const item = data.imports.find(importItem => importItem.id === snapshot.importId);
          if (item) {
            item.complete = true;
            item.completeness = 'Complète';
          }
        });
        await persist();
        await runStockCalculations(Array.from(new Set(incompleteLatest.map(snapshot => snapshot.importId))), host);
      } catch (error) {
        previous.forEach(entry => {
          entry.snapshot.complete = entry.complete;
          if (entry.importItem) {
            entry.importItem.complete = entry.importComplete;
            entry.importItem.completeness = entry.importCompleteness;
          }
        });
        markCompleteButton.disabled = false;
        host.insertAdjacentHTML('afterbegin', `<div class="note bad">Mise à jour de la complétude impossible : ${esc(error.message || error)}</div>`);
      }
    };
    loadInput(host, 'stockFile', async (file, book, preview) => {
      const hash = await digest(file);
      const previousImport = duplicateFile(hash, 'stock');
      const orphanedImport = previousImport && !data.stockRows.some(row => row.importId === previousImport.id)
        ? previousImport : null;
      if (previousImport && !orphanedImport) {
        const existingRows = data.stockRows.filter(row => row.importId === previousImport.id);
        const existingResults = data.stockResults.filter(result => result.importId === previousImport.id);
        const requestedComplete = host.querySelector('#stockCompleteness').value === 'complete';
        const snapshotsBefore = data.stockSnapshots.map(snapshot => Object.assign({}, snapshot));
        const previousImportState = {
          complete: previousImport.complete, completeness: previousImport.completeness,
          stockStatus: previousImport.stockStatus, stockError: previousImport.stockError
        };
        const previousFilter = { stockImportId: data.filter.stockImportId, period: data.filter.period };
        let repairedSnapshots = false;
        const importSnapshots = data.stockSnapshots.filter(snapshot => snapshot.importId === previousImport.id);
        if (!importSnapshots.length && existingRows.length) {
          const clients = Array.from(new Set(existingRows.map(row => row.clientId).filter(Boolean)));
          clients.forEach(clientId => data.stockSnapshots.push({
            clientId, importId: previousImport.id, complete: previousImport.complete !== false,
            importedAt: previousImport.importedAt, fileName: previousImport.name
          }));
          repairedSnapshots = clients.length > 0;
        }
        const currentSnapshots = data.stockSnapshots.filter(snapshot => snapshot.importId === previousImport.id);
        const changedCoverage = currentSnapshots.some(snapshot => snapshot.complete !== requestedComplete);
        if (changedCoverage) currentSnapshots.forEach(snapshot => { snapshot.complete = requestedComplete; });
        if (changedCoverage || repairedSnapshots) {
          previousImport.complete = requestedComplete;
          previousImport.completeness = requestedComplete ? 'Complète' : 'Partielle';
          previousImport.stockStatus = 'Importé';
          previousImport.stockError = '';
        }
        data.filter.stockImportId = previousImport.id;
        data.filter.period = 'all';
        try { await persist(); }
        catch (error) {
          data.stockSnapshots = snapshotsBefore;
          Object.assign(previousImport, previousImportState);
          Object.assign(data.filter, previousFilter);
          throw new Error(`Réutilisation de l’import existant impossible : ${error.message || error}`);
        }
        const retry = !existingResults.length || changedCoverage || previousImport.stockStatus === 'Erreur' ||
          currentSnapshots
            .some(snapshot => stockSnapshotIsStale(snapshot, findStockResult(snapshot)));
        preview.innerHTML = `<p class="note info">Ce fichier est déjà importé. Réutilisation des ${fmt(existingRows.length)} lignes stockées; aucun doublon ne sera créé.</p>
          <p id="duplicateStockStatus" role="status">${esc(stockCalculationStatus(previousImport, data.stockSnapshots.filter(snapshot => snapshot.importId === previousImport.id)))}</p>
          ${existingResults.length ? '<button type="button" id="duplicateStockView">Voir les résultats</button>' : ''} <button type="button" id="duplicateStockRecalculate">Recalculer le stock</button>`;
        const viewExisting = preview.querySelector('#duplicateStockView');
        if (viewExisting) viewExisting.onclick = () => {
          render('stock', document.getElementById('view'));
          document.getElementById('stockResultsPanel').scrollIntoView({ block: 'start', behavior: 'smooth' });
        };
        preview.querySelector('#duplicateStockRecalculate').onclick = () =>
          runStockCalculations([previousImport.id], document.getElementById('view'));
        if (retry) await runStockCalculations([previousImport.id], document.getElementById('view'));
        return;
      }
      const productIndex = headerIndex(book.headers, ['Produit', 'Code article', 'Code produit']);
      const qtyIndex = headerIndex(book.headers, ['Quantité', 'quantity', 'qty']);
      const unitIndex = headerIndex(book.headers, ['Unité', 'Unité de mesure', 'uom']);
      const ownerIndex = headerIndex(book.headers, ['Propriétaire', 'Client']);
      const descriptionIndex = headerIndex(book.headers, ['Description', 'Désignation', 'Produit']);
      if (productIndex < 0 || qtyIndex < 0) throw new Error('Colonnes Produit/Code et Quantité requises.');
      preview.innerHTML = `${previewRows(book.headers, book.rows)}${orphanedImport ? '<p class="note info">Un import existe dans l’historique mais ses lignes sont absentes. La confirmation restaurera les lignes sous le même identifiant, sans créer de doublon.</p>' : ''}
        <p class="note info" id="stockCoverageNotice" role="status" aria-live="polite">Après confirmation, les articles du référentiel de chaque client seront comparés au stock importé. Par défaut, une référence CT/CTN absente sera classée à 0 CTN (rupture totale).</p>
        ${ownerIndex < 0 ? `<div class="note info">Aucun champ Propriétaire/Client : attribuez le fichier à un client.</div>` : ''}
        <button class="primary" id="stockConfirm">Confirmer / Calculer le stock</button>`;
      const completenessSelect = host.querySelector('#stockCompleteness');
      const coverageNotice = preview.querySelector('#stockCoverageNotice');
      const updateCoverageNotice = () => {
        coverageNotice.textContent = completenessSelect.value === 'complete'
          ? 'Après confirmation, les articles du référentiel de chaque client seront comparés au stock importé. Les références CT/CTN absentes seront classées à 0 CTN (rupture totale).'
          : 'Extraction partielle : une référence absente du fichier restera « Stock inconnu », pas en rupture.';
      };
      completenessSelect.onchange = updateCoverageNotice;
      updateCoverageNotice();
      const confirmButton = preview.querySelector('#stockConfirm');
      confirmButton.onclick = async () => {
        confirmButton.disabled = true;
        confirmButton.textContent = 'Importation…';
        const fallbackClientId = host.querySelector('#stockFallback').value;
        if (ownerIndex < 0 && !fallbackClientId) {
          confirmButton.disabled = false;
          confirmButton.textContent = 'Confirmer / Calculer le stock';
          preview.insertAdjacentHTML('afterbegin', '<div class="note bad">Validation impossible : choisissez un client pour ce fichier sans Propriétaire.</div>');
          return;
        }
        const complete = host.querySelector('#stockCompleteness').value === 'complete';
        const previousClients = data.clients.slice();
        const parsed = book.rows.map((row, index) => {
          const owner = ownerIndex >= 0 ? row[ownerIndex] : '';
          const clientId = clientFromRow(owner, fallbackClientId);
          if (!clientId) return { invalidLine: index + 2 };
          return {
            id: `${orphanedImport ? orphanedImport.id : 'pending'}:${index + 2}`,
            importId: orphanedImport ? orphanedImport.id : 'pending', clientId, date: today(),
            productCode: workbookCode(book, row, index, productIndex),
            description: descriptionIndex >= 0 ? String(row[descriptionIndex] == null ? '' : row[descriptionIndex]).trim() : '',
            quantity: E.parseNumber(row[qtyIndex]),
            unitOriginal: unitIndex >= 0 ? String(row[unitIndex] == null ? '' : row[unitIndex]).trim() : '',
            unit: E.normalizeUnit(unitIndex >= 0 ? row[unitIndex] : '')
          };
        });
        const invalidLine = parsed.find(row => row.invalidLine);
        if (invalidLine) {
          data.clients = previousClients;
          confirmButton.disabled = false;
          confirmButton.textContent = 'Confirmer / Calculer le stock';
          preview.insertAdjacentHTML('afterbegin', `<div class="note bad">Validation impossible : client absent à la ligne ${invalidLine.invalidLine}.</div>`);
          return;
        }
        const validParsed = parsed.filter(row => row.productCode);
        if (!validParsed.length) {
          data.clients = previousClients;
          confirmButton.disabled = false;
          confirmButton.textContent = 'Confirmer / Calculer le stock';
          preview.insertAdjacentHTML('afterbegin', '<div class="note bad">Validation impossible : aucun code article exploitable dans le fichier.</div>');
          return;
        }
        const clients = Array.from(new Set(validParsed.map(row => row.clientId)));
        const importId = orphanedImport ? orphanedImport.id : id();
        validParsed.forEach(row => { row.id = `${importId}:${row.id.split(':').pop()}`; row.importId = importId; });
        const item = metadata('stock', file, hash, validParsed, clients, { from: '', to: '' }, {
          complete, completeness: complete ? 'Complète' : 'Partielle',
          rows: validParsed.length, sheet: book.sheet, stockStatus: 'Importé', stockError: ''
        });
        item.id = importId;
        const previousStockRows = data.stockRows.slice();
        const previousSnapshots = data.stockSnapshots.slice();
        const previousResults = data.stockResults.slice();
        const previousImports = data.imports.slice();
        const previousSelectedImport = data.filter.stockImportId;
        try {
          if (orphanedImport) {
            data.stockRows = previousStockRows.filter(row => row.importId !== importId);
            data.stockSnapshots = previousSnapshots.filter(snapshot => snapshot.importId !== importId);
            data.stockResults = previousResults.filter(result => result.importId !== importId);
            const index = previousImports.findIndex(record => record.id === importId);
            data.imports = previousImports.slice();
            if (index >= 0) data.imports[index] = item;
            else data.imports.unshift(item);
          } else importHistory(item);
          data.stockRows.push(...validParsed);
          clients.forEach(clientId => data.stockSnapshots.push({
            clientId, importId: item.id, complete, importedAt: item.importedAt, fileName: file.name
          }));
          data.filter.stockImportId = item.id;
          data.filter.period = 'all';
          await persist();
        } catch (error) {
          data.clients = previousClients;
          data.stockRows = previousStockRows;
          data.stockSnapshots = previousSnapshots;
          data.stockResults = previousResults;
          data.imports = previousImports;
          data.filter.stockImportId = previousSelectedImport;
          confirmButton.disabled = false;
          confirmButton.textContent = 'Confirmer / Calculer le stock';
          preview.insertAdjacentHTML('afterbegin', `<div class="note bad">Enregistrement de l’import impossible : ${esc(error.message || error)}. Les données précédentes ont été conservées.</div>`);
          return;
        }
        clearFilterCaches();
        await runStockCalculations([item.id], document.getElementById('view'));
      };
    });
    loadInput(host, 'productFile', async (file, book, preview) => {
      const hash = await digest(file);
      if (duplicateFile(hash, 'product-reference')) throw new Error('Ce fichier exact a déjà été importé.');
      const codeIndex = headerIndex(book.headers, ['Code article', 'Code produit', 'Produit', 'Code']);
      const descIndex = headerIndex(book.headers, ['Désignation', 'Description', 'Libellé']);
      const unitIndex = headerIndex(book.headers, ['Unité', 'Unité de mesure', 'uom']);
      const clientIndex = headerIndex(book.headers, ['Client', 'Propriétaire']);
      if (codeIndex < 0 || clientIndex < 0) throw new Error('Colonnes Code/Produit et Client/Propriétaire requises pour le référentiel.');
      preview.innerHTML = `${previewRows(book.headers, book.rows)}<button class="primary" id="refConfirm">Confirmer le référentiel</button>`;
      submitImport(preview, preview.querySelector('#refConfirm'), async () => {
        const records = book.rows.map((row, index) => {
          const clientId = clientFromRow(row[clientIndex], '');
          const code = workbookCode(book, row, index, codeIndex);
          const unitOriginal = unitIndex < 0 ? '' : String(row[unitIndex] == null ? '' : row[unitIndex]).trim();
          return code && clientId ? {
            clientId, code, description: descIndex < 0 ? '' : String(row[descIndex] || '').trim(),
            unitOriginal, unit: E.normalizeUnit(unitOriginal)
          } : null;
        }).filter(Boolean);
        upsertProducts(records);
        importHistory(metadata('product-reference', file, hash, records, records.map(row => row.clientId), { from: '', to: '' }, { sheet: book.sheet }));
      });
    });
    host.querySelector('#stockImportArticles').onclick = async event => {
      event.target.disabled = true;
      try {
        const records = selectedStockRows.filter(row => !data.products.some(product =>
          product.clientId === row.clientId && E.cleanCode(product.code) === E.cleanCode(row.productCode))).map(row => ({
          clientId: row.clientId, code: row.productCode, description: row.description,
          unit: E.normalizeUnit(row.unit), unitOriginal: row.unitOriginal || row.unit || ''
        }));
        upsertProducts(records);
        await persist();
        render(activePage, host);
      } catch (error) {
        event.target.disabled = false;
        host.insertAdjacentHTML('afterbegin', `<div class="note bad">Import du référentiel impossible : ${esc(error.message || error)}</div>`);
      }
    };
    if (staleImportIds.length) {
      setTimeout(() => runStockCalculations(staleImportIds, document.getElementById('view') || host), 0);
    }
  }
  function upsertProducts(records) {
    records.forEach(item => {
      const code = E.cleanCode(item.code);
      if (!item.clientId || !code) return;
      const existing = data.products.find(product => product.clientId === item.clientId && product.code === code);
      if (existing) {
        if (item.description) existing.description = item.description;
        if (item.unit) existing.unit = E.normalizeUnit(item.unit);
        if (item.unitOriginal) existing.unitOriginal = item.unitOriginal;
      } else data.products.push({
        id: id(), clientId: item.clientId, code, description: item.description || '',
        unit: E.normalizeUnit(item.unit || ''), unitOriginal: item.unitOriginal || ''
      });
    });
  }

  function movementSignature(row) {
    return [row.clientId, row.dateTime, row.productId, row.type, row.signedQuantity, E.normalizeUnit(row.unit), row.lot].join('|');
  }
  function movementView(host) {
    const allRows = filteredRecords(data.movements, 'date');
    const range = bounds();
    const dataPeriod = dateRange(allRows, 'date');
    const analysisRange = { from: range.from || dataPeriod.from, to: range.to || dataPeriod.to };
    const displayedFrom = range.from || dataPeriod.from || 'début non défini';
    const displayedTo = range.to || dataPeriod.to || 'fin non définie';
    const types = Array.from(new Set(allRows.map(row => row.type).filter(Boolean))).sort();
    const visible = allRows.filter(row => !movementTypeFilter ||
      ((row.flow === 'out' || row.expectedFlow === 'out') && row.type === movementTypeFilter));
    const inbound = allRows.filter(row => row.flow === 'in');
    const outbound = allRows.filter(row => row.flow === 'out');
    const review = allRows.filter(row => row.needsReview);
    const noFlow = allRows.filter(row => !row.flow && !row.needsReview);
    const validFlowCount = inbound.length + outbound.length;
    const flowDetails = [
      ['in', { title: 'Mouvements entrants', summary: `${inbound.length} / ${validFlowCount} mouvements avec sens validé`, rows: inbound }],
      ['out', { title: 'Mouvements sortants', summary: `${outbound.length} / ${validFlowCount} mouvements avec sens validé`, rows: outbound }],
      ['review', { title: 'Lignes à vérifier', summary: `${review.length} ligne(s) avec contradiction ou donnée à contrôler`, rows: review }]
    ];
    const unitSummary = new Map();
    allRows.filter(row => row.flow && !row.needsReview && row.signedQuantity != null).forEach(row => {
      const unit = E.normalizeUnit(row.unit) || 'Unité manquante';
      const key = `${unit}|${row.flow}`;
      if (!unitSummary.has(key)) unitSummary.set(key, { unit, flow: row.flow, quantity: 0, sourceUnits: new Set() });
      if (row.unitOriginal || row.unit) unitSummary.get(key).sourceUnits.add(row.unitOriginal || row.unit);
      unitSummary.get(key).quantity += row.amount;
    });
    const unitTotals = new Map();
    unitSummary.forEach(item => unitTotals.set(item.unit, (unitTotals.get(item.unit) || 0) + item.quantity));
    const unitSummaryRows = Array.from(unitSummary.values()).map(item => ({
      unit: item.unit, flow: item.flow === 'in' ? 'Entrée' : 'Sortie',
      quantity: fmt(item.quantity), share: percentText(item.quantity, unitTotals.get(item.unit)),
      sourceUnits: Array.from(item.sourceUnits).sort().join(', ')
    }));
    const byType = new Map();
    allRows.forEach(row => {
      const unit = E.normalizeUnit(row.unit) || 'Unité manquante';
      const key = `${row.type}|${unit}`;
      if (!byType.has(key)) byType.set(key, { type: row.type, unit, count: 0, inbound: 0, outbound: 0, review: 0 });
      const group = byType.get(key);
      group.count += 1;
      if (row.needsReview) group.review += row.amount;
      else if (row.flow === 'in') group.inbound += row.amount;
      else if (row.flow === 'out') group.outbound += row.amount;
    });
    const typeRows = Array.from(byType.values());
    const byArticle = new Map();
    outbound.filter(row => !row.needsReview).forEach(row => {
      const unit = E.normalizeUnit(row.unit);
      const key = `${row.clientId}|${row.productId}|${unit}`;
      if (!byArticle.has(key)) byArticle.set(key, { clientId: row.clientId, productId: row.productId, unit, quantity: 0, sourceUnits: new Set() });
      if (row.unitOriginal || row.unit) byArticle.get(key).sourceUnits.add(row.unitOriginal || row.unit);
      byArticle.get(key).quantity += row.amount;
    });
    const ranked = Array.from(byArticle.values()).sort((a, b) => b.quantity - a.quantity);
    const covered = clientId => !!analysisRange.from && !!analysisRange.to && data.imports.some(item => item.type === 'movements' && item.completeCoverage &&
      item.clients.includes(clientId) &&
      !!item.period.from && !!item.period.to &&
      item.period.from <= analysisRange.from && item.period.to >= analysisRange.to);
    const latestStock = new Map();
    data.stockSnapshots.filter(snapshot => !data.filter.clientId || snapshot.clientId === data.filter.clientId)
      .filter(snapshot => inRange(snapshot.importedAt.slice(0, 10), range))
      .forEach(snapshot => {
        const previous = latestStock.get(snapshot.clientId);
        if (!previous || previous.importedAt < snapshot.importedAt) latestStock.set(snapshot.clientId, snapshot);
      });
    const stockRows = data.stockRows.filter(row => latestStock.get(row.clientId) &&
      latestStock.get(row.clientId).importId === row.importId);
    const ctnStock = new Map();
    stockRows.filter(row => E.normalizeUnit(row.unit) === 'CTN' && latestStock.get(row.clientId) &&
      latestStock.get(row.clientId).importId === row.importId).forEach(row => {
      const key = `${row.clientId}|${row.productCode}`;
      if (!ctnStock.has(key)) ctnStock.set(key, { quantity: 0, valid: true });
      const stock = ctnStock.get(key);
      if (row.quantity == null) stock.valid = false;
      else stock.quantity += row.quantity;
    });
    const productMap = new Map();
    data.products.filter(product => !data.filter.clientId || product.clientId === data.filter.clientId)
      .forEach(product => productMap.set(`${product.clientId}|${product.code}`, product));
    stockRows.filter(row => latestStock.get(row.clientId) && latestStock.get(row.clientId).importId === row.importId)
      .forEach(row => {
        const key = `${row.clientId}|${row.productCode}`;
        if (!productMap.has(key)) productMap.set(key, { clientId: row.clientId, code: row.productCode, description: row.description, unit: E.normalizeUnit(row.unit) });
        else if (!productMap.get(key).unit && E.normalizeUnit(row.unit) === 'CTN') productMap.get(key).unit = 'CTN';
      });
    allRows.filter(row => row.productId).forEach(row => {
      const key = `${row.clientId}|${row.productId}`;
      if (!productMap.has(key)) productMap.set(key, { clientId: row.clientId, code: row.productId, description: '', unit: E.normalizeUnit(row.unit) });
      else if (!productMap.get(key).unit && E.normalizeUnit(row.unit) === 'CTN') productMap.get(key).unit = 'CTN';
    });
    const productsInScope = Array.from(productMap.values());
    const movementsByProduct = new Map();
    allRows.filter(row => row.productId).forEach(row => {
      const key = `${row.clientId}|${row.productId}`;
      if (!movementsByProduct.has(key)) movementsByProduct.set(key, []);
      movementsByProduct.get(key).push(row);
    });
    const stockByProduct = new Map();
    stockRows.forEach(row => {
      const key = `${row.clientId}|${row.productCode}`;
      if (!stockByProduct.has(key)) stockByProduct.set(key, []);
      stockByProduct.get(key).push(row);
    });
    const ctnOutbound = new Map(ranked.filter(row => row.unit === 'CTN')
      .map(row => [`${row.clientId}|${row.productId}`, row.quantity]));
    const rotationProducts = productsInScope.map(product => {
      const key = `${product.clientId}|${product.code}`;
      const sourceRows = movementsByProduct.get(key) || [];
      const stockProductRows = stockByProduct.get(key) || [];
      const isCtn = E.normalizeUnit(product.unit) === 'CTN' ||
        sourceRows.some(row => E.normalizeUnit(row.unit) === 'CTN') ||
        stockProductRows.some(row => E.normalizeUnit(row.unit) === 'CTN');
      const quantity = ctnOutbound.get(key) || 0;
      if (!isCtn) return { product, quantity, category: 'Unité CTN non établie', analyzed: false };
      const complete = covered(product.clientId);
      const category = quantity > 0
        ? E.rotationCategory(quantity, data.settings.rotation)
        : complete ? 'Sans sortie' : 'Indéterminée (couverture incomplète)';
      const stock = ctnStock.get(key);
      return {
        product, quantity, category, analyzed: true, complete,
        stockQuantity: stock && stock.valid ? stock.quantity : null
      };
    });
    const analyzedRotation = rotationProducts.filter(row => row.analyzed);
    const rotationCounts = {
      zero: analyzedRotation.filter(row => row.category === 'Sans sortie').length,
      veryLow: analyzedRotation.filter(row => row.category === 'Très faible rotation').length,
      low: analyzedRotation.filter(row => row.category === 'Faible rotation').length,
      medium: analyzedRotation.filter(row => row.category === 'Rotation moyenne').length,
      high: analyzedRotation.filter(row => row.category === 'Forte rotation').length,
      unknown: analyzedRotation.filter(row => row.category === 'Indéterminée (couverture incomplète)').length
    };
    const rotationDenominator = analyzedRotation.length;
    const rotationRows = rotationProducts.map(item => ({
      client: clientName(item.product.clientId), code: item.product.code, description: item.product.description || '',
      quantity: item.quantity, stockQuantity: item.stockQuantity,
      positiveStock: item.quantity > 0 || (item.stockQuantity != null && item.stockQuantity <= 0) ? 'Non'
        : item.stockQuantity > 0 && item.category === 'Sans sortie' ? 'Oui' : 'Indéterminé', unit: 'CTN',
      category: item.category === 'Sans sortie' ? 'Sans rotation sur la période'
        : item.category === 'Indéterminée (couverture incomplète)' ? 'Aucune sortie observée — couverture incomplète'
          : item.category
    }));
    const columns = [
      { key: 'dateTime', label: 'Date de mouvement' }, { key: 'client', label: 'Client', value: row => clientName(row.clientId) },
      { key: 'productId', label: 'Produit (ID)' }, { key: 'code', label: 'Code d’origine' },
      { key: 'signedQuantity', label: 'Quantité signée', value: row => row.signedQuantity == null ? 'Donnée manquante' : fmt(row.signedQuantity) },
      { key: 'unit', label: 'Unité normalisée', value: row => E.normalizeUnit(row.unit) },
      { key: 'unitOriginal', label: 'Unité source', value: row => row.unitOriginal || row.unit || '' },
      { key: 'typeOriginal', label: 'Type d’origine' },
      { key: 'flow', label: 'Sens retenu', value: row => row.needsReview ? `À vérifier (${row.expectedFlow === 'in' ? 'entrée attendue' : 'sortie attendue'})` : row.flow === 'in' ? 'Entrée' : row.flow === 'out' ? 'Sortie' : 'Aucun flux' },
      { key: 'lot', label: 'Lot' }, { key: 'supplier', label: 'Fournisseur' },
      { key: 'expiry', label: 'Date limite' }, { key: 'clientField', label: 'Client (source)' }
    ];
    const rotationCategories = [
      ['zero', 'Sans sortie', 'Sans rotation sur la période'],
      ['veryLow', 'Très faible rotation', 'Très faible rotation'],
      ['low', 'Faible rotation', 'Faible rotation'],
      ['medium', 'Rotation moyenne', 'Rotation moyenne'],
      ['high', 'Forte rotation', 'Forte rotation'],
      ['unknown', 'Indéterminée', 'Aucune sortie observée — couverture incomplète']
    ];
    const rotationColumns = [
      { key: 'client', label: 'Client' }, { key: 'code', label: 'Code article' },
      { key: 'description', label: 'Désignation' }, { key: 'quantity', label: 'Sorties CTN réelles', value: row => fmt(row.quantity) },
      { key: 'stockQuantity', label: 'Stock CTN', value: row => row.stockQuantity == null ? 'Stock inconnu' : fmt(row.stockQuantity) },
      { key: 'positiveStock', label: 'Stock positif sans sorties' },
      { key: 'category', label: 'Catégorie' }
    ];
    const rotationKpis = rotationCategories.map(([key, title, label]) => {
      const count = rotationCounts[key];
      return kpi(title, fmt(count), `${percentText(count, rotationDenominator)} · ${fmt(count)} / ${fmt(rotationDenominator)} références CTN`, `rotation-${key}`);
    }).join('');
    const rotationDetails = Object.fromEntries(rotationCategories.map(([key, title, label]) => [
      `rotation-${key}`,
      {
        title: `Rotation — ${title}`,
        summary: `${rotationCounts[key]} / ${rotationDenominator} références CTN analysées · période ${displayedFrom} → ${displayedTo}`,
        columns: rotationColumns, rows: rotationRows.filter(row => row.category === label)
      }
    ]));
    const movementDetails = Object.fromEntries(flowDetails.map(([key, value]) => [key, {
      title: value.title, summary: value.summary, columns, rows: value.rows
    }]));
    const rotationShareValues = rotationCategories.map(([key]) => rotationCounts[key]);
    const palette = ['#7b61d1', '#c75b87', '#e1a136', '#31a5a0', '#1f9d6b', '#8993a4'];
    const typeColumns = [
      { key: 'type', label: 'Type' }, { key: 'unit', label: 'Unité' },
      { key: 'count', label: 'Mouvements' }, { key: 'share', label: 'Part des mouvements', value: row => percentText(row.count, allRows.length) },
      { key: 'inbound', label: 'Entrées', value: row => fmt(row.inbound) },
      { key: 'outbound', label: 'Sorties', value: row => fmt(row.outbound) },
      { key: 'review', label: 'À vérifier', value: row => fmt(row.review) }
    ];
    const rotationPeriodMessage = `CTN uniquement · période ${displayedFrom} → ${displayedTo} · ${rotationDenominator} références analysées sur ${productsInScope.length} codes observés.`;
    const incompleteClients = Array.from(new Set(rotationProducts.filter(row => row.category === 'Indéterminée (couverture incomplète)').map(row => clientName(row.product.clientId))));
    host.insertAdjacentHTML('beforeend', `${pageIntro('Mouvements de produits', `Période affichée : ${displayedFrom} → ${displayedTo}. Les sorties observées restent des quantités par unité; l’absence de sortie n’est confirmée que si la couverture complète du client inclut cette période.`)}
      <div class="grid kpis">
        ${kpi('Mouvements entrants', fmt(inbound.length), `${percentText(inbound.length, validFlowCount)} · ${inbound.length} / ${validFlowCount} flux validés`, 'in')}
        ${kpi('Mouvements sortants', fmt(outbound.length), `${percentText(outbound.length, validFlowCount)} · ${outbound.length} / ${validFlowCount} flux validés`, 'out')}
        ${kpi('Lignes à vérifier', fmt(review.length), `${percentText(review.length, allRows.length)} · ${review.length} / ${allRows.length} lignes`, 'review')}
      </div>
      <div class="card" id="movementKpiDetails" hidden aria-live="polite"></div>
      <div class="grid cols2">
        <div class="card chart-card"><h3>Répartition des sens — nombre de lignes</h3><div class="chart-wrap"><canvas id="movementFlowChart"></canvas></div></div>
        <div class="card chart-card"><h3>Références par catégorie de rotation — ${rotationDenominator} analysées</h3><div class="chart-wrap"><canvas id="rotationShareChart"></canvas></div></div>
      </div>
      <div class="card"><h3>Importer les mouvements XLS/XLSX</h3>${fileInput('movementFile')}<label>Client de secours si Propriétaire est absent <select id="movementFallback">${clientOptions(data.filter.clientId)}</select></label><div class="tbl-tools"><label>Période couverte du fichier ${window.FrenchDateField.render('movementCoverageFrom', '', true)}</label><label>au ${window.FrenchDateField.render('movementCoverageTo', '', true)}</label><label><input id="movementFullCoverage" type="checkbox"> Fichier complet pour cette période</label></div><p class="muted small">Dans les fichiers échantillons fournis, les 30 identifiants « Produit » des mouvements se retrouvent dans la colonne « Produit » du stock. « Code » reste conservé séparément.</p></div>
      <div class="card"><h3>Filtres et export</h3><label>Types de sortie <select id="movementTypeFilter"><option value="">Tous les types</option>${types.filter(type => outbound.some(row => row.type === type)).map(type => `<option${movementTypeFilter === type ? ' selected' : ''}>${esc(type)}</option>`).join('')}</select></label> ${exportButton('movementExport')}</div>
      <div class="grid kpis">${rotationKpis}</div>
      <div class="card" id="rotationKpiDetails" hidden aria-live="polite"></div>
      <p class="muted small">${esc(rotationPeriodMessage)} ${rotationDenominator ? `Couverture complète validée pour : ${Array.from(new Set(rotationProducts.filter(row => row.complete).map(row => clientName(row.product.clientId)))).join(', ') || 'aucun client'}.` : ''} ${incompleteClients.length ? `Sorties absentes non confirmées pour : ${incompleteClients.join(', ')}.` : ''} ${productsInScope.length > rotationDenominator ? `${productsInScope.length - rotationDenominator} articles sans unité CTN établie ne sont pas comparés.` : ''}</p>
      <div class="card"><h3>Entrées et sorties par unité — CT et CTN regroupés, autres unités séparées</h3>${tableMarkup([{ key: 'unit', label: 'Unité normalisée' }, { key: 'sourceUnits', label: 'Unités source' }, { key: 'flow', label: 'Sens' }, { key: 'quantity', label: 'Quantité' }, { key: 'share', label: 'Part de cette unité' }], unitSummaryRows)}</div>
      <div class="card"><h3>Nombre et quantités par type (chaque ligne reste dans son unité)</h3>${tableMarkup(typeColumns, typeRows)}</div>
      <div class="card"><h3>Articles ayant le plus de sorties</h3>${tableMarkup([{ key: 'client', label: 'Client' }, { key: 'productId', label: 'Produit' }, { key: 'quantity', label: 'Quantité sortie' }, { key: 'unit', label: 'Unité normalisée' }, { key: 'sourceUnits', label: 'Unités source', value: row => Array.from(row.sourceUnits).sort().join(', ') }], ranked.slice(0, 100).map(row => Object.assign({}, row, { client: clientName(row.clientId), quantity: fmt(row.quantity) })))}</div>
      <div class="card"><h3>Rotation CTN — période sélectionnée</h3><div class="tbl-tools">${[['veryLow', 'Très faible (≤)'], ['low', 'Faible (≤)'], ['medium', 'Moyenne (≤)']].map(([key, label]) => `<label>${label} <input data-rotation="${key}" type="number" min="0" value="${esc(data.settings.rotation[key])}"></label>`).join('')}</div>
        <p>0 : sans sortie · 1–${esc(data.settings.rotation.veryLow)} : très faible · ${esc(data.settings.rotation.veryLow + 1)}–${esc(data.settings.rotation.low)} : faible · ${esc(data.settings.rotation.low + 1)}–${esc(data.settings.rotation.medium)} : moyenne · &gt; ${esc(data.settings.rotation.medium)} : forte. ${esc(rotationPeriodMessage)}</p>
        ${tableMarkup(rotationColumns, rotationRows)}</div>
      ${review.length ? `<div class="card"><h3>À vérifier — signe contradictoire avec le type</h3>${tableMarkup(columns, review)}</div>` : ''}
      <div class="card"><h3>Détail des mouvements</h3>${tableMarkup(columns, visible)}</div>`);
    mountDoughnutChart('movementFlowChart', ['Entrées', 'Sorties', 'À vérifier', 'Aucun flux'],
      [inbound.length, outbound.length, review.length, noFlow.length], ['#1f9d6b', '#2f7dd1', '#d94b4b', '#8993a4']);
    mountDoughnutChart('rotationShareChart', rotationCategories.map(([, label]) => label), rotationShareValues, palette);
    bindKpiDetails(host, movementDetails, 'movementKpiDetails');
    bindKpiDetails(host, rotationDetails, 'rotationKpiDetails');
    window.FrenchDateField.bind(host, 'movementCoverageFrom', null, true);
    window.FrenchDateField.bind(host, 'movementCoverageTo', null, true);
    host.querySelector('#movementTypeFilter').onchange = event => { movementTypeFilter = event.target.value; render(activePage, host); };
    host.querySelector('#movementExport').onclick = () => sheetExport('mouvements-filtrees.xlsx', columns, visible);
    host.querySelectorAll('[data-rotation]').forEach(input => input.onchange = async () => {
      const value = E.parseNumber(input.value);
      if (value == null || value < 0) { input.value = data.settings.rotation[input.dataset.rotation]; return; }
      const candidate = Object.assign({}, data.settings.rotation, { [input.dataset.rotation]: value });
      if (candidate.veryLow > candidate.low || candidate.low > candidate.medium) {
        input.value = data.settings.rotation[input.dataset.rotation];
        host.insertAdjacentHTML('afterbegin', '<div class="note bad">Les seuils doivent rester croissants : très faible ≤ faible ≤ moyenne.</div>');
        return;
      }
      data.settings.rotation[input.dataset.rotation] = value;
      await persist();
      render(activePage, host);
    });
    loadInput(host, 'movementFile', async (file, book, preview) => {
      const hash = await digest(file);
      if (duplicateFile(hash, 'movements')) throw new Error('Ce fichier exact a déjà été importé.');
      const col = {
        product: headerIndex(book.headers, ['Produit']),
        code: headerIndex(book.headers, ['Code']),
        client: headerIndex(book.headers, ['Client']),
        supplier: headerIndex(book.headers, ['Fournisseur']),
        lot: headerIndex(book.headers, ['Lot']),
        expiry: headerIndex(book.headers, ['Date limite consom']),
        quantity: headerIndex(book.headers, ['quantity', 'Quantité']),
        unit: headerIndex(book.headers, ['Unité de mesure', 'Unité']),
        type: headerIndex(book.headers, ['Type de mouvement']),
        date: headerIndex(book.headers, ['Date de mouvement']),
        owner: headerIndex(book.headers, ['Propriétaire'])
      };
      const required = ['product', 'quantity', 'unit', 'type', 'date'];
      const missing = required.filter(key => col[key] < 0);
      if (missing.length) throw new Error(`Colonnes requises absentes : ${missing.join(', ')}.`);
      const parsedPreview = book.rows.map((row, index) => {
        const owner = col.owner < 0 ? '' : String(row[col.owner] == null ? '' : row[col.owner]).trim();
        const ownerId = owner ? ((data.clients.find(client => norm(client.name) === norm(owner)) || {}).id || '') : host.querySelector('#movementFallback').value;
        const classification = E.classifyMovement(row[col.type], row[col.quantity]);
        return {
          id: `${file.name}:${index + 2}`, clientId: ownerId,
          owner,
          productId: workbookCode(book, row, index, col.product), code: col.code < 0 ? '' : workbookCode(book, row, index, col.code),
          quantity: classification.quantity, amount: classification.amount,
          signedQuantity: classification.quantity,
          unitOriginal: String(row[col.unit] == null ? '' : row[col.unit]).trim(),
          unit: E.normalizeUnit(row[col.unit]),
          typeOriginal: classification.originalType, type: classification.type, flow: classification.flow,
          expectedFlow: classification.expectedFlow, needsReview: classification.needsReview,
          signFlow: classification.signFlow,
          dateTime: String(row[col.date] == null ? '' : row[col.date]).trim(),
          date: E.parseDate(row[col.date]), lot: col.lot < 0 ? '' : String(row[col.lot] == null ? '' : row[col.lot]).trim(),
          supplier: col.supplier < 0 ? '' : E.cleanCode(row[col.supplier]),
          clientField: col.client < 0 ? '' : String(row[col.client] == null ? '' : row[col.client]).trim(),
          expiry: col.expiry < 0 ? '' : String(row[col.expiry] == null ? '' : row[col.expiry]).trim(),
          source: Object.fromEntries(book.headers.map((header, index) => [header, row[index] == null ? '' : row[index]])),
          importId: ''
        };
      });
      const probableDuplicates = new Set(data.movements.map(movementSignature));
      const duplicateCount = parsedPreview.filter(row => probableDuplicates.has(movementSignature(row))).length;
      preview.innerHTML = `<h3>Vérifier les colonnes — ${esc(book.sheet)}</h3>${previewRows(book.headers, book.rows)}
        <p>${parsedPreview.length} mouvements · ${parsedPreview.filter(row => row.needsReview).length} sens/type à vérifier · ${duplicateCount} lignes similaires à des imports antérieurs (aucune ligne ne sera supprimée).</p>
        ${parsedPreview.some(row => !row.clientId) ? `<div class="note info">Choisissez un client de secours avant l’import pour les lignes sans Propriétaire.</div>` : ''}
        <button class="primary" id="movementConfirm">Confirmer l’import des mouvements</button>`;
      submitImport(preview, preview.querySelector('#movementConfirm'), async () => {
        const fallback = host.querySelector('#movementFallback').value;
        parsedPreview.forEach((row, index) => {
          if (row.owner) row.clientId = ensureClient(row.owner);
          else if (!row.clientId) row.clientId = fallback;
          if (!row.clientId) throw new Error(`Propriétaire absent ligne ${index + 2} : sélectionnez un client de secours.`);
          row.client = clientName(row.clientId);
        });
        const minDate = window.FrenchDateField.getISO(host, 'movementCoverageFrom');
        const maxDate = window.FrenchDateField.getISO(host, 'movementCoverageTo');
        const range = dateRange(parsedPreview, 'date');
        const coverage = { from: minDate || range.from, to: maxDate || range.to };
        const item = metadata('movements', file, hash, parsedPreview, parsedPreview.map(row => row.clientId), coverage, {
          sheet: book.sheet, completeCoverage: host.querySelector('#movementFullCoverage').checked,
          duplicateCandidates: duplicateCount, reviewRows: parsedPreview.filter(row => row.needsReview).length
        });
        parsedPreview.forEach(row => { row.importId = item.id; });
        data.movements.push(...parsedPreview);
        importHistory(item);
      });
    });
  }

  function overview(host) {
    const operations = filteredOperations(data.operations);
    const rec = E.uniqueOperations(operations.filter(row => row.kind === 'REC'));
    const exp = E.uniqueOperations(operations.filter(row => row.kind === 'EXP'));
    const allOps = rec.concat(exp);
    const totalOps = allOps.length;
    const reworkedTotal = rec.reduce((sum, operation) => sum + (operation.validReworkedQty ? operation.reworkedQty : 0), 0);
    const reworkedMissing = rec.filter(operation => operation.validReworkedQty === 0).length;
    const receivedTotal = rec.reduce((sum, operation) => sum + (operation.validQty ? operation.qty : 0), 0);
    const receivedMissing = rec.filter(operation => operation.validQty === 0).length;
    const reworkedRate = reworkedMissing === 0 && receivedMissing === 0 && receivedTotal > 0
      ? E.percentage(reworkedTotal, receivedTotal) : null;
    const movements = filteredRecords(data.movements);
    const exits = movements.filter(row => row.flow === 'out' && !row.needsReview);
    const inbound = movements.filter(row => row.flow === 'in' && !row.needsReview);
    const latestStockImports = data.stockSnapshots.filter(snapshot => !data.filter.clientId || snapshot.clientId === data.filter.clientId);
    const clientTitle = data.filter.clientId ? clientName(data.filter.clientId) : 'Tous les clients';
    const comparison = rec.length > exp.length ? 'Réception dominante' : exp.length > rec.length ? 'Expédition dominante' : 'Activité équilibrée';
    const opColumns = [
      { key: 'kind', label: 'Opération' }, { key: 'number', label: 'N° opération' },
      { key: 'date', label: 'Date' }, { key: 'client', label: 'Client', value: row => clientName(row.clientId) },
      { key: 'shift', label: 'Shift', value: row => row.shift || 'Non renseigné' },
      { key: 'startTime', label: 'Début', value: row => row.startTime || 'Donnée manquante' },
      { key: 'endTime', label: 'Fin', value: row => row.endTime || 'Donnée manquante' },
      { key: 'durationMinutes', label: 'Durée (min)', value: row => row.durationMinutes == null ? 'Donnée manquante' : fmt(row.durationMinutes) }
    ];
    const movementColumns = [
      { key: 'dateTime', label: 'Date' }, { key: 'client', label: 'Client', value: row => clientName(row.clientId) },
      { key: 'productId', label: 'Produit (ID)' }, { key: 'signedQuantity', label: 'Quantité signée' },
      { key: 'unit', label: 'Unité' }, { key: 'typeOriginal', label: 'Type d’origine' }
    ];
    const details = {
      'overview-rec': { title: 'Réceptions distinctes', summary: `${rec.length} / ${totalOps} opérations`, columns: opColumns, rows: rec },
      'overview-exp': { title: 'Expéditions distinctes', summary: `${exp.length} / ${totalOps} opérations`, columns: opColumns, rows: exp },
      'overview-reworked': { title: 'Palettes refaites en réception', summary: `${fmt(reworkedTotal)} palette(s) · taux ${reworkedRate == null ? 'N/A' : `${fmt(reworkedRate)} %`}`, columns: opColumns.concat([
        { key: 'qty', label: 'Palettes réceptionnées', value: row => row.validQty ? fmt(row.qty) : 'Donnée manquante' },
        { key: 'reworkedQty', label: 'Palettes refaites', value: row => row.validReworkedQty ? fmt(row.reworkedQty) : 'Donnée manquante' }
      ]), rows: rec },
      'overview-movements': { title: 'Mouvements filtrés', summary: `${movements.length} lignes de mouvement`, columns: movementColumns, rows: movements },
      'overview-exits': { title: 'Sorties validées', summary: `${exits.length} / ${inbound.length + exits.length} flux validés`, columns: movementColumns, rows: exits }
    };
    const daily = trendBuckets(allOps, 'day');
    host.insertAdjacentHTML('beforeend', `${pageIntro('Vue globale', `${clientTitle} · ${bounds().from || 'toute date'} → ${bounds().to || 'toute date'}. Les articles et mouvements sont rattachés par client.`)}
      <div class="grid kpis">
        ${kpi('Réceptions distinctes', fmt(rec.length), `${percentText(rec.length, totalOps)} · ${rec.length} / ${totalOps} opérations`, 'overview-rec')}
        ${kpi('Expéditions distinctes', fmt(exp.length), `${percentText(exp.length, totalOps)} · ${exp.length} / ${totalOps} opérations`, 'overview-exp')}
        ${kpi('Palettes refaites en réception', fmt(reworkedTotal), reworkedRate == null ? `${reworkedMissing + receivedMissing} donnée(s) manquante(s); taux N/A` : `${fmt(reworkedRate)} % · ${fmt(reworkedTotal)} / ${fmt(receivedTotal)} palettes réceptionnées`, 'overview-reworked')}
        ${kpi('Activité dominante', comparison, `${fmt(Math.max(rec.length, exp.length))} / ${fmt(totalOps)} opérations`)}
        ${kpi('Mouvements', fmt(movements.length), `${movements.length} lignes filtrées`, 'overview-movements')}
        ${kpi('Sorties validées', fmt(exits.length), `${percentText(exits.length, inbound.length + exits.length)} · ${exits.length} / ${inbound.length + exits.length} flux validés`, 'overview-exits')}
        ${kpi('Extractions stock', fmt(latestStockImports.length), `${latestStockImports.length} extractions pour le périmètre`)}
      </div>
      <div class="card" id="overviewKpiDetails" hidden aria-live="polite"></div>
      <div class="grid cols2">
        <div class="card chart-card"><h3>Part des réceptions et expéditions</h3><div class="chart-wrap"><canvas id="overviewOperationChart"></canvas></div></div>
        <div class="card chart-card"><h3>Évolution quotidienne des opérations</h3><div class="chart-wrap"><canvas id="overviewTrendChart"></canvas></div></div>
      </div>
      <div class="grid cols2"><div class="card"><h3>Accès rapide</h3><p><a href="#logi-operations">Réception et expédition</a></p><p><a href="#logi-stock">Stock et ruptures</a></p><p><a href="#logi-movements">Mouvements et rotation</a></p><p><a href="#logi-clients">Clients et référentiel articles</a></p><p><a href="#logi-history">Historique des imports</a></p></div>
        <div class="card"><h3>Détails des indicateurs</h3><p>Réceptions : une opération par date/client/numéro de bon.</p><p>Expéditions : une opération par date/client/numéro de bon.</p><p>Les durées manquantes sont affichées, sans estimation.</p><p>CT et CTN sont regroupés en CTN; PIE et les autres unités restent séparées.</p></div></div>`);
    mountDoughnutChart('overviewOperationChart', ['Réceptions', 'Expéditions'], [rec.length, exp.length], ['#1f9d6b', '#2f7dd1']);
    mountLineChart('overviewTrendChart', daily.labels, daily.datasets);
    bindKpiDetails(host, details, 'overviewKpiDetails');
  }

  function clientsView(host) {
    const products = data.products.filter(item => !data.filter.clientId || item.clientId === data.filter.clientId);
    const columns = [
      { key: 'client', label: 'Client', value: item => clientName(item.clientId) },
      { key: 'code', label: 'Code article' }, { key: 'description', label: 'Désignation' },
      { key: 'unit', label: 'Unité normalisée', value: item => E.normalizeUnit(item.unit) },
      { key: 'unitOriginal', label: 'Unité source', value: item => item.unitOriginal || item.unit || '' }
    ];
    host.insertAdjacentHTML('beforeend', `${pageIntro('Gestion des clients et référentiel articles', 'Les codes articles sont uniques à l’intérieur de chaque client. Créez ici un client ou un article sans modifier le code source.')}
      <div class="grid cols2"><div class="card"><h3>Ajouter un client</h3><form id="addClient"><label class="f">Nom du client <input id="newClientName" required></label><button class="primary">Ajouter le client</button><p id="clientMessage" role="status"></p></form></div>
        <div class="card"><h3>Ajouter un article</h3><form id="addProduct"><label class="f">Client <select id="productClient" required>${clientOptions(data.filter.clientId)}</select></label><label class="f">Code article <input id="productCode" required></label><label class="f">Désignation <input id="productDescription"></label><label class="f">Unité <input id="productUnit" placeholder="CTN, CT, PIE…"></label><button class="primary">Ajouter l’article</button><p id="productMessage" role="status"></p></form></div></div>
      <div class="card"><h3>Importer un référentiel depuis Excel</h3>${fileInput('clientProductsFile')}<p class="muted small">Colonnes exigées : code article (ou Produit), désignation et client/propriétaire. Les articles absents du stock sont conservés.</p></div>
      <div class="card"><h3>Clients enregistrés</h3>${tableMarkup([{ key: 'name', label: 'Client' }, { key: 'count', label: 'Articles référencés' }], data.clients.map(client => ({ name: client.name, count: data.products.filter(product => product.clientId === client.id).length })))}</div>
      <div class="card"><h3>Référentiel articles</h3>${exportButton('productsExport')} ${tableMarkup(columns, products)}</div>`);
    host.querySelector('#addClient').onsubmit = async event => {
      event.preventDefault();
      const name = host.querySelector('#newClientName').value.trim();
      if (!name) return;
      if (data.clients.some(client => norm(client.name) === norm(name))) {
        host.querySelector('#clientMessage').textContent = 'Ce client existe déjà.';
        return;
      }
      data.clients.push({ id: id(), name });
      await persist();
      render(activePage, host);
    };
    host.querySelector('#addProduct').onsubmit = async event => {
      event.preventDefault();
      const code = E.cleanCode(host.querySelector('#productCode').value);
      const clientId = host.querySelector('#productClient').value;
      const existing = data.products.find(product => product.clientId === clientId && product.code === code);
      if (existing) {
        host.querySelector('#productMessage').textContent = 'Cet article existe déjà pour ce client.';
        return;
      }
      const unitOriginal = host.querySelector('#productUnit').value.trim();
      data.products.push({
        id: id(), clientId, code, description: host.querySelector('#productDescription').value.trim(),
        unit: E.normalizeUnit(unitOriginal), unitOriginal
      });
      await persist();
      render(activePage, host);
    };
    host.querySelector('#productsExport').onclick = () => sheetExport('referentiel-articles.xlsx', columns, products);
    loadInput(host, 'clientProductsFile', async (file, book, preview) => {
      const hash = await digest(file);
      if (duplicateFile(hash, 'product-reference')) throw new Error('Ce fichier exact a déjà été importé.');
      const codeIndex = headerIndex(book.headers, ['Code article', 'Code produit', 'Produit', 'Code']);
      const descIndex = headerIndex(book.headers, ['Désignation', 'Description', 'Libellé']);
      const unitIndex = headerIndex(book.headers, ['Unité', 'Unité de mesure', 'uom']);
      const clientIndex = headerIndex(book.headers, ['Client', 'Propriétaire']);
      if (codeIndex < 0 || descIndex < 0 || clientIndex < 0) throw new Error('Vérifiez les colonnes Code/Produit, Désignation et Client/Propriétaire.');
      preview.innerHTML = `${previewRows(book.headers, book.rows)}<button id="clientProductsConfirm" class="primary">Confirmer l’import du référentiel</button>`;
      submitImport(preview, preview.querySelector('#clientProductsConfirm'), async () => {
        const records = book.rows.map((row, index) => ({
          clientId: clientFromRow(row[clientIndex], ''),
          code: workbookCode(book, row, index, codeIndex),
          description: String(row[descIndex] == null ? '' : row[descIndex]).trim(),
          unitOriginal: unitIndex < 0 ? '' : String(row[unitIndex] == null ? '' : row[unitIndex]).trim(),
          unit: E.normalizeUnit(unitIndex < 0 ? '' : row[unitIndex])
        })).filter(row => row.clientId && row.code);
        upsertProducts(records);
        importHistory(metadata('product-reference', file, hash, records, records.map(row => row.clientId), { from: '', to: '' }, { sheet: book.sheet }));
      });
    });
  }

  function historyView(host) {
    const imports = data.imports.filter(item => !data.filter.clientId || item.clients.includes(data.filter.clientId));
    const columns = [
      { key: 'importedAt', label: 'Importé le', value: item => new Date(item.importedAt).toLocaleString('fr-FR') },
      { key: 'type', label: 'Type', value: item => item.type === 'operations-handover' ? 'Réceptions + expéditions'
        : item.type === 'operations-REC' ? 'REC historique (lecture seule)'
          : item.type === 'operations-EXP' ? 'EXP historique (lecture seule)' : item.type },
      { key: 'name', label: 'Fichier' },
      { key: 'clients', label: 'Clients', value: item => item.clients.map(clientName).join(', ') || 'Non attribué' },
      { key: 'period', label: 'Période couverte', value: item => item.period.from || item.period.to ? `${item.period.from || '—'} → ${item.period.to || '—'}` : 'Non définie' },
      { key: 'rows', label: 'Lignes importées', value: item => item.rows },
      { key: 'result', label: 'Résultat', value: item => item.type === 'operations-handover'
        ? `${item.sheetRows ? item.sheetRows.REC : 0} REC + ${item.sheetRows ? item.sheetRows.EXP : 0} EXP candidates · ${item.duplicateOperations || 0} opération(s) existante(s) actualisée(s)`
        : item.type === 'movements' ? `${item.duplicateCandidates || 0} ligne(s) similaire(s) signalée(s)`
          : item.type === 'stock' ? `${item.completeness || 'Couverture non définie'} · ${item.stockStatus || 'Importé'}${item.stockError ? ` · ${item.stockError}` : ''}` : '—' },
      {
        key: 'completeness', label: 'Complétude',
        value: item => {
          if (item.type === 'stock') return item.completeness;
          if (item.type === 'movements') return item.completeCoverage ? 'Période complète déclarée' : 'Partielle/non déclarée';
          return '—';
        }
      }
    ];
    host.insertAdjacentHTML('beforeend', `${pageIntro('Historique des imports', 'Fichiers, dates, clients, périodes et résultats conservés dans votre espace Supabase.')}
      <div class="grid kpis">${kpi('Imports', fmt(imports.length))}${kpi('Articles référencés', fmt(data.products.length))}${kpi('Réceptions/expéditions', fmt(data.operations.length))}${kpi('Mouvements conservés', fmt(data.movements.length))}</div>
      <div class="card">${exportButton('historyExport')} ${tableMarkup(columns, imports)}</div>`);
    host.querySelector('#historyExport').onclick = () => sheetExport('historique-imports.xlsx', columns, imports);
  }

  function readOnlyView(page, host) {
    const sections = {
      overview: [['Clients', data.clients], ['Imports', data.imports], ['Paramètres', [data.settings]]],
      operations: [['Réceptions et expéditions', data.operations]],
      stock: [['Lignes de stock', data.stockRows], ['Snapshots', data.stockSnapshots], ['Résultats', data.stockResults]],
      movements: [['Mouvements', data.movements]],
      clients: [['Clients', data.clients], ['Articles', data.products]],
      history: [['Historique des imports', data.imports]]
    };
    (sections[page] || []).forEach(([title, rows]) => {
      const fields = Array.from(new Set(rows.flatMap(row => Object.keys(row))));
      const columns = fields.map(field => ({
        key: field, label: field,
        value: row => row[field] != null && typeof row[field] === 'object' ? JSON.stringify(row[field]) : row[field]
      }));
      host.insertAdjacentHTML('beforeend', `<div class="card"><h3>${esc(title)}</h3>${tableMarkup(columns, rows)}</div>`);
    });
  }

  function render(page, host) {
    activePage = page;
    pendingTables.clear();
    destroyCharts();
    if (workspace.owners) {
      host.innerHTML = `<label class="f">Propriétaire de l’espace logistique
        <select id="logisticsOwner">${workspace.owners.map(owner =>
          `<option value="${esc(owner.id)}"${owner.id === workspace.ownerId ? ' selected' : ''}>${esc(owner.full_name || owner.email || owner.id)}${owner.email && owner.full_name ? ` · ${esc(owner.email)}` : ''}${owner.id === workspace.userId ? ' (vous)' : ''} · ${esc(owner.id)}</option>`).join('')}</select></label>`;
      host.querySelector('#logisticsOwner').onchange = event => {
        try {
          sessionStorage.setItem(`logistics-owner:${workspace.userId}`, event.target.value);
          location.reload();
        } catch (error) {
          event.target.value = workspace.ownerId;
          host.insertAdjacentHTML('afterbegin', '<div class="note bad" role="alert">Impossible de changer de propriétaire dans ce navigateur.</div>');
        }
      };
    } else host.innerHTML = '';
    if (workspace.ownerId !== workspace.userId) {
      host.insertAdjacentHTML('beforeend', '<div class="note info">Espace d’un autre propriétaire · lecture seule. Les données affichées ne peuvent pas être modifiées.</div>');
      readOnlyView(page, host);
      bindInteractiveTables(host);
      return;
    }
    host.insertAdjacentHTML('beforeend', `<div class="note info">Espace logistique Supabase associé à votre compte.</div>${filterMarkup()}`);
    attachCommonFilters(host);
    if (page === 'overview') overview(host);
    else if (page === 'operations') operationDashboard(host);
    else if (page === 'stock') stockView(host);
    else if (page === 'movements') movementView(host);
    else if (page === 'clients') clientsView(host);
    else if (page === 'history') historyView(host);
    else host.insertAdjacentHTML('beforeend', '<div class="card">Page logistique inconnue.</div>');
    bindInteractiveTables(host);
  }

  async function reload() {
    if (!store) throw new Error('Le stockage logistique n’est pas initialisé.');
    const saved = await store.load();
    let savedFilter = {};
    try { savedFilter = JSON.parse(sessionStorage.getItem(filterKey) || '{}'); }
    catch (error) { console.warn('Lecture des filtres logistiques impossible :', error); }
    data = Object.assign(defaults(), saved, {
      settings: Object.assign(defaults().settings, saved.settings || {}, {
        rotation: Object.assign(defaults().settings.rotation, saved.settings && saved.settings.rotation || {})
      }),
      filter: Object.assign(defaults().filter, savedFilter)
    });
    clearFilterCaches();
  }

  const logisticsApi = { init, render, reload, destroy: destroyCharts, engine: E };
  window.LogisticsExperimental = logisticsApi;
  window.LogisticsUI = logisticsApi;
})();
