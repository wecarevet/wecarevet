#!/usr/bin/env python3
"""검진서 저장 목록 초고속 로딩 — 실제 체감 속도(ms) 벤치마크.

python3 tests/e2e_checkup_list_speed.py [루트폴더]
  루트폴더를 주면 그 폴더의 checkup.html 을 대상으로 잰다(개선 전/후 비교용, 기본: 이 저장소 루트).

시나리오 — 운영과 비슷하게 사진이 큰 임시저장 10건(약 25MB)을 IndexedDB 에 심고 잰다.
  1) 새로고침 직후 '저장 목록' 열기: #btnTempList 클릭 → 첫 목록 행이 화면에 그려질 때까지
  2) 목록에서 필터 칩 전환: 전체 → 작성 중 → 완료 · 발송 가능 → 전체 (각 클릭 → 화면 반영)
  3) 검색어 입력: '속도환자5' → 목록이 1건으로 좁혀질 때까지
  4) 목록 닫고 다시 열기: 닫기 → 다시 열기 → 행 표시까지
  5) 새로고침 직후(캐시 예열 전) 바로 목록 열기

각 측정은 페이지 안 performance.now() 로 잰다(자동화 왕복 시간 제외).
"""
import json
import os
import sys
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
N_DRAFTS = 23
PHOTO_BYTES = 1_600_000      # 사진 1장 ≈ 1.6MB 문자열 × 23건 = 약 37MB (운영 attachments 23건·memo 36MB 와 비슷)


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


SEED_JS = """({n, bytes}) => new Promise((resolve, reject) => {
  const req = indexedDB.open('wecare-checkup-temp', 1);
  req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains('saves')) db.createObjectStore('saves', { keyPath: 'id' }); };
  req.onerror = () => reject(req.error);
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction('saves', 'readwrite');
    const store = tx.objectStore('saves');
    store.clear();
    const big = 'data:image/jpeg;base64,' + 'A'.repeat(bytes);
    const base = Date.now();
    for (let i = 0; i < n; i++) {
      const d = String(10 + i).padStart(2, '0');
      const day = '2026-12-' + d;
      const done = i % 3 === 0, sent = i % 6 === 0;
      store.put({
        id: 't-perf-' + i,
        name: '속도환자' + i,
        age: (20 + i) + '개월',
        dateKey: day,
        at: base - i * 60000,
        done: done, doneAt: done ? base - i * 60000 : 0,
        sent: sent, sentAt: sent ? base - i * 60000 : 0,
        payload: { v: 2, app: 'wecare-checkup-editor', name: '속도환자' + i, dateKey: day,
          fields: { pt_name: '속도환자' + i, pt_age: (20 + i) + '개월', pt_chart: String(10000 + i), pt_date: day },
          photos: [{ id: 'ph' + i, src: big, title: '', cap: '' }], pd: [], labs: [] }
      });
    }
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onabort = () => reject(tx.error);
  };
})"""

# 클릭 → 목록에 행이 나타나기까지(또는 행 수가 바뀔 때까지)를 페이지 안에서 잰다.
OPEN_MS_JS = """(want) => new Promise(resolve => {
  const box = document.getElementById('tmpList');
  const t0 = performance.now();
  const ok = () => box.querySelectorAll('.arc-row').length >= want;
  if (ok()) return resolve(0);
  const obs = new MutationObserver(() => { if (ok()) { obs.disconnect(); resolve(performance.now() - t0); } });
  obs.observe(box, { childList: true, subtree: true });
  document.getElementById('btnTempList').click();
  if (ok()) { obs.disconnect(); resolve(performance.now() - t0); }
})"""

FILTER_MS_JS = """([key, wantRows]) => new Promise(resolve => {
  const btn = document.querySelector('.ck-filter[data-filter="' + key + '"]');
  const box = document.getElementById('tmpList');
  const t0 = performance.now();
  const ok = () => btn.getAttribute('aria-pressed') === 'true' && box.querySelectorAll('.arc-row').length === wantRows;
  const obs = new MutationObserver(() => { if (ok()) { obs.disconnect(); resolve(performance.now() - t0); } });
  obs.observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed'] });
  btn.click();
  if (ok()) { obs.disconnect(); resolve(performance.now() - t0); }
})"""

SEARCH_MS_JS = """(q) => new Promise(resolve => {
  const inp = document.getElementById('ckDraftSearch');
  const box = document.getElementById('tmpList');
  const t0 = performance.now();
  const ok = () => box.querySelectorAll('.arc-row').length === 1;
  const obs = new MutationObserver(() => { if (ok()) { obs.disconnect(); resolve(performance.now() - t0); } });
  obs.observe(box, { childList: true, subtree: true });
  inp.value = q;
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  if (ok()) { obs.disconnect(); resolve(performance.now() - t0); }
})"""

