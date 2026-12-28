// 마이 위케어 — 클라우드에 저장된 '완료' 심장보고서 초안(payload = 작성기 state)을
// 심장보고서 작성기(heart-report.html)와 같은 HTML로 다시 만들어 보호자 보고서로 공개한다.
// 계산·문서 HTML 은 assets/heart-report/core.js 를 그대로 import 하므로 작성기와 같은 결과를 낸다.
// app.js 의 state → buildHeartReport → heartReportHtml 경로만 순수 함수로 옮긴 것이다(화면·저장 없음).
import {
  buildHeartReport, heartReportHtml, heartReportFilename, heartReportPlainText,
  PHILOSOPHY, CAT_PHILOSOPHY, NORMAL_PURPOSE, CAT_NORMAL_PURPOSE, defaultGuide, guideTemplateInfo,
  catStageOf, wallGradeOf, echoAssessment, mineScore2, fmtDate, todayISO,
  addMonthsYM, visitComorbidities, measurementTrend,
} from '../heart-report/core.js?v=20261228-6';
import {
  wecareGuide, WECARE_PURPOSE, WECARE_CAT_PURPOSE, WECARE_NORMAL_PURPOSE, WECARE_CAT_NORMAL_PURPOSE,
} from '../heart-report/wecare-guide.js?v=20261228-6';
import { comparisonMetrics } from '../heart-report/comparison.js?v=20261228-6';

const MAX_IMAGES = 2;
let state = null;

function numOrEmpty(v) {
  if (v === '' || v === null || v === undefined) return '';
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : '';
}

function blankVisit(date = '') {
  return {
    id: '', date, manualNextDue: '', manualNextMonths: '', weight: '', la: '', ao: '', lvidd: '', lvids: '',
    e: '', a: '', ePrime: '', murmurGrade: '', mrGrade: '없음',
    trPresent: false, trVmax: '', trpg: '', phGrade: '', comorbidities: [],
    clinicalSigns: false, refractory: false, stageOverride: '',
    ntProBnp: '', vhs: '', wall1: '', wall2: '', wall3: '', wall4: '', meds: '', note: '',
  };
}
function blankState() {
  return {
    v: 1, sample: false,
    patient: { name: '', chartNo: '', species: 'dog', breed: '', sex: '', birth: '', ageText: '', ownerName: '', doctor: '박성수', clinicName: '위케어동물의료센터', heartDisease: 'HCM' },
    visits: [blankVisit(todayISO())], historyCount: 0, reportGraphs: {},
    guide: { on: true, prognosis: true, style: 'simple', common: { text: '', edited: false }, stages: {} },
    verdictEdit: { lead: '', body: '', bullets: '' },
    images: [],
  };
}
function normalizeState(raw) {
  const base = blankState();
  const s = { ...base, ...(raw || {}) };
  s.patient = { ...base.patient, ...((raw && raw.patient) || {}) };
  const visits = Array.isArray(raw && raw.visits) ? raw.visits.filter(Boolean).map((v) => {
    const nv = { ...blankVisit(v.date || ''), ...v };
    nv.manualNextDue = String(nv.manualNextDue || '').trim();
    const nm = Number(nv.manualNextMonths);
    const monthMode = Number.isInteger(nm) && nm >= 1 && nm <= 120 && (!nv.manualNextDue || /^\d{4}-\d{2}$/.test(nv.manualNextDue));
    if (monthMode && nv.date) {
      nv.manualNextMonths = String(nm);
      nv.manualNextDue = addMonthsYM(nv.date, nm);
    } else {
      nv.manualNextMonths = '';
    }
    if (!/^\d{4}-\d{2}(?:-\d{2})?$/.test(nv.manualNextDue)) nv.manualNextDue = '';
    nv.comorbidities = visitComorbidities({
      comorbidities: Array.isArray(v.comorbidities) ? v.comorbidities : [],
      trPresent: Boolean(nv.trPresent), trVmax: numOrEmpty(nv.trVmax), phGrade: nv.phGrade || '',
    });
    return nv;
  }) : [];
  s.visits = visits.length ? visits : [blankVisit(todayISO())];
  if (!Number.isInteger(s.historyCount) || s.historyCount < 0 || s.historyCount >= s.visits.length) s.historyCount = 0;
  const legacyWeight = numOrEmpty(s.patient.weight);
  const latest = latestVisit(s);
  if (legacyWeight && latest && !numOrEmpty(latest.weight)) latest.weight = String(legacyWeight);
  delete s.patient.weight;
  if (!s.reportGraphs || typeof s.reportGraphs !== 'object' || Array.isArray(s.reportGraphs)) s.reportGraphs = {};
  const g = (raw && raw.guide) || {};
  s.guide = {
    on: g.on !== false,
    style: g.style === 'wecare' ? 'wecare' : 'simple',
    alternate: g.alternate && typeof g.alternate.stages === 'object' && g.alternate.stages && g.alternate.common
      ? { stages: g.alternate.stages, common: g.alternate.common } : null,
    prognosis: g.prognosis !== false,
    common: { text: (g.common && g.common.text) || '', edited: Boolean(g.common && g.common.edited) },
    stages: (g.stages && typeof g.stages === 'object') ? g.stages : {},
  };
  s.images = Array.isArray(raw && raw.images) ? raw.images.filter((im) => im && /^data:image\/(?:jpeg|png|webp);base64,/i.test(im.dataUrl)).slice(0, MAX_IMAGES) : [];
  const ve = (raw && raw.verdictEdit && typeof raw.verdictEdit === 'object') ? raw.verdictEdit : {};
  s.verdictEdit = {
    lead: typeof ve.lead === 'string' ? ve.lead : '',
    body: typeof ve.body === 'string' ? ve.body : '',
    bullets: typeof ve.bullets === 'string' ? ve.bullets : '',
  };
  s.sample = Boolean(raw && raw.sample);
  s.v = 1;
  return s;
}

