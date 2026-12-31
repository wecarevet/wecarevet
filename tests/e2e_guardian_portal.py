#!/usr/bin/env python3
"""마이 위케어 (보호자용 앱) + 스태프 관리 화면 E2E — 합성 데이터 · Supabase 목킹 · 외부 요청 0.

python3 tests/e2e_guardian_portal.py
로컬 http 서버(work/wc) + Playwright Chromium. Supabase(jalkyairkabcnkovpgrb)는 아래 FakeSupabase 가 가로챈다.

확인 항목
 A. 스태프: 직원 로그인 없으면 차단 · 보호자/반려동물 등록(RPC) · 전용 링크(48자)·카톡 안내문 복사
    · 링크 재발급/뒤4자리 변경/비활성화(RPC) · 심장보고서 클라우드 원클릭 가져오기(작성기와 같은 HTML)
    · HTML/PDF 직접 업로드 · 접종·내원 추가·수정·삭제 · 보험 서류 PDF/이미지 업로드(큰 사진 자동 리사이즈)·삭제
 B. 보호자: 링크 없음 안내 · 잘못된 토큰 · 잘못된 뒤4자리 4회 안내 → 5회째 15분 잠금(입력·버튼 비활성)
    · 잠금 해제 후 로그인 · 홈(D-day·최근 보고서·최근 서류) · 보고서 탭 HTML/PDF 뷰어 · 다운로드
    · 접종·내원 타임라인 · 보험 서류 이미지/PDF 뷰어·다운로드 · 새로고침·재방문 자동 로그인 · 로그아웃
 C. 보안: 보호자 페이지는 테이블 직접 조회 0(RPC 5종만) · 다른 반려동물 보고서/서류 차단
    · 다른 토큰/비활성/재발급·뒤4자리 변경 시 기존 세션 폐기 · 직원 토큰 없는 guardian_staff_* 호출 0
 D. 반응형 360 / 673 / 1440 가로 넘침 0 · 콘솔/페이지 오류 0
 E. 스크린샷 downloads/guardian-login-360.png · guardian-home-360.png · guardian-reports-360.png
    · guardian-docs-360.png · staff-guardian-1440.png
"""
import io
import json
import mimetypes
import secrets
import tempfile
import threading
import time
import uuid
from datetime import date, datetime, timedelta, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DOWNLOADS = Path(__file__).resolve().parents[3] / "downloads"
DOWNLOADS.mkdir(parents=True, exist_ok=True)
DB = "https://jalkyairkabcnkovpgrb.supabase.co"
SUPA_HOST = "jalkyairkabcnkovpgrb.supabase.co"
PUBLISH_KEY = "sb_publishable_00zqXFG2mlFW2sJJBhDxuA_s0l_BQLN"
SHARED = "wecare-checkup-cloud-v1"
STAFF_ID = "00000000-0000-4000-8000-000000000077"
STAFF_TOKEN = "mock-staff-access"
GUARDIAN_BASE = "https://wecarevet.github.io/wecarevet/guardian.html?t="
PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
PDF_BYTES = b"%PDF-1.4\n% synthetic test pdf\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"

passed, failed = [], []


def check(label, got, want):
    ok = got == want
    (passed if ok else failed).append(label)
    safe = lambda o: json.dumps(o, ensure_ascii=False, default=lambda x: repr(x)[:90])
    print(("PASS " if ok else "FAIL ") + label + " -> " + safe(got)[:160] + ("" if ok else " (want " + safe(want)[:160] + ")"))
    return ok


def check_true(label, cond, detail=""):
    return check(label + ((" [" + str(detail)[:160] + "]") if detail and not cond else ""), bool(cond), True)


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "+00:00"


def heart_draft_payload():
    return {
        "v": 1, "sample": False,
        "patient": {"name": "코코", "chartNo": "0001", "species": "dog", "breed": "말티즈", "sex": "MN",
                    "birth": "2020-05-01", "ageText": "", "ownerName": "테스트 엄마", "doctor": "박성수",
                    "clinicName": "위케어동물의료센터", "heartDisease": "HCM"},
        "visits": [
            {"id": "v1", "date": "2026-06-12", "weight": "7.30", "la": "24.9", "ao": "15.0", "lvidd": "29.6",
             "lvids": "13.3", "e": "0.75", "a": "0.60", "murmurGrade": "4", "mrGrade": "경도"},
            {"id": "v2", "date": "2026-12-12", "weight": "7.55", "la": "30.0", "ao": "15.0", "lvidd": "31.5",
             "lvids": "10.1", "e": "0.98", "a": "0.60", "murmurGrade": "4", "mrGrade": "중등도",
             "trPresent": True, "trVmax": "3.4", "phGrade": "낮음", "vhs": "11.2", "manualNextMonths": "6",
             "manualNextDue": "", "meds": "피모벤단", "note": "기침 없음"},
        ],
        "historyCount": 0, "reportGraphs": {},
        "guide": {"on": True, "prognosis": True, "style": "simple", "common": {"text": "", "edited": False}, "stages": {}},
        "verdictEdit": {"lead": "", "body": "", "bullets": ""},
        "images": [{"dataUrl": "data:image/png;base64," + PNG_1X1, "caption": "흉부 방사선"}],
    }


