// 직원 세션은 기존 is_staff()와 RLS를 사용한다. 기기 승인은 심장보고서 전용 API에서 매번 확인한다.
const BASE = 'https://jalkyairkabcnkovpgrb.supabase.co';
const PUBLIC_KEY = 'sb_publishable_00zqXFG2mlFW2sJJBhDxuA_s0l_BQLN';
// 건강검진 작성기(checkup.html)와 함께 쓰는 공용 로그인 칸. 어느 쪽에서 직원 로그인을 해도 여기에 세션을 둔다.
const SHARED = 'wecare-checkup-cloud-v1';
// 예전 심장보고서 단독 로그인 칸. 새 직원 로그인은 SHARED 에 쓰지만, 이미 OWN 에 로그인해 둔 기기는 계속 읽는다.
// OWN === 'off' 는 '이 기기에서 심장보고서 연동만 끄기' 표시 — 공용 세션이 있어도 심장보고서는 쓰지 않는다.
const OWN = 'wecare-heart-cloud-v1';
const DEVICE = 'wecare-heart-device-v1';
const MANAGER = 'https://wecare-intelligence.vercel.app';
// 두 페이지(검진서·심장보고서)가 같은 토큰을 동시에 갱신하지 않도록 함께 쓰는 Web Locks 이름
const AUTH_LOCK = 'wecare-cloud-auth-v1';
const TABLE = '/rest/v1/heart_report_drafts?';
const validId = id => typeof id === 'string' && /^[0-9a-f-]{12,64}$/.test(id);
const filter = row => {
  if (!validId(row.id) || !validId(row.revision)) throw Error('invalid-record');
  return 'id=eq.' + row.id + '&revision=eq.' + row.revision;
};
const normUrl = url => String(url || '').trim().replace(/\/+$/, '');

// 저장된 로그인 칸 하나를 해석한다. 공용 칸(SHARED)은 건강검진 작성기가 쓰는 anonKey 도 있어야 한다.
function stored(raw, requireUser, needKey) {
  try {
    if (!raw || raw === 'off') return null;
    const value = JSON.parse(raw);
    const session = value?.session;
    if (normUrl(value?.url) !== BASE || !session?.access_token) return null;
    if (requireUser && !session.user?.id) return null;
    if (needKey && !value.anonKey) return null;
    return { value, session };
  } catch { return null; }
}

// 로그인 칸 우선순위: 심장보고서 단독 칸(OWN)에 이미 로그인해 둔 기기는 그 세션을 쓰고,
// 없으면 건강검진 작성기에서 로그인한 공용 칸(SHARED)을 그대로 이어 쓴다. OWN === 'off' 는 심장보고서만 끈다.
function config(requireUser = true) {
  try {
    const own = localStorage.getItem(OWN);
    if (own === 'off') return null;
    const ownSaved = stored(own, requireUser, false);
    if (ownSaved) return { key: OWN, value: ownSaved.value, session: ownSaved.session };
    const shared = stored(localStorage.getItem(SHARED), requireUser, true);
    if (shared) return { key: SHARED, value: shared.value, session: shared.session };
  } catch {}
  return null;
}
function fail(code) { throw Object.assign(Error('cloud'), { code }); }
async function request(path, { method = 'GET', body } = {}, token) {
  const headers = { apikey: PUBLIC_KEY };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';
  if (path.startsWith(TABLE) && method !== 'GET') headers.Prefer = 'return=representation';
  const res = await fetch(BASE + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) fail(res.status);
  return res.json();
}
async function getToken(grant, params) {
  const session = await request('/auth/v1/token?grant_type=' + grant, { method: 'POST', body: params });
  if (!session.access_token || !session.user?.id) fail(401);
  session.expires_at ||= Date.now() / 1000 + Number(session.expires_in || 3600);
  return session;
}
async function staff(token) {
  if (await request('/rest/v1/rpc/is_staff', { method: 'POST', body: {} }, token) !== true) fail(403);
}
async function renew(previous) {
  async function run() {
    const cfg = config();
    if (!cfg || cfg.session.user.id !== previous.user.id) fail(401);
    // 다른 탭(건강검진 작성기 포함)이 먼저 새 토큰으로 바꿔 두었으면 그것을 그대로 쓴다.
    if (cfg.session.access_token !== previous.access_token) return cfg.session;
    if (!previous.refresh_token) fail(401);
    const session = await getToken('refresh_token', { refresh_token: previous.refresh_token });
    if (session.user.id !== previous.user.id) fail(401);
    const now = config();
    if (!now || now.session.user.id !== previous.user.id) fail(401);
    if (now.session.access_token !== previous.access_token) return now.session;
    // 세션이 들어 있는 칸(OWN 또는 SHARED)에 그대로 쓴다. 공용 칸이면 작성기가 쓰는 모양(url·anonKey·session)을 지킨다.
    const value = now.key === SHARED ? { ...now.value, url: BASE, anonKey: PUBLIC_KEY, session }
      : { ...now.value, session };
    localStorage.setItem(now.key, JSON.stringify(value));
    return session;
  }
  return navigator.locks ? navigator.locks.request(AUTH_LOCK, run) : run();
}

