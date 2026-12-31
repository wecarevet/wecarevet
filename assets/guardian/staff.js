// 마이 위케어 관리 (staff-guardian.html) — 원내 직원 전용
// · 기존 직원 로그인(wecare-checkup-cloud-v1 / wecare-heart-cloud-v1)을 그대로 쓴다. 새 키·비밀값 없음.
// · 직원 세션은 is_staff() 로 확인한 뒤에만 guardian_* 테이블·staff RPC 에 접근한다(RLS 도 is_staff() 전용).
// · 보호자 전용 링크(crypto random 48자 hex)는 직원이 다시 복사할 수 있게 guardian_pets.access_token 에서 읽는다.
//   (anon 은 guardian_* 테이블 권한이 0이다.)
import { heartReportFromDraft, heartDraftIsDone } from './heart-import.js?v=20261228-1';

const BASE = 'https://jalkyairkabcnkovpgrb.supabase.co';
const KEY = 'sb_publishable_00zqXFG2mlFW2sJJBhDxuA_s0l_BQLN';
const SHARED = 'wecare-checkup-cloud-v1';
const OWN = 'wecare-heart-cloud-v1';
const AUTH_LOCK = 'wecare-guardian-cloud-auth-v1';
const GUARDIAN_URL = 'https://wecarevet.github.io/wecarevet/guardian.html?t=';
const CLINIC_TEL = '031-994-6346';
const MAX_FILE = 10 * 1024 * 1024;

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));

// ── 공통 ────────────────────────────────────────────────────
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function fmtDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[1]}.${m[2]}.${m[3]}` : '';
}
function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1048576) return `${Math.round(v / 1024)} KB`;
  return `${(v / 1048576).toFixed(1)} MB`;
}
let toastTimer = 0;
function toast(text) {
  const el = $('#staffToast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fallback */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.top = '-9999px';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => { const s = String(fr.result || ''); const i = s.indexOf(','); resolve(i >= 0 ? s.slice(i + 1) : s); };
    fr.onerror = () => reject(fr.error || new Error('read'));
    fr.readAsDataURL(file);
  });
}

// ── 직원 세션 (기존 공용 로그인 칸 재사용) ─────────────────────────────────
function normUrl(url) { return String(url || '').trim().replace(/\/+$/, ''); }
function readSlot(name) {
  try {
    if (localStorage.getItem(OWN) === 'off' && name === OWN) return null;
    const raw = localStorage.getItem(name);
    if (!raw || raw === 'off') return null;
    const value = JSON.parse(raw);
    const session = value && value.session;
    if (normUrl(value && value.url) !== BASE || !session || !session.access_token) return null;
    return { key: name, value, session };
  } catch { return null; }
}
function config() {
  const shared = readSlot(SHARED);
  if (shared) return shared;
  return readSlot(OWN);
}
async function authRequest(path, body, token) {
  const headers = { apikey: KEY, 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + path, {
    method: 'POST', headers, body: JSON.stringify(body || {}),
    cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Object.assign(new Error('auth'), { status: res.status });
  return res.json();
}
async function ensureFresh(cfg) {
  const s = cfg.session;
  const expires = Number(s.expires_at) || 0;
  if (expires && expires > Date.now() / 1000 + 60) return cfg;
  if (!s.refresh_token || !s.user || !s.user.id) throw Object.assign(new Error('expired'), { status: 401 });
  const renew = async () => {
    const latest = config();
    if (!latest || latest.session.user?.id !== s.user.id) throw Object.assign(new Error('expired'), { status: 401 });
    if (latest.session.access_token !== s.access_token) return latest;
    const refreshed = await authRequest('/auth/v1/token?grant_type=refresh_token', { refresh_token: latest.session.refresh_token });
    if (!refreshed || !refreshed.access_token || refreshed.user?.id !== latest.session.user.id) throw Object.assign(new Error('expired'), { status: 401 });
    refreshed.expires_at ||= Date.now() / 1000 + Number(refreshed.expires_in || 3600);
    const still = config();
    if (!still || still.key !== latest.key || still.session.access_token !== latest.session.access_token) throw Object.assign(new Error('expired'), { status: 401 });
    localStorage.setItem(latest.key, JSON.stringify({ ...latest.value, session: refreshed }));
    return config();
  };
  return navigator.locks ? navigator.locks.request(AUTH_LOCK, renew) : renew();
}

let staffSession = null;
let staffName = '';

async function api(path, { method = 'GET', body, prefer, timeoutMs = 60000 } = {}) {
  if (!staffSession) throw Object.assign(new Error('no-session'), { status: 401 });
  const headers = { apikey: KEY, Authorization: 'Bearer ' + staffSession.access_token };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(BASE + path, {
    method, headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store', credentials: 'omit', redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw Object.assign(new Error('api'), { status: res.status, detail: detail.slice(0, 300) });
  }
  if (res.status === 204) return null;
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// ── 상태 ────────────────────────────────────────────────────
let pets = [];
let currentPetId = null;
let petData = { reports: [], records: [], docs: [] };
let heartCloud = [];
let checkupCloud = [];
let cloudLoaded = false;
let pendingReport = null; // { mode:'html'|'pdf', html, file_b64, file_name, mime_type, file_size, source_ref, label }
let editingRecordId = null;
let activeStab = 'reports';
let publishedRefs = new Map(); // source_ref → guardian_reports 행 (이미 공개된 보고서)
let publishDone = null;        // { pet, title, kindLabel } — 방금 공개한 보고서
let allRecordsCache = null;    // 일괄 가져오기 중복 확인용 전체 기록 메타

const PET_COLS = 'id,pet_name,species,breed,birth_year,sex,guardian_label,chart_no,active,created_at,access_token';
const REPORT_META = 'id,kind,title,summary,exam_date,content_type,file_name,mime_type,file_size,source_ref,created_at';
const RECORD_META = 'id,kind,title,record_date,next_due,memo,created_at';
const DOC_META = 'id,doc_type,title,doc_date,file_name,mime_type,file_size,memo,created_at';

const KIND_LABEL = { heart: '심장보고서', checkup: '건강검진', other: '보고서' };
const KIND_BADGE = { heart: 'navy', checkup: 'teal', other: 'gray' };
const REC_LABEL = { vaccine: '예방접종', heartworm: '심장사상충', visit: '내원' };
const REC_BADGE = { vaccine: 'navy', heartworm: 'teal', visit: 'gray' };
const DOC_LABEL = { receipt: '진료비 영수증', detail: '세부내역서', opinion: '소견서', diagnosis: '진단서', other: '기타 서류' };
const DOC_BADGE = { receipt: 'navy', detail: 'teal', opinion: 'amber', diagnosis: 'rose', other: 'gray' };

function speciesLabel(s) { return s === 'cat' ? '고양이' : '강아지'; }
function speciesIcon(s) { return s === 'cat' ? '🐱' : '🐶'; }
function currentPet() { return pets.find((p) => p.id === currentPetId) || null; }
function guardianLink(pet) { return GUARDIAN_URL + encodeURIComponent(pet.access_token || ''); }
function kakaoText(pet) {
  return `[위케어동물의료센터] ${pet.pet_name}의 마이 위케어 링크가 준비됐습니다.\n\n` +
    `아래 링크를 열고 등록하신 휴대폰 번호 뒤 4자리를 입력하시면 심장보고서·접종내역·보험 서류를 확인하실 수 있습니다.\n\n` +
    `${guardianLink(pet)}\n\n문의 ${CLINIC_TEL}`;
}
function gaParticle(word) {
  // 받침이 있으면 ‘이’, 없으면 ‘가’ — “심장보고서가”, “건강검진 결과서가”
  const w = String(word || '').trim();
  const ch = w.charCodeAt(w.length - 1);
  if (ch < 0xac00 || ch > 0xd7a3) return '이';
  return (ch - 0xac00) % 28 > 0 ? '이' : '가';
}
function reportKakaoText(pet, kindLabel) {
  const label = kindLabel || '보고서';
  return `[위케어동물의료센터] ${pet.pet_name}의 ${label}${gaParticle(label)} 마이 위케어에 올라왔습니다.\n\n` +
    `아래 링크를 열고 등록하신 휴대폰 번호 뒤 4자리를 입력하시면 바로 확인하실 수 있습니다.\n\n` +
    `${guardianLink(pet)}\n\n문의 ${CLINIC_TEL}`;
}

// ── 보호자 매칭 (반려동물 이름 · 차트번호 · 보호자 호칭) ──────
const MATCH_JUNK = /[\s\u00b7.,'"`~()\[\]{}<>\/\\_\-:;!?]/g;
function normKey(v) {
  return String(v == null ? '' : v).toLowerCase().normalize('NFC').replace(MATCH_JUNK, '');
}
function matchPetsTo(info) {
  const name = normKey(info && info.name);
  const chart = normKey(info && info.chartNo);
  const owner = normKey(info && info.owner);
  const scored = pets.map((p) => {
    let s = 0;
    if (chart && p.chart_no && normKey(p.chart_no) === chart) s += 100;
    if (name && normKey(p.pet_name) === name) s += 40;
    if (owner && p.guardian_label && normKey(p.guardian_label) === owner) s += 15;
    return { pet: p, score: s };
  }).filter((x) => x.score >= 40);
  scored.sort((a, b) => (b.score - a.score) || ((b.pet.active ? 1 : 0) - (a.pet.active ? 1 : 0)));
  const strong = scored.filter((x) => x.score >= 100);
  let best = null;
  let ambiguous = false;
  if (strong.length === 1) best = strong[0].pet;
  else if (strong.length > 1) {
    const narrowed = strong.filter((x) => x.score >= 140);
    if (narrowed.length === 1) best = narrowed[0].pet;
    else ambiguous = true;
  } else if (scored.length === 1) best = scored[0].pet;
  else if (scored.length > 1) {
    if (scored[0].score > scored[1].score) best = scored[0].pet;
    else ambiguous = true;
  }
  return { best, ambiguous, candidates: scored.map((x) => x.pet) };
}
function heartDraftInfo(row) {
  const s = (row && row.summary) || {};
  const p = (row && row.payload && row.payload.patient) || {};
  return {
    name: String(s.name || p.name || '').trim(),
    chartNo: String(p.chartNo || s.chart_no || '').trim(),
    owner: String(s.owner || p.ownerName || '').trim(),
  };
}
function checkupRowInfo(row) {
  return {
    name: String(row.row_name || row.draft_name || '').trim(),
    chartNo: String(row.chart_no || '').trim(),
    owner: '',
  };
}
function petLabelOf(p) {
  return `${p.pet_name}${p.guardian_label ? ' (' + p.guardian_label + ')' : ''}${p.active ? '' : ' · 비활성'}`;
}