function byExamDate(a, b) {
  return (a.date || '9999-99-99').localeCompare(b.date || '9999-99-99');
}
function latestVisit(s = state) {
  return s.visits.slice(s.historyCount).reduce((best, v) =>
    !best || byExamDate(v, best) >= 0 ? v : best, null);
}
function isCat() { return state.patient.species === 'cat'; }
function catDisease() { return ['HCM', 'DCM', 'RCM'].includes(state.patient.heartDisease) ? state.patient.heartDisease : 'HCM'; }
function hasFindings(v) {
  if (v.stageOverride || v.clinicalSigns || v.trPresent || v.phGrade || (v.mrGrade && v.mrGrade !== '없음')) return true;
  if (Array.isArray(v.comorbidities) && v.comorbidities.length) return true;
  return ['la', 'ao', 'lvidd', 'lvids', 'e', 'a', 'ePrime', 'murmurGrade', 'trVmax', 'trpg',
    'ntProBnp', 'vhs', 'wall1', 'wall2', 'wall3', 'wall4'].some(key => numOrEmpty(v[key]) !== '');
}
function reportIssue() {
  const latest = latestVisit();
  const n = state.historyCount;
  if (n && state.visits.slice(n).some(v => !v.date || v.date <= state.visits[n - 1].date)) {
    return `재진 검사일을 직전 검사일(${fmtDate(state.visits[n - 1].date)}) 이후로 지정해 주세요.`;
  }
  const days = state.visits.map(v => v.date).filter(Boolean);
  if (new Set(days).size !== days.length) {
    return '검사일이 겹칩니다. 날짜를 구분하거나 같은 날의 검사는 한 회차에 입력해 주세요.';
  }
  if (!latest?.date || !hasFindings(latest)) {
    return n ? '재진 회차에 오늘 검사값이나 병기를 입력해 주세요.' : '검사일과 심초음파 수치 또는 병기를 입력해 주세요.';
  }
  return '';
}
function guideFor(stage, model) {
  return state.guide.style === 'wecare' ? wecareGuide(stage, model) : defaultGuide(stage, model);
}
function purposeFor(species, stage = '') {
  const normal = stage === 'N';
  if (state.guide.style === 'wecare') {
    return species === 'cat' ? (normal ? WECARE_CAT_NORMAL_PURPOSE : WECARE_CAT_PURPOSE)
      : (normal ? WECARE_NORMAL_PURPOSE : WECARE_PURPOSE);
  }
  return species === 'cat' ? (normal ? CAT_NORMAL_PURPOSE : CAT_PHILOSOPHY) : (normal ? NORMAL_PURPOSE : PHILOSOPHY);
}
function phiTextDefaultFor(species, stage = '') {
  const phi = purposeFor(species, stage);
  return [phi.quote, ...phi.notes].join('\n\n');
}
function visitCalc(v) {
  const patient = { species: state.patient.species || 'dog' };
  const meas = {
    weight: numOrEmpty(v.weight) || '', la: numOrEmpty(v.la), ao: numOrEmpty(v.ao),
    lvidd: numOrEmpty(v.lvidd), lvids: numOrEmpty(v.lvids),
    e: numOrEmpty(v.e), a: numOrEmpty(v.a), ePrime: numOrEmpty(v.ePrime),
    murmurGrade: numOrEmpty(v.murmurGrade), mrGrade: v.mrGrade || '없음',
    trPresent: Boolean(v.trPresent), trVmax: numOrEmpty(v.trVmax), trpg: numOrEmpty(v.trpg),
    phGrade: v.phGrade || '', clinicalSigns: Boolean(v.clinicalSigns), refractory: Boolean(v.refractory),
  };
  const a = echoAssessment(meas, patient);
  const mine = mineScore2({ laAo: a.values.laAo, lviddn: a.values.lviddn, e: a.values.e });
  const cat = isCat();
  const walls = [v.wall1, v.wall2, v.wall3, v.wall4].map((x) => numOrEmpty(x)).filter((x) => x !== '');
  const wallMax = walls.length ? Math.max(...walls) : null;
  const autoStage = cat
    ? catStageOf({ disease: catDisease(), wallMax, laAo: a.values.laAo, fs: a.values.fs, clinicalSigns: Boolean(v.clinicalSigns), refractory: Boolean(v.refractory) })
    : a.stage;
  const stage = v.stageOverride ? String(v.stageOverride).replace(/^MMVD\s*/i, '') : autoStage;
  const wg = wallMax ? wallGradeOf(wallMax) : null;
  const comorbidities = effectiveComorbids(v);
  return { a, mine, stage, autoStage, wallMax, wallGrade: wg, walls, comorbidities };
}
function effectiveComorbids(v) {
  if (!v) return [];
  return visitComorbidities({
    comorbidities: Array.isArray(v.comorbidities) ? v.comorbidities : [],
    trPresent: Boolean(v.trPresent), trVmax: numOrEmpty(v.trVmax), phGrade: v.phGrade || '',
  });
}
function currentStage() {
  const lv = latestVisit();
  return lv ? visitCalc(lv).stage : '-';
}
function buildPacs(forComparison = false) {
  if (!forComparison && reportIssue()) return [];
  const cat = isCat();
  return state.visits.filter((v) => v && v.date && (forComparison || hasFindings(v))).map((v, idx) => {
    const calc = visitCalc(v);
    const m = {
      weight: numOrEmpty(v.weight), la: numOrEmpty(v.la), ao: numOrEmpty(v.ao),
      lvidd: numOrEmpty(v.lvidd), lvids: numOrEmpty(v.lvids),
      e: numOrEmpty(v.e), a: numOrEmpty(v.a), ePrime: numOrEmpty(v.ePrime),
      murmurGrade: numOrEmpty(v.murmurGrade) || '', mrGrade: v.mrGrade || '없음',
      trPresent: Boolean(v.trPresent), trVmax: numOrEmpty(v.trVmax), trpg: numOrEmpty(v.trpg),
      phGrade: v.phGrade || '', clinicalSigns: Boolean(v.clinicalSigns), refractory: Boolean(v.refractory),
      comorbidities: effectiveComorbids(v),
      stageOverride: v.stageOverride || (cat && calc.stage && calc.stage !== '-' ? calc.stage : ''),
      ntProBnp: numOrEmpty(v.ntProBnp),
      wall1: numOrEmpty(v.wall1), wall2: numOrEmpty(v.wall2), wall3: numOrEmpty(v.wall3), wall4: numOrEmpty(v.wall4),
      meds: String(v.meds || '').trim(), note: String(v.note || '').trim(),
    };
    const row = { id: 'hrv-' + (v.id || idx), patientId: 'hr-patient', requestedAt: v.date, kind: 'Echo', region: 'Heart', category: 'Cardiac', echoMeasure: m };
    const vhs = numOrEmpty(v.vhs);
    if (vhs !== '') row.imagingVhs = vhs;
    return row;
  });
}
function buildModel(forComparison = false) {
  const p = state.patient;
  const patient = {
    id: 'hr-patient', name: String(p.name || '').trim(), species: p.species || 'dog',
    breed: String(p.breed || '').trim(), sex: p.sex || '', birth: String(p.ageText || '').trim() ? '' : (p.birth || ''),
    ageText: String(p.ageText || '').trim(), ownerName: String(p.ownerName || '').trim(),
    weight: numOrEmpty(latestVisit()?.weight) || null,
    heartDisease: isCat() ? catDisease() : '',
  };
  return buildHeartReport({ patient, pacs: buildPacs(forComparison), manualNextDue: latestVisit()?.manualNextDue, manualNextMonths: latestVisit()?.manualNextMonths, verdictEdit: state.verdictEdit }, { today: todayISO() });
}
function clinicOf() {
  const c = {};
  const name = String(state.patient.clinicName || '').trim();
  const doctor = String(state.patient.doctor || '').trim();
  if (name) c.name = name;
  if (doctor) c.doctor = doctor;
  return c;
}
function guideLines(text) {
  return String(text || '').split('\n').map(s => s.trim()).filter(Boolean);
}
function guideEmphasis(lines, defaults) {
  const key = s => s.replace(/\s+/g, ' ').trim();
  const normal = new Set(defaults.map(key));
  return lines.map(line => !normal.has(key(line)));
}
function ensureStageGuide(stage, model) {
  const def = guideFor(stage, model);
  if (!def) return null;
  let st = state.guide.stages[stage];
  if (!st) {
    st = { edited: false, text: def.bullets.join('\n'), qa: def.qa.map((x) => ({ q: x.q, a: x.a.join('\n') })) };
    state.guide.stages[stage] = st;
    return { st, changed: true };
  }
  if (!Array.isArray(st.qa)) st.qa = [];
  if (!st.edited) {
    const text = def.bullets.join('\n');
    const qa = def.qa.map((x) => ({ q: x.q, a: x.a.join('\n') }));
    const changed = st.text !== text || JSON.stringify(st.qa) !== JSON.stringify(qa);
    st.text = text; st.qa = qa;
    return { st, changed };
  }
  if (!Array.isArray(st.emphasis)) st.emphasis = guideEmphasis(guideLines(st.text), def.bullets);
  return { st, changed: false };
}
function philosophyFromState(stage = '') {
  const base = purposeFor(state.patient.species, stage);
  const text = String(state.guide.common.text || '').trim();
  if (!text) return { kicker: base.kicker, quote: base.quote, notes: base.notes.slice() };
  const parts = text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  return { kicker: base.kicker, quote: parts[0] || base.quote, notes: parts.slice(1) };
}
function ensurePhilosophy(stage = currentStage()) {
  const c = state.guide.common;
  if (!c.edited) {
    const def = phiTextDefaultFor(state.patient.species || 'dog', stage);
    if (c.text !== def) c.text = def;
  } else if (!c.text) {
    c.text = phiTextDefaultFor(state.patient.species || 'dog', stage);
  }
}
function currentGuide(model) {
  if (!state.guide.on) return null;
  const stage = model.stage;
  const info = guideTemplateInfo(stage, model);
  if (!info || model.empty) return null;
  const g = ensureStageGuide(stage, model);
  if (!g) return null;
  const st = g.st;
  const def = guideFor(stage, model);
  return {
    stage, label: info.label, title: def ? def.title : '',
    bullets: guideLines(st.text),
    emphasis: st.edited ? st.emphasis : null,
    qa: (st.qa || []).map((x) => ({
      q: String(x.q || '').trim(),
      a: String(x.a || '').split('\n').map((s) => s.trim()).filter(Boolean),
    })),
    philosophy: philosophyFromState(stage),
    prognosis: state.guide.prognosis !== false && stage !== 'N',
  };
}

