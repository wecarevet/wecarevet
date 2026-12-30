import urllib.request
import urllib.error
import urllib.parse
import json
import time
import os
import re
import sys
import hashlib
import summary_guard as guard
import html as html_lib
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone

ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY", "")
# 한글 요약은 논문 수가 많아 순차로 하면 30분 가까이 걸린다.
# 소수 병렬로 돌려 5~6분 안에 끝내고(자동 업데이트 실행 시간 단축), 429는 재시도한다.
SUMMARY_WORKERS = int(os.environ.get("SUMMARY_WORKERS", "6") or 6)
SUMMARY_ATTEMPTS = 4
# 한 번의 수집에서 논문별로 시도하는 횟수. 네트워크 재전송과 구분한다.
NOTE_ATTEMPTS = 3
REVIEW_ATTEMPTS = 3
SERVICE_ERRORS = {"generation-incomplete", "review-unavailable", "review-incomplete",
                  "review-format", "guard-error"}
# 초록 저장 상한. 예전에는 500자로 잘라 문장이 중간에서 끊겼다(2,000자로 상향).
ABSTRACT_MAX_CHARS = 2000

# 수집일(added_at)은 한국 시간 기준 날짜로 남긴다. GitHub Actions 러너는 UTC라
# datetime.now()를 그대로 쓰면 밤사이 실행이 전날로 찍힌다.
KST = timezone(timedelta(hours=9))


def kst_today():
    """한국 시간(KST) 기준 오늘 날짜 'YYYY-MM-DD'."""
    return datetime.now(KST).strftime("%Y-%m-%d")

JOURNALS = [
    {"name": "AJVR",         "query": '"Am J Vet Res"[jour]',                          "type": "vet"},
    {"name": "JVIM",         "query": '"J Vet Intern Med"[jour]',                       "type": "vet"},
    {"name": "JVCS",         "query": '"J Vet Cardiol"[jour]',                          "type": "vet"},
    {"name": "JSAP",         "query": '"J Small Anim Pract"[jour]',                     "type": "vet"},
    {"name": "JAVMA",        "query": '"J Am Vet Med Assoc"[jour]',                     "type": "vet"},
    {"name": "Vet J",        "query": '"Vet J"[jour]',                                  "type": "vet"},
    {"name": "BMC Vet Res",  "query": '"BMC Vet Res"[jour]',                            "type": "vet"},
    {"name": "Vet Clin Pathol", "query": '"Vet Clin Pathol"[jour]',                     "type": "vet"},
    {"name": "JVECC",        "query": '"J Vet Emerg Crit Care (San Antonio)"[jour]',    "type": "vet"},
    {"name": "JFMS",         "query": '"J Feline Med Surg"[jour]',                       "type": "vet"},
    {"name": "VRU",          "query": '"Vet Radiol Ultrasound"[jour]',                   "type": "vet"},
    {"name": "VAA",          "query": '"Vet Anaesth Analg"[jour]',                       "type": "vet"},
    {"name": "Vet Surg",     "query": '"Vet Surg"[jour]',                                "type": "vet"},
    {"name": "Vet Dermatol", "query": '"Vet Dermatol"[jour]',                            "type": "vet"},
    {"name": "VCO",          "query": '"Vet Comp Oncol"[jour]',                          "type": "vet"},
    {"name": "Circulation",  "query": '"Circulation"[jour]',                            "type": "human"},
    {"name": "JACC",         "query": '"J Am Coll Cardiol"[jour]',                      "type": "human"},
    {"name": "Eur Heart J",  "query": '"Eur Heart J"[jour]',                            "type": "human"},
]

SMALL_ANIMAL = '("dogs"[tiab] OR "cats"[tiab] OR "feline"[tiab] OR "canine"[tiab] OR "small animal"[tiab])'
HUMAN_CARDIO = '("heart failure"[tiab] OR "atrial fibrillation"[tiab] OR "myocardial infarction"[tiab] OR "cardiac"[tiab] OR "cardiomyopathy"[tiab] OR "arrhythmia"[tiab] OR "coronary"[tiab] OR "valvular"[tiab])'
BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/"

# ── Clinician's Brief 설정 ──
CB_CATEGORY_PAGES = [
    ("https://www.cliniciansbrief.com/clinical-skills",    "Clinical Skills"),
    ("https://www.cliniciansbrief.com/drugs-therapeutics", "Drugs & Therapeutics"),
]
CB_MAX = 20
CB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
# 실제 아티클이 아닌 사이트 안내 페이지
CB_EXCLUDE_SLUGS = {"clinicians-brief-editorial-policy"}

def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())

# ── 진료과목 태그 ──
SPECIALTY_TAGS = ["심장", "신장/비뇨", "내과/내분비", "응급/중환자", "마취/진통",
                  "외과/정형", "영상", "종양", "피부", "고양이", "기타"]

# 모델 응답이 없거나 JSON 파싱에 실패했을 때 쓰는 키워드 기반 추정
SPECIALTY_KEYWORDS = {
    "심장": ["cardiac", "heart", "mitral", "cardiomyopathy", "arrhythmia", "torsemide",
             "tolvaptan", "diuretic", "valve", "congestive", "atrial", "ventric"],
    "신장/비뇨": ["kidney", "renal", "azotemia", "urinary", "bladder", "urolith", "proteinuria",
                  "creatinine", "nephro", "ureter", "urethra", "sdma", "incontinence"],
    "내과/내분비": ["diabetes", "endocrine", "thyroid", "liver", "hepatic", "pancreatitis", "gastro",
                   "intestin", "adrenal", "cushing", "hyperadrenocorticism", "hypothyroid", "anemia"],
    "응급/중환자": ["emergency", "critical", "shock", "sepsis", "resuscitation", "triage",
                   "hypovolemia", "intensive care"],
    "마취/진통": ["anesthesia", "anaesthesia", "analgesia", "analgesic", "pain score", "sedation",
                  "opioid", "propofol", "isoflurane", "locoregional"],
    "외과/정형": ["surgery", "surgical", "fracture", "orthopedic", "laparoscopy", "wound", "repair",
                  "resection", "cruciate", "stifle", "osteotomy", "arthroscopy"],
    "영상": ["radiography", "radiograph", "ultrasound", "computed tomography", " ct ", "mri",
             "magnetic resonance", "echocardiograph", "radiolog", "fluoroscop"],
    "종양": ["tumor", "tumour", "cancer", "neoplasia", "lymphoma", "mast cell", "sarcoma", "oncology",
             "malignant", "carcinoma", "chemotherapy"],
    "피부": ["skin", "dermatitis", "atopy", "pruritus", "alopecia", "allergy", "dermatolog", "otitis"],
    "고양이": ["cat", "cats", "feline"],
}


def guess_specialties(text, limit=2):
    """제목/초록 키워드로 진료과목 태그를 추정한다(모델 응답 실패 시 대체)."""
    low = " " + (text or "").lower() + " "
    scored = []
    for tag, keywords in SPECIALTY_KEYWORDS.items():
        # 단어 경계로 매칭 ('renal'이 'adrenal'에 걸리는 것 방지)
        score = sum(1 for k in keywords
                    if re.search(r'\b' + re.escape(k.strip()) + r'\b', low))
        if score:
            scored.append((score, tag))
    if not scored:
        return ["기타"]
    scored.sort(key=lambda x: (-x[0], SPECIALTY_TAGS.index(x[1])))
    return [tag for _, tag in scored[:limit]]


def clean_summary(text):
    """모델이 붙인 맨 앞머리 제목(# ...)과 굵게 표기(**)를 제거해
    카드에 그대로 보이도록 정리한다."""
    text = re.sub(r'^\s*#{1,6}[^\n]*\n*', '', text, count=1)
    text = text.replace("**", "").replace("__", "")
    return re.sub(r'\n{2,}', '\n', text).strip()

# 문장이 끝나는 지점: 마침표·물음표·느낌표 뒤에 닫는 따옴표·괄호가 붙고 그다음이 공백.
# 소수점(0.5 mg)이나 약어(e.g., vs.)는 뒤에 공백이 있어도 문장 끝으로 볼 수 있지만,
# 자르는 지점은 상한에 가장 가까운 마지막 경계를 쓰므로 중간의 약어는 영향이 없다.
_SENTENCE_END_RE = re.compile(r'[.!?。？！][)"\'”’\]]*\s')


def truncate_abstract(text, limit=ABSTRACT_MAX_CHARS):
    """원문 초록을 limit자 안으로 저장한다.

    - limit 이하면 그대로 둔다.
    - 넘으면 limit 안에서 가장 가까운 문장 끝(마침표·물음표·느낌표)에서 자른다.
    - 그런 문장 끝이 limit의 절반보다 앞이면(마지막 문장이 너무 길면) 단어 경계에서
      자르고 말줄임표(…)를 붙여 잘렸음을 표시한다.
    """
    text = (text or "").strip()
    if len(text) <= limit:
        return text
    head = text[:limit]
    cut = 0
    for m in _SENTENCE_END_RE.finditer(head):
        cut = m.end()
    if cut >= limit // 2:
        return head[:cut].rstrip()
    space = head.rfind(" ")
    if space >= limit // 2:
        head = head[:space]
    return head.rstrip()[:limit - 1].rstrip() + "…"


def trim_abstracts(papers):
    """저장 직전에 논문 목록의 초록을 모두 ABSTRACT_MAX_CHARS 안으로 맞춘다."""
    for p in papers:
        p["abstract"] = truncate_abstract(p.get("abstract"))
    return papers


SUMMARY_MODEL = "claude-haiku-4-5-20251001"


