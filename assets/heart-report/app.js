// 위케어 심장 보고서 작성기 — 화면 로직 (work/wc/heart-report.html)
// 계산·문서·단계별 멘트·OCR 파서는 core.js (WeCare EMR 로직 이식) 에 있다.
// 이 파일은 폼·미리보기·저장·사진 OCR(브라우저 안에서만)을 다룬다.
import {
  buildHeartReport, heartReportHtml, heartReportFilename, heartReportPlainText,
  PHILOSOPHY, CAT_PHILOSOPHY, NORMAL_PURPOSE, CAT_NORMAL_PURPOSE, defaultGuide, guideTemplateInfo,
  catStageOf, wallGradeOf,
  parseEchoOverlayText, parseEchoDate, describeOcrResult, ocrVisitPatch,
  echoAssessment, mineScore2, trpgFromVmax, fmtDate, todayISO, escapeHtml, ageFromBirth,
  ECHO_LIMITS, PH_GRADES, addMonthsYM, nextDueInfo,
  COMORBID_PRESETS, normalizeComorbidityLabel, normalizeComorbidities, sortComorbidities, visitComorbidities,
} from './core.js?v=20261228-4';
import { renderComparison, reportTrends } from './comparison.js?v=20261228-4';
import { wecareGuide, WECARE_PURPOSE, WECARE_CAT_PURPOSE, WECARE_NORMAL_PURPOSE, WECARE_CAT_NORMAL_PURPOSE } from './wecare-guide.js?v=20261228-4';
import { initPatientCapture } from './patient-capture.js?v=20261228-4';
import { initDrafts } from './drafts.js?v=20261228-4';

const STORAGE_KEY = 'wc_heart_report_v1';
const MAX_IMAGES = 2;
const VENDOR_BASE = new URL('../../vendor/checkup/', import.meta.url).href;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

// ── 작은 도우미 ─────────────────────────────────────────────
function uid(prefix = 'id') {
  return prefix + '_' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
}
function numOrEmpty(v) {
  if (v === '' || v === null || v === undefined) return '';
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : '';
}
const fx = (v, d = 2) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? '' : Number(v).toFixed(d));

let toastTimer = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

// ── 상태 ────────────────────────────────────────────────────
function blankVisit(date = '') {
  return {
    id: uid('v'), date, manualNextDue: '', manualNextMonths: '', weight: '', la: '', ao: '', lvidd: '', lvids: '',
    e: '', a: '', ePrime: '', murmurGrade: '', mrGrade: '없음',
    trPresent: false, trVmax: '', trpg: '', phGrade: '', comorbidities: [],
    clinicalSigns: false, refractory: false, stageOverride: '',
    ntProBnp: '', vhs: '', wall1: '', wall2: '', wall3: '', wall4: '', meds: '', note: '',
  };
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
function currentStage() {
  const lv = latestVisit();
  return lv ? visitCalc(lv).stage : '-';
}
function isCat() { return state.patient.species === 'cat'; }
function catDisease() { return ['HCM', 'DCM', 'RCM'].includes(state.patient.heartDisease) ? state.patient.heartDisease : 'HCM'; }
function blankState() {
  return {
    v: 1, sample: false,
    patient: { name: '', chartNo: '', species: 'dog', breed: '', sex: '', birth: '', ageText: '', ownerName: '', doctor: '박성수', clinicName: '위케어동물의료센터', heartDisease: 'HCM' },
    visits: [blankVisit(todayISO())], historyCount: 0, reportGraphs: {},
    guide: { on: true, prognosis: true, style: 'simple', common: { text: '', edited: false }, stages: {} },
    // '02 이번 검사에서 확인한 점' 직접 수정 — 빈 칸은 자동 문구를 그대로 쓴다.
    verdictEdit: { lead: '', body: '', bullets: '' },
    images: [],
  };
}
/** 전부 가상의 예시 데이터 — 실제 환자 정보가 아니다 */
function exampleState() {
  const s = blankState();
  s.sample = true;
  Object.assign(s.patient, { name: '예시 환자', species: 'dog', breed: '말티즈', sex: 'MN', birth: '2019-05-01', ownerName: '예시 보호자' });
  s.visits = [
    Object.assign(blankVisit('2026-09-19'), { weight: '7.30', la: '24.9', ao: '15.0', lvidd: '29.6', lvids: '13.3', e: '0.75', a: '0.60', murmurGrade: '4', mrGrade: '경도' }),
    Object.assign(blankVisit('2026-12-12'), { weight: '7.55', la: '30.0', ao: '15.0', lvidd: '31.5', lvids: '10.1', e: '0.98', a: '0.60', murmurGrade: '4', mrGrade: '중등도', trPresent: true, trVmax: '3.4', phGrade: '낮음', vhs: '11.2' }),
  ];
  return s;
}
function normalizeState(raw) {
  const base = blankState();
  const s = { ...base, ...(raw || {}) };
  s.patient = { ...base.patient, ...((raw && raw.patient) || {}) };
  const visits = Array.isArray(raw && raw.visits) ? raw.visits.filter(Boolean).map((v) => {
    const nv = { ...blankVisit(v.date || ''), ...v };
    // 다음 재진일 — 개월 뒤 버튼으로 정한 값(manualNextMonths)은 최근 검사일 기준으로 연·월을 맞춘다.
    // 예전 초안에 저장된 정확한 날짜(YYYY-MM-DD)는 그대로 둔다.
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
    // 구 초안(필드 없음)은 비어 있는 배열에서 시작해 기록(TR 있음 · TR Vmax · PH 중간/높음)과 연동된다.
    nv.comorbidities = visitComorbidities({
      comorbidities: Array.isArray(v.comorbidities) ? v.comorbidities : [],
      trPresent: Boolean(nv.trPresent), trVmax: numOrEmpty(nv.trVmax), phGrade: nv.phGrade || '',
    });
    return nv;
  }) : [];
  s.visits = visits.length ? visits : [blankVisit(todayISO())];
  if (!Number.isInteger(s.historyCount) || s.historyCount < 0 || s.historyCount >= s.visits.length) s.historyCount = 0;
  // 구버전의 환자 체중은 가장 최근 편집 회차가 비어 있을 때만 옮긴다.
  const legacyWeight = numOrEmpty(s.patient.weight);
  const latest = latestVisit(s);
  if (legacyWeight && !numOrEmpty(latest.weight)) latest.weight = String(legacyWeight);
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
  // 구 초안(필드 없음)도 그대로 연다 — 모든 칸이 비어 있으면 자동 문구 사용 상태.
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
function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.v === 1) return normalizeState(parsed);
    }
  } catch { /* 손상된 저장본은 버린다 */ }
  return blankState();
}

let state = loadState();
let drafts, clearPatientCapture;
let lastModel = null;
let lastHtml = '';
let lastFilename = '';
let dueDateOpen = false;
let guideRenderKey = '';
let renderTimer = 0;
let saveTimer = 0;
let dirty = false;

// ── 임시저장 (localStorage) ─────────────────────────────────
function stampHHMM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function showSaveStatus(message, warn = false) {
  $('#saveState').textContent = message;
  $('#saveState').dataset.kind = warn ? 'warn' : 'ok';
}
function saveState(now = false) {
  dirty = true;
  clearTimeout(saveTimer);
  const doSave = () => {
    dirty = false;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      showSaveStatus(state.sample ? '예시 보고서' : `기기 자동저장 · ${stampHHMM()}`);
    } catch {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state, images: [] }));
        showSaveStatus('사진 제외 자동저장 · 임시저장 권장', true);
      } catch {
        showSaveStatus('자동저장 실패 · JSON으로 저장하세요', true);
      }
    }
  };
  if (now) doSave(); else saveTimer = setTimeout(doSave, 350);
}

