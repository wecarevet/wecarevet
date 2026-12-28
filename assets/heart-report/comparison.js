import { measurementTrend, trendGeometry, xLabelIndices, shortDate, escapeHtml as h } from './core.js?v=20261228-5';

// Keep the clinician graph and the printable metric picker in the same units.
export function comparisonMetrics(model) {
  const cat = model.patient?.species === 'cat';
  const metrics = [
    ['laAo', 'LA/Ao', '', 2],
    !cat && !model.isCM && ['lviddn', 'LVIDDn', '', 2],
    cat && ['wallMax', '심장 근육 두께 (최대)', 'mm', 2],
    ['fs', 'FS', '%', 1], ['ef', 'EF', '%', 1],
    ['la', 'LA', 'mm', 2], ['ao', 'Ao', 'mm', 2],
    ['lvidd', 'LVIDd', 'mm', 2], ['lvids', 'LVIDs', 'mm', 2],
    ['e', 'E파', 'm/s', 2], ['a', 'A파', 'm/s', 2], ['ePrime', 'E′', 'm/s', 3],
    ['ea', 'E/A', '', 2], ['eePrime', 'E/E′', '', 2],
    ['trVmax', 'TR Vmax', 'm/s', 2], ['trpg', 'TRPG', 'mmHg', 1],
    ...cat ? [['wall1', 'D1', 'mm', 2], ['wall2', 'D2', 'mm', 2],
      ['wall3', 'D3', 'mm', 2], ['wall4', 'IVSd/LVPWd', 'mm', 2]]
      : [['ntProBnp', 'NT-proBNP', 'pmol/L', 0], ['vhs', 'VHS', 'v', 1]],
    ['weight', '체중', 'kg', 3], ['murmurGrade', '심잡음 등급', '/6', 0],
    !cat && !model.isCM && ['mineTotal', 'MINE 2', '점', 0],
  ];
  return metrics.filter(Boolean).map(([key, label, unit, digits]) => ({ key, label, unit, digits }));
}

