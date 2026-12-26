/* Shared WeCare staff session + versioned checklist storage. No credentials are embedded. */
(function (root) {
  'use strict';
  const BASE = 'https://jalkyairkabcnkovpgrb.supabase.co';
  const KEY = 'sb_publishable_00zqXFG2mlFW2sJJBhDxuA_s0l_BQLN';
  const SHARED = 'wecare-checkup-cloud-v1';
  const SESSION_KEYS = ['wecare-checkup-cloud-v1', 'wecare-heart-cloud-v1'];
  const TABLE = '/rest/v1/checklist_daily';
  const RPC = '/rest/v1/rpc/';
  const fail = code => { throw Object.assign(new Error('checklist-cloud'), { code }); };
  function config() {
    try {
      if (localStorage.getItem('wecare-heart-cloud-v1') === 'off') return null;
      for (const key of SESSION_KEYS) {
        const value = JSON.parse(localStorage.getItem(key) || 'null');
        if (value?.url?.replace(/\/+$/, '') === BASE && value.session?.access_token && value.session?.user?.id)
          return { key, value, session: value.session };
      }
    } catch {}
    return null;
  }
  async function request(path, options = {}, token) {
    const headers = { apikey: KEY };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (options.body) headers['Content-Type'] = 'application/json';
    if (options.prefer) headers.Prefer = options.prefer;
    const res = await fetch(BASE + path, {
      method: options.method || 'GET', headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: 'no-store', credentials: 'omit', redirect: 'error',
      signal: AbortSignal.timeout(12000)
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      if (detail.includes('checklist_conflict')) fail(409);
      fail(res.status);
    }
    if (res.status === 204) return null;
    return res.json();
  }
  async function verifiedSession() {
    let cfg = config();
    if (!cfg) fail(401);
    if (cfg.session.expires_at && cfg.session.expires_at < Date.now() / 1000 + 60) {
      const renew = async function () {
        const latest = config();
        if (!latest || latest.session.user.id !== cfg.session.user.id) fail(401);
        if (latest.session.access_token !== cfg.session.access_token) return latest;
        if (!latest.session.refresh_token) fail(401);
        const refreshed = await request('/auth/v1/token?grant_type=refresh_token', {
          method: 'POST', body: { refresh_token: latest.session.refresh_token }
        });
        if (!refreshed?.access_token || refreshed.user?.id !== latest.session.user.id) fail(401);
        refreshed.expires_at ||= Date.now() / 1000 + Number(refreshed.expires_in || 3600);
        const still = config();
        if (!still || still.key !== latest.key || still.session.access_token !== latest.session.access_token) fail(401);
        localStorage.setItem(latest.key, JSON.stringify({ ...latest.value, session: refreshed }));
        return config();
      };
      cfg = navigator.locks ? await navigator.locks.request('wecare-checklist-cloud-auth', renew) : await renew();
    }
    const ok = await request(RPC + 'is_staff', { method: 'POST', body: {} }, cfg.session.access_token);
    if (ok !== true) fail(403);
    return cfg.session;
  }
  function authorizedAgain(session) {
    const cfg = config();
    return !!cfg && cfg.session.user.id === session.user.id && cfg.session.access_token === session.access_token;
  }
  async function get(day) {
    const session = await verifiedSession();
    const rows = await request(TABLE + '?day=eq.' + encodeURIComponent(day) + '&select=day,revision,payload,updated_at,updated_by&limit=1', {}, session.access_token);
    if (!authorizedAgain(session)) fail(401);
    return rows[0] || null;
  }
  async function save(day, payload, expectedRevision) {
    const session = await verifiedSession();
    const rows = await request(RPC + 'save_staff_checklist', {
      method: 'POST', body: { p_day: day, p_payload: payload, p_expected_revision: expectedRevision }
    }, session.access_token);
    if (!authorizedAgain(session)) fail(401);
    if (!Array.isArray(rows) || !rows[0]) fail(500);
    return rows[0];
  }
  async function staffName() {
    const session = await verifiedSession();
    const rows = await request('/rest/v1/staff?id=eq.' + encodeURIComponent(session.user.id) + '&select=name,active&limit=1', {}, session.access_token);
    if (!authorizedAgain(session)) fail(401);
    return rows[0]?.active ? String(rows[0].name || '') : '';
  }
  // Small polling fallback keeps the UI usable where a network blocks WebSockets.
  function subscribe(day, callback) {
    let stopped = false, last = null, busy = false, socket = null, reconnect = null;
    function retry() {
      if (stopped || reconnect) return;
      reconnect = setTimeout(function () { reconnect = null; connect(); }, 3000);
    }
    async function poll() {
      if (stopped || busy || document.hidden) return;
      busy = true;
      try {
        const row = await get(day);
        const signature = row ? String(row.revision) + ':' + row.updated_at : 'empty';
        if (last !== null && signature !== last) callback(row);
        last = signature;
      } catch (error) { callback({ error }); }
      finally { busy = false; }
    }
    poll();
    const timer = setInterval(poll, 2500);
    async function connect() {
      if (stopped || !('WebSocket' in root)) return;
      try {
        const session = await verifiedSession();
        const wsUrl = BASE.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(KEY) + '&vsn=1.0.0';
        socket = new WebSocket(wsUrl);
        socket.onopen = function () {
          if (stopped || !authorizedAgain(session)) { socket.close(); return; }
          socket.send(JSON.stringify({ topic: 'realtime:public:checklist_daily', event: 'phx_join', ref: '1', payload: {
            access_token: session.access_token,
            config: { broadcast: { self: false }, presence: { key: '' }, postgres_changes: [
              { event: '*', schema: 'public', table: 'checklist_daily', filter: 'day=eq.' + day }
            ] }
          }}));
        };
        socket.onmessage = function (event) {
          try {
            const message = JSON.parse(event.data);
            if (message.event === 'postgres_changes') {
              const data = message.payload?.data;
              const record = data?.record || data?.new;
              if (record?.day === day) { last = String(record.revision) + ':' + record.updated_at; callback(record); }
            }
          } catch {}
        };
        socket.onclose = socket.onerror = retry;
      } catch {
        retry();
      }
    }
    connect();
    const onVisible = () => { if (!document.hidden) poll(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { stopped = true; clearInterval(timer); clearTimeout(reconnect); reconnect = null; document.removeEventListener('visibilitychange', onVisible); if (socket) socket.close(); };
  }
  root.WeCareChecklistCloud = Object.freeze({ configured: () => !!config(), get, save, staffName, subscribe });
})(window);