REOPEN_MS_JS = """(want) => new Promise(resolve => {
  const box = document.getElementById('tmpList');
  document.getElementById('tmpClose').click();
  setTimeout(() => {
    const t0 = performance.now();
    const ok = () => box.querySelectorAll('.arc-row').length === want;
    const obs = new MutationObserver(() => { if (ok()) { obs.disconnect(); resolve(performance.now() - t0); } });
    obs.observe(box, { childList: true, subtree: true });
    document.getElementById('btnTempList').click();
    if (ok()) { obs.disconnect(); resolve(performance.now() - t0); }
  }, 30);
})"""


def main():
    srv = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = 'http://127.0.0.1:%d/' % srv.server_port
    result = {'root': ROOT, 'drafts': N_DRAFTS, 'photoBytes': PHOTO_BYTES, 'runs': []}
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=['--no-sandbox'])
            ctx = browser.new_context(viewport={'width': 1440, 'height': 1000})
            # 로그인된 상태처럼(공용 로그인 칸) — 목록 캐시 기능은 연결 상태에서 동작한다. 서버 요청은 가로채지 않고 끊는다.
            ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
            cfg = {"url": "https://jalkyairkabcnkovpgrb.supabase.co", "anonKey": "sb_publishable_00zqXFG2mlFW2sJJBhDxuA_s0l_BQLN",
                   "session": {"access_token": "AT-PERF", "refresh_token": "RT-PERF", "expires_at": 4102444800,
                               "user": {"id": "perf-user-1", "email": "perf@example.invalid"}}}
            ctx.add_init_script("localStorage.setItem('wecare-checkup-cloud-v1', JSON.stringify(%s));" % json.dumps(cfg))
            page = ctx.new_page()
            page.goto(url + 'checkup.html', wait_until='load')
            page.wait_for_selector('#btnPrint', timeout=20000)
            page.evaluate(SEED_JS, {'n': N_DRAFTS, 'bytes': PHOTO_BYTES})
            page.evaluate("() => localStorage.removeItem('wecare-ck-local-meta-cache-v1')")

            # 1) 새로고침 직후 — warm-up(IndexedDB 1회 읽기) 이 끝난 평소 상태에서 열기
            page.reload(wait_until='load')
            page.wait_for_selector('#btnPrint', timeout=20000)
            page.wait_for_function("document.getElementById('tempCount').textContent === '%d'" % N_DRAFTS, timeout=15000)
            page.wait_for_timeout(1200)
            t_open = page.evaluate(OPEN_MS_JS, N_DRAFTS)
            page.wait_for_timeout(150)

            # 2) 필터 칩 전환 (작성 중 = done 아닌 것 = 10 - 4 = 6건, 발송 대기 = done 중 미발송 = 2건, 발송 완료 = 2건)
            done_n = sum(1 for i in range(N_DRAFTS) if i % 3 == 0)
            sent_n = sum(1 for i in range(N_DRAFTS) if i % 6 == 0)
            pending_n = done_n - sent_n
            open_n = N_DRAFTS - done_n
            t_open_filter = page.evaluate(FILTER_MS_JS, ['open', open_n])
            t_pending_filter = page.evaluate(FILTER_MS_JS, ['pending', pending_n])
            t_sent_filter = page.evaluate(FILTER_MS_JS, ['sent', sent_n])
            t_all_filter = page.evaluate(FILTER_MS_JS, ['all', N_DRAFTS])

            # 3) 검색
            t_search = page.evaluate(SEARCH_MS_JS, '속도환자5')
            page.evaluate("() => { const i = document.getElementById('ckDraftSearch'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); }")
            page.wait_for_timeout(120)

            # 4) 닫고 다시 열기
            t_reopen = page.evaluate(REOPEN_MS_JS, N_DRAFTS)
            page.click('#tmpClose')
            page.wait_for_timeout(100)

            # 5) 새로고침 직후 곧바로(캐시 예열이 끝나기 전) 열기
            page.reload(wait_until='load')
            page.wait_for_selector('#btnPrint', timeout=20000)
            t_cold = page.evaluate(OPEN_MS_JS, N_DRAFTS)
            page.wait_for_timeout(300)

            result['runs'] = [
                {'label': '1 목록 열기(예열 뒤)', 'ms': round(t_open, 1)},
                {'label': '2 필터: 작성 중', 'ms': round(t_open_filter, 1)},
                {'label': '2 필터: 발송 대기', 'ms': round(t_pending_filter, 1)},
                {'label': '2 필터: 발송 완료', 'ms': round(t_sent_filter, 1)},
                {'label': '2 필터: 전체', 'ms': round(t_all_filter, 1)},
                {'label': '3 검색어 입력', 'ms': round(t_search, 1)},
                {'label': '4 닫고 다시 열기', 'ms': round(t_reopen, 1)},
                {'label': '5 새로고침 직후 바로 열기', 'ms': round(t_cold, 1)},
            ]
            ls_meta = page.evaluate("() => { try { const o = JSON.parse(localStorage.getItem('wecare-ck-local-meta-cache-v1') || 'null'); return o ? JSON.stringify(o).length : 0; } catch (e) { return -1; } }")
            result['localMetaCacheBytes'] = ls_meta
            browser.close()
    finally:
        srv.shutdown()
        srv.server_close()
    print(json.dumps(result, ensure_ascii=False, indent=1))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