// The private key never appears in a link, message, account ID or approval screen.
// A public fingerprint identifies only this browser. The server checks each operation.
const hex = bytes => Array.from(bytes, x => x.toString(16).padStart(2, '0')).join('');
function storedKey() {
  try {
    const key = localStorage.getItem(DEVICE);
    return /^[0-9a-f]{64}$/.test(key) ? key : '';
  } catch { return ''; }
}
function disabled() {
  try { return localStorage.getItem(OWN) === 'off'; } catch { return true; }
}
async function deviceInfo(create) {
  let key = storedKey();
  if (!key && create) {
    localStorage.setItem(DEVICE, hex(crypto.getRandomValues(new Uint8Array(32))));
    key = storedKey();
  }
  if (!key) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const code = hex(new Uint8Array(digest)).slice(0, 32);
  return { key, code, id: 'heart-device-' + code };
}
async function deviceCall(d, action, data = {}) {
  const res = await fetch(MANAGER + '/api/auth/heart-device', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + d.key },
    body: JSON.stringify({ action, data }), cache: 'no-store', redirect: 'error',
    credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(action === 'status' ? 6000 : 20000),
  });
  if (!res.ok) fail(res.status);
  const rows = await res.json();
  if (!Array.isArray(rows)) fail(500);
  return rows;
}

// Older checkup imports may omit user.id. Resolve identity with the Auth server,
// never from a locally decoded token. Do not replace another tab's newer session.
async function restoreCheckup() {
  const cfg = config(false);
  if (!cfg || cfg.session.user?.id) return;
  const restore = async () => {
    const current = () => {
      const c = config(false);
      return c?.key === cfg.key && c.session.access_token === cfg.session.access_token;
    };
    if (!current()) return;
    let session = cfg.session;
    try {
      const u = await request('/auth/v1/user', {}, session.access_token);
      if (!u?.id) fail(401);
      session = { ...session, user: { id: u.id } };
    } catch (err) {
      if (![401,403].includes(err?.code) || !session.refresh_token || !current()) throw err;
      session = await getToken('refresh_token', { refresh_token: session.refresh_token });
    }
    await staff(session.access_token);
    if (current()) localStorage.setItem(cfg.key, JSON.stringify({ ...cfg.value, session }));
  };
  await (navigator.locks ? navigator.locks.request(AUTH_LOCK, restore) : restore());
}