// ── 화면 그리기 ──────────────────────────────────────────────
function renderPetList() {
  const q = ($('#petSearch').value || '').trim().toLowerCase();
  const list = pets.filter((p) => !q || [p.pet_name, p.guardian_label, p.chart_no, p.breed].join(' ').toLowerCase().includes(q));
  const host = $('#petList');
  if (!list.length) {
    host.innerHTML = `<div class="st-side-empty">${pets.length ? '검색 결과가 없습니다.' : '아직 등록한 보호자가 없습니다.<br>‘＋ 새로 등록’으로 시작하세요.'}</div>`;
    return;
  }
  host.innerHTML = list.map((p) => `<button type="button" class="pet-item${p.active ? '' : ' off'}" data-pet-id="${esc(p.id)}" aria-current="${p.id === currentPetId ? 'true' : 'false'}">
    <span class="pet-ico" aria-hidden="true">${speciesIcon(p.species)}</span>
    <span class="pet-txt">
      <b>${esc(p.pet_name)}</b>
      <small>${esc([p.guardian_label, speciesLabel(p.species), p.breed, p.chart_no ? '차트 ' + p.chart_no : ''].filter(Boolean).join(' · '))}</small>
    </span>
    ${p.active ? '' : '<span class="pet-flag">비활성</span>'}
  </button>`).join('');
  $$('[data-pet-id]', host).forEach((el) => el.addEventListener('click', () => selectPet(el.dataset.petId)));
}

function renderPetHead() {
  const pet = currentPet();
  if (!pet) { $('#petPanel').hidden = true; $('#petEmpty').hidden = false; return; }
  $('#petEmpty').hidden = true;
  $('#petPanel').hidden = false;
  $('#selPetName').textContent = pet.pet_name;
  const status = $('#selPetStatus');
  status.textContent = pet.active ? '활성' : '비활성';
  status.className = 'st-pill' + (pet.active ? '' : ' off');
  const meta = [];
  if (pet.guardian_label) meta.push(`보호자 호칭: ${pet.guardian_label}`);
  meta.push(speciesLabel(pet.species));
  if (pet.breed) meta.push(pet.breed);
  if (pet.birth_year) meta.push(`${pet.birth_year}년생`);
  if (pet.sex) meta.push(pet.sex);
  if (pet.chart_no) meta.push(`차트번호 ${pet.chart_no}`);
  $('#selPetMeta').textContent = meta.join(' · ');
  $('#linkBox').textContent = guardianLink(pet);
  const toggle = $('#toggleActiveBtn');
  toggle.textContent = pet.active ? '비활성화' : '다시 활성화';
  toggle.className = 'st-btn ' + (pet.active ? 'danger' : 'ghost');
}

function renderReports() {
  const list = petData.reports;
  $('#reportCount').textContent = String(list.length);
  const host = $('#staffReportList');
  host.innerHTML = list.length ? list.map((r) => {
    const pdf = r.content_type === 'pdf';
    return `<div class="st-row-item">
      <div class="st-row-main">
        <div class="st-row-top">
          <span class="st-badge ${KIND_BADGE[r.kind] || 'gray'}">${esc(KIND_LABEL[r.kind] || '보고서')}</span>
          ${pdf ? '<span class="st-badge gray">PDF</span>' : '<span class="st-badge gray">HTML</span>'}
          <span class="st-date">${esc(fmtDate(r.exam_date))}</span>
          ${r.source_ref ? `<span class="st-badge teal">${esc(r.source_ref === 'file' ? '파일 업로드' : '클라우드 가져오기')}</span>` : ''}
        </div>
        <div class="st-row-title">${esc(r.title)}</div>
        ${r.summary ? `<div class="st-row-sub">${esc(r.summary)}</div>` : ''}
        <div class="st-row-sub">${esc(r.file_name || '')}${r.file_size ? ' · ' + esc(fmtBytes(r.file_size)) : ''}</div>
      </div>
      <div class="st-row-actions"><button type="button" class="st-btn sm danger" data-del-report="${esc(r.id)}">삭제</button></div>
    </div>`;
  }).join('') : '<div class="st-empty-line">아직 공개된 보고서가 없습니다.</div>';
  $$('[data-del-report]', host).forEach((el) => el.addEventListener('click', () => deleteReport(el.dataset.delReport)));
}

function renderRecords() {
  const list = petData.records;
  $('#recordCount').textContent = String(list.length);
  const host = $('#staffRecordList');
  host.innerHTML = list.length ? list.map((r) => `<div class="st-row-item">
      <div class="st-row-main">
        <div class="st-row-top">
          <span class="st-badge ${REC_BADGE[r.kind] || 'gray'}">${esc(REC_LABEL[r.kind] || '기록')}</span>
          <span class="st-date">${esc(fmtDate(r.record_date))}</span>
          ${r.next_due ? `<span class="st-badge amber">다음 예정 ${esc(fmtDate(r.next_due))}</span>` : ''}
        </div>
        <div class="st-row-title">${esc(r.title)}</div>
        ${r.memo ? `<div class="st-row-sub">${esc(r.memo)}</div>` : ''}
      </div>
      <div class="st-row-actions">
        <button type="button" class="st-btn sm ghost" data-edit-record="${esc(r.id)}">수정</button>
        <button type="button" class="st-btn sm danger" data-del-record="${esc(r.id)}">삭제</button>
      </div>
    </div>`).join('') : '<div class="st-empty-line">아직 접종 · 내원 기록이 없습니다.</div>';
  $$('[data-edit-record]', host).forEach((el) => el.addEventListener('click', () => editRecord(el.dataset.editRecord)));
  $$('[data-del-record]', host).forEach((el) => el.addEventListener('click', () => deleteRecord(el.dataset.delRecord)));
}

function renderDocs() {
  const list = petData.docs;
  $('#docCount').textContent = String(list.length);
  const host = $('#staffDocList');
  host.innerHTML = list.length ? list.map((d) => `<div class="st-row-item">
      <div class="st-row-main">
        <div class="st-row-top">
          <span class="st-badge ${DOC_BADGE[d.doc_type] || 'gray'}">${esc(DOC_LABEL[d.doc_type] || '보험 서류')}</span>
          <span class="st-badge gray">${d.mime_type === 'application/pdf' ? 'PDF' : '이미지'}</span>
          <span class="st-date">${esc(fmtDate(d.doc_date))}</span>
        </div>
        <div class="st-row-title">${esc(d.title)}</div>
        ${d.memo ? `<div class="st-row-sub">${esc(d.memo)}</div>` : ''}
        <div class="st-row-sub">${esc(d.file_name)} · ${esc(fmtBytes(d.file_size))}</div>
      </div>
      <div class="st-row-actions"><button type="button" class="st-btn sm danger" data-del-doc="${esc(d.id)}">삭제</button></div>
    </div>`).join('') : '<div class="st-empty-line">아직 보험 서류가 없습니다.</div>';
  $$('[data-del-doc]', host).forEach((el) => el.addEventListener('click', () => deleteDoc(el.dataset.delDoc)));
}

function heartCloudRowHtml(r) {
  const s = r.summary || {};
  const sentTxt = s.sent ? '발송 완료' : '발송 대기';
  const info = heartDraftInfo(r);
  const m = matchPetsTo(info);
  const ref = `heart:${r.id}`;
  const pub = publishedRefs.get(ref);
  const sub = [s.breed, s.species === 'cat' ? '고양이' : '강아지', s.owner].filter(Boolean).join(' · ');
  let matchLine;
  let actions;
  if (pub) {
    const pp = pets.find((p) => p.id === pub.pet_id);
    matchLine = `<span class="cloud-match ok">✓ ${esc(pp ? petLabelOf(pp) : '보호자')} 마이 위케어에 공개됨</span>`;
    actions = `<span class="cloud-pub-done">공개됨</span><button type="button" class="st-btn sm" data-heart-import="${esc(r.id)}">가져오기</button>`;
  } else if (m.best) {
    matchLine = `<span class="cloud-match ok">마이 위케어 일치: ${esc(petLabelOf(m.best))}</span>`;
    actions = `<button type="button" class="st-btn sm primary" data-heart-publish="${esc(r.id)}" data-pet-id="${esc(m.best.id)}">→ ${esc(m.best.pet_name)} 앱에 공개</button>`
      + `<button type="button" class="st-btn sm" data-heart-import="${esc(r.id)}">가져오기</button>`;
  } else if (m.ambiguous) {
    matchLine = `<span class="cloud-match warn">같은 이름의 보호자가 ${m.candidates.length}명 — 대상을 골라 주세요</span>`;
    actions = `<select data-heart-target="${esc(r.id)}" aria-label="게시 대상 선택">${m.candidates.map((p) => `<option value="${esc(p.id)}"${currentPetId === p.id ? ' selected' : ''}>${esc(petLabelOf(p))}</option>`).join('')}</select>`
      + `<button type="button" class="st-btn sm primary" data-heart-publish="${esc(r.id)}">선택한 아이 앱에 공개</button>`
      + `<button type="button" class="st-btn sm" data-heart-import="${esc(r.id)}">가져오기</button>`;
  } else if (pets.length) {
    const cur = currentPet();
    const opts = pets.map((p) => `<option value="${esc(p.id)}"${cur && cur.id === p.id ? ' selected' : ''}>${esc(petLabelOf(p))}</option>`).join('');
    matchLine = '<span class="cloud-match none">일치하는 보호자가 없습니다 — 게시할 대상을 골라 주세요</span>';
    actions = `<select data-heart-target="${esc(r.id)}" aria-label="게시 대상 선택">${opts}</select>`
      + `<button type="button" class="st-btn sm primary" data-heart-publish="${esc(r.id)}">선택한 아이 앱에 공개</button>`
      + `<button type="button" class="st-btn sm" data-heart-import="${esc(r.id)}">가져오기</button>`;
  } else {
    matchLine = '<span class="cloud-match none">마이 위케어 보호자를 먼저 등록해 주세요</span>';
    actions = `<button type="button" class="st-btn sm" data-heart-import="${esc(r.id)}">가져오기</button>`;
  }
  return `<div class="cloud-row" data-heart-row="${esc(r.id)}">
    <div class="cm"><b>${esc(s.name || '(이름 없음)')} · ${esc(s.date || '')}</b>
      <small>${esc(sub)}${sub ? ' · ' : ''}${esc(sentTxt)}</small>
      ${matchLine}</div>
    <div class="cloud-actions">${actions}</div>
  </div>`;
}

