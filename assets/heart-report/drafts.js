import { ageFromBirth } from './core.js?v=20261228-6';
import { hospitalCloud } from './cloud.js?v=20261228-6';

// 임시저장 목록은 현재 편집본의 자동저장과 독립적이다.
// 목록을 열 때 초음파 사진까지 모두 읽지 않도록 색인과 본문을 같은 트랜잭션에 저장한다.
const DB = 'wecare-heart-drafts';
const POINTER = 'wecare-heart-draft-active-v1';
const clean = value => String(value ?? '').trim();
const uuid = () => crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-');
let dbPromise;

// 저장 목록 초고속 표시 — ☁️ 목록 경량 메타(summary)만 localStorage 에 캐시한다(payload·사진 절대 금지).
// 대화상자를 열면 캐시로 0ms 먼저 그리고 뒤에서 refresh() 로 최신 목록을 받는다.
// 로그아웃·계정 변경·기기 해제 때 반드시 지운다.
const META_CACHE = 'wecare-heart-drafts-meta-cache-v1';
const META_CACHE_FIELDS = ['id', 'revision', 'name', 'chartNo', 'owner', 'birth', 'age', 'sex', 'species', 'breed',
  'date', 'visitIds', 'historyCount', 'photos', 'at', 'done', 'sent', 'sentAt'];
const validId = id => typeof id === 'string' && /^[0-9a-f-]{12,64}$/.test(id);
function readMetaCache(account) {
  try {
    if (!account) return [];
    const saved = JSON.parse(localStorage.getItem(META_CACHE) || 'null');
    if (!saved || saved.v !== 1 || saved.account !== account || !Array.isArray(saved.rows)) return [];
    return saved.rows.filter(r => r && validId(r.id) && validId(r.revision) && Array.isArray(r.visitIds))
      .map(r => ({ ...r, remote: true }));
  } catch { return []; }
}
function writeMetaCache(account, rows) {
  try {
    if (!account) { localStorage.removeItem(META_CACHE); return; }
    const out = (rows || []).filter(r => r && validId(r.id) && validId(r.revision) && Array.isArray(r.visitIds)).map(r => {
      const o = {};
      for (const k of META_CACHE_FIELDS) if (r[k] !== undefined) o[k] = r[k];
      return o;
    });
    if (!out.length) { localStorage.removeItem(META_CACHE); return; }
    localStorage.setItem(META_CACHE, JSON.stringify({ v: 1, account, at: Date.now(), rows: out }));
  } catch { /* 저장소 차단·용량 부족 시 캐시 없이 그대로 동작 */ }
}
function clearMetaCache() { try { localStorage.removeItem(META_CACHE); } catch {} }

function openDatabase() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    let blocked = false;
    req.onupgradeneeded = () => {
      req.result.createObjectStore('index', { keyPath: 'id' });
      req.result.createObjectStore('reports');
    };
    req.onblocked = () => { blocked = true; reject(new Error('blocked')); };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = db.onclose = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
  }).catch(error => { dbPromise = null; throw error; });
  return dbPromise;
}

async function transact(mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['index', 'reports'], mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error);
    const abort = error => {
      reject(error);
      tx.abort();
    };
    try {
      operation(tx.objectStore('index'), tx.objectStore('reports'), value => { result = value; }, abort);
    } catch (error) { abort(error); }
  });
}

function summary(s) {
  const p = s.patient;
  return {
    name: clean(p.name), chartNo: clean(p.chartNo), owner: clean(p.ownerName),
    birth: clean(p.birth), age: clean(p.ageText), sex: clean(p.sex),
    species: p.species, breed: clean(p.breed),
    date: s.visits.map(v => v.date).filter(Boolean).sort().pop() || '',
    visitIds: s.visits.map(v => v.id), historyCount: s.historyCount || 0, photos: s.images.length,
  };
}

// 저장 목록 검색·필터 — 순수 함수 (단위 테스트 공용)
// 완료·발송 표시는 클라우드 summary jsonb 와 로컬 색인 행의 `done`·`sent`·`sentAt` 으로만 보관한다(스키마 변경 없음).
export function draftSummary(s) { return summary(s); }
export function draftIsDone(row) { return Boolean(row && row.done); }
export function draftIsSent(row) { return Boolean(row && row.done && row.sent); }
export function filterDraftRows(rows, query = '', filter = 'all') {
  const q = clean(query).toLowerCase();
  const list = Array.isArray(rows) ? rows : [];
  const exact = q ? list.filter(row => clean(row.chartNo).toLowerCase() === q) : [];
  let out = exact.length ? [...exact].sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))) : [...list];
  if (filter === 'pending') out = out.filter(row => draftIsDone(row) && !draftIsSent(row));
  else if (filter === 'sent') out = out.filter(row => draftIsSent(row));
  else if (filter === 'done') out = out.filter(row => draftIsDone(row));
  else if (filter === 'open') out = out.filter(row => !draftIsDone(row));
  if (q && !exact.length) out = out.filter(row => [label(row), row.date, row.sex].join(' ').toLowerCase().includes(q));
  return out;
}
export function draftDoneCounts(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const done = list.filter(row => draftIsDone(row));
  const sent = done.filter(row => draftIsSent(row)).length;
  return { all: list.length, done: done.length, pending: done.length - sent, sent, open: list.length - done.length };
}
// 저장 목록을 완료 · 발송 가능 / 작성 중 두 구역으로 나눈다.
// 완료 구역은 발송 대기(미발송)를 항상 위에, 발송 완료를 아래에 둔다 — 각각의 순서는 유지한다.
export function groupDraftRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const done = list.filter(row => draftIsDone(row));
  return {
    done: [...done.filter(row => !draftIsSent(row)), ...done.filter(row => draftIsSent(row))],
    open: list.filter(row => !draftIsDone(row)),
  };
}