function chart(series, metric, format) {
  const width = 360, height = 116, padX = 40;
  const geo = trendGeometry(series, { width, height, padX, padTop: 20, padBottom: 26 });
  const labels = xLabelIndices(series.length, { width: geo.plot.plotW, minGap: 83 });
  const x = i => padX + i * geo.plot.plotW / (series.length - 1);
  const dates = labels.map(i =>
    `<text x="${x(i)}" y="111">${h(shortDate(series[i].date))}</text>`).join('');
  const marks = geo.points.map(({ x, y, i, value }) => `
    <circle cx="${x}" cy="${y}" r="4" fill="${i === series.length - 1 ? 'var(--blue)' : 'white'}">
      <title>${h(series[i].date)} · ${format(value)} ${metric.unit}</title>
    </circle>
    ${labels.includes(i) ? `<text x="${x}" y="${y - 10}" class="wc-value">${format(value)}</text>` : ''}`).join('');
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${metric.label} 검사일별 변화. 전체 수치는 ‘검사일별 수치 보기’ 표에서 확인할 수 있습니다.">
    <path d="M${padX} 20H320 M${padX} 55H320 M${padX} 90H320" stroke="var(--line)" stroke-dasharray="2 4" stroke-width="1"/>
    <path d="${geo.path}" stroke-width="2.4"/>${marks}${dates}</svg>`;
}

function draw(panel, visits, metric) {
  const { key, label, unit, digits } = metric;
  const series = visits.map(v => ({ date: v.date, value: Number.isFinite(v[key]) ? v[key] : null }));
  const format = value => value === null ? '—' :
    ['laAo','lviddn','ea','eePrime'].includes(key) ? value.toFixed(2) : String(Number(value.toFixed(digits)));
  function change(index) {
    const from = series[index - 1]?.value, to = series[index].value;
    if (!Number.isFinite(from) || to === null) return '—';
    const diff = Number((Number(format(to)) - Number(format(from))).toFixed(digits));
    return `${diff > 0 ? '+' : ''}${diff}${unit === '%' ? '%p' : ''}`;
  }
  const current = series.at(-1), previous = series.at(-2);
  const measured = series.filter(v => v.value !== null).length;
  panel.querySelector('.wc-summary').innerHTML = `
    <div>직전 검사<b>${format(previous.value)}</b>${h(previous.date)}</div>
    <div>최근 검사<b>${format(current.value)}</b>${h(current.date)}</div>
    <div>직전 대비<b>${change(series.length - 1)}</b>${measured}회 측정</div>`;
  panel.querySelector('.wc-plot').innerHTML = chart(series, metric, format);
  panel.querySelector('.wc-note').textContent = measured === series.length ? '검사일 순서로 표시합니다.' :
    '검사일 순서로 표시하며, 값이 없는 회차는 선을 잇지 않습니다.';
  panel.querySelector('table').innerHTML = `
    <thead><tr><th scope="col">검사일</th><th scope="col">${label}${unit ? ' (' + unit + ')' : ''}</th><th scope="col">직전 대비</th></tr></thead>
    <tbody>${series.map(({ date, value }, i) =>
      `<tr><th scope="row">${h(date)}</th><td>${format(value)}</td><td>${change(i)}</td></tr>`).reverse().join('')}</tbody>`;
}

export function renderComparison(container, model) {
  const visits = model.allVisits || [];
  const metrics = comparisonMetrics(model).filter(m => visits.some(v => Number.isFinite(v[m.key])));
  if (visits.length < 2 || !metrics.length) {
    container.innerHTML = visits.length === 1 && metrics.length
      ? '<p class="hint wc-compare-hint">검사일이 다른 회차를 추가하면 수치 변화가 그래프로 표시됩니다.</p>' : '';
    return;
  }
  if (!container.querySelector('.wc-compare')) {
    container.innerHTML = `<section class="wc-compare" aria-label="검사 수치 비교">
      <header><strong>검사 수치 비교</strong>
        <select data-testid="comparison-metric" aria-label="비교할 검사 항목"></select></header>
      <div class="wc-summary" aria-live="polite"></div>
      <div class="wc-plot"></div>
      <p class="wc-note"></p>
      <details><summary>검사일별 수치 보기</summary>
        <div class="wc-table"><table aria-label="검사일별 측정값과 직전 검사 대비 변화"></table></div>
      </details>
    </section>`;
  }
  const select = container.querySelector('select');
  const preferred = metrics.find(m => m.key === select.dataset.choice)
    || metrics.find(m => Number.isFinite(visits.at(-1)[m.key]) && Number.isFinite(visits.at(-2)[m.key]))
    || metrics.find(m => visits.filter(v => Number.isFinite(v[m.key])).length > 1)
    || metrics[0];
  const keys = metrics.map(m => m.key).join(',');
  if (keys !== select.dataset.keys) {
    select.innerHTML = metrics.map(({ key, label, unit }) =>
      `<option value="${key}">${label}${unit ? ' (' + unit + ')' : ''}</option>`).join('');
    select.dataset.keys = keys;
  }
  select.value = preferred.key;
  select.onchange = () => {
    select.dataset.choice = select.value;
    draw(container, visits, metrics.find(m => m.key === select.value));
  };
  draw(container, visits, preferred);
}

// 보고서의 기본 그래프는 유지하고, 추가할 수치는 비교 패널과 같은 단위로 그린다.
// 선택은 출력에만 적용한다. 병기나 소견을 계산하는 model.trends는 변경하지 않는다.
const metricTitles = {
  la: '좌심방 크기', ao: '대동맥 크기', lvidd: '이완할 때 좌심실 폭', lvids: '수축할 때 좌심실 폭',
  a: '심방이 피를 밀어낼 때 속도', ePrime: '심장 근육이 늘어나는 속도',
  ea: '심장이 피를 받아들이는 두 흐름의 속도 비율', eePrime: '심장이 피를 받아들일 때의 압력 지표', ef: '한 번 뛸 때 피를 내보내는 비율',
  trVmax: '오른쪽 판막 역류 속도', ntProBnp: '심장 부담 혈액검사', vhs: '엑스레이상 심장 크기',
  weight: '체중 변화', murmurGrade: '심잡음 크기', mineTotal: '심장초음파 점수',
  wall1: '심장 근육 두께', wall2: '심장 근육 두께', wall3: '심장 근육 두께', wall4: '심장 근육 두께',
};
export function reportTrends(panel, model, prefs) {
  const defaults = new Map(model.trends.map(t => [t.key, t]));
  const available = comparisonMetrics(model).filter(({ key }) =>
    Number.isFinite(model.latest?.[key]) && model.visits.slice(0, -1).some(v => Number.isFinite(v[key])));
  const enabled = key => typeof prefs[key] === 'boolean' ? prefs[key] : defaults.has(key);
  const selected = available.filter(m => enabled(m.key));
  panel.hidden = !available.length;
  panel.querySelector('#reportChartCount').textContent = selected.length + '개';
  const choices = panel.querySelector('#reportChartChoices');
  const keys = available.map(m => m.key).join(',');
  if (choices.dataset.keys !== keys) {
    choices.dataset.keys = keys;
    choices.innerHTML = available.map(m =>
      `<label class="chk"><input type="checkbox" data-report-metric="${m.key}">${m.label}</label>`).join('');
  }
  for (const input of choices.querySelectorAll('input')) input.checked = enabled(input.dataset.reportMetric);
  return selected.map(m => defaults.get(m.key) || measurementTrend({ ...m, title: metricTitles[m.key] || m.label }, model.visits));
}
