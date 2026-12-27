import { ageFromBirth } from './core.js?v=20261227-1';
import { hospitalCloud } from './cloud.js?v=20261227-sync4';

// 임시저장 목록은 현재 편집본의 자동저장과 독립적이다.
// 목록을 열 때 초음파 사진까지 모두 읽지 않도록 색인과 본문을 같은 트랜잭션에 저장한다.
const DB = 'wecare-heart-drafts';
const POINTER = 'wecare-heart-draft-active-v1';
const clean = value => String(value ?? '').trim();
const uuid = () => crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-');
let dbPromise;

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
    visitIds: s.visits.map(v => v.id), photos: s.images.length,
  };
}

// 동명이거나 같은 날의 검사라는 이유로 다른 초안을 합치지 않는다.
// 이 탭에서 저장하거나 연 초안만 갱신하며, 다른 탭에서 이미 수정했다면 사본으로 보존한다.
function matches(row, active, next) {
  return row && row.id === active?.id && row.revision === active.revision
    && row.date === next.date && row.visitIds.some(id => id && next.visitIds.includes(id))
    // 용량 부족 등으로 사진이 누락된 자동저장본으로 원본을 덮지 않는다.
    && !(active.reloaded && row.photos > next.photos)
    && ['name', 'chartNo', 'owner', 'birth', 'sex', 'species', 'breed']
      .every(key => !row[key] || row[key] === next[key]);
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
    <div class="draft-list"></div>
    <div class="draft-foot"><button class="abtn sm" type="button" data-act="copy">현재 보고서를 새 사본으로 저장</button></div>`;
  const list = dialog.querySelector('.draft-list');
  const note = dialog.querySelector('.draft-note');
  const search = dialog.querySelector('.draft-search');
  let rows = [], active = null, activeRow = null, busy = false, unavailable = false;
  let generation = 0, lastSync = 0, retry = false, requested = null;
  // 지금 올리는 중인 초안 revision — 로그인 직후·목록 열기·저장이 겹쳐도 같은 초안을 두 번 올리지 않는다.
  const uploading = new Set();
  const cloud = hospitalCloud(async signedIn => {
    rows = [];
    generation++;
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

  function render() {
    list.replaceChildren();
    const query = search.value.trim().toLowerCase();
    const current = summary(getState());
    const exact = query ? rows.filter(row => clean(row.chartNo).toLowerCase() === query) : [];
    const filtered = exact.length ? exact.sort((a, b) => b.date.localeCompare(a.date)) : rows;
    for (const row of filtered) {
      const title = label(row);
      if (query && ![title, row.date, row.sex].join(' ').toLowerCase().includes(query)) continue;
      const node = document.createElement('div');
      node.className = 'draft-row';
      node.dataset.draft = row.id;
      node.dataset.source = row.remote ? 'cloud' : 'local';
      node.innerHTML = `
        <div class="draft-info"><strong></strong><small></small><small></small></div>
        <div class="draft-actions">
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
      list.append(node);
    }
    if (!list.childElementCount) {
      const empty = document.createElement('p');
      empty.className = 'draft-empty';
      empty.textContent = unavailable ? '저장소를 열 수 없습니다. 브라우저의 사이트 데이터 설정을 확인하세요.'
        : rows.length ? '검색 결과가 없습니다.' : '아직 임시저장한 심장 보고서가 없습니다.';
      list.append(empty);
    }
  }

  async function localList() {
    return transact('readonly', (index, _, done) => {
      const req = index.getAll();
      req.onsuccess = () => done(req.result);
    });
  }
  async function refresh(background = false) {
    const seq = ++generation;
    const account = cloud.user();
    const connect = dialog.querySelector('[data-act=connect]');
    const [local, remote] = await Promise.allSettled([localList(), account ? cloud.list() : []]);
    if (seq !== generation || account !== cloud.user()) return;
    lastSync = Date.now();
    const synced = remote.value || [];
    const next = [...synced, ...(local.value || []).filter(r => !synced.some(s => s.revision === r.revision))];
    next.sort((a, b) => b.at - a.at);
    const changed = rows.length !== next.length || next.some((r, i) =>
      r.id !== rows[i].id || r.revision !== rows[i].revision || !!r.remote !== !!rows[i].remote);
    rows = next;
    unavailable = local.status === 'rejected' && (!account || remote.status === 'rejected');
    count.textContent = unavailable ? '–' : String(rows.length);
    if (active?.remote && !activeRow) {
      activeRow = synced.find(r => r.id === active.id && r.revision === active.revision);
    }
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
        : '지금은 이 기기의 기록만 보입니다. 클라우드 연결 후 다른 기기에서 불러올 수 있습니다.');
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
    if (!snapshot.sample) await cloud.ensureConnection();
    const account = snapshot.sample ? '' : cloud.user();
    const row = { ...summary(snapshot), id: uuid(), revision: uuid(), at: Date.now(),
      sample: !!snapshot.sample, pending: account };
    if (previous?.remote && matches(activeRow, previous, row)) {
      row.target = { id: previous.id, revision: previous.revision };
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
    if (failed) return message(what + '은 이 기기에만 보관했습니다. ' + failed);
    if (saved.remote) {
      const changed = saved.conflict || (previous?.remote && previous.id !== saved.id);
      message(what + (changed ? ' · 원본을 유지하고 클라우드에 새 사본을 저장했습니다.' : ' · ☁️ 클라우드에 저장했습니다'));
    } else {
      message(what + (snapshot.sample ? ' · 예시는 이 기기에만 보관됩니다.' :
        ' · 이 기기에만 보관했습니다. 다른 기기에서 보려면 클라우드 연결을 눌러 주세요.'));
      // 임시저장(버튼·Ctrl+S)을 미연결 상태에서 눌렀으면, 기기에 먼저 저장한 뒤 바로 로그인/연동 창을 띄운다.
      // 직원 계정으로 로그인하면(또는 한 번 승인하면) 방금 저장한 초안이 자동으로 클라우드에 올라간다.
      if (!copy && !archive && !snapshot.sample) {
        cloud.open('이 기기에 저장했어요 · 한 번만 로그인하면 PC·폰 저장 목록에 바로 올라가요');
      }
    }
    // 저장한 뒤에는 기기에만 남아 있는 다른 초안도 함께 점검한다(busy 중이면 guard 의 retry 로 이어진다).
    if (!copy && !archive && !snapshot.sample) reconnect();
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
    let payload;
    try { payload = await (row.remote ? cloud.access : accessDraft)(row, action === 'delete'); }
    catch (err) { if (row.remote) return message(cloud.error(err)); throw err; }
    if (!payload) {
      await refresh();
      return message('다른 창에서 변경되었거나 삭제된 항목입니다. 새 목록을 확인하세요.');
    }
    if (action === 'delete') {
      if (active?.id === row.id) select(null);
      await refresh();
      message('임시저장본을 삭제했습니다. 현재 편집 화면은 유지됩니다.');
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
    list.replaceChildren();
    dialog.showModal();
    if (busy) refresh(); else reconnect();
    search.focus();
  }
  listBtn.addEventListener('click', () => openList());
  chartHistory.addEventListener('click', () => openList(clean(getState().patient.chartNo)));
  search.addEventListener('input', render);
  dialog.addEventListener('click', event => {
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
  // 직원 계정으로 로그인해 있으면 병원에 아직 없는 기기 전용 초안을 자동으로 올린다.
  // 예시(sample)는 절대 올리지 않고, 이미 올라간 revision·지금 올리는 중인 초안은 건너뛴다.
  // upload()가 서버 저장을 확인하기 전에는 기기 사본을 지우지 않는다(충돌 시 새 사본 보존).
  async function pushLocalOnly(account) {
    const pending = rows.filter(r => !r.remote && !r.sample && !uploading.has(r.revision));
    let done = 0;
    for (const row of pending) {
      if (account !== cloud.user()) break;
      uploading.add(row.revision);
      try {
        const payload = await accessDraft(row);
        if (!payload || payload.sample || account !== cloud.user()) continue;
        const linked = await upload(row, payload, account);
        done++;
        if (active?.id === row.id && active.revision === row.revision) select(linked);
      } catch { break; }
      finally { uploading.delete(row.revision); }
    }
    return done;
  }
  // 로그인 중이면 목록을 맞추고, 기기에만 있던 초안(예시 제외)을 자동으로 올린 뒤 다시 맞춘다.
  // 로그인 직후·목록 열기·저장·온라인·창 복귀 때 부른다.
  // 단 기기 승인 계정(heart-device-...)은 머지된 기기 승인 동작을 지킨다 — 승인 전에 이 기기에만
  // 저장해 둔 초안은 자동으로 올리지 않고 목록의 '클라우드에 저장'을 눌러야 올라간다.
  async function reconnect(initial = false) {
    if (busy) { retry = true; return; }
    if (!initial) await cloud.ensureConnection();
    if (busy) { retry = true; return; }
    const account = cloud.user();
    if (!account) return refresh();
    if (account.startsWith('heart-device-')) {
      // 기기 승인 계정: 저장 중 실패해 pending 이 남은 같은 계정의 전송만 재시도한다.
      const pending = (await localList().catch(() => [])).filter(r => r.pending === account);
      if (busy) { retry = true; return; }
      if (!pending.length) return refresh();
      await guard(async () => {
        for (const row of pending) {
          if (account !== cloud.user()) break;
          const payload = await accessDraft(row);
          if (!payload || payload.sample || account !== cloud.user()) continue;
          try {
            const linked = await upload(row, payload, account);
            if (active?.id === row.id && active.revision === row.revision) select(linked);
          } catch { break; }
        }
        await refresh();
      });
      return;
    }
    await guard(async () => {
      // 1) 원격 + 기기 목록을 맞춘다. rows 에는 아직 병원에 없는 기기 전용 초안(!remote)이 함께 들어 있다.
      await refresh();
      if (account !== cloud.user()) return;
      // 2) 기기에만 있던 초안(예시 제외)을 자동으로 올린다.
      const done = await pushLocalOnly(account);
      if (done) {
        await refresh();
        const text = `기기 보관 ${done}건을 클라우드에 올렸습니다`;
        toast('☁️ ' + text);
        if (dialog.open) { note.textContent = text + ' · ' + help; note.dataset.info = note.textContent; }
      }
    });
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
    await reconnect(true);
    if (new URLSearchParams(location.search).get('connect') === '1' && !cloud.user() && !dialog.open) cloud.open();
  });
  return { reset: () => select(null), archiveExport, suggestHistory };
}
