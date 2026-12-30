(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LogisticsEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const normalize = value => String(value == null ? '' : value).normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
  const cleanCode = value => {
    if (value == null) return '';
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return String(value).trim().replace(/\.0+$/, '');
  };
  function normalizeUnit(value) {
    const original = String(value == null ? '' : value).trim();
    const key = normalize(original).replace(/\s+/g, '');
    return key === 'ct' || key === 'ctn' ? 'CTN' : original.toUpperCase();
  }
  function aggregateQuantitiesByUnit(rows) {
    const totals = new Map();
    rows.forEach(row => {
      const unit = normalizeUnit(row.unit);
      if (!totals.has(unit)) totals.set(unit, { unit, quantity: 0, missing: false, sourceUnits: new Set() });
      const total = totals.get(unit);
      const sourceUnit = String(row.unitOriginal == null ? row.unit || '' : row.unitOriginal).trim();
      if (sourceUnit) total.sourceUnits.add(sourceUnit);
      const quantity = parseNumber(row.quantity);
      if (quantity == null) total.missing = true;
      else total.quantity += quantity;
    });
    return Array.from(totals.values()).map(total => ({
      unit: total.unit,
      quantity: total.missing ? null : total.quantity,
      missing: total.missing,
      sourceUnits: Array.from(total.sourceUnits)
    }));
  }
  function parseNumber(value) {
    if (value == null || String(value).trim() === '') return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    let text = String(value).replace(/[\s\u00a0]/g, '');
    if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(text)) text = text.replace(/\./g, '').replace(',', '.');
    else text = text.replace(',', '.');
    const number = Number(text);
    return Number.isFinite(number) ? number : null;
  }
  function parseDate(value) {
    if (value == null || value === '') return '';
    if (typeof value === 'number' && Number.isFinite(value) && value > 20000 && value < 80000) {
      const date = new Date(Math.round(value * 86400000) + Date.UTC(1899, 11, 30));
      return date.toISOString().slice(0, 10);
    }
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
    const text = String(value).trim();
    let match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (match) return validDate(+match[1], +match[2], +match[3]);
    match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
    return match ? validDate(+match[3], +match[2], +match[1]) : '';
  }
  function validDate(year, month, day) {
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
      ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : '';
  }
  function parseClock(value) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      const fractionalDay = value % 1;
      return Math.round(fractionalDay * 86400000);
    }
    if (value instanceof Date && Number.isFinite(value.getTime())) {
      return ((value.getHours() * 60 + value.getMinutes()) * 60 + value.getSeconds()) * 1000;
    }
    const match = String(value == null ? '' : value).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!match || +match[1] > 23 || +match[2] > 59 || +(match[3] || 0) > 59) return null;
    return ((+match[1] * 60 + +match[2]) * 60 + +(match[3] || 0)) * 1000;
  }
  function durationMinutes(day, start, end, endDay) {
    const startClock = parseClock(start), endClock = parseClock(end);
    const startDate = parseDate(day), endDate = parseDate(endDay) || startDate;
    if (!startDate || !endDate || startClock == null || endClock == null) return null;
    const startAt = Date.parse(`${startDate}T00:00:00Z`) + startClock;
    let endAt = Date.parse(`${endDate}T00:00:00Z`) + endClock;
    if (!endDay && endAt < startAt) endAt += 86400000;
    const duration = (endAt - startAt) / 60000;
    return duration >= 0 && Number.isFinite(duration) ? duration : null;
  }

  const movementTypes = new Map([
    ['transfert interne', { label: 'TRANSFERT INTERNE', flow: 'in' }],
    ['transfer intern', { label: 'TRANSFERT INTERNE', flow: 'in' }],
    ['transfer interne', { label: 'TRANSFERT INTERNE', flow: 'in' }],
    ['transfert interne transfer intern', { label: 'TRANSFERT INTERNE', flow: 'in' }],
    ['transfert organization', { label: 'TRANSFERT ORGANISATION', flow: 'out' }],
    ['transfert organisation', { label: 'TRANSFERT ORGANISATION', flow: 'out' }],
    ['transfer organization', { label: 'TRANSFERT ORGANISATION', flow: 'out' }],
    ['transfer organisation', { label: 'TRANSFERT ORGANISATION', flow: 'out' }],
    ['vente client', { label: 'VENTE CLIENT', flow: 'out' }]
  ]);
  function classifyMovement(type, signedQuantity) {
    const originalType = String(type == null ? '' : type).trim();
    const normalizedType = normalize(originalType).replace(/[’']/g, ' ').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const known = movementTypes.get(normalizedType);
    const quantity = parseNumber(signedQuantity);
    if (quantity == null) return { originalType, type: known ? known.label : originalType, quantity: null, flow: '', needsReview: true, expectedFlow: known ? known.flow : '' };
    const signFlow = quantity > 0 ? 'in' : quantity < 0 ? 'out' : '';
    const mismatch = !!(known && quantity !== 0 && signFlow !== known.flow);
    return {
      originalType,
      type: known ? known.label : originalType || 'Type inconnu',
      quantity,
      amount: Math.abs(quantity),
      expectedFlow: known ? known.flow : '',
      signFlow,
      flow: quantity === 0 || mismatch ? '' : (known ? known.flow : signFlow),
      needsReview: mismatch,
      known: !!known
    };
  }
  function classifyStock(quantity, unit, threshold, completeExtraction, present) {
    if (present === false) return completeExtraction ? 'Rupture totale' : 'Stock inconnu';
    const amount = parseNumber(quantity);
    if (amount == null) return 'Stock inconnu';
    if (normalizeUnit(unit) !== 'CTN') return 'Unité non comparable';
    if (amount < 0) return 'Quantité invalide';
    if (amount === 0) return 'Rupture totale';
    if (amount < threshold) return 'Stock faible';
    return 'Disponible';
  }
  function calculateStockSnapshot(products, stockRows, options) {
    const settings = options || {};
    const clientId = String(settings.clientId || '');
    const threshold = parseNumber(settings.threshold) == null ? 60 : parseNumber(settings.threshold);
    if (threshold < 0) throw new Error('Le seuil CTN ne peut pas être négatif.');
    const references = new Map();
    (products || []).forEach(product => {
      if (!product || String(product.clientId || '') !== clientId || product.active === false || product.isActive === false) return;
      const code = cleanCode(product.code);
      if (!code) return;
      const key = `${clientId}\u0000${code}`;
      if (!references.has(key)) references.set(key, Object.assign({}, product, { code }));
    });
    const stockByCode = new Map();
    (stockRows || []).forEach(row => {
      if (!row || String(row.clientId || '') !== clientId) return;
      const code = cleanCode(row.productCode == null ? row.code : row.productCode);
      if (!code) return;
      const key = `${clientId}\u0000${code}`;
      if (!stockByCode.has(key)) stockByCode.set(key, []);
      stockByCode.get(key).push(row);
    });
    const stockSummary = rows => {
      let quantity = 0, validCtnRows = 0;
      const sourceUnits = new Set(), issues = new Set();
      rows.forEach(row => {
        const sourceUnit = String(row.unitOriginal == null ? row.unit || '' : row.unitOriginal).trim();
        if (sourceUnit) sourceUnits.add(sourceUnit);
        const unit = normalizeUnit(row.unit || sourceUnit);
        const amount = parseNumber(row.quantity);
        if (unit !== 'CTN') {
          issues.add(`Unité non convertible : ${sourceUnit || 'manquante'}`);
          return;
        }
        if (amount == null) {
          issues.add('Quantité manquante ou invalide');
          return;
        }
        quantity += amount;
        validCtnRows += 1;
        if (amount < 0) issues.add('Quantité négative');
      });
      return {
        quantity: validCtnRows ? quantity : null,
        sourceUnits: Array.from(sourceUnits).sort(),
        issues: Array.from(issues)
      };
    };
    const makeResult = (code, product, rows) => {
      const summary = stockSummary(rows);
      let status;
      if (!rows.length) status = settings.complete ? 'Rupture' : 'Non vérifiable';
      else if (summary.issues.length) status = 'Anomalie à vérifier';
      else {
        const classification = classifyStock(summary.quantity, 'CTN', threshold);
        status = classification === 'Rupture totale' ? 'Rupture' : classification;
      }
      return {
        clientId, client: String(settings.clientName || ''), code,
        description: product && product.description || rows[0] && rows[0].description || '',
        quantity: rows.length ? summary.quantity : settings.complete ? 0 : null,
        status, presence: rows.length ? 'Présent' : 'Absent',
        stockDate: String(settings.stockDate || ''), sourceUnits: summary.sourceUnits,
        rowCount: rows.length, issues: summary.issues, inReference: !!product
      };
    };
    const rows = [];
    references.forEach((product, key) => rows.push(makeResult(product.code, product, stockByCode.get(key) || [])));
    stockByCode.forEach((stockRowsForCode, key) => {
      if (references.has(key)) return;
      const code = key.slice(key.indexOf('\u0000') + 1);
      const row = makeResult(code, null, stockRowsForCode);
      row.status = 'Hors référentiel';
      rows.push(row);
    });
    const referenceRows = rows.filter(row => row.inReference);
    const counts = referenceRows.reduce((result, row) => {
      if (row.status === 'Rupture') result.rupture += 1;
      else if (row.status === 'Stock faible') result.low += 1;
      else if (row.status === 'Disponible') result.available += 1;
      else if (row.status === 'Non vérifiable') result.nonVerifiable += 1;
      else if (row.status === 'Anomalie à vérifier') result.anomalies += 1;
      return result;
    }, { rupture: 0, low: 0, available: 0, nonVerifiable: 0, anomalies: 0 });
    return Object.assign({
      clientId,
      stockDate: String(settings.stockDate || ''),
      totalReferences: referenceRows.length,
      evaluable: counts.rupture + counts.low + counts.available,
      unreferenced: rows.length - referenceRows.length,
      rows
    }, counts);
  }
  function rotationCategory(outbound, thresholds) {
    const amount = Number(outbound) || 0;
    if (amount === 0) return 'Sans sortie';
    if (amount <= thresholds.veryLow) return 'Très faible rotation';
    if (amount <= thresholds.low) return 'Faible rotation';
    if (amount <= thresholds.medium) return 'Rotation moyenne';
    return 'Forte rotation';
  }
  function percentage(numerator, denominator) {
    if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return null;
    return numerator / denominator * 100;
  }
  function durationSummary(rows, limit) {
    const valid = rows.filter(row => row.durationMinutes != null && Number.isFinite(Number(row.durationMinutes)));
    const within = valid.filter(row => Number(row.durationMinutes) <= limit).length;
    const exceeded = valid.length - within;
    return { total: rows.length, valid: valid.length, missing: rows.length - valid.length, within, exceeded };
  }
  function operationKey(row) {
    const parts = [normalize(row.clientId || row.client), row.date || '', normalize(row.kind), cleanCode(row.number)];
    if (!parts[3]) parts.push(row.id || '');
    return parts.join('|');
  }
  function withoutExistingOperations(existingRows, candidates) {
    const existing = new Set(existingRows.map(operationKey));
    const duplicateKeys = new Set();
    const accepted = candidates.filter(row => {
      const key = operationKey(row);
      if (!existing.has(key)) return true;
      duplicateKeys.add(key);
      return false;
    });
    return { accepted, duplicateKeys: Array.from(duplicateKeys) };
  }
  function uniqueOperations(rows) {
    const groups = new Map();
    rows.forEach(row => {
      const key = operationKey(row);
      if (!groups.has(key)) groups.set(key, {
        key, date: row.date, client: row.client, clientId: row.clientId, kind: row.kind, number: row.number || '',
        status: row.status || '',
        shift: row.shift || '', shifts: new Set(), rows: [], qty: 0, validQty: 0,
        reworkedQty: 0, validReworkedQty: 0,
        startTime: row.startTime || '', endTime: row.endTime || '',
        durationMinutes: row.durationMinutes == null ? null : row.durationMinutes,
        durationMissing: row.durationMinutes == null
      });
      const operation = groups.get(key);
      operation.rows.push(row);
      if (row.status && (!operation.status || normalize(row.status) === 'chargee')) operation.status = row.status;
      if (row.shift) operation.shifts.add(row.shift);
      if (!operation.shift && row.shift) operation.shift = row.shift;
      if (!operation.startTime && row.startTime) operation.startTime = row.startTime;
      if (!operation.endTime && row.endTime) operation.endTime = row.endTime;
      if (row.qty != null) {
        operation.qty += row.qty;
        operation.validQty += 1;
      }
      if (row.reworkedQty != null) {
        operation.reworkedQty += row.reworkedQty;
        operation.validReworkedQty += 1;
      }
      if (operation.durationMinutes == null && row.durationMinutes != null) operation.durationMinutes = row.durationMinutes;
      operation.durationMissing = operation.durationMinutes == null;
    });
    return Array.from(groups.values()).map(operation => {
      const sourceRows = new Map();
      operation.rows.forEach(row => {
        const source = row.importId || row.id;
        if (!sourceRows.has(source)) sourceRows.set(source, new Map());
        const signature = JSON.stringify([
          row.partner, row.qty, row.status, row.shift, row.shiftUnload, row.shiftPut,
          row.shiftPrep, row.comment, row.durationMinutes, row.reworkedQty
        ]);
        const counts = sourceRows.get(source);
        counts.set(signature, (counts.get(signature) || 0) + 1);
      });
      const maxCounts = new Map();
      sourceRows.forEach(counts => counts.forEach((count, signature) => {
        maxCounts.set(signature, Math.max(maxCounts.get(signature) || 0, count));
      }));
      const seen = new Map();
      operation.rows = operation.rows.filter(row => {
        const signature = JSON.stringify([
          row.partner, row.qty, row.status, row.shift, row.shiftUnload, row.shiftPut,
          row.shiftPrep, row.comment, row.durationMinutes, row.reworkedQty
        ]);
        const next = (seen.get(signature) || 0) + 1;
        seen.set(signature, next);
        return next <= maxCounts.get(signature);
      });
      operation.qty = 0;
      operation.validQty = 0;
      operation.reworkedQty = 0;
      operation.validReworkedQty = 0;
      operation.rows.forEach(row => {
        if (row.qty != null) {
          operation.qty += row.qty;
          operation.validQty += 1;
        }
        if (row.reworkedQty != null) {
          operation.reworkedQty += row.reworkedQty;
          operation.validReworkedQty += 1;
        }
      });
      return operation;
    });
  }

  function headerSignal(headers) {
    const keys = (headers || []).map(header => normalize(header));
    const has = candidates => candidates.some(candidate => keys.includes(normalize(candidate)));
    return {
      reception: (
        (has(['Quantité réc', 'Quantite rec']) ? 5 : 0) +
        (has(['Quantité Pal refaite', 'Quantité palettes refaites', 'Palettes refaites', 'Nombre de palettes refaites']) ? 4 : 0) +
        (has(['Heure pointage']) ? 3 : 0) +
        (has(['Fournisseur']) ? 2 : 0) +
        (has(['Etat de réception', 'État de réception']) ? 2 : 0)
      ),
      expedition: (
        (has(['PLT']) ? 5 : 0) +
        (has(['Ville']) ? 2 : 0) +
        (has(['Heure Entrée Quai']) ? 3 : 0) +
        (has(['Shift de Chargement']) ? 3 : 0) +
        (has(['Shift de Préparation']) ? 2 : 0)
      )
    };
  }

  function detectOperationSheetKind(sheetName, headers) {
    const signal = headerSignal(headers);
    const name = normalize(sheetName);
    if (name.includes('reception') || name.includes('rec')) signal.reception += 4;
    if (name.includes('expedition') || name.includes('exp')) signal.expedition += 4;
    if (signal.reception >= 7 && signal.reception > signal.expedition) return 'REC';
    if (signal.expedition >= 7 && signal.expedition > signal.reception) return 'EXP';
    if (signal.reception >= 5 && signal.expedition >= 5) return 'MIXED';
    return '';
  }

  function detectOperationRowKind(headers, row, sheetKind) {
    const keys = (headers || []).map(header => normalize(header));
    const index = candidates => {
      for (const candidate of candidates) {
        const position = keys.indexOf(normalize(candidate));
        if (position >= 0) return position;
      }
      return -1;
    };
    const receptionQuantity = index(['Quantité réc', 'Quantite rec']);
    const reworkedQuantity = index(['Quantité Pal refaite', 'Quantité palettes refaites', 'Palettes refaites', 'Nombre de palettes refaites']);
    const pointage = index(['Heure pointage']);
    const supplier = index(['Fournisseur']);
    const expeditionQuantity = index(['PLT']);
    const city = index(['Ville']);
    const entryDock = index(['Heure Entrée Quai']);
    const receptionScore = (receptionQuantity >= 0 ? 4 : 0) +
      (reworkedQuantity >= 0 ? 3 : 0) +
      (pointage >= 0 && row[pointage] != null && String(row[pointage]).trim() !== '' ? 3 : 0) +
      (supplier >= 0 && row[supplier] != null && String(row[supplier]).trim() !== '' ? 2 : 0);
    const expeditionScore = (expeditionQuantity >= 0 ? 4 : 0) +
      (city >= 0 && row[city] != null && String(row[city]).trim() !== '' ? 2 : 0) +
      (entryDock >= 0 && row[entryDock] != null && String(row[entryDock]).trim() !== '' ? 3 : 0);
    if (receptionScore >= 5 && receptionScore > expeditionScore) return 'REC';
    if (expeditionScore >= 5 && expeditionScore > receptionScore) return 'EXP';
    if (sheetKind === 'REC' || sheetKind === 'EXP') return sheetKind;
    return '';
  }

  function reworkedPalletStats(rows) {
    const receptions = rows.filter(row => row.kind === 'REC');
    const withReceived = receptions.filter(row => row.qty != null);
    const withReworked = receptions.filter(row => row.reworkedQty != null);
    const received = withReceived.reduce((sum, row) => sum + row.qty, 0);
    const reworked = withReworked.reduce((sum, row) => sum + row.reworkedQty, 0);
    const complete = receptions.length > 0 && withReceived.length === receptions.length &&
      withReworked.length === receptions.length && received > 0;
    return {
      receptions: receptions.length,
      received,
      reworked,
      missingReworked: receptions.length - withReworked.length,
      missingReceived: receptions.length - withReceived.length,
      rate: complete ? percentage(reworked, received) : null
    };
  }

  return { normalize, cleanCode, normalizeUnit, aggregateQuantitiesByUnit, parseNumber, parseDate, parseClock, durationMinutes, classifyMovement, classifyStock, calculateStockSnapshot, rotationCategory, percentage, durationSummary, operationKey, withoutExistingOperations, uniqueOperations, detectOperationSheetKind, detectOperationRowKind, reworkedPalletStats };

  return { normalize, cleanCode, normalizeUnit, aggregateQuantitiesByUnit, parseNumber, parseDate, parseClock, durationMinutes, classifyMovement, classifyStock, calculateStockSnapshot, rotationCategory, percentage, durationSummary, operationKey, withoutExistingOperations, uniqueOperations };
});
