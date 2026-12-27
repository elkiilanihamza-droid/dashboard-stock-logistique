(function (root) {
  'use strict';

  function parseISO(value) {
    const text = String(value == null ? '' : value).trim();
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return '';
    const date = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]));
    if (date.getUTCFullYear() !== +match[1] || date.getUTCMonth() !== +match[2] - 1 || date.getUTCDate() !== +match[3]) return '';
    return `${match[1]}-${match[2]}-${match[3]}`;
  }

  function todayISO() {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function addDays(iso, amount) {
    const base = parseISO(iso) || todayISO();
    const date = new Date(`${base}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  }

  function monthStart(iso) {
    return `${parseISO(iso).slice(0, 7)}-01`;
  }

  function monthEnd(iso) {
    const base = parseISO(iso) || todayISO();
    const date = new Date(Date.UTC(+base.slice(0, 4), +base.slice(5, 7), 0));
    return date.toISOString().slice(0, 10);
  }

  function previousMonthStart(iso) {
    const base = parseISO(iso) || todayISO();
    const date = new Date(Date.UTC(+base.slice(0, 4), +base.slice(5, 7) - 2, 1));
    return date.toISOString().slice(0, 10);
  }

  function previousMonthEnd(iso) {
    const base = parseISO(iso) || todayISO();
    const date = new Date(Date.UTC(+base.slice(0, 4), +base.slice(5, 7) - 1, 0));
    return date.toISOString().slice(0, 10);
  }

  function rangeForPreset(preset, anchor, customFrom, customTo) {
    const base = parseISO(anchor) || todayISO();
    switch (preset) {
      case 'today': return { from: base, to: base };
      case 'yesterday': return { from: addDays(base, -1), to: addDays(base, -1) };
      case 'week': {
        const date = new Date(`${base}T12:00:00Z`);
        const monday = date.getUTCDate() - ((date.getUTCDay() + 6) % 7);
        date.setUTCDate(monday);
        const from = date.toISOString().slice(0, 10);
        date.setUTCDate(date.getUTCDate() + 6);
        return { from, to: date.toISOString().slice(0, 10) };
      }
      case 'month': return { from: monthStart(base), to: monthEnd(base) };
      case 'previous-month': return { from: previousMonthStart(base), to: previousMonthEnd(base) };
      case 'year': return { from: `${base.slice(0, 4)}-01-01`, to: `${base.slice(0, 4)}-12-31` };
      case 'custom': return { from: parseISO(customFrom), to: parseISO(customTo) };
      default: return { from: '', to: '' };
    }
  }

  function previousRange(range) {
    if (!range || !range.from || !range.to) return { from: '', to: '' };
    const start = new Date(`${range.from}T12:00:00Z`);
    const end = new Date(`${range.to}T12:00:00Z`);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end < start) return { from: '', to: '' };
    const length = Math.round((end - start) / 86400000) + 1;
    const previousEnd = new Date(start);
    previousEnd.setUTCDate(previousEnd.getUTCDate() - 1);
    const previousStart = new Date(previousEnd);
    previousStart.setUTCDate(previousStart.getUTCDate() - length + 1);
    return { from: previousStart.toISOString().slice(0, 10), to: previousEnd.toISOString().slice(0, 10) };
  }

  function inRange(date, range) {
    const iso = parseISO(date);
    if (!range || (!range.from && !range.to)) return true;
    if (!iso) return false;
    return (!range.from || iso >= range.from) && (!range.to || iso <= range.to);
  }

  function percentage(numerator, denominator) {
    const a = Number(numerator);
    const b = Number(denominator);
    return Number.isFinite(a) && Number.isFinite(b) && b > 0 ? a / b * 100 : null;
  }

  function changePercentage(current, previous) {
    const c = Number(current);
    const p = Number(previous);
    if (!Number.isFinite(c) || !Number.isFinite(p) || p === 0) return null;
    return (c - p) / Math.abs(p) * 100;
  }

  function uniqueOperations(rows) {
    const groups = new Map();
    (rows || []).forEach(row => {
      if (!row) return;
      const key = [String(row.clientId || row.client || ''), row.date || '', String(row.kind || ''), String(row.number || row.id || '')].join('|');
      if (!groups.has(key)) groups.set(key, Object.assign({}, row, { rows: [], qty: 0, validQty: 0 }));
      const operation = groups.get(key);
      operation.rows.push(row);
      if (row.qty != null) {
        operation.qty += Number(row.qty);
        operation.validQty += 1;
      }
    });
    return Array.from(groups.values());
  }

  function bucketKey(date, grain) {
    const iso = parseISO(date);
    if (!iso) return '';
    if (grain === 'month') return iso.slice(0, 7);
    if (grain === 'week') {
      const value = new Date(`${iso}T12:00:00Z`);
      value.setUTCDate(value.getUTCDate() - ((value.getUTCDay() + 6) % 7));
      return value.toISOString().slice(0, 10);
    }
    return iso;
  }

  function trend(rows, dateProperty, grain, quantityProperty) {
    const labels = new Map();
    (rows || []).forEach(row => {
      const key = bucketKey(row[dateProperty], grain);
      if (!key) return;
      if (!labels.has(key)) labels.set(key, { count: 0, quantity: 0 });
      const item = labels.get(key);
      item.count += 1;
      if (quantityProperty && row[quantityProperty] != null) item.quantity += Number(row[quantityProperty]) || 0;
    });
    return Array.from(labels.entries()).sort((a, b) => a[0].localeCompare(b[0]))
      .map(([label, value]) => ({ label, count: value.count, quantity: value.quantity }));
  }

  function sum(rows, property) {
    return (rows || []).reduce((total, row) => {
      const value = row && row[property] != null ? Number(row[property]) : null;
      return value != null && Number.isFinite(value) ? total + value : total;
    }, 0);
  }

  function rank(rows, property, labelProperty, limit) {
    const map = new Map();
    (rows || []).forEach(row => {
      const label = String(row[labelProperty] || row[property] || 'Non renseigné').trim() || 'Non renseigné';
      if (!map.has(label)) map.set(label, { label, count: 0, quantity: 0 });
      const item = map.get(label);
      item.count += 1;
      if (row.quantity != null) item.quantity += Number(row.quantity) || 0;
      if (row.qty != null) item.quantity += Number(row.qty) || 0;
      if (row.amount != null) item.quantity += Number(row.amount) || 0;
    });
    return Array.from(map.values()).sort((a, b) => b.quantity - a.quantity || b.count - a.count).slice(0, limit || 10);
  }

  root.KpiEngine = {
    parseISO, todayISO, addDays, rangeForPreset, previousRange, inRange, percentage,
    changePercentage, uniqueOperations, bucketKey, trend, sum, rank
  };
})(typeof window !== 'undefined' ? window : globalThis);
