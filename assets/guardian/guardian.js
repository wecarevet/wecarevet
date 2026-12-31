// 마이 위케어 — 보호자용 앱 (guardian.html)
// · 공개 저장소에는 실제 데이터가 없다. 보호자는 '전용 링크 토큰(?t=)' + '휴대폰 뒤 4자리'로만 들어온다.
// · anon 키는 SECURITY DEFINER RPC 5개(verify / portal_load / get_report / get_doc / logout)만 호출한다.
//   guardian_* 테이블 직접 조회는 하지 않는다(RLS·권한 회수로 차단되어 있다).
// · 세션 토큰(30일)과 링크 토큰은 이 기기 localStorage 에만 둔다.
const BASE = 'https://jalkyairkabcnkovpgrb.supabase.co';
const KEY = 'sb_publishable_00zqXFG2mlFW2sJJBhDxuA_s0l_BQLN';
const STORE = 'wc_guardian_portal_v1';
const CLINIC_TEL = '031-994-6346';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));

const screens = {
  loading: $('#scrLoading'),
  link: $('#scrLinkNeeded'),
  login: $('#scrLogin'),
  portal: $('#scrPortal'),
};
const gTop = $('#gTop');
const gTabs = $('#gTabs');
const logoutBtn = $('#logoutBtn');
const pinForm = $('#pinForm');
const pinInputs = $$('.g-pin-box');
const pinSubmit = $('#pinSubmit');
const loginMsg = $('#loginMsg');
const viewer = $('#viewer');
const viewerTitle = $('#viewerTitle');
const viewerBody = $('#viewerBody');
const viewerClose = $('#viewerClose');
const viewerShare = $('#viewerShare');
const viewerDownload = $('#viewerDownload');
const toastEl = $('#toast');

let token = null;
let urlToken = null;
let session = null;
let expiresAt = null;
let loaded = null;
let activeTab = 'home';
let busy = false;
let currentView = null;
let lockTimer = 0;
let lockUntil = 0;
let toastTimer = 0;

// ── 유틸 ────────────────────────────────────────────────────
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function validToken(v) {
  return typeof v === 'string' && /^[a-f0-9]{32,128}$/i.test(v) ? v.toLowerCase() : null;
}
function validSession(v) {
  return typeof v === 'string' && /^[a-f0-9]{32,128}$/i.test(v) ? v.toLowerCase() : null;
}
function readStore() {
  try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { return null; }
}
function saveStore(patch) {
  try {
    const saved = readStore() || {};
    const next = { ...saved, ...patch };
    if (!next.session) delete next.session;
    if (!next.token) delete next.token;
    localStorage.setItem(STORE, JSON.stringify(next));
  } catch { /* 사생활 보호 모드 등 저장 불가 — 이번 방문 동안만 동작 */ }
}
function clearStore() {
  try { localStorage.removeItem(STORE); } catch {}
}
function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2400);
}
function fmtDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[1]}.${m[2]}.${m[3]}` : '';
}
function localMidnight(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }
function dayDiff(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return null;
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Math.round((target - localMidnight(new Date())) / 86400000);
}
function ddayInfo(iso) {
  const n = dayDiff(iso);
  if (n === null) return { main: '', small: '', cls: '' };
  if (n === 0) return { main: 'D-DAY', small: '오늘', cls: 'today' };
  if (n > 0) return { main: `D-${n}`, small: '남음', cls: n <= 7 ? 'soon' : '' };
  return { main: `D+${-n}`, small: '지남', cls: 'over' };
}
function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1048576) return `${Math.round(v / 1024)} KB`;
  return `${(v / 1048576).toFixed(1)} MB`;
}
function safeName(s) {
  return String(s || 'file').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'file';
}
function b64ToBlob(b64, mime) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime || 'application/octet-stream' });
}

async function rpc(name, body, timeoutMs = 30000) {
  const res = await fetch(`${BASE}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
    cache: 'no-store', credentials: 'omit', redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw Object.assign(new Error('rpc'), { status: res.status });
  return res.json();
}

// ── 화면 전환 ───────────────────────────────────────────────
function show(name) {
  Object.entries(screens).forEach(([k, el]) => { el.hidden = k !== name; });
  const portal = name === 'portal';
  gTop.hidden = !portal;
  gTabs.hidden = !portal;
  window.scrollTo(0, 0);
}

