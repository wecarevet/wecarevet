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

function putDraft(snapshot, active) {
  const next = { ...summary(snapshot), id: uuid(), revision: uuid(), at: Date.now() };
  return transact('readwrite', (index, reports, done, abort) => {
    function write(old) {
      try {
        if (matches(old, active, next)) next.id = old.id;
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
  return ['name', 'chartNo', 'ownerName', 'birth', 'ageText', 'sex', 'breed', 'weight'].some(key => clean(s.patient[key]))
    || s.patient.species === 'cat' || s.images.length || s.visits.length > 1 || s.guide.common?.edited
    || Object.values(s.guide.stages).some(stage => stage?.edited)
    || s.visits.some(v => Object.entries(v).some(([k, value]) =>
      k !== 'id' && k !== 'date' && value && !(k === 'mrGrade' && value === '없음')));
}

function label(row) {
  const species = row.species === 'cat' ? '고양이' : '강아지';
  return [row.name || '이름 미입력', row.chartNo && '#' + row.chartNo, row.breed || species,
    row.birth || row.age, row.owner && '보호자 ' + row.owner].filter(Boolean).join(' · ');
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

export function initDrafts({ getState, onLoad, toast }) {
  const saveBtn = document.querySelector('#btnTempSave');
  const listBtn = document.querySelector('#btnTempList');
  const count = document.querySelector('#tempCount');
  const dialog = document.querySelector('#draftDialog');
  const help = '사진과 작성 내용은 이 브라우저에만 저장됩니다. 다른 기기로 옮기려면 JSON 파일을 받으세요.';
  dialog.setAttribute('aria-labelledby', 'draftTitle');
  dialog.innerHTML = `
    <div class="draft-head"><h2 id="draftTitle">임시저장 목록</h2>
      <button class="abtn sm" type="button" data-act="close">닫기</button></div>
    <p class="draft-note" role="status"></p>
    <input type="search" class="draft-search" autocomplete="off" aria-label="임시저장 검색" placeholder="환자명, 차트번호, 보호자명으로 검색">
    <div class="draft-list"></div>
    <div class="draft-foot"><button class="abtn sm" type="button" data-act="copy">현재 보고서를 새 사본으로 저장</button></div>`;
  const list = dialog.querySelector('.draft-list');
  const note = dialog.querySelector('.draft-note');
  const search = dialog.querySelector('.draft-search');
  let rows = [], active = null, busy = false, unavailable = false;

  // 새로고침 후에도 같은 편집을 이어 간다. 환자 정보는 탭 포인터에 넣지 않는다.
  try {
    const ref = JSON.parse(sessionStorage.getItem(POINTER));
    if (ref?.id && ref.revision) active = { ...ref, reloaded: true };
  } catch { /* 탭 저장소가 차단된 경우 현재 화면에서만 연결한다. */ }

  function select(row) {
    active = row ? { id: row.id, revision: row.revision } : null;
    try {
      if (active) sessionStorage.setItem(POINTER, JSON.stringify(active));
      else sessionStorage.removeItem(POINTER);
    } catch { /* 이 경우에도 임시저장 목록에서 다시 열 수 있다. */ }
  }

  function message(text) {
    if (dialog.open) note.textContent = text;
    else toast(text);
  }

  function render() {
    list.replaceChildren();
    const query = search.value.trim().toLowerCase();
    const current = summary(getState());
    for (const row of rows) {
      const title = label(row);
      if (query && ![title, row.date, row.sex].join(' ').toLowerCase().includes(query)) continue;
      const node = document.createElement('div');
      node.className = 'draft-row';
      node.dataset.draft = row.id;
      node.innerHTML = `
        <div class="draft-info"><strong></strong><small></small><small></small></div>
        <div class="draft-actions">
          <button type="button" class="abtn sm primary" data-act="load">불러오기</button>
          <button type="button" class="abtn sm" data-act="export" title="JSON 파일 내려받기">JSON</button>
          <button type="button" class="abtn sm danger" data-act="delete">삭제</button>
        </div>`;
      node.querySelector('strong').textContent = title;
      const [info, time] = node.querySelectorAll('small');
      info.textContent = `검사일 ${row.date || '미정'} · ${row.visitIds.length}회차 · 사진 ${row.photos}장`;
      const selected = matches(row, active, current);
      node.classList.toggle('is-active', !!selected);
      time.textContent = (selected ? '편집 중 · ' : '') + new Date(row.at).toLocaleString('ko-KR') + ' 저장';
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

  async function refresh() {
    try {
      rows = await transact('readonly', (index, _, done) => {
        const req = index.getAll();
        req.onsuccess = () => done(req.result);
      });
      rows.sort((a, b) => b.at - a.at);
      count.textContent = String(rows.length);
      unavailable = false;
    } catch {
      unavailable = true;
      rows = [];
      count.textContent = '–';
    }
    if (dialog.open) render();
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
    }
  }

  async function save(copy) {
    const state = getState();
    if (!hasContent(state)) return message('환자 정보나 검사 내용을 먼저 입력해 주세요.');
    const previous = copy ? null : active;
    const row = await putDraft(structuredClone(state), previous);
    if (getState() === state) select(row);
    const verb = previous?.id === row.id ? '임시저장본을 갱신했습니다.' :
      copy || previous ? '새 사본을 저장했습니다.' : '임시저장했습니다.';
    if (dialog.open) search.value = '';
    await refresh();
    message(`${row.name || '이름 미입력'} · ${verb}`);
  }

  async function handle(row, action) {
    const title = `${label(row)}\n검사일 ${row.date || '미정'} · ${new Date(row.at).toLocaleString('ko-KR')} 저장`;
    if (action === 'delete' && !confirm(`${title}\n\n이 임시저장본을 삭제할까요? 삭제 후에는 복구할 수 없습니다.`)) return;
    const payload = await accessDraft(row, action === 'delete');
    if (!payload) {
      await refresh();
      return message('다른 창에서 변경되었거나 삭제된 항목입니다. 새 목록을 확인하세요.');
    }
    if (action === 'delete') {
      if (active?.id === row.id) select(null);
      await refresh();
      message('임시저장본을 삭제했습니다. 현재 편집 화면은 유지됩니다.');
    } else if (action === 'export') {
      download(row, payload);
      message('다른 기기에서 JSON 불러오기로 열 수 있습니다.');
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
  listBtn.addEventListener('click', () => {
    note.textContent = help;
    search.value = '';
    list.replaceChildren();
    dialog.showModal();
    refresh();
  });
  search.addEventListener('input', render);
  dialog.addEventListener('click', event => {
    const btn = event.target.closest('button[data-act]');
    if (!btn) return;
    const action = btn.dataset.act;
    if (action === 'close') return dialog.close();
    if (action === 'copy') return guard(() => save(true));
    const row = rows.find(item => item.id === btn.closest('.draft-row')?.dataset.draft);
    if (row) guard(() => handle(row, action));
  });
  window.addEventListener('focus', refresh);
  refresh();
  return { reset: () => select(null) };
}