const METRIC_TITLES = {
  la: '좌심방 크기', ao: '대동맥 크기', lvidd: '이완할 때 좌심실 폭', lvids: '수축할 때 좌심실 폭',
  a: '심방이 피를 밀어낼 때 속도', ePrime: '심장 근육이 늘어나는 속도',
  ea: '심장이 피를 받아들이는 두 흐름의 속도 비율', eePrime: '심장이 피를 받아들일 때의 압력 지표',
  ef: '한 번 뛸 때 피를 내보내는 비율', trVmax: '오른쪽 판막 역류 속도', ntProBnp: '심장 부담 혈액검사',
  vhs: '엑스레이상 심장 크기', weight: '체중 변화', murmurGrade: '심잡음 크기', mineTotal: '심장초음파 점수',
  wall1: '심장 근육 두께', wall2: '심장 근육 두께', wall3: '심장 근육 두께', wall4: '심장 근육 두께',
};
function trendsFor(model, prefs) {
  const p = prefs && typeof prefs === 'object' ? prefs : {};
  const defaults = new Map((model.trends || []).map(t => [t.key, t]));
  const available = comparisonMetrics(model).filter(({ key }) =>
    Number.isFinite(model.latest?.[key]) && model.visits.slice(0, -1).some(v => Number.isFinite(v[key])));
  const enabled = key => typeof p[key] === 'boolean' ? p[key] : defaults.has(key);
  return available.filter(m => enabled(m.key))
    .map(m => defaults.get(m.key) || measurementTrend({ ...m, title: METRIC_TITLES[m.key] || m.label }, model.visits));
}