// 검사일·나이·품종 등은 편집 대상이다. 이 탭에서 직접 저장하거나 연 초안의
// 버전과 편집 회차로 연결하고, 공통된 과거 회차만으로는 재진 기록을 합치지 않는다.
function matches(row, active, next) {
  if (!row || !active || row.id !== active.id || row.revision !== active.revision
      || !!row.remote !== !!active.remote) return false;
  // 용량 부족 등으로 사진이 누락된 자동저장본으로 원본을 덮지 않는다.
  if (active.reloaded && row.photos > next.photos) return false;
  if (row.species && row.species !== next.species) return false;
  if (row.chartNo ? row.chartNo !== next.chartNo : row.name && row.name !== next.name) return false;
  const editable = next.visitIds.slice(next.historyCount || 0);
  return row.visitIds.slice(row.historyCount || 0).some(id => id && editable.includes(id));
}

function putDraft(snapshot, active, next) {
  return transact('readwrite', (index, reports, done, abort) => {
    function write(old) {
      try {
        if (matches(old, active, next)) {
          next.id = old.id;
          next.target = old.target;
        }
        index.put(next);
        reports.put(snapshot, next.id);
        done(next);
      } catch (error) { abort(error); }
    }
    if (!active) return write(null);
    const req = index.get(active.id);
    req.onsuccess = () => write(req.result);
  });
}

function accessDraft(row, remove = false) {
  return transact(remove ? 'readwrite' : 'readonly', (index, reports, done) => {
    const req = index.get(row.id);
    req.onsuccess = () => {
      if (req.result?.revision !== row.revision) return done(null);
      if (remove) {
        index.delete(row.id);
        reports.delete(row.id);
        done(true);
      } else {
        const payload = reports.get(row.id);
        payload.onsuccess = () => done(payload.result);
      }
    };
  });
}

// 완료·발송 상태는 본문(payload)을 바꾸지 않고 색인 행의 필드만 바꿔 한 트랜잭션으로 저장한다.
function markLocalState(row, patch) {
  return transact('readwrite', (index, _, ok) => {
    const req = index.get(row.id);
    req.onsuccess = () => {
      const current = req.result;
      if (!current || current.revision !== row.revision) return ok(null);
      const next = { ...current, ...patch };
      index.put(next);
      ok(next);
    };
  });
}

function hasContent(s) {
  return ['name', 'chartNo', 'ownerName', 'birth', 'ageText', 'sex', 'breed'].some(key => clean(s.patient[key]))
    || s.patient.species === 'cat' || s.images.length || s.visits.length > 1 || s.guide.common?.edited
    || Object.values(s.guide.stages).some(stage => stage?.edited)
    || s.visits.some(v => Object.entries(v).some(([k, value]) =>
      k !== 'id' && k !== 'date' && value && !(k === 'mrGrade' && value === '없음')));
}

function label(row) {
  const species = row.species === 'cat' ? '고양이' : '강아지';
  return [row.name || '이름 미입력', row.chartNo && '#' + row.chartNo, row.breed || species,
    row.age || ageFromBirth(row.birth, row.date ? new Date(row.date) : new Date()), row.owner && '보호자 ' + row.owner].filter(Boolean).join(' · ');
}