function clearPin() {
  pinInputs.forEach((el) => { el.value = ''; el.classList.remove('filled'); });
  updatePinButton();
}
function updatePinButton() {
  const full = pinInputs.every((el) => /^\d$/.test(el.value));
  pinSubmit.disabled = busy || lockUntil > Date.now() || !full;
}
function pinCode() { return pinInputs.map((el) => el.value).join(''); }
function setMsg(text, kind = '') {
  loginMsg.textContent = text || '';
  loginMsg.classList.toggle('ok', kind === 'ok');
}
function setPinDisabled(flag) {
  pinInputs.forEach((el) => { el.disabled = flag; });
  pinSubmit.disabled = flag || !pinInputs.every((el) => /^\d$/.test(el.value));
}
function startLock(untilMs, fromServer = false) {
  lockUntil = untilMs;
  clearInterval(lockTimer);
  setPinDisabled(true);
  const tick = () => {
    const left = Math.max(0, lockUntil - Date.now());
    if (left <= 0) {
      clearInterval(lockTimer);
      lockTimer = 0;
      lockUntil = 0;
      setPinDisabled(false);
      updatePinButton();
      if (screens.login && !screens.login.hidden) setMsg('이제 다시 입력하실 수 있습니다.', 'ok');
      return;
    }
    const total = Math.ceil(left / 1000);
    const mm = String(Math.floor(total / 60)).padStart(2, '0');
    const ss = String(total % 60).padStart(2, '0');
    if (screens.login && !screens.login.hidden) {
      setMsg(`입력 횟수를 초과해 잠시 잠겼습니다. ${mm}:${ss} 후에 다시 시도해 주세요.`);
    }
  };
  if (fromServer) setMsg('입력 횟수를 초과해 잠시 잠겼습니다. 잠시 후 다시 시도해 주세요.');
  tick();
  lockTimer = setInterval(tick, 1000);
}

function showLogin(message = '') {
  clearInterval(lockTimer);
  lockTimer = 0;
  lockUntil = 0;
  busy = false;
  clearPin();
  setPinDisabled(false);
  updatePinButton();
  setMsg(message || '');
  show('login');
  setTimeout(() => { if (pinInputs[0] && !pinInputs[0].disabled) pinInputs[0].focus({ preventScroll: true }); }, 60);
}

function showLoadingError() {
  screens.loading.innerHTML = `<div class="g-center"><div class="g-welcome">
    <img class="g-logo" src="logo-mark.png" alt="위케어동물의료센터" width="84" height="84">
    <h1>연결이 잠시 끊겼습니다</h1>
    <p class="g-lead">인터넷 연결을 확인하신 뒤 다시 시도해 주세요.</p>
    <div class="g-actions-col"><button type="button" class="g-btn" id="retryLoad">다시 시도</button></div>
  </div></div>`;
  $('#retryLoad', screens.loading).addEventListener('click', () => { location.reload(); });
  show('loading');
}