// ── 모델 · 미리보기 ─────────────────────────────────────────
function byExamDate(a, b) {
  return (a.date || '9999-99-99').localeCompare(b.date || '9999-99-99');
}
function sortVisits() {
  const n = state.historyCount;
  state.visits = [...state.visits.slice(0, n), ...state.visits.slice(n).sort(byExamDate)];
}
function latestVisit(s = state) {
  return s.visits.slice(s.historyCount).reduce((best, v) =>
    !best || byExamDate(v, best) >= 0 ? v : best, null);
}
// 새 환자의 기본 검사일과 체중만으로 소견을 만들지 않는다.
function hasFindings(v) {
  if (v.stageOverride || v.clinicalSigns || v.trPresent || v.phGrade || (v.mrGrade && v.mrGrade !== '없음')) return true;
  if (Array.isArray(v.comorbidities) && v.comorbidities.length) return true;
  return ['la','ao','lvidd','lvids','e','a','ePrime','murmurGrade','trVmax','trpg',
    'ntProBnp','vhs','wall1','wall2','wall3','wall4'].some(key => numOrEmpty(v[key]) !== '');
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
function buildPacs(forComparison = false) {
  // 새 검사를 작성하는 중에는 지난 회차를 현재 결과로 출력하지 않는다.
  if (!forComparison && reportIssue()) return [];
  const cat = isCat();
  return state.visits.filter((v) => v && v.date && (forComparison || hasFindings(v))).map((v) => {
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
    const row = { id: 'hrv-' + v.id, patientId: 'hr-patient', requestedAt: v.date, kind: 'Echo', region: 'Heart', category: 'Cardiac', echoMeasure: m };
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

// ── 단계별 안내 상태 ───────────────────────────────────────
function guideLines(text) {
  return String(text || '').split('\n').map(s => s.trim()).filter(Boolean);
}
// Q&A도 edited를 공유한다. 문구 순서·공백만 바뀐 줄은 강조하지 않는다.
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
  // 이전 임시저장은 처음 불러올 때만 비교한다. 이후 검사값이 바뀌어도 강조를 유지한다.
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
  const ta = $('#phiText');
  if (ta && document.activeElement !== ta && ta.value !== (c.text || '')) ta.value = c.text || '';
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
function isCatHcm(model) {
  return Boolean(model && model.isCM && model.disease === 'HCM' && model.patient && model.patient.species === 'cat' && model.stage !== 'N');
}

// ── 02 이번 검사에서 확인한 점 문구 편집 ─────────────────────
const VERDICT_LABELS = { lead: '요약 한 줄', body: '본문 설명', bullets: '체크(✓) 항목' };
const VERDICT_KEYS = ['lead', 'body', 'bullets'];
function verdictEditOf() {
  if (!state.verdictEdit || typeof state.verdictEdit !== 'object') {
    state.verdictEdit = { lead: '', body: '', bullets: '' };
  }
  return state.verdictEdit;
}
function hasVerdictEdit() {
  const v = state.verdictEdit || {};
  return VERDICT_KEYS.some((k) => String(v[k] || '').trim() !== '');
}
function verdictAutoText(model) {
  if (!model || model.empty) return { lead: '', body: '', bullets: '' };
  const base = model.verdictBase || { headline: '', paragraphs: [], points: [] };
  return {
    lead: String(base.headline || ''),
    body: (base.paragraphs || []).join('\n\n'),
    bullets: (base.points || []).join('\n'),
  };
}
function syncVerdictEditor(model, force = false) {
  const box = $('#verdictEditor');
  if (!box) return;
  const edit = verdictEditOf();
  const auto = verdictAutoText(model);
  let editedCount = 0;
  for (const key of VERDICT_KEYS) {
    const ta = $(`#verdictEditor [data-ve="${key}"]`);
    if (!ta) continue;
    ta.placeholder = auto[key] || '';
    const val = String(edit[key] || '');
    if (force || (document.activeElement !== ta && ta.value !== val)) ta.value = val;
    const edited = val.trim() !== '';
    if (edited) editedCount++;
    const field = ta.closest('.ve-field');
    if (field) field.classList.toggle('is-edited', edited);
    const badge = $(`#verdictEditor [data-ve-badge="${key}"]`);
    if (badge) badge.hidden = !edited;
    const restore = $(`#verdictEditor [data-ve-restore="${key}"]`);
    if (restore) restore.hidden = !edited;
  }
  const st = $('#verdictState');
  if (st) {
    st.textContent = editedCount ? `직접 작성 ${editedCount}/3` : '자동 문구';
    st.classList.toggle('is-edited', editedCount > 0);
  }
  const load = $('#btnVerdictLoad');
  if (load) load.disabled = !(auto.lead || auto.body || auto.bullets);
}
function onVerdictInput(e) {
  const ta = e.target.closest('[data-ve]');
  if (!ta) return;
  verdictEditOf()[ta.dataset.ve] = ta.value;
  state.sample = false;
  syncVerdictEditor(buildModel());
  scheduleRender();
  saveState();
}
function restoreVerdictField(key) {
  const edit = verdictEditOf();
  edit[key] = '';
  const ta = $(`#verdictEditor [data-ve="${key}"]`);
  if (ta) { ta.value = ''; ta.focus(); }
  state.sample = false;
  syncVerdictEditor(buildModel());
  scheduleRender(true);
  saveState();
  toast(`${VERDICT_LABELS[key] || '문구'} — 자동 문구로 되돌렸습니다`);
}
function loadVerdictAuto() {
  const model = buildModel();
  if (model.empty) { toast('검사 기록을 입력하면 자동 문구를 불러올 수 있습니다'); return; }
  const auto = verdictAutoText(model);
  const edit = verdictEditOf();
  let filled = 0;
  let kept = 0;
  for (const key of VERDICT_KEYS) {
    if (!auto[key]) continue;
    const ta = $(`#verdictEditor [data-ve="${key}"]`);
    const cur = ta ? ta.value : String(edit[key] || '');
    if (cur.trim()) { kept++; continue; }
    edit[key] = auto[key];
    if (ta) ta.value = auto[key];
    filled++;
  }
  state.sample = false;
  syncVerdictEditor(model);
  scheduleRender(true);
  saveState();
  toast(filled ? '자동 문구를 입력칸에 불러왔습니다 — 고칠 부분만 수정하세요'
    : (kept ? '빈 칸이 없습니다 — 직접 작성한 칸은 그대로 두었습니다' : '불러올 자동 문구가 없습니다'));
}
function onVerdictClick(e) {
  const restore = e.target.closest('[data-ve-restore]');
  if (restore) { restoreVerdictField(restore.dataset.veRestore); return; }
  if (e.target.closest('#btnVerdictLoad')) { loadVerdictAuto(); }
}

// ── 환자 입력칸 ─────────────────────────────────────────────
function fillPatientInputs() {
  $$('[data-p]').forEach((el) => {
    const key = el.dataset.p;
    el.value = state.patient[key] === undefined || state.patient[key] === null ? '' : String(state.patient[key]);
  });
  // 재진 중에는 기존 차트의 환자명·등록번호·종이 다른 환자로 바뀌지 않게 한다.
  for (const id of ['#pName', '#pChart']) {
    const el = $(id);
    el.readOnly = Boolean(state.historyCount && el.value);
    el.title = el.readOnly ? '이전 검사와 연결된 환자입니다. 다른 환자는 새 환자로 시작하세요.' : '';
  }
  $('#pSpecies').disabled = Boolean(state.historyCount);
  const disease = $('#pHdisease');
  if (disease) disease.value = catDisease();
  syncSpeciesUi();
}
function guideStageOptionsHtml(cur) {
  const c = cur || '';
  const list = isCat()
    ? [['', '자동 판정 (수치로 계산)'], ['N', '정상 — 심장 구조·기능 정상 범위 (이상 소견 없음)'], ['A', 'A · 위험군/소인'], ['B1', 'B1 · 심근 변화, 좌심방 정상'], ['B2', 'B2 · 좌심방 확장'], ['C', 'C · 울혈성 심부전 경험'], ['D', 'D · 난치성 심부전']]
    : [['', '자동 판정 (수치로 계산)'], ['N', '정상 — 심장 구조·기능 정상 범위 (이상 소견 없음)'], ['A', 'ACVIM A · 소인/위험군'], ['B1', 'ACVIM B1 · 심잡음만'], ['B2', 'ACVIM B2 · 심비대'], ['C', 'ACVIM C · 울혈성 심부전 경험'], ['D', 'ACVIM D · 난치성 심부전'], ['HCM', 'HCM · 비대성 심근증']];
  return list.map(([v, l]) => opt(v, c, l)).join('');
}
function syncSpeciesUi() {
  const cat = isCat();
  const row = $('#rowDisease');
  if (row) row.hidden = !cat;
  document.body.classList.toggle('species-cat', cat);
  document.body.classList.toggle('species-dog', !cat);
  const sel = $('#guideStage');
  if (sel) {
    const lv = latestVisit();
    const cur = lv ? (lv.stageOverride || '') : '';
    const valid = cat ? cur !== 'HCM' : true;
    sel.innerHTML = guideStageOptionsHtml(valid ? cur : '');
    sel.value = valid ? cur : '';
  }
}

// ── 회차 카드 ───────────────────────────────────────────────
function opt(val, cur, label) {
  return `<option value="${escapeHtml(val)}"${String(cur === undefined || cur === null ? '' : cur) === String(val) ? ' selected' : ''}>${escapeHtml(label)}</option>`;
}
function murmurOptions(cur) {
  const c = cur === null || cur === undefined ? '' : String(cur);
  return [['', '없음 · 미측정'], ['1', '1/6'], ['2', '2/6'], ['3', '3/6'], ['4', '4/6'], ['5', '5/6'], ['6', '6/6']]
    .map(([v, l]) => opt(v, c, l)).join('');
}
function mrOptions(cur) {
  const c = cur || '없음';
  return ['없음', '경도', '중등도', '중증'].map((o) => opt(o, c, o)).join('');
}
function phOptions(cur) {
  const c = cur || '';
  return [['', '미평가'], ...PH_GRADES.map((g) => [g, g])].map(([v, l]) => opt(v, c, l)).join('');
}
function stageOptions(cur) {
  const c = cur || '';
  const list = isCat()
    ? [['', '자동 판정'], ['N', '정상 (이상 소견 없음)'], ['A', 'A (위험군/소인)'], ['B1', 'B1 (심근 변화·좌심방 정상)'], ['B2', 'B2 (좌심방 확장)'], ['C', 'C'], ['D', 'D']]
    : [['', '자동 판정'], ['N', '정상 (이상 소견 없음)'], ['A', 'ACVIM A (소인·위험군)'], ['B1', 'ACVIM B1'], ['B2', 'ACVIM B2'], ['C', 'ACVIM C'], ['D', 'ACVIM D'], ['HCM', 'HCM']];
  return list.map(([v, l]) => opt(v, c, l)).join('');
}
function visitCardHtml(v, idx) {
  const val = (x) => escapeHtml(x === undefined || x === null ? '' : x);
  const cat = isCat();
  const dogFields = `<div class="field"><label>NT-proBNP (pmol/L)</label><input type="number" inputmode="decimal" step="1" min="0" data-field="ntProBnp" value="${val(v.ntProBnp)}"></div>
      <div class="field"><label>VHS (흉부 X-ray)</label><input type="number" inputmode="decimal" step="0.1" min="0" data-field="vhs" value="${val(v.vhs)}" placeholder="예: 11.2"></div>`;
  const catFields = `<div class="subhead" style="grid-column:1/-1">심근 두께 (단축면 · 고양이 HCM) — 최대 두께로 판정: ≥ 6.0 mm 비대 의심 · > 8.0 mm 고위험군</div>
      <div class="field"><label>D1 (mm)</label><input type="number" inputmode="decimal" step="0.01" min="0" data-field="wall1" value="${val(v.wall1)}" placeholder="단축면" data-testid="visit-wall1"></div>
      <div class="field"><label>D2 (mm)</label><input type="number" inputmode="decimal" step="0.01" min="0" data-field="wall2" value="${val(v.wall2)}" data-testid="visit-wall2"></div>
      <div class="field"><label>D3 (mm)</label><input type="number" inputmode="decimal" step="0.01" min="0" data-field="wall3" value="${val(v.wall3)}" data-testid="visit-wall3"></div>
      <div class="field"><label>IVSd/LVPWd (mm)</label><input type="number" inputmode="decimal" step="0.01" min="0" data-field="wall4" value="${val(v.wall4)}" data-testid="visit-wall4"></div>`;
  return `<article class="visit" data-visit="${escapeHtml(v.id)}" data-testid="visit-card">
    <header class="visit-head">
      <div class="visit-title"><span class="visit-no">회차 ${idx + 1}</span><span class="visit-date" data-visit-date>${v.date ? escapeHtml(fmtDate(v.date)) : '검사일 없음'}</span><span class="stage-chip" data-visit-stage>—</span></div>
      <div class="visit-btns">
        <button type="button" data-visit-copy title="이 회차 값을 복사해 새 회차를 만듭니다">복사</button>
        <button type="button" data-visit-del title="이 회차 삭제" aria-label="이 회차 삭제">✕</button>
      </div>
    </header>
    <div class="visit-summary" data-visit-summary data-testid="visit-summary">—</div>
    <div class="grid g4" style="margin-top:8px">
      <div class="field"><label>검사일</label><input type="date" data-field="date" value="${val(v.date)}" data-testid="visit-date"></div>
      <div class="field"><label>체중 (kg)</label><input type="number" inputmode="decimal" step="0.001" min="0.001" data-field="weight" value="${val(v.weight)}" placeholder="예: 7.5"></div>
      <div class="field"><label>심잡음 등급</label><select data-field="murmurGrade" data-testid="visit-murmur">${murmurOptions(v.murmurGrade)}</select></div>
      <div class="field"><label>승모판 역류 (MR)</label><select data-field="mrGrade" data-testid="visit-mr">${mrOptions(v.mrGrade)}</select></div>
      <div class="field"><label>LA (mm)</label><input type="number" inputmode="decimal" step="0.1" min="0" data-field="la" value="${val(v.la)}" placeholder="좌심방" data-testid="visit-la"></div>
      <div class="field"><label>Ao (mm)</label><input type="number" inputmode="decimal" step="0.1" min="0" data-field="ao" value="${val(v.ao)}" placeholder="대동맥" data-testid="visit-ao"></div>
      <div class="field"><label>LVIDd (mm)</label><input type="number" inputmode="decimal" step="0.1" min="0" data-field="lvidd" value="${val(v.lvidd)}" data-testid="visit-lvidd"></div>
      <div class="field"><label>LVIDs (mm)</label><input type="number" inputmode="decimal" step="0.1" min="0" data-field="lvids" value="${val(v.lvids)}" data-testid="visit-lvids"></div>
      <div class="field"><label>E파 (m/s)</label><input type="number" inputmode="decimal" step="0.01" min="0" data-field="e" value="${val(v.e)}" data-testid="visit-e"></div>
      <div class="field"><label>A파 (m/s)</label><input type="number" inputmode="decimal" step="0.01" min="0" data-field="a" value="${val(v.a)}"></div>
      <div class="field"><label>E' (m/s)</label><input type="number" inputmode="decimal" step="0.001" min="0" data-field="ePrime" value="${val(v.ePrime)}" placeholder="예: 0.085"></div>
      ${cat ? catFields : dogFields}
      <div class="field"><label>병기 (이 회차)</label><select data-field="stageOverride" data-testid="visit-stage">${stageOptions(v.stageOverride)}</select></div>
      <div class="field span2"><label>현재 처방 · 복약</label><input type="text" data-field="meds" value="${val(v.meds)}" placeholder="예: ${cat ? '클로피도그렐 · 피모벤단' : '피모벤단 2.5mg 1일 2회'}" data-testid="visit-meds"></div>
      <div class="field span-all"><label>수의사 메모 · 향후 계획 (내부 기록용 — 보호자 보고서 본문에는 나오지 않습니다)</label><input type="text" data-field="note" value="${val(v.note)}" placeholder="예: 재검 주기 · 보호자 설명 메모"></div>
    </div>
    <div class="trph-box">
      <div class="subhead">삼첨판 역류(TR) · 폐고혈압(PH) — 기록한 회차에만 보고서에 표시</div>
      <div class="grid g4">
        <label class="chk"><input type="checkbox" data-field="trPresent"${v.trPresent ? ' checked' : ''} data-testid="visit-tr"> 삼첨판 역류 있음</label>
        <div class="field"><label>TR Vmax (m/s)</label><input type="number" inputmode="decimal" step="0.1" min="0" data-field="trVmax" value="${val(v.trVmax)}" data-testid="visit-trvmax"></div>
        <div class="field"><label>TRPG (mmHg)</label><input type="number" inputmode="decimal" step="0.1" min="0" data-field="trpg" value="${val(v.trpg)}" data-trvmax-hint placeholder="비우면 4×Vmax² 자동"></div>
        <div class="field"><label>PH 가능성</label><select data-field="phGrade">${phOptions(v.phGrade)}</select></div>
      </div>
    </div>
    <div class="grid g4" style="margin-top:8px">
      <label class="chk span2"><input type="checkbox" data-field="clinicalSigns"${v.clinicalSigns ? ' checked' : ''}> ${cat ? '폐수종·흉수 등 심부전 임상 증상' : '심부전 임상 증상 (기침·호흡곤란·실신·복수)'}</label>
      <label class="chk span2"><input type="checkbox" data-field="refractory"${v.refractory ? ' checked' : ''}> 표준 치료 불응 (D)</label>
    </div>
  </article>`;
}

function renderVisits() {
  sortVisits();
  const box = $('#visits');
  box.innerHTML = state.visits.map((v, i) => visitCardHtml(v, i)).join('');
  const n = state.historyCount;
  const toggle = $('#historyToggle');
  toggle.hidden = !n;
  if (n) {
    const previous = state.visits[n - 1];
    const { stage } = visitCalc(previous);
    toggle.textContent = [state.patient.name, `이전 검사 ${n}회`, `직전 ${fmtDate(previous.date)}`,
      stage !== '-' && stage, previous.weight && `${previous.weight} kg`].filter(Boolean).join(' · ');
    $$('.visit', box).slice(0, n).forEach(card => {
      card.classList.add('history');
      card.hidden = toggle.getAttribute('aria-expanded') !== 'true';
      $$('input,select,button', card).forEach(input => { input.disabled = true; });
    });
    if (state.visits.length === n + 1) $('[data-visit-del]', box.lastElementChild).hidden = true;
  }
  $$('.field [data-field]', box).forEach((el, i) => {
    el.id = 'measure-' + i;
    el.previousElementSibling.htmlFor = el.id;
  });
  $('#visitCount').textContent = `${state.visits.length}회`;
  updateVisitSummaries();
  updateVisitNoLabels();
}
function updateVisitNoLabels() {
  $$('#visits .visit').forEach((card, i) => {
    const no = $('.visit-no', card);
    if (no) no.textContent = state.historyCount && i >= state.historyCount ? `재진 · 회차 ${i + 1}` : `회차 ${i + 1}`;
  });
  $('#visitCount').textContent = `${state.visits.length}회`;
  $$('#visits .visit').forEach((card) => {
    const v = state.visits.find((x) => x.id === card.dataset.visit);
    const dt = $('[data-visit-date]', card);
    if (v && dt) dt.textContent = v.date ? fmtDate(v.date) : '검사일 없음';
  });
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
/** 회차의 동반 진단 — 저장된 선택 + 기록(삼첨판 역류 · TR Vmax · PH 중간/높음) 연동 */
function effectiveComorbids(v) {
  if (!v) return [];
  return visitComorbidities({
    comorbidities: Array.isArray(v.comorbidities) ? v.comorbidities : [],
    trPresent: Boolean(v.trPresent), trVmax: numOrEmpty(v.trVmax), phGrade: v.phGrade || '',
  });
}
/** 기록에서 연동되어 선택된 동반 진단인지(직접 누른 칩과 구분해 표시) */
function linkedComorbid(v, label) {
  if (!v) return false;
  if (label === '삼첨판 부전') return Boolean(v.trPresent) || numOrEmpty(v.trVmax) !== '';
  if (label === '폐고혈압') return ['중간', '높음'].includes(v.phGrade || '');
  return false;
}
function stageTone(stage) {
  if (stage === 'C' || stage === 'D') return 'red';
  if (stage === 'B2') return 'amber';
  if (stage === 'N' || stage === 'A' || stage === 'HCM') return 'green';
  return '';
}
function updateVisitSummaries() {
  $$('#visits .visit').forEach((card) => {
    const v = state.visits.find((x) => x.id === card.dataset.visit);
    if (!v) return;
    const { a, mine, stage, wallMax, wallGrade, comorbidities } = visitCalc(v);
    const species = state.patient.species || 'dog';
    const cat = species === 'cat';
    const val = a.values;
    const parts = [];
    const chip = $('[data-visit-stage]', card);
    if (chip) {
      const baseChip = stage === 'N' ? '정상' : (stage === '-' ? (hasFindings(v) ? '병기 확인 필요' : '입력 대기') : (cat ? `${catDisease()} ${stage}` : `ACVIM ${stage}`));
      chip.textContent = comorbidities.length
        ? (stage !== '-' ? `${baseChip} + ${comorbidities.join(' + ')}` : `${baseChip} · ${comorbidities.join(' · ')}`)
        : baseChip;
      chip.className = 'stage-chip ' + stageTone(stage);
    }
    const trHint = $('[data-trvmax-hint]', card);
    if (trHint) trHint.placeholder = numOrEmpty(v.trVmax) ? `자동 ${trpgFromVmax(numOrEmpty(v.trVmax))}` : '비우면 4×Vmax² 자동';
    if (val.laAo) {
      const tone = cat ? (val.laAo >= 1.6 ? 'bad' : (val.laAo > 1.5 ? 'warn' : '')) : (val.laAo >= ECHO_LIMITS.laAo ? 'warn' : '');
      parts.push(`LA/Ao <b class="${tone}">${fx(val.laAo)}</b>`);
    }
    if (cat && wallMax) {
      const tone = wallGrade && wallGrade.key === 'high' ? 'bad' : (wallGrade && (wallGrade.key === 'suspect' || wallGrade.key === 'border') ? 'warn' : '');
      parts.push(`심벽 최대 <b class="${tone}">${fx(wallMax, 1)} mm</b> (${escapeHtml(wallGrade ? wallGrade.label : '')})`);
    }
    if (!cat && val.lviddn) parts.push(`LVIDDn <b class="${val.lviddn >= ECHO_LIMITS.lviddn ? 'warn' : ''}">${fx(val.lviddn)}</b>`);
    if (val.fs) {
      const low = cat ? ECHO_LIMITS.fsCatLow : ECHO_LIMITS.fsDogLow;
      parts.push(`FS <b class="${val.fs < low ? 'bad' : ''}">${fx(val.fs, 0)}%</b>`);
    }
    if (val.ea) parts.push(`E/A <b>${fx(val.ea)}</b>`);
    if (val.eePrime) parts.push(`E/E' <b>${fx(val.eePrime)}</b>`);
    if (val.trPresent || val.trVmax || val.trpg) parts.push(`TRPG <b>${val.trpg ? fx(val.trpg, 0) + ' mmHg' : '—'}</b>`);
    if (!cat) {
      if (mine.total !== null) parts.push(`MINE <b>${mine.total}점 (${escapeHtml(mine.label)})</b>`);
      else if (Object.values(mine.points).some((x) => x !== null)) parts.push(`MINE <span class="warn">값 ${mine.missing.length}개 더 필요</span>`);
    }
    const sum = $('[data-visit-summary]', card);
    if (!parts.length) {
      if (sum) sum.innerHTML = `<span>심초음파 수치를 입력하면 계산 결과가 여기에 표시됩니다.</span>`;
      return;
    }
    if (stage !== '-') parts.push(`병기 <b>${escapeHtml(stage === 'N' ? '정상' : stage)}</b>${v.stageOverride ? ' (수동)' : ' (자동)'}`);
    if (comorbidities.length) parts.push(`동반 진단 <b>${escapeHtml(comorbidities.join(' + '))}</b>`);
    if (sum) sum.innerHTML = parts.join(' · ');
  });
}

// ── 단계별 안내 편집기 ─────────────────────────────────────
function qaEditHtml(x, i) {
  return `<div class="qa-edit" data-qa="${i}">
    <div class="qrow"><input type="text" data-qa-q="${i}" aria-label="질문 ${i + 1}" value="${escapeHtml(x.q || '')}" placeholder="질문"><button type="button" class="del" data-qa-del="${i}" aria-label="질문 카드 삭제">삭제</button></div>
    <textarea data-qa-a="${i}" aria-label="답변 ${i + 1}" placeholder="답변 (한 줄에 한 항목)">${escapeHtml(x.a || '')}</textarea>
  </div>`;
}
function guideInfoText(model) {
  const stage = model.stage;
  const tpl = guideTemplateInfo(stage, model);
  const lv = latestVisit();
  const comorbNote = (model.comorbidities && model.comorbidities.length)
    ? ` · 동반 진단 <b>${escapeHtml(model.comorbidities.join(' + '))}</b>` : '';
  if (!tpl) {
    if (model.empty) return '회차를 넣으면 병기에 맞는 안내 멘트가 자동으로 채워집니다.';
    return `현재 병기 <b>${stage === '-' ? '자동 판정 불가' : escapeHtml(stage)}</b>${comorbNote} — 회차의 ‘병기’를 고르거나 수치를 넣어 주세요.`;
  }
  const edited = state.guide.stages[stage]?.edited;
  return `현재 병기 <b>${escapeHtml(tpl.label)}</b>${lv && lv.stageOverride ? ' (수동 선택)' : ' (수치로 자동 판정)'}${comorbNote} · ${edited ? '직접 고친 문구 사용 중' : '기본 멘트 자동 채움'}`;
}
function renderGuideEditor(model, { focusQa = -1 } = {}) {
  const editor = $('#guideEditor');
  const stage = model.stage;
  const tpl = guideTemplateInfo(stage, model);
  $('#guideOn').checked = !!state.guide.on;
  const lv = latestVisit();
  const sel = $('#guideStage');
  const wantOpt = stageTplValue(stage, model);
  if (sel && sel.value !== wantOpt) sel.innerHTML = guideStageOptionsHtml(wantOpt);
  if (sel) { sel.value = wantOpt; sel.disabled = !lv; }
  const info = $('#guideStageInfo');
  const phi = $('#phiText');
  if (document.activeElement !== phi) phi.value = state.guide.common.text || '';
  if (!tpl || model.empty) {
    guideRenderKey = 'none|' + stage;
    info.innerHTML = guideInfoText(model);
    editor.innerHTML = `<div class="guide-empty" data-testid="guide-empty">병기를 고르면 <b>단계별 안내 멘트와 보호자 Q&amp;A</b>가 자동으로 채워집니다. 수치를 넣으면 병기도 자동 판정됩니다 — ${isCat() ? '고양이 HCM: 심벽 두께 6.0 mm 이상(LA/Ao 1.5 이하)이면 B1, LA/Ao 1.6 이상이면 B2.' : '예: 심잡음 3/6 이상 + LA/Ao 1.6 이상 + LVIDDn 1.7 이상이면 B2.'}</div>`;
    updateGuideMeta(model);
    return;
  }
  const g = ensureStageGuide(stage, model);
  const st = g.st;
  const def = guideFor(stage, model);
  info.innerHTML = guideInfoText(model);
  const qa = st.qa || [];
  editor.innerHTML = `
    <div class="guide-title-line" data-testid="guide-title">${escapeHtml(tpl.label)} — ${escapeHtml(def ? def.title : '')}</div>
    <div class="field"><label for="guideText">앞으로 어떻게 관리하나요? <small>한 줄에 한 항목</small></label>
      <textarea id="guideText" data-testid="guide-text" aria-describedby="guideHint" rows="6">${escapeHtml(st.text || '')}</textarea>
      <p class="hint" id="guideHint">추가하거나 수정한 줄은 보호자 보고서에서 자동으로 강조됩니다.</p></div>
    <div class="subhead">보호자 Q&amp;A 카드 ${qa.length}개</div>
    <div id="qaList" data-testid="qa-list">${qa.map((x, i) => qaEditHtml(x, i)).join('')}</div>
    <button type="button" class="abtn sm" id="btnQaAdd" data-testid="btn-qa-add">＋ 질문 카드 추가</button>`;
  guideRenderKey = stage + '|' + (st.edited ? 'e' : 'a') + '|' + (isCat() ? 'cat' + catDisease() : 'dog');
  updateGuideMeta(model);
  if (focusQa >= 0) {
    const el = editor.querySelector(`[data-qa-q="${focusQa}"]`);
    if (el) el.focus();
  }
}
/** 최근 회차의 stageOverride 값을 병기 select 에 넣을 값으로 — 고양이는 HCM 옵션이 없다 */
function stageTplValue(stage, model) {
  const lv = latestVisit();
  if (!lv) return '';
  const raw = lv.stageOverride || '';
  if (raw) return raw;
  return '';
}
function guideQaFromDom() {
  return $$('#guideEditor .qa-edit').map((box) => ({
    q: ($('[data-qa-q]', box) || {}).value || '',
    a: ($('[data-qa-a]', box) || {}).value || '',
  }));
}
function syncGuideEditor(model, force = false) {
  const stage = model.stage;
  const tpl = guideTemplateInfo(stage, model);
  if (!tpl || model.empty) {
    if (force || guideRenderKey !== 'none|' + stage) renderGuideEditor(model);
    else updateGuideMeta(model);
    return;
  }
  const g = ensureStageGuide(stage, model);
  const st = g.st;
  const key = stage + '|' + (st.edited ? 'e' : 'a') + '|' + (isCat() ? 'cat' + catDisease() : 'dog');
  const active = document.activeElement;
  const typingInGuide = Boolean(active && $('#guideEditor').contains(active));
  const domText = $('#guideText') ? $('#guideText').value : null;
  const domQa = JSON.stringify(guideQaFromDom());
  const wantQa = JSON.stringify((st.qa || []).map((x) => ({ q: x.q || '', a: x.a || '' })));
  if (force || key !== guideRenderKey || (!typingInGuide && (domText !== st.text || domQa !== wantQa))) {
    renderGuideEditor(model);
  } else {
    updateGuideMeta(model);
  }
}
function updateGuideMeta(model) {
  const info = $('#guideStageInfo');
  if (info) info.innerHTML = guideInfoText(model);
  const lv = latestVisit();
  const sel = $('#guideStage');
  if (sel && document.activeElement !== sel) {
    const want = stageTplValue(model.stage, model);
    if (sel.value !== want) sel.innerHTML = guideStageOptionsHtml(want);
    sel.value = want;
  }
  const on = $('#guideOn');
  if (on) on.checked = !!state.guide.on;
  const pr = $('#prognosisRow');
  if (pr) pr.hidden = !isCatHcm(model);
  const pron = $('#prognosisOn');
  if (pron && document.activeElement !== pron) pron.checked = state.guide.prognosis !== false;
}

// ── 미리보기 · 배지 ─────────────────────────────────────────
function syncDueField(model) {
  const latest = latestVisit();
  const input = $('#manualNextDue');
  const monthInput = $('#manualNextMonth');
  const due = String(latest?.manualNextDue || '');
  const isMonth = /^\d{4}-\d{2}$/.test(due);
  const isDate = /^\d{4}-\d{2}-\d{2}$/.test(due);
  if (input && input.value !== (isDate ? due : '')) input.value = isDate ? due : '';
  if (monthInput && monthInput.value !== (isMonth ? due : '')) monthInput.value = isMonth ? due : '';
  const exam = latest?.date || todayISO();
  if (input) input.min = latest?.date || '';
  if (monthInput) monthInput.min = addMonthsYM(exam, 1);
  const shownInfo = nextDueInfo(due, { examDate: latest?.date || '', months: latest?.manualNextMonths || '' });
  const shown = shownInfo.label;
  const display = $('#dueDisplay');
  if (display) display.textContent = shown;
  const picked = shownInfo.months ? String(shownInfo.months) : '';
  const showDate = dueDateOpen || Boolean(due && !picked);
  const dateRow = $('#dueDateRow');
  if (dateRow) dateRow.hidden = !showDate;
  const toggle = $('#toggleDueDate');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(showDate));
    toggle.textContent = showDate ? '날짜 입력 닫기' : '날짜 입력';
  }
  $$('.due-chip').forEach((b) => {
    const on = Boolean(shown && picked && b.dataset.dueMonths === picked);
    b.setAttribute('aria-pressed', String(on));
  });
  $('#clearDue').hidden = !due;
  const invalid = Boolean(due && !shown);
  if (input) input.setAttribute('aria-invalid', String(invalid && isDate));
  if (monthInput) monthInput.setAttribute('aria-invalid', String(invalid && isMonth));
  const hint = $('#dueHint');
  hint.classList.toggle('warn', invalid);
  const edited = state.guide.on && state.guide.stages[model.stage]?.edited;
  hint.textContent = invalid ? '최근 검사일 이후의 날짜나 연·월을 선택해 주세요. 이 값은 보고서에 표시되지 않습니다.'
    : due && edited ? '직접 수정한 안내 멘트의 검사 간격이 재진일과 맞는지 확인해 주세요.'
    : '다음 재진일을 정할 때만 보고서와 요약에 표시됩니다. 1·3·6·12개월 뒤 버튼은 최근 검사일을 기준으로 월 단위로 정합니다.';
}
function paintPreview(model) {
  const guide = currentGuide(model);
  const images = state.images.map((im) => ({ dataUrl: im.dataUrl, caption: String(im.caption || '').trim() }));
  const trends = reportTrends($('#reportCharts'), model, state.reportGraphs);
  const html = heartReportHtml(model, { clinic: clinicOf(), today: todayISO(), guide, images, trends, emptyDate: latestVisit()?.date });
  lastHtml = html;
  lastModel = model;
  lastFilename = heartReportFilename(model);
  const frame = $('#preview');
  if (frame.getAttribute('data-last-html-len') !== String(html.length) || frame.srcdoc !== html) {
    frame.srcdoc = html;
    frame.setAttribute('data-last-html-len', String(html.length));
  }
  updateBadges(model);
}
function updateBadges(model) {
  const box = $('#pvBadges');
  box.hidden = model.empty && !state.historyCount;
  $('#openExample').hidden = hasWork();
  const tone = model.conclusion.tone === 'none' ? 'blue' : model.conclusion.tone;
  const cls = tone === 'blue' || tone === 'none' ? '' : tone;
  const chips = [];
  if (model.empty && state.historyCount) chips.push(`<span class="badge amber">${escapeHtml(reportIssue())}</span>`);
  if (!model.empty) {
    const diag = model.diagnosis || '';
    let stageText;
    if (model.stage === 'N') stageText = diag || '정상';
    else if (model.highRiskB2) stageText = diag ? `${model.isCM ? diag : 'ACVIM ' + diag} · MINE 고위험` : 'B2 · MINE 고위험';
    else if (model.stage === '-') stageText = diag || '병기 확인 필요';
    else if (model.isCM) stageText = diag || (model.stage === 'HCM' ? 'HCM' : `${model.disease} ${model.stage}`);
    else stageText = diag ? `ACVIM ${diag}` : `ACVIM ${model.stage}`;
    chips.push(`<span class="badge ${cls}" data-testid="pv-stage">${escapeHtml(stageText)}</span>`);
  }
  if (model.hasMmvd && model.mine && model.mine.total !== null) chips.push(`<span class="badge" data-testid="pv-mine">MINE ${model.mine.total}점 · ${escapeHtml(model.mine.label)}</span>`);
  if (model.hasTrPh) chips.push(`<span class="badge amber" data-testid="pv-trph">TR/PH 기록 있음</span>`);
  if (!model.empty) chips.push(`<span class="badge">심초음파 ${model.meta.count}회 · ${escapeHtml(fmtDate(model.meta.range.from))} ~ ${escapeHtml(fmtDate(model.meta.range.to))}</span>`);
  if (state.sample) chips.push(`<span class="badge sample" data-testid="pv-sample">예시 데이터</span>`);
  box.innerHTML = chips.join('');
  const dot = $('#tabStageDot');
  if (dot) dot.textContent = model.empty || model.stage === '-' ? '' : (model.stage === 'N' ? '정상' : model.stage);
}
// ── 동반 진단 칩 ─────────────────────────────────────────────
function renderComorbidBox(model = lastModel) {
  const box = $('#comorbidBox');
  if (!box) return;
  const lv = latestVisit();
  const chipsBox = $('#comorbidChips');
  const preview = $('#comorbidPreview');
  if (!chipsBox) return;
  if (!lv) { chipsBox.innerHTML = ''; if (preview) preview.textContent = ''; return; }
  const list = effectiveComorbids(lv);
  const labels = sortComorbidities([...COMORBID_PRESETS, ...list]);
  chipsBox.innerHTML = labels.map((label) => {
    const on = list.includes(label);
    const linked = on && linkedComorbid(lv, label);
    const title = on
      ? (linked ? '심초음파 기록과 연동되어 선택됨 — 다시 누르면 해제' : '다시 누르면 동반 진단에서 뺍니다')
      : '눌러서 동반 진단에 추가';
    return `<button type="button" class="comorbid-chip${on ? ' on' : ''}" data-comorbid="${escapeHtml(label)}" aria-pressed="${on}" data-testid="comorbid-chip" title="${title}">${escapeHtml(label)}${on ? '<span class="cx" aria-hidden="true">×</span>' : ''}${linked ? '<i class="link-dot" aria-hidden="true"></i>' : ''}</button>`;
  }).join('');
  const diag = model && !model.empty ? model.diagnosis : '';
  if (preview) preview.textContent = diag ? `보고서 표시 · ${diag}` : '';
}
function syncVisitComorbiditiesFromFields(visit, field) {
  let list = normalizeComorbidities(visit.comorbidities);
  if (field === 'trPresent' || field === 'trVmax') {
    const hasTr = Boolean(visit.trPresent) || numOrEmpty(visit.trVmax) !== '';
    list = hasTr ? [...list, '삼첨판 부전'] : list.filter((x) => x !== '삼첨판 부전');
  }
  if (field === 'phGrade') {
    const high = ['중간', '높음'].includes(visit.phGrade || '');
    list = high ? [...list, '폐고혈압'] : list.filter((x) => x !== '폐고혈압');
  }
  visit.comorbidities = sortComorbidities(list);
}
function commitComorbidChange() {
  state.sample = false;
  renderVisits();
  scheduleRender(true);
  saveState();
}
function toggleComorbid(label) {
  const lv = latestVisit();
  if (!lv) return;
  const list = effectiveComorbids(lv);
  const on = list.includes(label);
  let note = '';
  if (on) {
    if (label === '삼첨판 부전') {
      if (numOrEmpty(lv.trVmax) !== '') {
        toast('TR Vmax가 기록되어 있어 삼첨판 부전을 뺄 수 없어요 — 03 심초음파 기록의 TR Vmax를 먼저 지워 주세요');
        return;
      }
      lv.trPresent = false;
    }
    if (label === '폐고혈압' && ['중간', '높음'].includes(lv.phGrade || '')) {
      lv.phGrade = ''; note = ' · PH 가능성은 미평가로 바꿨어요';
    }
    lv.comorbidities = sortComorbidities(list.filter((x) => x !== label));
  } else {
    if (label === '삼첨판 부전') lv.trPresent = true;
    if (label === '폐고혈압' && ['없음', '낮음'].includes(lv.phGrade || '')) {
      lv.phGrade = ''; note = ' · PH 가능성 기록을 미평가로 바꿨어요';
    }
    lv.comorbidities = sortComorbidities([...list, label]);
  }
  commitComorbidChange();
  toast(`${on ? '동반 진단에서 뺐습니다' : '동반 진단에 추가했습니다'} · ${label}${note}`);
}
function addComorbidFromInput() {
  const input = $('#comorbidInput');
  const lv = latestVisit();
  if (!input || !lv) return;
  const label = normalizeComorbidityLabel(input.value);
  if (!label) { toast('동반 진단 이름을 입력해 주세요'); input.focus(); return; }
  const list = effectiveComorbids(lv);
  if (list.includes(label)) { toast(`‘${label}’은(는) 이미 동반 진단에 있어요`); input.value = ''; return; }
  if (list.length >= 8) { toast('동반 진단은 8개까지 넣을 수 있어요'); return; }
  let note = '';
  if (label === '삼첨판 부전') lv.trPresent = true;
  if (label === '폐고혈압' && ['없음', '낮음'].includes(lv.phGrade || '')) {
    lv.phGrade = ''; note = ' · PH 가능성 기록을 미평가로 바꿨어요';
  }
  lv.comorbidities = sortComorbidities([...list, label]);
  input.value = '';
  commitComorbidChange();
  toast(`동반 진단에 추가했습니다 · ${label}${note}`);
}

function updateAgeCalc(model) {
  const el = $('#ageCalc');
  if (!el) return;
  const b = state.patient.birth;
  if (b && !String(state.patient.ageText || '').trim()) {
    const ref = model && model.latest ? new Date(model.latest.date) : new Date();
    const age = ageFromBirth(b, ref);
    el.textContent = age;
  } else {
    el.textContent = '';
  }
}

function renderNow() {
  $('#guideStyle').value = state.guide.style;
  drafts?.suggestHistory();
  ensurePhilosophy();
  const model = buildModel();
  syncGuideEditor(model, false);
  syncVerdictEditor(model);
  syncDueField(model);
  renderComorbidBox(model);
  // 재진 입력 중에는 이전 수치를 비교 패널에서만 열어 보고, 미완성 회차는 발행하지 않는다.
  const comparison = $('#measurementComparison');
  const dates = state.visits.map(v => v.date).filter(Boolean);
  const duplicate = new Set(dates).size !== dates.length;
  if (duplicate) {
    comparison.innerHTML = '<p class="hint wc-compare-hint">검사일이 겹칩니다. 회차별로 다른 날짜를 지정하면 그래프가 표시됩니다.</p>';
  } else {
    renderComparison(comparison, model.empty && dates.length > 1 ? buildModel(true) : model);
  }
  paintPreview(model);
  updateVisitSummaries();
  updateAgeCalc(model);
  updateVisitNoLabels();
  return model;
}
function scheduleRender(immediate = false) {
  clearTimeout(renderTimer);
  if (immediate) { renderNow(); return; }
  renderTimer = setTimeout(renderNow, 70);
}

// ── 사진 목록 · 압축 ───────────────────────────────────────
function renderImages() {
  $('#imgCount').textContent = state.images.length + ' / ' + MAX_IMAGES + '장';
  const list = $('#imgList');
  list.innerHTML = state.images.map((im, i) => `<div class="img-item" data-img="${escapeHtml(im.id)}">
      <span class="tag">사진 ${i + 1}</span>
      <button type="button" class="x" data-img-del="${escapeHtml(im.id)}" aria-label="사진 ${i + 1} 삭제">✕</button>
      <img src="${escapeHtml(im.dataUrl)}" alt="첨부한 심초음파 사진 ${i + 1}">
      <input type="text" data-img-cap="${escapeHtml(im.id)}" value="${escapeHtml(im.caption || '')}" placeholder="설명 (선택) 예: 좌심방·대동맥 단면" aria-label="사진 ${i + 1} 설명">
    </div>`).join('');
  const input = $('#imgInput');
  const full = state.images.length >= MAX_IMAGES;
  input.disabled = full;
  const label = input.closest('label');
  if (label) {
    label.style.opacity = full ? '.55' : '';
    label.style.pointerEvents = full ? 'none' : '';
  }
}
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('파일을 읽지 못했습니다'));
    r.readAsDataURL(file);
  });
}
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('이미지를 읽지 못했습니다'));
    img.src = src;
  });
}
async function compressImage(file, maxSide = 1100, quality = 0.82) {
  const dataUrl = await fileToDataUrl(file);
  const img = await loadImage(dataUrl);
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const scale = Math.min(1, maxSide / Math.max(1, iw, ih));
  const w = Math.max(1, Math.round(iw * scale)), h = Math.max(1, Math.round(ih * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, w, h);
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
  x.drawImage(img, 0, 0, w, h);
  let out = c.toDataURL('image/jpeg', quality);
  if (out.length > 900000) out = c.toDataURL('image/jpeg', 0.66);
  if (out.length > 1200000) {
    const c2 = document.createElement('canvas');
    const s2 = Math.min(1, 760 / Math.max(1, w, h));
    c2.width = Math.round(w * s2); c2.height = Math.round(h * s2);
    const x2 = c2.getContext('2d');
    x2.fillStyle = '#000'; x2.fillRect(0, 0, c2.width, c2.height);
    x2.drawImage(img, 0, 0, c2.width, c2.height);
    out = c2.toDataURL('image/jpeg', 0.7);
  }
  return out;
}

// ── OCR (Tesseract.js · 같은 저장소 vendor/checkup · 브라우저 안에서만) ──
let tessPromise = null;
let ocrBusy = false;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (!tessPromise) {
    tessPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = VENDOR_BASE + 'tesseract.min.js';
      s.async = true;
      s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('OCR 엔진을 시작하지 못했습니다')));
      s.onerror = () => { tessPromise = null; reject(new Error('OCR 엔진을 불러오지 못했습니다 — 온라인 페이지에서 다시 시도해 주세요')); };
      document.head.appendChild(s);
    });
  }
  return tessPromise;
}
function setOcrStatus(text, tone = '') {
  const el = $('#ocrStatus');
  el.textContent = text || '';
  el.className = 'ocr-status' + (text ? ' show' + (tone ? ' ' + tone : '') : '');
}
/** 초음파 화면 글자 영역 → 검정 글씨/흰 배경으로 이진화하고 확대한 캔버스 (Tesseract용) */
function cropThresholdCanvas(img, box, { scaleMax = 2400, threshold = 185, yellow = true } = {}) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const sx = Math.round(iw * box.x), sy = Math.round(ih * box.y);
  const sw = Math.max(1, Math.round(iw * box.w)), sh = Math.max(1, Math.round(ih * box.h));
  const scale = Math.max(2, Math.min(4, 1700 / sw));
  const w = Math.min(scaleMax, Math.max(1, Math.round(sw * scale)));
  const h = Math.max(1, Math.round(sh * (w / sw)));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
  x.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  const data = x.getImageData(0, 0, w, h);
  const p = data.data;
  for (let i = 0; i < p.length; i += 4) {
    const r = p[i], g = p[i + 1], b = p[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const isYellow = yellow && r > 150 && g > 130 && b < 130;
    const v = (isYellow || lum > threshold) ? 0 : 255;
    p[i] = p[i + 1] = p[i + 2] = v; p[i + 3] = 255;
  }
  x.putImageData(data, 0, 0);
  return c.toDataURL('image/png');
}
async function withOcrWorker(fn) {
  const Tess = await loadTesseract();
  const worker = await Tess.createWorker('eng', 1, {
    workerPath: VENDOR_BASE + 'worker.min.js',
    corePath: VENDOR_BASE,
    langPath: VENDOR_BASE,
    logger: (msg) => {
      if (msg && msg.status === 'recognizing text') setOcrStatus('초음파 수치 읽는 중… ' + Math.round((msg.progress || 0) * 100) + '%', 'busy');
    },
  });
  try {
    try {
      await worker.setParameters({
        tessedit_char_whitelist: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz=/:.,-+%()' ",
        preserve_interword_spaces: '1',
      });
    } catch { /* 엔진 버전에 따라 파라미터가 없을 수 있다 — 기본값으로 계속 */ }
    return await fn(worker);
  } finally {
    try { await worker.terminate(); } catch { /* 이미 끝났으면 무시 */ }
  }
}
function hasLaAo(p) {
  return Boolean(p && (p.la !== null || p.ao !== null || p.laAo !== null));
}
function hasEchoValues(p) {
  return hasLaAo(p) || Boolean(p && Array.isArray(p.walls) && p.walls.length);
}
function mergeOcrParsed(list) {
  const keys = ['ao', 'la', 'laAo', 'laAoComputed', 'lvidd', 'lvids', 'lviddn', 'fs', 'ef', 'e', 'a', 'ea', 'ePrime', 'eePrime', 'trVmax', 'trpg', 'mrVmax', 'date'];
  const out = { walls: [], wallMax: null };
  for (const p of list || []) {
    if (!p) continue;
    for (const k of keys) {
      if ((out[k] === null || out[k] === undefined || out[k] === '') && p[k] !== null && p[k] !== undefined && p[k] !== '') out[k] = p[k];
    }
    if (p.laAoMismatch) out.laAoMismatch = true;
    if (Array.isArray(p.walls) && p.walls.length && !out.walls.length) {
      out.walls = p.walls.slice(0, 4);
      out.wallMax = p.wallMax;
    }
  }
  return out;
}

