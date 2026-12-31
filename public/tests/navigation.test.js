(async function () {
  'use strict';
  const results = [];
  const output = document.getElementById('results');
  const frame = document.getElementById('app');
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const wait = async (condition, label) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`Délai dépassé : ${label}`);
  };
  const test = async (name, action) => {
    try { await action(); results.push(`PASS ${name}`); }
    catch (error) { results.push(`FAIL ${name}: ${error.message}`); }
    output.textContent = results.join('\n');
  };
  try {
    const response = await fetch('../index.html');
    if (!response.ok) throw new Error('Lecture de la page principale impossible');
    const html = await response.text();
    const backend = /<script src="js\/supabase-backend\.js[^"]*"><\/script>/;
    assert(backend.test(html), 'Script backend introuvable');
    const loaded = new Promise(resolve => { frame.onload = resolve; });
    frame.srcdoc = html.replace('<head>', '<head><base href="../">')
      .replace(backend, '<script src="tests/navigation-fixture.js?v=5"><\/script>');
    await loaded;
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    const javascriptErrors = [];
    win.addEventListener('error', event => javascriptErrors.push(event.message));
    win.addEventListener('unhandledrejection', event => javascriptErrors.push(String(event.reason)));
    await wait(() => doc.querySelector('#nav a[data-p="logi-stock"]'), 'navigation');

    await test('aucun badge Supabase Admin ou User sur mobile et ordinateur', async () => {
      for (const width of [390, 1280]) {
        frame.style.width = `${width}px`;
        for (const isAdmin of [false, true]) {
          win.__setNavigationRole(isAdmin);
          win.location.hash = isAdmin ? 'import' : 'historique';
          await wait(() => doc.querySelector('#pageTitle').textContent ===
            (isAdmin ? 'Importation des fichiers' : 'Historique'), 'changement de page');
          assert(win.innerWidth === width, 'Largeur de test incorrecte');
          assert(!doc.body.textContent.includes('Supabase · Admin') &&
            !doc.body.textContent.includes('Supabase · User'), 'Badge Supabase encore affiché');
          assert(!!doc.querySelector('#nav a[data-p="utilisateurs"]') === isAdmin, 'Menu Admin incorrect');
          assert(doc.querySelector('#btnRefresh'), 'Actualisation absente');
        }
      }
      win.__setNavigationRole(false);
      win.__setNavigationMode('local');
      win.location.hash = 'historique';
      await wait(() => doc.querySelector('#pageTitle').textContent === 'Historique', 'mode local');
      assert(doc.querySelector('#topActions').textContent.includes('Mode local (ce navigateur)'), 'Avertissement local absent');
      win.__setNavigationMode('shared');
      win.location.hash = 'import';
      await wait(() => doc.querySelector('#pageTitle').textContent === 'Importation des fichiers', 'mode partagé');
    });

    await test('routes logistiques et entrée historique disponibles', async () => {
      for (const id of ['logi-overview', 'logi-operations', 'logi-stock', 'logi-movements', 'logi-clients', 'logi-history']) {
        assert(doc.querySelector(`#nav a[data-p="${id}"]`), `Menu absent : ${id}`);
      }
      win.location.hash = 'logi-stock';
      await wait(() => doc.querySelector('#stockCompleteness'), 'page Stock et ruptures');
      assert(doc.querySelector('#stockThreshold').value === '60', 'Seuil différent');
      assert(doc.querySelector('#stockCategory') && doc.querySelector('#stockFile'), 'Filtres ou import absents');
    });

    await test('identifiant du propriétaire absent des vues administration et utilisateurs', async () => {
      win.__setNavigationRole(true);
      win.location.hash = 'administration';
      await wait(() => doc.querySelector('#view h2') && doc.querySelector('#view h2').textContent === 'Comptes', 'administration');
      assert(!doc.querySelector('#view').textContent.includes('12345678-1234-4234-8234-123456789abc'), 'ID visible en administration');
      win.location.hash = 'utilisateurs';
      await wait(() => doc.querySelector('#userList select[data-role]'), 'gestion des utilisateurs');
      assert(!doc.querySelector('#view').textContent.includes('12345678-1234-4234-8234-123456789abc'), 'ID visible dans les utilisateurs');
      assert(doc.querySelector('#userList select[data-role]').dataset.role === '12345678-1234-4234-8234-123456789abc', 'ID interne absent');
      win.location.hash = 'parametres';
      await wait(() => doc.querySelector('#saveCfg'), 'paramètres');
      assert(!doc.querySelector('#view').textContent.includes('12345678-1234-4234-8234-123456789abc'), 'ID visible dans les paramètres');
      win.__setNavigationRole(false);
      win.location.hash = 'logi-stock';
      await wait(() => doc.querySelector('#stockCompleteness'), 'retour à Stock');
    });

    async function importStock(name, unit, complete) {
      doc.querySelector('#stockCompleteness').value = complete ? 'complete' : 'partial';
      const book = win.XLSX.utils.book_new();
      win.XLSX.utils.book_append_sheet(book, win.XLSX.utils.aoa_to_sheet([
        ['Produit', 'Quantité', 'Unité', 'Propriétaire'], ['001', 25, unit, 'LG']
      ]), 'Stock');
      const bytes = win.XLSX.write(book, { type: 'array', bookType: 'xlsx' });
      const transfer = new win.DataTransfer();
      transfer.items.add(new win.File([bytes], name));
      const input = doc.querySelector('#stockFile');
      input.files = transfer.files;
      input.dispatchEvent(new win.Event('change', { bubbles: true }));
      await wait(() => doc.querySelector('#stockConfirm'), 'confirmation import');
      doc.querySelector('#stockConfirm').click();
      await wait(() => win.__navigationFixture.stockResults.some(result => result.complete === complete), 'calcul stock');
    }
    await test('Excel complet : stock faible et référence absente en rupture', async () => {
      await importStock('complet.xlsx', 'CT', true);
      const result = win.__navigationFixture.stockResults.find(item => item.complete);
      assert(result.low === 1 && result.rupture === 1, 'Classification incorrecte');
      const filter = doc.querySelector('#stockCategory');
      filter.value = 'Rupture';
      filter.dispatchEvent(new win.Event('change', { bubbles: true }));
      const text = doc.querySelector('#stockResultsPanel tbody').textContent;
      assert(text.includes('002') && !text.includes('001'), 'Filtre Rupture incorrect');
    });
    await test('Excel partiel : référence absente non vérifiable', async () => {
      await importStock('partiel.xlsx', 'CTN', false);
      const result = win.__navigationFixture.stockResults.find(item => item.complete === false);
      assert(result.nonVerifiable === 1 && result.rupture === 0, 'Classification partielle incorrecte');
    });
    await test('seuil configurable et recalcul', async () => {
      const threshold = doc.querySelector('#stockThreshold');
      threshold.value = '20';
      threshold.dispatchEvent(new win.Event('change', { bubbles: true }));
      await wait(() => win.__navigationFixture.stockResults.some(item =>
        item.complete === false && item.threshold === 20 && item.available === 1), 'recalcul du seuil');
    });
    await test('détail KPI et export Excel des résultats filtrés', async () => {
      doc.querySelector('[data-kpi-detail="stock-unverifiable"]').click();
      assert(!doc.querySelector('#stockKpiDetails').hidden &&
        doc.querySelector('#stockKpiDetails').textContent.includes('002'), 'Détail KPI incorrect');
      const filter = doc.querySelector('#stockCategory');
      filter.value = 'Non vérifiable';
      filter.dispatchEvent(new win.Event('change', { bubbles: true }));
      const original = win.XLSX.writeFile;
      let exported;
      try {
        win.XLSX.writeFile = (book, name) => { exported = { book, name }; };
        doc.querySelector('#stockExport').click();
      } finally {
        win.XLSX.writeFile = original;
      }
      assert(exported && exported.name === 'resultats-stock-ruptures.xlsx', 'Export absent');
      const rows = win.XLSX.utils.sheet_to_json(exported.book.Sheets[exported.book.SheetNames[0]], { header: 1 });
      assert(rows.length === 2 && rows[1].includes('002') && rows[1].includes('Non vérifiable'), 'Export filtré incorrect');
    });
    await test('liens rapides et autres sections logistiques', async () => {
      for (const [hash, heading] of [
        ['logi-overview', 'Vue globale'], ['logi-operations', 'Réceptions et expéditions'],
        ['logi-movements', 'Mouvements'], ['logi-clients', 'Gestion des clients'],
        ['logi-history', 'Historique des imports']
      ]) {
        win.location.hash = hash;
        await wait(() => doc.querySelector('#view h2') && doc.querySelector('#view').textContent.includes(heading), hash);
      }
      win.location.hash = 'logi-overview';
      await wait(() => doc.querySelector('a[href="#logi-stock"]'), 'lien rapide Rupture');
      doc.querySelector('a[href="#logi-stock"]').click();
      await wait(() => doc.querySelector('#stockCategory'), 'lien rapide vers Rupture');
    });
    await test('import Excel des réceptions et expéditions', async () => {
      win.location.hash = 'logi-operations';
      await wait(() => doc.querySelector('#handoverFile'), 'import REC/EXP');
      const book = win.XLSX.utils.book_new();
      win.XLSX.utils.book_append_sheet(book, win.XLSX.utils.aoa_to_sheet([
        ['Date', 'N° de bon', 'Heure pointage', 'Heure Sortie Quai', 'Quantité réc', 'Quantité Pal refaite', 'Client'],
        ['2026-12-27', 'R1', '08:00', '09:01', 26, 3, 'LG']
      ]), 'Réceptions');
      win.XLSX.utils.book_append_sheet(book, win.XLSX.utils.aoa_to_sheet([
        ['DATE', 'N° de bon', 'Heure Entrée Quai', 'Heure Sortie Quai', 'PLT', 'Etat', 'Client'],
        ['2026-12-27', 'E1', '10:00', '12:01', 10, 'Chargée', 'LG']
      ]), 'Expéditions');
      const bytes = win.XLSX.write(book, { type: 'array', bookType: 'xlsx' });
      const transfer = new win.DataTransfer();
      transfer.items.add(new win.File([bytes], 'passation-test.xlsx'));
      const input = doc.querySelector('#handoverFile');
      input.files = transfer.files;
      input.dispatchEvent(new win.Event('change', { bubbles: true }));
      await wait(() => doc.querySelector('#handoverConfirm'), 'confirmation REC/EXP');
      doc.querySelector('#handoverConfirm').click();
      await wait(() => win.__navigationFixture.operations.length === 2, 'sauvegarde REC/EXP simulée');
      const rec = win.__navigationFixture.operations.find(item => item.kind === 'REC');
      const exp = win.__navigationFixture.operations.find(item => item.kind === 'EXP');
      assert(rec && rec.qty === 26 && rec.reworkedQty === 3 && rec.durationMinutes === 61,
        'Réception incorrecte');
      assert(exp && exp.qty === 10 && exp.durationMinutes === 121, 'Expédition incorrecte');
    });
    await test('KPI restaurés : onglets et période précédente', async () => {
      win.location.hash = 'kpi-pilotage';
      await wait(() => doc.querySelector('[data-kpi-category="stock"]'), 'KPI');
      for (const category of ['stock', 'movements', 'receipts', 'expeditions', 'global']) {
        doc.querySelector(`[data-kpi-category="${category}"]`).click();
        assert(doc.querySelector('.kpi-pilot-category h2'), `Onglet indisponible : ${category}`);
      }
      doc.querySelector('[data-kpi-preset="previous-month"]').click();
      const today = new Date();
      const expectedFrom = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const expectedTo = new Date(today.getFullYear(), today.getMonth(), 0);
      const iso = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      assert(doc.querySelector('.kpi-pilot-period').textContent === `${iso(expectedFrom)} → ${iso(expectedTo)}`, 'Période incorrecte');
      assert(!doc.querySelector('#pageBack').hidden, 'Retour absent');
    });
    await test('import Excel principal et historique avec données simulées', async () => {
      win.location.hash = 'import-stock';
      await wait(() => doc.querySelector('#file'), 'import stock');
      const book = win.XLSX.utils.book_new();
      win.XLSX.utils.book_append_sheet(book, win.XLSX.utils.aoa_to_sheet([
        ['Emplacement', 'Produit', 'Quantité', 'Contenant', 'Type de produit', 'Type de blocage'],
        ['A-01', 'P1', 10, 'C1', 'food', 'Qualité'],
        ['A-02', 'P2', 20, 'C2', 'food', 'Qualité'],
        ['B-01', 'P3', 30, 'C3', 'mp', 'Contrôle']
      ]), 'Stock');
      const bytes = win.XLSX.write(book, { type: 'array', bookType: 'xlsx' });
      const transfer = new win.DataTransfer();
      transfer.items.add(new win.File([bytes], 'stock-test.xlsx'));
      const input = doc.querySelector('#file');
      input.files = transfer.files;
      input.dispatchEvent(new win.Event('change', { bubbles: true }));
      await wait(() => doc.querySelector('#btnRun'), 'validation de l’import');
      assert(!doc.querySelector('#btnRun').disabled, 'Import bloqué');
      doc.querySelector('#btnRun').click();
      await wait(() => doc.querySelector('#btnPdf'), 'tableau de bord après import');
      assert(win.PilotageStock.state.cur.res.counts.palettes === 3, 'Calcul des palettes incorrect');
      assert(win.PilotageStock.state.history.some(entry => entry.summary.fileName === 'stock-test.xlsx'),
        'Extraction absente de l’historique simulé');
    });
    await test('rapports Excel et PDF accessibles après import', async () => {
      assert(doc.querySelector('[data-rep="tout"]') && doc.querySelector('#btnPdf') &&
        doc.querySelector('#btnDir'), 'Options de rapport absentes');
      const create = win.URL.createObjectURL;
      const click = win.HTMLAnchorElement.prototype.click;
      let exported;
      try {
        win.URL.createObjectURL = blob => { exported = blob; return 'blob:synthetic'; };
        win.HTMLAnchorElement.prototype.click = function () {};
        doc.querySelector('[data-rep="tout"]').click();
      } finally {
        win.URL.createObjectURL = create;
        win.HTMLAnchorElement.prototype.click = click;
      }
      assert(exported, 'Rapport Excel non généré');
      const bytes = await exported.arrayBuffer();
      const book = win.XLSX.read(bytes, { type: 'array' });
      assert(book.SheetNames.length > 0, 'Rapport Excel vide');
    });
    await test('tous les menus Admin et User restent accessibles après import', async () => {
      for (const isAdmin of [false, true]) {
        win.__setNavigationRole(isAdmin);
        win.location.hash = isAdmin ? 'administration' : 'historique';
        await wait(() => !!doc.querySelector('#nav a[data-p="utilisateurs"]') === isAdmin, 'rôle');
        const routes = Array.from(doc.querySelectorAll('#nav a[data-p]'), item => ({
          id: item.dataset.p,
          title: item.textContent.trim().slice(1).trim()
        }));
        assert(routes.length >= 24, 'Navigation incomplète');
        for (const route of routes) {
          win.location.hash = route.id;
          await wait(() => doc.querySelector('#pageTitle').textContent === route.title, route.id);
          await wait(() => !doc.querySelector('.loading-status'), `chargement ${route.id}`);
          assert(!doc.querySelector('#view').textContent.includes('Chargement logistique impossible'),
            `Échec de chargement : ${route.id}`);
          assert(!doc.querySelector('#view').textContent.includes('Aucune extraction sélectionnée'),
            `Extraction perdue : ${route.id}`);
        }
      }
    });
    await test('démarrage Admin : propriétaire affiché sans identifiant', async () => {
      const adminFrame = doc.createElement('iframe');
      try {
        window.__navigationInitialAdmin = true;
        const loadedAdmin = new Promise(resolve => { adminFrame.onload = resolve; });
        adminFrame.srcdoc = html.replace('<head>', '<head><base href="../">')
          .replace(backend, '<script src="tests/navigation-fixture.js?v=5"><\/script>');
        document.body.appendChild(adminFrame);
        await loadedAdmin;
        const adminWin = adminFrame.contentWindow;
        const adminDoc = adminFrame.contentDocument;
        await wait(() => adminDoc.querySelector('#nav a[data-p="logi-stock"]'), 'navigation Admin');
        adminWin.location.hash = 'logi-stock';
        await wait(() => adminDoc.querySelector('#logisticsOwner'), 'sélecteur propriétaire Admin');
        const select = adminDoc.querySelector('#logisticsOwner');
        assert(select.value === 'synthetic-user' && select.selectedOptions[0].textContent === 'admin@example.test',
          'Propriétaire incorrect');
        assert(!adminDoc.body.textContent.includes('synthetic-user'), 'Identifiant visible');
        assert(!adminDoc.body.textContent.includes('Espace logistique Supabase associé à votre compte.'),
          'Message logistique visible');
      } finally {
        window.__navigationInitialAdmin = false;
        adminFrame.remove();
      }
    });
    await test('aucune erreur JavaScript non interceptée', async () => {
      assert(javascriptErrors.length === 0, javascriptErrors.join(' ; '));
    });
  } catch (error) {
    results.push(`FAIL initialisation: ${error.message}`);
    output.textContent = results.join('\n');
  }
  document.title = results.some(line => line.startsWith('FAIL')) ? 'Échec tests navigation' : 'Tests navigation réussis';
})();