function sentTime(ts) {
  const d = new Date(Number(ts) || 0);
  if (!Number.isFinite(d.getTime()) || !ts) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function download(row, payload) {
  const link = document.createElement('a');
  const name = row.name.replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 60) || '환자';
  link.download = `심장보고서_${name}_${row.date || '미정'}.json`;
  link.href = URL.createObjectURL(new Blob([JSON.stringify(payload)], { type: 'application/json' }));
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function initDrafts({ getState, onLoad, onFollowUp, toast }) {
  const saveBtn = document.querySelector('#btnTempSave');
  const listBtn = document.querySelector('#btnTempList');
  const count = document.querySelector('#tempCount');
  const dialog = document.querySelector('#draftDialog');
  const chartHistory = document.querySelector('#chartHistory');
  const keepHistory = document.querySelector('#keepHistory');
  const preference = 'wecare-heart-keep-history';
  try { keepHistory.checked = localStorage.getItem(preference) !== 'off'; } catch {}
  keepHistory.addEventListener('change', () => {
    try { localStorage.setItem(preference, keepHistory.checked ? 'on' : 'off'); } catch {}
  });
  const help = '이어서 작성할 때는 불러오기, 새 검사일을 추가할 때는 재진 시작을 누르세요.';
  dialog.setAttribute('aria-labelledby', 'draftTitle');
  dialog.innerHTML = `
    <div class="draft-head"><h2 id="draftTitle">저장 목록 · 재진</h2>
      <button type="button" class="draft-link" data-act="connect">클라우드 연결</button>
      <button class="abtn sm" type="button" data-act="close">닫기</button></div>
    <p class="draft-note" role="status"></p>
    <input type="search" class="draft-search" autocomplete="off" aria-label="임시저장 검색" placeholder="환자명, 차트번호, 보호자명으로 검색">
    <div class="draft-filters" role="group" aria-label="완료·발송 상태로 거르기">
      <button type="button" class="draft-filter" data-filter="all" aria-pressed="true">전체 <b>0</b></button>
      <button type="button" class="draft-filter" data-filter="pending" aria-pressed="false">발송 대기 <b>0</b></button>
      <button type="button" class="draft-filter" data-filter="sent" aria-pressed="false">발송 완료 <b>0</b></button>
      <button type="button" class="draft-filter" data-filter="open" aria-pressed="false">작성 중 <b>0</b></button>
    </div>
    <div class="draft-list"></div>
    <div class="draft-foot"><button class="abtn sm" type="button" data-act="copy">현재 보고서를 새 사본으로 저장</button></div>`;
  const list = dialog.querySelector('.draft-list');
  const note = dialog.querySelector('.draft-note');
  const search = dialog.querySelector('.draft-search');
  let rows = [], active = null, activeRow = null, busy = false, unavailable = false;
  let filter = 'all';
  let generation = 0, lastSync = 0, retry = false, requested = null;
  const cloud = hospitalCloud(async signedIn => {
    rows = [];
    generation++;
    clearMetaCache();
    suggestHistory();
    if (dialog.open) list.replaceChildren();
    const row = requested;
    requested = null;
    await reconnect();
    if (signedIn && row && cloud.user() && dialog.open && rows.some(r => !r.remote && r.revision === row.revision)) {
      guard(() => handle(row, 'sync'));
    }
  });
  document.querySelector('#cloudDialog').addEventListener('close', () => { requested = null; });

  // 새로고침 후에도 같은 편집을 이어 간다. 환자 정보는 탭 포인터에 넣지 않는다.
  try {
    const ref = JSON.parse(sessionStorage.getItem(POINTER));
    if (ref?.id && ref.revision) active = { ...ref, reloaded: true };
  } catch { /* 탭 저장소가 차단된 경우 현재 화면에서만 연결한다. */ }

  function select(row) {
    activeRow = row;
    active = row ? { id: row.id, revision: row.revision, remote: !!row.remote } : null;
    try {
      if (active) sessionStorage.setItem(POINTER, JSON.stringify(active));
      else sessionStorage.removeItem(POINTER);
    } catch { /* 이 경우에도 임시저장 목록에서 다시 열 수 있다. */ }
  }

  function message(text) {
    if (dialog.open) note.textContent = text;
    else toast(text);
  }

  // 이름으로 환자를 연결하지 않는다. 차트번호는 앞자리 0을 포함해 일치해야 한다.
  function suggestHistory() {
    const s = getState();
    const chart = clean(s.patient.chartNo);
    const found = chart && !s.sample && !s.historyCount && s.visits.length === 1 &&
      rows.filter(row => row.chartNo === chart && !row.visitIds.includes(s.visits[0].id));
    chartHistory.hidden = !found?.length;
    chartHistory.textContent = found?.length ? `차트 #${chart} · 저장 기록 ${found.length}건 · 재진 시작` : '';
  }

  function rowNode(row, current) {
    const title = label(row);
    const done = draftIsDone(row);
    const sent = draftIsSent(row);
    const sentBadge = sent ? `📨 발송 완료${sentTime(row.sentAt) ? ' · ' + sentTime(row.sentAt) : ''}` : '';
    const node = document.createElement('div');
    node.className = 'draft-row' + (done ? ' is-done' : '') + (sent ? ' is-sent' : '');
    node.dataset.draft = row.id;
    node.dataset.source = row.remote ? 'cloud' : 'local';
    node.dataset.done = String(done);
    node.dataset.sent = String(sent);
    const badge = sent ? `<span class="draft-sent-badge" data-testid="draft-sent-badge">${sentBadge}</span>`
      : done ? '<span class="draft-done-badge" data-testid="draft-done-badge">✅ 완료 · 발송 가능</span>' : '';
    const sentBtn = done ? `<button type="button" class="abtn sm sent" data-act="${sent ? 'unsent' : 'sent'}" data-testid="draft-sent">${sent ? '발송 취소' : '발송 완료'}</button>` : '';
    // 완료된 클라우드 보고서는 마이 위케어 관리 화면에서 보호자 앱에 바로 공개할 수 있다(새 탭).
    const guardianLink = done && row.remote
      ? `<a class="abtn sm" data-testid="draft-guardian" href="staff-guardian.html?heart=${encodeURIComponent(row.id)}" target="_blank" rel="noopener" title="마이 위케어 보호자 앱에 이 보고서를 공개합니다">마이 위케어 ↗</a>`
      : '';
    node.innerHTML = `
      <div class="draft-info"><strong></strong>${badge}<small></small><small></small></div>
      <div class="draft-actions">
        <button type="button" class="abtn sm done" data-act="${done ? 'undone' : 'done'}" data-testid="draft-done">${done ? '완료 취소' : '완료'}</button>
        ${sentBtn}
        ${guardianLink}
        <button type="button" class="abtn sm primary" data-act="followup">재진 시작</button>
        <button type="button" class="abtn sm" data-act="load">불러오기</button>
        <button type="button" class="abtn sm" data-act="export" title="JSON 파일 내려받기">JSON</button>
        <button type="button" class="abtn sm danger" data-act="delete">삭제</button>
      </div>`;
    if (row.remote) node.querySelector('[data-act=delete]').textContent = '클라우드에서 삭제';
    if (!row.remote && !row.sample) {
      const push = document.createElement('button');
      push.type = 'button';
      push.className = 'abtn sm';
      push.dataset.act = 'sync';
      push.textContent = row.pending ? '저장 재시도' : '클라우드에 저장';
      node.querySelector('.draft-actions').prepend(push);
    }
    node.querySelector('strong').textContent = title;
    const [info, time] = node.querySelectorAll('small');
    info.textContent = `검사일 ${row.date || '미정'} · ${row.visitIds.length}회차 · 사진 ${row.photos}장`;
    const selected = matches(row, active, current);
    node.classList.toggle('is-active', !!selected);
    time.textContent = (row.remote ? '☁️ 클라우드 · ' : row.pending ? '저장 대기 · ' : '이 기기 · ') + (selected ? '편집 중 · ' : '') + new Date(row.at).toLocaleString('ko-KR') + ' 저장';
    return node;
  }

  function emptyNode(text) {
    const p = document.createElement('p');
    p.className = 'draft-empty';
    p.textContent = text;
    return p;
  }

  // 완료 · 발송 가능 / 작성 중 — 두 구역을 머리글이 있는 별도 상자로 나눠 보여 준다.
  function sectionNode(kind, title, items, current, emptyText) {
    const sec = document.createElement('section');
    sec.className = 'draft-section draft-section-' + kind;
    sec.dataset.section = kind;
    sec.setAttribute('data-testid', kind === 'done' ? 'draft-done-section' : 'draft-open-section');
    const head = document.createElement('h3');
    head.className = 'draft-section-head';
    const name = document.createElement('span');
    name.className = 'draft-section-title';
    name.textContent = title;
    const count = document.createElement('b');
    count.className = 'draft-section-count';
    count.textContent = `(${items.length}건)`;
    head.append(name, count);
    const body = document.createElement('div');
    body.className = 'draft-section-body';
    if (items.length) for (const row of items) body.append(rowNode(row, current));
    else body.append(emptyNode(emptyText));
    sec.append(head, body);
    return sec;
  }

  function render() {
    list.replaceChildren();
    const query = search.value.trim().toLowerCase();
    const current = summary(getState());
    const counts = draftDoneCounts(rows);
    for (const key of ['all', 'pending', 'sent', 'open']) {
      const btn = dialog.querySelector(`.draft-filter[data-filter="${key}"]`);
      if (!btn) continue;
      btn.querySelector('b').textContent = String(counts[key]);
      btn.setAttribute('aria-pressed', String(filter === key));
    }
    const filtered = filterDraftRows(rows, search.value, filter);
    const groups = groupDraftRows(filtered);
    const emptyText = unavailable ? '저장소를 열 수 없습니다. 브라우저의 사이트 데이터 설정을 확인하세요.'
      : !rows.length ? '아직 임시저장한 심장 보고서가 없습니다.'
      : query ? '검색 결과가 없습니다.'
      : filter === 'pending' ? '발송 대기 중인 보고서가 없습니다.'
      : filter === 'sent' ? '발송 완료한 보고서가 없습니다.'
      : filter === 'open' ? '작성 중인 보고서가 없습니다.'
      : '완료로 표시한 보고서가 없습니다.';
    // 완료 0건이면 전체 보기에서 완료 구역을 숨긴다(필터를 '발송 대기'·'발송 완료'로 고른 경우에는 0건 안내와 함께 보인다).
    const showDone = filter !== 'open' && (groups.done.length > 0 || filter === 'pending' || filter === 'sent');
    const showOpen = (filter === 'all' || filter === 'open') && (groups.open.length > 0 || filter === 'open');
    if (!showDone && !showOpen) {
      list.append(emptyNode(emptyText));
      return;
    }
    if (showDone) list.append(sectionNode('done', '✅ 완료 · 발송 가능', groups.done, current, emptyText));
    if (showOpen) list.append(sectionNode('open', '📝 작성 중', groups.open, current, emptyText));
  }

  async function localList() {
    return transact('readonly', (index, _, done) => {
      const req = index.getAll();
      req.onsuccess = () => done(req.result);
    });
  }
  // 캐시된 경량 메타로 목록을 즉시 채운다 — 대화상자를 여는 순간 0ms 표시용
  function seedCache() {
    const account = cloud.user();
    if (rows.length || !account) return false;
    const cached = readMetaCache(account);
    if (!cached.length) return false;
    rows = cached.sort((a, b) => b.at - a.at);
    count.textContent = String(rows.length);
    return true;
  }
  async function refresh(background = false) {
    const seq = ++generation;
    const account = cloud.user();
    const connect = dialog.querySelector('[data-act=connect]');
    const [local, remote] = await Promise.allSettled([localList(), account ? cloud.list() : []]);
    if (seq !== generation || account !== cloud.user()) return;
    lastSync = Date.now();
    // 서버 목록을 실제로 받았을 때만 캐시를 새로 쓴다(실패 시 마지막 캐시 유지). payload·사진은 절대 넣지 않는다.
    const serverRows = account && remote.status === 'fulfilled' ? (remote.value || []) : null;
    if (serverRows) writeMetaCache(account, serverRows);
    const synced = serverRows || (account ? readMetaCache(account) : []);
    const byRevision = new Map(synced.map(r => [r.revision, r]));
    const next = [...synced, ...(local.value || []).filter(r => !byRevision.has(r.revision))];
    next.sort((a, b) => b.at - a.at);
    const changed = rows.length !== next.length || next.some((r, i) =>
      r.id !== rows[i].id || r.revision !== rows[i].revision || !!r.remote !== !!rows[i].remote
      || !!r.done !== !!rows[i].done || !!r.sent !== !!rows[i].sent);
    rows = next;
    unavailable = local.status === 'rejected' && (!account || remote.status === 'rejected');
    count.textContent = unavailable ? '–' : String(rows.length);
    // 저장 응답만 유실되었거나 다른 탭이 같은 초안을 먼저 전송한 경우에도
    // 서버에서 확인된 같은 버전을 계속 편집한다.
    if (active && !active.remote && byRevision.has(active.revision)) {
      const linked = byRevision.get(active.revision);
      const reloaded = active.reloaded;
      select(linked);
      active.reloaded = reloaded;
    } else if (active) {
      // 완료 표시처럼 색인만 갱신된 경우에도 지금 편집 중인 행을 최신 목록의 행으로 맞춰 둔다.
      const fresh = next.find(r => r.id === active.id && r.revision === active.revision && !!r.remote === !!active.remote);
      if (fresh) activeRow = fresh;
    }
    // 이 계정에 저장을 요청한 사본만 서버에서 같은 버전이 확인되면 정리한다(캐시만 보고는 지우지 않는다).
    for (const row of local.value || []) {
      if (account && serverRows && row.pending === account && serverRows.some(r => r.revision === row.revision)) await accessDraft(row, true).catch(() => {});
    }
    if (seq !== generation || account !== cloud.user()) return;
    const warning = remote.status === 'rejected' ? cloud.error(remote.reason) : '';
    const waiting = rows.filter(r => !r.remote && r.pending).length;
    const localOnly = rows.filter(r => !r.remote && !r.pending && !r.sample).length;
    if (!warning) cloud.paint(account && waiting ? '☁️ 클라우드 대기 ' + waiting + '건' : account ? '☁️ 클라우드 연결됨' : '');
    connect.textContent = account ? '목록 새로고침' : '클라우드 연결';
    suggestHistory();
    if (dialog.open) {
      const counts = ['클라우드 ' + synced.length + '건',
        waiting && '저장 대기 ' + waiting + '건',
        localOnly && '이 기기에만 ' + localOnly + '건'].filter(Boolean).join(' · ');
      const hint = localOnly ? '이 기기의 기록은 ‘클라우드에 저장’을 눌러 올리세요.'
        : waiting ? '‘저장 재시도’를 눌러 주세요.' : help;
      const info = warning || (account ? counts + '  —  ' + hint
        : '지금은 이 기기의 기록만 보입니다. 연결 후 공유할 기록에서 ‘클라우드에 저장’을 누르세요.');
      if (!background || changed || note.dataset.info !== info) note.textContent = info;
      note.dataset.info = info;
      if (!background || changed || !list.childElementCount) render();
    }
  }

  async function guard(action) {
    if (busy) return;
    busy = true;
    saveBtn.disabled = true;
    try { await action(); }
    catch (error) {
      message(error?.name === 'QuotaExceededError'
        ? '저장 공간이 부족합니다. JSON 파일로 먼저 보관해 주세요.'
        : '임시저장 작업에 실패했습니다. 브라우저 저장 설정을 확인하고 JSON 파일로 보관해 주세요.');
    } finally {
      busy = false;
      saveBtn.disabled = false;
      if (retry) { retry = false; queueMicrotask(reconnect); }
    }
  }

  // 서버에 반영된 버전만 갱신한다. 같은 시각에 다른 기기가 먼저 수정했으면 별도 사본을 만든다.
  async function upload(row, snapshot, account) {
    if (!account || account !== cloud.user()) throw Error('account');
    const previous = row.target;
    let id, conflict = false;
    try { id = await cloud.write(row, snapshot, previous, account); }
    catch (err) { if (err.code !== 409) throw err; }
    if (!id) {
      // 응답만 유실된 경우 이미 저장된 같은 버전인지 먼저 확인한다.
      const existing = (await cloud.list(account)).find(r => r.revision === row.revision);
      if (existing) id = existing.id;
      else {
        conflict = true;
        id = await cloud.write({ ...row, id: uuid() }, snapshot, null, account);
      }
    }
    if (!id) throw Error('sync');
    // 네트워크 요청 중에 다른 탭에서 바꾼 로컬 자료는 지우지 않는다.
    await accessDraft(row, true).catch(() => {});
    return { ...row, id, remote: true, target: null, pending: '', conflict };
  }

  async function save(copy, archive = false) {
    const state = getState();
    if (!hasContent(state)) return message('환자 정보나 검사 내용을 먼저 입력해 주세요.');
    const snapshot = structuredClone(state);
    const previous = copy ? null : active;
    let source = activeRow;
    if (!snapshot.sample) await cloud.ensureConnection();
    // 새로고침 직후 첫 목록을 읽는 도중에도 새 초안으로 잘못 저장하지 않는다.
    if (previous?.remote && !source && cloud.user()) {
      await refresh();
      source = rows.find(r => r.remote && r.id === previous.id && r.revision === previous.revision);
    }
    const account = snapshot.sample ? '' : cloud.user();
    const row = { ...summary(snapshot), id: uuid(), revision: uuid(), at: Date.now(),
      sample: !!snapshot.sample, pending: account, done: false, sent: false, sentAt: 0 };
    if (previous?.remote && matches(source, previous, row)) {
      row.target = { id: previous.id, revision: previous.revision };
    }
    // 이미 완료·발송 완료로 표시한 보고서를 이어서 저장할 때는 그 상태를 유지한다.
    if (previous && source && matches(source, previous, row) && draftIsDone(source)) {
      row.done = true;
      if (draftIsSent(source)) { row.sent = true; row.sentAt = source.sentAt || 0; }
    }
    // 로그인 중에도 전송에 앞서 기기에 보관해 두어 네트워크 장애나 탭 종료에 대비한다.
    let saved = null, failed = '';
    try { saved = await putDraft(snapshot, previous?.remote ? null : previous, row); }
    catch (err) { if (!account) throw err; }
    if (account && account === cloud.user()) {
      try { saved = await upload(row, snapshot, account); }
      catch (err) {
        if (!saved) throw err;
        failed = cloud.error(err);
      }
    }
    if (!saved) throw Error('unsaved');
    if (getState() === state) select(saved);
    if (dialog.open) search.value = '';
    await refresh();
    if (getState() !== state) return;
    const what = archive ? 'HTML 저장 · 재진 기록' : '임시저장';
    if (failed && activeRow?.remote && activeRow.revision === row.revision) {
      saved = activeRow;
      failed = '';
    }
    if (failed) return message(what + '은 이 기기에만 보관했습니다. ' + failed);
    if (saved.remote) {
      const changed = saved.conflict || (previous?.remote && previous.id !== saved.id);
      message(what + (changed ? ' · 원본을 유지하고 클라우드에 새 사본을 저장했습니다.' : ' · ☁️ 클라우드에 저장했습니다'));
    } else {
      message(what + (snapshot.sample ? ' · 예시는 이 기기에만 보관됩니다.' :
        ' · 이 기기에만 보관했습니다. 연결 후 임시저장을 다시 누르면 병원에 공유됩니다.'));
      // 임시저장(버튼·Ctrl+S)을 미연결 상태에서 눌렀으면, 기기에 먼저 저장한 뒤 바로 로그인/연동 창을 띄운다.
      if (!copy && !archive && !snapshot.sample) {
        cloud.open('이 기기에 저장했어요. 연결 후 임시저장을 다시 누르면 이 보고서와 사진이 병원에 공유됩니다.');
      }
    }
  }

  async function archiveExport() {
    if (getState().sample || !keepHistory.checked) return;
    if (busy) return message('HTML 저장과 별도로 재진 기록은 임시저장 버튼을 눌러 보관해 주세요.');
    await guard(async () => {
      try { await save(false, true); }
      catch { message('HTML을 내려받았지만 재진 기록은 보관하지 못했습니다. 편집 파일(JSON)을 저장해 주세요.'); }
    });
  }

  async function handle(row, action) {
    const title = `${label(row)}\n검사일 ${row.date || '미정'} · ${new Date(row.at).toLocaleString('ko-KR')} 저장`;
    const account = cloud.user();
    const scope = row.remote ? '클라우드에 저장된 공유 기록' : '이 기기의 임시저장본';
    if (action === 'delete' && !confirm(`${title}\n\n${scope}을 삭제할까요? ${row.remote ? '다른 PC의 클라우드 목록에서도 사라집니다. ' : ''}삭제 후에는 복구할 수 없습니다.`)) return;
    const flagAction = action === 'done' || action === 'undone' || action === 'sent' || action === 'unsent';
    // 완료 → 발송 완료 → 발송 취소 → 완료 취소. 발송 상태는 완료된 보고서에만 붙는다.
    if ((action === 'sent' || action === 'unsent') && !draftIsDone(row)) return;
    const now = Date.now();
    const flagState = action === 'done' ? { done: true, sent: false, sentAt: 0 }
      : action === 'undone' ? { done: false, sent: false, sentAt: 0 }
      : action === 'sent' ? { done: true, sent: true, sentAt: now }
      : flagAction ? { done: true, sent: false, sentAt: 0 } : null;
    // 클라우드 행은 서버 왕복(GET payload → PATCH)을 기다리지 않고 누른 순간 화면에 먼저 반영한다(실패하면 되돌림).
    let optimistic = null;
    if (flagAction && row.remote && account) {
      optimistic = { done: row.done, sent: row.sent, sentAt: row.sentAt };
      Object.assign(row, flagState);
      render();
    }
    const restore = () => { if (optimistic) { Object.assign(row, optimistic); optimistic = null; if (dialog.open) render(); } };
    let payload = null;
    // 이 기기 행의 완료·발송 표시는 본문(payload)을 읽지 않고 색인 행만 바꿔 빠르게 처리한다.
    if (!(flagAction && !row.remote)) {
      try { payload = await (row.remote ? cloud.access : accessDraft)(row, action === 'delete'); }
      catch (err) { restore(); if (row.remote) return message(cloud.error(err)); throw err; }
      if (!payload) {
        restore();
        await refresh();
        return message('다른 창에서 변경되었거나 삭제된 항목입니다. 새 목록을 확인하세요.');
      }
    }
    if (action === 'delete') {
      if (active?.id === row.id) select(null);
      await refresh();
      message('임시저장본을 삭제했습니다. 현재 편집 화면은 유지됩니다.');
    } else if (flagAction) {
      const state = flagState;
      const stateMsg = action === 'done' ? '✅ 완료로 표시했습니다'
        : action === 'undone' ? '완료 표시를 취소했습니다'
        : action === 'sent' ? '📨 발송 완료로 표시했습니다' : '📨 발송 완료를 취소했습니다';
      const failMsg = action === 'sent' || action === 'unsent' ? '발송 상태를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' : '완료 표시를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.';
      if (!row.remote) {
        const next = await markLocalState(row, state);
        if (!next) { await refresh(); return message('다른 창에서 변경되었거나 삭제된 항목입니다. 새 목록을 확인하세요.'); }
        await refresh();
        message(`${stateMsg} · ${label(row)}`);
      } else {
        const acct = cloud.user();
        if (!acct) { restore(); return message(cloud.error({ code: 401 })); }
        const nextRevision = uuid();
        let written;
        try {
          written = await cloud.write({ ...row, revision: nextRevision, ...state }, payload, { id: row.id, revision: row.revision }, acct);
        } catch (err) { restore(); return message(cloud.error(err)); }
        if (!written) { restore(); return message(failMsg); }
        if (active?.id === row.id && active.revision === row.revision) select({ id: row.id, revision: nextRevision, remote: true });
        await refresh();
        message(`${stateMsg} · ${label(row)} — 다른 기기에도 반영됩니다`);
      }
    } else if (action === 'sync' && !row.remote) {
      if (payload.sample) return message('예시는 클라우드에 저장하지 않습니다.');
      if (!account) { requested = row; return cloud.open(); }
      if (!confirm(title + '\n\n사진을 포함한 이 기기 기록을 클라우드에 올릴까요?')) return;
      let linked;
      try { linked = await upload(row, payload, account); }
      catch (err) { return message(cloud.error(err)); }
      if (active?.id === row.id && active.revision === row.revision) select(linked);
      await refresh();
      message(linked.conflict ? '원본을 유지하고 클라우드에 사본을 저장했습니다.' : '☁️ 클라우드에 저장했습니다');
    } else if (action === 'export') {
      download(row, payload);
      message('다른 기기에서 JSON 불러오기로 열 수 있습니다.');
    } else if (action === 'followup' && dialog.open) {
      // 같은 원본에서 이어 쓴 회차가 있으면 이전 기록으로 잘못 돌아가지 않게 알린다.
      const newer = rows.find(item => item.date > row.date && item.chartNo === row.chartNo &&
        item.species === row.species && item.name === row.name && item.visitIds.includes(row.visitIds.at(-1)));
      if (newer && !confirm(`이후 검사 기록(${newer.date})이 있습니다.\n이후 검사를 제외하고 ${row.date} 기록에서 새로 시작할까요?`)) return;
      if (!onFollowUp(payload, title, message)) return;
      select(null);
      dialog.close();
      document.querySelector('#visitPanel').scrollIntoView({ block: 'start' });
      toast('재진 회차를 열었습니다. 오늘 체중과 검사 결과를 입력해 주세요.');
    } else if (action === 'load' && dialog.open) {
      if (hasContent(getState()) && !confirm(`${title}\n\n이 보고서를 불러올까요? 현재 화면에서 따로 임시저장하지 않은 변경 사항은 사라집니다.`)) return;
      if (onLoad(payload) === false) return;
      select(row);
      dialog.close();
      window.scrollTo(0, 0);
      toast(`${row.name || '임시저장본'} · 불러왔습니다.`);
    }
  }

  saveBtn.addEventListener('click', () => guard(() => save(false)));
  function openList(query = '') {
    note.textContent = help;
    search.value = query;
    filter = 'all';
    seedCache();               /* 캐시된 경량 메타로 즉시 그린다 — 빈 화면 깜빡임 없음 */
    render();
    dialog.showModal();
    if (busy) refresh(); else reconnect();   /* 최신 목록은 뒤에서 조용히 맞춘다 */
    search.focus();
  }
  listBtn.addEventListener('click', () => openList());
  chartHistory.addEventListener('click', () => openList(clean(getState().patient.chartNo)));
  search.addEventListener('input', render);
  dialog.addEventListener('click', event => {
    const fbtn = event.target.closest('.draft-filter');
    if (fbtn) { filter = fbtn.dataset.filter || 'all'; render(); return; }
    const btn = event.target.closest('button[data-act]');
    if (!btn) return;
    const action = btn.dataset.act;
    if (action === 'close') return dialog.close();
    if (action === 'connect') return cloud.user() ? reconnect() : cloud.open();
    if (action === 'copy') return guard(() => save(true));
    const node = btn.closest('.draft-row');
    const row = rows.find(item => item.id === node?.dataset.draft && !!item.remote === (node.dataset.source === 'cloud'));
    if (row) guard(() => handle(row, action));
  });
  // 연결과 목록 조회만으로 이 기기의 초안이나 사진을 전송하지 않는다.
  // 작성자가 저장을 누른 보고서 또는 목록에서 확인한 한 건만 병원에 공유한다.
  async function reconnect(initial = false) {
    if (busy) { retry = true; return; }
    if (!initial) await cloud.ensureConnection();
    if (busy) { retry = true; return; }
    await refresh();
  }
  window.addEventListener('online', () => reconnect());
  const resume = () => {
    if (!document.hidden && !busy && (dialog.open || !cloud.user() || Date.now() - lastSync > 10000)) reconnect();
  };
  window.addEventListener('focus', resume);
  document.addEventListener('visibilitychange', resume);
  // Only refresh summaries while a visible list is open. Never overwrite the editor.
  let polling = false;
  setInterval(async () => {
    if (polling || busy || document.hidden || !dialog.open || !cloud.user() || Date.now() - lastSync < 4000
        || document.querySelector('#cloudDialog').open) return;
    polling = true;
    try {
      await refresh(true);
    } finally { polling = false; }
  }, 5000);
  cloud.ready.then(async () => {
    seedCache();               /* 새로고침 직후에도 마지막 목록을 바로 보여 준다 */
    if (dialog.open) render();
    await reconnect(true);
    if (new URLSearchParams(location.search).get('connect') === '1' && !cloud.user() && !dialog.open) cloud.open();
  });
  return { reset: () => select(null), archiveExport, suggestHistory };
}