function checkupCloudRowHtml(r) {
  const m = matchPetsTo(checkupRowInfo(r));
  const nm = r.row_name || r.draft_name || '(이름 없음)';
  const sentTxt = r.sent ? '발송 완료' : '발송 대기';
  const extra = [r.draft_name && r.draft_name !== r.row_name ? r.draft_name : '', r.age, r.chart_no ? '차트 ' + r.chart_no : ''].filter(Boolean).join(' · ');
  let matchLine;
  if (m.best) matchLine = `<span class="cloud-match ok">마이 위케어 일치: ${esc(petLabelOf(m.best))}</span>`;
  else if (m.ambiguous) matchLine = `<span class="cloud-match warn">같은 이름의 보호자 ${m.candidates.length}명 — 왼쪽에서 대상을 선택한 뒤 올려 주세요</span>`;
  else matchLine = '<span class="cloud-match none">일치하는 보호자가 없습니다 — 왼쪽에서 대상을 선택하면 그 아이에게 올립니다</span>';
  return `<div class="cloud-row" data-checkup-row="${esc(r.id)}">
    <div class="cm"><b>${esc(nm)} · ${esc(r.date_key || '')}</b>
      <small>${esc(extra)}${extra ? ' · ' : ''}${esc(sentTxt)}</small>
      ${matchLine}</div>    <div class="cloud-actions">
      <button type="button" class="st-btn sm primary" data-checkup-publish="${esc(r.id)}">검진서 PDF 올리기</button>
      <a class="st-btn sm ghost" href="checkup.html" target="_blank" rel="noopener">열기 ↗</a>
    </div>
  </div>`;
}

function renderCloud() {
  const hl = $('#heartCloudList');
  $('#heartCloudCount').textContent = String(heartCloud.length);
  hl.innerHTML = heartCloud.length ? heartCloud.slice(0, 12).map(heartCloudRowHtml).join('')
    + (heartCloud.length > 12 ? `<div class="cloud-more">최근 12건만 표시합니다 (전체 ${heartCloud.length}건).</div>` : '')
    : '<div class="st-empty-line" id="heartCloudEmpty">완료된 심장보고서가 없습니다.</div>';
  $$('[data-heart-import]', hl).forEach((el) => el.addEventListener('click', () => importHeartDraft(el.dataset.heartImport)));
  $$('[data-heart-publish]', hl).forEach((el) => el.addEventListener('click', () => {
    const id = el.dataset.heartPublish;
    let petId = el.dataset.petId || '';
    if (!petId) {
      const sel = hl.querySelector(`select[data-heart-target="${id}"]`);
      petId = sel ? sel.value : '';
    }
    publishHeartToGuardian(id, petId);
  }));

  const cl = $('#checkupCloudList');
  $('#checkupCloudCount').textContent = String(checkupCloud.length);
  cl.innerHTML = checkupCloud.length ? checkupCloud.slice(0, 12).map(checkupCloudRowHtml).join('')
    + (checkupCloud.length > 12 ? `<div class="cloud-more">최근 12건만 표시합니다 (전체 ${checkupCloud.length}건).</div>` : '')
    : '<div class="st-empty-line" id="checkupCloudEmpty">완료된 건강검진 결과서가 없습니다.</div>';
  $$('[data-checkup-publish]', cl).forEach((el) => el.addEventListener('click', () => openCheckupPublish(el.dataset.checkupPublish)));
}

// ── 불러오기 ────────────────────────────────────────────────
async function loadPets(keepId) {
  pets = (await api(`/rest/v1/guardian_pets?select=${PET_COLS}&order=created_at.desc`)) || [];
  if (keepId && pets.some((p) => p.id === keepId)) currentPetId = keepId;
  else if (currentPetId && !pets.some((p) => p.id === currentPetId)) currentPetId = null;
  renderPetList();
  renderPetHead();
}

async function loadPetData(petId) {
  const [reports, records, docs] = await Promise.all([
    api(`/rest/v1/guardian_reports?pet_id=eq.${petId}&select=${REPORT_META}&order=exam_date.desc.nullslast,created_at.desc`),
    api(`/rest/v1/guardian_records?pet_id=eq.${petId}&select=${RECORD_META}&order=record_date.desc,created_at.desc`),
    api(`/rest/v1/guardian_docs?pet_id=eq.${petId}&select=${DOC_META}&order=doc_date.desc.nullslast,created_at.desc`),
  ]);
  petData = { reports: reports || [], records: records || [], docs: docs || [] };
  renderReports();
  renderRecords();
  renderDocs();
}

async function selectPet(id) {
  currentPetId = id;
  resetRecordForm();
  resetReportForm();
  resetDocForm();
  renderPetList();
  renderPetHead();
  try {
    await loadPetData(id);
  } catch (err) {
    toast(err && err.status === 401 ? '직원 로그인이 만료되었습니다. 다시 로그인해 주세요.' : '자료를 불러오지 못했습니다.');
  }
  if (activeStab === 'reports') loadCloud(false);
}

async function loadCloud(force = false) {
  if (cloudLoaded && !force) return;
  const history = $('#heartCloudList');
  if (!cloudLoaded) {
    history.innerHTML = '<div class="st-empty-line">불러오는 중…</div>';
    $('#checkupCloudList').innerHTML = '<div class="st-empty-line">불러오는 중…</div>';
  }
  try {
    const [heart, checkup] = await Promise.all([
      api('/rest/v1/heart_report_drafts?select=id,revision,summary,payload&order=id.asc&limit=200', { timeoutMs: 60000 }),
      api('/rest/v1/rpc/checkup_draft_list', { method: 'POST', body: { p_limit: 200 } }),
    ]);
    heartCloud = (heart || []).filter((r) => heartDraftIsDone(r.summary))
      .sort((a, b) => String((b.summary && b.summary.date) || '').localeCompare(String((a.summary && a.summary.date) || '')));
    checkupCloud = (checkup || []).filter((r) => r && r.done === true)
      .sort((a, b) => String(b.date_key || '').localeCompare(String(a.date_key || '')));
    cloudLoaded = true;
  } catch (err) {
    cloudLoaded = false;
    history.innerHTML = '<div class="st-empty-line">클라우드 목록을 불러오지 못했습니다.</div>';
    $('#checkupCloudList').innerHTML = '';
    return;
  }
  renderCloud();
}

async function importHeartDraft(id) {
  const row = heartCloud.find((r) => r.id === id);
  if (!row) return;
  try {
    const res = heartReportFromDraft(row.payload);
    if (!res || !res.model || res.model.empty) {
      toast('이 초안에는 보고서로 만들 검사값이 없습니다.');
      return;
    }
    resetReportForm(false);
    $('#reportKind').value = 'heart';
    $('#reportTitle').value = res.title || '';
    $('#reportDate').value = res.examDate || '';
    $('#reportSummary').value = res.summary || '';
    setPendingReport({
      mode: 'html', html: res.html, file_name: res.filename || `${res.title}.html`,
      mime_type: 'text/html;charset=utf-8', file_size: res.html.length,
      source_ref: `heart:${row.id}`, label: `심장보고서 초안에서 가져옴 · ${res.filename || res.title}`,
    });
    try { $('#reportForm').scrollIntoView({ block: 'nearest' }); } catch {}
    toast('심장보고서를 불러왔습니다. 제목·요약을 확인하고 ‘보고서 공개’를 누르세요.');
  } catch (err) {
    console.error(err);
    toast('심장보고서를 만들지 못했습니다. 초안 내용을 확인해 주세요.');
  }
}

// ── 2단계: 완료 보고서 → 마이 위케어 원클릭 게시 ─────────────
async function loadPublishedRefs() {
  try {
    const rows = await api('/rest/v1/guardian_reports?select=id,pet_id,source_ref,title&source_ref=like.heart:*&limit=1000');
    publishedRefs = new Map((rows || []).filter((r) => r && r.source_ref).map((r) => [r.source_ref, r]));
  } catch { /* 목록을 못 읽어도 게시는 가능 — 중복 확인만 다음에 */ }
}

function showPublishDone(pet, title, kindLabel) {
  if (!pet) return;
  publishDone = { pet, title, kindLabel: kindLabel || '보고서' };
  const box = $('#publishDone');
  $('#publishDoneTitle').textContent = `✅ ‘${title}’ — ${pet.pet_name} 보호자 앱에 공개했습니다.`;
  $('#publishDoneSub').textContent = `${pet.pet_name}${pet.guardian_label ? ' · ' + pet.guardian_label : ''} · ${publishDone.kindLabel} · 보호자 앱 [보고서] 탭에 바로 보입니다.`;
  const link = guardianLink(pet);
  const open = $('#pubOpenApp');
  open.href = link;
  open.setAttribute('data-link', link);
  box.hidden = false;
  try { box.scrollIntoView({ block: 'nearest' }); } catch {}
}
function hidePublishDone() {
  publishDone = null;
  const box = $('#publishDone');
  if (box) box.hidden = true;
}
$('#publishDoneClose').addEventListener('click', hidePublishDone);
$('#pubCopyLink').addEventListener('click', async () => {
  if (!publishDone) return;
  const ok = await copyText(guardianLink(publishDone.pet));
  toast(ok ? '전용 링크를 복사했습니다.' : '복사하지 못했습니다. 링크를 길게 눌러 직접 복사해 주세요.');
});
$('#pubCopyKakao').addEventListener('click', async () => {
  if (!publishDone) return;
  const ok = await copyText(reportKakaoText(publishDone.pet, publishDone.kindLabel));
  toast(ok ? '카톡 안내문을 복사했습니다.' : '복사하지 못했습니다. 안내문을 직접 복사해 주세요.');
});