async function runOcrForImage(im) {
  const img = await loadImage(im.dataUrl);
  const texts = [];
  let parsed = null;
  await withOcrWorker(async (worker) => {
    const tryPass = async (box, opts) => {
      const url = cropThresholdCanvas(img, box, opts);
      const r = await worker.recognize(url);
      texts.push((r && r.data && r.data.text) || '');
      parsed = parseEchoOverlayText(texts.join('\n'));
      return parsed;
    };
    setOcrStatus('초음파 수치 읽는 중… 1/3 — 왼쪽 위 글자 영역', 'busy');
    await tryPass({ x: 0, y: 0, w: 0.45, h: 0.35 }, { threshold: 185, yellow: true });
    if (!hasEchoValues(parsed)) {
      setOcrStatus('초음파 수치 읽는 중… 2/3 — 왼쪽 절반', 'busy');
      await tryPass({ x: 0, y: 0, w: 0.5, h: 0.6 }, { threshold: 170, yellow: true });
    }
    if (!hasEchoValues(parsed)) {
      setOcrStatus('초음파 수치 읽는 중… 3/3 — 화면 전체', 'busy');
      await tryPass({ x: 0, y: 0, w: 1, h: 1 }, { threshold: 185, yellow: true, scaleMax: 1900 });
    }
    // 좌측에 환자 정보가 있더라도 검사일이 주로 표시되는 우측 상단을 따로 확인한다.
    {
      const url = cropThresholdCanvas(img, { x: 0.5, y: 0, w: 0.5, h: 0.3 }, { threshold: 150, yellow: true });
      const r = await worker.recognize(url);
      const headerDate = parseEchoDate(r?.data?.text || '');
      if (headerDate) parsed.date = headerDate;
    }
  });
  return parsed;
}

