(function () {
  'use strict';
  const D = window.FrenchDateField;
  const results = [];
  const test = (name, callback) => {
    try { callback(); results.push(`PASS ${name}`); }
    catch (error) { results.push(`FAIL ${name}: ${error.message}`); }
  };
  const equal = (actual, expected) => {
    if (actual !== expected) throw new Error(`attendu ${JSON.stringify(expected)}, obtenu ${JSON.stringify(actual)}`);
  };

  test('formatage automatique de 27/12/2026', () => {
    equal(D.formatDigits('27122026'), '27/12/2026');
  });
  test('conversion française vers ISO', () => {
    equal(D.parseFR('27/12/2026'), '2026-12-27');
  });
  test('conversion ISO vers français', () => {
    equal(D.isoToFR('2026-12-27'), '27/12/2026');
  });
  test('date invalide 31/02/2026 rejetée', () => {
    equal(D.parseFR('31/02/2026'), '');
  });
  test('année incomplète rejetée', () => {
    equal(D.parseFR('27/12/26'), '');
  });
  test('année année 1000 acceptée', () => {
    equal(D.parseFR('01/01/1000'), '1000-01-01');
  });
  test('date du calendrier ISO reste compatible', () => {
    equal(D.parseISO('2026-12-27'), '2026-12-27');
  });

  window.FrenchDateTestResults = results;
  document.getElementById('results').textContent = results.join('\n');
  document.title = results.some(result => result.startsWith('FAIL')) ? 'Échec tests dates françaises' : 'Tests dates françaises réussis';
  if (results.some(result => result.startsWith('FAIL'))) throw new Error(results.join('\n'));
})();