async function publishHeartToGuardian(id, petId) {
  const row = heartCloud.find((r) => r.id === id);
  const pet = pets.find((p) => p.id === petId);
  if (!row || !pet) { toast('게시할 보고서와 보호자를 확인해 주세요.'); return; }
  if (!pet.active) { toast(`${pet.pet_name}은(는) 비활성 상태입니다. 먼저 ‘다시 활성화’를 눌러 주세요.`); return; }
  const ref = `heart:${id}`;
  if (publishedRefs.has(ref)) { toast('이미 마이 위케어에 공개된 보고서입니다.'); return; }
  let res;
  try {
    res = heartReportFromDraft(row.payload);
    if (!res || !res.model || res.model.empty) {
      toast('이 초안에는 보고서로 만들 검사값이 없습니다.');
      return;
    }
  } catch (err) {
    console.error(err);
    toast('심장보고서를 만들지 못했습니다. 초안 내용을 확인해 주세요.');
    return;
  }
  const btn = document.querySelector(`[data-heart-publish="${id}"]`);
  if (btn) btn.disabled = true;
  try {
    await api('/rest/v1/guardian_reports', {
      method: 'POST', prefer: 'return=minimal', timeoutMs: 120000,
      body: {
        pet_id: pet.id, kind: 'heart', title: res.title, summary: res.summary || '',
        exam_date: res.examDate || null, content_type: 'html', html_content: res.html,
        file_name: res.filename || `${res.title}.html`, mime_type: 'text/html;charset=utf-8',
        file_size: res.html.length, source_ref: ref,
      },
    });
    await loadPublishedRefs();
    if (currentPetId === pet.id) await loadPetData(pet.id);
    renderCloud();
    showPublishDone(pet, res.title, '심장보고서');
    toast(`${pet.pet_name}의 마이 위케어에 심장보고서를 공개했습니다.`);
  } catch (err) {
    if (btn) btn.disabled = false;
    toast(err && err.status === 401 ? '직원 로그인이 만료되었습니다. 다시 로그인해 주세요.' : '보고서를 공개하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
}

// 검진서 — 완료된 검진서 초안의 대상 아이를 선택하고 PDF 공개 폼을 바로 준비한다.
async function openCheckupPublish(id) {
  const row = checkupCloud.find((r) => r.id === id);
  if (!row) return;
  const m = matchPetsTo(checkupRowInfo(row));
  const pet = m.best;
  if (!pet) {
    toast(m.ambiguous
      ? '같은 이름의 마이 위케어 보호자가 여러 명입니다. 보호자를 구분해 등록한 뒤 다시 시도해 주세요.'
      : '일치하는 마이 위케어 보호자가 없습니다. 먼저 보호자를 등록해 주세요.');
    return;
  }
  if (!pet.active) { toast(`${pet.pet_name}은(는) 비활성 상태입니다. 먼저 ‘다시 활성화’를 눌러 주세요.`); return; }
  if (currentPetId !== pet.id) await selectPet(pet.id);
  setStab('reports');
  resetReportForm();
  const nm = row.row_name || row.draft_name || pet.pet_name;
  $('#reportKind').value = 'checkup';
  $('#reportDate').value = String(row.date_key || '').slice(0, 10);
  $('#reportTitle').value = `${nm} 건강검진 결과서`;
  $('#reportSummary').value = '';
  msg($('#reportMsg'), `‘${nm}’ 검진서를 ${pet.pet_name}의 마이 위케어에 올립니다. 작성기에서 🖨 인쇄/PDF 저장한 파일을 아래 ‘파일 올리기’에서 선택해 주세요.`, true);
  try { $('#reportForm').scrollIntoView({ block: 'nearest' }); $('#reportFile').focus({ preventScroll: true }); } catch {}
  toast(`${pet.pet_name}의 마이 위케어에 검진서를 올릴 준비를 했습니다.`);
}

// ── 보호자 등록·수정·관리 ────────────────────────────────────
const petDialog = $('#petDialog');
const petForm = $('#petForm');
let petDialogMode = 'create';

function openPetDialog(mode, pet) {
  petDialogMode = mode;
  $('#petDialogTitle').textContent = mode === 'create' ? '새 보호자 · 반려동물 등록' : '반려동물 정보 수정';
  $('#pfSubmit').textContent = mode === 'create' ? '등록하고 링크 발급' : '저장';
  $('#pfError').textContent = '';
  $('#petEditId').value = mode === 'edit' ? pet.id : '';
  $('#pfGuardian').value = pet?.guardian_label || '';
  $('#pfLast4').value = '';
  $('#pfLast4Row').hidden = mode !== 'create';
  $('#pfName').value = pet?.pet_name || '';
  $('#pfSpecies').value = pet?.species === 'cat' ? 'cat' : 'dog';
  $('#pfBreed').value = pet?.breed || '';
  $('#pfBirth').value = pet?.birth_year || '';
  $('#pfSex').value = pet?.sex || '';
  $('#pfChart').value = pet?.chart_no || '';
  $('#pfLast4').removeAttribute('aria-invalid');
  petDialog.showModal();
  setTimeout(() => { (mode === 'create' ? $('#pfLast4') : $('#pfGuardian')).focus({ preventScroll: true }); }, 40);
}
$('#newPetBtn').addEventListener('click', () => openPetDialog('create'));
$('#editPetBtn').addEventListener('click', () => { const p = currentPet(); if (p) openPetDialog('edit', p); });
$('#pfCancel').addEventListener('click', () => petDialog.close());
$('#pfLast4').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); });

petForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#pfError');
  errEl.textContent = '';
  const name = $('#pfName').value.trim();
  const species = $('#pfSpecies').value;
  const last4 = $('#pfLast4').value.trim();
  if (!name) { errEl.textContent = '반려동물 이름을 입력해 주세요.'; $('#pfName').focus(); return; }
  if (petDialogMode === 'create' && !/^\d{4}$/.test(last4)) { errEl.textContent = '휴대폰 뒤 4자리(숫자 4자리)를 입력해 주세요.'; $('#pfLast4').focus(); return; }
  const btn = $('#pfSubmit');
  btn.disabled = true;
  try {
    if (petDialogMode === 'create') {
      const res = await api('/rest/v1/rpc/guardian_staff_create_pet', {
        method: 'POST',
        body: {
          p_guardian_label: $('#pfGuardian').value.trim(),
          p_last4: last4,
          p_pet_name: name,
          p_species: species,
          p_breed: $('#pfBreed').value.trim(),
          p_birth_year: $('#pfBirth').value.trim(),
          p_sex: $('#pfSex').value,
          p_chart_no: $('#pfChart').value.trim(),
        },
      });
      if (!res || !res.ok || !res.pet) throw new Error('create');
      petDialog.close();
      await loadPets(res.pet.id);
      currentPetId = res.pet.id;
      renderPetList();
      renderPetHead();
      petData = { reports: [], records: [], docs: [] };
      renderReports(); renderRecords(); renderDocs();
      cloudLoaded = false;
      if (activeStab === 'reports') loadCloud(false);
      toast('등록했습니다. 보호자님께 전용 링크를 보내 주세요.');
    } else {
      const id = $('#petEditId').value;
      await api(`/rest/v1/guardian_pets?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: {
          guardian_label: $('#pfGuardian').value.trim(),
          pet_name: name,
          species,
          breed: $('#pfBreed').value.trim(),
          birth_year: $('#pfBirth').value.trim(),
          sex: $('#pfSex').value,
          chart_no: $('#pfChart').value.trim(),
        },
        prefer: 'return=minimal',
      });
      petDialog.close();
      await loadPets(id);
      toast('정보를 수정했습니다.');
    }
  } catch (err) {
    errEl.textContent = err && err.status === 401 ? '직원 로그인이 만료되었습니다. 다시 로그인해 주세요.'
      : err && /invalid_last4/.test(String(err.detail)) ? '뒤 4자리는 숫자 4자리여야 합니다.'
      : '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  } finally {
    btn.disabled = false;
  }
});

$('#copyLinkBtn').addEventListener('click', async () => {
  const p = currentPet(); if (!p) return;
  const ok = await copyText(guardianLink(p));
  toast(ok ? '전용 링크를 복사했습니다.' : '복사하지 못했습니다. 링크를 길게 눌러 직접 복사해 주세요.');
});
$('#copyKakaoBtn').addEventListener('click', async () => {
  const p = currentPet(); if (!p) return;
  const ok = await copyText(kakaoText(p));
  toast(ok ? '카톡 안내문을 복사했습니다.' : '복사하지 못했습니다. 안내문을 직접 복사해 주세요.');
});

$('#rotateTokenBtn').addEventListener('click', async () => {
  const p = currentPet(); if (!p) return;
  if (!window.confirm('링크를 재발급하면 이전 링크와 보호자 로그인은 모두 사용할 수 없게 됩니다. 계속할까요?')) return;
  try {
    const res = await api('/rest/v1/rpc/guardian_staff_rotate_token', { method: 'POST', body: { p_pet_id: p.id } });
    if (!res || !res.ok || !res.access_token) throw new Error('rotate');
    // 직원 화면의 목록·링크를 새 토큰으로 갱신
    p.access_token = res.access_token;
    await loadPets(p.id);
    toast('새 링크를 발급했습니다. 이전 링크는 더 이상 사용할 수 없습니다.');
  } catch (err) {
    toast('링크를 재발급하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
});

$('#toggleActiveBtn').addEventListener('click', async () => {
  const p = currentPet(); if (!p) return;
  const next = !p.active;
  if (!next && !window.confirm('비활성화하면 보호자는 링크로 더 이상 접속할 수 없습니다. 계속할까요?')) return;
  try {
    const res = await api('/rest/v1/rpc/guardian_staff_set_active', { method: 'POST', body: { p_pet_id: p.id, p_active: next } });
    if (!res || !res.ok) throw new Error('active');
    await loadPets(p.id);
    toast(next ? '다시 활성화했습니다. 보호자가 링크로 접속할 수 있습니다.' : '비활성화했습니다. 보호자 링크와 로그인이 차단됩니다.');
  } catch (err) {
    toast('상태를 바꾸지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
});

const pinDialog = $('#pinDialog');
$('#changePinBtn').addEventListener('click', () => {
  const p = currentPet(); if (!p) return;
  $('#pinPetLabel').textContent = `${p.pet_name}${p.guardian_label ? ' · ' + p.guardian_label : ''} — 새 휴대폰 뒤 4자리를 입력해 주세요.`;
  $('#pinNew').value = '';
  $('#pinError').textContent = '';
  pinDialog.showModal();
  setTimeout(() => $('#pinNew').focus({ preventScroll: true }), 40);
});
$('#pinCancel').addEventListener('click', () => pinDialog.close());
$('#pinNew').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); });
$('#pinChangeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const p = currentPet(); if (!p) return;
  const code = $('#pinNew').value.trim();
  if (!/^\d{4}$/.test(code)) { $('#pinError').textContent = '숫자 4자리를 입력해 주세요.'; return; }
  try {
    const res = await api('/rest/v1/rpc/guardian_staff_set_pin', { method: 'POST', body: { p_pet_id: p.id, p_last4: code } });
    if (!res || !res.ok) throw new Error('pin');
    pinDialog.close();
    toast('뒤 4자리를 변경했습니다. 기존 보호자 로그인은 해제됩니다.');
  } catch (err) {
    $('#pinError').textContent = '변경하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  }
});

// ── 탭 ──────────────────────────────────────────────────────
const STAB_PANELS = { reports: 'stPanelReports', records: 'stPanelRecords', docs: 'stPanelDocs' };
function setStab(stab) {
  if (!STAB_PANELS[stab]) stab = 'reports';
  activeStab = stab;
  $$('.st-tabs [data-stab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.stab === stab)));
  Object.entries(STAB_PANELS).forEach(([k, id]) => { $('#' + id).hidden = k !== stab; });
  if (stab === 'reports') loadCloud(false);
}
$$('.st-tabs [data-stab]').forEach((b) => b.addEventListener('click', () => setStab(b.dataset.stab)));
$('#refreshCloudBtn').addEventListener('click', () => loadCloud(true));
$('#petSearch').addEventListener('input', renderPetList);

// ── 보고서 ──────────────────────────────────────────────────
const reportForm = $('#reportForm');
const reportFile = $('#reportFile');

function msg(el, text, ok = false) {
  el.textContent = text || '';
  el.classList.toggle('ok', Boolean(ok));
}

function setPendingReport(p) {
  pendingReport = p;
  const box = $('#reportPending');
  const frame = $('#reportPreview');
  const note = $('#reportPdfNote');
  if (!p) {
    box.hidden = true;
    frame.removeAttribute('srcdoc');
    frame.hidden = true;
    note.hidden = true;
    $('#reportPendingName').textContent = '';
    return;
  }
  box.hidden = false;
  $('#reportPendingName').textContent = p.label || p.file_name || '보고서';
  if (p.mode === 'html') {
    frame.hidden = false;
    note.hidden = true;
    frame.srcdoc = p.html;
  } else {
    frame.hidden = true;
    frame.removeAttribute('srcdoc');
    note.hidden = false;
    note.textContent = `PDF 파일 · ${p.file_name || '보고서.pdf'} · ${fmtBytes(p.file_size)} — 파일 그대로 보호자에게 공개됩니다.`;
  }
  msg($('#reportMsg'), '');
}

function resetReportForm(clearMsg = true) {
  reportForm.reset();
  reportFile.value = '';
  $('#reportKind').value = 'heart';
  $('#reportDate').value = '';
  $('#reportTitle').value = '';
  $('#reportSummary').value = '';
  setPendingReport(null);
  if (clearMsg) msg($('#reportMsg'), '');
}
$('#reportReset').addEventListener('click', () => resetReportForm(true));
$('#reportPendingClear').addEventListener('click', () => { setPendingReport(null); reportFile.value = ''; });

reportFile.addEventListener('change', async () => {
  const msgEl = $('#reportMsg');
  msg(msgEl, '');
  const file = reportFile.files && reportFile.files[0];
  if (!file) return;
  if (file.size > MAX_FILE) { msg(msgEl, '10MB 이하 파일만 올릴 수 있습니다.'); reportFile.value = ''; return; }
  const isHtml = /\.html?$/i.test(file.name) || file.type === 'text/html';
  const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  if (!isHtml && !isPdf) { msg(msgEl, 'HTML 또는 PDF 파일만 올릴 수 있습니다.'); reportFile.value = ''; return; }
  try {
    if (isHtml) {
      const text = await file.text();
      if (!text.trim()) { msg(msgEl, '빈 HTML 파일입니다.'); reportFile.value = ''; return; }
      setPendingReport({ mode: 'html', html: text, file_name: file.name, mime_type: 'text/html;charset=utf-8', file_size: file.size, source_ref: 'file', label: `HTML 파일 · ${file.name}` });
    } else {
      const b64 = await fileToBase64(file);
      setPendingReport({ mode: 'pdf', file_b64: b64, file_name: file.name, mime_type: 'application/pdf', file_size: file.size, source_ref: 'file', label: `PDF 파일 · ${file.name}` });
    }
    if (!$('#reportTitle').value.trim()) $('#reportTitle').value = file.name.replace(/\.(html?|pdf)$/i, '');
  } catch (err) {
    msg(msgEl, '파일을 읽지 못했습니다.');
    reportFile.value = '';
  }
});

reportForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const msgEl = $('#reportMsg');
  msg(msgEl, '');
  const pet = currentPet();
  if (!pet) { msg(msgEl, '보호자를 먼저 선택해 주세요.'); return; }
  const title = $('#reportTitle').value.trim();
  if (!title) { msg(msgEl, '제목을 입력해 주세요.'); $('#reportTitle').focus(); return; }
  if (!pendingReport) { msg(msgEl, '보고서 HTML 파일·PDF 파일을 올리거나 클라우드에서 가져와 주세요.'); return; }
  const body = {
    pet_id: pet.id,
    kind: $('#reportKind').value,
    title,
    summary: $('#reportSummary').value.trim(),
    exam_date: $('#reportDate').value || null,
    content_type: pendingReport.mode,
    source_ref: pendingReport.source_ref || '',
  };
  if (pendingReport.mode === 'html') {
    body.html_content = pendingReport.html;
    body.file_name = pendingReport.file_name || '';
    body.mime_type = 'text/html;charset=utf-8';
    body.file_size = pendingReport.file_size || 0;
  } else {
    body.file_b64 = pendingReport.file_b64;
    body.file_name = pendingReport.file_name || 'report.pdf';
    body.mime_type = 'application/pdf';
    body.file_size = pendingReport.file_size;
  }
  const btn = $('#reportSubmit');
  btn.disabled = true;
  const prevText = btn.textContent;
  btn.textContent = '올리는 중…';
  try {
    await api('/rest/v1/guardian_reports', { method: 'POST', body, prefer: 'return=minimal', timeoutMs: 120000 });
    resetReportForm(false);
    await loadPetData(pet.id);
    if (String(body.source_ref || '').startsWith('heart:')) await loadPublishedRefs();
    renderCloud();
    showPublishDone(pet, title, KIND_LABEL[body.kind] || '보고서');
    msg(msgEl, '보고서를 공개했습니다. 보호자 앱 [보고서] 탭에 바로 보입니다.', true);
    toast('보고서를 공개했습니다.');
  } catch (err) {
    msg(msgEl, err && err.status === 401 ? '직원 로그인이 만료되었습니다. 다시 로그인해 주세요.' : '보고서를 올리지 못했습니다. 잠시 후 다시 시도해 주세요.');
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
});

async function deleteReport(id) {
  const pet = currentPet(); if (!pet) return;
  const row = petData.reports.find((r) => r.id === id);
  if (!window.confirm(`‘${row ? row.title : '보고서'}’를 보호자 앱에서 삭제할까요?`)) return;
  try {
    await api(`/rest/v1/guardian_reports?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (row && String(row.source_ref || '').startsWith('heart:')) { await loadPublishedRefs(); renderCloud(); }
    if (publishDone && publishDone.pet.id === pet.id && publishDone.title === (row ? row.title : '')) hidePublishDone();
    await loadPetData(pet.id);
    toast('보고서를 삭제했습니다.');
  } catch { toast('삭제하지 못했습니다.'); }
}

// ── 접종·내원 기록 ──────────────────────────────────────────
const recordForm = $('#recordForm');
function resetRecordForm() {
  editingRecordId = null;
  recordForm.reset();
  $('#recordEditId').value = '';
  $('#recordKind').value = 'vaccine';
  $('#recordDate').value = todayLocal();
  $('#recordNext').value = '';
  $('#recordFormTitle').textContent = '기록 추가';
  $('#recordSubmit').textContent = '기록 추가';
  $('#recordCancel').hidden = true;
  msg($('#recordMsg'), '');
}
function editRecord(id) {
  const r = petData.records.find((x) => x.id === id);
  if (!r) return;
  editingRecordId = id;
  $('#recordEditId').value = id;
  $('#recordKind').value = r.kind;
  $('#recordTitle').value = r.title || '';
  $('#recordDate').value = r.record_date || '';
  $('#recordNext').value = r.next_due || '';
  $('#recordMemo').value = r.memo || '';
  $('#recordFormTitle').textContent = '기록 수정';
  $('#recordSubmit').textContent = '수정 저장';
  $('#recordCancel').hidden = false;
  msg($('#recordMsg'), '');
  $('#recordFormCard').scrollIntoView({ block: 'nearest' });
  $('#recordTitle').focus({ preventScroll: true });
}
$('#recordCancel').addEventListener('click', resetRecordForm);
recordForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const msgEl = $('#recordMsg');
  msg(msgEl, '');
  const pet = currentPet();
  if (!pet) return;
  const title = $('#recordTitle').value.trim();
  const date = $('#recordDate').value;
  if (!title) { msg(msgEl, '내용(항목 이름)을 입력해 주세요.'); $('#recordTitle').focus(); return; }
  if (!date) { msg(msgEl, '날짜를 입력해 주세요.'); $('#recordDate').focus(); return; }
  const body = {
    pet_id: pet.id,
    kind: $('#recordKind').value,
    title,
    record_date: date,
    next_due: $('#recordNext').value || null,
    memo: $('#recordMemo').value.trim(),
  };
  const btn = $('#recordSubmit');
  const wasEdit = Boolean(editingRecordId);
  btn.disabled = true;
  try {
    if (wasEdit) {
      await api(`/rest/v1/guardian_records?id=eq.${encodeURIComponent(editingRecordId)}`, { method: 'PATCH', body, prefer: 'return=minimal' });
    } else {
      await api('/rest/v1/guardian_records', { method: 'POST', body, prefer: 'return=minimal' });
    }
    resetRecordForm();
    allRecordsCache = null;
    await loadPetData(pet.id);
    msg(msgEl, wasEdit ? '기록을 수정했습니다.' : '기록을 추가했습니다.', true);
    toast('접종·내원 기록을 저장했습니다.');
  } catch (err) {
    msg(msgEl, '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  } finally {
    btn.disabled = false;
  }
});
async function deleteRecord(id) {
  const pet = currentPet(); if (!pet) return;
  const r = petData.records.find((x) => x.id === id);
  if (!window.confirm(`‘${r ? r.title : '기록'}’을 삭제할까요?`)) return;
  try {
    await api(`/rest/v1/guardian_records?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
    allRecordsCache = null;
    if (editingRecordId === id) resetRecordForm();
    await loadPetData(pet.id);
    toast('기록을 삭제했습니다.');
  } catch { toast('삭제하지 못했습니다.'); }
}

// ── 보험 서류 ───────────────────────────────────────────────
const docForm = $('#docForm');
const docFile = $('#docFile');
function resetDocForm() {
  docForm.reset();
  docFile.value = '';
  $('#docType').value = 'receipt';
  $('#docDate').value = '';
  $('#docTitle').value = '';
  $('#docMemo').value = '';
  $('#docResize').checked = true;
  msg($('#docMsg'), '');
}
$('#docReset').addEventListener('click', resetDocForm);

function docMime(file) {
  const t = String(file.type || '').toLowerCase();
  if (t === 'application/pdf' || t === 'image/jpeg' || t === 'image/png' || t === 'image/webp') return t;
  const n = String(file.name || '').toLowerCase();
  if (n.endsWith('.pdf')) return 'application/pdf';
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.webp')) return 'image/webp';
  return '';
}
function loadImageEl(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('img')); };
    img.src = url;
  });
}
async function prepareDocFile(file) {
  const mime = docMime(file);
  if (!mime) throw Object.assign(new Error('type'), { code: 'type' });
  if (mime === 'application/pdf' || !$('#docResize').checked) {
    if (file.size > MAX_FILE) throw Object.assign(new Error('size'), { code: 'size' });
    return { blob: file, name: file.name, mime, size: file.size };
  }
  // 이미지 — 최대 2000px · 2MB 초과 시 JPEG 로 줄인다(옵션 체크 시).
  try {
    const img = await loadImageEl(file);
    const maxDim = 2000;
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const needDownscale = scale < 1;
    if (needDownscale || file.size > 2 * 1024 * 1024) {
      const w = Math.max(1, Math.round((img.width || 1) * scale));
      const h = Math.max(1, Math.round((img.height || 1) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.85));
      if (blob && (needDownscale || blob.size < file.size)) {
        if (blob.size > MAX_FILE) throw Object.assign(new Error('size'), { code: 'size' });
        return { blob, name: file.name.replace(/\.[^.]+$/, '') + '.jpg', mime: 'image/jpeg', size: blob.size };
      }
    }
  } catch (err) {
    if (err && err.code === 'size') throw err;
  }
  if (file.size > MAX_FILE) throw Object.assign(new Error('size'), { code: 'size' });
  return { blob: file, name: file.name, mime, size: file.size };
}

docForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const msgEl = $('#docMsg');
  msg(msgEl, '');
  const pet = currentPet();
  if (!pet) return;
  const title = $('#docTitle').value.trim();
  if (!title) { msg(msgEl, '제목을 입력해 주세요.'); $('#docTitle').focus(); return; }
  const file = docFile.files && docFile.files[0];
  if (!file) { msg(msgEl, '파일을 선택해 주세요.'); return; }
  const btn = $('#docSubmit');
  btn.disabled = true;
  const prev = btn.textContent;
  btn.textContent = '올리는 중…';
  try {
    const prepared = await prepareDocFile(file);
    const b64 = await fileToBase64(new File([prepared.blob], prepared.name, { type: prepared.mime }));
    await api('/rest/v1/guardian_docs', {
      method: 'POST',
      prefer: 'return=minimal',
      timeoutMs: 120000,
      body: {
        pet_id: pet.id,
        doc_type: $('#docType').value,
        title,
        doc_date: $('#docDate').value || null,
        file_name: prepared.name,
        mime_type: prepared.mime,
        file_size: prepared.size,
        content_b64: b64,
        memo: $('#docMemo').value.trim(),
      },
    });
    resetDocForm();
    await loadPetData(pet.id);
    msg(msgEl, '보험 서류를 올렸습니다. 보호자 앱 [보험 서류] 탭에 바로 보입니다.', true);
    toast('보험 서류를 올렸습니다.');
  } catch (err) {
    const code = err && err.code;
    msg(msgEl, code === 'size' ? '10MB 이하 파일만 올릴 수 있습니다.'
      : code === 'type' ? 'PDF · JPG · PNG · WEBP 파일만 올릴 수 있습니다.'
      : err && err.status === 401 ? '직원 로그인이 만료되었습니다. 다시 로그인해 주세요.'
      : '서류를 올리지 못했습니다. 잠시 후 다시 시도해 주세요.');
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
});

async function deleteDoc(id) {
  const pet = currentPet(); if (!pet) return;
  const d = petData.docs.find((x) => x.id === id);
  if (!window.confirm(`‘${d ? d.title : '서류'}’를 삭제할까요?`)) return;
  try {
    await api(`/rest/v1/guardian_docs?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadPetData(pet.id);
    toast('서류를 삭제했습니다.');
  } catch { toast('삭제하지 못했습니다.'); }
}

// ── 2단계: 접종 · 내원 기록 일괄 가져오기 (XLSX · CSV · TSV) ──────
const impDialog = $('#importDialog');
let impRawAll = [];      // 원본 2D (머리글 포함)
let impHeaders = [];     // 컬럼 라벨
let impData = [];        // 데이터 행
let impPreview = [];     // 미리보기 행들
let impSeq = 0;          // 비동기 미리보기 경합 방지
let impParsed = false;

const IMP_FIELDS = [
  ['next', /다음|예정|차기|next/i],
  ['owner', /보호자|견주|소유자|owner/i],
  ['chart', /차트|등록\s*번호|병원\s*번호|chart/i],
  ['kind', /구분|종류|분류|type|kind/i],
  ['memo', /메모|비고|참고|note|memo/i],
  ['date', /날짜|일자|접종\s*일|진료\s*일|방문\s*일|내원\s*일|시행\s*일|검사\s*일|^date$|일$/i],
  ['title', /항목|백신|접종\s*명?|내용|처치|시술|제목|item|title/i],
  ['name', /반려동물|아이\s*이름|환자|동물\s*이름|펫\s*이름|이름|name|pet/i],
];
const IMP_SELECTS = [
  ['#impMapName', 'name'], ['#impMapChart', 'chart'], ['#impMapOwner', 'owner'], ['#impMapDate', 'date'],
  ['#impMapTitle', 'title'], ['#impMapKind', 'kind'], ['#impMapNext', 'next'], ['#impMapMemo', 'memo'],
];

function autoDetectMapping(headers) {
  const out = { name: -1, chart: -1, owner: -1, date: -1, title: -1, kind: -1, next: -1, memo: -1 };
  headers.forEach((h, i) => {
    const label = String(h || '').replace(/\s+/g, '');
    if (!label) return;
    for (const [field, re] of IMP_FIELDS) {
      if (out[field] !== -1) continue;
      if (re.test(label)) { out[field] = i; break; }
    }
  });
  return out;
}
function fillMappingSelects(det) {
  const cols = impHeaders.map((h, i) => `<option value="${i}">${esc(h || ('열 ' + (i + 1)))}</option>`).join('');
  IMP_SELECTS.forEach(([id, field]) => {
    const el = $(id);
    el.innerHTML = '<option value="">— 없음 —</option>' + cols;
    el.value = det && Number.isInteger(det[field]) && det[field] >= 0 ? String(det[field]) : '';
  });
}
function mappingFromSelects() {
  const v = (id) => { const raw = $(id).value; return raw === '' ? -1 : Number(raw); };
  return { name: v('#impMapName'), chart: v('#impMapChart'), owner: v('#impMapOwner'), date: v('#impMapDate'),
    title: v('#impMapTitle'), kind: v('#impMapKind'), next: v('#impMapNext'), memo: v('#impMapMemo') };
}

function detectDelimiter(text) {
  const firstLine = String(text || '').split(/\r?\n/).find((l) => l.trim()) || '';
  const tabs = (firstLine.match(/\t/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  if (tabs > commas) return '\t';
  if (commas) return ',';
  return (/\t/.test(text) ? '\t' : ',');
}
function parseDelimited(text, delim) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQ = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
      else cell += ch;
    } else if (ch === '"' && cell === '') inQ = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch === '\r') { /* \r\n 은 \n 에서 처리 */ }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

// 최소 XLSX 읽기 — 외부 라이브러리 없이 ZIP(중앙 디렉토리) + XML + DecompressionStream('deflate-raw')
function zipU16(dv, o) { return dv.getUint16(o, true); }
function zipU32(dv, o) { return dv.getUint32(o, true); }
async function inflateRawBytes(bytes) {
  if (typeof DecompressionStream === 'undefined') throw Object.assign(new Error('no-inflate'), { code: 'xlsx-unsupported' });
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    throw Object.assign(new Error('inflate'), { code: 'xlsx-unsupported' });
  }
}
async function readZipEntries(buf) {
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x05 && u8[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip');
  const total = zipU16(dv, eocd + 10);
  const cdOff = zipU32(dv, eocd + 16);
  const entries = new Map();
  const td = new TextDecoder('utf-8');
  let p = cdOff;
  for (let n = 0; n < total; n++) {
    if (p + 46 > u8.length || zipU32(dv, p) !== 0x02014b50) break;
    const method = zipU16(dv, p + 10);
    const csize = zipU32(dv, p + 20);
    const nameLen = zipU16(dv, p + 28);
    const extraLen = zipU16(dv, p + 30);
    const commentLen = zipU16(dv, p + 32);
    const lho = zipU32(dv, p + 42);
    const name = td.decode(u8.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, { method, csize, lho });
    p += 46 + nameLen + extraLen + commentLen;
  }
  const read = async (name) => {
    const e = entries.get(name);
    if (!e) return null;
    const lnLen = zipU16(dv, e.lho + 26);
    const leLen = zipU16(dv, e.lho + 28);
    const start = e.lho + 30 + lnLen + leLen;
    const raw = u8.subarray(start, start + e.csize);
    if (e.method === 0) return raw.slice();
    if (e.method === 8) return await inflateRawBytes(raw);
    throw new Error('zip-method');
  };
  return { entries, read };
}
function colIndexFromRef(ref) {
  const m = /^([A-Z]+)/i.exec(String(ref || ''));
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
async function parseXlsx(buffer) {
  const zip = await readZipEntries(buffer);
  const dec = new TextDecoder('utf-8');
  const ssRaw = await zip.read('xl/sharedStrings.xml');
  const shared = [];
  if (ssRaw) {
    const doc = new DOMParser().parseFromString(dec.decode(ssRaw), 'application/xml');
    for (const si of doc.getElementsByTagName('si')) {
      let t = '';
      for (const tn of si.getElementsByTagName('t')) t += tn.textContent || '';
      shared.push(t);
    }
  }
  let sheetName = null;
  const wbRaw = await zip.read('xl/workbook.xml');
  const relRaw = await zip.read('xl/_rels/workbook.xml.rels');
  if (wbRaw && relRaw) {
    const wb = new DOMParser().parseFromString(dec.decode(wbRaw), 'application/xml');
    const rels = new DOMParser().parseFromString(dec.decode(relRaw), 'application/xml');
    const first = wb.getElementsByTagName('sheet')[0];
    const rid = first && (first.getAttribute('r:id') || first.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
    const rel = Array.from(rels.getElementsByTagName('Relationship')).find((r) => r.getAttribute('Id') === rid);
    let target = rel && rel.getAttribute('Target');
    if (target) {
      target = target.replace(/^\/+/, '');
      const cand = target.startsWith('xl/') ? target : 'xl/' + target;
      if (zip.entries.has(cand)) sheetName = cand;
    }
  }
  if (!sheetName) {
    sheetName = Array.from(zip.entries.keys())
      .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0];
  }
  if (!sheetName) throw new Error('sheet');
  const xml = dec.decode(await zip.read(sheetName));
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const rows = [];
  for (const r of doc.getElementsByTagName('row')) {
    const out = [];
    for (const c of r.getElementsByTagName('c')) {
      const idx = colIndexFromRef(c.getAttribute('r'));
      if (idx < 0) continue;
      const t = c.getAttribute('t');
      let v = '';
      if (t === 'inlineStr') {
        for (const tn of c.getElementsByTagName('t')) v += tn.textContent || '';
      } else {
        const vEl = c.getElementsByTagName('v')[0];
        v = vEl ? (vEl.textContent || '') : '';
        if (t === 's') v = shared[Number(v)] ?? '';
        else if (t === 'b') v = v === '1' ? 'TRUE' : 'FALSE';
      }
      while (out.length < idx) out.push('');
      out[idx] = String(v).trim();
    }
    rows.push(out);
  }
  const clean = rows.filter((r) => r.some((x) => String(x).trim() !== ''));
  const width = clean.reduce((m, r) => Math.max(m, r.length), 0);
  return clean.map((r) => { const nr = r.slice(); while (nr.length < width) nr.push(''); return nr; });
}

function normDate(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  // 엑셀 날짜 일련번호 (1900 체계) — 1954~2064 범위만 날짜로 본다
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Math.floor(Number(s));
    if (n > 20000 && n < 60000) {
      const d = new Date(Date.UTC(1899, 11, 30) + n * 86400000);
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    }
  }
  let y; let mo; let d;
  let m = /^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?/.exec(s);
  if (m) { y = Number(m[1]); mo = Number(m[2]); d = Number(m[3]); }
  else if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) { y = Number(m[1]); mo = Number(m[2]); d = Number(m[3]); }
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) { y = Number(m[3]); mo = Number(m[1]); d = Number(m[2]); }
  else { const iso = /^(\d{4})-(\d{2})-(\d{2})[T ]/.exec(s); if (iso) { y = Number(iso[1]); mo = Number(iso[2]); d = Number(iso[3]); } else return ''; }
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
function normKind(v) {
  const s = String(v || '').toLowerCase().replace(/\s+/g, '');
  if (!s) return '';
  if (/사상충|heartworm|심장사상/.test(s)) return 'heartworm';
  if (/예방|백신|접종|vaccin|주사/.test(s)) return 'vaccine';
  if (/내원|진료|방문|visit|재진|검사|수술|처치|상담/.test(s)) return 'visit';
  return '';
}
function inferKind(kindCell, title) {
  return normKind(kindCell) || normKind(title) || 'visit';
}

