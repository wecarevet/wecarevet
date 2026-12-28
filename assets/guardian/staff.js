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

function renderCloud() {
  const hl = $('#heartCloudList');
  $('#heartCloudCount').textContent = String(heartCloud.length);
  hl.innerHTML = heartCloud.length ? heartCloud.slice(0, 12).map((r) => {
    const s = r.summary || {};
    const sentTxt = s.sent ? '발송 완료' : '발송 대기';
    return `<div class="cloud-row">
      <div class="cm"><b>${esc(s.name || '(이름 없음)')} · ${esc(s.date || '')}</b>
        <small>${esc([s.breed, s.species === 'cat' ? '고양이' : '강아지', s.owner].filter(Boolean).join(' · '))} · ${esc(sentTxt)}</small></div>
      <button type="button" class="st-btn sm" data-heart-import="${esc(r.id)}">가져오기</button>
    </div>`;
  }).join('') + (heartCloud.length > 12 ? `<div class="cloud-more">최근 12건만 표시합니다 (전체 ${heartCloud.length}건).</div>` : '')
    : '<div class="st-empty-line" id="heartCloudEmpty">완료된 심장보고서가 없습니다.</div>';
  $$('[data-heart-import]', hl).forEach((el) => el.addEventListener('click', () => importHeartDraft(el.dataset.heartImport)));

  const cl = $('#checkupCloudList');
  $('#checkupCloudCount').textContent = String(checkupCloud.length);
  cl.innerHTML = checkupCloud.length ? checkupCloud.slice(0, 12).map((r) => `<div class="cloud-row">
      <div class="cm"><b>${esc(r.row_name || r.draft_name || '(이름 없음)')} · ${esc(r.date_key || '')}</b>
        <small>${esc([r.draft_name && r.draft_name !== r.row_name ? r.draft_name : '', r.age, r.chart_no ? '차트 ' + r.chart_no : ''].filter(Boolean).join(' · '))} · ${r.sent ? '발송 완료' : '발송 대기'}</small></div>
      <a class="st-btn sm ghost" href="checkup.html" target="_blank" rel="noopener">열기 ↗</a>
    </div>`).join('') + (checkupCloud.length > 12 ? `<div class="cloud-more">최근 12건만 표시합니다 (전체 ${checkupCloud.length}건).</div>` : '')
    : '<div class="st-empty-line" id="checkupCloudEmpty">완료된 건강검진 결과서가 없습니다.</div>';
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
