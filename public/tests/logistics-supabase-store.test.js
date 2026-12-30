(async function () {
  'use strict';
  const output = document.getElementById('results');
  const results = [];
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const test = async (name, action) => {
    try { await action(); results.push(`PASS ${name}`); }
    catch (error) { results.push(`FAIL ${name}: ${error.message}`); }
  };
  function fakeClient(initial) {
    const tables = initial || {};
    let revision = 0, fail = false, calls = [];
    return {
      calls,
      failNext() { fail = true; },
      from(table) {
        let owner = '';
        return {
          select() { return this; },
          eq(field, value) { assert(field === 'owner_id', 'Filtre propriétaire absent'); owner = value; return this; },
          order() { return this; },
          async maybeSingle() { return { data: revision ? { revision, settings: {} } : null, error: null }; },
          async range(from, to) {
            return { data: (tables[table] || []).filter(row => row.owner_id === owner).slice(from, to + 1), error: null };
          }
        };
      },
      async rpc(name, args) {
        calls.push({ name, args });
        if (fail) { fail = false; return { data: null, error: { message: 'conflit simulé' } }; }
        assert(args.expected_revision === revision, 'Révision inattendue');
        revision += 1;
        return { data: revision, error: null };
      }
    };
  }
  const clientRow = (owner, id, name) => ({ owner_id: owner, client_id: id, name, payload: { id, name } });

  await test('lecture paginée et isolation par propriétaire', async () => {
    const clients = Array.from({ length: 501 }, (_, i) => clientRow('a', `c${i}`, `Client ${i}`));
    clients.push(clientRow('b', 'other', 'Autre'));
    const client = fakeClient({ logistics_workspace_clients: clients });
    const state = await LogisticsSupabaseStore.create(client, 'a').load();
    assert(state.clients.length === 501, 'Lignes manquantes ou autre propriétaire visible');
  });
  await test('lecture seule : aucune sauvegarde du workspace sélectionné', async () => {
    const client = fakeClient({ logistics_workspace_clients: [clientRow('a', 'own', 'Personnel'), clientRow('b', 'other', 'Autre')] });
    const store = LogisticsSupabaseStore.create(client, 'b', { readOnly: true });
    const state = await store.load();
    assert(state.clients.length === 1 && state.clients[0].id === 'other', 'Mauvais propriétaire sélectionné');
    state.clients.push({ id: 'new', name: 'Modification' });
    let refused = false;
    try { await store.save(state); } catch (error) { refused = /lecture seule/.test(error.message); }
    assert(refused && client.calls.length === 0, 'Écriture en lecture seule non bloquée');
  });
  await test('un enregistrement inchangé ne lance aucune écriture', async () => {
    const client = fakeClient({ logistics_workspace_clients: [clientRow('a', 'lg', 'LG')] });
    const store = LogisticsSupabaseStore.create(client, 'a');
    const state = await store.load();
    await store.save(state);
    assert(client.calls.length === 0, 'Écriture inutile');
  });
  await test('sauvegarde des lignes CT/CTN et résultat sans doublon', async () => {
    const client = fakeClient({ logistics_workspace_clients: [clientRow('a', 'lg', 'LG')] });
    const store = LogisticsSupabaseStore.create(client, 'a');
    const state = await store.load();
    state.imports.push({ id: 's1', type: 'stock', hash: 'hash', importedAt: '2026-12-27T00:00:00Z' });
    state.stockRows.push(
      { id: '1', importId: 's1', clientId: 'lg', date: '2026-12-27', unitOriginal: 'CT', quantity: 40 },
      { id: '2', importId: 's1', clientId: 'lg', date: '2026-12-27', unitOriginal: 'CTN', quantity: 25 }
    );
    state.stockSnapshots.push({ importId: 's1', clientId: 'lg', complete: true });
    state.stockResults.push({ importId: 's1', clientId: 'lg', rows: [{ code: '0012', quantity: 65 }] });
    await store.save(state);
    const patch = client.calls[0].args.patch;
    assert(patch.rows.length === 2 && patch.rows[0].payload.unitOriginal === 'CT', 'Lignes sources perdues');
    assert(patch.result_rows.length === 1 && patch.result_rows[0].article_code === '0012', 'Résultat incorrect');
    await store.save(state);
    assert(client.calls.length === 1, 'Recalcul inchangé dupliqué');
  });
  await test('les sauvegardes simultanées sont ordonnées', async () => {
    const client = fakeClient();
    const store = LogisticsSupabaseStore.create(client, 'a');
    const state = await store.load();
    state.clients.push({ id: 'a', name: 'A' });
    const first = store.save(state);
    state.clients.push({ id: 'b', name: 'B' });
    const second = store.save(state);
    await Promise.all([first, second]);
    assert(client.calls.length === 2 && client.calls[1].args.expected_revision === 1, 'Ordre ou révision incorrect');
    assert(client.calls[1].args.patch.clients.length === 1, 'Modification précédente réécrite');
  });
  await test('un échec bloque les nouvelles écritures jusqu’au rechargement', async () => {
    const client = fakeClient();
    const store = LogisticsSupabaseStore.create(client, 'a');
    const state = await store.load();
    state.clients.push({ id: 'a', name: 'A' });
    client.failNext();
    let firstFailed = false, secondFailed = false;
    try { await store.save(state); } catch (error) { firstFailed = /conflit simulé/.test(error.message); }
    try { await store.save(state); } catch (error) { secondFailed = /Rechargez/.test(error.message); }
    assert(firstFailed && secondFailed && client.calls.length === 1, 'Conflit non signalé');
  });
  output.textContent = results.join('\n');
  document.title = results.some(line => line.startsWith('FAIL')) ? 'Échec tests stockage' : 'Tests stockage réussis';
})();