function buildImportState() {
  const headerOn = $('#impHeader').checked;
  const all = impRawAll;
  if (!all.length) { impHeaders = []; impData = []; return; }
  const width = all.reduce((m, r) => Math.max(m, r.length), 0);
  const pad = (r) => { const a = r.slice(); while (a.length < width) a.push(''); return a.map((x) => String(x == null ? '' : x).trim()); };
  const headers = headerOn ? pad(all[0]) : Array.from({ length: width }, (_, i) => `열 ${i + 1}`);
  const data = (headerOn ? all.slice(1) : all).map(pad);
  impHeaders = headers.map((h, i) => h || `열 ${i + 1}`);
  impData = data.filter((r) => r.some((c) => c !== ''));
}
function applyImportTable(rows, keepMap = false) {
  const prev = keepMap ? mappingFromSelects() : null;
  impRawAll = (rows || []).map((r) => r.map((x) => String(x == null ? '' : x).trim()));
  impParsed = impRawAll.length > 0;
  buildImportState();
  if (!impData.length) {
    $('#impMapCard').hidden = true;
    $('#impPreviewCard').hidden = true;
    msg($('#impSourceMsg'), impParsed ? '머리글만 있고 데이터 행이 없습니다.' : '읽을 수 있는 표가 없습니다. 파일이나 붙여넣은 내용을 확인해 주세요.');
    return;
  }
  msg($('#impSourceMsg'), `표 ${impData.length}행 · 열 ${impHeaders.length}개를 읽었습니다.`, true);
  fillMappingSelects(prev || autoDetectMapping(impHeaders));
  $('#impMapCard').hidden = false;
  $('#impPreviewCard').hidden = false;
  msg($('#impSaveMsg'), '');
  renderImportPreview();
}
async function ensureAllRecords() {
  if (allRecordsCache) return allRecordsCache;
  try {
    allRecordsCache = (await api('/rest/v1/guardian_records?select=id,pet_id,kind,title,record_date,next_due,memo&limit=5000')) || [];
  } catch { allRecordsCache = []; }
  return allRecordsCache;
}
function recKey(petId, kind, date, title) { return `${petId}|${kind}|${date}|${normKey(title)}`; }