// ── 로그인 ──────────────────────────────────────────────────
async function doVerify() {
  if (busy || lockUntil > Date.now()) return;
  const code = pinCode();
  if (!/^\d{4}$/.test(code)) { setMsg('뒷 4자리 숫자를 모두 입력해 주세요.'); return; }
  busy = true;
  setPinDisabled(true);
  setMsg('');
  try {
    const r = await rpc('guardian_verify', { p_token: token, p_last4: code });
    busy = false;
    if (r && r.ok) {
      session = validSession(r.session_token);
      expiresAt = r.expires_at || null;
      saveStore({ token, session, expiresAt, pet: r.pet || null });
      clearPin();
      show('loading');
      const ok = await loadPortal();
      if (!ok) showLogin('다시 로그인해 주세요.');
      return;
    }
    if (r && r.error === 'locked') {
      clearPin();
      const sec = Math.max(1, Number(r.retry_after) || 900);
      startLock(Date.now() + sec * 1000, true);
      return;
    }
    if (r && r.error === 'invalid') {
      clearPin();
      setPinDisabled(false);
      updatePinButton();
      setMsg(r.attempts_left
        ? `뒷 4자리가 일치하지 않습니다. ${r.attempts_left}번 더 입력하실 수 있습니다.`
        : '뒷 4자리가 일치하지 않습니다. 링크가 만료되었거나 비활성화된 경우 병원으로 문의해 주세요.');
      pinInputs[0].focus({ preventScroll: true });
      return;
    }
    clearPin();
    setPinDisabled(false);
    updatePinButton();
    setMsg('확인하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  } catch {
    busy = false;
    clearPin();
    setPinDisabled(false);
    updatePinButton();
    setMsg('연결이 원활하지 않습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.');
  }
}

let autoSubmitting = false;
function onPinInput(e) {
  const el = e.target;
  const digits = String(el.value || '').replace(/\D/g, '');
  const idx = Number(el.dataset.pinIndex) || 0;
  if (digits.length > 1) {
    // 붙여넣기 — 받은 숫자를 현재 칸부터 차례로 채운다
    for (let i = 0; i < digits.length && idx + i < pinInputs.length; i++) pinInputs[idx + i].value = digits[i];
    const nextEmpty = pinInputs.findIndex((x) => !x.value);
    pinInputs.forEach((x) => x.classList.toggle('filled', Boolean(x.value)));
    updatePinButton();
    if (nextEmpty >= 0) pinInputs[nextEmpty].focus({ preventScroll: true });
    else if (!autoSubmitting && !busy && lockUntil <= Date.now()) { autoSubmitting = true; setTimeout(() => { autoSubmitting = false; doVerify(); }, 30); }
    return;
  }
  el.value = digits.slice(-1);
  el.classList.toggle('filled', Boolean(el.value));
  if (el.value && idx < pinInputs.length - 1) pinInputs[idx + 1].focus({ preventScroll: true });
  updatePinButton();
  if (pinInputs.every((x) => /^\d$/.test(x.value)) && !autoSubmitting && !busy && lockUntil <= Date.now()) {
    autoSubmitting = true;
    setTimeout(() => { autoSubmitting = false; doVerify(); }, 30);
  }
}
function onPinKeydown(e) {
  const el = e.target;
  const idx = Number(el.dataset.pinIndex) || 0;
  if (e.key === 'Backspace' && !el.value && idx > 0) {
    pinInputs[idx - 1].value = '';
    pinInputs[idx - 1].classList.remove('filled');
    pinInputs[idx - 1].focus({ preventScroll: true });
    updatePinButton();
    e.preventDefault();
  } else if (e.key === 'ArrowLeft' && idx > 0) {
    pinInputs[idx - 1].focus({ preventScroll: true });
    e.preventDefault();
  } else if (e.key === 'ArrowRight' && idx < pinInputs.length - 1) {
    pinInputs[idx + 1].focus({ preventScroll: true });
    e.preventDefault();
  }
}
pinInputs.forEach((el) => {
  el.addEventListener('input', onPinInput);
  el.addEventListener('keydown', onPinKeydown);
  el.addEventListener('focus', () => el.select());
});
pinForm.addEventListener('submit', (e) => { e.preventDefault(); doVerify(); });

// ── 포털 불러오기 ───────────────────────────────────────────
async function loadPortal() {
  try {
    const r = await rpc('guardian_portal_load', { p_session: session });
    if (!r || !r.ok) {
      session = null;
      expiresAt = null;
      saveStore({ session: null, expiresAt: null });
      return false;
    }
    loaded = r;
    if (r.session_expires_at) { expiresAt = r.session_expires_at; saveStore({ session, expiresAt, token }); }
    if (r.pet) saveStore({ token, session, expiresAt, pet: r.pet });
    renderPortal();
    show('portal');
    setTab(activeTab);
    return true;
  } catch {
    showLoadingError();
    return false;
  }
}

async function logout() {
  const s = session;
  session = null;
  expiresAt = null;
  loaded = null;
  clearStore();
  if (s) { try { await rpc('guardian_logout', { p_session: s }); } catch {} }
  if (urlToken) {
    token = urlToken;
    showLogin('로그아웃되었습니다. 다시 보시려면 뒷 4자리를 입력해 주세요.');
  } else {
    token = null;
    show('link');
  }
}
logoutBtn.addEventListener('click', logout);

// ── 탭 ──────────────────────────────────────────────────────
const TAB_IDS = { home: 'panelHome', reports: 'panelReports', records: 'panelRecords', docs: 'panelDocs' };
function setTab(tab) {
  if (!TAB_IDS[tab]) tab = 'home';
  activeTab = tab;
  $$('#gTabs .g-tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  Object.entries(TAB_IDS).forEach(([k, id]) => { $('#' + id).hidden = k !== tab; });
  window.scrollTo(0, 0);
}
$$('#gTabs .g-tab').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

// ── 렌더 ────────────────────────────────────────────────────
const KIND_LABEL = { heart: '심장보고서', checkup: '건강검진', other: '보고서' };
const KIND_BADGE = { heart: 'navy', checkup: 'teal', other: 'gray' };
const REC_LABEL = { vaccine: '예방접종', heartworm: '심장사상충', visit: '내원' };
const REC_BADGE = { vaccine: 'navy', heartworm: 'teal', visit: 'gray' };
const REC_ICON = { vaccine: '💉', heartworm: '💊', visit: '🏥' };
const DOC_LABEL = { receipt: '진료비 영수증', detail: '세부내역서', opinion: '소견서', diagnosis: '진단서', other: '기타 서류' };
const DOC_BADGE = { receipt: 'navy', detail: 'teal', opinion: 'amber', diagnosis: 'rose', other: 'gray' };

function speciesLabel(s) { return s === 'cat' ? '고양이' : '강아지'; }
function speciesAvatar(s) { return s === 'cat' ? '🐱' : '🐶'; }
function petLine(pet) {
  const parts = [speciesLabel(pet.species)];
  if (pet.breed) parts.push(pet.breed);
  const by = /^(\d{4})/.exec(String(pet.birth_year || ''));
  if (by) {
    const age = new Date().getFullYear() - Number(by[1]);
    parts.push(age >= 0 && age < 40 ? `${by[1]}년생 (약 ${age}살)` : `${by[1]}년생`);
  }
  if (pet.sex) parts.push(pet.sex);
  return parts.join(' · ');
}

function dueItems() {
  const recs = Array.isArray(loaded.records) ? loaded.records : [];
  const today = localMidnight(new Date());
  const rows = recs.filter((r) => r.next_due).map((r) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(r.next_due));
    const t = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : NaN;
    return { r, t };
  }).filter((x) => Number.isFinite(x.t));
  // 다가오는 일정이 먼저(가까운 순서), 지난 일정은 뒤에(최근 것부터) — 지난 것이 앞을 막지 않게 한다.
  const upcoming = rows.filter((x) => x.t >= today).sort((a, b) => a.t - b.t);
  const past = rows.filter((x) => x.t < today).sort((a, b) => b.t - a.t);
  return upcoming.concat(past).map((x) => x.r);
}
function parseTime(v) {
  const t = Date.parse(String(v || ''));
  return Number.isFinite(t) ? t : 0;
}
function isNewItem(createdAt, days = 14) {
  const t = parseTime(createdAt);
  if (!t) return false;
  const age = Date.now() - t;
  return age >= 0 && age <= days * 86400000;
}
function recentUpdates(reports, records, docs) {
  const items = [];
  reports.forEach((r) => items.push({
    type: 'report', id: r.id, icon: '📋', fresh: isNewItem(r.created_at),
    kicker: KIND_LABEL[r.kind] || '보고서', title: r.title,
    sub: [r.exam_date ? `${fmtDate(r.exam_date)} 검사` : '', r.summary || ''].filter(Boolean).join(' · '),
    at: parseTime(r.created_at) || parseTime(r.exam_date),
  }));
  records.forEach((r) => items.push({
    type: 'record', id: r.id, icon: REC_ICON[r.kind] || '💉', fresh: isNewItem(r.created_at),
    kicker: REC_LABEL[r.kind] || '기록', title: r.title,
    sub: [fmtDate(r.record_date), r.next_due ? `다음 예정 ${fmtDate(r.next_due)}` : ''].filter(Boolean).join(' · '),
    at: parseTime(r.created_at) || parseTime(r.record_date),
  }));
  docs.forEach((d) => items.push({
    type: 'doc', id: d.id, icon: '📑', fresh: isNewItem(d.created_at),
    kicker: DOC_LABEL[d.doc_type] || '보험 서류', title: d.title,
    sub: [fmtDate(d.doc_date), d.memo || ''].filter(Boolean).join(' · '),
    at: parseTime(d.created_at) || parseTime(d.doc_date),
  }));
  items.sort((a, b) => b.at - a.at);
  return items;
}
function dueCardHtml(r) {
  const d = ddayInfo(r.next_due);
  const kindLabel = REC_LABEL[r.kind] || '일정';
  return `<button type="button" class="due-card ${d.cls}" data-goto-records="1" aria-label="${esc(kindLabel)} ${esc(r.title)} 다음 예정 ${esc(fmtDate(r.next_due))}">
    <span class="due-ico" aria-hidden="true">${REC_ICON[r.kind] || '📅'}</span>
    <span class="due-main">
      <span class="due-kind">다음 ${esc(kindLabel)}</span>
      <span class="due-title" style="display:block">${esc(r.title)}</span>
      <span class="due-date" style="display:block">${esc(fmtDate(r.next_due))}</span>
    </span>
    <span class="due-dday">${esc(d.main)}<small>${esc(d.small)}</small></span>
  </button>`;
}
function bindGotoRecords(root) {
  $$('[data-goto-records]', root).forEach((el) => el.addEventListener('click', () => setTab('records')));
}

