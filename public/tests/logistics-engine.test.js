(function () {
  'use strict';

  const E = window.LogisticsEngine;
  const results = [];
  const test = (name, callback) => {
    try {
      callback();
      results.push(`PASS ${name}`);
    } catch (error) {
      results.push(`FAIL ${name}: ${error.message}`);
    }
  };
  const equal = (actual, expected) => {
    if (actual !== expected) throw new Error(`attendu ${JSON.stringify(expected)}, obtenu ${JSON.stringify(actual)}`);
  };

  test('+40 est une entrée positive', () => {
    const movement = E.classifyMovement('TRANSFERT INTERNE', 40);
    equal(movement.flow, 'in');
    equal(movement.amount, 40);
    equal(movement.needsReview, false);
  });
  test('-24 est une sortie client de 24', () => {
    const movement = E.classifyMovement('VENTE CLIENT', -24);
    equal(movement.flow, 'out');
    equal(movement.amount, 24);
  });
  test('TRANSFERT INTERN est normalisé comme entrée', () => {
    const movement = E.classifyMovement('TRANSFER INTERN', 40);
    equal(movement.type, 'TRANSFERT INTERNE');
    equal(movement.flow, 'in');
  });
  test('TRANSFERT ORGANISATION est une sortie', () => {
    equal(E.classifyMovement('TRANSFERT ORGANISATION', -24).flow, 'out');
  });
  test('un signe contraire au type est conservé et signalé', () => {
    const movement = E.classifyMovement('TRANSFERT INTERNE', -24);
    equal(movement.quantity, -24);
    equal(movement.flow, '');
    equal(movement.needsReview, true);
  });
  test('un type inconnu utilise le signe et zéro ne crée aucun flux', () => {
    equal(E.classifyMovement('MOUVEMENT NOUVEAU', 40).flow, 'in');
    equal(E.classifyMovement('MOUVEMENT NOUVEAU', -24).flow, 'out');
    equal(E.classifyMovement('VENTE CLIENT', 0).flow, '');
  });
  test('réception de 61 minutes dépasse le seuil de 60 minutes', () => {
    const minutes = E.durationMinutes('2026-12-26', '10:00', '11:01');
    equal(minutes, 61);
    equal(minutes > 60, true);
  });
  test('chargement de 121 minutes dépasse le seuil de 120 minutes', () => {
    const minutes = E.durationMinutes('2026-12-26', '10:00', '12:01');
    equal(minutes, 121);
    equal(minutes > 120, true);
  });
  test('une date explicite de sortie couvre le passage de minuit', () => {
    equal(E.durationMinutes('2026-12-07', '23:30', '00:31', '2026-12-08'), 61);
  });
  test('une opération qui passe minuit conserve sa durée', () => {
    equal(E.durationMinutes('2026-12-26', '23:30', '00:31'), 61);
  });
  test('une heure absente ne produit pas de durée', () => {
    equal(E.durationMinutes('2026-12-26', '', '11:01'), null);
  });
  test('seuils de stock CT/CTN et unités indépendantes', () => {
    equal(E.classifyStock(0, 'CTN', 60), 'Rupture totale');
    equal(E.classifyStock(59, 'CTN', 60), 'Stock faible');
    equal(E.classifyStock(60, 'CTN', 60), 'Disponible');
    equal(E.classifyStock(59, 'CT', 60), 'Stock faible');
    equal(E.classifyStock(65, 'CT', 60), 'Disponible');
    equal(E.classifyStock(65, 'PIE', 60), 'Unité non comparable');
  });
  test('CT et CTN se cumulent sous CTN et conservent les unités source', () => {
    const totals = E.aggregateQuantitiesByUnit([
      { unit: 'CT', unitOriginal: 'CT', quantity: 40 },
      { unit: 'CTN', unitOriginal: 'CTN', quantity: 25 },
      { unit: 'PIE', unitOriginal: 'PIE', quantity: 7 }
    ]);
    equal(totals.length, 2);
    equal(totals[0].unit, 'CTN');
    equal(totals[0].quantity, 65);
    equal(totals[0].sourceUnits.join(', '), 'CT, CTN');
    equal(E.classifyStock(totals[0].quantity, totals[0].unit, 60), 'Disponible');
    equal(totals[1].unit, 'PIE');
    equal(totals[1].quantity, 7);
  });
  test('le calcul complet agrège les lignes CT/CTN et crée les ruptures du référentiel', () => {
    const result = E.calculateStockSnapshot([
      { clientId: 'lg', code: '0012', description: 'Article attendu' },
      { clientId: 'lg', code: '0013', description: 'Article absent' }
    ], [
      { clientId: 'lg', productCode: '0012', quantity: 40, unit: 'CT', location: 'A', lot: 'L1' },
      { clientId: 'lg', productCode: '0012', quantity: 25, unit: 'CTN', location: 'B', lot: 'L2' }
    ], { clientId: 'lg', complete: true, threshold: 60, stockDate: '2026-12-27' });
    const present = result.rows.find(row => row.code === '0012');
    const absent = result.rows.find(row => row.code === '0013');
    equal(present.quantity, 65);
    equal(present.status, 'Disponible');
    equal(present.sourceUnits.join(', '), 'CT, CTN');
    equal(absent.quantity, 0);
    equal(absent.status, 'Rupture');
    equal(absent.presence, 'Absent');
    equal(result.totalReferences, 2);
    equal(result.rupture, 1);
    equal(result.available, 1);
  });
  test('un article absent d’une extraction partielle reste non vérifiable', () => {
    const result = E.calculateStockSnapshot([
      { clientId: 'lg', code: '0012' }
    ], [], { clientId: 'lg', complete: false, threshold: 60 });
    equal(result.rows[0].status, 'Non vérifiable');
    equal(result.rows[0].quantity, null);
    equal(result.nonVerifiable, 1);
    equal(result.evaluable, 0);
  });
  test('un même code reste séparé par client et les articles hors référentiel sont signalés', () => {
    const products = [
      { clientId: 'lg', code: '0012' },
      { clientId: 'lesieur', code: '0012' }
    ];
    const stock = [
      { clientId: 'lg', productCode: '0012', quantity: 12, unit: 'CTN' },
      { clientId: 'lesieur', productCode: '0012', quantity: 80, unit: 'CTN' },
      { clientId: 'lg', productCode: '9999', quantity: 5, unit: 'CTN' }
    ];
    const lg = E.calculateStockSnapshot(products, stock, { clientId: 'lg', complete: true, threshold: 60 });
    const lesieur = E.calculateStockSnapshot(products, stock, { clientId: 'lesieur', complete: true, threshold: 60 });
    equal(lg.rows.find(row => row.code === '0012').quantity, 12);
    equal(lg.rows.find(row => row.code === '0012').status, 'Stock faible');
    equal(lesieur.rows.find(row => row.code === '0012').quantity, 80);
    equal(lesieur.rows.find(row => row.code === '0012').status, 'Disponible');
    equal(lg.unreferenced, 1);
    equal(lg.rows.find(row => row.code === '9999').status, 'Hors référentiel');
  });
  test('les quantités négatives et unités sans conversion sont des anomalies', () => {
    const result = E.calculateStockSnapshot([
      { clientId: 'lg', code: '1' },
      { clientId: 'lg', code: '2' }
    ], [
      { clientId: 'lg', productCode: '1', quantity: -3, unit: 'CTN' },
      { clientId: 'lg', productCode: '2', quantity: 25, unit: 'PIE' }
    ], { clientId: 'lg', complete: true, threshold: 60 });
    equal(result.rows.find(row => row.code === '1').status, 'Anomalie à vérifier');
    equal(result.rows.find(row => row.code === '2').status, 'Anomalie à vérifier');
    equal(result.anomalies, 2);
  });
  test('une référence absente est nulle seulement dans une extraction complète', () => {
    equal(E.classifyStock(null, 'CTN', 60, true, false), 'Rupture totale');
    equal(E.classifyStock(null, 'CTN', 60, false, false), 'Stock inconnu');
    equal(E.classifyStock(null, 'CTN', 60, true, true), 'Stock inconnu');
  });
  test('catégories de rotation respectent les bornes configurées', () => {
    const thresholds = { veryLow: 19, low: 60, medium: 120 };
    equal(E.rotationCategory(0, thresholds), 'Sans sortie');
    equal(E.rotationCategory(19, thresholds), 'Très faible rotation');
    equal(E.rotationCategory(20, thresholds), 'Faible rotation');
    equal(E.rotationCategory(60, thresholds), 'Faible rotation');
    equal(E.rotationCategory(61, thresholds), 'Rotation moyenne');
    equal(E.rotationCategory(120, thresholds), 'Rotation moyenne');
    equal(E.rotationCategory(121, thresholds), 'Forte rotation');
  });
  test('les pourcentages utilisent le dénominateur et restent N/A si nul', () => {
    equal(E.percentage(3, 10), 30);
    equal(E.percentage(1, 0), null);
    const shares = [1, 2, 3].map(value => E.percentage(value, 6));
    equal(Math.abs(shares.reduce((sum, value) => sum + value, 0) - 100) < 1e-9, true);
  });
  test('le résumé de durée exclut les heures manquantes du taux', () => {
    const summary = E.durationSummary([
      { durationMinutes: 60 }, { durationMinutes: 61 }, { durationMinutes: null }
    ], 60);
    equal(summary.total, 3);
    equal(summary.valid, 2);
    equal(summary.within, 1);
    equal(summary.exceeded, 1);
    equal(summary.missing, 1);
  });
  test('une réimportation ignore les clés existantes sans dédupliquer les lignes du nouvel import', () => {
    const existing = [{ id: 'old', clientId: 'lg', client: 'LG', date: '2026-12-26', kind: 'REC', number: '42' }];
    const candidates = [
      { id: 'duplicate', clientId: 'lg', client: 'LG', date: '2026-12-26', kind: 'REC', number: '42' },
      { id: 'line-1', clientId: 'lg', client: 'LG', date: '2026-12-26', kind: 'REC', number: '43' },
      { id: 'line-2', clientId: 'lg', client: 'LG', date: '2026-12-26', kind: 'REC', number: '43' },
      { id: 'other-client', clientId: 'lesieur', client: 'LESIEUR', date: '2026-12-26', kind: 'REC', number: '42' }
    ];
    const result = E.withoutExistingOperations(existing, candidates);
    equal(result.duplicateKeys.length, 1);
    equal(result.accepted.length, 3);
  });
  test('les palettes refaites restent distinctes des palettes réceptionnées', () => {
    const rows = [
      { id: 'a1', importId: 'file-a', date: '2026-12-26', client: 'LG', clientId: 'lg', kind: 'REC', number: '42', qty: 30, reworkedQty: 4 },
      { id: 'b1', importId: 'file-b', date: '2026-12-26', client: 'LG', clientId: 'lg', kind: 'REC', number: '42', qty: 30, reworkedQty: 4 },
      { id: 'c1', importId: 'file-c', date: '2026-12-26', client: 'LG', clientId: 'lg', kind: 'REC', number: '43', qty: 20, reworkedQty: null }
    ];
    const operations = E.uniqueOperations(rows);
    equal(operations.length, 2);
    const complete = operations.find(operation => operation.number === '42');
    const missing = operations.find(operation => operation.number === '43');
    equal(complete.qty, 30);
    equal(complete.reworkedQty, 4);
    equal(complete.validReworkedQty, 1);
    equal(missing.reworkedQty, 0);
    equal(missing.validReworkedQty, 0);
  });
  test('détection automatique des feuilles réception et expédition', () => {
    equal(E.detectOperationSheetKind('Réceptions', ['Date', 'N° de bon', 'Heure pointage', 'Quantité réc', 'Quantité Pal refaite', 'Fournisseur']), 'REC');
    equal(E.detectOperationSheetKind('Expéditions', ['DATE', 'N° de bon', 'Heure Entrée Quai', 'Heure Sortie Quai', 'PLT', 'Ville', 'Shift de Chargement']), 'EXP');
  });
  test('détection des feuilles Feuil1 par les colonnes réelles', () => {
    equal(E.detectOperationSheetKind('Feuil1', ['Date', 'Heure pointage', 'N° de bon', 'Quantité réc', 'Fournisseur', 'Quantité Pal refaite']), 'REC');
    equal(E.detectOperationSheetKind('Feuil1', ['DATE', 'N° de bon', 'Heure Entrée Quai', 'Heure Sortie Quai', 'PLT', 'Ville', 'Shift de Chargement']), 'EXP');
  });
  test('une feuille mixte répartit les lignes entre réception et expédition', () => {
    const headers = ['Date', 'N° de bon', 'Heure pointage', 'Heure Entrée Quai', 'Quantité réc', 'PLT', 'Fournisseur', 'Ville', 'Quantité Pal refaite'];
    equal(E.detectOperationRowKind(headers, ['2026-12-27', 'R1', '08:00', null, 26, null, 'FOURNISSEUR', null, 3], 'MIXED'), 'REC');
    equal(E.detectOperationRowKind(headers, ['2026-12-27', 'E1', null, '10:00', null, 10, null, 'VILLE', null], 'MIXED'), 'EXP');
  });
  test('une ligne sans critère fiable reste non identifiée', () => {
    equal(E.detectOperationRowKind(['Date', 'N° de bon'], ['2026-12-27', 'INCONNU'], 'MIXED'), '');
  });
  test('plusieurs lignes et exports qui se recouvrent comptent une seule opération', () => {
    const rows = [
      { id: 'a1', importId: 'file-a', date: '2026-12-26', client: 'LG', clientId: 'lg', kind: 'EXP', number: '42', qty: 10 },
      { id: 'a2', importId: 'file-a', date: '2026-12-26', client: 'LG', clientId: 'lg', kind: 'EXP', number: '42', qty: 20 },
      { id: 'b1', importId: 'file-b', date: '2026-12-26', client: 'LG', clientId: 'lg', kind: 'EXP', number: '42', qty: 10 },
      { id: 'b2', importId: 'file-b', date: '2026-12-26', client: 'LG', clientId: 'lg', kind: 'EXP', number: '42', qty: 20 }
    ];
    const operations = E.uniqueOperations(rows);
    equal(operations.length, 1);
    equal(operations[0].qty, 30);
  });
  test('le statut Chargée et sa durée sont retenus face à une ligne Parking du même bon', () => {
    const operations = E.uniqueOperations([
      { id: 'parking', date: '2026-12-26', client: 'LESIEUR', clientId: 'lesieur', kind: 'EXP', number: '42', status: 'Parking', qty: null, durationMinutes: null },
      { id: 'loaded', date: '2026-12-26', client: 'LESIEUR', clientId: 'lesieur', kind: 'EXP', number: '42', status: 'Chargée', qty: 26, durationMinutes: 59 }
    ]);
    equal(operations.length, 1);
    equal(operations[0].status, 'Chargée');
    equal(operations[0].qty, 26);
    equal(operations[0].durationMinutes, 59);
  });

  window.LogisticsEngineTestResults = results;
  const failed = results.filter(result => result.startsWith('FAIL'));
  document.getElementById('results').textContent = results.join('\n');
  document.title = failed.length ? 'Échec des tests logistiques' : 'Tests logistiques réussis';
  if (failed.length) throw new Error(failed.join('\n'));
})();
