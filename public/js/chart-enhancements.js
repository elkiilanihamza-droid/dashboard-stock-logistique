(function () {
  'use strict';

  function valueOf(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function number(value) {
    const n = valueOf(value);
    return n === null ? 'Non disponible' : n.toLocaleString('fr-FR', { maximumFractionDigits: 10 });
  }

  function percentages(values) {
    const source = (values || []).map(valueOf);
    const total = source.reduce((sum, value) => sum + (value === null ? 0 : value), 0);
    if (!Number.isFinite(total) || total === 0) return source.map(() => null);

    const exact = source.map(value => value === null ? null : value / total * 1000);
    const rounded = exact.map(value => value === null ? null : Math.floor(value));
    const remaining = 1000 - rounded.reduce((sum, value) => sum + (value === null ? 0 : value), 0);
    const order = exact.map((value, index) => ({ index, fraction: value === null ? -Infinity : value - rounded[index] }))
      .filter(item => item.fraction !== -Infinity)
      .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    for (let i = 0; i < remaining; i++) rounded[order[i % order.length].index]++;
    return rounded.map(value => value === null ? null : value / 10);
  }

  function percent(value) {
    return value === null || value === undefined ? '—' : value.toFixed(1).replace('.', ',') + ' %';
  }

  function isCircular(chart) {
    return chart.config.type === 'pie' || chart.config.type === 'doughnut';
  }

  function series(chart, datasetIndex) {
    const dataset = chart.data.datasets[datasetIndex];
    const visible = chart.isDatasetVisible(datasetIndex);
    const values = (dataset.data || []).map((value, index) =>
      visible && (!isCircular(chart) || chart.getDataVisibility(index)) ? valueOf(value) : null);
    return { values, percentages: percentages(values) };
  }

  function info(chart, datasetIndex, dataIndex) {
    const dataset = chart.data.datasets[datasetIndex];
    const data = series(chart, datasetIndex);
    return {
      label: String((chart.data.labels || [])[dataIndex] ?? ''),
      value: valueOf((dataset.data || [])[dataIndex]),
      percentage: data.percentages[dataIndex],
      visible: chart.isDatasetVisible(datasetIndex) && (!isCircular(chart) || chart.getDataVisibility(dataIndex))
    };
  }

  function makeDetails(chart) {
    const wrap = chart.canvas.parentNode;
    const details = document.createElement('div');
    details.className = 'chart-details';
    wrap.insertAdjacentElement('afterend', details);
    chart.$analyticsDetails = details;
  }

  function renderDetails(chart) {
    const details = chart.$analyticsDetails;
    if (!details) return;
    details.replaceChildren();
    const note = document.createElement('p');
    note.className = 'chart-details-note';
    note.textContent = 'Part du total des valeurs affichées, calculée séparément pour chaque série ; ce n’est pas nécessairement un taux métier. Total nul : part indisponible.';
    details.appendChild(note);
    const list = document.createElement('div');
    list.className = 'chart-details-list';
    details.appendChild(list);

    chart.data.datasets.forEach((dataset, datasetIndex) => {
      const data = series(chart, datasetIndex);
      (chart.data.labels || []).forEach((label, index) => {
        const row = document.createElement('div');
        row.className = 'chart-detail-row';
        const visible = chart.isDatasetVisible(datasetIndex) && (!isCircular(chart) || chart.getDataVisibility(index));
        if (!visible) row.classList.add('is-hidden');
        const name = document.createElement(isCircular(chart) ? 'button' : 'span');
        name.className = 'chart-detail-name';
        if (isCircular(chart)) {
          name.type = 'button';
          name.setAttribute('aria-pressed', String(visible));
          name.title = 'Afficher ou masquer cette catégorie';
          name.addEventListener('click', () => { chart.toggleDataVisibility(index); chart.update(); });
        }
        const swatch = document.createElement('span');
        swatch.className = 'chart-detail-swatch';
        const style = chart.getDatasetMeta(datasetIndex).controller.getStyle(index);
        if (typeof style.backgroundColor === 'string') swatch.style.backgroundColor = style.backgroundColor;
        const text = document.createElement('span');
        text.textContent = (chart.data.datasets.length > 1 ? (dataset.label || 'Série ' + (datasetIndex + 1)) + ' — ' : '') + String(label);
        name.append(swatch, text);
        const amount = document.createElement('span');
        amount.className = 'chart-detail-value';
        amount.textContent = number((dataset.data || [])[index]) + ' · ' + (visible ? percent(data.percentages[index]) : 'masqué');
        row.append(name, amount);
        list.appendChild(row);
      });
    });
  }

  const dataLabelPlugin = {
    id: 'analyticsDataLabels',
    afterInit(chart) { makeDetails(chart); },
    afterUpdate(chart) { renderDetails(chart); },
    afterDestroy(chart) {
      if (chart.$analyticsDetails) chart.$analyticsDetails.remove();
    },
    afterDatasetsDraw(chart) {
      const ctx = chart.ctx;
      const occupied = [];
      const style = getComputedStyle(document.documentElement);
      ctx.save();
      ctx.font = '600 11px ' + (style.getPropertyValue('--font').trim() || 'Arial');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      chart.data.datasets.forEach((dataset, datasetIndex) => {
        if (!chart.isDatasetVisible(datasetIndex)) return;
        const data = series(chart, datasetIndex);
        const meta = chart.getDatasetMeta(datasetIndex);
        meta.data.forEach((element, index) => {
          const value = data.values[index];
          if (value === null || element.hidden || element.skip) return;
          const lines = [number(value), percent(data.percentages[index])];
          const width = Math.max(...lines.map(text => ctx.measureText(text).width)) + 6;
          const height = 26;
          let x, y;
          if (isCircular(chart)) {
            const arc = element.getProps(['x', 'y', 'startAngle', 'endAngle', 'innerRadius', 'outerRadius'], false);
            const radius = (arc.innerRadius + arc.outerRadius) / 2;
            if ((arc.endAngle - arc.startAngle) * radius < width + 8 || arc.outerRadius - arc.innerRadius < height + 6) return;
            const angle = (arc.startAngle + arc.endAngle) / 2;
            x = arc.x + Math.cos(angle) * radius;
            y = arc.y + Math.sin(angle) * radius;
          } else {
            const pos = element.tooltipPosition();
            if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;
            if (chart.options.indexAxis === 'y' && meta.type === 'bar') {
              x = pos.x + (value < 0 ? -1 : 1) * (width / 2 + 5);
              y = pos.y;
            } else {
              x = pos.x;
              y = pos.y + (value < 0 && meta.type === 'bar' ? 1 : -1) * (height / 2 + 5);
            }
          }
          const box = { left: x - width / 2, right: x + width / 2, top: y - height / 2, bottom: y + height / 2 };
          if (box.left < 0 || box.right > chart.width || box.top < 0 || box.bottom > chart.height ||
              occupied.some(other => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top)) return;
          occupied.push(box);
          ctx.fillStyle = isCircular(chart) ? '#fff' : (style.getPropertyValue('--ink').trim() || '#1f2a44');
          if (isCircular(chart)) { ctx.strokeStyle = 'rgba(20,31,48,.65)'; ctx.lineWidth = 3; }
          lines.forEach((text, line) => {
            const lineY = y + (line === 0 ? -6 : 6);
            if (isCircular(chart)) ctx.strokeText(text, x, lineY);
            ctx.fillText(text, x, lineY);
          });
        });
      });
      ctx.restore();
    }
  };

  function enhanceConfig(cfg) {
    const copy = cfg;
    copy.options = copy.options || {};
    copy.options.responsive = true;
    copy.options.maintainAspectRatio = false;
    copy.options.animation = Object.assign({ duration: 400 }, copy.options.animation || {});
    copy.options.layout = copy.options.layout || {};
    const padding = copy.options.layout.padding;
    const extra = copy.options.indexAxis === 'y' ? { top: 35, right: 110, bottom: 10, left: 10 } : { top: 35, right: 12, bottom: 10, left: 12 };
    copy.options.layout.padding = Object.assign(extra, typeof padding === 'number' ? { top: padding, right: padding, bottom: padding, left: padding } : padding || {});
    copy.options.plugins = copy.options.plugins || {};
    const tooltip = copy.options.plugins.tooltip || {};
    copy.options.plugins.tooltip = Object.assign({
      backgroundColor: 'rgba(18, 28, 45, 0.96)', titleFont: { size: 13, weight: '600' },
      bodyFont: { size: 12 }, padding: 12, cornerRadius: 8, displayColors: true
    }, tooltip, {
      callbacks: Object.assign({}, tooltip.callbacks || {}, {
        title(items) { return items && items.length ? items[0].label || '' : ''; },
        label(context) {
          const item = info(context.chart, context.datasetIndex, context.dataIndex);
          const name = context.dataset.label || item.label;
          return name + ' : ' + number(item.value) + ' · part ' + percent(item.percentage);
        }
      })
    });
    if (copy.type === 'pie' || copy.type === 'doughnut') {
      copy.options.plugins.legend = Object.assign({}, copy.options.plugins.legend || {}, { display: false });
    }
    if (!(copy.plugins || []).some(plugin => plugin.id === dataLabelPlugin.id)) {
      copy.plugins = (copy.plugins || []).concat(dataLabelPlugin);
    }
    return copy;
  }

  window.ChartAnalytics = { number, percentages, enhanceConfig };
})();
