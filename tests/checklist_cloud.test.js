const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function makeCloud(fetchImpl, stored = {}) {
  const values = new Map(Object.entries(stored));
  const window = {};
  const context = {
    window, fetch: fetchImpl, AbortSignal, URLSearchParams, Date, JSON, Error, String,
    document: { hidden: true, addEventListener() {}, removeEventListener() {} },
    navigator: {},
    localStorage: {
      getItem: key => values.get(key) || null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key)
    },
    setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {},
    WebSocket: undefined
  };
  vm.runInNewContext(fs.readFileSync('checklist-cloud.js', 'utf8'), context);
  return { cloud: window.WeCareChecklistCloud, values };
}
function sessionStore() {
  return { 'wecare-checkup-cloud-v1': JSON.stringify({
    url: 'https://jalkyairkabcnkovpgrb.supabase.co',
    session: { access_token: 'jwt-staff', refresh_token: 'refresh', expires_at: Date.now() / 1000 + 3600,
      user: { id: 'user-1', email: 'staff@example.test' } }
  }) };
}
const response = body => ({ ok: true, status: 200, json: async () => body });

test('uses the shared staff session and reads the selected day', async () => {
  const calls = [];
  const { cloud } = makeCloud(async (url, options) => {
    calls.push({ url, options });
    return response(url.endsWith('/is_staff') ? true : [{ day: '2026-12-26', revision: 4, payload: { who: '직원' } }]);
  }, sessionStore());
  assert.equal(cloud.configured(), true);
  const row = await cloud.get('2026-12-26');
  assert.equal(row.revision, 4);
  assert.match(calls[0].options.headers.Authorization, /jwt-staff/);
  assert.match(calls[1].url, /day=eq.2026-12-26/);
});

test('saves with an expected revision through the atomic RPC', async () => {
  let body;
  const { cloud } = makeCloud(async (url, options) => {
    if (url.endsWith('/is_staff')) return response(true);
    body = JSON.parse(options.body);
    return response([{ day: body.p_day, revision: body.p_expected_revision + 1, payload: body.p_payload }]);
  }, sessionStore());
  const saved = await cloud.save('2026-12-26', { who: '직원', sets: {} }, 9);
  assert.equal(saved.revision, 10);
  assert.equal(body.p_expected_revision, 9);
});

test('does not permit unauthenticated reads and reports conflicts distinctly', async () => {
  const unauth = makeCloud(async () => response(true), {});
  await assert.rejects(unauth.cloud.get('2026-12-26'), error => error.code === 401);
  const { cloud } = makeCloud(async url => {
    if (url.endsWith('/is_staff')) return response(true);
    return { ok: false, status: 400, text: async () => '{"message":"checklist_conflict"}' };
  }, sessionStore());
  await assert.rejects(cloud.save('2026-12-26', { sets: {} }, 2), error => error.code === 409);
});

test('refreshes an expired shared staff session without changing its user', async () => {
  const stored = sessionStore();
  const object = JSON.parse(stored['wecare-checkup-cloud-v1']);
  object.session.expires_at = 1;
  stored['wecare-checkup-cloud-v1'] = JSON.stringify(object);
  let refreshed = false;
  const { cloud, values } = makeCloud(async (url, options) => {
    if (url.includes('/auth/v1/token')) {
      refreshed = true;
      return response({ access_token: 'new-jwt', refresh_token: 'new-refresh', expires_in: 3600,
        user: { id: 'user-1' } });
    }
    return response(true);
  }, stored);
  await cloud.staffName();
  assert.equal(refreshed, true);
  assert.match(values.get('wecare-checkup-cloud-v1'), /new-jwt/);
});

test('migration enforces active staff access and compare-and-swap writes', () => {
  const sql = fs.readFileSync('migrations/20261226_staff_checklist_cloud.sql', 'utf8');
  assert.match(sql, /public\.is_staff\(\)/);
  assert.match(sql, /p_expected_revision/);
  assert.match(sql, /checklist_conflict/);
  assert.match(sql, /enable row level security/i);
});