def build_prompt(title, abstract, corrections=()):
    tags = "[" + ", ".join('"%s"' % t for t in SPECIALTY_TAGS) + "]"
    feedback = ""
    if corrections:
        feedback = (
            "앞선 응답에서 다음 항목이 검증되지 않았다. " + ", ".join(corrections) + "\n"
            "제공된 원문에서 해당 부분을 확인해 처음부터 새로 작성한다. "
            "표본수와 분모, 군별 결과, 단위와 투여 속도, 부작용과 한계를 확인한다. "
            "백분율은 원문에 명시된 값만 옮긴다. 임의 계산한 값은 넣지 않는다. "
            "각 항목은 짧은 한 문단으로, JSON 문자열 안의 줄바꿈은 \\n으로 쓴다.\n"
        )
        if set(corrections) & {"unparsed-dose", "dose-unit-rate", "drug_dose_route", "interval"}:
            feedback += ("원문에 쓰인 단위 표기를 그대로 유지한다(예: mL/cat, mEq/L). "
                         "투여 간격과 기간은 용량과 구별하고 기재되지 않은 용량은 추정하지 않는다.\n")
        if set(corrections) & {"percentage", "sample-size", "numbers_groups"}:
            feedback += ("총수와 군별 수를 구별하고 영문 수사도 확인한다. "
                         "근거가 불명확한 부차적 수치는 제외하고 주요 결과의 분모와 비교 방향을 유지한다.\n")
    return (
        "제공된 논문 또는 소개문을 한국어로 요약해줘.\n"
        "설명이나 인사말 없이, 아래 형식의 JSON 객체 하나만 출력해.\n\n"
        '{"specialty": ["태그"], "summary_ko": "[핵심 결론] ...\\n[방법·수치] ...\\n[임상 적용·한계] ..."}\n\n'
        "규칙:\n"
        f"- specialty: {tags} 중에서 이 논문 주제에 맞는 태그 1~2개만 배열로. 해당 주제가 고양이 연구면 \"고양이\"도 함께 넣어.\n"
        "- summary_ko: 정확히 세 줄. 각 줄은 반드시 아래 라벨로 시작하고, 라벨당 1~2문장(전체 600자 이내).\n"
        "  [핵심 결론] 이 연구가 밝혀낸 결론\n"
        "  [방법·수치] 연구 설계, 대상(종/수/집단), 주요 수치(민감도·특이도·P값·위험비·용량 등)\n"
        "  [임상 적용·한계] 초록에 명시한 적용 범위와 근거의 한계만 간결히 쓴다.\n"
        "- 초록에 있는 내용만 쓴다. 수치가 없으면 '수치 제시 없음'이라고 쓴다.\n"
        "- 마크다운(#, **, -, *) 기호를 쓰지 않는다.\n\n"
        + guard.INSTRUCTIONS + "\n" + feedback
        + f"제목: {title}\n\n초록: {abstract}"
    )


# ── 모델 응답에서 JSON·요약 꺼내기 ──
# 모델이 코드펜스(```json ... ```)로 감싸 보내거나, 앞뒤에 설명을 붙이거나,
# max_tokens에 걸려 JSON이 중간에서 잘려 오는 경우가 있다.
# 그때도 논문 카드에 원문 JSON이 그대로 노출되지 않도록 단계적으로 복구한다.
_CODE_FENCE_RE = re.compile(r'```[a-zA-Z0-9_+-]*\s*\n?(.*?)(?:```|\Z)', re.DOTALL)
_SUMMARY_KEY_RE = re.compile(r'"summary_ko"\s*:\s*"')
_SPECIALTY_KEY_RE = re.compile(r'"specialty"\s*:\s*\[([^\]]*)\]', re.DOTALL)


def _strip_fences(text):
    """응답 어디에 있든 코드펜스 표기(```json 등)를 걷어낸다."""
    return re.sub(r'```[a-zA-Z0-9_+-]*', '', text or '').strip()


def _relax_json(text):
    """사소한 문법 오류를 고쳐 한 번 더 파싱을 시도한다.
    - 문자열 안에 이스케이프 없이 들어온 줄바꿈·탭을 이스케이프
    - 객체·배열 끝의 마지막 쉼표 제거"""
    out = []
    in_str = False
    esc = False
    for ch in text:
        if in_str:
            if esc:
                out.append(ch)
                esc = False
            elif ch == "\\":
                out.append(ch)
                esc = True
            elif ch == '"':
                out.append(ch)
                in_str = False
            elif ch == "\n":
                out.append("\\n")
            elif ch == "\r":
                continue
            elif ch == "\t":
                out.append("\\t")
            else:
                out.append(ch)
            continue
        if ch == '"':
            in_str = True
        out.append(ch)
    return re.sub(r',\s*([}\]])', r'\1', "".join(out))


def _json_candidates(text):
    """응답에서 JSON 객체로 보이는 후보들을 넓은 것부터 만들어 둔다."""
    t = (text or "").strip()
    cands = []

    def add(value):
        value = (value or "").strip()
        if value and value not in cands:
            cands.append(value)

    # 1) 코드펜스 안쪽
    for m in _CODE_FENCE_RE.finditer(t):
        add(m.group(1))
    # 2) 펜스를 걷어낸 전체
    plain = _strip_fences(t)
    add(plain)
    # 3) 첫 { 부터 마지막 } 까지 / 4) 첫 { 부터 끝까지(잘린 응답)
    for src in list(cands):
        start, end = src.find("{"), src.rfind("}")
        if start != -1 and end > start:
            add(src[start:end + 1])
        if start != -1:
            add(src[start:])
    # 5) 중괄호 짝이 처음 맞는 블록
    for src in list(cands):
        start = src.find("{")
        if start == -1:
            continue
        depth = 0
        for i in range(start, len(src)):
            if src[i] == "{":
                depth += 1
            elif src[i] == "}":
                depth -= 1
                if depth == 0:
                    add(src[start:i + 1])
                    break
    return cands


def extract_json(text):
    """코드펜스/설명/꼬리 텍스트가 섞인 응답에서 첫 JSON 객체를 꺼낸다."""
    for cand in _json_candidates(text):
        for attempt in (cand, _relax_json(cand)):
            try:
                obj = json.loads(attempt)
            except ValueError:
                continue
            if isinstance(obj, dict):
                return obj
    return None


def _unescape_json_string(raw):
    """따옴표 없이 꺼낸 JSON 문자열 본문의 이스케이프를 되돌린다."""
    try:
        return json.loads('"' + raw + '"')
    except ValueError:
        return (raw.replace('\\n', '\n').replace('\\"', '"')
                   .replace('\\\\', '\\').replace('\\t', '\t'))


def salvage_summary_fields(text):
    """JSON이 깨져 json.loads가 실패할 때(잘린 응답 등) 필드 값을 정규식으로 건져낸다."""
    out = {}
    m = _SPECIALTY_KEY_RE.search(text or "")
    if m:
        out["specialty"] = re.findall(r'"([^"]*)"', m.group(1))
    m = _SUMMARY_KEY_RE.search(text or "")
    if m:
        rest = (text or "")[m.end():]
        # 이스케이프되지 않은 다음 따옴표(없으면 응답 끝)까지가 값
        end = len(rest)
        i = 0
        while i < len(rest):
            if rest[i] == "\\":
                i += 2
                continue
            if rest[i] == '"':
                end = i
                break
            i += 1
        out["summary_ko"] = _unescape_json_string(rest[:end])
    return out


def looks_like_raw_json(text):
    """카드에 그대로 두면 안 되는 원문 JSON·코드펜스 문자열인지 판별한다."""
    s = (text or "").strip()
    if not s:
        return False
    if s.startswith("```") or s.startswith("{"):
        return True
    return '"summary_ko"' in s or '"specialty"' in s


def parse_summary_response(text):
    """모델 응답에서 (한글 요약, 진료과목 태그)를 꺼낸다. 못 꺼내면 ("", []).

    정상 JSON → 문법을 살짝 고쳐 재시도 → 잘린 JSON에서 필드만 건져내기 → 평문 응답 순서로
    시도하고, 그래도 원문 JSON 모양이면 버린다(카드 노출 방지)."""
    summary, tags = "", []
    parsed = extract_json(text)
    if parsed:
        summary = clean_summary(str(parsed.get("summary_ko") or ""))
        tags = normalize_specialty(parsed.get("specialty"))
    if not summary:
        salvaged = salvage_summary_fields(text)
        summary = clean_summary(salvaged.get("summary_ko") or "")
        tags = tags or normalize_specialty(salvaged.get("specialty"))
    if not summary and not looks_like_raw_json(text):
        # JSON이 아닌 평문 응답은 그대로 정리해 쓴다
        summary = clean_summary(text)
    if summary and looks_like_raw_json(summary):
        summary = ""
    return summary, tags


def normalize_specialty(value):
    """모델이 준 태그를 허용 목록 안으로 정리한다."""
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return []
    tags = []
    for v in value:
        v = str(v).strip()
        if v in SPECIALTY_TAGS and v not in tags:
            tags.append(v)
    return tags[:2]


RETRYABLE_HTTP = (408, 409, 429, 500, 502, 503, 504, 529)


