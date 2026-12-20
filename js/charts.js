import { escapeHtml, formatMoney, sanitizeColor } from './state.js';

/**
 * Pure offline SVG Donut Chart showing spending split by category.
 */
export function renderDonutChart(segments, total, currency, hideAmounts = false) {
  if (!segments.length || total <= 0) {
    return `<div class="empty-state"><p style="margin:0">No expenses yet for this month.</p></div>`;
  }

  const size = 210;
  const cx = size / 2;
  const cy = size / 2;
  const r = 74;
  const stroke = 24;
  const circumference = 2 * Math.PI * r;

  let offset = 0;
  const arcs = segments
    .map((seg) => {
      const frac = seg.total / total;
      const dash = Math.max(frac * circumference, 2);
      const gap = Math.max(circumference - dash, 0);
      const col = sanitizeColor(seg.color);
      const titleMoney = hideAmounts ? '••••' : formatMoney(seg.total, currency);
      const el = `<circle
        cx="${cx}" cy="${cy}" r="${r}"
        fill="none"
        stroke="${escapeHtml(col)}"
        stroke-width="${stroke}"
        stroke-dasharray="${dash.toFixed(2)} ${gap.toFixed(2)}"
        stroke-dashoffset="${(-offset).toFixed(2)}"
        transform="rotate(-90 ${cx} ${cy})"
      ><title>${escapeHtml(seg.name)}: ${escapeHtml(titleMoney)} (${(frac * 100).toFixed(1)}%)</title></circle>`;
      offset += frac * circumference;
      return el;
    })
    .join('');

  const legend = segments
    .slice(0, 7)
    .map((seg) => {
      const pct = Math.round((seg.total / total) * 100);
      const col = sanitizeColor(seg.color);
      return `
        <div class="legend-item">
          <div class="legend-left">
            <span class="legend-dot" style="background:${escapeHtml(col)}"></span>
            <span>${escapeHtml(seg.emoji)} ${escapeHtml(seg.name)}</span>
          </div>
          <strong style="font-variant-numeric:tabular-nums">${pct}%</strong>
        </div>`;
    })
    .join('');

  const centerVal = hideAmounts ? '••••' : formatMoney(total, currency, true);

  return `
    <div class="donut-wrap">
      <svg class="donut-svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="Category spending donut chart">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--bg-subtle)" stroke-width="${stroke}" />
        ${arcs}
        <text x="${cx}" y="${cy - 8}" text-anchor="middle" class="donut-center-label">TOTAL SPENT</text>
        <text x="${cx}" y="${cy + 14}" text-anchor="middle" class="donut-center-val">${escapeHtml(centerVal)}</text>
      </svg>
      <div class="donut-legend">${legend}</div>
    </div>
  `;
}

/**
 * Pure offline SVG Daily Bar Chart for the selected month.
 */
export function renderDailyBarChart(daysData, currency, hideAmounts = false) {
  const maxVal = Math.max(...daysData.map((d) => d.total), 100);
  const w = Math.max(daysData.length * 18 + 20, 320);
  const h = 158;
  const chartH = 112;
  const topPad = 14;
  const leftPad = 10;
  const step = (w - leftPad * 2) / daysData.length;
  const barW = Math.max(8, Math.min(16, step - 5));

  const bars = daysData
    .map((d, idx) => {
      const valH = d.total > 0 ? Math.max((d.total / maxVal) * chartH, 6) : 2;
      const x = leftPad + idx * step + (step - barW) / 2;
      const y = topPad + (chartH - valH);
      const fill = d.total > 0 ? (d.isToday ? 'var(--accent)' : 'var(--primary)') : 'var(--bg-subtle)';
      const showLabel = d.day === 1 || d.day % 5 === 0 || d.day === daysData.length;
      const tip = hideAmounts ? '••••' : formatMoney(d.total, currency);
      return `
        <g class="daily-bar" data-day-date="${escapeHtml(d.date)}" data-day-total="${Number(d.total) || 0}">
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${valH.toFixed(1)}" rx="4" fill="${fill}">
            <title>Day ${d.day}: ${escapeHtml(tip)}</title>
          </rect>
          ${showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${h - 8}" text-anchor="middle" font-size="10" fill="var(--text-muted)">${d.day}</text>` : ''}
        </g>`;
    })
    .join('');

  return `
    <div class="chart-scroll">
      <svg viewBox="0 0 ${w} ${h}" width="100%" style="min-width:${Math.min(w, 460)}px;display:block;" role="img" aria-label="Daily spending bar chart">
        <line x1="${leftPad}" y1="${topPad + chartH}" x2="${w - leftPad}" y2="${topPad + chartH}" stroke="var(--border)" stroke-width="1" />
        ${bars}
      </svg>
    </div>
  `;
}