function stageLabel(model) {
  if (!model || model.empty) return '';
  if (model.stage === 'N') return '정상';
  if (model.isCM) return `${model.disease || 'HCM'} ${model.stage === '-' ? '' : model.stage}`.trim();
  return model.diagnosis ? `MMVD ${model.diagnosis}` : '';
}

/** 클라우드 심장보고서 초안 payload → 보호자에게 공개할 HTML + 요약 정보 */
export function heartReportFromDraft(payload) {
  state = normalizeState(payload);
  ensurePhilosophy();
  const model = buildModel();
  if (model && !model.empty) ensureStageGuide(model.stage, model);
  const guide = currentGuide(model);
  const images = state.images.map((im) => ({ dataUrl: im.dataUrl, caption: String(im.caption || '').trim() }));
  const trends = trendsFor(model, state.reportGraphs || {});
  let html = heartReportHtml(model, { clinic: clinicOf(), today: todayISO(), guide, images, trends, emptyDate: latestVisit()?.date });
  // 단독 HTML 어디서 열어도 Pretendard 가 뜨도록 사이트 절대 경로로 바꾼다(작성기 HTML 저장과 동일).
  html = html.replace('href="fonts/checkup/ui.css"', 'href="https://wecarevet.github.io/wecarevet/fonts/checkup/ui.css"');
  const p = state.patient;
  const lv = latestVisit();
  const filename = heartReportFilename(model);
  return {
    html,
    model,
    filename,
    petName: String(p.name || '').trim(),
    ownerName: String(p.ownerName || '').trim(),
    examDate: String(lv?.date || '').slice(0, 10),
    stageLabel: stageLabel(model),
    title: `${String(p.name || '').trim() || '반려동물'} 심장보고서`,
    summary: [stageLabel(model), model?.empty ? '' : (model.conclusionText || '')].filter(Boolean).join(' · ').slice(0, 200),
    plainText: heartReportPlainText ? (() => { try { return heartReportPlainText(model, { clinic: clinicOf() }); } catch { return ''; } })() : '',
  };
}

/** 심장보고서 초안 payload 가 '완료' 상태인지 (summary.done) */
export function heartDraftIsDone(summary) {
  if (!summary || typeof summary !== 'object') return false;
  return summary.done === true || summary.done === 'true' || summary.done === 1;
}