export function hospitalCloud(onChange) {
  const badge = document.querySelector('#cloudBadge');
  const modal = document.querySelector('#cloudDialog');
  const form = modal.querySelector('form');
  const note = modal.querySelector('p');
  const off = modal.querySelector('[data-stop]');
  const reuse = modal.querySelector('[data-reuse]');
  const panel = modal.querySelector('[data-device]');
  const manual = modal.querySelector('[data-staff]');
  const approve = modal.querySelector('[data-approve]');
  const copy = modal.querySelector('[data-copy]');
  const check = modal.querySelector('[data-check]');
  const code = modal.querySelector('[data-code]');
  let device = null, candidate = null, popup = null, timer = 0, checking = null;
  let status = '', authorized = '', attempt = 0, generation = 0;
  const activeDevice = () => device && !disabled() && device.key === storedKey() ? device : null;
  const user = () => activeDevice()?.id || config()?.session.user?.id || '';
  function paint(text = '') {
    status = text;
    badge.textContent = text || (user() ? '☁️ 클라우드 확인 중' : '☁️ 클라우드');
    badge.dataset.ok = String(text === '☁️ 클라우드 연결됨');
    badge.title = user() ? '기기 클라우드 연결 상태 확인' : '병원 기기로 한 번 승인하면 자동으로 연결됩니다.';
  }
  function error(err) {
    const auth = [400, 401, 403].includes(err?.code);
    paint(auth ? '기기 승인 확인' : '연결 확인 필요');
    return auth ? '☁️ 클라우드 연결에서 기기 승인을 확인해 주세요.'
      : '☁️ 클라우드에 연결하지 못했습니다. 연결 후 다시 시도해 주세요.';
  }
  function changed() {
    authorized = '';
    paint();
    modal.close();
    onChange(true);
  }
  async function checkApproval(manualCheck = false) {
    const d = candidate, seq = attempt;
    if (!d || !modal.open || d.key !== storedKey()) return;
    // A click during the background poll must still show the outcome.
    if (checking?.key !== d.key) checking = { key: d.key, result: deviceCall(d, 'status') };
    const probe = checking;
    try {
      const answer = await probe.result;
      if (!answer[0]?.ok) fail(403);
      if (!modal.open || seq !== attempt || d.key !== storedKey()) return;
      if (disabled() && !manualCheck && !popup) return;
      if (disabled()) localStorage.removeItem(OWN);
      generation++;
      device = d;
      changed();
    } catch (err) {
      if (seq === attempt && modal.open && manualCheck) note.textContent = err.code === 403
        ? '아직 승인되지 않았습니다. 원장 화면에서 기기 코드를 확인해 주세요.'
        : '승인을 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.';
    } finally { if (checking === probe) checking = null; }
  }
  async function open(message = '') {
    const cfg = config(), d = activeDevice(), seq = ++attempt;
    const linked = !!user() && (status === '☁️ 클라우드 연결됨' || status.startsWith('☁️ 클라우드 대기'));
    form.reset();
    form.querySelector('button').disabled = false;
    manual.open = false;
    manual.hidden = panel.hidden = linked;
    approve.disabled = copy.disabled = check.disabled = true;
    code.textContent = '';
    candidate = null;
    copy.textContent = '코드 복사';
    check.textContent = disabled() ? '이 기기 다시 연결' : '승인 상태 확인';
    note.textContent = linked
      ? (d ? '☁️ 클라우드 연결됨 · ' + d.code.slice(0,8) + '…' + d.code.slice(-8)
           : cfg?.key === SHARED ? '건강검진 계정으로 연결됐습니다.' : '직원 계정으로 연결됐습니다.')
      : (message || '심장보고서 전용 기기 승인이 필요합니다.');
    if (linked && status.startsWith('☁️ 클라우드 대기')) {
      note.textContent = status + ' · 아직 클라우드에 저장되지 않은 기록이 있습니다. 저장 목록에서 저장 재시도를 눌러 주세요.';
    }
    off.hidden = !cfg && !d;
    reuse.hidden = true;
    try { reuse.hidden = !(localStorage.getItem(OWN) && localStorage.getItem(SHARED)); } catch {}
    modal.showModal();
    clearInterval(timer);
    if (linked) return;
    try {
      const info = await deviceInfo(true);
      if (!info || info.key !== storedKey()) fail(400);
      if (!modal.open || seq !== attempt) return;
      candidate = info;
      code.textContent = info.code;
      approve.disabled = copy.disabled = check.disabled = false;
      const end = Date.now() + 5 * 60 * 1000;
      timer = setInterval(() => {
        if (!modal.open || Date.now() > end) return clearInterval(timer);
        if (!document.hidden && (!disabled() || popup)) checkApproval();
      }, 4000);
    } catch {
      if (seq === attempt) note.textContent = '기기 등록을 위해 브라우저에서 사이트 데이터 저장을 허용해 주세요.';
    }
  }
  badge.onclick = open;
  modal.querySelector('[data-close]').onclick = () => modal.close();
  off.onclick = () => {
    generation++;
    device = null;
    localStorage.setItem(OWN, 'off');
    localStorage.removeItem(DEVICE);
    changed();
  };
  reuse.onclick = () => {
    generation++;
    device = null;
    localStorage.removeItem(OWN);
    restoreCheckup().catch(() => {}).finally(changed);
  };
  approve.onclick = () => {
    if (!candidate) return;
    popup = window.open(MANAGER + '/owner/heart-devices', '_blank', 'popup,width=540,height=770');
    if (!popup) note.textContent = '기기 승인 창이 차단되었습니다. 팝업을 허용하거나 코드를 복사해 주세요.';
  };
  window.addEventListener('message', e => {
    if (!modal.open || !candidate || !popup || e.origin !== MANAGER || e.source !== popup) return;
    if (e.data?.type === 'wecare-heart-ready') {
      popup.postMessage({ type: 'wecare-heart-device', code: candidate.code }, MANAGER);
    } else if (e.data?.type === 'wecare-heart-approved' && e.data.code === candidate.code) {
      checkApproval(true);
    }
  });
  copy.onclick = async () => {
    if (!candidate) return;
    try { await navigator.clipboard.writeText(candidate.code); copy.textContent = '복사됨'; }
    catch { window.getSelection()?.selectAllChildren(code); note.textContent = '선택된 코드를 복사해 주세요.'; }
  };
  check.onclick = () => checkApproval(true);
  modal.onclose = () => {
    if (!modal.open) {
      clearInterval(timer);
      candidate = popup = null;
      attempt++;
      form.reset();
    }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    const id = ++attempt;
    const button = form.querySelector('button');
    button.disabled = true;
    note.textContent = '직원 계정을 확인하고 있습니다.';
    try {
      const session = await getToken('password', { email: form.querySelector('[type=email]').value.trim(),
        password: form.querySelector('[type=password]').value });
      await staff(session.access_token);
      if (!modal.open || attempt !== id) return;
      generation++;
      device = null;
      // 심장보고서에서 직원 로그인을 해도 건강검진 작성기와 같은 공용 칸(SHARED)에 저장하고,
      // 예전 단독 칸(OWN)·'off' 표시와 임시 기기 키(DEVICE)는 지운다.
      localStorage.setItem(SHARED, JSON.stringify({ url: BASE, anonKey: PUBLIC_KEY, session }));
      localStorage.removeItem(OWN);
      localStorage.removeItem(DEVICE);
      changed();
    } catch (e) {
      if (attempt !== id || !modal.open) return;
      note.textContent = e.code === 400 ? '이메일과 비밀번호를 확인해 주세요.' : error(e);
    } finally {
      if (attempt === id) { button.disabled = false; form.querySelector('[type=password]').value = ''; }
    }
  };
  async function boot() {
    const seq = ++generation;
    if (disabled()) return;
    if (storedKey()) {
      paint('☁️ 클라우드 확인 중');
      try {
        const d = await deviceInfo(false);
        if (d && (await deviceCall(d, 'status'))[0]?.ok && seq === generation && !disabled() && d.key === storedKey()) {
          device = d;
          return;
        }
      } catch { /* 다른 계정의 로그인 유무도 확인한다. */ }
    }
    if (seq === generation) await restoreCheckup().catch(() => {});
  }
  window.addEventListener('storage', event => {
    if (!event.key || [OWN, SHARED, DEVICE].includes(event.key)) {
      attempt++;
      if (modal.open) modal.close();
      authorized = '';
      device = null;
      paint();
      boot().then(() => onChange(false));
    }
  });
  paint();
  const ready = boot();
  // Approval can arrive from the owner's PC after the local dialog closed.
  // Recheck the existing key only. Never enroll a device or clear an opt-out here.
  let reconnecting = null;
  async function ensureConnection() {
    await ready;
    if (user() || disabled() || modal.open || !(storedKey() || config(false))) return;
    if (!reconnecting) reconnecting = boot().finally(() => { reconnecting = null; });
    await reconnecting;
  }

  async function deviceRequest(action, data, account) {
    const d = activeDevice();
    if (!d || account !== d.id) fail(401);
    try {
      const result = await deviceCall(d, action, data);
      if (account !== user()) fail(401);
      return result;
    } catch (err) {
      if ([401,403].includes(err?.code) && device === d) {
        device = null;
        queueMicrotask(() => onChange(false));
      }
      throw err;
    }
  }

  async function call(query, options, account = user()) {
    let session = config()?.session;
    if (!account || account !== session?.user.id) fail(401);
    async function run() {
      if (authorized !== session.access_token) {
        await staff(session.access_token);
        authorized = session.access_token;
      }
      if (account !== user()) fail(401);
      const result = await request(TABLE + query, options, session.access_token);
      if (account !== user()) fail(401);
      if (!Array.isArray(result)) fail(500);
      return result;
    }
    if (session.expires_at && session.expires_at < Date.now() / 1000 + 60) session = await renew(session);
    try { return await run(); }
    catch (err) {
      if (err.code !== 401 || !session.refresh_token) throw err;
      session = await renew(session);
      return run();
    }
  }
  async function list(account = user()) {
    const result = new Map();
    // 환자명·차트번호를 요청 URL에 싣지 않고, 사진과 본문은 선택한 한 건만 읽는다.
    const query = 'select=id,revision,summary&order=id.asc&limit=200';
    let cursor = '';
    for (;;) {
      const byDevice = account.startsWith('heart-device-');
      const rows = byDevice ? await deviceRequest('list', { after: cursor }, account)
        : await call(query + cursor, undefined, account);
      for (const { id, revision, summary } of rows) {
        if (validId(id) && validId(revision) && Array.isArray(summary?.visitIds)) {
          result.set(id, { ...summary, id, revision, remote: true });
        }
      }
      if (rows.length < (byDevice ? 40 : 200)) break;
      const last = rows.at(-1).id;
      const next = byDevice ? last : '&id=gt.' + last;
      if (!validId(last) || cursor === next) fail(500);
      cursor = next;
    }
    return [...result.values()];
  }
  async function access(row, remove = false) {
    const result = activeDevice()
      ? await deviceRequest(remove ? 'delete' : 'get', { id: row.id, revision: row.revision }, user())
      : await call(filter(row) + '&select=' + (remove ? 'id' : 'payload'),
      remove ? { method: 'DELETE' } : undefined);
    return remove ? result[0]?.id === row.id : result[0]?.payload;
  }
  async function write(row, payload, previous, account) {
    const { id, revision, target, pending, ...summary } = row;
    const body = { revision, summary, payload };
    if (account.startsWith('heart-device-')) {
      const result = await deviceRequest(previous ? 'update' : 'insert',
        { ...body, id: previous?.id || id, previous: previous?.revision }, account);
      return result[0]?.id;
    }
    const result = previous
      ? await call(filter(previous) + '&select=id', { method: 'PATCH', body }, account)
      : await call('select=id', { method: 'POST', body: { ...body, id } }, account);
    return result[0]?.id;
  }
  return { ready, ensureConnection, user, paint, error, open, list, access, write };
}