def call_claude(payload, attempts=SUMMARY_ATTEMPTS):
    """한글 요약 API 호출. 429·5xx와 일시적 네트워크 오류는 지수 백오프로 재시도."""
    req = urllib.request.Request(
        "https://api.anthropic.com/v1/messages",
        data=payload,
        headers={
            "Content-Type": "application/json",
            "x-api-key": ANTHROPIC_API_KEY,
            "anthropic-version": "2023-06-01"
        }
    )
    delay = 2.0
    last = None
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                return json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            last = e
            if e.code not in RETRYABLE_HTTP or attempt == attempts - 1:
                raise
            wait = delay
            retry_after = (e.headers or {}).get("retry-after", "") if e.headers else ""
            try:
                wait = max(wait, min(float(retry_after), 20.0))
            except (TypeError, ValueError):
                pass
            print(f"  요약 재시도({e.code}) {wait:.0f}s 후...")
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            last = e
            if attempt == attempts - 1:
                raise
            wait = delay
            print(f"  요약 재시도(네트워크) {wait:.0f}s 후...")
        time.sleep(wait)
        delay = min(delay * 2, 20.0)
    raise last if last else RuntimeError("요약 호출 실패")


def request_json(payload):
    """Use constrained output when available and keep the same local checks on fallback."""
    try:
        return call_claude(payload)
    except urllib.error.HTTPError as exc:
        if exc.code != 400:
            raise
        request = json.loads(payload)
        if not request.pop("output_config", None):
            raise
        print("  구조화 요청 HTTP 400, 일반 JSON으로 재요청 후 동일 기준으로 검증")
        return call_claude(json.dumps(request).encode())


def summarize_ko(title, abstract, *, corrections=()):
    """(한국어 스터디 노트, 진료과목 태그 목록)을 돌려준다."""
    fallback_tags = guess_specialties(f"{title} {abstract}")
    if not ANTHROPIC_API_KEY or not abstract:
        return "", fallback_tags
    try:
        prompt = build_prompt(title, abstract, corrections)
        props = {"specialty": {"type": "array", "items": {"type": "string", "enum": SPECIALTY_TAGS}},
                 "summary_ko": {"type": "string"}}
        payload = json.dumps({
            "model": SUMMARY_MODEL,
            "output_config": guard.output_config(props),
            # 700이면 긴 논문에서 응답이 중간에 잘려 JSON이 깨졌다(2026-11-23 확인).
            "max_tokens": 1800 if corrections else 1200,
            "messages": [{"role": "user", "content": prompt}]
        }).encode()
        data = request_json(payload)
        text = "".join(
            block.get("text", "") for block in data.get("content", [])
            if isinstance(block, dict) and block.get("type") == "text"
        ).strip()
        if not text:
            return "", fallback_tags
        summary, tags = parse_summary_response(text)
        if data.get("stop_reason") != "end_turn":
            print("  요약 응답 미완료. 미게시")
            return "", (tags or fallback_tags)
        # The offline repair parser can salvage a fragment. Never publish one.
        parsed = json.loads(_strip_fences(text), object_pairs_hook=guard.unique_keys)
        if (summary and isinstance(parsed, dict) and isinstance(parsed.get("summary_ko"), str)
                and summary == clean_summary(parsed["summary_ko"])):
            # Normalize only unambiguous label boundaries, never the clinical text.
            if all(summary.count(label) == 1 for label in guard.LABELS):
                for label in guard.LABELS[1:]:
                    summary = re.sub(r"\s*" + re.escape(label), "\n" + label, summary)
            return summary, (tags or fallback_tags)
        return "", fallback_tags
    except urllib.error.HTTPError:
        # HTTP 재전송은 call_claude에서 이미 처리했다.
        raise
    except Exception as e:
        print(f"  요약 오류: {type(e).__name__}")
        return "", fallback_tags

def fetch_efetch_xml(ids, timeout=30):
    """efetch(초록 포함 XML)로 받아온 원문을 돌려준다."""
    url = f"{BASE}efetch.fcgi?db=pubmed&id={','.join(ids)}&retmode=xml&rettype=abstract"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode()


def _block_id(block, idtype):
    """PubmedArticle 블록의 <ArticleId IdType="..."> 값을 꺼낸다."""
    m = re.search(r'<ArticleId IdType="%s"[^>]*>\s*([^<]+?)\s*</ArticleId>' % idtype, block)
    return m.group(1).strip() if m else ""


def normalize_pmc_id(value):
    """PMC ID를 'PMC1234567' 형식으로 맞춘다.
    efetch·esummary가 드물게 앞의 PMC를 빼고 숫자만 줄 때가 있어
    (2026-11-29 43104514) 그대로 링크로 쓰면 무료 전문 주소가 깨졌다."""
    v = str(value or "").strip()
    digits = re.sub(r'\D', '', v)
    return "PMC" + digits if digits else ""


def parse_efetch(xml):
    """efetch XML을 pmid별 {abstract, pmc_id, doi}로 변환한다.

    - abstract: AbstractText 여러 섹션(Background/Methods…)을 공백으로 이어 붙이고
      HTML 엔티티(&#xa0; 등)를 실제 문자로 되돌린다.
    - pmc_id: 무료 전문(PMC) ID. 없으면 빈 문자열 → 화면에 '무료 전문' 배지를 달지 않는다.
    - doi: ArticleId의 doi, 없으면 ELocationID의 doi.
    """
    out = {}
    for block in re.findall(r'<PubmedArticle>(.*?)</PubmedArticle>', xml or "", re.DOTALL):
        pmid_m = re.search(r'<PMID[^>]*>(\d+)</PMID>', block)
        if not pmid_m:
            continue
        abs_m = re.findall(r'<AbstractText[^>]*>(.*?)</AbstractText>', block, re.DOTALL)
        # Preserve exponents. Flattening <sup>-3</sup> previously turned 10⁻³ into 10-3.
        abs_m = [re.sub(r"<sup>([^<>]+)</sup>", r"^\1", a, flags=re.I) for a in abs_m]
        abstract = ' '.join(re.sub(r'<[^>]+>', '', a) for a in abs_m)
        abstract = html_lib.unescape(re.sub(r'\s+', ' ', abstract)).replace('\u00a0', ' ').strip()
        doi = _block_id(block, "doi")
        if not doi:
            m = re.search(r'<ELocationID[^>]*EIdType="doi"[^>]*>\s*([^<]+?)\s*</ELocationID>', block)
            doi = m.group(1).strip() if m else ""
        out[pmid_m.group(1)] = {
            "abstract": abstract,
            "pmc_id": normalize_pmc_id(_block_id(block, "pmc")),
            "doi": doi,
        }
    return out


def esummary_pmc_id(item):
    """esummary JSON의 articleids에서 PMC ID를 꺼낸다(XML에 없을 때 대체)."""
    for aid in (item or {}).get("articleids", []) or []:
        if str(aid.get("idtype", "")).lower() == "pmc" and aid.get("value"):
            return normalize_pmc_id(aid["value"])
    return ""


def esummary_doi(item):
    for aid in (item or {}).get("articleids", []) or []:
        if str(aid.get("idtype", "")).lower() == "doi" and aid.get("value"):
            return str(aid["value"]).strip()
    return ""


def get_papers(journal):
    date_from = (datetime.now() - timedelta(days=60)).strftime("%Y/%m/%d")
    date_to = datetime.now().strftime("%Y/%m/%d")
    filter_query = SMALL_ANIMAL if journal["type"] == "vet" else HUMAN_CARDIO
    query = urllib.parse.quote(
        f'({journal["query"]}) AND {filter_query} AND ("{date_from}"[PDAT] : "{date_to}"[PDAT])'
    )
    search = fetch(f"{BASE}esearch.fcgi?db=pubmed&term={query}&retmax=30&sort=date&retmode=json")
    ids = search.get("esearchresult", {}).get("idlist", [])
    if not ids:
        return []
    time.sleep(0.4)

    # abstract 포함해서 가져오기
    xml = fetch_efetch_xml(ids)

    summary = fetch(f"{BASE}esummary.fcgi?db=pubmed&id={','.join(ids)}&retmode=json")
    result = summary.get("result", {})

    # XML에서 초록·PMC ID·DOI 파싱
    extra = parse_efetch(xml)

    papers = []
    for pid in ids:
        item = result.get(pid)
        if not item:
            continue
        info = extra.get(pid, {})
        abstract = (info.get("abstract", "") or "").strip()
        # 초록이 없는 편집자 노트·서평 등은 스터디 피드에서 제외
        if not abstract:
            continue
        title = item.get("title", "").replace("<b>", "").replace("</b>", "")

        paper = {
            "id": pid,
            "added_at": kst_today(),
            "title": title,
            "authors": ", ".join(a.get("name", "") for a in item.get("authors", [])[:5]),
            "journal": journal["name"],
            "type": journal["type"],
            "date": item.get("pubdate", ""),
            "url": f"https://pubmed.ncbi.nlm.nih.gov/{pid}/",
            "abstract": abstract,
            "summary_ko": "",
            "specialty": [],
        }
        # 무료 전문(PMC)·DOI: 있는 경우만 저장한다(없으면 키를 만들지 않아 파일을 가볍게 유지)
        if info.get("pmc_id"):
            paper["pmc_id"] = info["pmc_id"]
        else:
            pmc = esummary_pmc_id(item)
            if pmc:
                paper["pmc_id"] = pmc
        if info.get("doi"):
            paper["doi"] = info["doi"]
        elif esummary_doi(item):
            paper["doi"] = esummary_doi(item)
        papers.append(paper)
    return papers