function renderPortal() {
  const pet = loaded.pet || {};
  const reports = Array.isArray(loaded.reports) ? loaded.reports : [];
  const docs = Array.isArray(loaded.docs) ? loaded.docs : [];
  const records = Array.isArray(loaded.records) ? loaded.records : [];

  // 홈 — 프로필
  $('#petAvatar').textContent = speciesAvatar(pet.species);
  $('#petName').textContent = pet.pet_name || '우리 아이';
  $('#petMeta').textContent = petLine(pet);
  const tags = [];
  if (pet.guardian_label) tags.push(`${pet.guardian_label} 보호자`);
  if (reports.length || records.length || docs.length) tags.push(`보고서 ${reports.length}건 · 기록 ${records.length}건`);
  $('#petTags').innerHTML = tags.map((t) => `<span>${esc(t)}</span>`).join('');
  document.title = `${pet.pet_name || '마이 위케어'} · 마이 위케어`;

  // 홈 — 최근 업데이트 (새 보고서 · 일괄 등록된 접종/내원 · 보험 서류를 한 줄로)
  const uh = $('#homeUpdates');
  const updates = recentUpdates(reports, records, docs);
  uh.innerHTML = updates.length ? updates.slice(0, 4).map((u) => `<button type="button" class="quick-card upd-card${u.fresh ? ' fresh' : ''}" data-upd-type="${u.type}" data-upd-id="${esc(u.id)}">
      <span class="quick-ico" aria-hidden="true">${u.icon}</span>
      <span class="quick-main">
        <span class="q-k" style="display:block">${u.fresh ? '<span class="new-pill">NEW</span> ' : ''}${esc(u.kicker)}</span>
        <span class="q-t" style="display:block">${esc(u.title)}</span>
        <span class="q-d" style="display:block">${esc(u.sub)}</span>
      </span>
      <span class="quick-go" aria-hidden="true">›</span>
    </button>`).join('') + (updates.length > 4 ? `<div class="upd-more">${updates.length - 4}건 더 있음 · 보고서·접종·서류 탭에서 모두 볼 수 있습니다</div>` : '')
    : '<div class="quick-empty">아직 올라온 내용이 없습니다.</div>';
  $$('[data-upd-type]', uh).forEach((el) => el.addEventListener('click', () => {
    const type = el.dataset.updType;
    const id = el.dataset.updId;
    if (type === 'report') { setTab('reports'); openReport(id); }
    else if (type === 'doc') { setTab('docs'); openDoc(id); }
    else {
      setTab('records');
      const card = document.querySelector(`.rec-card[data-rec-id="${id}"]`);
      if (card) card.scrollIntoView({ block: 'center' });
    }
  }));

  // 홈 — 다음 예정
  const dues = dueItems();
  const dueCards = $('#dueCards');
  dueCards.innerHTML = dues.length
    ? dues.slice(0, 3).map(dueCardHtml).join('')
    : '<div class="quick-empty">예정된 접종 · 재진 일정이 없습니다.</div>';
  bindGotoRecords(dueCards);

  // 홈 — 최근 보고서
  const hr = $('#homeReport');
  if (reports.length) {
    const r = reports[0];
    hr.innerHTML = `<button type="button" class="quick-card" id="homeLatestReport" data-home-report="${esc(r.id)}">
      <span class="quick-ico" aria-hidden="true">📋</span>
      <span class="quick-main">
        <span class="q-k" style="display:block">${isNewItem(r.created_at) ? '<span class="new-pill">NEW</span> ' : ''}${esc(KIND_LABEL[r.kind] || '보고서')}${r.exam_date ? ' · ' + esc(fmtDate(r.exam_date)) : ''}</span>
        <span class="q-t" style="display:block">${esc(r.title)}</span>
        <span class="q-d" style="display:block">${esc(r.summary || (r.content_type === 'pdf' ? 'PDF 문서' : ''))}</span>
      </span>
      <span class="quick-go" aria-hidden="true">›</span>
    </button>`;
    $('#homeLatestReport', hr).addEventListener('click', () => { setTab('reports'); openReport(r.id); });
  } else {
    hr.innerHTML = '<div class="quick-empty">아직 공개된 보고서가 없습니다.</div>';
  }

  // 홈 — 최근 보험 서류
  const hd = $('#homeDoc');
  if (docs.length) {
    const d = docs[0];
    hd.innerHTML = `<button type="button" class="quick-card" id="homeLatestDoc" data-home-doc="${esc(d.id)}">
      <span class="quick-ico" aria-hidden="true">📑</span>
      <span class="quick-main">
        <span class="q-k" style="display:block">${isNewItem(d.created_at) ? '<span class="new-pill">NEW</span> ' : ''}${esc(DOC_LABEL[d.doc_type] || '보험 서류')}${d.doc_date ? ' · ' + esc(fmtDate(d.doc_date)) : ''}</span>
        <span class="q-t" style="display:block">${esc(d.title)}</span>
        <span class="q-d" style="display:block">${esc(fmtBytes(d.file_size))} · ${esc(d.mime_type === 'application/pdf' ? 'PDF' : '이미지')}</span>
      </span>
      <span class="quick-go" aria-hidden="true">›</span>
    </button>`;
    $('#homeLatestDoc', hd).addEventListener('click', () => { setTab('docs'); openDoc(d.id); });
  } else {
    hd.innerHTML = '<div class="quick-empty">아직 올려드린 보험 서류가 없습니다.</div>';
  }

  // 보고서 탭
  const rl = $('#reportList');
  rl.innerHTML = reports.length ? reports.map((r) => {
    const isPdf = r.content_type === 'pdf';
    return `<button type="button" class="item-card" data-report-id="${esc(r.id)}">
      <div class="item-top">
        <span class="badge ${KIND_BADGE[r.kind] || 'gray'}">${esc(KIND_LABEL[r.kind] || '보고서')}</span>
        ${isPdf ? '<span class="badge gray">PDF</span>' : ''}
        ${isNewItem(r.created_at) ? '<span class="badge fresh">NEW</span>' : ''}
        <span class="item-date">${esc(fmtDate(r.exam_date))}</span>
      </div>
      <div class="item-title">${esc(r.title)}</div>
      ${r.summary ? `<div class="item-sub">${esc(r.summary)}</div>` : ''}
      <div class="item-foot"><span>${isPdf ? esc(fmtBytes(r.file_size)) + ' · ' : ''}전체 보기</span><span class="go">열기 →</span></div>
    </button>`;
  }).join('') : '<div class="g-empty"><b>아직 공개된 보고서가 없습니다</b>병원에서 보고서를 공개하면 이곳에서 보실 수 있습니다.</div>';
  $$('[data-report-id]', rl).forEach((el) => el.addEventListener('click', () => openReport(el.dataset.reportId)));

  // 접종·내원 탭
  const nc = $('#nextDueCards');
  nc.innerHTML = dues.length ? dues.map(dueCardHtml).join('') : '<div class="quick-empty">예정된 접종 · 재진 일정이 없습니다.</div>';
  const rl2 = $('#recordList');
  rl2.innerHTML = records.length ? records.map((r) => {
    const badge = REC_BADGE[r.kind] || 'gray';
    const due = r.next_due ? ddayInfo(r.next_due) : null;
    return `<article class="rec-card" data-rec-id="${esc(r.id)}">
      <div class="rec-head">
        <span class="badge ${badge}">${esc(REC_LABEL[r.kind] || '기록')}</span>
        ${isNewItem(r.created_at) ? '<span class="badge fresh">NEW</span>' : ''}
        <span class="rec-date">${esc(fmtDate(r.record_date))}</span>
      </div>
      <div class="rec-title">${esc(r.title)}</div>
      ${due ? `<div class="rec-due ${due.cls === 'over' ? 'over' : due.cls === 'soon' ? 'soon' : ''}">다음 예정 ${esc(fmtDate(r.next_due))} · ${esc(due.main)}${due.cls === 'over' ? ' 지남' : ''}</div>` : ''}
      ${r.memo ? `<div class="rec-memo">${esc(r.memo)}</div>` : ''}
    </article>`;
  }).join('') : '<div class="g-empty"><b>아직 기록이 없습니다</b>병원에서 접종 · 내원 기록을 올려드리면 이곳에서 보실 수 있습니다.</div>';

  // 보험 서류 탭
  const dl = $('#docList');
  dl.innerHTML = docs.length ? docs.map((d) => {
    const isPdf = d.mime_type === 'application/pdf';
    return `<button type="button" class="item-card" data-doc-id="${esc(d.id)}">
      <div class="item-top">
        <span class="badge ${DOC_BADGE[d.doc_type] || 'gray'}">${esc(DOC_LABEL[d.doc_type] || '보험 서류')}</span>
        <span class="badge gray">${isPdf ? 'PDF' : '이미지'}</span>
        ${isNewItem(d.created_at) ? '<span class="badge fresh">NEW</span>' : ''}
        <span class="item-date">${esc(fmtDate(d.doc_date))}</span>
      </div>
      <div class="item-title">${esc(d.title)}</div>
      ${d.memo ? `<div class="item-sub">${esc(d.memo)}</div>` : ''}
      <div class="item-foot"><span>${esc(d.file_name || '')} · ${esc(fmtBytes(d.file_size))}</span><span class="go">열기 →</span></div>
    </button>`;
  }).join('') : '<div class="g-empty"><b>아직 보험 서류가 없습니다</b>병원에서 영수증 · 세부내역서 · 소견서를 올려드리면 이곳에서 보실 수 있습니다.</div>';
  $$('[data-doc-id]', dl).forEach((el) => el.addEventListener('click', () => openDoc(el.dataset.docId)));
}

