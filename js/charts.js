import { escapeHtml, formatMoney, sanitizeColor } from './state.js';

function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function pieSlicePath(cx, cy, r, startAngle, endAngle) {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle <= 180 ? '0' : '1';
  return `M ${cx} ${cy} L ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)} Z`;
}

/**
 * Pure offline SVG Pie Chart for category spending breakdown.
 */
export function renderPieChart(segments, total, currency, hideAmounts = false) {
  if (!segments.length || total <= 0) {
    return `<div class="empty-state" style="padding:20px 10px"><p style="margin:0">No expenses yet for this month.</p></div>`;
  }

  const size = 210;
  const cx = size / 2;
  const cy = size / 2;
  const r = 92;

  let currentAngle = 0;
  const slices = segments
    .map((seg) => {
      const frac = seg.total / total;
      const sweep = Math.max(frac * 360, 0.5);
      const col = sanitizeColor(seg.color);
      const titleMoney = hideAmounts ? '••••' : formatMoney(seg.total, currency);
      if (segments.length === 1 || sweep >= 359.9) {
        return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${escapeHtml(col)}" stroke="var(--bg-elevated)" stroke-width="2">
          <title>${escapeHtml(seg.name)}: ${escapeHtml(titleMoney)} (100%)</title>
        </circle>`;
      }
      const d = pieSlicePath(cx, cy, r, currentAngle, currentAngle + sweep);
      currentAngle += sweep;
      return `<path d="${d}" fill="${escapeHtml(col)}" stroke="var(--bg-elevated)" stroke-width="2">
        <title>${escapeHtml(seg.name)}: ${escapeHtml(titleMoney)} (${(frac * 100).toFixed(1)}%)</title>
      </path>`;
    })
    .join('');

  const legend = segments
    .map((seg) => {
      const pct = Math.round((seg.total / total) * 100);
      const col = sanitizeColor(seg.color);
      const money = hideAmounts ? '••••' : formatMoney(seg.total, currency);
      return `
        <div class="legend-item">
          <div class="legend-left">
            <span class="legend-dot" style="background:${escapeHtml(col)}"></span>
            <span class="legend-name">${escapeHtml(seg.emoji)} ${escapeHtml(seg.name)}</span>
          </div>
          <span class="legend-right">
            <strong style="font-variant-numeric:tabular-nums">${escapeHtml(money)}</strong>
            <span class="muted">${pct}%</span>
          </span>
        </div>`;
    })
    .join('');

  return `
    <div class="donut-wrap">
      <svg class="donut-svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="Category spending pie chart">
        ${slices}
      </svg>
      <div class="donut-legend">${legend}</div>
    </div>
  `;
}

/**
 * Pure offline SVG Donut Chart (kept for compact compatibility).
 */
export function renderDonutChart(segments, total, currency, hideAmounts = false) {
  return renderPieChart(segments, total, currency, hideAmounts);
}

/**
 * Pure offline SVG Bar Chart — works seamlessly for BOTH Daily and Monthly series.
 * Series item shape: { label, fullLabel, date?, total, highlight? }
 */
export function renderDailyBarChart(items, currency, hideAmounts = false, mode = 'daily') {
  const isMonthly = mode === 'monthly';
  const maxVal = Math.max(...items.map((d) => d.total), 100);
  const perItem = isMonthly ? 44 : 19;
  const w = Math.max(items.length * perItem + 24, 340);
  const h = 172;
  const chartH = 122;
  const topPad = 18;
  const leftPad = 12;
  const step = (w - leftPad * 2) / Math.max(items.length, 1);
  const barW = isMonthly ? Math.max(16, Math.min(28, step - 12)) : Math.max(8, Math.min(16, step - 5));

  const bars = items
    .map((d, idx) => {
      const label = d.label ?? String(d.day ?? '');
      const fullLabel = d.fullLabel ?? d.date ?? label;
      const isHighlight = Boolean(d.highlight ?? d.isToday);
      const valH = d.total > 0 ? Math.max((d.total / maxVal) * chartH, 6) : 2;
      const x = leftPad + idx * step + (step - barW) / 2;
      const y = topPad + (chartH - valH);
      const fill = d.total > 0 ? (isHighlight ? 'var(--accent)' : 'var(--primary)') : 'var(--bg-subtle)';
      const showLabel = isMonthly ? true : (d.day === 1 || d.day % 5 === 0 || d.day === items.length);
      const tip = hideAmounts ? '••••' : formatMoney(d.total, currency);
      return `
        <g class="daily-bar" data-chart-label="${escapeHtml(fullLabel)}" data-day-date="${escapeHtml(d.date || '')}" data-day-total="${Number(d.total) || 0}">
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${valH.toFixed(1)}" rx="${isMonthly ? 6 : 4}" fill="${fill}">
            <title>${escapeHtml(fullLabel)}: ${escapeHtml(tip)}</title>
          </rect>
          ${showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${h - 10}" text-anchor="middle" font-size="${isMonthly ? '10.5' : '10'}" fill="${isHighlight ? 'var(--text)' : 'var(--text-muted)'}" font-weight="${isHighlight ? '700' : '500'}">${escapeHtml(label)}</text>` : ''}
        </g>`;
    })
    .join('');

  return `
    <div class="chart-scroll">
      <svg viewBox="0 0 ${w} ${h}" width="100%" style="min-width:${Math.min(w, isMonthly ? 480 : 460)}px;display:block;" role="img" aria-label="${isMonthly ? 'Monthly' : 'Daily'} spending bar chart">
        <line x1="${leftPad}" y1="${topPad + chartH}" x2="${w - leftPad}" y2="${topPad + chartH}" stroke="var(--border)" stroke-width="1" />
        ${bars}
      </svg>
    </div>
  `;
}

/**
 * Pure offline SVG Line Chart — supports BOTH Daily and Monthly series.
 */
export function renderLineChart(items, currency, hideAmounts = false, mode = 'daily') {
  const isMonthly = mode === 'monthly';
  const maxVal = Math.max(...items.map((d) => d.total), 100);
  const perItem = isMonthly ? 46 : 20;
  const w = Math.max(items.length * perItem + 32, 340);
  const h = 176;
  const chartH = 122;
  const topPad = 20;
  const leftPad = 18;
  const rightPad = 18;
  const usableW = Math.max(w - leftPad - rightPad, 1);
  const stepX = items.length > 1 ? usableW / (items.length - 1) : usableW;

  const pts = items.map((d, idx) => {
    const x = leftPad + (items.length > 1 ? idx * stepX : usableW / 2);
    const y = topPad + chartH - (d.total / maxVal) * chartH;
    return {
      x,
      y,
      d,
      label: d.label ?? String(d.day ?? ''),
      fullLabel: d.fullLabel ?? d.date ?? String(d.day ?? ''),
      highlight: Boolean(d.highlight ?? d.isToday),
    };
  });

  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const baseY = topPad + chartH;
  const areaPath = pts.length
    ? `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${baseY} L ${pts[0].x.toFixed(1)} ${baseY} Z`
    : '';

  const gridLines = [0.25, 0.5, 0.75, 1]
    .map((f) => {
      const gy = (baseY - f * chartH).toFixed(1);
      return `<line x1="${leftPad}" y1="${gy}" x2="${w - rightPad}" y2="${gy}" stroke="var(--border)" stroke-width="1" stroke-dasharray="3 4" opacity="0.6" />`;
    })
    .join('');

  const dotsAndLabels = pts
    .map((p) => {
      const showLabel = isMonthly ? true : (p.d.day === 1 || p.d.day % 5 === 0 || p.d.day === items.length);
      const tip = hideAmounts ? '••••' : formatMoney(p.d.total, currency);
      const r = p.highlight ? 5 : p.d.total > 0 ? (isMonthly ? 4.2 : 3.2) : 2;
      const dotFill = p.highlight ? 'var(--accent)' : p.d.total > 0 ? 'var(--primary)' : 'var(--border)';
      return `
        <g class="line-point" data-chart-label="${escapeHtml(p.fullLabel)}" data-day-date="${escapeHtml(p.d.date || '')}" data-day-total="${Number(p.d.total) || 0}">
          <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r}" fill="${dotFill}" stroke="var(--bg-elevated)" stroke-width="1.8">
            <title>${escapeHtml(p.fullLabel)}: ${escapeHtml(tip)}</title>
          </circle>
          ${showLabel ? `<text x="${p.x.toFixed(1)}" y="${h - 10}" text-anchor="middle" font-size="${isMonthly ? '10.5' : '10'}" fill="${p.highlight ? 'var(--text)' : 'var(--text-muted)'}" font-weight="${p.highlight ? '700' : '500'}">${escapeHtml(p.label)}</text>` : ''}
        </g>`;
    })
    .join('');

  return `
    <div class="chart-scroll">
      <svg viewBox="0 0 ${w} ${h}" width="100%" style="min-width:${Math.min(w, isMonthly ? 480 : 460)}px;display:block;" role="img" aria-label="${isMonthly ? 'Monthly' : 'Daily'} spending line chart">
        ${gridLines}
        <line x1="${leftPad}" y1="${baseY}" x2="${w - rightPad}" y2="${baseY}" stroke="var(--border)" stroke-width="1.2" />
        ${areaPath ? `<path d="${areaPath}" fill="var(--accent)" opacity="0.14" />` : ''}
        ${linePath ? `<path d="${linePath}" fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />` : ''}
        ${dotsAndLabels}
      </svg>
    </div>
  `;
}