def repair_paper_summaries(items, verbose=True, *, publish=False):
    """이미 저장된 항목의 깨진 summary_ko(LLM 원문 JSON 문자열)를 제자리에서 복구한다.

    merge_papers·merge_cb_articles는 기존 summary_ko를 그대로 살리므로, 한 번 깨져
    저장된 항목은 코드를 고쳐도 그대로 남는다. 매 실행 전에 이 함수를 돌려 누적
    papers.json 안의 깨진 값을 정상 텍스트로 바꿔 둔다.
    """
    fixed = 0
    for p in items:
        raw = p.get("summary_ko") or ""
        if not looks_like_raw_json(raw):
            continue
        summary, tags = parse_summary_response(raw)
        # Recovered fragments lack a trustworthy stop reason. Queue a clean retry
        # for all publishing paths. The parser remains usable for offline inspection.
        p["summary_ko"] = "" if publish else summary
        if publish:
            stamp(p, "held", ["malformed-response"], -1)
        if tags:
            p["specialty"] = tags
        elif not normalize_specialty(p.get("specialty")):
            p["specialty"] = guess_specialties(f"{p.get('title', '')} {p.get('abstract', '')}")
        fixed += 1
        if verbose:
            print(f"  요약 복구: {paper_key(p)} ({len(raw)}자 → {len(summary)}자)")
    return fixed


def _digest(*values):
    # Preserve signs, exponents and case. Ignore only whitespace differences.
    canonical = [re.sub(r"\s+", " ", (v or "").strip()) for v in values]
    return hashlib.sha256(json.dumps(canonical, ensure_ascii=False).encode()).hexdigest()


def source_key(p, *, full=False):
    abstract = p.get("abstract") or ""
    if not full and p.get("type") != "cb":
        abstract = truncate_abstract(abstract)
    return _digest(p.get("title"), abstract)


def stamp(p, state, reasons=(), previous_attempts=0):
    """Bind the note to the title, saved excerpt and (when available) full source."""
    short = source_key(p)
    full = source_key(p, full=True)
    meta = {"state": state, "source": short, "note": _digest(p.get("summary_ko"))}
    if full != short:
        meta["full"] = full
    if reasons:
        meta["flags"] = list(reasons)
        meta["attempts"] = previous_attempts + 1
    p["_qa"] = meta


def current_note(p):
    qa = p.get("_qa")
    if "_qa" not in p:
        return True   # Existing records predate the new validation procedure.
    if not isinstance(qa,dict) or qa.get("state") not in ("held","edited","checked","legacy"):
        return False
    short, full = source_key(p), source_key(p, full=True)
    return (qa.get("source") == short
            and (short == full or qa.get("full") == full)
            and qa.get("note") == _digest(p.get("summary_ko"))
            and (qa.get("state") == "held") == (not bool((p.get("summary_ko") or "").strip())))


def reconcile_note(p, old, *, fresh=False):
    """Run after merge, before generation. Never carry a note onto changed text."""
    qa = old.get("_qa") if isinstance(old.get("_qa"), dict) else {}
    changed = (source_key(p) != source_key(old) or not current_note(old)
               or (fresh and qa.get("full") and qa["full"] != source_key(p, full=True)))
    if changed:
        p["summary_ko"] = ""
        stamp(p, "held", ["source-changed"], -1)
        if not fresh and qa.get("full") and source_key(p) == source_key(p, full=True):
            # An edited stored excerpt cannot stand in for the original full text.
            p["_qa"]["full"] = qa["full"]
        print(f"  원문 또는 요약 변경, 재검수 {paper_key(p)}")
    elif fresh and source_key(p, full=True) != source_key(p) and not qa.get("full"):
        # Early records kept only the first 2,000 characters. Capture the rest once.
        if qa:
            p["_qa"] = dict(qa, full=source_key(p, full=True))
        elif p.get("summary_ko"):
            stamp(p, "legacy")


def validate_bindings(data):
    bad = []
    for p in data.get("papers", []) + data.get("clinicians_brief", []):
        if not current_note(p) or looks_like_raw_json(p.get("summary_ko")):
            bad.append(paper_key(p))
    if bad:
        raise ValueError("원문과 검수 기록 불일치 " + ", ".join(bad[:10]))


def held_report(data):
    items = data["papers"] + data["clinicians_brief"]
    pending = [p for p in items if not (p.get("summary_ko") or "").strip()]
    lines = [f"### 한국어 요약 누락 {len(pending)}건 / 전체 {len(items)}건"]
    if pending and os.environ.get("GITHUB_ACTIONS") == "true":
        print(f"::warning title=한국어 요약 누락::{len(pending)}건이 비어 있습니다. 논문 ID와 사유는 실행 요약에서 확인하세요.")
    labels = {"source": "원문 부족", "service": "생성·검수 응답 미완료",
              "numbers": "수치·단위 대조 필요", "verification": "내용·형식 대조 필요"}
    for p in pending:
        key = re.sub("[^0-9a-zA-Z_]", "", paper_key(p))
        reasons = p.get("_qa", {}).get("flags") or ["not-reviewed"]
        reason = re.sub(r"[^a-zA-Z0-9_가-힣:, -]", "", ", ".join(reasons))
        link = f"[{key}](https://pubmed.ncbi.nlm.nih.gov/{key}/)" if key.isdigit() else key
        lines.append(f"- {link} · {labels[summary_issue(p)]} ({reason})")
    report = "\n".join(lines)
    print(report)
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as out:
            out.write(report+"\n")


def review_note(p, note):
    """응답이 끊겼을 때만 동일한 초안을 다시 검수한다. 내용 지적은 재작성으로 보낸다."""
    for attempt in range(REVIEW_ATTEMPTS):
        payload = guard.review_payload(SUMMARY_MODEL, p.get("title") or "", p["abstract"], note, attempt=attempt)
        try:
            response = request_json(payload)
            flags = guard.review_issues(response)
            if flags == ["review-incomplete"]:
                reason = response.get("stop_reason")
                reason = reason if reason in {"max_tokens", "refusal", "stop_sequence", "pause_turn", "tool_use"} else "other"
                print(f"  검수 미완료 {paper_key(p)} 종료 사유 {reason}")
        except urllib.error.HTTPError:
            return ["review-unavailable"]
        except (OSError, ValueError):
            flags = ["review-unavailable"]
        if not flags or flags[0] not in SERVICE_ERRORS:
            return flags
        if attempt + 1 < REVIEW_ATTEMPTS:
            print(f"  검수 재시도 {paper_key(p)} {attempt+2}/{REVIEW_ATTEMPTS} {flags[0]}")
    return flags


def section_summary(title, abstract, reasons):
    """Final recovery: generate separate fields, then run all normal checks on the joined note."""
    fields = ("conclusion", "methods_results", "clinical_limits")
    prompt = (
        "논문 초록 또는 소개문을 한국어로 다시 읽고 JSON 각 필드에 짧은 한 문단씩 쓴다. "
        "conclusion은 핵심 결론, methods_results는 대상 및 군별 수와 주요 결과, "
        "clinical_limits는 중요한 부작용, 한계와 적용 범위다. "
        "표제어 없이 각 150자 이내로 쓴다. 소개문만 있으면 그 범위를 명시한다. "
        "원문에 없는 백분율, 환산 용량, 표본수를 계산하지 않는다. "
        + guard.INSTRUCTIONS
    )
    source = {"title": title, "abstract": abstract, "check_again": reasons}
    payload = {"model": SUMMARY_MODEL, "max_tokens": 1800,
               "output_config": guard.output_config({k: {"type": "string"} for k in fields}),
               "system": prompt, "messages": [{"role": "user", "content": json.dumps(source, ensure_ascii=False)}]}
    try:
        response = request_json(json.dumps(payload).encode())
        blocks = response["content"]
        if (response["stop_reason"] != "end_turn" or len(blocks) != 1 or blocks[0]["type"] != "text"):
            return ""
        parts = json.loads(_strip_fences(blocks[0]["text"]), object_pairs_hook=guard.unique_keys)
        if not isinstance(parts, dict) or set(parts) != set(fields):
            return ""
        if any(not isinstance(v, str) or not v.strip() or any(k in v for k in guard.LABELS)
               for v in parts.values()):
            return ""
        return "\n".join(label + " " + parts[k].strip() for label, k in zip(guard.LABELS, fields))
    except (ValueError, KeyError, TypeError, AttributeError, OSError):
        return ""


def checked_summary(p, *, recover=False):
    """Validate each new note before it is eligible for the site or copy actions."""
    title = p.get("title") or ""
    abstract = p.get("abstract") or ""
    fallback = p.get("specialty") or guess_specialties(title+" "+abstract)
    if not abstract.strip() or abstract.rstrip().endswith(("…", "...")):
        return "", fallback, ["source-incomplete"]
    if p.get("type") == "cb" and len(abstract.strip()) < 300:
        return "", fallback, ["intro-only"]
    # 이전 실행의 오류 중 사전에 정의된 코드만 사용한다. 원문이나 응답 조각은 넣지 않는다.
    allowed = set(guard.CHECKS) | {"percentage", "dose-unit-rate", "sample-size", "format",
                                  "unparsed-dose", "interval", "population"}
    flags = [f for f in p.get("_qa", {}).get("flags", []) if f in allowed]
    rejected = {}
    tags = fallback
    for attempt in range(NOTE_ATTEMPTS):
        if attempt:
            print(f"  요약 재작성 {paper_key(p)} {attempt+1}/{NOTE_ATTEMPTS} {','.join(flags)}")
        try:
            note, tags = summarize_ko(title, abstract, corrections=flags)
        except urllib.error.HTTPError:
            return "", fallback, ["generation-incomplete"]
        if not note:
            flags = ["generation-incomplete"]
            continue
        # 이미 내용 오류 판정을 받은 동일 문장을 다시 투표에 부치지 않는다.
        key = _digest(note)
        if key in rejected:
            flags = rejected[key]
            continue
        flags = guard.issues(title, abstract, note) or review_note(p, note)
        if not flags:
            return note, tags or fallback, []
        if flags == ["review-format"]:
            break
        if flags[0] in SERVICE_ERRORS:
            return "", tags or fallback, flags
        rejected[key] = flags

    if recover:
        print(f"  누락 방지 항목별 재작성 {paper_key(p)}")
        note = section_summary(title, abstract, [f for f in flags if f in allowed])
        if note and _digest(note) not in rejected:
            flags = guard.issues(title, abstract, note) or review_note(p, note)
            if not flags:
                return note, tags or fallback, []
    return "", tags or fallback, flags