// ── 전체 보기 (뷰어) ────────────────────────────────────────
function openViewerShell(title, sub, mode) {
  viewerTitle.textContent = sub ? `${title} · ${sub}` : title;
  viewerBody.className = 'viewer-body' + (mode === 'pdf' ? ' pdf-mode' : '');
  viewerBody.innerHTML = '<div class="g-loading"><div class="g-spin" aria-hidden="true"></div>불러오는 중입니다…</div>';
  viewerDownload.disabled = true;
  viewerShare.disabled = true;
  viewer.hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeViewer() {
  if (viewer.hidden) return;
  viewer.hidden = true;
  viewerBody.innerHTML = '';
  viewerBody.className = 'viewer-body';
  document.body.style.overflow = '';
  if (currentView && currentView.url) { try { URL.revokeObjectURL(currentView.url); } catch {} }
  currentView = null;
}
function showViewerError(text) {
  viewerBody.innerHTML = `<div class="v-pdf-fallback"><b style="display:block;color:#10335E;font-size:16px;margin-bottom:6px">${esc(text)}</b>잠시 후 다시 시도하시거나 병원으로 문의해 주세요.<div class="g-actions-col" style="max-width:320px;margin:16px auto 0"><button type="button" class="g-btn ghost" id="vErrClose">닫기</button></div></div>`;
  $('#vErrClose', viewerBody).addEventListener('click', closeViewer);
}
function renderHtmlViewer(html) {
  viewerBody.className = 'viewer-body';
  viewerBody.innerHTML = '';
  const frame = document.createElement('iframe');
  frame.id = 'viewerFrame';
  frame.title = viewerTitle.textContent || '보고서';
  frame.setAttribute('sandbox', ''); // 업로드된 HTML 의 스크립트 실행 차단 (CSS·이미지·글꼴만)
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.srcdoc = html;
  viewerBody.appendChild(frame);
  viewerDownload.disabled = false;
  viewerShare.disabled = false;
}
function renderPdfViewer(url, label) {
  viewerBody.className = 'viewer-body pdf-mode';
  viewerBody.innerHTML = `<div class="v-pdf-head">
      <div class="v-pdf-txt"><b>PDF 문서</b><span>기기에서 바로 열리지 않으면 ‘새 창에서 열기’나 ‘다운로드’를 눌러 주세요.</span></div>
      <a class="v-btn" id="vOpenNew" href="${url}" target="_blank" rel="noopener">새 창에서 열기</a>
    </div>
    <iframe class="pdf" id="viewerFrame" title="${esc(label || 'PDF 문서')}" src="${url}"></iframe>`;
  viewerDownload.disabled = false;
  viewerShare.disabled = false;
}
function renderImageViewer(url, alt) {
  viewerBody.className = 'viewer-body';
  viewerBody.innerHTML = `<div class="v-img-wrap"><img id="viewerImg" src="${url}" alt="${esc(alt || '보험 서류 이미지')}"></div>`;
  viewerDownload.disabled = false;
  viewerShare.disabled = false;
}

async function openReport(id) {
  const meta = (loaded.reports || []).find((r) => r.id === id);
  openViewerShell(meta ? meta.title : '보고서', meta && meta.exam_date ? fmtDate(meta.exam_date) : '', '');
  let r;
  try {
    r = await rpc('guardian_get_report', { p_session: session, p_report_id: id }, 120000);
  } catch {
    if (!viewer.hidden) showViewerError('보고서를 불러오지 못했습니다');
    return;
  }
  if (!r || !r.ok) { if (!viewer.hidden) showViewerError('이 보고서를 열 수 없습니다'); return; }
  if (viewer.hidden) return; // 그 사이 닫힘
  if (r.content_type === 'pdf' || r.file_b64) {
    const mime = r.mime_type || 'application/pdf';
    const blob = b64ToBlob(r.file_b64, mime);
    const url = URL.createObjectURL(blob);
    const name = r.file_name || `${safeName(r.title)}.pdf`;
    currentView = { kind: 'report', file: new File([blob], name, { type: mime }), url, title: r.title, text: r.summary || r.title };
    renderPdfViewer(url, r.title);
  } else {
    const html = r.html_content || '';
    const name = `${safeName(r.title)}.html`;
    currentView = { kind: 'report', file: new File([html], name, { type: 'text/html' }), url: null, title: r.title, text: r.summary || r.title, html };
    renderHtmlViewer(html);
  }
  viewerTitle.textContent = r.exam_date ? `${r.title} · ${fmtDate(r.exam_date)}` : r.title;
}

async function openDoc(id) {
  const meta = (loaded.docs || []).find((d) => d.id === id);
  openViewerShell(meta ? meta.title : '보험 서류', meta && meta.doc_date ? fmtDate(meta.doc_date) : '', '');
  let d;
  try {
    d = await rpc('guardian_get_doc', { p_session: session, p_doc_id: id }, 120000);
  } catch {
    if (!viewer.hidden) showViewerError('서류를 불러오지 못했습니다');
    return;
  }
  if (!d || !d.ok) { if (!viewer.hidden) showViewerError('이 서류를 열 수 없습니다'); return; }
  if (viewer.hidden) return;
  const mime = d.mime_type || 'application/octet-stream';
  const blob = b64ToBlob(d.content_b64, mime);
  const url = URL.createObjectURL(blob);
  const name = d.file_name || `${safeName(d.title)}`;
  currentView = { kind: 'doc', file: new File([blob], name, { type: mime }), url, title: d.title, text: `${DOC_LABEL[d.doc_type] || '보험 서류'} · ${d.title}` };
  if (mime === 'application/pdf') renderPdfViewer(url, d.title);
  else renderImageViewer(url, d.title);
  viewerTitle.textContent = d.doc_date ? `${d.title} · ${fmtDate(d.doc_date)}` : d.title;
}

function downloadCurrent() {
  if (!currentView) return;
  const url = currentView.url || URL.createObjectURL(currentView.file);
  const a = document.createElement('a');
  a.href = url;
  a.download = currentView.file.name || 'download';
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (!currentView.url) setTimeout(() => { try { URL.revokeObjectURL(url); } catch {} }, 3000);
  toast('파일을 저장했습니다.');
}
async function shareCurrent() {
  if (!currentView) return;
  try {
    const file = currentView.file;
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: currentView.title });
      return;
    }
    if (navigator.share) {
      await navigator.share({ title: currentView.title, text: currentView.text || currentView.title });
      return;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(currentView.text || currentView.title);
      toast('공유할 내용을 복사했습니다.');
      return;
    }
  } catch { /* fallthrough */ }
  toast('이 기기에서는 공유 기능을 사용할 수 없습니다. 다운로드를 이용해 주세요.');
}
viewerClose.addEventListener('click', closeViewer);
viewerDownload.addEventListener('click', downloadCurrent);
viewerShare.addEventListener('click', shareCurrent);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !viewer.hidden) closeViewer(); });

// ── 시작 ────────────────────────────────────────────────────
async function init() {
  urlToken = validToken(new URLSearchParams(location.search).get('t'));
  // 링크의 토큰이 바뀌면 이전 세션은 쓰지 않는다.
  const saved = readStore();
  if (urlToken) {
    token = urlToken;
    if (saved && saved.token && saved.token !== urlToken) {
      session = null;
      expiresAt = null;
      saveStore({ token: urlToken, session: null, expiresAt: null, pet: null });
    }
  } else if (saved && validToken(saved.token)) {
    token = validToken(saved.token);
  }

  if (!token) { show('link'); return; }

  if (saved && saved.token === token) {
    const s = validSession(saved.session);
    const notExpired = !saved.expiresAt || Date.parse(saved.expiresAt) > Date.now();
    if (s && notExpired) {
      session = s;
      expiresAt = saved.expiresAt || null;
      show('loading');
      const ok = await loadPortal();
      if (ok) return;
    }
  }
  showLogin();
}

init();
