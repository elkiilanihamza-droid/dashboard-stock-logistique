(function (root) {
  'use strict';

  const PAGE_SIZE = 500;
  const key = (...parts) => JSON.stringify(parts);
  const clone = value => JSON.parse(JSON.stringify(value));
  const need = (result, label) => {
    if (result.error) throw new Error(`${label} : ${result.error.message}`);
    return result.data;
  };
  const tuple = (record, fields) => key(...fields.map(field => record[field]));
  const groups = {
    clients: ['client_id'],
    articles: ['client_id', 'article_code'],
    imports: ['import_id'],
    rows: ['import_id', 'row_type', 'row_id'],
    snapshots: ['import_id', 'client_id'],
    results: ['import_id', 'client_id'],
    result_rows: ['import_id', 'client_id', 'article_code']
  };

  function recordsFor(state) {
    const records = Object.fromEntries(Object.keys(groups).map(name => [name, []]));
    (state.clients || []).forEach(item => records.clients.push({
      client_id: item.id, name: item.name, payload: item
    }));
    (state.products || []).forEach(item => records.articles.push({
      client_id: item.clientId, article_code: item.code, payload: item
    }));
    (state.imports || []).forEach(item => records.imports.push({
      import_id: item.id, import_type: item.type, file_hash: item.hash,
      imported_at: item.importedAt, payload: item
    }));
    [['operations', 'operation'], ['stockRows', 'stock'], ['movements', 'movement']]
      .forEach(([name, rowType]) => (state[name] || []).forEach(item => records.rows.push({
        import_id: item.importId, row_type: rowType, row_id: item.id,
        client_id: item.clientId, event_date: item.date || null, payload: item
      })));
    (state.stockSnapshots || []).forEach(item => records.snapshots.push({
      import_id: item.importId, client_id: item.clientId, payload: item
    }));
    (state.stockResults || []).forEach(item => {
      const { rows, ...summary } = item;
      records.results.push({ import_id: item.importId, client_id: item.clientId, payload: summary });
      (rows || []).forEach(row => records.result_rows.push({
        import_id: item.importId, client_id: item.clientId, article_code: row.code, payload: row
      }));
    });
    return records;
  }

  function indexRecords(records) {
    const indexed = {};
    for (const [name, fields] of Object.entries(groups)) {
      indexed[name] = new Map();
      for (const record of records[name]) {
        if (fields.some(field => record[field] == null || String(record[field]).trim() === '')) {
          throw new Error(`Identifiant manquant dans ${name}.`);
        }
        const id = tuple(record, fields);
        if (indexed[name].has(id)) throw new Error(`Identifiant en double dans ${name} : ${id}`);
        indexed[name].set(id, { value: record, serialized: JSON.stringify(record) });
      }
    }
    return indexed;
  }

  function makePatch(previous, next, settings, previousSettings) {
    const patch = {};
    const deletable = new Set(['rows', 'snapshots', 'results', 'result_rows']);
    for (const [name, fields] of Object.entries(groups)) {
      patch[name] = [];
      for (const [id, entry] of next[name]) {
        const old = previous[name].get(id);
        if (!old || old.serialized !== entry.serialized) patch[name].push(entry.value);
      }
      const deleted = [];
      for (const [id, entry] of previous[name]) {
        if (next[name].has(id)) continue;
        if (!deletable.has(name)) throw new Error(`La suppression de ${name} n'est pas prise en charge.`);
        deleted.push(Object.fromEntries(fields.map(field => [field, entry.value[field]])));
      }
      if (deletable.has(name)) patch[`delete_${name}`] = deleted;
    }
    if (JSON.stringify(settings) !== previousSettings) patch.settings = settings;
    return patch;
  }

  function create(client, ownerId, options) {
    if (!client || !ownerId) throw new Error('Une session Supabase est nécessaire pour les données logistiques.');
    const readOnly = !!(options && options.readOnly);
    let revision = 0, baseline = null, savedSettings = '{}', blocked = false;
    let queue = Promise.resolve();

    async function readRevision() {
      const result = await client.from('logistics_workspace_settings')
        .select('revision,settings').eq('owner_id', ownerId).maybeSingle();
      const row = need(result, 'Lecture des paramètres logistiques');
      return row || { revision: 0, settings: {} };
    }
    async function readAll(name, fields) {
      const rows = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        let query = client.from(`logistics_workspace_${name}`).select('*').eq('owner_id', ownerId);
        fields.forEach(field => { query = query.order(field, { ascending: true }); });
        const batch = need(await query.range(from, from + PAGE_SIZE - 1), `Lecture ${name}`);
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) return rows;
      }
    }
    async function load() {
      for (let attempt = 0; attempt < 2; attempt++) {
        const start = await readRevision();
        const names = Object.keys(groups);
        const batches = await Promise.all(names.map(name => readAll(name, groups[name])));
        const end = await readRevision();
        if (start.revision !== end.revision) continue;
        const rows = Object.fromEntries(names.map((name, index) => [name, batches[index]]));
        const state = {
          clients: rows.clients.map(row => row.payload),
          products: rows.articles.map(row => row.payload),
          imports: rows.imports.map(row => row.payload),
          operations: [], stockRows: [], movements: [],
          stockSnapshots: rows.snapshots.map(row => row.payload),
          stockResults: rows.results.map(row => Object.assign({}, row.payload, { rows: [] })),
          settings: end.settings || {}
        };
        const rowNames = { operation: 'operations', stock: 'stockRows', movement: 'movements' };
        rows.rows.forEach(row => {
          if (!rowNames[row.row_type]) throw new Error(`Type de ligne inconnu : ${row.row_type}`);
          state[rowNames[row.row_type]].push(row.payload);
        });
        const results = new Map(state.stockResults.map(result => [key(result.importId, result.clientId), result]));
        rows.result_rows.forEach(row => {
          const result = results.get(key(row.import_id, row.client_id));
          if (!result) throw new Error('Un détail de résultat ne possède pas de calcul associé.');
          result.rows.push(row.payload);
        });
        baseline = indexRecords(recordsFor(state));
        savedSettings = JSON.stringify(state.settings);
        revision = Number(end.revision);
        blocked = false;
        return state;
      }
      throw new Error('Les données ont changé pendant leur lecture. Réessayez.');
    }
    async function commit(snapshot) {
      if (!baseline || blocked) throw new Error('Rechargez la page avant de modifier les données logistiques.');
      const next = indexRecords(recordsFor(snapshot));
      const patch = makePatch(baseline, next, snapshot.settings || {}, savedSettings);
      const changed = Object.entries(patch).some(([name, value]) => name === 'settings' || value.length);
      if (!changed) return;
      const result = await client.rpc('logistics_workspace_save', { expected_revision: revision, patch });
      if (result.error) {
        blocked = true;
        throw new Error(`Enregistrement logistique : ${result.error.message}. Rechargez la page avant de réessayer.`);
      }
      if (!Number.isSafeInteger(Number(result.data)) || Number(result.data) !== revision + 1) {
        blocked = true;
        throw new Error('Révision de sauvegarde inattendue. Rechargez la page avant de réessayer.');
      }
      revision = Number(result.data);
      baseline = next;
      savedSettings = JSON.stringify(snapshot.settings || {});
    }
    function save(state) {
      if (readOnly) return Promise.reject(new Error('Cet espace logistique est en lecture seule.'));
      const snapshot = clone(state);
      const result = queue.then(() => commit(snapshot));
      queue = result.catch(() => { blocked = true; });
      return result;
    }
    return { load, save };
  }

  root.LogisticsSupabaseStore = { create };
})(typeof window !== 'undefined' ? window : globalThis);