class FakeSupabase:
    def __init__(self, origin):
        self.origin = origin
        self.lock = threading.RLock()
        self.pets = {}
        self.sessions = {}
        self.reports = {}
        self.records = {}
        self.docs = {}
        self.calls = []
        self.bad = []
        self.heart = [
            {"id": "11111111-1111-4111-8111-111111111111", "revision": "22222222-2222-4222-8222-222222222222",
             "summary": {"name": "코코", "date": "2026-12-12", "species": "dog", "breed": "말티즈",
                         "owner": "테스트 엄마", "done": True, "sent": False},
             "payload": heart_draft_payload()},
            {"id": "11111111-1111-4111-8111-111111111112", "revision": "22222222-2222-4222-8222-222222222223",
             "summary": {"name": "작성중이", "date": "2026-12-20", "species": "dog", "breed": "",
                         "owner": "", "done": False, "sent": False},
             "payload": {"v": 1}},
        ]
        self.checkups = [
            {"id": "ck1", "row_name": "다른아이", "draft_name": "다른아이", "age": "5세", "date_key": "2026-12-10",
             "chart_no": "0002", "done": True, "sent": False, "photo_count": 2},
            {"id": "ck2", "row_name": "작성중", "draft_name": "작성중", "age": "3세", "date_key": "2026-12-21",
             "chart_no": "0003", "done": False, "sent": False, "photo_count": 0},
        ]

    # ── helpers ──
    def headers(self):
        return {
            "access-control-allow-origin": self.origin,
            "access-control-allow-headers": "authorization,apikey,content-type,prefer,x-client-info,x-supabase-api-version",
            "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
        }

    def reply(self, route, status, body=None):
        text = "" if body is None else json.dumps(body, ensure_ascii=False)
        route.fulfill(status=status, headers=self.headers(), body=text)

    def reset_calls(self):
        with self.lock:
            self.calls = []

    def calls_from(self, kind):
        """kind='anon' → Authorization 헤더 없는 보호자 호출 / 'staff' → 직원 토큰 호출"""
        with self.lock:
            out = []
            for c in self.calls:
                auth = c["auth"] or ""
                if kind == "anon" and not auth:
                    out.append(c)
                elif kind == "staff" and auth == "Bearer " + STAFF_TOKEN:
                    out.append(c)
            return out

    def pet_json(self, p):
        return {"id": p["id"], "pet_name": p["pet_name"], "species": p["species"], "breed": p["breed"],
                "birth_year": p["birth_year"], "sex": p["sex"], "guardian_label": p["guardian_label"],
                "created_at": p["created_at"]}

    def seed_pet(self, name, pin, **kw):
        with self.lock:
            pid = str(uuid.uuid4())
            p = {"id": pid, "access_token": secrets.token_hex(24), "pin": pin, "guardian_label": kw.get("guardian_label", ""),
                 "pet_name": name, "species": kw.get("species", "dog"), "breed": kw.get("breed", ""),
                 "birth_year": kw.get("birth_year", ""), "sex": kw.get("sex", ""), "chart_no": kw.get("chart_no", ""),
                 "active": True, "failed_attempts": 0, "locked_until": 0.0,
                 "created_at": iso(datetime.now(timezone.utc))}
            self.pets[pid] = p
            return p

    def latest_session(self, pet_id, token=None):
        with self.lock:
            if token:
                return token if self.sessions.get(token, {}).get("pet_id") == pet_id else None
            cand = [(v["created"], k) for k, v in self.sessions.items() if v["pet_id"] == pet_id]
            return max(cand)[1] if cand else None

    def unlock(self, pet_id):
        with self.lock:
            self.pets[pet_id]["locked_until"] = 0.0
            self.pets[pet_id]["failed_attempts"] = 0

    def drop_sessions(self, pet_id):
        with self.lock:
            for k in [k for k, v in self.sessions.items() if v["pet_id"] == pet_id]:
                del self.sessions[k]

    # ── route handler ──
    def intercept(self, route):
        req = route.request
        url = req.url
        if url.startswith(self.origin + "/"):
            return route.continue_()
        parts = urlsplit(url)
        if parts.scheme == "data" or parts.scheme == "blob":
            return route.continue_()
        if parts.scheme == "https" and parts.netloc == "wecarevet.github.io":
            # 심장보고서 HTML(글꼴 절대 경로) — 저장소의 같은 파일로 응답한다.
            rel = unquote(parts.path)
            if rel.startswith("/wecarevet/"):
                rel = rel[len("/wecarevet/"):]
            fp = (ROOT / rel).resolve()
            if ROOT in fp.parents and fp.is_file():
                ct = mimetypes.guess_type(str(fp))[0] or "application/octet-stream"
                return route.fulfill(status=200, headers={"content-type": ct, "access-control-allow-origin": "*"}, path=str(fp))
            self.bad.append("site asset missing " + url)
            return route.abort()
        if parts.scheme != "https" or parts.netloc != SUPA_HOST:
            self.bad.append("unexpected host " + url)
            return route.abort()
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=self.headers(), body="")
        path, query, raw_body = parts.path, parts.query, req.post_data or ""
        try:
            body = json.loads(raw_body) if raw_body else None
        except Exception:
            body = None
        auth = req.headers.get("authorization", "")
        call = {"method": req.method, "path": path, "query": query, "body": raw_body, "auth": auth,
                "apikey": req.headers.get("apikey", ""), "prefer": req.headers.get("prefer", "")}
        with self.lock:
            self.calls.append(call)
        if req.headers.get("apikey", "") != PUBLISH_KEY:
            self.bad.append("apikey " + req.headers.get("apikey", ""))
        try:
            return self.handle(route, req, path, query, body, auth)
        except Exception as exc:  # pragma: no cover - test diagnosis
            self.bad.append("fake exception " + repr(exc))
            return self.reply(route, 500, {"message": repr(exc)})

    def handle(self, route, req, path, query, body, auth):
        q = parse_qs(query)
        m = req.method
        is_staff = auth == "Bearer " + STAFF_TOKEN

        # ── 직원 인증 ──
        if path == "/rest/v1/rpc/is_staff":
            return self.reply(route, 200, is_staff)
        if path == "/rest/v1/staff":
            if not is_staff:
                return self.reply(route, 401, {"message": "no staff"})
            return self.reply(route, 200, [{"name": "박성수", "active": True}])
        if path == "/rest/v1/rpc/checkup_draft_list":
            if not is_staff:
                return self.reply(route, 403, {"message": "staff only"})
            return self.reply(route, 200, self.checkups)
        if path == "/rest/v1/heart_report_drafts":
            if not is_staff:
                return self.reply(route, 403, {"message": "staff only"})
            select = (q.get("select") or [""])[0]
            if select and select not in ("id,revision,summary,payload", "id,revision,summary"):
                self.bad.append("heart select unexpected " + select)
            if select == "id,revision,summary":
                return self.reply(route, 200, [{"id": r["id"], "revision": r["revision"], "summary": r["summary"]} for r in self.heart])
            return self.reply(route, 200, self.heart)
        if path == "/rest/v1/checklist_daily":
            return self.reply(route, 200, [])

        # ── 직원 RPC ──
        if path.startswith("/rest/v1/rpc/guardian_staff_"):
            if not is_staff:
                self.bad.append("staff RPC without staff token " + path)
                return self.reply(route, 401, {"message": "staff only"})
            name = path.rsplit("/", 1)[-1]
            with self.lock:
                if name == "guardian_staff_create_pet":
                    if not (body or {}).get("p_last4", "").isdigit() or len(body.get("p_last4", "")) != 4:
                        return self.reply(route, 400, {"message": "invalid_last4"})
                    p = self.seed_pet(body["p_pet_name"], body["p_last4"],
                                      guardian_label=body.get("p_guardian_label", ""), species=body.get("p_species", "dog"),
                                      breed=body.get("p_breed", ""), birth_year=body.get("p_birth_year", ""),
                                      sex=body.get("p_sex", ""), chart_no=body.get("p_chart_no", ""))
                    return self.reply(route, 200, {"ok": True, "access_token": p["access_token"], "pet": self.pet_json(p)})
                p = self.pets.get((body or {}).get("p_pet_id"))
                if not p:
                    return self.reply(route, 404, {"message": "not_found"})
                if name == "guardian_staff_rotate_token":
                    p["access_token"] = secrets.token_hex(24)
                    self.drop_sessions(p["id"])
                    return self.reply(route, 200, {"ok": True, "id": p["id"], "access_token": p["access_token"]})
                if name == "guardian_staff_set_pin":
                    p["pin"] = body["p_last4"]
                    p["failed_attempts"] = 0
                    p["locked_until"] = 0.0
                    self.drop_sessions(p["id"])
                    return self.reply(route, 200, {"ok": True, "id": p["id"]})
                if name == "guardian_staff_set_active":
                    p["active"] = bool(body.get("p_active"))
                    if not p["active"]:
                        self.drop_sessions(p["id"])
                    return self.reply(route, 200, {"ok": True, "id": p["id"], "active": p["active"]})
            return self.reply(route, 404, {"message": "unknown"})

        # ── 보호자 RPC (anon · Authorization 없음) ──
        if path.startswith("/rest/v1/rpc/guardian_"):
            name = path.rsplit("/", 1)[-1]
            if name.startswith("guardian_staff_"):
                return self.reply(route, 401, {"message": "staff only"})
            if auth:
                self.bad.append("guardian RPC with Authorization header " + path)
            with self.lock:
                return self.guardian_rpc(route, name, body or {})

        # ── 직원 테이블 CRUD ──
        if path.startswith("/rest/v1/guardian_"):
            if not is_staff:
                self.bad.append("anon direct table call " + path)
                return self.reply(route, 401, {"message": "permission denied"})
            return self.staff_table(route, m, path, q, body)

        self.bad.append("unhandled " + m + " " + path)
        return self.reply(route, 404, {"message": "not found"})

    def guardian_rpc(self, route, name, b):
        now = time.time()
        if name == "guardian_verify":
            tok, pin = b.get("p_token", ""), str(b.get("p_last4", ""))
            p = next((x for x in self.pets.values() if x["access_token"] == tok), None)
            if not p or not p["active"]:
                return self.reply(route, 200, {"ok": False, "error": "invalid"})
            if p["locked_until"] > now:
                return self.reply(route, 200, {"ok": False, "error": "locked", "retry_after": int(p["locked_until"] - now + 0.999)})
            if p["locked_until"] and p["locked_until"] <= now:
                p["locked_until"], p["failed_attempts"] = 0.0, 0
            if pin != p["pin"]:
                p["failed_attempts"] += 1
                if p["failed_attempts"] >= 5:
                    p["failed_attempts"] = 0
                    p["locked_until"] = now + 900
                    return self.reply(route, 200, {"ok": False, "error": "locked", "retry_after": 900})
                return self.reply(route, 200, {"ok": False, "error": "invalid", "attempts_left": 5 - p["failed_attempts"]})
            p["failed_attempts"], p["locked_until"] = 0, 0.0
            sess = secrets.token_hex(32)
            exp = datetime.now(timezone.utc) + timedelta(days=30)
            self.sessions[sess] = {"pet_id": p["id"], "created": now, "expires_at": exp.timestamp(), "expires": iso(exp)}
            return self.reply(route, 200, {"ok": True, "session_token": sess, "expires_at": iso(exp), "pet": self.pet_json(p)})
        sess = b.get("p_session", "")
        s = self.sessions.get(sess)
        pet = self.pets.get(s["pet_id"]) if s else None
        if not s or s["expires_at"] <= now or not pet or not pet["active"]:
            if name == "guardian_logout":
                return self.reply(route, 200, {"ok": True})
            return self.reply(route, 200, {"ok": False, "error": "session" if name == "guardian_portal_load" else "not_found"})
        if name == "guardian_logout":
            self.sessions.pop(sess, None)
            return self.reply(route, 200, {"ok": True})
        if name == "guardian_portal_load":
            def rmeta(r):
                return {k: r[k] for k in ("id", "kind", "title", "summary", "exam_date", "content_type", "file_name", "mime_type", "file_size", "created_at")}
            def xmeta(r):
                return {k: r[k] for k in ("id", "kind", "title", "record_date", "next_due", "memo", "created_at")}
            def dmeta(r):
                return {k: r[k] for k in ("id", "doc_type", "title", "doc_date", "file_name", "mime_type", "file_size", "memo", "created_at")}
            rep = sorted([r for r in self.reports.values() if r["pet_id"] == pet["id"]],
                         key=lambda r: (r["exam_date"] or "", r["created_at"]), reverse=True)
            rec = sorted([r for r in self.records.values() if r["pet_id"] == pet["id"]],
                         key=lambda r: (r["record_date"], r["created_at"]), reverse=True)
            doc = sorted([r for r in self.docs.values() if r["pet_id"] == pet["id"]],
                         key=lambda r: (r["doc_date"] or "", r["created_at"]), reverse=True)
            return self.reply(route, 200, {"ok": True, "server_time": iso(datetime.now(timezone.utc)),
                                           "session_expires_at": s["expires"], "pet": self.pet_json(pet),
                                           "reports": [rmeta(r) for r in rep], "records": [xmeta(r) for r in rec],
                                           "docs": [dmeta(r) for r in doc]})
        if name == "guardian_get_report":
            r = self.reports.get(b.get("p_report_id"))
            if not r or r["pet_id"] != pet["id"]:
                return self.reply(route, 200, {"ok": False, "error": "not_found"})
            return self.reply(route, 200, {"ok": True, "id": r["id"], "kind": r["kind"], "title": r["title"], "summary": r["summary"],
                                           "exam_date": r["exam_date"], "content_type": r["content_type"],
                                           "html_content": r.get("html_content"), "file_b64": r.get("file_b64"),
                                           "file_name": r["file_name"], "mime_type": r["mime_type"], "file_size": r["file_size"]})
        if name == "guardian_get_doc":
            d = self.docs.get(b.get("p_doc_id"))
            if not d or d["pet_id"] != pet["id"]:
                return self.reply(route, 200, {"ok": False, "error": "not_found"})
            return self.reply(route, 200, {"ok": True, "id": d["id"], "doc_type": d["doc_type"], "title": d["title"],
                                           "doc_date": d["doc_date"], "file_name": d["file_name"], "mime_type": d["mime_type"],
                                           "file_size": d["file_size"], "memo": d["memo"], "content_b64": d["content_b64"]})
        return self.reply(route, 404, {"message": "unknown rpc"})

    def staff_table(self, route, m, path, q, body):
        table = path.split("/")[-1]
        def eqid(params):
            raw = (q.get("id") or [""])[0]
            return raw[3:] if raw.startswith("eq.") else ""
        def eqpet(params):
            raw = (q.get("pet_id") or [""])[0]
            return raw[3:] if raw.startswith("eq.") else ""
        now_iso = iso(datetime.now(timezone.utc))
        if table == "guardian_pets":
            if m == "GET":
                rows = list(self.pets.values())
                pid = eqid(q)
                if pid:
                    rows = [x for x in rows if x["id"] == pid]
                out = []
                for p in sorted(rows, key=lambda x: x["created_at"], reverse=True):
                    out.append({k: p[k] for k in ("id", "pet_name", "species", "breed", "birth_year", "sex",
                                                  "guardian_label", "chart_no", "active", "created_at", "access_token")})
                return self.reply(route, 200, out)
            if m == "PATCH":
                p = self.pets.get(eqid(q))
                if not p:
                    return self.reply(route, 404, {"message": "not_found"})
                for k in ("guardian_label", "pet_name", "species", "breed", "birth_year", "sex", "chart_no"):
                    if k in (body or {}):
                        p[k] = body[k]
                return self.reply(route, 204, None)
            return self.reply(route, 405, {"message": "method"})
        if table == "guardian_reports":
            if m == "GET":
                pid = eqpet(q)
                rows = [r for r in self.reports.values() if not pid or r["pet_id"] == pid]
                sr = (q.get("source_ref") or [""])[0]
                if sr.startswith("like."):
                    pat = sr[5:]
                    rows = [r for r in rows if (str(r.get("source_ref") or "").startswith(pat[:-1]) if pat.endswith("*") else r.get("source_ref") == pat)]
                rows.sort(key=lambda r: (r["exam_date"] or "9999", r["created_at"]), reverse=True)
                return self.reply(route, 200, [{k: r.get(k) for k in ("id", "pet_id", "kind", "title", "summary", "exam_date", "content_type",
                                                                     "file_name", "mime_type", "file_size", "source_ref", "created_at")} for r in rows])
            if m == "POST":
                rid = str(uuid.uuid4())
                r = {"id": rid, "pet_id": body["pet_id"], "kind": body["kind"], "title": body["title"],
                     "summary": body.get("summary", ""), "exam_date": body.get("exam_date"),
                     "content_type": body["content_type"], "html_content": body.get("html_content"),
                     "file_b64": body.get("file_b64"), "file_name": body.get("file_name", ""),
                     "mime_type": body.get("mime_type", ""), "file_size": body.get("file_size", 0),
                     "source_ref": body.get("source_ref", ""), "created_at": now_iso}
                self.reports[rid] = r
                return self.reply(route, 201, None)
            if m == "DELETE":
                rid = eqid(q)
                if rid not in self.reports:
                    return self.reply(route, 404, {})
                del self.reports[rid]
                return self.reply(route, 204, None)
        if table == "guardian_records":
            if m == "GET":
                pid = eqpet(q)
                rows = [r for r in self.records.values() if not pid or r["pet_id"] == pid]
                rows.sort(key=lambda r: (r["record_date"], r["created_at"]), reverse=True)
                return self.reply(route, 200, [{k: r.get(k) for k in ("id", "pet_id", "kind", "title", "record_date", "next_due", "memo", "created_at")} for r in rows])
            if m == "POST":
                items = body if isinstance(body, list) else [body]
                for item in items:
                    rid = str(uuid.uuid4())
                    self.records[rid] = {"id": rid, "pet_id": item["pet_id"], "kind": item["kind"], "title": item["title"],
                                         "record_date": item["record_date"], "next_due": item.get("next_due"),
                                         "memo": item.get("memo", ""), "created_at": now_iso}
                return self.reply(route, 201, None)
            if m == "PATCH":
                rid = eqid(q)
                r = self.records.get(rid)
                if not r:
                    return self.reply(route, 404, {})
                for k in ("kind", "title", "record_date", "next_due", "memo"):
                    if k in (body or {}):
                        r[k] = body[k]
                return self.reply(route, 204, None)
            if m == "DELETE":
                rid = eqid(q)
                if rid not in self.records:
                    return self.reply(route, 404, {})
                del self.records[rid]
                return self.reply(route, 204, None)
        if table == "guardian_docs":
            if m == "GET":
                rows = [r for r in self.docs.values() if r["pet_id"] == eqpet(q)]
                rows.sort(key=lambda r: (r["doc_date"] or "9999", r["created_at"]), reverse=True)
                return self.reply(route, 200, [{k: r[k] for k in ("id", "doc_type", "title", "doc_date", "file_name", "mime_type", "file_size", "memo", "created_at")} for r in rows])
            if m == "POST":
                did = str(uuid.uuid4())
                self.docs[did] = {"id": did, "pet_id": body["pet_id"], "doc_type": body["doc_type"], "title": body["title"],
                                  "doc_date": body.get("doc_date"), "file_name": body["file_name"],
                                  "mime_type": body["mime_type"], "file_size": body["file_size"],
                                  "content_b64": body["content_b64"], "memo": body.get("memo", ""), "created_at": now_iso}
                return self.reply(route, 201, None)
            if m == "DELETE":
                did = eqid(q)
                if did not in self.docs:
                    return self.reply(route, 404, {})
                del self.docs[did]
                return self.reply(route, 204, None)
        return self.reply(route, 404, {"message": "table " + table})