def summarize_papers(papers, label="", *, recover=False):
    """원문과 일치하는 기존 요약은 유지하고, 신규·변경·재시도 대상만 생성·검증한다."""
    todo = []
    for p in papers:
        if not current_note(p):
            reconcile_note(p, dict(p))
        if (p.get("summary_ko") or "").strip():
            continue
        qa = p.get("_qa") or {}
        # A truncated excerpt cannot replace the full abstract for retries.
        if qa.get("full") and qa["full"] != source_key(p, full=True):
            continue
        if qa.get("flags") in (["source-incomplete"], ["intro-only"]):
            continue
        # 이전에 세 번 반려된 건도 새 실행에서 재시도하되, 한 실행의 요청 수는 제한한다.
        todo.append(p)
    if not todo:
        return papers
    if not ANTHROPIC_API_KEY:
        for p in todo:
            p["specialty"] = p.get("specialty") or guess_specialties(f"{p.get('title', '')} {p.get('abstract', '')}")
        return papers

    print(f"  {label}요약 {len(todo)}편 (동시 {SUMMARY_WORKERS})")
    done = 0
    with ThreadPoolExecutor(max_workers=max(1, SUMMARY_WORKERS)) as ex:
        futures = {ex.submit(checked_summary, p, recover=recover): p for p in todo}
        for fut in as_completed(futures):
            p = futures[fut]
            try:
                summary_ko, specialty, flags = fut.result()
            except Exception as e:
                flags = ["guard-error"]
                summary_ko, specialty = "", guess_specialties(f"{p.get('title', '')} {p.get('abstract', '')}")
            if flags:
                print(f"  요약 보류 {paper_key(p)} {','.join(flags)}")
            p["summary_ko"] = summary_ko
            tries = p.get("_qa", {}).get("attempts", 0)
            # Provider failures do not count as a clinical rejection.
            if any(flag in SERVICE_ERRORS for flag in flags):
                tries -= 1
            stamp(p, "held" if flags else "checked", flags, tries)
            p["specialty"] = specialty or guess_specialties(f"{p.get('title', '')} {p.get('abstract', '')}")
            done += 1
            if done % 20 == 0 or done == len(todo):
                print(f"    ...{done}/{len(todo)}")
    return papers


def restore_held_abstracts(papers):
    """최근 검색 범위 밖의 미완료 논문도 이전과 일치하는 전체 초록을 다시 받아 검수한다."""
    missing = {}
    for p in papers:
        qa = p.get("_qa") or {}
        key = paper_key(p)
        if (not p.get("summary_ko") and key.isdigit() and qa.get("full")
                and source_key(p, full=True) != qa["full"] and current_note(p)):
            missing[key] = p
    if not missing:
        return
    recovered = fetch_abstracts_by_pmids(list(missing))
    for key, p in missing.items():
        abstract = recovered.get(key, {}).get("abstract")
        if not abstract:
            continue
        complete = dict(p, abstract=abstract)
        if source_key(complete, full=True) == p["_qa"]["full"] and current_note(complete):
            p["abstract"] = abstract
        else:
            print(f"  재검수용 전체 초록 불일치 {key}")


def summary_issue(p):
    """공개 화면에는 검수 원인만 전달하고 모델 응답이나 내부 기록은 노출하지 않는다."""
    qa = p.get("_qa") or {}
    flags = set(qa.get("flags", []))
    if flags.intersection({"source-incomplete", "intro-only"}):
        return "source"
    if flags.intersection(SERVICE_ERRORS) or not flags:
        return "service"
    if flags.intersection({"sample-size", "dose-unit-rate", "unparsed-dose", "percentage", "interval", "numbers_groups", "drug_dose_route"}):
        return "numbers"
    return "verification"

# ── Clinician's Brief ──

def cb_article_id(url):
    """URL 기반 결정적 ID. 실행할 때마다 값이 바뀌지 않아 읽음/북마크 상태가 유지된다."""
    return "cb_" + hashlib.sha256(url.encode("utf-8")).hexdigest()[:12]

