(async function () {
  'use strict';
  const results = [];
  const host = document.getElementById('view');
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const test = async (name, action) => {
    try { await action(); results.push(`PASS ${name}`); }
    catch (error) { results.push(`FAIL ${name}: ${error.message}`); }
  };
  const state = () => ({
    clients: [], products: [], imports: [], operations: [{ id: '<script>danger</script>', kind: 'REC' }],
    stockRows: [], stockSnapshots: [], stockResults: [], movements: [], settings: {}
  });
  let saves = 0;
  const store = { load: async () => state(), save: async () => { saves++; } };
  const owners = [{ id: 'admin', email: 'admin@example.test' }, { id: 'other', full_name: '<Autre>' }];

  await test('administrateur : sélection et consultation sans actions d’écriture', async () => {
    await LogisticsExperimental.init(store, 'other', { owners, userId: 'admin' });
    for (const page of ['overview', 'operations', 'stock', 'movements', 'clients', 'history']) {
      LogisticsExperimental.render(page, host);
      assert(host.querySelector('#logisticsOwner').value === 'other', 'Propriétaire incorrect');
      assert(host.textContent.includes('lecture seule'), 'Avertissement absent');
      assert(!host.querySelector('form,input[type=file]'), 'Contrôle d’écriture présent');
      assert(!host.querySelector('script'), 'Contenu non échappé');
    }
    LogisticsExperimental.render('operations', host);
    assert(host.textContent.includes('<script>danger</script>'), 'Données non affichées');
    assert(saves === 0, 'Écriture déclenchée pendant la consultation');
  });
  await test('utilisateur ordinaire : pas de sélecteur', async () => {
    await LogisticsExperimental.init(store, 'user', { owners: null, userId: 'user' });
    LogisticsExperimental.render('overview', host);
    assert(!host.querySelector('#logisticsOwner'), 'Sélecteur visible');
    assert(!host.textContent.includes('lecture seule'), 'Comportement utilisateur modifié');
  });
  await test('administrateur : son espace conserve ses contrôles', async () => {
    await LogisticsExperimental.init(store, 'admin', { owners, userId: 'admin' });
    LogisticsExperimental.render('clients', host);
    assert(host.querySelector('#logisticsOwner').value === 'admin', 'Propriétaire incorrect');
    assert(host.querySelector('#addClient'), 'Contrôle de son espace absent');
  });
  document.getElementById('results').textContent = results.join('\n');
  document.title = results.some(line => line.startsWith('FAIL')) ? 'Échec tests accès' : 'Tests accès réussis';
})();
