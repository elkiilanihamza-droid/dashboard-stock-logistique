(function () {
  'use strict';
  const E = window.KpiEngine;
  const results = [];
  const test = (name, callback) => {
    try { callback(); results.push(`PASS ${name}`); }
    catch (error) { results.push(`FAIL ${name}: ${error.message}`); }
  };
  const equal = (actual, expected) => {
    if (actual !== expected) throw new Error(`attendu ${JSON.stringify(expected)}, obtenu ${JSON.stringify(actual)}`);
  };

  test('range mois décembre', () => {
    const range = E.rangeForPreset('month', '2026-12-27', '', '');
    equal(range.from, '2026-12-01');
    equal(range.to, '2026-12-31');
  });
  test('range mois précédent', () => {
    const range = E.rangeForPreset('previous-month', '2026-12-27', '', '');
    equal(range.from, '2026-11-01');
    equal(range.to, '2026-11-30');
  });
  test('range hier', () => {
    const range = E.rangeForPreset('yesterday', '2026-12-27', '', '');
    equal(range.from, '2026-12-26');
    equal(range.to, '2026-12-26');
  });
  test('range personnalisée', () => {
    const range = E.rangeForPreset('custom', '2026-12-27', '2026-12-20', '2026-12-27');
    equal(range.from, '2026-12-20');
    equal(range.to, '2026-12-27');
  });
  test('periode précédente conserve la durée', () => {
    const previous = E.previousRange({ from: '2026-12-20', to: '2026-12-27' });
    equal(previous.from, '2026-12-12');
    equal(previous.to, '2026-12-19');
  });
  test('pourcentage division par zéro', () => {
    equal(E.percentage(5, 0), null);
  });
  test('variation période précédente zéro', () => {
    equal(E.changePercentage(5, 0), null);
  });
  test('tendance mensuelle', () => {
    const trend = E.trend([
      { date: '2026-12-20', qty: 10 },
      { date: '2026-12-27', qty: 20 }
    ], 'date', 'month', 'qty');
    equal(trend.length, 1);
    equal(trend[0].count, 2);
    equal(trend[0].quantity, 30);
  });

  window.KpiEngineTestResults = results;
  document.getElementById('results').textContent = results.join('\n');
  document.title = results.some(result => result.startsWith('FAIL')) ? 'Échec tests KPI' : 'Tests KPI réussis';
  if (results.some(result => result.startsWith('FAIL'))) throw new Error(results.join('\n'));
})();