def normalize_date(value):
    """기존 papers.json의 날짜 표기를 YYYY-MM-DD로 통일."""
    if not value:
        return ""
    for fmt in ("%Y-%m-%d", "%Y %b %d"):
        try:
            return datetime.strptime(str(value).strip(), fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return ""

MONTH_NUM = {m: i + 1 for i, m in enumerate(
    ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"])}

def parse_pub_date(value):
    """PubMed·ISO 날짜 표기를 정렬용 (연, 월, 일) 튜플로 바꾼다.
    '2026-11-05', '2026 Nov 5', '2026 Nov', '2026 Nov-Dec', '2026' 등을 처리하고,
    해석할 수 없는 값은 (0, 0, 0)으로 두어 맨 뒤로 보낸다.

    정규화 규칙(P-8): 일·월이 없는 날짜는 해당 기간의 첫날로 본다.
    '2026 Nov-Dec' → (2026, 11, 1) (범위 시작월 1일), '2026 Nov' → (2026, 11, 1),
    '2026' → (2026, 1, 1). date 문자열 표기 자체는 그대로 두고 정렬 키만
    정규화한다. 예전에는 일 없는 날짜가 (연, 월, 0)으로 정렬돼 같은 달 1일
    논문보다 뒤로 밀렸다."""
    s = str(value or "").strip()
    if not s:
        return (0, 0, 0)
    m = re.match(r'^(\d{4})-(\d{1,2})-(\d{1,2})$', s)
    if m:
        return (int(m.group(1)), int(m.group(2)), int(m.group(3)))
    m = re.match(r'^(\d{4})\s+([A-Za-z]{3})(?:\s*[-\u2013]\s*[A-Za-z]{3})?(?:\s+(\d{1,2}))?$', s)
    if m:
        return (int(m.group(1)), MONTH_NUM.get(m.group(2).title(), 1), int(m.group(3) or 1))
    m = re.match(r'^(\d{4})$', s)
    if m:
        return (int(m.group(1)), 1, 1)
    return (0, 0, 0)

def paper_sort_key(item):
    """최신순 정렬 키: (수집일, 발행일) 내림차순.

    발행일만 쓰면 미래 호수 날짜(2026 Dec 1 등)가 맨 위를 차지해 오늘 새로 들어온 논문이
    아래로 밀렸다. 먼저 수집일(added_at)로 비교하고, 같은 날 들어온 논문끼리만 발행일로
    가른다. added_at이 없는 예전 항목은 ''(가장 오래된 수집일)로 두어 맨 아래로 간다.
    """
    return (str(item.get("added_at") or ""), parse_pub_date(item.get("date")))


def sort_papers(papers):
    """논문 목록을 저장 순서(수집일·발행일 내림차순)로 정렬해 돌려준다."""
    return sorted(papers, key=paper_sort_key, reverse=True)


def load_previous_papers():
    """이전 papers.json의 PubMed 논문 목록(누적 병합의 기준)."""
    try:
        with open("papers.json", encoding="utf-8") as f:
            data = json.load(f)
        return data.get("papers", [])
    except (OSError, ValueError):
        return []

def paper_key(item):
    """논문 고유 키. PubMed는 pmid(id)를, 그 밖에는 url을 쓴다."""
    for k in ("pmid", "id", "url"):
        v = item.get(k)
        if v not in (None, ""):
            return str(v).strip()
    return ""


def normalize_content_text(value):
    """제목·저자 비교용 정규화: 소문자화, 구두점·공백 정리.
    대소문자·공백·구두점 차이만 있는 동일 논문을 같은 것으로 본다."""
    s = str(value or "").lower()
    s = re.sub(r"[^\w\s]", " ", s, flags=re.UNICODE)
    return re.sub(r"\s+", " ", s).strip()


def content_key(item):
    """제목+저자 기준 중복 판별 키. 제목이 없으면 빈 문자열(판별 불가)."""
    title = normalize_content_text(item.get("title"))
    if not title:
        return ""
    return title + "|" + normalize_content_text(item.get("authors"))


def _dedupe_rank(item):
    """중복 쌍에서 남길 항목의 우선순위: DOI 보유 > 초록+요약 길이 > 발행일 최신순."""
    return (
        1 if (item.get("doi") or "").strip() else 0,
        len(item.get("abstract") or "") + len(item.get("summary_ko") or ""),
        parse_pub_date(item.get("date")),
    )


def dedupe_papers(papers):
    """제목+저자가 같은 중복 논문을 하나로 합친다(P-1).

    - pmid가 달라 merge_papers의 id 기준 중복 제거를 빠져나간 쌍이 대상이다.
      (예: 42901211/42896600 — 동일 제목·저자·초록, 한쪽만 DOI 보유)
    - 남기는 쪽: DOI 보유 → 초록+요약이 긴 쪽 → 발행일이 최신인 쪽 순.
    - 버려지는 쪽에 있던 식별자(pmc_id·doi)와 빈 필드는 남는 쪽에 채워 넣는다.
    - added_at은 두 쪽 중 더 이른 수집일을 유지한다.
    """
    kept = []
    by_content = {}
    for p in papers:
        key = content_key(p) or ("__key__" + paper_key(p))
        old = by_content.get(key)
        if old is None:
            by_content[key] = p
            kept.append(p)
            continue
        if _dedupe_rank(p) > _dedupe_rank(old):
            winner, loser = p, old
        else:
            winner, loser = old, p
        for field in ("pmc_id", "doi"):
            if not (winner.get(field) or "").strip() and (loser.get(field) or "").strip():
                winner[field] = loser[field]
        if not winner.get("abstract") and loser.get("abstract"):
            before = dict(winner)
            winner["abstract"] = loser["abstract"]
            reconcile_note(winner, before, fresh=True)
        if (not winner.get("summary_ko") and not winner.get("_qa") and loser.get("summary_ko")
                and current_note(loser) and source_key(winner, full=True) == source_key(loser, full=True)):
            winner["summary_ko"] = loser["summary_ko"]
            if loser.get("_qa"):
                winner["_qa"] = dict(loser["_qa"])
        if not normalize_specialty(winner.get("specialty")) and loser.get("specialty"):
            winner["specialty"] = loser["specialty"]
        old_added, new_added = (old.get("added_at") or ""), (p.get("added_at") or "")
        winner["added_at"] = min(a for a in (old_added, new_added) if a) if (old_added or new_added) else ""
        if winner is not old:
            kept[kept.index(old)] = winner
            by_content[key] = winner
    return kept

def merge_papers(fresh, previous):
    """새로 받아온 논문을 기존 papers.json 목록에 누적 병합한다.

    - 같은 논문의 원문이 그대로면 이전 요약을 유지하고, 달라지면 다시 검수한다.
      (summarize_papers가 summary_ko 있는 논문을 건너뛰므로 API 비용도 다시 들지 않는다)
    - pmid가 달라 id 기준으로는 잡히지 않지만 제목+저자가 같은 논문도 같은 논문으로
      본다(P-1). 새로 들어온 쪽이 기존 쪽의 DOI·PMC ID를 채워 주고, added는 세지 않는다.
    - 이미 있던 논문의 added_at(처음 수집한 날)은 건드리지 않는다.
    - 빈 값은 덮어쓰지 않으므로, 새 수집에 pmc_id·doi가 없어도 예전에 받아 둔 값이 남는다.
    - 이번 수집 범위(retmax=30, 최근 60일) 밖으로 밀려난 과거 논문도 하나도 버리지 않고 유지한다.
    - 마지막에 dedupe_papers()로 기존 목록 안에 이미 쌓인 제목+저자 중복도 함께 정리한다.
    - 반환값: (병합된 전체 목록, 이번에 새로 추가된 편수). 정렬은 호출 쪽에서 한다.
    """
    prev_by_key = {}
    prev_by_content = {}
    for p in previous:
        k = paper_key(p)
        if k and k not in prev_by_key:
            prev_by_key[k] = p
        ck = content_key(p)
        if ck and ck not in prev_by_content:
            prev_by_content[ck] = p

    merged = []
    seen = set()
    seen_content = set()
    added = 0
    for p in fresh:
        k = paper_key(p)
        if not k or k in seen:
            continue
        seen.add(k)
        ck = content_key(p)
        if ck and ck in seen_content:
            continue
        if ck:
            seen_content.add(ck)
        old = prev_by_key.get(k)
        if old is None and ck:
            old = prev_by_content.get(ck)
        if old is None:
            merged.append(p)
            added += 1
            continue
        # 이미 있던 논문: 제목·초록을 갱신한 뒤 요약을 그대로 사용할 수 있는지 확인
        item = dict(old)
        for field, value in p.items():
            if field in ("summary_ko", "specialty", "added_at"):
                continue
            if value not in (None, "", []):
                item[field] = value
        # 처음 수집한 날짜(added_at)는 기존 값을 유지한다
        item["added_at"] = old.get("added_at") or ""
        # 예전에 숫자만 저장된 PMC ID는 링크가 깨지므로 함께 교정한다
        if item.get("pmc_id"):
            item["pmc_id"] = normalize_pmc_id(item["pmc_id"])
        if not item.get("summary_ko") and p.get("summary_ko"):
            item["summary_ko"] = p["summary_ko"]
        if not item.get("specialty") and p.get("specialty"):
            item["specialty"] = p["specialty"]
        reconcile_note(item, old, fresh=bool(p.get("abstract")))
        merged.append(item)

    # 이번에 다시 받아오지 않은 과거 논문도 순서 그대로 뒤에 붙인다
    for p in previous:
        k = paper_key(p)
        if not k or k in seen:
            continue
        seen.add(k)
        ck = content_key(p)
        if ck and ck in seen_content:
            continue
        if ck:
            seen_content.add(ck)
        merged.append(p)
    return dedupe_papers(merged), added

def _load_papers_json():
    with open("papers.json", encoding="utf-8") as f:
        return json.load(f)


# ── 기존 papers.json 초록·PMC ID 소급 채우기 ──
# efetch는 한 번에 여러 PMID를 받을 수 있다. 150편씩 묶으면 370여 편도 3번에 끝난다.
EFETCH_BATCH = 150
MIN_BACKFILL_ABSTRACT = 500  # 이보다 짧은 초록은 예전 500자 하드컷으로 잘린 것으로 본다


def fetch_abstracts_by_pmids(pmids, batch=EFETCH_BATCH, pause=0.4):
    """pmid 목록을 batch 단위로 efetch에 묶어 보내 {pmid: {abstract, pmc_id, doi}}를 만든다.
    한 묶음이 실패해도 나머지 묶음은 계속 진행한다."""
    ids = [str(p).strip() for p in pmids if str(p).strip()]
    out = {}
    for start in range(0, len(ids), max(1, batch)):
        chunk = ids[start:start + batch]
        try:
            out.update(parse_efetch(fetch_efetch_xml(chunk)))
            print(f"  efetch {start + 1}~{start + len(chunk)}편 완료 ({len(out)}편 수집)")
        except Exception as e:
            print(f"  efetch 실패 ({start + 1}~{start + len(chunk)}): {e}")
        time.sleep(pause)
    return out


def apply_backfill(papers, fetched):
    """기존 논문 목록에 efetch 결과를 조용히 덧입힌다.

    - abstract: 받아온 초록이 지금보다 길 때만 교체(2,000자·문장 경계). 절대 짧아지지 않는다.
    - pmc_id·doi: 비어 있을 때만 채운다(기존 값을 덮어쓰지 않는다).
    - 원문이 바뀌면 기존 요약을 보류하고 진료과목·제목·날짜는 유지한다.
    반환: {"abstract": 늘린 편수, "pmc": 추가한 편수, "doi": 추가한 편수, "missing": 미수집 편수}
    """
    stats = {"abstract": 0, "pmc": 0, "doi": 0, "missing": 0}
    for p in papers:
        info = fetched.get(paper_key(p))
        if not info:
            stats["missing"] += 1
            continue
        new_abs = truncate_abstract(info.get("abstract"))
        old_abs = (p.get("abstract") or "").strip()
        if new_abs and len(new_abs) > len(old_abs):
            before = dict(p)
            p["abstract"] = info["abstract"]
            reconcile_note(p, before, fresh=True)
            p["abstract"] = new_abs
            stats["abstract"] += 1
        pmc = (info.get("pmc_id") or "").strip()
        if pmc and not (p.get("pmc_id") or "").strip():
            p["pmc_id"] = pmc
            stats["pmc"] += 1
        doi = (info.get("doi") or "").strip()
        if doi and not (p.get("doi") or "").strip():
            p["doi"] = doi
            stats["doi"] += 1
    return stats


def backfill_existing(path="papers.json", batch=EFETCH_BATCH):
    """papers.json의 PubMed 논문 초록을 2,000자까지 다시 받아 채우고 pmc_id·doi를 채운다.
    바뀐 원문은 재검수하고 진료과목·날짜는 유지한다.
    실행: python fetch_papers.py --backfill"""
    try:
        data = _load_papers_json()
    except (OSError, ValueError) as e:
        print(f"papers.json을 읽지 못했습니다: {e}")
        return 1
    papers = data.get("papers", [])
    targets = [p for p in papers if paper_key(p).isdigit()]
    if not targets:
        print("소급 채울 PubMed 논문이 없습니다.")
        return 0

    short_cut = [p for p in targets if len((p.get("abstract") or "")) <= MIN_BACKFILL_ABSTRACT]
    no_pmc = [p for p in targets if not (p.get("pmc_id") or "").strip()]
    print(f"대상 {len(targets)}편 — 500자 이하로 잘렸거나 짧은 초록 {len(short_cut)}편, "
          f"PMC ID 없는 편 {len(no_pmc)}편")

    fetched = fetch_abstracts_by_pmids([paper_key(p) for p in targets], batch=batch)
    if not fetched:
        print("efetch에서 아무 것도 받지 못했습니다 — papers.json을 그대로 둡니다.")
        return 1

    stats = apply_backfill(targets, fetched)
    if stats["abstract"] or stats["pmc"] or stats["doi"]:
        changed = [p for p in targets if "source-changed" in p.get("_qa", {}).get("flags", [])
                   and paper_key(p) in fetched and not p.get("summary_ko")]
        for p in changed:
            p["abstract"] = fetched[paper_key(p)]["abstract"]
        summarize_papers(changed, "보강 ")
        trim_abstracts(changed)
        validate_bindings(data)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
        try:
            write_web_split(data)
        except Exception as e:
            print(f"웹 파생 파일 갱신 실패: {e}")
    print(f"초록 늘림 {stats['abstract']}편 · PMC ID {stats['pmc']}편 · DOI {stats['doi']}편 추가 "
          f"(응답 없음 {stats['missing']}편)")
    lengths = [len(p.get("abstract") or "") for p in targets]
    if lengths:
        print(f"초록 길이: 최소 {min(lengths)}자 / 중앙값 {sorted(lengths)[len(lengths) // 2]}자 / 최대 {max(lengths)}자")
    return 0


def repair_existing():
    """papers.json만 제자리에서 복구한다(PubMed 수집·API 호출 없음).
    실행: python fetch_papers.py --repair"""
    try:
        data = _load_papers_json()
    except (OSError, ValueError) as e:
        print(f"papers.json을 읽지 못했습니다: {e}")
        return 1
    fixed = repair_paper_summaries(data.get("papers", []), publish=True)
    fixed += repair_paper_summaries(data.get("clinicians_brief", []), publish=True)
    if fixed:
        with open("papers.json", "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        try:
            write_web_split(data)
        except Exception as e:
            print(f"웹 파생 파일 갱신 실패: {e}")
    print(f"복구 {fixed}건")
    return check_existing() if fixed else 0


def check_existing():
    """papers.json에 카드용이 아닌 원문 JSON 문자열이 남았는지, 그리고 각 항목에
    수집일(added_at, YYYY-MM-DD)이 들어 있는지 검사한다.
    실행: python fetch_papers.py --check (문제가 있으면 종료코드 1)"""
    try:
        data = _load_papers_json()
    except (OSError, ValueError) as e:
        print(f"papers.json을 읽지 못했습니다: {e}")
        return 1
    validate_bindings(data)
    broken = []
    bad_added = []
    dup_content = []
    seen_content = {}
    for group in ("papers", "clinicians_brief"):
        for item in data.get(group, []):
            key = paper_key(item) or item.get("url", "")
            if looks_like_raw_json(item.get("summary_ko")):
                broken.append((group, key))
            if group == "papers":
                ck = content_key(item)
                if ck:
                    if ck in seen_content:
                        dup_content.append((seen_content[ck], key))
                    else:
                        seen_content[ck] = key
            if not isinstance(item.get("specialty"), list):
                print(f"  specialty 형식 이상(목록 아님): {key}")
            added = str(item.get("added_at") or "").strip()
            if not re.match(r'^\d{4}-\d{2}-\d{2}$', added):
                bad_added.append((group, key, added))
    print(f"검사 대상: 논문 {len(data.get('papers', []))}편 + CB {len(data.get('clinicians_brief', []))}편")
    if dup_content:
        print(f"제목+저자 중복 {len(dup_content)}쌍:")
        for a, b in dup_content[:20]:
            print(f"  - {a} / {b}")
    else:
        print("제목+저자 중복 0쌍")
    if bad_added:
        print(f"수집일(added_at)이 없거나 형식이 틀린 항목 {len(bad_added)}건:")
        for group, key, added in bad_added[:20]:
            print(f"  - [{group}] {key} added_at={added!r}")
    else:
        print("수집일(added_at) 누락 0건")
    if broken:
        print(f"원문 JSON이 남은 항목 {len(broken)}건:")
        for group, key in broken:
            print(f"  - [{group}] {key}")
    else:
        print("원문 JSON이 남은 항목 0건")
    return 1 if (broken or bad_added or dup_content) else 0


def load_previous_cb():
    """이전 papers.json의 CB 아티클을 URL → 항목으로 불러온다."""
    try:
        with open("papers.json", encoding="utf-8") as f:
            data = json.load(f)
        return {a["url"]: a for a in data.get("clinicians_brief", []) if a.get("url")}
    except (OSError, ValueError):
        return {}

CB_TITLE_RE = re.compile(
    r'href="(/article/[^"#?]+)"[^>]*>\s*(?:<span[^>]*>)?([^<]{5,300}?)\s*(?:</span>)?\s*</a>'
)
CB_CATEGORY_RE = re.compile(r'href="/clinical-skills/([^"]+)"[^>]*>\s*([^<]{2,80}?)\s*</a>')

def parse_cb_page(page_html, default_category):
    """목록 페이지에서 실제 아티클 카드(제목 + 카테고리)만 뽑는다.
    푸터의 정책 안내 링크 등 카드가 아닌 링크는 제외한다."""
    body = page_html.split("<footer", 1)[0]
    cards = []
    for m in CB_TITLE_RE.finditer(body):
        path = m.group(1)
        slug = path.rsplit("/", 1)[-1]
        if slug in CB_EXCLUDE_SLUGS:
            continue
        title = html_lib.unescape(m.group(2)).strip()
        if len(title) < 10:
            continue
        # 카드 위쪽에서 가장 가까운 카테고리 링크를 카테고리로 사용
        before = body[max(0, m.start() - 4000):m.start()]
        cats = CB_CATEGORY_RE.findall(before)
        category = html_lib.unescape(cats[-1][1]).strip() if cats else default_category
        cards.append((title, "https://www.cliniciansbrief.com" + path, category))
    return cards

def clean_text(text):
    return html_lib.unescape(re.sub(r'\s+', ' ', text)).strip()

def cb_extract_excerpt(page_html):
    """아티클 페이지 HTML에서 요약용 본문(원문 제공 텍스트만)을 꺼낸다(P-2).

    Clinician's Brief는 meta description이 비어 있는 글이 많다(2026-12-10 확인:
    초록·요약 둘 다 없던 9편 모두 description이 ""). 그래서 순서대로 찾는다.
    1) meta description / og:description / twitter:description / JSON-LD description
       (비어 있지 않은 것만)
    2) <main> 안 첫 번째 실질 문단들(스폰서 고지·저자 약력·제작 크레딧 제외)을
       500자까지 이어 붙인 것. 문장 경계에서 자른다(truncate_abstract).
    원문에 없는 문장은 만들지 않는다. 찾지 못하면 ""를 돌려준다.
    """
    page = page_html or ""

    def _meta_content(pattern):
        m = re.search(pattern, page)
        return clean_text(m.group(1)) if m else ""

    for pattern in (
        r'<meta[^>]+name="description"[^>]+content="([^"]+)"',
        r'<meta[^>]+property="og:description"[^>]+content="([^"]+)"',
        r'<meta[^>]+name="twitter:description"[^>]+content="([^"]+)"',
    ):
        text = _meta_content(pattern)
        if text:
            return text[:500]
    m = re.search(
        r'<script type="application/ld\+json">(.*?)</script>', page, re.DOTALL)
    if m:
        try:
            ld = json.loads(m.group(1))
            text = clean_text(ld.get("description") or "")
            if text:
                return text[:500]
        except ValueError:
            pass

    main = page[page.find("<main"):] if "<main" in page else page
    paras = []
    for raw in re.findall(r'<p[^>]*>(.*?)</p>', main, re.DOTALL):
        text = clean_text(re.sub(r'<[^>]+>', '', raw))
        if len(text) < 40:
            continue
        # 공유 버튼·스폰서 고지가 본문 첫 문장과 한 <p>에 섞여 들어오는 경우가 있다
        if "PostPost" in text or text.startswith("Sponsored by"):
            continue
        if text.startswith("This content is provided by"):
            continue
        if any(s in text for s in ("LinkedIn.com", "Producer", "Project Manager",
                                   "Sound Editing", "SUGGESTED READING")):
            continue
        # 저자 약력 문단(자격증 나열, 마침표 거의 없음)은 본문이 아니다.
        # 약력이 여러 <p>로 쪼개져 있는 경우도 있어, 마침표가 전혀 없는 문단은
        # 자격증이 1개만 있어도 약력으로 본다.
        creds = len(re.findall(r'\b(?:DVM|DACVIM|DACVNU|PhD|MS|VMD)\b', text))
        if text.count(".") == 0 and creds >= 1:
            continue
        if creds >= 3 and text.count(".") <= 1:
            continue
        paras.append(text)
        if len(" ".join(paras)) >= 500:
            break
    return truncate_abstract(" ".join(paras), 500) if paras else ""


def cb_article_excerpt(url):
    """아티클 페이지에서 요약용 본문을 가져온다. 없으면 ""(만들지 않는다)."""
    try:
        req = urllib.request.Request(url, headers={"User-Agent": CB_UA})
        with urllib.request.urlopen(req, timeout=15) as r:
            page = r.read().decode("utf-8", errors="ignore")
        return cb_extract_excerpt(page)
    except Exception as e:
        print(f"    CB 본문 오류: {e}")
        return ""


def previous_cb_items():
    """이전 CB 목록을 결정적 ID로 정리해서 돌려준다(수집 실패 시 대체용).
    상한 없이 저장된 CB 아티클을 전부 돌려준다(CB_MAX는 한 번에 긁는 양에만 쓴다)."""
    items = []
    for url, article in load_previous_cb().items():
        article = dict(article)
        article["id"] = cb_article_id(url)
        article["date"] = normalize_date(article.get("date")) or str(article.get("date") or "")
        article.setdefault("category", "Clinician's Brief")
        items.append(article)
    items.sort(key=lambda a: parse_pub_date(a.get("date")), reverse=True)
    return items

def merge_cb_articles(fresh, previous):
    """Clinician's Brief 아티클을 기존 목록에 누적 병합한다.

    CB_MAX는 '한 번에 긁어오는 양'에만 적용하고, 저장 목록은 기존 글을 모두 유지한 뒤
    새 URL만 위에 보태 날짜순으로 정렬한다.
    """
    prev_by_url = {}
    for a in previous:
        url = a.get("url")
        if url and url not in prev_by_url:
            prev_by_url[url] = a

    merged = []
    seen = set()
    added = 0
    for a in fresh:
        url = a.get("url")
        if not url or url in seen:
            continue
        seen.add(url)
        old = prev_by_url.get(url)
        if old is None:
            merged.append(a)
            added += 1
            continue
        item = dict(old)
        for field, value in a.items():
            # 처음 확인한 날짜와 이미 만든 요약·태그·ID는 유지한다
            if field in ("date", "summary_ko", "specialty", "id", "added_at"):
                continue
            if value not in (None, "", []):
                item[field] = value
        if not item.get("summary_ko") and a.get("summary_ko"):
            item["summary_ko"] = a["summary_ko"]
        if not normalize_specialty(item.get("specialty")) and a.get("specialty"):
            item["specialty"] = a["specialty"]
        reconcile_note(item, old, fresh=bool(a.get("abstract")))
        merged.append(item)

    for a in previous:
        url = a.get("url")
        if not url or url in seen:
            continue
        seen.add(url)
        merged.append(a)

    for a in merged:
        url = a.get("url") or ""
        a["id"] = a.get("id") or (cb_article_id(url) if url else "")
        a["date"] = normalize_date(a.get("date")) or str(a.get("date") or "")
        # CB는 '처음 확인한 날짜(date)'가 곧 수집일이다. 기존 항목은 date로 채운다.
        if not a.get("added_at"):
            a["added_at"] = normalize_date(a.get("date")) or ""
        a.setdefault("category", "Clinician's Brief")
    return merged, added

def fetch_clinicians_brief():
    previous = load_previous_cb()
    today = kst_today()
    cards_out = []
    seen = set()
    for page_url, default_category in CB_CATEGORY_PAGES:
        if len(cards_out) >= CB_MAX:
            break
        try:
            req = urllib.request.Request(page_url, headers={"User-Agent": CB_UA})
            with urllib.request.urlopen(req, timeout=20) as r:
                page_html = r.read().decode("utf-8", errors="ignore")
        except Exception as e:
            print(f"  → CB 목록 오류 ({page_url}): {e}")
            continue

        cards = parse_cb_page(page_html, default_category)
        print(f"  {page_url} → 아티클 {len(cards)}개 발견")
        for title, url, category in cards:
            if len(cards_out) >= CB_MAX or url in seen:
                continue
            seen.add(url)

            prev = previous.get(url, {})
            # 이미 본 아티클은 처음 확인한 날짜를 유지 (매일 NEW로 보이지 않도록)
            date = normalize_date(prev.get("date")) or today
            summary_ko = prev.get("summary_ko") or ""
            # Refresh active articles so changed English introductions invalidate stale notes.
            abstract = cb_article_excerpt(url) or prev.get("abstract") or ""
            time.sleep(0.2)
            specialty = normalize_specialty(prev.get("specialty"))

            cards_out.append({
                "id": cb_article_id(url),
                "added_at": prev.get("added_at") or today,
                "title": title,
                "authors": "Clinician's Brief",
                "journal": "Clinician's Brief",
                "category": category,
                "type": "cb",
                "date": date,
                "url": url,
                "abstract": abstract,
                "summary_ko": summary_ko,
                "specialty": specialty,
            })

    for a in cards_out:
        a["specialty"] = normalize_specialty(a.get("specialty")) or \
            guess_specialties(f"{a['title']} {a['abstract']}")

    if not cards_out:
        print("  → CB 목록 수집 실패: 기존 CB 목록을 유지합니다.")

    # 기존에 저장돼 있던 CB 글을 모두 유지하고 새 글만 위에 병합한다
    merged, added = merge_cb_articles(cards_out, list(previous.values()))
    repair_paper_summaries(merged, publish=True)
    summarize_papers(merged, "CB ", recover=True)
    merged.sort(key=paper_sort_key, reverse=True)
    print(f"  → Clinician's Brief {len(merged)}편 (기존 {len(merged) - added}편 + 신규 {added}편)")
    return merged

def check_web_split():
    """Verify the exact split used by research.html without staging or overwriting it."""
    data = _load_papers_json()
    expected_index, expected_abstracts = web_split(data)
    for path, expected in (("papers-index.json",expected_index),
                           ("papers-abstracts.json",expected_abstracts)):
        with open(path, encoding="utf-8") as file:
            if json.load(file) != expected:
                print(f"원본과 불일치 {path}")
                return 1
    return 0


def main():
    fresh_papers = []
    for j in JOURNALS:
        print(f"Fetching {j['name']}...")
        try:
            papers = get_papers(j)
            fresh_papers.extend(papers)
            print(f"  → {len(papers)}편")
        except Exception as e:
            print(f"  → 오류: {e}")
        time.sleep(0.3)

    if not fresh_papers:
        print("  → PubMed 수집 실패: 기존 논문 목록을 유지합니다.")

    # 새로 받아온 논문을 기존 papers.json과 누적 병합한다.
    # (이미 요약한 논문은 summary_ko·specialty를 그대로 살리고,
    #  이번 수집 범위 밖으로 밀려난 과거 논문도 하나도 버리지 않는다)
    # A corrupt checkout must never be treated as an empty archive.
    if os.path.exists("papers.json"):
        archive = _load_papers_json()
        if not isinstance(archive.get("papers"), list) or not archive["papers"]:
            raise ValueError("이전 논문 목록을 읽을 수 없습니다.")
        if not isinstance(archive.get("clinicians_brief", []), list):
            raise ValueError("이전 해설 목록을 읽을 수 없습니다.")
    previous_papers = load_previous_papers()
    all_papers, added = merge_papers(fresh_papers, previous_papers)
    if previous_papers:
        print(f"  → 기존 {len(previous_papers)}편 보존 + 신규 {added}편 = {len(all_papers)}편")

    # 손상된 응답은 파싱한 문구를 게시하지 않고 빈칸으로 되돌려 다시 검증한다.
    repaired = repair_paper_summaries(all_papers, publish=True)
    if repaired:
        print(f"  → 깨진 요약 {repaired}건 복구")

    if ANTHROPIC_API_KEY:
        restore_held_abstracts(all_papers)
    summarize_papers(all_papers, "PubMed ", recover=True)
    trim_abstracts(all_papers)

    all_papers = sort_papers(all_papers)

    print("Fetching Clinician's Brief...")
    cb_articles = fetch_clinicians_brief()
    if not cb_articles:
        cb_articles = previous_cb_items()
        if cb_articles:
            print(f"  → CB 수집 실패: 기존 CB {len(cb_articles)}편을 유지합니다.")
    repair_paper_summaries(cb_articles, publish=True)

    output = {
        "updated": datetime.utcnow().strftime("%Y-%m-%d %H:%M UTC"),
        "total": len(all_papers),
        "papers": all_papers,
        "clinicians_brief": cb_articles,
    }

    validate_bindings(output)
    held_report(output)
    with open("papers.json.tmp", "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)
    os.replace("papers.json.tmp", "papers.json")
    write_web_split(output)
    if check_existing() or check_web_split():
        raise RuntimeError("논문 갱신 후 검증 실패")

    print(f"\n완료! 논문 {len(all_papers)}편 + CB {len(cb_articles)}편 저장됨 → papers.json")


def web_split(output):
    """research.html 첫 화면용 경량 인덱스(초록 제외)와 초록 지연 로드 파일을 papers.json에서 파생한다.
    (V36 — 1.9MB papers.json을 한 번에 받지 않도록 분리. papers.json 자체는 그대로 둔다.)"""
    validate_bindings(output)
    def strip(items):
        out = []
        for p in items:
            q = {k: v for k, v in p.items() if k not in ("abstract", "_qa")}
            if (p.get("abstract") or "").strip():
                q["has_abs"] = True
                if not (p.get("summary_ko") or "").strip():
                    q["summary_issue"] = summary_issue(p)
            out.append(q)
        return out

    papers = output.get("papers", []) or []
    cb = output.get("clinicians_brief", []) or []
    idx = {
        "updated": output.get("updated", ""),
        "total": output.get("total", len(papers)),
        "papers": strip(papers),
        "clinicians_brief": strip(cb),
    }
    abstracts = {}
    for p in list(papers) + list(cb):
        a = p.get("abstract")
        if a and str(a).strip() and p.get("id") is not None:
            abstracts[str(p["id"])] = a
    return idx, abstracts


def write_web_split(output, index_path="papers-index.json", abstracts_path="papers-abstracts.json"):
    idx, abstracts = web_split(output)
    papers, cb = idx["papers"], idx["clinicians_brief"]
    with open(index_path, "w", encoding="utf-8") as f:
        json.dump(idx, f, ensure_ascii=False, separators=(",", ":"))
    with open(abstracts_path, "w", encoding="utf-8") as f:
        json.dump(abstracts, f, ensure_ascii=False, separators=(",", ":"))
    print(f"웹 경량 인덱스 → {index_path} ({len(idx['papers'])}편 + CB {len(idx['clinicians_brief'])}편) · "
          f"초록 → {abstracts_path} ({len(abstracts)}편)")


if __name__ == "__main__":
    if "--check-web" in sys.argv:
        sys.exit(check_web_split())
    if "--web" in sys.argv:
        _d = _load_papers_json()
        write_web_split(_d)
        sys.exit(0)
    if "--repair" in sys.argv:
        sys.exit(repair_existing())
    if "--backfill" in sys.argv:
        sys.exit(backfill_existing())
    if "--check" in sys.argv:
        sys.exit(check_existing())
    main()