def make_staff_session_script(origin):
    session = {"access_token": STAFF_TOKEN, "refresh_token": "mock-refresh",
               "expires_at": time.time() + 3600, "user": {"id": STAFF_ID, "email": "doctor@wecare.vet"}}
    value = {"url": DB, "anonKey": PUBLISH_KEY, "email": "doctor@wecare.vet", "session": session}
    return ("try { if (location.origin === %s) localStorage.setItem(%s, %s); } catch (e) {}"
            % (json.dumps(origin), json.dumps(SHARED), json.dumps(json.dumps(value, ensure_ascii=False))))


def wait_text(page, selector, needle, timeout=8000):
    page.wait_for_function(
        "(args) => { const el = document.querySelector(args.s); return !!el && el.textContent.includes(args.t); }",
        arg={"s": selector, "t": needle}, timeout=timeout)


def make_png_bytes(w, h, color=(200, 60, 60)):
    try:
        from PIL import Image
        buf = io.BytesIO()
        Image.new("RGB", (w, h), color).save(buf, format="PNG")
        return buf.getvalue()
    except Exception:
        return None


def xl_serial(d):
    return (d - date(1899, 12, 30)).days


def make_xlsx(rows):
    """rows: [[(value, 's'|'n'), ...], ...] → 최소 .xlsx 바이트 (deflate). 브라우저의 최소 XLSX 리더 검증용."""
    import zipfile
    from xml.sax.saxutils import escape as xesc
    shared = []

    def sidx(v):
        if v not in shared:
            shared.append(v)
        return shared.index(v)

    sheet_rows = []
    for r_i, row in enumerate(rows, start=1):
        cells = []
        for c_i, (val, typ) in enumerate(row):
            n = c_i
            ref = ""
            while True:
                ref = chr(65 + (n % 26)) + ref
                n = n // 26 - 1
                if n < 0:
                    break
            if typ == "n":
                cells.append('<c r="%s%d"><v>%s</v></c>' % (ref, r_i, val))
            else:
                cells.append('<c r="%s%d" t="s"><v>%d</v></c>' % (ref, r_i, sidx(str(val))))
        sheet_rows.append('<row r="%d">%s</row>' % (r_i, "".join(cells)))
    ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    sheet = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
             '<worksheet xmlns="%s"><sheetData>%s</sheetData></worksheet>' % (ns, "".join(sheet_rows)))
    ss = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<sst xmlns="%s" count="%d" uniqueCount="%d">%s</sst>'
          % (ns, len(shared), len(shared), "".join("<si><t>%s</t></si>" % xesc(v) for v in shared)))
    wb = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<workbook xmlns="%s" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
          '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>' % ns)
    rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
            '</Relationships>')
    ct = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Default Extension="xml" ContentType="application/xml"/>'
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
          '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
          '</Types>')
    root_rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                 '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                 '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
                 '</Relationships>')
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", ct)
        z.writestr("_rels/.rels", root_rels)
        z.writestr("xl/workbook.xml", wb)
        z.writestr("xl/_rels/workbook.xml.rels", rels)
        z.writestr("xl/sharedStrings.xml", ss)
        z.writestr("xl/worksheets/sheet1.xml", sheet)
    return buf.getvalue()


def heart_draft_payload2():
    p = heart_draft_payload()
    p["visits"][-1]["date"] = "2026-12-20"
    p["visits"][-1]["la"] = "31.0"
    return p


