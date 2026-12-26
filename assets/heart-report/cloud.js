// 건강검진 작성기와 같은 위케어 프로젝트. 클라이언트용 공개 키이며 접근 권한은 DB의 is_staff()로 확인한다.
const BASE = 'https://jalkyairkabcnkovpgrb.supabase.co';
const PUBLIC_KEY = 'sb_publishable_00zqXFG2mlFW2sJJBhDxuA_s0l_BQLN';
const SHARED = 'wecare-checkup-cloud-v1';
const OWN = 'wecare-heart-cloud-v1';
const TABLE = '/rest/v1/heart_report_drafts?';
const validId = id => typeof id === 'string' && /^[0-9a-f-]{12,64}$/.test(id);
const filter = row => {
  if (!validId(row.id) || !validId(row.revision)) throw Error('invalid-record');
  return 'id=eq.' + row.id + '&revision=eq.' + row.revision;
};

function config() {
  try {
    const own = localStorage.getItem(OWN);
    if (own === 'off') return null;
    const key = own ? OWN : SHARED;
    const value = JSON.parse(localStorage.getItem(key));
    if (value?.url?.replace(/\/+$/, '') === BASE && value.session?.access_token && value.session.user?.id) {
      return { key, value, session: value.session };
    }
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
    if (cfg.session.access_token !== previous.access_token) return cfg.session;
    if (!previous.refresh_token) fail(401);
    const session = await getToken('refresh_token', { refresh_token: previous.refresh_token });
    if (session.user.id !== previous.user.id) fail(401);
    const now = config();
    if (now?.key !== cfg.key || now.session.access_token !== previous.access_token) fail(401);
    localStorage.setItem(cfg.key, JSON.stringify({ ...cfg.value, session }));
    return session;
  }
  return navigator.locks ? navigator.locks.request(OWN, run) : run();
}

export function hospitalCloud(onChange) {
  const badge = document.querySelector('#cloudBadge');
  const modal = document.querySelector('#cloudDialog');
  const form = modal.querySelector('form');
  const note = modal.querySelector('p');
  const off = modal.querySelector('[data-stop]');
  const reuse = modal.querySelector('[data-reuse]');
  const user = () => config()?.session.user.id || '';
  let status = '', authorized = '', attempt = 0;
  function paint(text = '') {
    status = text;
    badge.textContent = text || (user() ? '연동 확인 중' : '병원 연동');
    badge.dataset.ok = String(text === '병원 연동됨');
    badge.title = user() ? '연동 상태 및 계정 설정' : '건강검진 보고서와 같은 직원 계정으로 로그인';
  }
  function error(err) {
    const auth = [400, 401, 403].includes(err?.code);
    paint(auth ? '연동 재로그인' : '연동 확인 필요');
    return err?.code === 403 ? '활성 직원 계정으로 로그인해 주세요.'
      : auth ? '병원 연동에서 다시 로그인해 주세요.' : '병원에 연결하지 못했습니다. 연결 후 다시 시도해 주세요.';
  }
  function open() {
    const cfg = config();
    attempt++;
    form.reset();
    form.querySelector('button').disabled = false;
    note.textContent = cfg
      ? [status, cfg.key === SHARED ? '건강검진 계정' : '심장보고서 계정', cfg.session.user.email].filter(Boolean).join(' · ')
      : '건강검진 보고서와 같은 위케어 직원 계정으로 로그인하세요.';
    off.hidden = !cfg;
    reuse.hidden = true;
    try { reuse.hidden = !(localStorage.getItem(OWN) && localStorage.getItem(SHARED)); } catch {}
    form.hidden = !!cfg && status === '병원 연동됨';
    modal.showModal();
  }
  function changed() {
    authorized = '';
    paint();
    modal.close();
    onChange(true);
  }
  badge.onclick = open;
  modal.querySelector('[data-close]').onclick = () => modal.close();
  off.onclick = () => { localStorage.setItem(OWN, 'off'); changed(); };
  reuse.onclick = () => { localStorage.removeItem(OWN); changed(); };
  modal.onclose = () => { if (!modal.open) { attempt++; form.reset(); } };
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
      localStorage.setItem(OWN, JSON.stringify({ url: BASE, session }));
      changed();
    } catch (e) {
      if (attempt !== id || !modal.open) return;
      note.textContent = e.code === 400 ? '이메일과 비밀번호를 확인해 주세요.' : error(e);
    } finally {
      if (attempt === id) { button.disabled = false; form.querySelector('[type=password]').value = ''; }
    }
  };
  window.addEventListener('storage', event => {
    if (!event.key || [OWN, SHARED].includes(event.key)) {
      attempt++;
      if (modal.open) modal.close();
      authorized = ''; paint(); onChange(false);
    }
  });
  paint();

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
      const rows = await call(query + cursor, undefined, account);
      for (const { id, revision, summary } of rows) {
        if (validId(id) && validId(revision) && Array.isArray(summary?.visitIds)) {
          result.set(id, { ...summary, id, revision, remote: true });
        }
      }
      if (rows.length < 200) break;
      const last = rows.at(-1).id;
      if (!validId(last) || cursor === '&id=gt.' + last) fail(500);
      cursor = '&id=gt.' + last;
    }
    return [...result.values()];
  }
  async function access(row, remove = false) {
    const result = await call(filter(row) + '&select=' + (remove ? 'id' : 'payload'),
      remove ? { method: 'DELETE' } : undefined);
    return remove ? result[0]?.id === row.id : result[0]?.payload;
  }
  async function write(row, payload, previous, account) {
    const { id, revision, target, pending, ...summary } = row;
    const body = { revision, summary, payload };
    const result = previous
      ? await call(filter(previous) + '&select=id', { method: 'PATCH', body }, account)
      : await call('select=id', { method: 'POST', body: { ...body, id } }, account);
    return result[0]?.id;
  }
  return { user, paint, error, open, list, access, write };
}
