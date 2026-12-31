(async function () {
  'use strict';
  const results = [];
  const host = document.getElementById('view');
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const api = window.LogisticsExperimental || window.LogisticsUI;
  if (!api) throw new Error('API pilote logistique indisponible');
  const test = async (name, action) => {
    try { await action(); results.push(`PASS ${name}`); }
    catch (error) { results.push(`FAIL ${name}: ${error.message}${error.stack ? ' | ' + error.stack : ''}`); }
  };
  const state = () => ({
    clients: [], products: [], imports: [], operations: [{ id: '<script>danger</script>', kind: 'REC' }],
    stockRows: [], stockSnapshots: [], stockResults: [], movements: [], settings: {}
  });
  let saves = 0;
  const store = { load: async () => state(), save: async () => { saves++; } };
  const owners = [
    { id: 'admin', email: 'admin@example.test', full_name: 'Administrateur' },
    { id: 'other', email: 'other@example.test', full_name: '<Autre>' },
    { id: 'missing-email', full_name: 'Sans adresse' }
  ];

  await test('administrateur : sélection et consultation sans actions d’écriture', async () => {
    await api.init(store, 'other', { owners, userId: 'admin' });
    for (const page of ['overview', 'operations', 'stock', 'movements', 'clients', 'history']) {
      api.render(page, host);
      assert(host.querySelector('#logisticsOwner').value === 'other', 'Propriétaire incorrect');
      const options = Array.from(host.querySelector('#logisticsOwner').options);
      assert(options.map(option => option.textContent).join('|') ===
        'admin@example.test|other@example.test|Adresse e-mail indisponible', 'Libellés incorrects');
      assert(options.map(option => option.value).join('|') === 'admin|other|missing-email', 'Identifiants modifiés');
      assert(host.textContent.includes('lecture seule'), 'Avertissement absent');
      assert(!host.querySelector('form,input[type=file]'), 'Contrôle d’écriture présent');
      assert(!host.querySelector('script'), 'Contenu non échappé');
    }
    api.render('operations', host);
    assert(host.textContent.includes('<script>danger</script>'), 'Données non affichées');
    assert(saves === 0, 'Écriture déclenchée pendant la consultation');
  });
  await test('utilisateur ordinaire : pas de sélecteur', async () => {
    await api.init(store, 'user', { owners: null, userId: 'user' });
    for (const page of ['overview', 'operations', 'stock', 'movements', 'clients', 'history']) {
      api.render(page, host);
      assert(!host.querySelector('#logisticsOwner'), 'Sélecteur visible');
      assert(!host.textContent.includes('lecture seule'), 'Comportement utilisateur modifié');
      assert(host.firstElementChild.querySelector('#logiClientFilter'), 'Filtres absents ou bloc inattendu avant les filtres');
    }
  });
  await test('administrateur : son espace conserve ses contrôles', async () => {
    await api.init(store, 'admin', { owners, userId: 'admin' });
    api.render('clients', host);
    assert(host.querySelector('#logisticsOwner').value === 'admin', 'Propriétaire incorrect');
    assert(host.querySelector('#addClient'), 'Contrôle de son espace absent');
    assert(host.firstElementChild.nextElementSibling.querySelector('#logiClientFilter'), 'Bloc inattendu avant les filtres');
  });
  await test('changement de propriétaire transmet toujours son identifiant', async () => {
    const select = host.querySelector('#logisticsOwner');
    const original = Storage.prototype.setItem;
    let saved;
    try {
      Storage.prototype.setItem = function (key, value) {
        saved = { key, value };
        throw new Error('Arrêt du rechargement pour le test');
      };
      select.value = 'other';
      select.dispatchEvent(new Event('change'));
    } finally {
      Storage.prototype.setItem = original;
    }
    assert(saved && saved.key === 'logistics-owner:admin' && saved.value === 'other', 'Identifiant non transmis');
    assert(select.value === 'admin', 'Sélection non rétablie en cas d’erreur');
  });
  document.getElementById('results').textContent = results.join('\n');
  document.title = results.some(line => line.startsWith('FAIL')) ? 'Échec tests accès' : 'Tests accès réussis';
})();