def main():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(ROOT)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    origin = "http://127.0.0.1:%d" % httpd.server_port
    fake = FakeSupabase(origin)
    console_errors = []
    page_errors = []

    def watch(page, tag):
        page.on("pageerror", lambda err: page_errors.append(f"{tag}: {err}"))
        page.on("console", lambda m: console_errors.append(f"{tag}: {m.text}") if m.type == "error" else None)

    try:
        with sync_playwright() as pl:
            browser = pl.chromium.launch(args=["--disable-gpu"])

            # ──────────────────────────────────────────────────────
            # 0. 직원 로그인 없이 staff-guardian.html 접근 → 차단
            # ──────────────────────────────────────────────────────
            ctx0 = browser.new_context(viewport={"width": 1280, "height": 900})
            ctx0.route("**/*", fake.intercept)
            p0 = ctx0.new_page()
            watch(p0, "noauth")
            p0.goto(origin + "/staff-guardian.html", wait_until="load")
            p0.wait_for_selector("#noAuth", state="visible")
            check_true("A0 직원 로그인 없으면 차단 화면", p0.is_visible("#noAuth") and not p0.is_visible("#staffApp"))
            check("A0 비로그인 상태 Supabase 요청 0", len(fake.calls), 0)
            check_true("A0 직원 화면 문구", "직원 로그인이 필요합니다" in p0.inner_text("#noAuth"))
            ctx0.close()

            # ──────────────────────────────────────────────────────
            # A. 스태프 관리 화면 (1440)
            # ──────────────────────────────────────────────────────
            ctxs = browser.new_context(viewport={"width": 1440, "height": 900}, service_workers="block")
            ctxs.grant_permissions(["clipboard-read", "clipboard-write"])
            ctxs.add_init_script(make_staff_session_script(origin))
            ctxs.route("**/*", fake.intercept)
            ctxs.route_web_socket("wss://" + SUPA_HOST + "/**", lambda ws: None)
            ps = ctxs.new_page()
            watch(ps, "staff")

            # staff.html 카드 1개 확인
            ps.goto(origin + "/staff.html", wait_until="load")
            card = ps.locator('a[href="staff-guardian.html"]')
            check("A1 staff.html 마이 위케어 관리 카드 1개", card.count(), 1)
            check_true("A1 카드 문구", "마이 위케어 관리" in card.inner_text() and "링크 발급" in card.inner_text())
            check_true("A1 staff.html 1440 가로 넘침 0", ps.evaluate("document.documentElement.scrollWidth <= innerWidth"))

            ps.goto(origin + "/staff-guardian.html", wait_until="load")
            ps.wait_for_selector("#staffApp", state="visible")
            check_true("A2 직원 확인 후 앱 열림", ps.is_visible("#staffApp") and not ps.is_visible("#noAuth"))
            check("A2 직원 이름 표시", ps.inner_text("#staffWho"), "박성수 선생님")
            check_true("A2 is_staff 먼저 확인", any(c["path"] == "/rest/v1/rpc/is_staff" for c in fake.calls_from("staff")))

            # 등록 폼 검증 → 실패 → 성공
            ps.click("#newPetBtn")
            ps.wait_for_selector("#petDialog[open]")
            ps.fill("#pfLast4", "12")
            ps.fill("#pfName", "코코")
            ps.click("#pfSubmit")
            check("A3 뒤4자리 2자리 거부", ps.inner_text("#pfError"), "휴대폰 뒤 4자리(숫자 4자리)를 입력해 주세요.")
            ps.fill("#pfGuardian", "테스트 엄마")
            ps.fill("#pfLast4", "2468")
            ps.fill("#pfBreed", "말티즈")
            ps.fill("#pfBirth", "2020")
            ps.select_option("#pfSex", "중성화 수컷")
            ps.fill("#pfChart", "0001")
            ps.click("#pfSubmit")
            ps.wait_for_function("!document.querySelector('#petDialog').open")
            ps.wait_for_selector("#petPanel", state="visible")
            check("A3 등록 후 반려동물 이름", ps.inner_text("#selPetName"), "코코")
            link1 = ps.inner_text("#linkBox")
            token1 = link1.split("?t=")[-1] if "?t=" in link1 else ""
            check_true("A3 전용 링크 48자 hex", link1.startswith(GUARDIAN_BASE) and len(token1) == 48 and all(c in "0123456789abcdef" for c in token1), link1)
            check_true("A3 링크는 guardian.html?t=", link1 == GUARDIAN_BASE + token1)
            petA = next(p for p in fake.pets.values() if p["pet_name"] == "코코")
            check("A3 서버에 bcrypt 아님(평문 pin 미저장 확인용 fake)", token1, petA["access_token"])
            check_true("A3 메타 표시", "테스트 엄마" in ps.inner_text("#selPetMeta") and "말티즈" in ps.inner_text("#selPetMeta") and "2020년생" in ps.inner_text("#selPetMeta"))

            # 링크 복사 · 카톡 안내문 복사
            ps.click("#copyLinkBtn")
            wait_text(ps, "#staffToast", "링크를 복사했습니다")
            clip_link = ps.evaluate("navigator.clipboard.readText()")
            check("A4 링크 복사", clip_link, link1)
            ps.click("#copyKakaoBtn")
            wait_text(ps, "#staffToast", "카톡 안내문을 복사했습니다")
            kakao = ps.evaluate("navigator.clipboard.readText()")
            check_true("A4 카톡 안내문 표준 병원 톤", kakao.startswith("[위케어동물의료센터] 코코의 마이 위케어 링크가 준비됐습니다.")
                       and link1 in kakao and "031-994-6346" in kakao, kakao)
            check_true("A4 카톡 안내문에 블로그 문체·과장 없음", "!!" not in kakao and "ㅋ" not in kakao and "요즘" not in kakao)

            # 보고서 — 클라우드 심장보고서 원클릭 가져오기
            ps.wait_for_selector("#heartCloudList [data-heart-import]")
            heart_rows = ps.locator("#heartCloudList .cloud-row")
            check("A5 완료된 심장보고서만 목록(1건)", heart_rows.count(), 1)
            check_true("A5 완료 초안 이름·날짜", "코코" in heart_rows.first.inner_text() and "2026-12-12" in heart_rows.first.inner_text())
            check("A5 완료된 검진서만 목록(1건)", ps.locator("#checkupCloudList .cloud-row").count(), 1)
            check_true("A5 검진서 클라우드 목록은 작성기 열기 링크", ps.locator("#checkupCloudList a[href='checkup.html']").count() == 1)
            ps.click("#heartCloudList [data-heart-import]")
            ps.wait_for_selector("#reportPending", state="visible")
            check_true("A5 가져오기 → 제목·날짜·요약 자동 채움",
                       ps.input_value("#reportTitle") == "코코 심장보고서" and ps.input_value("#reportDate") == "2026-12-12"
                       and "MMVD B2" in ps.input_value("#reportSummary"),
                       (ps.input_value("#reportTitle"), ps.input_value("#reportDate"), ps.input_value("#reportSummary")))
            srcdoc = ps.evaluate("document.querySelector('#reportPreview').srcdoc")
            check_true("A5 미리보기 = 작성기 HTML(글꼴 절대경로·MMVD·삼첨판)", len(srcdoc) > 20000 and 'href="https://wecarevet.github.io/wecarevet/fonts/checkup/ui.css"' in srcdoc
                       and "MMVD" in srcdoc and "삼첨판" in srcdoc, len(srcdoc))
            check("A5 미리보기 iframe sandbox", ps.get_attribute("#reportPreview", "sandbox"), "")
            ps.fill("#reportSummary", "MMVD B2 · 6개월 후 재검")
            ps.click("#reportSubmit")
            ps.wait_for_function("document.querySelector('#reportCount').textContent === '1'")
            rep_saved = next(r for r in fake.reports.values() if r["pet_id"] == petA["id"])
            check_true("A5 POST guardian_reports(html·heart·source_ref)", rep_saved["kind"] == "heart" and rep_saved["content_type"] == "html"
                       and rep_saved["title"] == "코코 심장보고서" and rep_saved["exam_date"] == "2026-12-12"
                       and rep_saved["summary"] == "MMVD B2 · 6개월 후 재검" and rep_saved["source_ref"].startswith("heart:")
                       and len(rep_saved["html_content"]) > 20000
                       and any(c["method"] == "POST" and c["path"] == "/rest/v1/guardian_reports" and c["prefer"] == "return=minimal"
                               for c in fake.calls_from("staff")), rep_saved["source_ref"])

            # 보고서 — HTML 파일 직접 업로드
            html_upload = "<!doctype html><html lang='ko'><head><meta charset='utf-8'></head><body><h1>업로드 검진서</h1><p>정상 소견</p></body></html>"
            ps.set_input_files("#reportFile", {"name": "업로드검진서.html", "mimeType": "text/html", "buffer": html_upload.encode()})
            ps.wait_for_selector("#reportPending", state="visible")
            ps.select_option("#reportKind", "checkup")
            ps.fill("#reportDate", "2026-12-18")
            ps.fill("#reportTitle", "업로드 검진서")
            ps.fill("#reportSummary", "전체 항목 정상")
            check_true("A6 HTML 파일 미리보기", ps.evaluate("document.querySelector('#reportPreview').srcdoc").startswith("<!doctype html>"))
            ps.click("#reportSubmit")
            ps.wait_for_function("document.querySelector('#reportCount').textContent === '2'")

            # 보고서 — PDF 파일 직접 업로드
            ps.set_input_files("#reportFile", {"name": "검진결과.pdf", "mimeType": "application/pdf", "buffer": PDF_BYTES})
            ps.wait_for_selector("#reportPdfNote", state="visible")
            check_true("A6 PDF 선택 시 안내", "검진결과.pdf" in ps.inner_text("#reportPdfNote") and "PDF" in ps.inner_text("#reportPdfNote"))
            ps.select_option("#reportKind", "checkup")
            ps.fill("#reportDate", "2026-12-10")
            ps.fill("#reportTitle", "테스트 검진 PDF")
            ps.fill("#reportSummary", "심장·복부 정상")
            ps.click("#reportSubmit")
            ps.wait_for_function("document.querySelector('#reportCount').textContent === '3'")
            pdf_rep = next(r for r in fake.reports.values() if r["title"] == "테스트 검진 PDF")
            import base64
            check("A6 PDF base64 원본 보존", base64.b64decode(pdf_rep["file_b64"]), PDF_BYTES)
            check_true("A6 보고서 목록 3건(HTML·PDF 배지)", "PDF" in ps.inner_text("#staffReportList") and "HTML" in ps.inner_text("#staffReportList"))

            # 접종·내원 기록
            ps.click("#stabRecords")
            ps.wait_for_selector("#stPanelRecords", state="visible")
            ps.select_option("#recordKind", "vaccine")
            ps.fill("#recordTitle", "종합백신 (DHPPL)")
            ps.fill("#recordDate", "2026-12-01")
            ps.fill("#recordNext", "2027-12-01")
            ps.fill("#recordMemo", "연 1회")
            ps.click("#recordSubmit")
            ps.wait_for_function("document.querySelector('#recordCount').textContent === '1'")
            ps.select_option("#recordKind", "heartworm")
            ps.fill("#recordTitle", "심장사상충 예방")
            ps.fill("#recordDate", "2026-12-05")
            ps.fill("#recordNext", "2027-01-05")
            ps.fill("#recordMemo", "매월 1회")
            ps.click("#recordSubmit")
            ps.wait_for_function("document.querySelector('#recordCount').textContent === '2'")
            ps.select_option("#recordKind", "visit")
            ps.fill("#recordTitle", "정기 재진")
            ps.fill("#recordDate", "2026-12-20")
            ps.fill("#recordMemo", "심초음파 재검")
            ps.click("#recordSubmit")
            ps.wait_for_function("document.querySelector('#recordCount').textContent === '3'")
            check_true("A7 기록 3건 표시", "종합백신" in ps.inner_text("#staffRecordList") and "심장사상충 예방" in ps.inner_text("#staffRecordList")
                       and "정기 재진" in ps.inner_text("#staffRecordList"))
            # 수정
            row_vac = ps.locator("#staffRecordList .st-row-item", has_text="종합백신")
            row_vac.locator("[data-edit-record]").click()
            check("A7 수정 폼 제목", ps.input_value("#recordTitle"), "종합백신 (DHPPL)")
            ps.fill("#recordMemo", "연 1회 · 수정")
            ps.click("#recordSubmit")
            ps.wait_for_function("document.querySelector('#staffRecordList').textContent.includes('연 1회 · 수정')")
            check_true("A7 수정 저장 후 목록 갱신", any(r["memo"] == "연 1회 · 수정" for r in fake.records.values()))
            # 삭제 (정기 재진)
            ps.once("dialog", lambda d: d.accept())
            row_visit = ps.locator("#staffRecordList .st-row-item", has_text="정기 재진")
            row_visit.locator("[data-del-record]").click()
            ps.wait_for_function("document.querySelector('#recordCount').textContent === '2'")
            check("A7 삭제 후 기록 2건", len([r for r in fake.records.values() if r["pet_id"] == petA["id"]]), 2)

            # 보험 서류 — PDF · PNG · 큰 이미지 자동 리사이즈
            ps.click("#stabDocs")
            ps.wait_for_selector("#stPanelDocs", state="visible")
            ps.select_option("#docType", "receipt")
            ps.fill("#docTitle", "12월 진료비 영수증")
            ps.fill("#docDate", "2026-12-20")
            ps.fill("#docMemo", "보험 청구용")
            ps.set_input_files("#docFile", {"name": "영수증.pdf", "mimeType": "application/pdf", "buffer": PDF_BYTES})
            ps.click("#docSubmit")
            ps.wait_for_function("document.querySelector('#docCount').textContent === '1'")
            doc_pdf = next(d for d in fake.docs.values() if d["title"] == "12월 진료비 영수증")
            check("A8 PDF 서류 base64 원본 보존", base64.b64decode(doc_pdf["content_b64"]), PDF_BYTES)
            check_true("A8 PDF 서류 메타", doc_pdf["mime_type"] == "application/pdf" and doc_pdf["doc_type"] == "receipt" and doc_pdf["memo"] == "보험 청구용")
            # 작은 PNG
            ps.select_option("#docType", "opinion")
            ps.fill("#docTitle", "소견서 스캔")
            ps.fill("#docDate", "2026-12-21")
            ps.set_input_files("#docFile", {"name": "소견서.png", "mimeType": "image/png", "buffer": base64.b64decode(PNG_1X1)})
            ps.click("#docSubmit")
            ps.wait_for_function("document.querySelector('#docCount').textContent === '2'")
            doc_png = next(d for d in fake.docs.values() if d["title"] == "소견서 스캔")
            check_true("A8 작은 이미지 원본 유지(PNG)", doc_png["mime_type"] == "image/png" and base64.b64decode(doc_png["content_b64"]) == base64.b64decode(PNG_1X1))
            # 큰 이미지(2200x1100) → 자동 리사이즈(최대 2000px JPEG)
            big_png = make_png_bytes(2200, 1100)
            if big_png:
                ps.select_option("#docType", "diagnosis")
                ps.fill("#docTitle", "진단서 큰 사진")
                ps.fill("#docDate", "2026-12-22")
                ps.set_input_files("#docFile", {"name": "진단서 큰사진.png", "mimeType": "image/png", "buffer": big_png})
                check_true("A8 자동 리사이즈 옵션 기본 켜짐", ps.is_checked("#docResize"))
                ps.click("#docSubmit")
                ps.wait_for_function("document.querySelector('#docCount').textContent === '3'")
                doc_big = next(d for d in fake.docs.values() if d["title"] == "진단서 큰 사진")
                check_true("A8 큰 이미지 JPEG·이름 .jpg 로 줄임", doc_big["mime_type"] == "image/jpeg" and doc_big["file_name"].endswith(".jpg")
                           and 0 < doc_big["file_size"] <= 10 * 1024 * 1024, (doc_big["mime_type"], doc_big["file_name"], doc_big["file_size"]))
                try:
                    from PIL import Image
                    im = Image.open(io.BytesIO(base64.b64decode(doc_big["content_b64"])))
                    check("A8 리사이즈 최대 2000px", (im.width, im.height), (2000, 1000))
                except ImportError:
                    pass
            else:
                print("SKIP A8 리사이즈(PIL 없음)")

            # 스크린샷 staff-guardian-1440.png (보고서 탭 = 공개 목록 + 클라우드 가져오기 + 폼)
            ps.click("#stabReports")
            ps.wait_for_selector("#stPanelReports", state="visible")
            ps.evaluate("window.scrollTo(0,0)")
            ps.wait_for_function("!document.querySelector('#staffToast').classList.contains('show')")
            ps.wait_for_timeout(300)
            ps.screenshot(path=str(DOWNLOADS / "staff-guardian-1440.png"))
            check_true("A9 staff-guardian 1440 가로 넘침 0", ps.evaluate("document.documentElement.scrollWidth <= innerWidth"))

            # ──────────────────────────────────────────────────────
            # B. 보호자 앱 (360)
            # ──────────────────────────────────────────────────────
            ctxg = browser.new_context(viewport={"width": 360, "height": 800}, service_workers="block")
            ctxg.grant_permissions(["clipboard-read", "clipboard-write"])
            ctxg.route("**/*", fake.intercept)
            ctxg.route_web_socket("wss://" + SUPA_HOST + "/**", lambda ws: None)
            pg = ctxg.new_page()
            watch(pg, "guardian")

            # B1 링크 없음
            fake.reset_calls()
            pg.goto(origin + "/guardian.html", wait_until="load")
            pg.wait_for_selector("#scrLinkNeeded", state="visible")
            check_true("B1 링크 없으면 안내 화면만", pg.is_visible("#scrLinkNeeded") and not pg.is_visible("#scrLogin") and not pg.is_visible("#scrPortal"))
            check_true("B1 안내 문구·전화", "전용 링크" in pg.inner_text("#scrLinkNeeded") and "031-994-6346" in pg.inner_text("#scrLinkNeeded"))
            check("B1 링크 없음 → Supabase 요청 0", len(fake.calls), 0)
            check_true("B1 noindex 메타·manifest", pg.locator('meta[name="robots"]').get_attribute("content") == "noindex, nofollow"
                       and pg.locator('link[rel="manifest"]').get_attribute("href") == "manifest-guardian.webmanifest")
            check_true("B1 360 가로 넘침 0", pg.evaluate("document.documentElement.scrollWidth <= innerWidth"))

            # B2 형식은 맞는 모르는 토큰 → 로그인 화면, 잘못된 PIN
            pg.goto(origin + "/guardian.html?t=" + "a" * 48, wait_until="load")
            pg.wait_for_selector("#scrLogin", state="visible")
            check_true("B2 모르는 토큰은 로그인 화면(존재 여부 비노출)", pg.is_visible("#scrLogin") and not pg.is_visible("#scrPortal"))
            pg.locator(".g-pin-box").nth(0).click()
            pg.keyboard.type("0000")
            pg.wait_for_function("document.querySelector('#loginMsg').textContent.length > 0")
            check_true("B2 모르는 토큰 + PIN → 일반 오류", "일치하지 않습니다" in pg.inner_text("#loginMsg"))
            check_true("B2 입력 비운 뒤 재입력 가능", all(x == "" for x in pg.eval_on_selector_all(".g-pin-box", "els => els.map(e => e.value)")))

            # B3 실제 토큰 → 로그인 화면 스크린샷
            pg.goto(origin + "/guardian.html?t=" + token1, wait_until="load")
            pg.wait_for_selector("#scrLogin", state="visible")
            check_true("B3 PIN 4칸·큰 버튼", pg.locator(".g-pin-box").count() == 4 and pg.is_visible("#pinSubmit"))
            check_true("B3 PIN 첫 칸 inputmode numeric", pg.locator(".g-pin-box").nth(0).get_attribute("inputmode") == "numeric")
            pg.screenshot(path=str(DOWNLOADS / "guardian-login-360.png"))

            # B4 잘못된 PIN 4회 → 안내, 5회째 잠금
            pg.locator(".g-pin-box").nth(0).click()
            for i in range(1, 5):
                pg.keyboard.type("0000")
                pg.wait_for_function("(n) => document.querySelector('#loginMsg').textContent.includes(n + '번 더')", arg=5 - i)
                check(f"B4 오입력 {i}회 → 남은 횟수 {5 - i}", True, True)
            pg.keyboard.type("0000")
            pg.wait_for_function("document.querySelector('#loginMsg').textContent.includes('입력 횟수를 초과해')")
            check_true("B4 5회째 15분 잠금 문구·카운트다운", ("15:00" in pg.inner_text("#loginMsg") or "14:5" in pg.inner_text("#loginMsg"))
                       and "입력 횟수를 초과해" in pg.inner_text("#loginMsg"), pg.inner_text("#loginMsg"))
            check_true("B4 잠금 중 입력·버튼 비활성", pg.eval_on_selector_all(".g-pin-box", "els => els.every(e => e.disabled)") and pg.is_disabled("#pinSubmit"))
            check_true("B4 서버에도 잠금 저장(fake)", fake.pets[petA["id"]]["locked_until"] > time.time() + 800)

            # 잠금 해제(시간 경과 가정) → 새로고침 후 정상 PIN 로그인
            fake.unlock(petA["id"])
            pg.goto(origin + "/guardian.html?t=" + token1, wait_until="load")
            pg.wait_for_selector("#scrLogin", state="visible")
            pg.locator(".g-pin-box").nth(0).click()
            pg.keyboard.type("2468")
            pg.wait_for_selector("#scrPortal", state="visible")
            check("B5 로그인 후 반려동물 이름", pg.inner_text("#petName"), "코코")
            check_true("B5 프로필 메타", "강아지 · 말티즈 · 2020년생 (약 6살) · 중성화 수컷" in pg.inner_text("#petMeta"), pg.inner_text("#petMeta"))
            check_true("B5 보호자 호칭 태그", "테스트 엄마 보호자" in pg.inner_text("#petTags"))
            check_true("B5 로그인 후 상단 로그아웃·하단 탭 표시", pg.is_visible("#logoutBtn") and pg.is_visible("#gTabs"))
            check_true("B5 4개 탭", pg.locator("#gTabs .g-tab").count() == 4)

            # B6 홈 — D-day · 최근 보고서 · 최근 서류
            due_cards = pg.locator("#dueCards .due-card")
            check("B6 다음 예정 카드 2건", due_cards.count(), 2)
            due_text = pg.inner_text("#dueCards")
            d_jan = (date(2027, 1, 5) - date.today()).days
            check_true("B6 가장 가까운 심장사상충 D-day", "심장사상충" in due_text and f"D-{d_jan}" in due_text, due_text)
            check_true("B6 홈 최근 보고서 카드", pg.is_visible("#homeLatestReport") and "업로드 검진서" in pg.inner_text("#homeLatestReport"), pg.inner_text("#homeLatestReport"))
            check_true("B6 홈 최근 보험 서류 카드", pg.is_visible("#homeLatestDoc") and "진단서 큰 사진" in pg.inner_text("#homeLatestDoc"), pg.inner_text("#homeLatestDoc"))
            check_true("B6 병원 연락처·길찾기", "031-994-6346" in pg.inner_text(".clinic-card") and pg.locator('.clinic-card a[href^="tel:031-994-6346"]').count() == 1
                       and pg.locator('.clinic-card a[target="_blank"]').count() == 1)
            pg.screenshot(path=str(DOWNLOADS / "guardian-home-360.png"))

            # B7 보고서 탭
            pg.click('#gTabs [data-tab="reports"]')
            pg.wait_for_selector("#panelReports", state="visible")
            check("B7 보고서 목록 3건", pg.locator("#reportList .item-card").count(), 3)
            check_true("B7 종류 배지·PDF 배지", "심장보고서" in pg.inner_text("#reportList") and "건강검진" in pg.inner_text("#reportList") and "PDF" in pg.inner_text("#reportList"))
            pg.screenshot(path=str(DOWNLOADS / "guardian-reports-360.png"))

            # HTML 보고서 열기 (sandbox iframe)
            pg.locator("#reportList .item-card", has_text="코코 심장보고서").click()
            pg.wait_for_selector("#viewer", state="visible")
            pg.wait_for_selector("#viewerBody iframe#viewerFrame")
            pg.wait_for_function("(document.querySelector('#viewerFrame').srcdoc || '').length > 20000")
            check("B7 보고서 뷰어 iframe sandbox", pg.get_attribute("#viewerFrame", "sandbox"), "")
            check_true("B7 보고서 HTML 본문", "MMVD" in pg.evaluate("document.querySelector('#viewerFrame').srcdoc"))
            check_true("B7 뷰어 제목", "코코 심장보고서" in pg.inner_text("#viewerTitle"))
            with pg.expect_download() as dl:
                pg.click("#viewerDownload")
            check("B7 HTML 다운로드 파일명", dl.value.suggested_filename, "코코 심장보고서.html")
            pg.click("#viewerShare")
            wait_text(pg, "#toast", "복사했습니다")
            check_true("B7 공유(클립보드 대체) 내용", "MMVD B2" in pg.evaluate("navigator.clipboard.readText()"))
            pg.keyboard.press("Escape")
            pg.wait_for_selector("#viewer", state="hidden")

            # PDF 보고서 열기
            pg.locator("#reportList .item-card", has_text="테스트 검진 PDF").click()
            pg.wait_for_selector("#viewerBody iframe#viewerFrame")
            check_true("B7 PDF 보고서 뷰어", pg.locator("#viewerBody iframe#viewerFrame").get_attribute("src").startswith("blob:")
                       and pg.locator("#vOpenNew").count() == 1)
            with pg.expect_download() as dl2:
                pg.click("#viewerDownload")
            check("B7 PDF 다운로드 파일명", dl2.value.suggested_filename, "검진결과.pdf")
            pg.click("#viewerClose")
            pg.wait_for_selector("#viewer", state="hidden")

            # B8 접종·내원 탭
            pg.click('#gTabs [data-tab="records"]')
            pg.wait_for_selector("#panelRecords", state="visible")
            check("B8 전체 기록 2건", pg.locator("#recordList .rec-card").count(), 2)
            rec_txt = pg.inner_text("#recordList")
            check_true("B8 백신·사상충·다음 예정 표시", "종합백신 (DHPPL)" in rec_txt and "심장사상충 예방" in rec_txt and "2027.01.05" in rec_txt and "연 1회 · 수정" in rec_txt, rec_txt)
            check_true("B8 다음 예정 카드", pg.locator("#nextDueCards .due-card").count() == 2)

            # B9 보험 서류 탭
            pg.click('#gTabs [data-tab="docs"]')
            pg.wait_for_selector("#panelDocs", state="visible")
            pg.wait_for_function("!document.querySelector('#toast').classList.contains('show')")
            pg.wait_for_timeout(300)
            check("B9 보험 서류 3건", pg.locator("#docList .item-card").count(), 3)
            doc_txt = pg.inner_text("#docList")
            check_true("B9 서류 종류 배지·용량", "진료비 영수증" in doc_txt and "소견서" in doc_txt and "진단서" in doc_txt and "KB" in doc_txt, doc_txt)
            pg.screenshot(path=str(DOWNLOADS / "guardian-docs-360.png"))

            # 이미지 서류 열기 (진단서 큰 사진 → 리사이즈 JPEG)
            pg.locator("#docList .item-card", has_text="진단서 큰 사진").click()
            pg.wait_for_selector("#viewerImg")
            pg.wait_for_function("document.querySelector('#viewerImg').naturalWidth > 0")
            if big_png:
                check("B9 이미지 뷰어 크기(2000x1000)", pg.evaluate("[document.querySelector('#viewerImg').naturalWidth, document.querySelector('#viewerImg').naturalHeight]"), [2000, 1000])
            with pg.expect_download() as dl3:
                pg.click("#viewerDownload")
            check("B9 이미지 다운로드 파일명", dl3.value.suggested_filename, "진단서 큰사진.jpg")
            pg.click("#viewerClose")
            pg.wait_for_selector("#viewer", state="hidden")
            # PDF 서류 열기
            pg.locator("#docList .item-card", has_text="12월 진료비 영수증").click()
            pg.wait_for_selector("#viewerBody iframe#viewerFrame")
            check_true("B9 PDF 서류 뷰어", pg.locator("#viewerBody iframe#viewerFrame").get_attribute("src").startswith("blob:"))
            pg.click("#viewerClose")
            pg.wait_for_selector("#viewer", state="hidden")

            # B10 새로고침 자동 로그인 · 링크 없는 재방문(PWA) 자동 로그인
            fake.reset_calls()
            pg.reload(wait_until="load")
            pg.wait_for_selector("#scrPortal", state="visible")
            check_true("B10 새로고침 → 자동 로그인(로그인 화면 안 뜸)", pg.is_visible("#scrPortal") and not pg.is_visible("#scrLogin"))
            stored = pg.evaluate("JSON.parse(localStorage.getItem('wc_guardian_portal_v1'))")
            check_true("B10 세션 토큰(64자) localStorage 저장", len(stored.get("session", "")) == 64 and stored.get("token") == token1)
            pg.goto(origin + "/guardian.html", wait_until="load")
            pg.wait_for_selector("#scrPortal", state="visible")
            check_true("B10 링크 없이 재방문(홈 화면 아이콘) → 자동 로그인", pg.is_visible("#scrPortal") and not pg.is_visible("#scrLinkNeeded"))

            # C1 보호자 페이지 보안 — RPC 5종 외 테이블 직접 호출 0
            anon_calls = fake.calls_from("anon")
            bad_paths = [c["path"] for c in anon_calls if not c["path"].startswith("/rest/v1/rpc/guardian_")]
            check("C1 보호자 페이지 RPC 외 요청 0", bad_paths, [])
            check_true("C1 보호자 호출은 RPC 5종만", all(c["path"].rsplit("/", 1)[-1] in
                       ("guardian_verify", "guardian_portal_load", "guardian_get_report", "guardian_get_doc", "guardian_logout")
                       for c in anon_calls), sorted({c["path"] for c in anon_calls}))
            check_true("C1 보호자 호출에 Authorization 없음(anon)", all(not c["auth"] for c in anon_calls))

            # C2 다른 반려동물 데이터 차단
            petB = fake.seed_pet("두번째", "1111", species="cat", breed="코리안숏헤어")
            repB_id = str(uuid.uuid4())
            docB_id = str(uuid.uuid4())
            fake.reports[repB_id] = {"id": repB_id, "pet_id": petB["id"], "kind": "heart", "title": "두번째의 비밀 보고서",
                                     "summary": "B 전용", "exam_date": "2026-12-25", "content_type": "html",
                                     "html_content": "<p>B only</p>", "file_b64": None, "file_name": "", "mime_type": "text/html",
                                     "file_size": 0, "source_ref": "", "created_at": iso(datetime.now(timezone.utc))}
            fake.docs[docB_id] = {"id": docB_id, "pet_id": petB["id"], "doc_type": "opinion", "title": "두번째의 소견서",
                                  "doc_date": "2026-12-25", "file_name": "b.pdf", "mime_type": "application/pdf", "file_size": 16,
                                  "content_b64": base64.b64encode(PDF_BYTES).decode(), "memo": "", "created_at": iso(datetime.now(timezone.utc))}
            sessA = fake.latest_session(petA["id"])
            def rpc_from_page(name, body):
                return pg.evaluate("""async (a) => {
                  const r = await fetch(a.url, {method:'POST', headers:{apikey:a.key,'Content-Type':'application/json'}, body: JSON.stringify(a.body)});
                  return await r.json();
                }""", {"url": DB + "/rest/v1/rpc/" + name, "key": PUBLISH_KEY, "body": body})
            r1 = rpc_from_page("guardian_get_report", {"p_session": sessA, "p_report_id": repB_id})
            r2 = rpc_from_page("guardian_get_doc", {"p_session": sessA, "p_doc_id": docB_id})
            r3 = rpc_from_page("guardian_portal_load", {"p_session": sessA})
            check("C2 남의 보고서 차단", r1, {"ok": False, "error": "not_found"})
            check("C2 남의 서류 차단", r2, {"ok": False, "error": "not_found"})
            check_true("C2 같은 펫 데이터만 내려옴(두번째 미포함)", "두번째" not in json.dumps(r3, ensure_ascii=False))
            check("C2 잘못된 세션 보고서", rpc_from_page("guardian_get_report", {"p_session": "b" * 64, "p_report_id": repB_id}),
                  {"ok": False, "error": "not_found"})
            check("C2 잘못된 세션 포털", rpc_from_page("guardian_portal_load", {"p_session": "b" * 64}),
                  {"ok": False, "error": "session"})
            # 화면에서 없어진 보고서 ID 를 강제로 열어도 오류 안내
            pg.evaluate("""(id) => { document.querySelector('#reportList').insertAdjacentHTML('beforeend',
                '<button class="item-card" id="forgedRep" data-report-id="' + id + '">forged</button>'); }""", repB_id)
            pg.evaluate("""() => { const b = document.querySelector('#forgedRep');
                b.addEventListener('click', () => { /* guardian.js 위임 아님: 직접 RPC 시나리오 */ }); }""")
            # guardian.js 는 로드된 목록(reports)에 없는 ID 를 열지 않으므로 RPC 직접 확인으로 충분 — forged 버튼 제거
            pg.evaluate("document.querySelector('#forgedRep')?.remove()")

            # C3 재발급·뒤4자리 변경·비활성 → 기존 세션 폐기 + 새 자격 증명
            # 뒤 4자리 변경
            ps.click("#stabReports")
            ps.click("#changePinBtn")
            ps.wait_for_selector("#pinDialog[open]")
            ps.fill("#pinNew", "9753")
            ps.click("#pinSubmit")
            ps.wait_for_function("!document.querySelector('#pinDialog').open")
            check("C3 뒤4자리 변경 RPC", petA["pin"], "9753")
            check("C3 변경 시 기존 세션 폐기", fake.sessions.get(sessA), None)
            # 보호자: 자동 로그인 화면은 로그인으로 떨어지고, 옛 PIN 거부·새 PIN 허용
            pg.goto(origin + "/guardian.html?t=" + token1, wait_until="load")
            pg.wait_for_selector("#scrLogin", state="visible")
            check_true("C3 세션 폐기 후 로그인 화면", pg.is_visible("#scrLogin") and not pg.is_visible("#scrPortal"))
            pg.locator(".g-pin-box").nth(0).click()
            pg.keyboard.type("2468")
            pg.wait_for_function("document.querySelector('#loginMsg').textContent.includes('일치하지 않습니다')")
            check_true("C3 옛 PIN 거부", "일치하지 않습니다" in pg.inner_text("#loginMsg"))
            pg.wait_for_function("() => [...document.querySelectorAll('.g-pin-box')].every(e => e.value === '' && !e.disabled)")
            pg.locator(".g-pin-box").nth(0).click()
            pg.keyboard.type("9753")
            pg.wait_for_selector("#scrPortal", state="visible")
            check_true("C3 새 PIN 로그인", pg.is_visible("#scrPortal"))

            # 링크 재발급
            ps.once("dialog", lambda d: d.accept())
            ps.click("#rotateTokenBtn")
            ps.wait_for_function("(old) => document.querySelector('#linkBox').textContent !== old", arg=link1)
            link2 = ps.inner_text("#linkBox")
            token2 = link2.split("?t=")[-1]
            check_true("C3 링크 재발급 → 새 48자 토큰", token2 != token1 and len(token2) == 48, link2)
            check("C3 재발급 시 이전 토큰 폐기", petA["access_token"], token2)
            check_true("C3 재발급 시 기존 세션 폐기", fake.latest_session(petA["id"]) is None)
            # 옛 링크로는 로그인 불가 (PIN 정확해도)
            pg.goto(origin + "/guardian.html?t=" + token1, wait_until="load")
            pg.wait_for_selector("#scrLogin", state="visible")
            pg.locator(".g-pin-box").nth(0).click()
            pg.keyboard.type("9753")
            pg.wait_for_function("document.querySelector('#loginMsg').textContent.includes('일치하지 않습니다')")
            check_true("C3 옛 링크 + PIN 거부", "일치하지 않습니다" in pg.inner_text("#loginMsg"))
            # 새 링크 로그인
            pg.goto(origin + "/guardian.html?t=" + token2, wait_until="load")
            pg.wait_for_selector("#scrLogin", state="visible")
            pg.locator(".g-pin-box").nth(0).click()
            pg.keyboard.type("9753")
            pg.wait_for_selector("#scrPortal", state="visible")
            check_true("C3 새 링크 로그인", pg.is_visible("#scrPortal") and pg.inner_text("#petName") == "코코")

            # 비활성화
            ps.once("dialog", lambda d: d.accept())
            ps.click("#toggleActiveBtn")
            ps.wait_for_function("document.querySelector('#selPetStatus').textContent === '비활성'")
            check("C3 비활성화 RPC", petA["active"], False)
            check_true("C3 비활성화 시 세션 폐기", fake.latest_session(petA["id"]) is None)
            pg.goto(origin + "/guardian.html?t=" + token2, wait_until="load")
            pg.wait_for_selector("#scrLogin", state="visible")
            pg.locator(".g-pin-box").nth(0).click()
            pg.keyboard.type("9753")
            pg.wait_for_function("document.querySelector('#loginMsg').textContent.includes('일치하지 않습니다')")
            check_true("C3 비활성 펫은 올바른 PIN 도 일반 오류", "일치하지 않습니다" in pg.inner_text("#loginMsg"))
            # 다시 활성화
            ps.click("#toggleActiveBtn")
            ps.wait_for_function("document.querySelector('#selPetStatus').textContent === '활성'")
            check("C3 다시 활성화", petA["active"], True)

            # C4 직원 RPC 는 직원 토큰 없이 호출된 적 없음
            check("C4 guardian_staff_* 직원 토큰 없는 호출 0", [b for b in fake.bad if "staff" in b], [])

            # D. 반응형 360 / 673 / 1440 — 보호자(로그인 후) + 로그인 화면 + 뷰어
            pg.goto(origin + "/guardian.html?t=" + token2, wait_until="load")
            pg.wait_for_selector("#scrLogin", state="visible")
            # 로그인 화면 넘침
            overflow = []
            for w in (360, 673, 1440):
                pg.set_viewport_size({"width": w, "height": 800})
                pg.wait_for_timeout(60)
                if not pg.evaluate("document.documentElement.scrollWidth <= innerWidth"):
                    overflow.append(("login", w, pg.evaluate("document.documentElement.scrollWidth")))
            pg.set_viewport_size({"width": 360, "height": 800})
            pg.locator(".g-pin-box").nth(0).click()
            pg.keyboard.type("9753")
            pg.wait_for_selector("#scrPortal", state="visible")
            for w in (360, 673, 1440):
                pg.set_viewport_size({"width": w, "height": 800})
                pg.wait_for_timeout(60)
                for tab in ("home", "reports", "records", "docs"):
                    pg.click(f'#gTabs [data-tab="{tab}"]')
                    pg.wait_for_timeout(40)
                    if not pg.evaluate("document.documentElement.scrollWidth <= innerWidth"):
                        overflow.append((tab, w, pg.evaluate("document.documentElement.scrollWidth")))
                # 뷰어 넘침 (보고서)
                pg.click('#gTabs [data-tab="reports"]')
                pg.locator("#reportList .item-card", has_text="코코 심장보고서").click()
                pg.wait_for_selector("#viewerBody iframe#viewerFrame")
                if not pg.evaluate("document.documentElement.scrollWidth <= innerWidth"):
                    overflow.append(("viewer", w, pg.evaluate("document.documentElement.scrollWidth")))
                pg.click("#viewerClose")
            check("D1 보호자 360/673/1440 모든 탭·로그인·뷰어 가로 넘침 0", overflow, [])
            # 스태프 화면 반응형
            staff_overflow = []
            for w in (360, 673, 1440):
                ps.set_viewport_size({"width": w, "height": 900})
                ps.wait_for_timeout(80)
                ps.evaluate("window.scrollTo(0,0)")
                if not ps.evaluate("document.documentElement.scrollWidth <= innerWidth"):
                    staff_overflow.append((w, ps.evaluate("document.documentElement.scrollWidth")))
            check("D2 스태프 360/673/1440 가로 넘침 0", staff_overflow, [])
            ps.set_viewport_size({"width": 1440, "height": 900})

            # B11 로그아웃 (링크 없는 URL) → 전용 링크 안내로 돌아가고 세션 폐기
            pg.set_viewport_size({"width": 360, "height": 800})
            pg.goto(origin + "/guardian.html", wait_until="load")
            pg.wait_for_selector("#scrPortal", state="visible")
            sess_before = fake.latest_session(petA["id"])
            pg.click("#logoutBtn")
            pg.wait_for_function("!document.querySelector('#scrLinkNeeded').hidden")
            check_true("B11 로그아웃 → 링크 안내 화면", pg.is_visible("#scrLinkNeeded") and not pg.is_visible("#scrPortal"))
            check_true("B11 로그아웃 시 저장소 삭제·세션 폐기", pg.evaluate("localStorage.getItem('wc_guardian_portal_v1')") is None
                       and fake.sessions.get(sess_before) is None)

            # ══════════════════════════════════════════════════════════
            # F. 2단계 — 원클릭 게시 · 일괄 가져오기 · 보호자 홈 마감
            # ══════════════════════════════════════════════════════════
            HEART2 = "11111111-1111-4111-8111-111111111113"
            fake.heart.append({
                "id": HEART2, "revision": "22222222-2222-4222-8222-222222222224",
                "summary": {"name": "코코", "date": "2026-12-20", "species": "dog", "breed": "말티즈",
                            "owner": "테스트 엄마", "done": True, "sent": False},
                "payload": heart_draft_payload2(),
            })
            ps.bring_to_front()
            ps.click("#stabReports")
            ps.click("#refreshCloudBtn")
            ps.wait_for_selector('[data-heart-row="%s"]' % HEART2)
            row_old = ps.locator('[data-heart-row="11111111-1111-4111-8111-111111111111"]')
            check_true("F1 이미 공개된 초안(폼 게시분)은 공개됨으로 표시 · 게시 버튼 없음",
                       "공개됨" in row_old.inner_text() and row_old.locator("[data-heart-publish]").count() == 0, row_old.inner_text()[:120])
            row2 = ps.locator('[data-heart-row="%s"]' % HEART2)
            check_true("F1 완료 초안이 보호자와 자동 매칭", "마이 위케어 일치: 코코 (테스트 엄마)" in row2.inner_text(), row2.inner_text()[:160])
            pub_btn = row2.locator("[data-heart-publish]")
            check_true("F1 원클릭 공개 버튼에 대상 아이 이름", pub_btn.count() == 1 and pub_btn.get_attribute("data-pet-id") == petA["id"]
                       and "코코 앱에 공개" in pub_btn.inner_text(), pub_btn.inner_text() if pub_btn.count() else "")
            pub_btn.click()
            ps.wait_for_selector("#publishDone", state="visible")
            ps.wait_for_function("(n) => document.querySelector('#reportCount').textContent === n", arg="4")
            pub_rep = next((r for r in fake.reports.values() if r.get("source_ref") == "heart:" + HEART2), None)
            check_true("F1 게시 = guardian_reports 1건(html·heart·exam_date·source_ref)",
                       pub_rep is not None and pub_rep["pet_id"] == petA["id"] and pub_rep["kind"] == "heart"
                       and pub_rep["content_type"] == "html" and pub_rep["title"] == "코코 심장보고서"
                       and pub_rep["exam_date"] == "2026-12-20" and "MMVD" in pub_rep["summary"]
                       and len(pub_rep["html_content"]) > 20000 and "MMVD" in pub_rep["html_content"],
                       (pub_rep or {}).get("exam_date"))
            done_txt = ps.inner_text("#publishDone")
            link_now = ps.inner_text("#linkBox")
            check_true("F1 결과 카드 — 공개 완료·전용 링크·카톡·앱 열기 원스톱",
                       "코코" in done_txt and "공개했습니다" in done_txt and "심장보고서" in done_txt
                       and ps.get_attribute("#pubOpenApp", "href") == link_now, done_txt[:160])
            ps.click("#pubCopyLink")
            wait_text(ps, "#staffToast", "전용 링크를 복사했습니다")
            check("F1 게시 직후 전용 링크 복사", ps.evaluate("navigator.clipboard.readText()"), link_now)
            ps.click("#pubCopyKakao")
            wait_text(ps, "#staffToast", "카톡 안내문을 복사했습니다")
            kakao2 = ps.evaluate("navigator.clipboard.readText()")
            check_true("F1 게시 직후 카톡 안내문(표준 병원 톤)",
                       kakao2.startswith("[위케어동물의료센터] 코코의 심장보고서가 마이 위케어에 올라왔습니다.")
                       and link_now in kakao2 and "031-994-6346" in kakao2 and "!!" not in kakao2, kakao2[:120])
            ps.wait_for_selector('[data-heart-row="%s"] .cloud-pub-done' % HEART2)
            check_true("F1 게시 후 행이 공개됨으로 바뀜 · 중복 게시 버튼 제거",
                       ps.locator('[data-heart-row="%s"] [data-heart-publish]' % HEART2).count() == 0
                       and "✓ 코코 (테스트 엄마) 마이 위케어에 공개됨" in ps.locator('[data-heart-row="%s"]' % HEART2).inner_text())
            ps.wait_for_timeout(200)
            ps.screenshot(path=str(DOWNLOADS / "staff-guardian-stage3-published-1440.png"))

            # 새로고침 후에도 이미 공개됨(중복 게시 방지) — publishedRefs 를 서버에서 다시 읽는다
            ps.reload(wait_until="load")
            ps.wait_for_selector("#staffApp", state="visible")
            ps.click('[data-pet-id="%s"]' % petA["id"])
            ps.wait_for_selector("#petPanel", state="visible")
            ps.wait_for_selector('[data-heart-row="%s"]' % HEART2)
            check_true("F1 새로고침 후에도 공개됨 표시 유지(중복 게시 버튼 없음)",
                       "공개됨" in ps.locator('[data-heart-row="%s"]' % HEART2).inner_text()
                       and ps.locator('[data-heart-row="%s"] [data-heart-publish]' % HEART2).count() == 0)

            # F2 작성기(heart-report)에서 ‘마이 위케어 ↗’ 딥링크로 들어온 경우 — 해당 초안 찾기
            ps.goto(origin + "/staff-guardian.html?heart=" + HEART2, wait_until="load")
            ps.wait_for_selector("#staffApp", state="visible")
            ps.wait_for_function("(id) => { const el = document.querySelector('[data-heart-row=\"' + id + '\"]'); return !!el && el.classList.contains('is-focus'); }", arg=HEART2)
            check_true("F2 딥링크(?heart=) — 매칭된 보호자 선택·보고서 행 강조", ps.inner_text("#selPetName") == "코코"
                       and ps.is_visible("#stPanelReports"))
            check_true("F2 딥링크 안내 토스트", "찾았습니다" in ps.inner_text("#staffToast"), ps.inner_text("#staffToast"))

            # F3 검진서 — 완료 초안 매칭 · PDF 올리기 준비 · 일치하지 않는 초안은 차단
            fake.checkups.append({"id": "ck3", "row_name": "코코", "draft_name": "코코", "age": "6세", "date_key": "2026-12-15",
                                  "chart_no": "0001", "done": True, "sent": False, "photo_count": 3})
            ps.click("#refreshCloudBtn")
            ps.wait_for_selector('[data-checkup-row="ck3"]')
            ck3_row = ps.locator('[data-checkup-row="ck3"]')
            check_true("F3 완료 검진서도 보호자 자동 매칭", "마이 위케어 일치: 코코 (테스트 엄마)" in ck3_row.inner_text(), ck3_row.inner_text()[:160])
            ck1_row = ps.locator('[data-checkup-row="ck1"]')
            check_true("F3 일치하는 보호자 없는 검진서는 경고 표시", "일치하는 보호자가 없습니다" in ck1_row.inner_text(), ck1_row.inner_text()[:160])
            ps.fill("#reportTitle", "")
            ck1_row.locator("[data-checkup-publish]").click()
            wait_text(ps, "#staffToast", "일치하는 마이 위케어 보호자가 없습니다")
            check_true("F3 매칭 안 되는 검진서는 폼을 채우지 않음(잘못 게시 방지)", ps.input_value("#reportKind") == "heart"
                       and ps.input_value("#reportTitle") == "" and ps.input_value("#reportDate") == "")
            ck3_row.locator("[data-checkup-publish]").click()
            ps.wait_for_function("document.querySelector('#reportKind').value === 'checkup' && document.querySelector('#reportTitle').value === '코코 건강검진 결과서'")
            check_true("F3 검진서 PDF 올리기 — 종류·날짜·제목·안내 자동 준비", ps.input_value("#reportDate") == "2026-12-15"
                       and "검진서를 코코의 마이 위케어에 올립니다" in ps.inner_text("#reportMsg"), ps.inner_text("#reportMsg"))
            ps.set_input_files("#reportFile", {"name": "코코검진.pdf", "mimeType": "application/pdf", "buffer": PDF_BYTES})
            ps.wait_for_selector("#reportPdfNote", state="visible")
            ps.click("#reportSubmit")
            ps.wait_for_function("document.querySelector('#reportCount').textContent === '5'")
            ps.wait_for_function("document.querySelector('#publishDoneTitle').textContent.includes('건강검진 결과서')")
            ck_rep = next((r for r in fake.reports.values() if r["title"] == "코코 건강검진 결과서"), None)
            check_true("F3 검진서 PDF 게시 — checkup·pdf·exam_date·pet",
                       ck_rep is not None and ck_rep["pet_id"] == petA["id"] and ck_rep["kind"] == "checkup"
                       and ck_rep["content_type"] == "pdf" and ck_rep["exam_date"] == "2026-12-15"
                       and ck_rep["file_name"] == "코코검진.pdf", (ck_rep or {}).get("title"))
            check_true("F3 게시 결과 카드에 검진서·코코", "코코" in ps.inner_text("#publishDoneTitle") and "건강검진 결과서" in ps.inner_text("#publishDoneTitle"))
            ps.evaluate("window.scrollTo(0,0)")
            ps.wait_for_function("!document.querySelector('#staffToast').classList.contains('show')")
            ps.wait_for_timeout(200)
            ps.screenshot(path=str(DOWNLOADS / "staff-guardian-stage2-1440.png"))
            check_true("F3 staff-guardian 1440 가로 넘침 0(2단계 UI)", ps.evaluate("document.documentElement.scrollWidth <= innerWidth"))

            # F4 일괄 가져오기 — CSV 붙여넣기 · 컬럼 매핑 · 미리보기 · 중복/경고 · 저장
            ps.click("#impOpenSideBtn")
            ps.wait_for_selector("#importDialog[open]")
            csv_text = "\n".join([
                "반려동물,차트번호,보호자,날짜,구분,항목,다음예정일,메모",
                "코코,0001,테스트 엄마,2026-12-01,예방접종,종합백신 (DHPPL),2027-12-01,연 1회",
                "코코,0001,테스트 엄마,2027-02-01,예방접종,종합백신 부스터,2028-02-01,1년 뒤",
                "코코,0001,테스트 엄마,2027-03-10,심장사상충,심장사상충 예방,2027-04-10,",
                "코코,0001,테스트 엄마,2027-03-15,내원,정기 재진,,혈액검사",
                "없는아이,9999,,2027-01-01,내원,없는 아이 기록,,",
                "코코,0001,테스트 엄마,잘못된날짜,내원,날짜 오류,,",
            ])
            ps.fill("#impText", csv_text)
            ps.click("#impParse")
            ps.wait_for_selector("#impPreviewCard", state="visible")
            ps.wait_for_function("document.querySelectorAll('#impRows tr').length === 6")
            check_true("F4 머리글 자동 매핑(이름·차트·보호자·날짜·구분·항목·다음·메모)",
                       [ps.input_value(s) for s in ("#impMapName", "#impMapChart", "#impMapOwner", "#impMapDate", "#impMapKind", "#impMapTitle", "#impMapNext", "#impMapMemo")]
                       == ["0", "1", "2", "3", "4", "5", "6", "7"],
                       [ps.input_value(s) for s in ("#impMapName", "#impMapChart", "#impMapOwner", "#impMapDate", "#impMapKind", "#impMapTitle", "#impMapNext", "#impMapMemo")])
            summ = ps.inner_text("#impSummary")
            check_true("F4 미리보기 요약 — 총 6행 · 신규 3 · 중복 1 · 건너뜀 2",
                       "총 6행" in summ and "신규 3건 (저장 선택 3건)" in summ and "중복 1건" in summ and "건너뜀 2건" in summ, summ)
            r0 = ps.locator('#impRows tr').nth(0).inner_text()
            r1 = ps.locator('#impRows tr').nth(1).inner_text()
            r4 = ps.locator('#impRows tr').nth(4).inner_text()
            r5 = ps.locator('#impRows tr').nth(5).inner_text()
            check_true("F4 기존 기록과 중복 자동 표시", "중복 — 이미 있음" in r0 and "종합백신 (DHPPL)" in r0, r0)
            check_true("F4 신규 행은 대상·구분·날짜·다음예정·메모·신규 배지", "코코 (테스트 엄마)" in r1 and "예방접종" in r1
                       and "2027-02-01" in r1 and "2028-02-01" in r1 and "1년 뒤" in r1 and "신규" in r1, r1)
            check_true("F4 매칭 안 되는 행·날짜 오류 행은 건너뜀", "건너뜀" in r4 and "없는아이" in r4 and "건너뜀" in r5 and "날짜 오류" in r5, (r4, r5))
            warn_txt = ps.inner_text("#impWarn")
            check_true("F4 경고 상자에 누락 사유 표시(조용한 오류 없음)", ps.is_visible("#impWarn") and "없는아이" in warn_txt
                       and "찾지 못했습니다" in warn_txt and "날짜를 읽지 못했습니다" in warn_txt, warn_txt)
            check_true("F4 저장 버튼 3건 · 포함 체크박스 해제 시 2건", ps.inner_text("#impSave") == "3건 저장"
                       and ps.locator('[data-imp-inc="0"]').is_disabled() and ps.locator('[data-imp-inc="1"]').is_checked())
            ps.uncheck('[data-imp-inc="1"]')
            ps.wait_for_function("document.querySelector('#impSave').textContent === '2건 저장'")
            check("F4 행 제외 → 2건 저장으로 변경", ps.inner_text("#impSave"), "2건 저장")
            ps.check('[data-imp-inc="1"]')
            ps.wait_for_function("document.querySelector('#impSave').textContent === '3건 저장'")
            ps.wait_for_timeout(150)
            ps.screenshot(path=str(DOWNLOADS / "staff-guardian-stage2-import-1440.png"))
            ps.click("#impSave")
            ps.wait_for_function("document.querySelector('#impSaveMsg').textContent.includes('3건을 저장했습니다')")
            recs_a = [r for r in fake.records.values() if r["pet_id"] == petA["id"]]
            check("F4 저장 후 코코 기록 5건(2+3)", len(recs_a), 5)
            rb = next((r for r in recs_a if r["title"] == "종합백신 부스터"), None)
            check_true("F4 저장 내용 — 종류·날짜·다음예정·메모", rb is not None and rb["kind"] == "vaccine" and rb["record_date"] == "2027-02-01"
                       and rb["next_due"] == "2028-02-01" and rb["memo"] == "1년 뒤", rb)
            rw = next((r for r in recs_a if r["record_date"] == "2027-03-10"), None)
            check_true("F4 구분값으로 심장사상충 인식 · 다음예정", rw is not None and rw["kind"] == "heartworm" and rw["next_due"] == "2027-04-10", rw)
            rv = next((r for r in recs_a if r["record_date"] == "2027-03-15"), None)
            check_true("F4 내원 기록 · 다음예정 없음 · 메모", rv is not None and rv["kind"] == "visit" and rv["next_due"] is None and rv["memo"] == "혈액검사", rv)
            check("F4 중복 행은 다시 저장되지 않음(종합백신 1건 유지)", sum(1 for r in recs_a if r["title"] == "종합백신 (DHPPL)"), 1)
            ps.wait_for_function("document.querySelector('#impSummary').textContent.includes('신규 0건')")
            check_true("F4 저장 후 미리보기 재계산 — 모두 중복·저장 버튼 비활성", ps.is_disabled("#impSave")
                       and ps.inner_text("#impSave") == "저장할 신규 기록 없음" and "중복 4건" in ps.inner_text("#impSummary"), ps.inner_text("#impSummary"))
            check_true("F4 CSV 저장 요청은 배열 1회 POST(return=minimal)",
                       any(c["method"] == "POST" and c["path"] == "/rest/v1/guardian_records" and c["prefer"] == "return=minimal"
                           and isinstance(json.loads(c["body"]), list) for c in fake.calls_from("staff")))

            # F5 XLSX 파일 — 최소 리더로 읽기(압축 해제·공유 문자열·엑셀 날짜 일련번호)
            xlsx_bytes = make_xlsx([
                [("반려동물", "s"), ("차트번호", "s"), ("날짜", "s"), ("구분", "s"), ("항목", "s"), ("다음 예정일", "s"), ("메모", "s")],
                [("코코", "s"), ("0001", "s"), (xl_serial(date(2027, 5, 1)), "n"), ("예방접종", "s"),
                 ("켄넬코프 백신", "s"), (xl_serial(date(2027, 6, 1)), "n"), ("엑셀 테스트", "s")],
            ])
            ps.set_input_files("#impFile", {"name": "plusvet_기록.xlsx",
                                              "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                              "buffer": xlsx_bytes})
            ps.wait_for_function("document.querySelectorAll('#impRows tr').length === 1 && document.querySelector('#impRows').textContent.includes('켄넬코프 백신')")
            xrow = ps.locator('#impRows tr').nth(0).inner_text()
            check_true("F5 XLSX 읽기 — 날짜 일련번호 변환·자동 매핑·신규", "코코 (테스트 엄마)" in xrow and "예방접종" in xrow
                       and "2027-05-01" in xrow and "켄넬코프 백신" in xrow and "2027-06-01" in xrow and "신규" in xrow, xrow)
            check("F5 XLSX 저장 버튼", ps.inner_text("#impSave"), "1건 저장")
            ps.click("#impSave")
            ps.wait_for_function("document.querySelector('#impSaveMsg').textContent.includes('1건을 저장했습니다')")
            recs_a = [r for r in fake.records.values() if r["pet_id"] == petA["id"]]
            check("F5 XLSX 저장 후 코코 기록 6건", len(recs_a), 6)
            rx = next((r for r in recs_a if r["title"] == "켄넬코프 백신"), None)
            check_true("F5 XLSX 저장 내용", rx is not None and rx["kind"] == "vaccine" and rx["record_date"] == "2027-05-01"
                       and rx["next_due"] == "2027-06-01" and rx["memo"] == "엑셀 테스트", rx)

            # TSV 붙여넣기 · 대상 매칭 안 됨 → 현재 선택한 아이에게만 추가 옵션
            ps.fill("#impText", "반려동물\t차트번호\t날짜\t구분\t항목\n다른이름\t\t2027-06-15\t내원\tTSV 내원 기록")
            ps.click("#impParse")
            ps.wait_for_function("document.querySelectorAll('#impRows tr').length === 1 && document.querySelector('#impRows').textContent.includes('TSV 내원 기록')")
            check_true("F5 TSV 구분자 인식 · 모르는 이름은 건너뜀", "건너뜀" in ps.locator('#impRows tr').nth(0).inner_text()
                       and ps.is_disabled("#impSave"), ps.locator('#impRows tr').nth(0).inner_text())
            ps.check("#impCurrentOnly")
            ps.wait_for_function("document.querySelector('#impRows').textContent.includes('코코 (테스트 엄마)')")
            check_true("F5 현재 선택한 아이에게만 추가 옵션 — 코코 신규 1건", "신규" in ps.locator('#impRows tr').nth(0).inner_text()
                       and ps.inner_text("#impSave") == "1건 저장", ps.inner_text("#impSummary"))
            check("F5 옵션 켜도 아직 저장 전(기록 6건 유지)", len([r for r in fake.records.values() if r["pet_id"] == petA["id"]]), 6)
            ps.click("#impClear")
            ps.wait_for_selector("#impPreviewCard", state="hidden")
            ps.click("#impClose")
            ps.wait_for_function("!document.querySelector('#importDialog').open")
            ps.click("#stabRecords")
            ps.wait_for_selector("#stPanelRecords", state="visible")
            check("F5 직원 접종·내원 탭 기록 6건", ps.inner_text("#recordCount"), "6")
            check_true("F5 일괄 등록 기록이 목록에 표시", "종합백신 부스터" in ps.inner_text("#staffRecordList")
                       and "켄넬코프 백신" in ps.inner_text("#staffRecordList") and "TSV 내원 기록" not in ps.inner_text("#staffRecordList"))

            # F6 보호자 화면 — 홈 ‘최근 업데이트’ · ‘다음 예정’ · 새 자료 NEW 표시
            pg.bring_to_front()
            pg.set_viewport_size({"width": 360, "height": 800})
            pg.goto(origin + "/guardian.html?t=" + token2, wait_until="load")
            pg.wait_for_selector("#scrLogin", state="visible")
            pg.locator(".g-pin-box").nth(0).click()
            pg.keyboard.type("9753")
            pg.wait_for_selector("#scrPortal", state="visible")
            check("F6 홈 최근 업데이트 카드 4건", pg.locator("#homeUpdates .upd-card").count(), 4)
            upd_txt = pg.inner_text("#homeUpdates")
            check_true("F6 최근 업데이트에 새로 등록된 접종·내원 내역과 NEW 배지",
                       ("예방접종" in upd_txt or "심장사상충" in upd_txt or "내원" in upd_txt)
                       and pg.locator("#homeUpdates .new-pill").count() >= 1, upd_txt[:220])
            check_true("F6 홈 섹션 제목 — 최근 업데이트 · 다음 예정", pg.locator(".g-h2", has_text="최근 업데이트").count() == 1
                       and pg.locator(".g-h2", has_text="다음 예정").count() == 1)
            tags_txt = pg.inner_text("#petTags")
            check_true("F6 프로필 태그 — 보호자 호칭 + 자료 요약", "테스트 엄마 보호자" in tags_txt and "보고서 5건 · 기록 6건" in tags_txt, tags_txt)
            due_txt = pg.inner_text("#dueCards")
            check_true("F6 다음 예정 — 가장 가까운 2027.01.05 먼저", pg.locator("#dueCards .due-card").count() == 3
                       and pg.locator("#dueCards .due-card").first.inner_text().find("2027.01.05") >= 0
                       and "심장사상충" in pg.locator("#dueCards .due-card").first.inner_text(), due_txt[:200])
            check_true("F6 홈 360 가로 넘침 0", pg.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            # 최근 업데이트 카드 → 접종·내원 탭으로 이동
            pg.locator("#homeUpdates .upd-card", has_text="켄넬코프 백신").click()
            pg.wait_for_selector("#panelRecords", state="visible")
            check_true("F6 업데이트 카드 클릭 → 접종·내원 탭 · 기록 6건 · NEW 배지", pg.locator("#recordList .rec-card").count() == 6
                       and "켄넬코프 백신" in pg.inner_text("#recordList") and pg.locator("#recordList .badge.fresh").count() >= 1,
                       pg.locator("#recordList .rec-card").count())
            check_true("F6 기록 탭 360 가로 넘침 0", pg.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            pg.click('#gTabs [data-tab="home"]')
            pg.wait_for_selector("#panelHome", state="visible")
            pg.wait_for_function("!document.querySelector('#toast').classList.contains('show')")
            pg.wait_for_timeout(250)
            pg.screenshot(path=str(DOWNLOADS / "guardian-stage2-home-360.png"))
            # 보고서 탭 — 원클릭 게시 심장보고서 + 검진서 PDF
            pg.click('#gTabs [data-tab="reports"]')
            pg.wait_for_selector("#panelReports", state="visible")
            check("F6 보호자 보고서 5건", pg.locator("#reportList .item-card").count(), 5)
            rep_txt = pg.inner_text("#reportList")
            check_true("F6 원클릭 게시 심장보고서·검진서 PDF 가 목록에", "코코 심장보고서" in rep_txt and "2026.12.20" in rep_txt
                       and "코코 건강검진 결과서" in rep_txt and "2026.12.15" in rep_txt and rep_txt.count("NEW") >= 5, rep_txt[:200])
            pg.locator("#reportList .item-card").first.click()
            pg.wait_for_selector("#viewer", state="visible")
            pg.wait_for_function("(document.querySelector('#viewerFrame') && (document.querySelector('#viewerFrame').srcdoc || '').length > 20000)")
            check_true("F6 원클릭 게시 심장보고서 열림(HTML·MMVD)", "코코 심장보고서" in pg.inner_text("#viewerTitle")
                       and "MMVD" in pg.evaluate("document.querySelector('#viewerFrame').srcdoc"))
            pg.click("#viewerClose")
            pg.wait_for_selector("#viewer", state="hidden")
            pg.click('#gTabs [data-tab="docs"]')
            pg.wait_for_selector("#panelDocs", state="visible")
            check("F6 보험 서류는 그대로 3건", pg.locator("#docList .item-card").count(), 3)
            pg.click('#gTabs [data-tab="home"]')
            pg.wait_for_selector("#panelHome", state="visible")
            # 1440 보호자 홈도 깔끔(넘침 0)
            pg.set_viewport_size({"width": 1440, "height": 900})
            pg.wait_for_timeout(120)
            check_true("F6 보호자 1440 홈 가로 넘침 0", pg.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            pg.set_viewport_size({"width": 360, "height": 800})

            # E. 사이트 밖 요청·잘못된 apikey·콘솔/페이지 오류
            check("E1 예상 밖 호스트·잘못된 요청 0", fake.bad, [])
            check("E2 페이지 오류 0", page_errors, [])
            check("E3 콘솔 오류 0", console_errors, [])

            ctxs.close()
            ctxg.close()
            browser.close()
    finally:
        httpd.shutdown()

    print(f"\n=== e2e_guardian_portal: {len(passed)} passed, {len(failed)} failed, {len(passed)+len(failed)} checks ===")
    if failed:
        print("FAILED:", failed)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
