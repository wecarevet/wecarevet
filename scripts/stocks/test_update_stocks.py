#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""update_stocks.py 회귀 방지 로직 점검 (네트워크 불필요)

    python3 scripts/stocks/test_update_stocks.py

2026-12-05 00:47 KST 갱신에서 한국장 15종목이 하루 과거(12-03) 종가로 되돌아간
사건의 재발을 막는 두 장치를 검사한다.
  1) meta.regularMarketPrice 보완 (지수 봉 close=null / 시계열 지연)
  2) 직전 stocks.json 대비 뒤로 가지 않기 병합
"""

from __future__ import annotations

import datetime
import json
import os
import shutil
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import update_stocks as us  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FAILS = []


def check(name: str, cond: bool, detail: str = "") -> None:
    print(("PASS " if cond else "FAIL ") + name + (("  " + detail) if detail else ""))
    if not cond:
        FAILS.append(name)


def ts(y: int, m: int, d: int) -> int:
    return int(datetime.datetime(y, m, d, tzinfo=datetime.timezone.utc).timestamp())


def with_payload(payload: dict, entry):
    orig = us._get_json
    us._get_json = lambda url, tries=4: payload
    try:
        return us.fetch_symbol(entry)
    finally:
        us._get_json = orig


def main() -> int:
    # ── 1) 병합: 새 값이 과거면 기존 값 유지 ──
    prev = {
        "close_date": {"US": "2026-12-04", "KR": "2026-12-04"},
        "items": [
            {"sym": "005930.KS", "mkt": "KR", "grp": "주식", "date": "2026-12-04", "px": 188800.0},
            {"sym": "^KS11", "mkt": "IDX", "grp": "지수", "date": "2026-12-04", "px": 5241.55},
            {"sym": "SPY", "mkt": "US", "grp": "ETF", "date": "2026-12-04", "px": 728.08},
            {"sym": "360750.KS", "mkt": "KR", "grp": "ETF", "date": "2026-12-04", "px": 23990.0},
        ],
    }
    stale = [
        {"sym": "005930.KS", "mkt": "KR", "grp": "주식", "date": "2026-12-03", "px": 201000.0},
        {"sym": "^KS11", "mkt": "IDX", "grp": "지수", "date": "2026-12-03", "px": 5518.27},
        {"sym": "SPY", "mkt": "US", "grp": "ETF", "date": "2026-12-04", "px": 728.08},
    ]
    merged, kept = us.merge_with_previous(stale, prev)
    by = {it["sym"]: it for it in merged}
    check("과거 종가(12-03)는 기존 12-04 값 유지",
          by["005930.KS"]["date"] == "2026-12-04" and by["005930.KS"]["px"] == 188800.0,
          f'{by["005930.KS"]["date"]} {by["005930.KS"]["px"]}')
    check("지수도 과거면 유지", by["^KS11"]["date"] == "2026-12-04", by["^KS11"]["date"])
    check("같은 날짜는 새 값으로 갱신", by["SPY"]["px"] == 728.08)
    check("수집 실패 종목은 직전 값으로 복구", by.get("360750.KS", {}).get("date") == "2026-12-04")
    check("close_date 유지", us.close_dates(merged) == {"US": "2026-12-04", "KR": "2026-12-04"},
          str(us.close_dates(merged)))
    check("유지 내역 보고", any(s == "005930.KS" for s, _ in kept), str(kept[:3]))

    fresh = [{"sym": "005930.KS", "mkt": "KR", "grp": "주식", "date": "2026-12-05", "px": 190000.0}]
    merged2, _ = us.merge_with_previous(fresh, prev)
    check("더 최신 날짜는 교체", {i["sym"]: i for i in merged2}["005930.KS"]["date"] == "2026-12-05")

    # ── 2) 지수 봉 종가가 null 이어도 최신 종가 사용 ──
    payload = {
        "chart": {"result": [{
            "meta": {"gmtoffset": 32400, "regularMarketPrice": 5241.55,
                     "regularMarketTime": ts(2026, 12, 4) + 11 * 3600, "currency": "KRW"},
            "timestamp": [ts(2026, 12, 2), ts(2026, 12, 3), ts(2026, 12, 4)],
            "indicators": {"quote": [{"close": [5348.86, 5518.27, None]}]},
        }]}
    }
    out = with_payload(payload, ("^KS11", "코스피", "IDX", "지수"))
    check("null 봉 → meta 현재가로 12-04 종가",
          out["date"] == "2026-12-04" and out["px"] == 5241.55,
          f'{out["date"]} {out["px"]} d1={out["d1"]}')
    check("1일 변동률 12-03 대비(-5.01%)", out["d1"] == -5.01, str(out["d1"]))

    # 장중(마감 전)에는 meta 로 채우지 않는다
    payload2 = json.loads(json.dumps(payload))
    payload2["chart"]["result"][0]["meta"]["regularMarketTime"] = ts(2026, 12, 4) + 2 * 3600
    out2 = with_payload(payload2, ("^KS11", "코스피", "IDX", "지수"))
    check("장중(11:00 KST)엔 meta 보완 안 함", out2["date"] == "2026-12-03", out2["date"])

    # ── 3) 전 종목이 직전 세션까지만 와도 보드는 최신 기준일 유지 ──
    src = os.path.join(ROOT, "stocks.json")
    if os.path.exists(src):
        prev_data = json.load(open(src, encoding="utf-8"))
        def fake(url: str) -> dict:
            sym = url.split("/").pop().split("?")[0]
            return {"chart": {"result": [{
                "meta": {"gmtoffset": 32400 if sym.endswith(".KS") else -18000,
                         "regularMarketPrice": None, "regularMarketTime": None},
                "timestamp": [ts(2026, 11, 26), ts(2026, 11, 27)],
                "indicators": {"quote": [{"close": [100.0, 110.0]}]},
            }]}}
        orig = us._get_json
        us._get_json = lambda url, tries=4: fake(url)
        try:
            data = us.build(None, prev_data)
        finally:
            us._get_json = orig
        after = us.close_dates(data["items"])
        check("전 종목이 11-27 이어도 기존 기준일 유지", after == prev_data["close_date"], str(after))

    print()
    print("ALL PASS" if not FAILS else f"FAILED: {FAILS}")
    return 0 if not FAILS else 1


if __name__ == "__main__":
    sys.exit(main())
