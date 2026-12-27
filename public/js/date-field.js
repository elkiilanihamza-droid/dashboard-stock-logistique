(function (root) {
  'use strict';

  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function parseISO(value) {
    const match = String(value == null ? '' : value).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return '';
    const result = validISO(+match[1], +match[2], +match[3]);
    return result;
  }

  function validISO(year, month, day) {
    if (year < 1000 || year > 9999) return '';
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
    return `${year}-${pad(month)}-${pad(day)}`;
  }

  function isoToFR(value) {
    const iso = parseISO(value);
    if (!iso) return '';
    const [year, month, day] = iso.split('-');
    return `${day}/${month}/${year}`;
  }

  function parseFR(value) {
    const text = String(value == null ? '' : value).trim();
    const match = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!match) return '';
    return validISO(+match[3], +match[2], +match[1]);
  }

  function formatDigits(value) {
    let digits = String(value == null ? '' : value).replace(/\D/g, '').slice(0, 8);
    if (digits.length > 4) return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
    if (digits.length > 2) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
    return digits;
  }

  function escapeHTML(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
  }

  function render(id, isoValue, allowEmpty) {
    const iso = parseISO(isoValue);
    const fr = isoToFR(iso);
    return `<span class="date-fr-field"><input type="text" id="${escapeHTML(id)}" class="date-fr-input" value="${escapeHTML(fr)}" placeholder="JJ/MM/AAAA" inputmode="numeric" maxlength="10" autocomplete="off" aria-describedby="${escapeHTML(id)}Msg" ${allowEmpty ? '' : 'required'}><input type="date" id="${escapeHTML(id)}Calendar" class="date-native-picker" value="${escapeHTML(iso)}" aria-label="Ouvrir le calendrier"><small id="${escapeHTML(id)}Msg" class="date-fr-message" role="alert"></small></span>`;
  }

  function bind(root, id, callback, allowEmpty) {
    const host = root || document;
    const text = host.querySelector('#' + id);
    const calendar = host.querySelector('#' + id + 'Calendar');
    const message = host.querySelector('#' + id + 'Msg');
    if (!text || !calendar) return null;

    const setResult = iso => {
      text.dataset.iso = iso || '';
      text.setAttribute('aria-invalid', iso || (allowEmpty && text.value === '') ? 'false' : 'true');
      if (message) message.textContent = '';
      if (typeof callback === 'function') callback(iso);
    };

    text.oninput = () => {
      text.value = formatDigits(text.value);
      text.dataset.iso = '';
      text.setAttribute('aria-invalid', 'false');
      if (message) message.textContent = '';
      calendar.value = parseFR(text.value) || '';
      const iso = parseFR(text.value);
      if (iso) setResult(iso);
    };

    const validate = () => {
      if (text.value.trim() === '' && allowEmpty) {
        setResult('');
        return;
      }
      const iso = parseFR(text.value);
      if (!iso) {
        text.dataset.iso = '';
        text.setAttribute('aria-invalid', 'true');
        if (message) message.textContent = 'Date invalide. Saisissez JJ/MM/AAAA, par exemple 27/12/2026.';
        return;
      }
      text.value = isoToFR(iso);
      calendar.value = iso;
      setResult(iso);
    };

    text.onchange = validate;
    text.onblur = validate;
    calendar.onchange = () => {
      const iso = parseISO(calendar.value);
      if (!iso) {
        text.dataset.iso = '';
        text.value = '';
        text.setAttribute('aria-invalid', 'true');
        if (message) message.textContent = 'Date invalide. Sélectionnez une date valide.';
        return;
      }
      text.value = isoToFR(iso);
      setResult(iso);
    };

    const initial = text.value ? parseFR(text.value) : (allowEmpty ? '' : parseISO(calendar.value));
    text.dataset.iso = initial || '';
    text.setAttribute('aria-invalid', 'false');
    return { text, calendar, message, validate, getISO: () => text.dataset.iso || '' };
  }

  function getISO(root, id) {
    const host = root || document;
    const text = host.querySelector('#' + id);
    return text && text.dataset.iso ? text.dataset.iso : '';
  }

  root.FrenchDateField = {
    parseISO, isoToFR, parseFR, formatDigits, render, bind, getISO
  };
})(typeof window !== 'undefined' ? window : globalThis);