function applyOcrResult(parsed, visit) {
  const { patch, notes } = ocrVisitPatch(parsed, visit, { weight: visit.weight });
  if (!Object.keys(patch).length) {
    setOcrStatus('검사일과 수치를 찾지 못했어요. 사진을 확인하고 직접 입력해 주세요.', 'warn');
    return;
  }
  Object.assign(visit, patch);
  state.sample = false;
  renderVisits();
  scheduleRender(true);
  saveState();
  const summary = [patch.date && `검사일 ${fmtDate(patch.date)}`, describeOcrResult(parsed)].filter(Boolean).join(' · ');
  if (!patch.date) notes.push('사진에서 검사일을 확인하지 못해 기존 날짜를 유지했습니다.');
  const head = `인식됨 · ${summary} → 최근 회차에 자동 입력했습니다. 날짜와 수치를 확인해 주세요.`;
  setOcrStatus([head, ...notes].join('\n'), parsed.laAoMismatch ? 'warn' : 'ok');
}

async function handleImageFiles(fileList) {
  const target = state;
  const visit = latestVisit();
  const initialDate = visit.date;
  const files = Array.from(fileList || []).filter((f) => /^image\//i.test(f.type || '') || /\.(png|jpe?g|webp|bmp)$/i.test(f.name || ''));
  if (!files.length) { setOcrStatus('이미지 파일(JPG·PNG)을 올려 주세요.', 'warn'); return; }
  if (ocrBusy) { toast('앞의 사진을 아직 읽는 중입니다 — 잠시만요'); return; }
  const slots = MAX_IMAGES - state.images.length;
  if (slots <= 0) { setOcrStatus(`사진은 최대 ${MAX_IMAGES}장까지입니다 — 먼저 하나를 ✕로 지워 주세요.`, 'warn'); return; }
  const use = files.slice(0, slots);
  if (files.length > slots) toast(`사진은 최대 ${MAX_IMAGES}장 — ${slots}장만 넣었습니다`);
  ocrBusy = true;
  try {
    const added = [];
    for (const f of use) {
      const dataUrl = await compressImage(f);
      if (target !== state) return;
      const im = { id: uid('img'), dataUrl, caption: '' };
      added.push(im);
    }
    state.images.push(...added);
    renderImages();
    saveState();
    scheduleRender(true);
    setOcrStatus('초음파 수치 읽는 중… (처음 한 번은 엔진 준비로 몇 초 걸립니다)', 'busy');
    const parsedList = [];
    for (let i = 0; i < added.length; i += 1) {
      if (added.length > 1) setOcrStatus(`초음파 수치 읽는 중… ${i + 1}/${added.length}번째 사진`, 'busy');
      parsedList.push(await runOcrForImage(added[i]));
      if (target !== state) return;
      if (visit !== latestVisit() || visit.date !== initialDate || added.some(im => !state.images.includes(im))) {
        setOcrStatus('검사 회차나 첨부 사진이 변경되어 자동 입력하지 않았습니다.', 'warn');
        return;
      }
    }
    // 같은 회차에 서로 다른 검사일의 수치가 합쳐지거나 과거 검사 기록이 바뀌지 않게 한다.
    const parsed = mergeOcrParsed(parsedList);
    const dates = new Set([...state.images.map(im => im.scanDate), ...parsedList.map(p => p.date)].filter(Boolean));
    let conflict = '';
    if (dates.size > 1) conflict = '사진의 검사일이 서로 다릅니다. 같은 날짜의 사진만 한 회차에 넣어 주세요.';
    else if (parsed.date > todayISO()) conflict = `사진 날짜(${fmtDate(parsed.date)})가 오늘보다 늦습니다. 검사일을 확인해 주세요.`;
    else if (parsed.date && state.visits.some(v => v !== visit && v.date && v.date >= parsed.date)) {
      conflict = `사진 날짜(${fmtDate(parsed.date)})가 이전 회차와 같거나 더 이릅니다. 해당 검사 기록을 열어 주세요.`;
    }
    if (conflict) {
      state.images = state.images.filter(im => !added.includes(im));
      renderImages();
      scheduleRender(true);
      saveState();
      setOcrStatus('사진과 수치를 반영하지 않았습니다. ' + conflict, 'warn');
      return;
    }
    added.forEach((im, i) => { if (parsedList[i].date) im.scanDate = parsedList[i].date; });
    applyOcrResult(parsed, visit);
  } catch (err) {
    if (target !== state) return;
    console.error(err);
    setOcrStatus('사진을 처리하지 못했습니다 — ' + (err && err.message ? err.message : '다시 시도해 주세요'), 'warn');
  } finally {
    ocrBusy = false;
    const input = $('#imgInput');
    if (input) input.value = '';
  }
}

// ── 내보내기 ────────────────────────────────────────────────
function downloadText(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
    return navigator.clipboard.writeText(text).then(() => true, () => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}
function fallbackCopy(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

function saveHtmlFile() {
  const model = renderNow();
  if (!model || model.empty) {
    toast(reportIssue() || '검사일과 심초음파 수치 또는 병기를 입력해 주세요.');
    return;
  }
  try {
    /* 단독 HTML 은 파일을 어디로 내려받아 열어도 Pretendard 가 떠 있도록 글꼴 주소를 사이트 절대 경로로 바꾼다 */
    const html = lastHtml.replace('href="fonts/checkup/ui.css"',
      'href="https://wecarevet.github.io/wecarevet/fonts/checkup/ui.css"');
    downloadText(lastFilename, html, 'text/html;charset=utf-8');
    toast(`저장했습니다 — ${lastFilename}`);
    drafts.archiveExport();
  } catch (err) {
    toast('저장하지 못했습니다: ' + (err && err.message ? err.message : '다시 시도해 주세요'));
  }
}
function printReport() {
  const previous = lastHtml;
  if (renderNow().empty) { toast(reportIssue() || '검사일과 심초음파 수치 또는 병기를 입력해 주세요.'); return; }
  const frame = $('#preview');
  const print = () => {
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    } catch {
      toast('인쇄 창을 열지 못했습니다. HTML 저장 후 브라우저에서 인쇄해 주세요.');
    }
  };
  if (previous !== lastHtml || frame.contentDocument.readyState !== 'complete') frame.addEventListener('load', print, { once: true });
  else print();
}
async function copyPlainText() {
  const model = renderNow();
  if (!model || model.empty) { toast(reportIssue() || '검사일과 심초음파 수치 또는 병기를 입력해 주세요.'); return; }
  const clinic = String(state.patient.clinicName || '').trim() || '위케어동물의료센터';
  const plain = heartReportPlainText(model, { clinic, today: todayISO() });
  const ok = await copyText(plain);
  toast(ok ? '보고서 요약을 복사했습니다 — 카톡·문자에 붙여 넣으세요' : '복사하지 못했습니다 — 미리보기를 직접 선택해 주세요');
}
function hasGuideEdits() {
  return [state.guide, state.guide.alternate].some(g =>
    g && (g.common.edited || Object.values(g.stages).some(s => s?.edited)));
}
function hasWork() {
  return state.sample || ['name','chartNo','breed','birth','ageText','ownerName','sex'].some(key => state.patient[key])
    || state.images.length || state.visits.length > 1 || state.visits.some(v => hasFindings(v) || v.note || v.meds || v.manualNextDue || v.weight)
    || hasGuideEdits() || hasVerdictEdit();
}
function freshReport() {
  const doctor = state.patient.doctor || '박성수';
  const clinic = state.patient.clinicName || '위케어동물의료센터';
  state = blankState();
  state.patient.doctor = doctor;
  state.patient.clinicName = clinic;
  drafts.reset();
}
function newPatient() {
  if (!state.sample && hasWork() && !window.confirm('새 환자로 시작할까요? 따로 임시저장하지 않은 내용은 사라집니다.')) return;
  freshReport();
  afterStateReplaced();
  toast('새 환자로 초기화했습니다');
}
function openExample() {
  if (hasWork() && !state.sample && !confirm('예시 보고서를 열까요? 따로 임시저장하지 않은 내용은 사라집니다.')) return;
  drafts.reset();
  state = exampleState();
  afterStateReplaced();
  toast('예시입니다. 실제 환자 작성은 새 환자로 시작하세요.');
}
function startFollowUp(saved, title, message) {
  const prior = normalizeState(saved);
  const visits = prior.visits.sort(byExamDate);
  const last = visits.at(-1);
  const date = todayISO();
  if (prior.sample) return message('예시 보고서에서는 재진을 시작할 수 없습니다.');
  if (!last.date || !hasFindings(last)) return message('최근 회차가 미완성입니다. ‘불러오기’로 이어서 작성해 주세요.');
  if (last.date >= date) return message(last.date === date
    ? '오늘 검사 기록이 있습니다. ‘불러오기’로 오늘 회차를 수정해 주세요.'
    : '검사일이 오늘보다 늦습니다. ‘불러오기’로 날짜를 먼저 확인해 주세요.');

  const p = prior.patient;
  const current = state.patient;
  const chart = String(current.chartNo || '').trim();
  const chartMatch = chart && chart === String(p.chartNo || '').trim();
  const hasExam = state.images.length || state.visits.length > 1 ||
    state.visits.some(v => hasFindings(v) || v.note || v.meds || v.manualNextDue || v.date !== date) ||
    hasGuideEdits();
  // 플러스벳에서 방금 확인한 정보는 번호와 환자 정보가 모두 일치할 때만 사용한다.
  const verified = chartMatch && !hasExam && !state.sample && current.name && String(current.name).trim() === String(p.name).trim() &&
    ['species', 'birth', 'sex', 'ownerName', 'breed'].every(key =>
      !p[key] || !current[key] || String(p[key]).trim() === String(current[key]).trim());
  if (hasWork() && !state.sample && !verified &&
    !confirm(`${title}\n\n이 기록에서 재진을 시작할까요? 현재 화면에서 따로 저장하지 않은 변경 사항은 사라집니다.`)) return false;
  if (verified && !confirm(`${title}\n\n같은 환자라면 현재 입력한 환자 정보와 체중을 반영해 재진을 시작합니다. 계속할까요?`)) return false;

  const today = blankVisit(date);
  p.ageText = '';
  if (verified) {
    // 오늘 확인한 체중만 새 회차에 반영하고, 이전 검사 체중은 복사하지 않는다.
    today.weight = latestVisit().weight;
    for (const key of ['birth', 'ageText', 'sex', 'breed', 'ownerName']) {
      if (current[key]) p[key] = current[key];
    }
  }
  const next = blankState();
  next.patient = p;
  next.historyCount = visits.length;
  next.visits = [...visits, today];
  next.reportGraphs = { ...prior.reportGraphs };
  next.guide.style = prior.guide.style;
  next.guide.on = prior.guide.on;
  next.guide.prognosis = prior.guide.prognosis;
  state = next;
  afterStateReplaced();
  return true;
}
function applyPatient({ weight, ...patch }) {
  const patient = state.patient;
  const differs = ['chartNo','name','ownerName','birth','sex'].some(k =>
    patient[k] && patch[k] && String(patient[k]).trim() !== patch[k]);
  const hasExam = state.images.length || state.visits.some(v => hasFindings(v) || v.note || v.meds || v.manualNextDue);
  const speciesChange = patch.species && patch.species !== patient.species;
  const newRecord = differs || (speciesChange && (hasExam || patient.name || patient.chartNo));
  if (state.sample || newRecord) {
    if (!state.sample && !confirm('현재 환자와 정보가 다릅니다. 기존 검사와 사진을 제외하고 새 환자로 시작할까요?\n따로 임시저장하지 않은 변경 사항은 사라집니다.')) return false;
    freshReport();
  } else {
    const target = latestVisit();
    const checks = [];
    if (hasExam && !(patch.chartNo && patch.chartNo === patient.chartNo)) {
      checks.push('지금 작성 중인 검사와 같은 환자인지 확인해 주세요.');
    }
    if (weight && Number(target.weight) !== Number(weight) && target.weight) {
      const date = target.date ? fmtDate(target.date) : '날짜 미입력';
      checks.push(`${date} 회차의 체중을 ${target.weight ? target.weight + ' kg에서 ' : ''}${weight} kg으로 변경합니다.`);
    }
    if (checks.length && !confirm([...checks, '환자 정보를 적용할까요?'].join('\n'))) return false;
  }
  Object.assign(state.patient, patch);
  if (weight) latestVisit().weight = weight;
  state.sample = false;
  afterStateReplaced();
  toast(weight ? `환자 정보 적용 · 최근 회차에 체중 ${weight} kg을 입력했습니다.` : '환자 정보를 적용했습니다.');
  return true;
}
function afterStateReplaced() {
  dueDateOpen = false;
  clearPatientCapture?.();
  document.body.dataset.tab = 'form';
  $('#tabForm').setAttribute('aria-selected', 'true');
  $('#tabPreview').setAttribute('aria-selected', 'false');
  window.scrollTo(0, 0);
  fillPatientInputs();
  ensurePhilosophy();
  $('#historyToggle').setAttribute('aria-expanded', 'false');
  renderVisits();
  renderImages();
  $('#phiText').value = state.guide.common.text || '';
  const comorbInput = $('#comorbidInput');
  if (comorbInput) comorbInput.value = '';
  guideRenderKey = '';
  setOcrStatus('');
  renderNow();
  syncVerdictEditor(lastModel, true);
  saveState(true);
}

// ── 이벤트 연결 ─────────────────────────────────────────────
function onPatientEdit(e) {
  const el = e.target.closest('[data-p]');
  if (!el) return;
  const key = el.dataset.p;
  state.patient[key] = el.value;
  state.sample = false;
  if (key === 'species') {
    if (isCat()) {
      for (const v of state.visits) if (v.stageOverride === 'HCM') v.stageOverride = '';
    }
    state.guide.common.edited = false;
    if (state.guide.alternate) state.guide.alternate.common.edited = false;
    fillPatientInputs();
    renderVisits();
    ensurePhilosophy();
    guideRenderKey = '';
    scheduleRender(true);
    saveState();
    return;
  }
  if (key === 'heartDisease') {
    guideRenderKey = '';
    scheduleRender(true);
    saveState();
    return;
  }
  scheduleRender();
  saveState();
}
function visitOfEl(el) {
  const card = el.closest('[data-visit]');
  if (!card) return null;
  return state.visits.find((v) => v.id === card.dataset.visit) || null;
}
function onVisitEdit(e) {
  const el = e.target.closest('[data-field]');
  if (!el) return;
  const visit = visitOfEl(el);
  if (!visit) return;
  const field = el.dataset.field;
  if (el.type === 'checkbox') visit[field] = el.checked;
  else visit[field] = el.value;
  state.sample = false;
  if (field === 'date' && visit.manualNextMonths) {
    // 개월 뒤 버튼으로 정한 재진일은 바뀐 검사일을 기준으로 연·월을 다시 맞춘다.
    visit.manualNextDue = addMonthsYM(visit.date || todayISO(), visit.manualNextMonths);
  }
  // 03 회차의 TR/PH 기록과 04 동반 진단 칩을 서로 맞춘다(TRPG 로 폐고혈압을 자동 추론하지 않는다).
  if (['trPresent', 'trVmax', 'phGrade'].includes(field)) syncVisitComorbiditiesFromFields(visit, field);
  if (field === 'date' && e.type === 'change') {
    sortVisits();
    renderVisits();
    scheduleRender(true);
    saveState();
    return;
  }
  if (e.type === 'change' && (el.tagName === 'SELECT')) {
    if (field === 'stageOverride') {
      syncGuideEditorFromLatest(true);
    }
    scheduleRender(true);
    saveState();
    return;
  }
  scheduleRender();
  saveState();
}
function syncGuideEditorFromLatest(force = false) {
  // 회차 카드에서 병기를 바꿨을 때 단계 안내 편집기의 선택값·문구를 맞춘다
  const lv = latestVisit();
  const sel = $('#guideStage');
  if (sel) {
    const want = lv ? (lv.stageOverride || '') : '';
    if (sel.value !== want) sel.innerHTML = guideStageOptionsHtml(want);
    sel.value = want;
  }
  const model = buildModel();
  syncGuideEditor(model, force);
}
function onVisitsClick(e) {
  const del = e.target.closest('[data-visit-del]');
  const copy = e.target.closest('[data-visit-copy]');
  const card = e.target.closest('[data-visit]');
  if (!card) return;
  const visit = state.visits.find((v) => v.id === card.dataset.visit);
  if (!visit) return;
  if (del) {
    if (state.visits.length <= state.historyCount + 1) {
      toast('회차는 최소 1개는 있어야 합니다');
      return;
    }
    const hasData = hasFindings(visit) || visit.weight || visit.note || visit.meds || visit.manualNextDue;
    if (hasData && !window.confirm('이 회차의 수치를 지울까요?')) return;
    state.visits = state.visits.filter((v) => v.id !== visit.id);
    state.sample = false;
    renderVisits();
    scheduleRender(true);
    saveState();
    toast('회차를 삭제했습니다');
    return;
  }
  if (copy) {
    const cloned = { ...visit, id: uid('v'), date: todayISO(), manualNextDue: '', manualNextMonths: '' };
    state.visits.push(cloned);
    state.sample = false;
    renderVisits();
    scheduleRender(true);
    saveState();
    toast('이 회차 값을 복사해 새 회차를 만들었습니다');
  }
}
function addVisit(copyLatest = false) {
  let v;
  if (copyLatest && state.visits.length) {
    const lv = latestVisit();
    v = { ...lv, id: uid('v'), date: todayISO(), manualNextDue: '', manualNextMonths: '' };
  } else {
    v = blankVisit(todayISO());
  }
  state.visits.push(v);
  state.sample = false;
  renderVisits();
  scheduleRender(true);
  saveState();
  const card = $(`#visits [data-visit="${v.id}"]`);
  if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function onGuideEditorInput(e) {
  const model = buildModel();
  const stage = model.stage;
  const tpl = guideTemplateInfo(stage, model);
  if (!tpl) return;
  const g = ensureStageGuide(stage, model);
  if (!g) return;
  if (e.target.id === 'guideText') {
    const st = g.st;
    const original = guideLines(st.text).filter((_, i) => !st.emphasis?.[i]);
    st.text = e.target.value;
    st.emphasis = guideEmphasis(guideLines(st.text), [...guideFor(stage, model).bullets, ...original]);
  }
  g.st.qa = guideQaFromDom();
  g.st.edited = true;
  guideRenderKey = stage + '|e|' + (isCat() ? 'cat' + catDisease() : 'dog');
  state.sample = false;
  scheduleRender();
  saveState();
}
function onGuideEditorClick(e) {
  const model = buildModel();
  const stage = model.stage;
  const tpl = guideTemplateInfo(stage, model);
  if (!tpl) return;
  const g = ensureStageGuide(stage, model);
  if (!g) return;
  const del = e.target.closest('[data-qa-del]');
  if (del) {
    const i = Number(del.dataset.qaDel);
    g.st.qa = guideQaFromDom();
    g.st.qa.splice(i, 1);
    g.st.text = $('#guideText') ? $('#guideText').value : g.st.text;
    g.st.edited = true;
    renderGuideEditor(model);
    scheduleRender(true);
    saveState();
    toast('질문 카드를 삭제했습니다');
    return;
  }
  if (e.target.closest('#btnQaAdd')) {
    g.st.qa = guideQaFromDom();
    g.st.text = $('#guideText') ? $('#guideText').value : g.st.text;
    g.st.qa.push({ q: '', a: '' });
    g.st.edited = true;
    renderGuideEditor(model, { focusQa: g.st.qa.length - 1 });
    scheduleRender(true);
    saveState();
  }
}
// 두 종류의 안내 멘트를 오가더라도 각 문구의 수정본을 따로 유지한다.
function changeGuideStyle(style) {
  const g = state.guide;
  if (style === g.style || !['simple', 'wecare'].includes(style)) return;
  const previous = { common: g.common, stages: g.stages };
  g.common = g.alternate?.common || { text: '', edited: false };
  g.stages = g.alternate?.stages || {};
  g.alternate = previous;
  g.style = style;
  guideRenderKey = '';
  scheduleRender(true);
  saveState();
}
function onGuideReset() {
  const model = buildModel();
  const stage = model.stage;
  const tpl = guideTemplateInfo(stage, model);
  const hadVerdict = hasVerdictEdit();
  state.verdictEdit = { lead: '', body: '', bullets: '' };
  state.guide.common.edited = false;
  state.guide.common.text = phiTextDefaultFor(state.patient.species || 'dog', stage);
  const phi = $('#phiText');
  if (phi) phi.value = state.guide.common.text;
  if (!tpl) {
    if (hadVerdict) {
      state.sample = false;
      syncVerdictEditor(model, true);
      scheduleRender(true);
      saveState();
      toast('02 확인한 점 문구를 자동 문구로 되돌렸습니다 · 병기를 고르면 단계별 안내가 채워집니다');
    } else {
      toast('병기를 고르면 기본 멘트가 채워집니다');
    }
    return;
  }
  delete state.guide.stages[stage];
  state.sample = false;
  ensureStageGuide(stage, buildModel());
  renderGuideEditor(buildModel());
  syncVerdictEditor(buildModel(), true);
  scheduleRender(true);
  saveState();
  toast(`${tpl.label} 기본 멘트로 다시 채웠습니다`);
}
function onStageSelect(e) {
  const val = e.target.value;
  const lv = latestVisit();
  if (!lv) return;
  lv.stageOverride = val;
  state.sample = false;
  // 회차 카드의 병기 선택값도 맞춘다
  const cardSel = $(`#visits [data-visit="${lv.id}"] [data-field="stageOverride"]`);
  if (cardSel) cardSel.value = val;
  renderGuideEditor(buildModel(), { });
  scheduleRender(true);
  saveState();
}
function onTab(tab) {
  const changed = document.body.dataset.tab !== tab;
  document.body.dataset.tab = tab;
  const tf = $('#tabForm'), tp = $('#tabPreview');
  if (tf) tf.setAttribute('aria-selected', String(tab === 'form'));
  if (tp) tp.setAttribute('aria-selected', String(tab === 'preview'));
  if (tab === 'preview') renderNow();
  // 작성 ↔ 미리보기 전환 때는 이전 화면의 스크롤 위치를 이어받지 않고 맨 위에서 시작한다.
  if (changed) {
    window.scrollTo(0, 0);
    if (tab === 'preview') {
      const resetFrame = () => {
        const frame = $('#preview');
        try { frame && frame.contentWindow && frame.contentWindow.scrollTo(0, 0); } catch { /* 미리보기 문서는 이어서 다시 그려진다 */ }
      };
      /* 막 보이기 시작한 iframe 은 아직 display:none 레이아웃일 수 있어, 화면에 붙은 다음 프레임에 다시 올린다 */
      resetFrame();
      if (window.requestAnimationFrame) requestAnimationFrame(resetFrame);
      setTimeout(resetFrame, 60);
    }
  }
}

// 터치 기기·휴대폰에서는 키보드(Ctrl+V) 대신 터치에 맞는 안내를 보여 준다.
// (포인터가 마우스로 보고되는 겸용 기기까지 잡도록 maxTouchPoints 도 본다)
function markTouchUI() {
  const root = document.documentElement;
  const hoverNone = window.matchMedia && window.matchMedia('(hover: none), (pointer: coarse)').matches;
  const narrowTouch = (navigator.maxTouchPoints || 0) > 0 && window.matchMedia && window.matchMedia('(max-width: 1100px)').matches;
  root.classList.toggle('touch-ui', !!(hoverNone || narrowTouch));
}

// ── JSON 저장 · 불러오기 ───────────────────────────────────
function jsonSave() {
  renderNow();
  const name = String(state.patient.name || '환자').replace(/[\\/:*?"<>|\s]+/g, '') || '환자';
  try {
    downloadText(`심장보고서_${name}_${todayISO()}.json`, JSON.stringify(state, null, 2), 'application/json;charset=utf-8');
    toast('JSON 파일로 저장했습니다');
  } catch {
    toast('JSON 저장에 실패했습니다');
  }
}
async function jsonLoad(file) {
  try {
    const text = await file.text();
    const raw = JSON.parse(text);
    if (!raw || raw.v !== 1 || !raw.patient || !Array.isArray(raw.visits)) { toast('심장 보고서 편집 파일이 아닙니다'); return; }
    if (hasWork() && !state.sample && !confirm('편집 파일을 열까요? 따로 임시저장하지 않은 변경 사항은 사라집니다.')) return;
    state = normalizeState(raw);
    drafts.reset();
    afterStateReplaced();
    toast('불러왔습니다 — 미리보기를 확인해 주세요');
  } catch (err) {
    toast('불러오지 못했습니다: ' + (err && err.message ? err.message : '형식 오류'));
  }
}

function bind() {
  markTouchUI();
  if (window.matchMedia) {
    const mq = window.matchMedia('(hover: none), (pointer: coarse)');
    if (mq.addEventListener) mq.addEventListener('change', markTouchUI);
  }
  drafts = initDrafts({
    getState: () => state,
    onFollowUp: startFollowUp,
    onLoad(saved) {
      state = normalizeState(saved);
      afterStateReplaced();
    },
    toast,
  });
  $('#historyToggle').addEventListener('click', e => {
    const btn = e.currentTarget;
    const show = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(show));
    $$('#visits .history').forEach(card => { card.hidden = !show; });
  });
  clearPatientCapture = initPatientCapture({
    getPatient: () => state.patient,
    getTarget: () => latestVisit(),
    onEchoPaste(file) {
      onTab('form');
      $('#imagePanel').scrollIntoView({ block: 'start' });
      return handleImageFiles([file]);
    },
    onApply: applyPatient, toast, loadTesseract,
    onShow() {
      onTab('form');
      $('#patientPanel').scrollIntoView({ block: 'start' });
    },
  });
  const extra = $('#extra');
  document.addEventListener('click', e => {
    if (!extra.contains(e.target) || e.target.closest('.menu')) extra.open = false;
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') extra.open = false;
  });
  function shortcut(e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      if (!document.querySelector('dialog[open]') && !e.repeat) $('#btnTempSave').click();
    }
  }
  document.addEventListener('keydown', shortcut);
  $('#preview').addEventListener('load', () => $('#preview').contentDocument?.addEventListener('keydown', shortcut));
  $('#btnExample').addEventListener('click', openExample);
  $('#openExample').addEventListener('click', openExample);
  const links = $$('.sections a');
  function highlightSection() {
    const top = $('.topbar').offsetHeight + 50;
    const current = links.filter(a => $(a.hash).getBoundingClientRect().top <= top).pop() || links[0];
    for (const a of links) {
      if (a === current) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    }
  }
  window.addEventListener('scroll', highlightSection, { passive: true });
  const form = $('#paneForm');
  const dueInput = $('#manualNextDue');
  const monthInput = $('#manualNextMonth');
  function changeDue(value) {
    const lv = latestVisit();
    if (!lv) return;
    lv.manualNextDue = value;
    lv.manualNextMonths = '';
    state.sample = false;
    scheduleRender(true);
    saveState();
  }
  dueInput.addEventListener('input', () => changeDue(dueInput.value));
  if (monthInput) monthInput.addEventListener('input', () => changeDue(monthInput.value));
  $$('.due-chip').forEach((btn) => btn.addEventListener('click', () => {
    const lv = latestVisit();
    if (!lv) return;
    const n = Number(btn.dataset.dueMonths);
    if (!Number.isInteger(n) || n < 1) return;
    lv.manualNextDue = addMonthsYM(lv.date || todayISO(), n);
    lv.manualNextMonths = String(n);
    dueDateOpen = false;
    state.sample = false;
    scheduleRender(true);
    saveState();
    const info = nextDueInfo(lv.manualNextDue, { examDate: lv.date || todayISO(), months: n });
    toast(`다음 재진일 · ${info.label}`);
  }));
  $('#clearDue').addEventListener('click', () => {
    const lv = latestVisit();
    if (lv) { lv.manualNextDue = ''; lv.manualNextMonths = ''; }
    dueDateOpen = false;
    state.sample = false;
    scheduleRender(true);
    saveState();
    dueInput.focus();
  });
  $('#toggleDueDate').addEventListener('click', () => {
    dueDateOpen = !dueDateOpen;
    syncDueField(buildModel());
    if (dueDateOpen) dueInput.focus();
  });
  $('#reportChartChoices').addEventListener('change', e => {
    const key = e.target.dataset.reportMetric;
    if (!key) return;
    state.reportGraphs[key] = e.target.checked;
    scheduleRender(true);
    saveState();
  });
  form.addEventListener('input', (e) => {
    if (e.target.closest('#verdictEditor')) { onVerdictInput(e); return; }
    if (e.target.closest('#guideEditor')) { onGuideEditorInput(e); return; }
    if (e.target.closest('#phiText')) {
      state.guide.common.text = e.target.value;
      state.guide.common.edited = true;
      state.sample = false;
      scheduleRender();
      saveState();
      return;
    }
    if (e.target.closest('[data-p]')) onPatientEdit(e);
    else if (e.target.closest('#visits [data-field]')) onVisitEdit(e);
    else if (e.target.closest('[data-img-cap]')) {
      const im = state.images.find((x) => x.id === e.target.dataset.imgCap);
      if (im) { im.caption = e.target.value; scheduleRender(); saveState(); }
    }
  });
  form.addEventListener('change', (e) => {
    const t = e.target;
    if (t.closest('[data-p]')) onPatientEdit(e);
    else if (t.closest('#visits [data-field]')) onVisitEdit(e);
    else if (t.id === 'imgInput') handleImageFiles(t.files);
    else if (t.id === 'guideStyle') changeGuideStyle(t.value);
    else if (t.id === 'guideOn') {
      state.guide.on = t.checked;
      state.sample = false;
      renderGuideEditor(buildModel());
      scheduleRender(true);
      saveState();
    } else if (t.id === 'guideStage') onStageSelect(e);
    else if (t.id === 'prognosisOn') {
      state.guide.prognosis = t.checked;
      state.sample = false;
      scheduleRender(true);
      saveState();
    }
  });
  const comorbInput = $('#comorbidInput');
  if (comorbInput) comorbInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addComorbidFromInput(); }
  });
  form.addEventListener('click', (e) => {
    const comChip = e.target.closest('[data-comorbid]');
    if (comChip) { toggleComorbid(comChip.dataset.comorbid); return; }
    if (e.target.closest('#btnComorbidAdd')) { addComorbidFromInput(); return; }
    if (e.target.closest('#visits')) { onVisitsClick(e); return; }
    if (e.target.closest('#verdictEditor')) { onVerdictClick(e); return; }
    if (e.target.closest('#guideEditor')) { onGuideEditorClick(e); return; }
    const imgDel = e.target.closest('[data-img-del]');
    if (imgDel) {
      state.images = state.images.filter((im) => im.id !== imgDel.dataset.imgDel);
      state.sample = false;
      renderImages();
      scheduleRender(true);
      saveState();
      return;
    }
    if (e.target.closest('#btnAddVisit')) { addVisit(false); return; }
    if (e.target.closest('#btnCopyVisit')) { addVisit(true); return; }
    if (e.target.closest('#btnGuideReset')) { onGuideReset(); return; }
    if (e.target.closest('#btnQaAdd')) { onGuideEditorClick(e); }
  });
  $('#btnSaveHtml').addEventListener('click', saveHtmlFile);
  $('#btnPrint').addEventListener('click', printReport);
  $('#btnCopy').addEventListener('click', copyPlainText);
  $('#btnNew').addEventListener('click', newPatient);
  $('#btnJsonSave').addEventListener('click', jsonSave);
  $('#btnJsonLoad').addEventListener('click', () => $('#jsonInput').click());
  $('#jsonInput').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) jsonLoad(f);
    e.target.value = '';
  });
  const tf = $('#tabForm'), tp = $('#tabPreview');
  if (tf) tf.addEventListener('click', () => onTab('form'));
  if (tp) tp.addEventListener('click', () => onTab('preview'));
  window.addEventListener('pagehide', () => { if (dirty) saveState(true); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && dirty) saveState(true); });
}

function init() {
  fillPatientInputs();
  renderVisits();
  renderImages();
  $('#phiText').value = state.guide.common.text || '';
  bind();
  renderNow();
  showSaveStatus(state.sample ? '예시 보고서' : hasWork() ? '자동저장본 복원' : '이 브라우저에 자동저장');
  // 테스트·디버그용 (읽기 전용 스냅샷)
  window.__hrApp = {
    getState: () => JSON.parse(JSON.stringify(state)),
    getHtml: () => lastHtml,
    getModel: () => lastModel,
    parseEchoOverlayText,
    runNow: () => renderNow(),
  };
}
init();