async function renderImportPreview() {
  const seq = ++impSeq;
  if (!impData.length) { impPreview = []; renderImportTable(); return; }
  const map = mappingFromSelects();
  const cur = currentPet();
  const currentOnly = $('#impCurrentOnly').checked && cur;
  const existing = await ensureAllRecords();
  if (seq !== impSeq) return;
  const dupSet = new Set(existing.map((r) => recKey(r.pet_id, r.kind, r.record_date, r.title)));
  const fileSet = new Set();
  const headerOn = $('#impHeader').checked;
  const out = [];
  impData.forEach((r, idx) => {
    const cell = (i) => (i >= 0 && i < r.length ? r[i] : '');
    const no = idx + (headerOn ? 2 : 1);
    const name = cell(map.name);
    const chartNo = cell(map.chart);
    const owner = cell(map.owner);
    const rawDate = cell(map.date);
    const title = cell(map.title).replace(/\s+/g, ' ').trim().slice(0, 120);
    const date = normDate(rawDate);
    const next = normDate(cell(map.next));
    const memo = cell(map.memo).slice(0, 500);
    const kind = inferKind(cell(map.kind), title);
    const item = { no, name, chartNo, owner, rawDate, kind, date, title, next, memo, pet: null, status: 'new', reason: '', include: true, key: '' };
    if (!title) { item.status = 'badtitle'; item.reason = '항목명이 비어 있습니다.'; }
    else if (!date) { item.status = 'baddate'; item.reason = `날짜를 읽지 못했습니다 (‘${rawDate || ''}’).`; }
    if (item.status === 'new') {
      const m = currentOnly ? { best: cur, ambiguous: false, candidates: [cur] } : matchPetsTo({ name, chartNo, owner });
      item.pet = m.best || null;
      if (!item.pet) {
        item.status = 'nomatch';
        item.reason = m.ambiguous
          ? `같은 이름의 보호자가 ${m.candidates.length}명(${m.candidates.map((x) => petLabelOf(x)).join(', ')})입니다.`
          : `‘${name || chartNo || '(대상 없음)'}’ 반려동물을 찾지 못했습니다.`;
      }
    }
    if (item.status === 'new' && item.pet) {
      const key = recKey(item.pet.id, kind, date, title);
      item.key = key;
      if (dupSet.has(key)) { item.status = 'dup'; item.reason = '이미 등록된 기록과 같습니다.'; }
      else if (fileSet.has(key)) { item.status = 'dupfile'; item.reason = '파일 안에서 같은 기록이 반복됩니다.'; }
      fileSet.add(key);
    }
    item.include = item.status === 'new';
    out.push(item);
  });
  impPreview = out;
  renderImportTable();
  msg($('#impSaveMsg'), '');
}
function renderImportTable() {
  const tbody = $('#impRows');
  const counts = { total: impPreview.length, newTotal: 0, selected: 0, dup: 0, skip: 0 };
  const warns = [];
  tbody.innerHTML = impPreview.map((x, i) => {
    let stLabel = '신규';
    let stCls = 'new';
    if (x.status === 'new') { counts.newTotal += 1; if (x.include) counts.selected += 1; }
    else if (x.status === 'dup' || x.status === 'dupfile') {
      counts.dup += 1; stCls = 'dup';
      stLabel = x.status === 'dup' ? '중복 — 이미 있음' : '중복 — 파일 안 반복';
    } else {
      counts.skip += 1; stCls = 'skip'; stLabel = '건너뜀';
      warns.push(`${x.no}행${x.name ? ' ‘' + x.name + '’' : ''} — ${x.reason}`);
    }
    const trCls = x.status === 'new' ? '' : ((x.status === 'dup' || x.status === 'dupfile') ? 'is-dup' : 'is-skip');
    return `<tr class="${trCls}" data-imp-row="${i}">
      <td class="c"><input type="checkbox" data-imp-inc="${i}" aria-label="${x.no}행 포함"${x.include ? ' checked' : ''}${x.status === 'new' ? '' : ' disabled'}></td>
      <td class="no">${x.no}</td>
      <td>${x.pet ? esc(petLabelOf(x.pet)) : esc(x.name || x.chartNo || '—')}</td>
      <td>${esc(REC_LABEL[x.kind] || x.kind)}</td>
      <td class="no">${esc(x.date || '—')}</td>
      <td>${esc(x.title || '—')}</td>
      <td class="no">${esc(x.next || '—')}</td>
      <td>${esc(x.memo || '')}</td>
      <td><span class="st-imp-st ${stCls}">${esc(stLabel)}</span></td>
    </tr>`;
  }).join('');
  $('#impSummary').innerHTML = `총 <b>${counts.total}</b>행 · <span class="ok">신규 ${counts.newTotal}건 (저장 선택 ${counts.selected}건)</span> · <span class="warn">중복 ${counts.dup}건</span> · <span class="bad">건너뜀 ${counts.skip}건</span>`;
  const warnBox = $('#impWarn');
  if (warns.length) {
    warnBox.hidden = false;
    warnBox.innerHTML = `<b>⚠️ 확인이 필요한 행 ${warns.length}건 — 저장에서 제외됩니다</b><ul>${warns.slice(0, 20).map((w) => `<li>${esc(w)}</li>`).join('')}${warns.length > 20 ? `<li>외 ${warns.length - 20}건</li>` : ''}</ul>`;
  } else {
    warnBox.hidden = true;
    warnBox.innerHTML = '';
  }
  const btn = $('#impSave');
  btn.disabled = counts.selected === 0;
  btn.textContent = counts.selected ? `${counts.selected}건 저장` : (counts.newTotal ? '저장할 행을 선택하세요' : '저장할 신규 기록 없음');
  $$('[data-imp-inc]', tbody).forEach((el) => el.addEventListener('change', () => {
    const i = Number(el.dataset.impInc);
    if (impPreview[i] && impPreview[i].status === 'new') impPreview[i].include = el.checked;
    renderImportTable();
  }));
}
async function saveImport() {
  const picked = impPreview.filter((x) => x.include && x.status === 'new' && x.pet);
  if (!picked.length) return;
  const btn = $('#impSave');
  btn.disabled = true;
  btn.textContent = '저장 중…';
  try {
    const rows = picked.map((x) => ({
      pet_id: x.pet.id, kind: x.kind, title: x.title.slice(0, 120), record_date: x.date,
      next_due: x.next || null, memo: (x.memo || '').slice(0, 500),
    }));
    await api('/rest/v1/guardian_records', { method: 'POST', body: rows, prefer: 'return=minimal', timeoutMs: 120000 });
    allRecordsCache = null;
    if (currentPetId) await loadPetData(currentPetId);
    await renderImportPreview();
    msg($('#impSaveMsg'), `✅ ${rows.length}건을 저장했습니다. 보호자 앱 [접종·내원] 탭에 바로 보입니다.`, true);
    toast(`${rows.length}건을 저장했습니다.`);
  } catch (err) {
    msg($('#impSaveMsg'), err && err.status === 401 ? '직원 로그인이 만료되었습니다. 다시 로그인해 주세요.' : '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    renderImportTable();
  }
}
function resetImport(clearSource = true) {
  impSeq += 1;
  impRawAll = []; impHeaders = []; impData = []; impPreview = []; impParsed = false;
  if (clearSource) {
    $('#impFile').value = '';
    $('#impText').value = '';
    msg($('#impSourceMsg'), '');
  }
  $('#impMapCard').hidden = true;
  $('#impPreviewCard').hidden = true;
  $('#impRows').innerHTML = '';
  $('#impWarn').hidden = true;
  $('#impWarn').innerHTML = '';
  msg($('#impSaveMsg'), '');
  $('#impSave').disabled = true;
  $('#impSave').textContent = '0건 저장';
}
function impSampleText() {
  const p = currentPet();
  const nm = p ? p.pet_name : '코코';
  const chart = (p && p.chart_no) ? p.chart_no : '0001';
  const owner = (p && p.guardian_label) ? p.guardian_label : '테스트 엄마';
  return ['반려동물,차트번호,보호자,날짜,구분,항목,다음예정일,메모',
    `${nm},${chart},${owner},2026-12-01,예방접종,종합백신 (DHPPL),2027-12-01,연 1회`,
    `${nm},${chart},${owner},2026-12-05,심장사상충,심장사상충 예방,2027-01-05,매월 1회`,
    `${nm},${chart},${owner},2026-12-20,내원,정기 재진,,심초음파 재검`].join('\n');
}
function parseImportText(text) {
  const raw = String(text || '').trim();
  if (!raw) { msg($('#impSourceMsg'), '붙여넣은 내용이 없습니다.'); return; }
  applyImportTable(parseDelimited(raw, detectDelimiter(raw)));
}
async function parseImportFile(file) {
  const name = String(file.name || '').toLowerCase();
  msg($('#impSourceMsg'), '');
  msg($('#impSaveMsg'), '');
  try {
    if (name.endsWith('.xlsx')) {
      const rows = await parseXlsx(await file.arrayBuffer());
      $('#impText').value = '';
      applyImportTable(rows);
    } else if (name.endsWith('.xls')) {
      $('#impFile').value = '';
      msg($('#impSourceMsg'), '구형 엑셀(.xls)은 읽을 수 없습니다. 엑셀에서 .xlsx 또는 CSV로 저장해 올려 주세요.');
    } else {
      const text = await file.text();
      $('#impText').value = '';
      parseImportText(text);
    }
  } catch (err) {
    $('#impFile').value = '';
    if (err && err.code === 'xlsx-unsupported') msg($('#impSourceMsg'), '이 브라우저에서는 엑셀(.xlsx)을 직접 읽을 수 없습니다. 엑셀에서 ‘CSV로 저장’한 파일을 올려 주세요.');
    else msg($('#impSourceMsg'), '파일을 읽지 못했습니다. 파일 형식이나 내용을 확인해 주세요.');
  }
}
function openImportDialog() {
  const p = currentPet();
  $('#impCurrentNote').textContent = p
    ? `현재 선택: ${petLabelOf(p)} — 체크하면 파일의 이름·차트번호와 상관없이 이 아이에게만 추가합니다.`
    : '현재 선택한 보호자가 없습니다. 파일의 이름 · 차트번호 컬럼으로 자동 매칭됩니다.';
  $('#impCurrentOnly').disabled = !p;
  if (!p) $('#impCurrentOnly').checked = false;
  impDialog.showModal();
}
$('#impOpenSideBtn').addEventListener('click', openImportDialog);
$('#impOpenBtn').addEventListener('click', openImportDialog);
$('#impClose').addEventListener('click', () => impDialog.close());
$('#impParse').addEventListener('click', async () => {
  const f = $('#impFile').files && $('#impFile').files[0];
  if (f) await parseImportFile(f);
  else parseImportText($('#impText').value);
});
$('#impFile').addEventListener('change', async () => {
  const f = $('#impFile').files && $('#impFile').files[0];
  if (f) await parseImportFile(f);
});
$('#impSample').addEventListener('click', () => {
  const txt = impSampleText();
  $('#impFile').value = '';
  $('#impText').value = txt;
  parseImportText(txt);
});
$('#impText').addEventListener('input', () => { if ($('#impFile').value) $('#impFile').value = ''; });
$('#impHeader').addEventListener('change', () => { if (impRawAll.length) applyImportTable(impRawAll, false); });
$('#impCurrentOnly').addEventListener('change', () => { if (impParsed) renderImportPreview(); });
IMP_SELECTS.forEach(([id]) => $(id).addEventListener('change', () => { if (impParsed) renderImportPreview(); }));
$('#impClear').addEventListener('click', () => resetImport(true));
$('#impSave').addEventListener('click', saveImport);

// ── 시작 ────────────────────────────────────────────────────
async function boot() {
  try {
    let cfg = config();
    if (!cfg) { showNoAuth(); return; }
    cfg = await ensureFresh(cfg);
    staffSession = cfg.session;
    const ok = await api('/rest/v1/rpc/is_staff', { method: 'POST', body: {} });
    if (ok !== true) { showNoAuth(); return; }
    try {
      const me = await api(`/rest/v1/staff?id=eq.${encodeURIComponent(staffSession.user.id)}&select=name,active&limit=1`);
      if (me && me[0] && me[0].active) {
        staffName = String(me[0].name || '');
        $('#staffWho').textContent = staffName ? `${staffName} 선생님` : '';
        $('#staffWho').hidden = false;
      }
    } catch { /* 이름 표시는 선택 */ }
    $('#authGate').hidden = true;
    $('#noAuth').hidden = true;
    $('#staffApp').hidden = false;
    await loadPets();
    await loadPublishedRefs();
    // 작성기(심장보고서 · 건강검진)의 ‘마이 위케어 ↗’ 링크로 들어온 경우 — 해당 초안을 바로 찾아 준비한다.
    const params = new URLSearchParams(location.search);
    const wantHeart = String(params.get('heart') || '').replace(/[^a-zA-Z0-9-]/g, '');
    const wantCheckup = String(params.get('checkup') || '').replace(/[^a-zA-Z0-9-]/g, '');
    if (wantHeart || wantCheckup) {
      await loadCloud(true);
      if (wantHeart) {
        const row = heartCloud.find((r) => r.id === wantHeart);
        if (!row) {
          toast('클라우드에서 해당 완료 심장보고서를 찾지 못했습니다.');
        } else {
          const info = heartDraftInfo(row);
          const m = matchPetsTo(info);
          if (m.best && m.best.id !== currentPetId) await selectPet(m.best.id);
          setStab('reports');
          renderCloud();
          const el = document.querySelector(`[data-heart-row="${wantHeart}"]`);
          if (el) {
            el.classList.add('is-focus');
            try { el.scrollIntoView({ block: 'center' }); } catch {}
          }
          toast(`‘${info.name || '심장보고서'}’를 찾았습니다. ‘보호자 앱에 공개’를 누르세요.`);
        }
      }
      if (wantCheckup) {
        const row = checkupCloud.find((r) => r.id === wantCheckup);
        if (!row) toast('클라우드에서 해당 완료 검진서를 찾지 못했습니다.');
        else await openCheckupPublish(wantCheckup);
      }
    }
  } catch (err) {
    showNoAuth();
  }
}
function showNoAuth() {
  staffSession = null;
  $('#authGate').hidden = true;
  $('#staffApp').hidden = true;
  $('#noAuth').hidden = false;
}

boot();
