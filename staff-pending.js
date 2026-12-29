/* 위케어 스태프 허브 — 발송 대기 보고서(건강검진 결과서·심장보고서) 실시간 알림.
   · 기존 로그인 세션(localStorage 'wecare-checkup-cloud-v1' / 'wecare-heart-cloud-v1')을 그대로 쓴다. 새 키·비밀값 없음.
   · 경량 목록만 읽는다 — 검진서는 checkup_draft_list RPC(본문 memo·사진 없음),
     심장보고서는 heart_report_drafts 의 id·revision·summary 만 읽는다(payload 없음).
   · 로그아웃 상태이거나 is_staff 가 아니면 조용히 숨긴다(로그인 팝업·강제 이동 없음).
   · 화면: 히어로 고대비 경고 배너(#pendingAlert) · 발송 대기 카드에 .has-pending · 스크롤 따라오는 sticky 스트립(#pendingSticky). */
(function (root) {
  'use strict';

  var BASE = 'https://jalkyairkabcnkovpgrb.supabase.co';
  var KEY = 'sb_publishable_00zqXFG2mlFW2sJJBhDxuA_s0l_BQLN';
  var SHARED = 'wecare-checkup-cloud-v1';
  var OWN = 'wecare-heart-cloud-v1';
  var AUTH_LOCK = 'wecare-cloud-auth-v1';
  var POLL_MS = 30000;
  var MAX_NAMES = 5;
  var CHECKUP_PATH = '/rest/v1/rpc/checkup_draft_list';
  var HEART_PATH = '/rest/v1/heart_report_drafts?select=id,revision,summary&order=id.asc&limit=200';

  var banner = document.getElementById('pendingAlert');
  if (!banner) return;
  var baseTitle = document.title;
  var elTotal = document.getElementById('pendingTotal');
  var elBigNum = document.getElementById('pendingBigNum');
  var elNames = document.getElementById('pendingNames');
  var elRefresh = document.getElementById('pendingRefresh');
  var sticky = document.getElementById('pendingSticky');
  var elStickyTotal = document.getElementById('pendingStickyTotal');
  var elStickyDetail = document.getElementById('pendingStickyDetail');
  var elStickyOpen = document.getElementById('pendingStickyOpen');
  var elStickyJump = document.getElementById('pendingStickyJump');
  var kinds = {
    checkup: {
      box: banner.querySelector('[data-pending-kind="checkup"]'),
      count: document.getElementById('pendingCheckupCount'),
      badge: document.querySelector('[data-pending-badge="checkup"]'),
      card: document.querySelector('.primary-tools a[href="checkup.html"]')
    },
    heart: {
      box: banner.querySelector('[data-pending-kind="heart"]'),
      count: document.getElementById('pendingHeartCount'),
      badge: document.querySelector('[data-pending-badge="heart"]'),
      card: document.querySelector('.primary-tools a.heart-report')
    }
  };
  var toastEl = document.getElementById('toast');

  var lists = { checkup: [], heart: [] };
  var loaded = { checkup: false, heart: false };
  var lastTotal = null;
  var busy = false;
  var queued = false;
  var lastRun = 0;
  var authorized = '';
  var flashTimer = 0;
  var toastTimer = 0;

  function fail(code, staff) {
    var err = new Error('staff-pending');
    err.code = code;
    if (staff) err.staff = true;
    return err;
  }
  function isAuthError(err) {
    return !!err && (err.code === 400 || err.code === 401 || err.code === 403);
  }
  function flag(value) {
    return value === true || value === 1 || value === 't' || value === 'true';
  }
  function normUrl(url) { return String(url || '').trim().replace(/\/+$/, ''); }

  // 저장된 로그인 칸 읽기 — 심장보고서 cloud.js 와 같은 규칙(OWN 'off' 는 이 기기에서 심장보고서 연동만 끔).
  function readSlot(name) {
    try {
      var raw = localStorage.getItem(name);
      if (!raw || raw === 'off') return null;
      var value = JSON.parse(raw);
      var session = value && value.session;
      if (normUrl(value && value.url) !== BASE || !session || !session.access_token) return null;
      return { key: name, value: value, session: session };
    } catch (e) { return null; }
  }
  function readConfig() {
    var heartOff = false;
    try { heartOff = localStorage.getItem(OWN) === 'off'; } catch (e) {}
    var shared = readSlot(SHARED);
    var own = heartOff ? null : readSlot(OWN);
    var slot = shared || own;
    if (!slot) return null;
    return { slot: slot, heartOff: heartOff, canHeart: !heartOff };
  }

  function request(path, options, token) {
    options = options || {};
    var headers = { apikey: KEY };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(BASE + path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: 'no-store', credentials: 'omit', redirect: 'error',
      signal: AbortSignal.timeout(options.timeout || 12000)
    }).then(function (res) {
      if (!res.ok) throw fail(res.status);
      if (res.status === 204) return null;
      return res.json();
    });
  }

  // 만료 임박 토큰 갱신 — 건강검진·심장보고서와 같은 Web Lock 이름으로, 같은 칸에 새 토큰을 되돌려 쓴다.
  function renew(slot) {
    function run() {
      var now = readConfig();
      if (!now) return Promise.reject(fail(401));
      // 다른 탭이 먼저 새 토큰으로 바꿔 두었으면 그것을 그대로 쓴다.
      if (now.slot.session.access_token !== slot.session.access_token) return Promise.resolve(now.slot.session);
      var refresh = slot.session.refresh_token;
      if (!refresh) return Promise.reject(fail(401));
      return request('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST', body: { refresh_token: refresh }, timeout: 10000
      }).then(function (session) {
        if (!session || !session.access_token) throw fail(401);
        if (!session.expires_at && session.expires_in) session.expires_at = Math.floor(Date.now() / 1000) + Number(session.expires_in);
        var latest = readConfig();
        if (!latest) throw fail(401);
        if (latest.slot.session.access_token !== slot.session.access_token) return latest.slot.session;
        var keep = latest.slot;
        var value = keep.key === SHARED
          ? Object.assign({}, keep.value, { url: BASE, anonKey: keep.value.anonKey || KEY, session: session })
          : Object.assign({}, keep.value, { session: session });
        try { localStorage.setItem(keep.key, JSON.stringify(value)); } catch (e) {}
        return session;
      });
    }
    return root.navigator && navigator.locks ? navigator.locks.request(AUTH_LOCK, run) : run();
  }

  function callAuthed(slot, path, options, retried) {
    var token = slot.session.access_token;
    var ready = authorized === token ? Promise.resolve()
      : request('/rest/v1/rpc/is_staff', { method: 'POST', body: {}, timeout: 8000 }, token).then(function (ok) {
          if (ok !== true) throw fail(403, true);
          authorized = token;
        });
    return ready.then(function () {
      return request(path, options, token);
    }).catch(function (err) {
      if (retried || !err || err.code !== 401 || !slot.session.refresh_token) throw err;
      return renew(slot).then(function () {
        var again = readConfig();
        if (!again) throw fail(401);
        return callAuthed(again.slot, path, options, true);
      });
    });
  }

  function withSession(path, options) {
    var cfg = readConfig();
    if (!cfg) return Promise.resolve({ loggedOut: true });
    var slot = cfg.slot;
    var expires = Number(slot.session.expires_at || 0);
    var pre = expires && expires < Date.now() / 1000 + 60 && slot.session.refresh_token
      ? renew(slot).then(function () {
          var again = readConfig();
          if (!again) throw fail(401);
          return again.slot;
        })
      : Promise.resolve(slot);
    return pre.then(function (fresh) {
      return callAuthed(fresh, path, options, false);
    });
  }

  function parseCheckup(rows) {
    var out = [];
    (Array.isArray(rows) ? rows : []).forEach(function (row) {
      if (!row || !flag(row.done) || flag(row.sent)) return;
      var name = String(row.draft_name || row.row_name || '').trim();
      out.push({ name: name || '이름 없음', at: Number(row.at_ms) || Date.parse(row.updated_at) || 0 });
    });
    out.sort(function (a, b) { return b.at - a.at; });
    return out;
  }

  function parseHeart(rows) {
    var out = [];
    (Array.isArray(rows) ? rows : []).forEach(function (row) {
      var summary = row && row.summary;
      if (!summary || typeof summary !== 'object' || summary.sample === true) return;
      if (!flag(summary.done) || flag(summary.sent)) return;
      var name = String(summary.name || '').trim();
      out.push({ name: name || '이름 없음', at: Number(summary.at) || 0 });
    });
    out.sort(function (a, b) { return b.at - a.at; });
    return out;
  }

  function namesLine(list) {
    var names = list.map(function (item) { return item.name; }).filter(Boolean);
    if (!names.length) return '';
    var shown = names.slice(0, MAX_NAMES);
    var rest = names.length - shown.length;
    return shown.join(' · ') + (rest > 0 ? ' 외 ' + rest + '명' : '');
  }

  function setKind(name, count) {
    var kind = kinds[name];
    if (!kind) return;
    if (kind.box) kind.box.hidden = count === 0;
    if (kind.count) kind.count.textContent = count + '건';
    if (kind.badge) {
      kind.badge.hidden = count === 0;
      kind.badge.textContent = count ? '발송 대기 ' + count : '';
    }
    if (kind.card) kind.card.classList.toggle('has-pending', count > 0);
  }

  function clearView() {
    banner.hidden = true;
    banner.classList.remove('new-alert');
    clearTimeout(flashTimer);
    if (elBigNum) elBigNum.textContent = '0';
    setKind('checkup', 0);
    setKind('heart', 0);
    if (sticky) sticky.hidden = true;
    if (elStickyTotal) elStickyTotal.textContent = '발송 대기 보고서 0건';
    if (elStickyDetail) elStickyDetail.textContent = '';
    document.title = baseTitle;
  }

  // 스크롤 중에도 놓치지 않게 따라오는 컴팩트 스트립 — 총 건수는 #pendingStickyTotal, 종류별은 #pendingStickyDetail
  function renderSticky(checkup, heart, total) {
    if (!sticky) return;
    sticky.hidden = false;
    if (elStickyTotal) elStickyTotal.textContent = '발송 대기 보고서 ' + total + '건';
    var parts = [];
    if (checkup > 0) parts.push('검진 ' + checkup + '건');
    if (heart > 0) parts.push('심장 ' + heart + '건');
    if (elStickyDetail) elStickyDetail.textContent = parts.join(' · ');
    if (elStickyOpen) elStickyOpen.setAttribute('href', checkup > 0 ? 'checkup.html' : 'heart-report.html');
  }

  function render(canHeart) {
    var checkup = lists.checkup.length;
    var heart = canHeart ? lists.heart.length : 0;
    var total = checkup + heart;
    if (!total) { clearView(); return total; }
    banner.hidden = false;
    if (elBigNum) elBigNum.textContent = String(total);
    elTotal.textContent = '발송 대기 보고서 ' + total + '건';
    elNames.textContent = namesLine(lists.checkup.concat(canHeart ? lists.heart : []));
    setKind('checkup', checkup);
    setKind('heart', heart);
    renderSticky(checkup, heart, total);
    document.title = '(' + total + ') ' + baseTitle;
    return total;
  }

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 3200);
  }

  // 발송 대기가 새로 늘었을 때만 — 배너를 한 번 반짝이고 조용한 토스트 1회.
  function announce(total) {
    banner.classList.remove('new-alert');
    void banner.offsetWidth;
    banner.classList.add('new-alert');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { banner.classList.remove('new-alert'); }, 2600);
    showToast('📨 발송 대기 보고서가 ' + total + '건으로 늘었습니다.');
  }

  function resetAll() {
    lists.checkup = []; lists.heart = [];
    loaded.checkup = false; loaded.heart = false;
    lastTotal = null;
    authorized = '';
    clearView();
  }

  function check(manual) {
    if (busy) { if (manual) queued = true; return; }
    var now = Date.now();
    if (!manual && now - lastRun < 1500) return;
    lastRun = now;
    busy = true;
    var cfg = readConfig();
    if (!cfg) { busy = false; resetAll(); return; }
    var canHeart = cfg.canHeart;
    var jobs = [withSession(CHECKUP_PATH, { method: 'POST', body: { p_limit: 200 } })
      .then(function (rows) { return { ok: true, rows: rows }; }, function (err) { return { err: err }; })];
    if (canHeart) {
      jobs.push(withSession(HEART_PATH, { method: 'GET' })
        .then(function (rows) { return { ok: true, rows: rows }; }, function (err) { return { err: err }; }));
    }
    Promise.all(jobs).then(function (results) {
      var lost = false;
      var checkup = results[0];
      if (checkup.ok) {
        lists.checkup = parseCheckup(checkup.rows); loaded.checkup = true;
      } else if (checkup.err && checkup.err.staff) {
        lost = true;
      } else if (isAuthError(checkup.err)) {
        lists.checkup = []; loaded.checkup = false;
      }
      if (canHeart) {
        var heart = results[1];
        if (heart.ok) {
          lists.heart = parseHeart(heart.rows); loaded.heart = true;
        } else if (heart.err && heart.err.staff) {
          lost = true;
        } else if (isAuthError(heart.err)) {
          lists.heart = []; loaded.heart = false;
        }
      } else {
        lists.heart = []; loaded.heart = false;
      }
      if (lost || (!loaded.checkup && !loaded.heart)) {
        // 로그아웃·권한 없음·첫 조회 실패 → 조용히 숨긴다. 화면은 그대로 동작한다.
        lists.checkup = []; lists.heart = [];
        lastTotal = null;
        clearView();
        return;
      }
      var total = render(canHeart);
      if (lastTotal !== null && total > lastTotal) announce(total);
      lastTotal = total;
    }).catch(function () {
      // 예상하지 못한 오류도 화면을 막지 않는다 — 직전 상태를 그대로 둔다.
    }).then(function () {
      busy = false;
      if (queued) { queued = false; check(true); }
    });
  }

  if (elRefresh) elRefresh.addEventListener('click', function () { check(true); });
  // 스트립의 글자를 누르면 맨 위 알림 배너로 — 배너는 헤어로 첫 머리라 최상단으로 올라가면 보인다.
  if (elStickyJump) elStickyJump.addEventListener('click', function (event) {
    event.preventDefault();
    var reduce = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (root.scrollTo) root.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    try { banner.focus({ preventScroll: true }); } catch (e) {}
  });

  // 30초 자동 갱신 — 탭이 숨겨져 있으면 쉬고, 돌아오면(visibilitychange·focus) 즉시 1회 확인.
  setInterval(function () { if (!document.hidden) check(false); }, POLL_MS);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) check(false); });
  root.addEventListener('focus', function () { check(false); });
  root.addEventListener('online', function () { check(true); });
  root.addEventListener('storage', function (event) {
    if (!event.key || event.key === SHARED || event.key === OWN) check(true);
  });

  check(true);
})(window);
