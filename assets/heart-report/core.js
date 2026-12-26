// 위케어 심장 보고서 — 순수 계산·문서 모듈 (독립 페이지 work/wc/heart-report.html 용)
// WeCare EMR 의 core/echo.js · minescore.js · heart-report.js · heart-report-html.js ·
// heart-figure.js · tracking.js · imaging.js · util.js 의 계산과 문구를 그대로 옮겨 왔다.
// 브라우저 안에서만 돌며 서버·외부 요청이 없다. 환자 정보는 저장하지 않는다.
/* eslint-disable no-unused-vars */

const HRUtil = (() => {
function todayISO(d = new Date()) {
  const tz = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return tz.toISOString().slice(0, 10);
}

function localDate(iso) {
  if (!iso) return '';
  const s = String(iso);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return todayISO(d);
}

function fmtDate(iso) {
  if (!iso) return '-';
  // 날짜만 있는 값은 그대로, 타임스탬프는 기기 시간대 날짜로 (KST 자정~오전 9시 전날 표기 방지)
  const s = localDate(iso) || String(iso).slice(0, 10);
  const [y, m, d] = String(s).split('-');
  if (!y || !m || !d) return String(iso);
  return `${y}.${m}.${d}`;
}

function escapeHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function ageFromBirth(birth, ref = new Date()) {
  if (!birth) return '';
  const b = new Date(String(birth).slice(0, 10));
  if (Number.isNaN(b.getTime())) return '';
  let months = (ref.getFullYear() - b.getFullYear()) * 12 + (ref.getMonth() - b.getMonth());
  if (ref.getDate() < b.getDate()) months -= 1;
  if (months < 0) months = 0;
  const y = Math.floor(months / 12);
  const m = months % 12;
  if (y > 0) return m > 0 ? `${y}년 ${m}개월` : `${y}세`;
  return `${m}개월`;
}
  return { todayISO, localDate, fmtDate, escapeHtml, ageFromBirth };
})();

// 위케어동물의료센터 공개 연락처 — 보고서 푸터에 쓰인다 (사업자번호 등 내부 정보는 넣지 않는다)
const DEFAULT_CLINIC = {
  name: '위케어동물의료센터',
  address: '경기도 고양시 일산동구 위시티4로 46, 상가동 302,303,303A,304호 (식사동, 위시티일산자이2단지아파트)',
  phone: '031-994-6346',
  email: 'wecarevet@naver.com',
  director: '박성수',
};

const HREcho = (() => {
// 심초음파 계측 → ACVIM(2019) 기준 판정 (순수 함수)
// · 개 MMVD(이첨판 폐쇄부전) 병기: B1 / B2 / C / D 참고 판정
// · LVIDdN = LVIDd(cm) / kg^0.294, 좌심방 확장 LA/Ao >= 1.6, 좌심실 확장 LVIDdN >= 1.7
// · FS% · EF%(Teichholz) · E/A · E/E' 참고 판정
// 화면(차트 PACS)은 이 파일의 계산만 쓰고, 수치·문구는 모두 여기서 만든다.

const ECHO_LIMITS = {
  laAo: 1.6,        // LA/Ao >= 1.6 → 좌심방 확장
  lviddn: 1.7,      // LVIDdN >= 1.7 → 좌심실 확장
  fsDogLow: 25,     // 개 FS < 25% → 수축 기능 저하
  fsCatLow: 30,     // 고양이 FS < 30%
  eaHigh: 2.0,      // E/A > 2.0 → 제한성 이완 장애
  eaLow: 0.8,       // E/A < 0.8 → 이완 지연
  eePrimeHigh: 12,  // E/E' > 12 → 충만압 상승
};

// TRPG는 우심실–우심방 압력차다. 이 값만으로 폐동맥압이나 PH 가능성을 분류하지 않는다.
const PH_GRADES = ['없음', '낮음', '중간', '높음'];

/** TRPG(mmHg) = 4 × TR Vmax(m/s)² — 삼첨판 역류 최대 속도에서 계산 */
function trpgFromVmax(vmax) {
  const v = num(vmax);
  if (!v) return 0;
  return round(4 * v * v, 1);
}

/** @deprecated TRPG 단독으로 PH 가능성을 분류할 수 없어 항상 미평가를 반환한다. */
function phGradeFromTrpg() { return ''; }

const MMVD_STAGE_LABEL = {
  B1: 'B1 — 심잡음 있음, 심비대 없음',
  B2: 'B2 — 심비대 기준 충족, 임상 증상 없음',
  C: 'C — 심부전 임상 증상 있음(현재 또는 과거)',
  D: 'D — 말기, 표준 치료에 반응하지 않는 심부전',
  '-': '병기 확인 필요',
};

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

function round(v, digits = 2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/** LVIDdN (무차원) — LVIDd(mm) 를 cm 로 바꿔 kg^0.294 로 나눈다 */
function lviddn(lviddMm, weightKg) {
  const d = num(lviddMm);
  const w = num(weightKg);
  if (!d || !w) return 0;
  return round((d / 10) / (w ** 0.294), 2);
}

/** LA/Ao 비율 */
function laAoRatio(laMm, aoMm) {
  const la = num(laMm);
  const ao = num(aoMm);
  if (!la || !ao) return 0;
  return round(la / ao, 2);
}

/** 단축률 FS% = (LVIDd - LVIDs) / LVIDd × 100 */
function fractionalShortening(lviddMm, lvidsMm) {
  const d = num(lviddMm);
  const s = num(lvidsMm);
  if (!d || !s || s >= d) return 0;
  return round(((d - s) / d) * 100, 1);
}

/** 구혈률 EF% (Teichholz) = (LVIDd³ - LVIDs³) / LVIDd³ × 100 */
function ejectionFraction(lviddMm, lvidsMm) {
  const d = num(lviddMm);
  const s = num(lvidsMm);
  if (!d || !s || s >= d) return 0;
  return round(((d ** 3 - s ** 3) / d ** 3) * 100, 1);
}

/** E/A 비율 */
function eaRatio(e, a) {
  const ev = num(e);
  const av = num(a);
  if (!ev || !av) return 0;
  return round(ev / av, 2);
}

/** E/E' 비율 */
function eePrimeRatio(e, ePrime) {
  const ev = num(e);
  const ep = num(ePrime);
  if (!ev || !ep) return 0;
  return round(ev / ep, 2);
}

/**
 * MMVD 병기 참고 판정
 * @param {{laAo?:number, lviddn?:number, murmur?:boolean|number, clinicalSigns?:boolean, refractory?:boolean}} m
 */
function mmvdStage({ laAo = 0, lviddn: lviddnValue = 0, murmur = false, murmurGrade = 0, clinicalSigns = false, refractory = false } = {}) {
  if (clinicalSigns) return refractory ? 'D' : 'C';
  const grade = num(murmurGrade) || (typeof murmur === 'number' ? num(murmur) : (murmur ? 1 : 0));
  const hasMurmur = murmur === true || grade > 0;
  // B2 자동 판정은 심잡음 ≥3/6과 LA·LV 두 심초음파 기준을 모두 요구한다.
  if (grade >= 3 && laAo >= ECHO_LIMITS.laAo && lviddnValue >= ECHO_LIMITS.lviddn) return 'B2';
  if (hasMurmur && laAo > 0 && lviddnValue > 0 && laAo < ECHO_LIMITS.laAo && lviddnValue < ECHO_LIMITS.lviddn) return 'B1';
  return '-';
}

/** 화면·인쇄 공용 계측값 묶음 */
function echoValues(meas = {}, patient = {}) {
  const weight = num(meas.weight) || num(patient.weight);
  const lvidd = num(meas.lvidd);
  const lvids = num(meas.lvids);
  const la = num(meas.la);
  const ao = num(meas.ao);
  return {
    weight,
    lvidd,
    lvids,
    la,
    ao,
    lviddn: (patient.species || meas.species) === 'cat' ? 0 : lviddn(lvidd, weight),
    laAo: laAoRatio(la, ao),
    fs: fractionalShortening(lvidd, lvids),
    ef: ejectionFraction(lvidd, lvids),
    e: num(meas.e),
    a: num(meas.a),
    ePrime: num(meas.ePrime),
    ea: eaRatio(meas.e, meas.a),
    eePrime: eePrimeRatio(meas.e, meas.ePrime),
    trVmax: num(meas.trVmax),
    hr: num(meas.hr),
    mrGrade: meas.mrGrade || '없음',
    // 삼첨판 역류 · 폐고혈압 — TRPG 는 입력값이 있으면 그대로, 없으면 TR Vmax 로 계산
    trPresent: meas.trPresent === true || Number(meas.trVmax) > 0,
    trpg: num(meas.trpg) || trpgFromVmax(meas.trVmax),
    phGrade: String(meas.phGrade || ''),
    phAuto: false,
  };
}

/** 계측값 → 기준 충족 여부 + 병기 + 자동 소견 초안 */
function echoAssessment(meas = {}, patient = {}) {
  const v = echoValues(meas, patient);
  const species = patient.species || meas.species || 'dog';
  const fsLow = species === 'cat' ? ECHO_LIMITS.fsCatLow : ECHO_LIMITS.fsDogLow;
  const murmurGrade = num(meas.murmurGrade);
  const murmur = meas.murmur === true || murmurGrade > 0;
  const clinicalSigns = Boolean(meas.clinicalSigns);
  const refractory = Boolean(meas.refractory);

  const flags = {
    laEnlarged: v.laAo >= ECHO_LIMITS.laAo,
    lvDilated: v.lviddn >= ECHO_LIMITS.lviddn,
    systolicDysfunction: Boolean(v.fs) && v.fs < fsLow,
    relaxationAbnormal: Boolean(v.ea) && v.ea < ECHO_LIMITS.eaLow,
    restrictiveFilling: v.ea > ECHO_LIMITS.eaHigh,
    highFillingPressure: v.eePrime > ECHO_LIMITS.eePrimeHigh,
    pulmonaryHypertension: ['중간', '높음'].includes(v.phGrade),
    // 삼첨판 역류(TR) — 체크했거나 TR Vmax 를 쟀으면 소견이 있다
    tr: Boolean(v.trPresent),
    ph: Boolean(v.phGrade && v.phGrade !== '없음'),
    phGrade: v.phGrade || '',
    murmur,
    clinicalSigns,
    refractory,
  };

  const stage = species === 'cat' ? '-' : mmvdStage({ laAo: v.laAo, lviddn: v.lviddn, murmur, murmurGrade, clinicalSigns, refractory });
  const findings = [];

  if (flags.laEnlarged) findings.push(`좌심방 확장 — LA/Ao ${v.laAo} (참고치 < ${ECHO_LIMITS.laAo})`);
  else if (v.laAo) findings.push(`좌심방 크기 정상 범위 — LA/Ao ${v.laAo} (참고치 < ${ECHO_LIMITS.laAo})`);

  if (flags.lvDilated) findings.push(`좌심실 확장 — LVIDdN ${v.lviddn} (참고치 < ${ECHO_LIMITS.lviddn})`);
  else if (v.lviddn) findings.push(`좌심실 크기 정상 범위 — LVIDdN ${v.lviddn} (참고치 < ${ECHO_LIMITS.lviddn})`);

  if (v.mrGrade && v.mrGrade !== '없음') findings.push(`승모판 역류(MR) ${v.mrGrade}`);
  if (flags.systolicDysfunction) findings.push(`좌심실 수축 기능 저하 — FS ${v.fs}%${v.ef ? `, EF ${v.ef}%` : ''}`);
  else if (v.fs) findings.push(`좌심실 수축 기능 유지 — FS ${v.fs}%${v.ef ? `, EF ${v.ef}%` : ''}`);

  if (flags.restrictiveFilling) findings.push(`제한성 이완 장애 패턴 — E/A ${v.ea}`);
  else if (flags.relaxationAbnormal) findings.push(`이완 지연 패턴 — E/A ${v.ea}`);
  if (flags.highFillingPressure) findings.push(`좌심실 충만압 상승 의심 — E/E' ${v.eePrime}`);
  if (flags.tr) {
    const trParts = [];
    if (v.trVmax) trParts.push(`TR Vmax ${v.trVmax} m/s`);
    if (v.trpg) trParts.push(`TRPG ${v.trpg} mmHg`);
    findings.push(`삼첨판 역류(TR)${trParts.length ? ` — ${trParts.join(', ')}` : ''}`);
  }
  if (flags.ph) {
    const phTxt = v.phGrade && v.phGrade !== '없음' ? `폐고혈압(PH) ${v.phGrade}` : '';
    if (phTxt) findings.push(`PH 가능성 수의사 평가: ${v.phGrade}`);
  }
  if (v.trVmax || v.trpg) findings.push(`TRPG ${v.trpg} mmHg는 우심실–우심방 압력차입니다. PH 가능성은 TR Vmax와 심실·폐동맥·우심방/후대정맥 소견을 함께 평가해야 합니다.`);
  if (flags.clinicalSigns) findings.push('심부전 임상 증상 동반 — 기침·호흡곤란·실신·복수 여부 확인');

  if (stage === '-' && !findings.length) findings.push('판정에 필요한 계측값과 진단 확인 필요');

  const impression = stage === '-'
    ? '병기 확인 필요 — 진단 및 계측값 검토'
    : `${MMVD_STAGE_LABEL[stage]} (ACVIM 2019 참고)`;

  return { values: v, flags, stage, stageLabel: MMVD_STAGE_LABEL[stage], findings, impression, limits: { ...ECHO_LIMITS, fsLow } };
}

/** 판독 초안 텍스트 (표준 병원 톤, 보호자 설명용 아님 — 의무기록) */
function echoDraftText(assessment, meas = {}) {
  const v = assessment.values;
  const lines = [];
  lines.push('[심초음파 계측]');
  const pairs = [
    ['LVIDd', v.lvidd, 'mm'], ['LVIDs', v.lvids, 'mm'], ['LA', v.la, 'mm'], ['Ao', v.ao, 'mm'],
    ['LVIDdN', v.lviddn, ''], ['LA/Ao', v.laAo, ''], ['FS', v.fs, '%'], ['EF', v.ef, '%'],
    ['E', v.e, 'm/s'], ['A', v.a, 'm/s'], ['E/A', v.ea, ''], ["E'", v.ePrime, 'cm/s'], ["E/E'", v.eePrime, ''],
    ['TR Vmax', v.trVmax, 'm/s'], ['TRPG', v.trpg, 'mmHg'], ["폐고혈압", v.phGrade && v.phGrade !== '없음' ? v.phGrade : '', ''], ['체중', v.weight, 'kg'],
  ];
  lines.push(pairs.filter(([, value]) => Number(value) > 0).map(([k, value, unit]) => `${k} ${value}${unit || ''}`).join(' · '));
  lines.push('');
  lines.push('[판정]');
  for (const f of assessment.findings) lines.push(`· ${f}`);
  lines.push('');
  lines.push(`[결론] ${assessment.impression}`);
  if (meas.note) lines.push(`[비고] ${meas.note}`);
  return lines.join('\n');
}

/** 한 줄 요약 (PACS 목록·카드용) */
function echoSummaryLine(meas = {}, patient = {}) {
  const a = echoAssessment(meas, patient);
  const parts = [];
  if (a.values.laAo) parts.push(`LA/Ao ${a.values.laAo}`);
  if (a.values.lviddn) parts.push(`LVIDdN ${a.values.lviddn}`);
  if (a.values.fs) parts.push(`FS ${a.values.fs}%`);
  if (a.stage !== '-') parts.push(`MMVD ${a.stage}`);
  return parts.join(' · ');
}
  return { trpgFromVmax, phGradeFromTrpg, round, lviddn, laAoRatio, fractionalShortening, ejectionFraction, eaRatio, eePrimeRatio, mmvdStage, echoValues, echoAssessment, echoDraftText, echoSummaryLine, ECHO_LIMITS, PH_GRADES, MMVD_STAGE_LABEL };
})();

const HRMine = (() => {
// MINE score — MMVD 중증도 점수 (순수 계산)
//
// · MINE score 2 : Vezzosi et al. 2025(간편판) — LA/Ao · LVIDDn · E파 세 항목
//   각 1~4 / 1~4 / 1~3 점, 합계 3~11점 → 경증(3~4) · 중등도(5~6) · 고위험(7~10) · 말기(11)
//   B2 중 7점 이상은 2025년 연구에서 고위험 점수 범위로 분류된다.
// · MINE score(원본, 2021) : 위 세 항목 + FS(%) — 합계 4~14점
//   경증(4~5) · 중등도(6~7) · 고위험(8~12) · 말기(13~14)
//
// 수치는 화면에 보이는 값(반올림된 값)으로 점수를 낸다 — 1.70 이 '2점'인데 화면에 1.7 로 보이는
// 불일치를 만들지 않기 위해서다. 자세한 배경은 docs/heart-report.md 참고.

const num = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  // 0 이하는 '측정하지 않음' — 0 에 1점을 주면 기록 없는 환자가 경증으로 보인다
  return Number.isFinite(n) && n > 0 ? n : null;
};

const round = (v, digits) => {
  const f = 10 ** digits;
  return Math.round(Number(v) * f) / f;
};

/** LA/Ao 점수 — 1: <1.70 · 2: 1.70~1.90 · 3: 1.91~2.50 · 4: >2.50 */
function laAoPoint(value) {
  const v = num(value);
  if (v === null) return null;
  const r = round(v, 2);
  if (r < 1.7) return 1;
  if (r <= 1.9) return 2;
  if (r <= 2.5) return 3;
  return 4;
}

/** LVIDDn 점수 — 1: <1.70 · 2: 1.70~2.00 · 3: 2.01~2.30 · 4: >2.30 */
function lviddnPoint(value) {
  const v = num(value);
  if (v === null) return null;
  const r = round(v, 2);
  if (r < 1.7) return 1;
  if (r <= 2.0) return 2;
  if (r <= 2.3) return 3;
  return 4;
}

/** E파 점수 — 1: <1.20 · 2: 1.20~1.50 · 3: >1.50 (m/s) */
function eVelPoint(value) {
  const v = num(value);
  if (v === null) return null;
  const r = round(v, 2);
  if (r < 1.2) return 1;
  if (r <= 1.5) return 2;
  return 3;
}

/** FS 점수(원본 MINE) — 1: <45 · 2: 45~50 · 3: >50 (%) */
function fsPoint(value) {
  const v = num(value);
  if (v === null) return null;
  const r = round(v, 1);
  if (r < 45) return 1;
  if (r <= 50) return 2;
  return 3;
}

const MINE2_CUTS = [
  { key: 'laAo', label: 'LA/Ao', title: '좌심방 크기', digits: 2, bands: ['< 1.70', '1.70–1.90', '1.91–2.50', '> 2.50'] },
  { key: 'lviddn', label: 'LVIDDn', title: '좌심실 크기', digits: 2, bands: ['< 1.70', '1.70–2.00', '2.01–2.30', '> 2.30'] },
  { key: 'e', label: 'E파', title: '충만 속도', digits: 2, bands: ['< 1.20', '1.20–1.50', '> 1.50'] },
];

const MINE2_GRADES = [
  { key: 'mild', label: '경증', range: '3–4점', tone: 'green' },
  { key: 'moderate', label: '중등도', range: '5–6점', tone: 'amber' },
  { key: 'severe', label: '고위험', range: '7–10점', tone: 'red' },
  { key: 'late', label: '말기', range: '11점', tone: 'red' },
];

const MINE_GRADES = [
  { key: 'mild', label: '경증', range: '4–5점', tone: 'green' },
  { key: 'moderate', label: '중등도', range: '6–7점', tone: 'amber' },
  { key: 'severe', label: '고위험', range: '8–12점', tone: 'red' },
  { key: 'late', label: '말기', range: '13–14점', tone: 'red' },
];

const MINE_GRADE_LABEL = { mild: '경증', moderate: '중등도', severe: '고위험', late: '말기' };

/** 합계 → 등급 키. mine2 합계 범위는 3~11, 원본은 4~14 */
function gradeOf(total, kind = 'mine2') {
  const t = num(total);
  if (t === null) return null;
  if (kind === 'mine') {
    if (t <= 5) return 'mild';
    if (t <= 7) return 'moderate';
    if (t <= 12) return 'severe';
    return 'late';
  }
  if (t <= 4) return 'mild';
  if (t <= 6) return 'moderate';
  if (t <= 10) return 'severe';
  return 'late';
}

/**
 * MINE score 2 — LA/Ao · LVIDDn · E파.
 * @returns {{points:object, total:number|null, grade:string|null, label:string, complete:boolean, missing:string[]}}
 */
function mineScore2({ laAo = '', lviddn = '', e = '' } = {}) {
  const points = { laAo: laAoPoint(laAo), lviddn: lviddnPoint(lviddn), e: eVelPoint(e) };
  const missing = Object.entries(points).filter(([, v]) => v === null).map(([k]) => k);
  const total = missing.length ? null : points.laAo + points.lviddn + points.e;
  const grade = gradeOf(total, 'mine2');
  return {
    points,
    total,
    grade,
    label: grade ? MINE_GRADE_LABEL[grade] : '',
    complete: missing.length === 0,
    missing,
  };
}

/** 원본 MINE score — LA/Ao · LVIDDn · FS · E파 (합계 4~14) */
function mineScoreClassic({ laAo = '', lviddn = '', fs = '', e = '' } = {}) {
  const points = { laAo: laAoPoint(laAo), lviddn: lviddnPoint(lviddn), fs: fsPoint(fs), e: eVelPoint(e) };
  const missing = Object.entries(points).filter(([, v]) => v === null).map(([k]) => k);
  const total = missing.length ? null : points.laAo + points.lviddn + points.fs + points.e;
  const grade = gradeOf(total, 'mine');
  return {
    points,
    total,
    grade,
    label: grade ? MINE_GRADE_LABEL[grade] : '',
    complete: missing.length === 0,
    missing,
  };
}

/** MINE score 2 고위험 — ACVIM B2 이면서 MINE score 2 가 7점 이상 */
function isHighRiskB2(stage, mine) {
  return String(stage || '') === 'B2' && Boolean(mine && mine.total >= 7);
}

// 이전 화면/API 호환용 이름. 임상 등급을 뜻하는 표현은 새 UI에서 사용하지 않는다.
const isAdvancedB2 = isHighRiskB2;
  return { laAoPoint, lviddnPoint, eVelPoint, fsPoint, gradeOf, mineScore2, mineScoreClassic, isHighRiskB2, MINE2_CUTS, MINE2_GRADES, MINE_GRADES, MINE_GRADE_LABEL, isAdvancedB2 };
})();

const HRTrack = (() => {
const HEART_TEXT = /심장|심부전|MMVD|HCM|이첨판|심근증|심잡음|폐수종|부정맥|발관협착|대동맥협착|DCM|ARVC/i;

const RENAL_TEXT = /신장|신부전|CKD|IRIS|사구체|단백뇨|다낭성|신우신염/i;

function isEchoStudy(study) {
  if (!study) return false;
  const s = `${study.kind || ''} ${study.region || ''}`;
  const meas = study.echoMeasure || {};
  const measured = Object.values(meas).some((v) => Number(v) > 0);
  return measured || /echo|heart|cardiac|심장|심초음파/i.test(s);
}

function stagesFromText(text = '') {
  const s = String(text || '');
  const out = { heart: null, renal: null };
  if (/HCM|비대성\s*심근/i.test(s)) {
    const grade = /중증|severe/i.test(s) ? '중증' : (/중등도|moderate/i.test(s) ? '중등도' : (/경계|borderline/i.test(s) ? '경계' : ''));
    out.heart = { stage: 'HCM', label: `HCM${grade ? ` (${grade})` : ''}`, interval: /중증/.test(grade) ? 3 : 6 };
  } else if (/MMVD|이첨판/i.test(s) || HEART_TEXT.test(s)) {
    const stage = /말기|\bD\b|D단계/i.test(s) ? 'D'
      : (/심부전|임상\s*증상|C단계|\bC\b/.test(s) ? 'C'
        : (/B\s*2|비대\s*기준/.test(s) ? 'B2'
          : (/B\s*1|심잡음/.test(s) ? 'B1' : '')));
    if (stage) out.heart = { stage, label: stage === 'HCM' ? stage : `MMVD ${stage}`, interval: stage === 'C' || stage === 'D' ? 3 : 6 };
  }
  const iris = s.match(/IRIS\s*([1-4])\s*기?/i) || s.match(/CKD\s*([1-4])\s*기/i);
  if (iris) {
    const stage = Number(iris[1]);
    out.renal = { stage, label: `IRIS ${stage}기`, interval: stage >= 3 ? 3 : 6 };
  } else if (RENAL_TEXT.test(s)) {
    out.renal = { stage: null, label: 'CKD', interval: 6 };
  }
  return out;
}
  return { HEART_TEXT, RENAL_TEXT, isEchoStudy, stagesFromText };
})();

const HRImaging = (() => {
const VHS_LIMIT = { dog: 10.5, cat: 9.2 };

const isCat = (species) => /고양이|cat|feline/i.test(String(species || ''));

function vhsLimit(species) {
  return isCat(species) ? VHS_LIMIT.cat : VHS_LIMIT.dog;
}

function assessVhs(value, species) {
  const vhs = Number(value);
  const limit = vhsLimit(species);
  if (!Number.isFinite(vhs) || vhs <= 0) return { value: 0, limit, high: false, label: '-' };
  return { value: vhs, limit, high: vhs >= limit, label: `${vhs.toFixed(1)} (기준 < ${limit})` };
}
  return { VHS_LIMIT, vhsLimit, assessVhs };
})();

const HRFigure = (() => {
// 심장 혈류 그림 — 정상 / MMVD / 삼첨판 역류(TR) (순수 문자열)
//
// 보호자용 심장 보고서 안에 들어가는 SVG. 외부 영상·이미지·인터넷 없이 단일 HTML 에서
// 바로 움직이도록 SMIL(animateMotion) + CSS 애니메이션만 쓴다.
//   · 파란 혈액 = 산소가 적은 혈액(몸 → 폐)
//   · 빨간 혈액 = 산소가 많은 혈액(폐 → 몸)
//   · 노란 혈액 = 판막 사이로 거꾸로 새는 혈액(역류)
const BLOOD = { blue: '#5D8FC4', red: '#C05246', leak: '#E8A63A' };
const LABEL = '#455f7c';

/** 혈관 위를 따라 흐르는 혈액 방울 — path 를 그대로 animateMotion 에 넣는다 */
function drops(path, color, { n = 2, dur = 2.6, r = 3.1, opacity = 0.95 } = {}) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const begin = (-(dur / n) * i).toFixed(2);
    out.push(`<circle class="drop" r="${r}" fill="${color}" opacity="${opacity}">
        <animateMotion dur="${dur}s" begin="${begin}s" repeatCount="indefinite" path="${path}" />
      </circle>`);
  }
  return out.join('');
}

function vessel(d, color, w, extra = '') {
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${extra} />`;
}

function txt(x, y, text, { size = 9, fill = LABEL, anchor = 'middle', weight = 600, cls = '' } = {}) {
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}" ${cls ? `class="${cls}"` : ''}>${text}</text>`;
}

/** 폐 두 장 (+ 울혈 표시) */
function lungs({ congested = false } = {}) {
  const shape = (cx) => `
    <ellipse cx="${cx}" cy="100" rx="42" ry="50" fill="#F2D7D2" stroke="#DFB6AE" stroke-width="1.4" />
    <ellipse cx="${cx}" cy="100" rx="30" ry="36" fill="#EFCBC5" opacity=".55" />`;
  const congestion = congested ? [0, 1, 2].map((i) => `<circle class="congest" cx="${58 + (i % 2) * 8 - 4}" cy="${88 + i * 12}" r="4.4" fill="#D98C86" opacity=".5" style="animation-delay:${i * 0.5}s" />`).join('')
    + [0, 1, 2].map((i) => `<circle class="congest" cx="${302 + (i % 2) * 8 - 4}" cy="${88 + i * 12}" r="4.4" fill="#D98C86" opacity=".5" style="animation-delay:${0.25 + i * 0.5}s" />`).join('') : '';
  return `<g class="lungs">${shape(58)}${shape(302)}${congestion}</g>
    ${congested ? txt(58, 162, '울혈', { size: 9, fill: '#B05B52' }) + txt(302, 162, '울혈', { size: 9, fill: '#B05B52' }) : ''}`;
}

/** 심장 실루엣 + 심방·심실 */
function heartChambers({ kind = 'normal' } = {}) {
  const mmvd = kind === 'mmvd';
  const la = mmvd ? { cx: 207, cy: 118, rx: 32, ry: 24 } : { cx: 210, cy: 122, rx: 23, ry: 17 };
  const lv = mmvd ? { cx: 213, cy: 180, rx: 28, ry: 33 } : { cx: 212, cy: 178, rx: 26, ry: 31 };
  const ra = { cx: 157, cy: 124, rx: 21, ry: 16 };
  const rv = { cx: 155, cy: 178, rx: 23, ry: 29 };
  return `
    <g class="beat">
      <path d="M185,88 C156,98 146,136 164,176 C178,206 198,224 212,230 C232,220 252,196 258,164 C266,126 246,94 220,88 Z"
        fill="#E3A196" stroke="#C67F72" stroke-width="1.5" />
      <ellipse cx="${ra.cx}" cy="${ra.cy}" rx="${ra.rx}" ry="${ra.ry}" fill="#A9C8EA" stroke="#7FA6CC" stroke-width="1" />
      <ellipse cx="${rv.cx}" cy="${rv.cy}" rx="${rv.rx}" ry="${rv.ry}" fill="#93B9E2" stroke="#7FA6CC" stroke-width="1" />
      <ellipse cx="${la.cx}" cy="${la.cy}" rx="${la.rx}" ry="${la.ry}" fill="#EDB4A9" stroke="#C67F72" stroke-width="1" />
      <ellipse cx="${lv.cx}" cy="${lv.cy}" rx="${lv.rx}" ry="${lv.ry}" fill="#DB8D80" stroke="#C67F72" stroke-width="1" />
      <path d="M186,104 L186,214" stroke="#FFF6F1" stroke-width="2.6" opacity=".75" />
      ${txt(ra.cx, ra.cy + 3, '우심방', { size: 9, fill: '#2C4A67', weight: 700 })}
      ${txt(rv.cx, rv.cy + 3, '우심실', { size: 9, fill: '#2C4A67', weight: 700 })}
      ${txt(la.cx, la.cy + 3, '좌심방', { size: 9, fill: '#5C2B26', weight: 700 })}
      ${txt(lv.cx, lv.cy + 3, '좌심실', { size: 9, fill: '#5C2B26', weight: 700 })}
    </g>`;
}

/** 판막 — 질환별로 해당 판막만 역류 표시 */
function valves({ kind = 'normal' } = {}) {
  const mmvd = kind === 'mmvd';
  const tr = kind === 'tr';
  const mitral = mmvd
    ? `<path d="M200,146 Q206,152 211,146" fill="none" stroke="#8C4A32" stroke-width="1.6" />
       <path d="M215,146 Q220,152 224,146" fill="none" stroke="#8C4A32" stroke-width="1.6" />
       <path class="leak-arrow" d="M212,168 L212,150" stroke="${BLOOD.leak}" stroke-width="2" stroke-linecap="round" marker-end="url(#arrowLeak)" />`
    : `<path d="M201,146 Q211,153 221,146 Q211,149 201,146" fill="#FFF6F1" stroke="#8C4A32" stroke-width="1.2" />`;
  const tricuspid = tr
    ? `<path d="M148,146 Q153,152 157,146" fill="none" stroke="#8C4A32" stroke-width="1.6" />
       <path d="M160,146 Q164,152 168,146" fill="none" stroke="#8C4A32" stroke-width="1.6" />
       <path class="leak-arrow" d="M157,170 L157,150" stroke="${BLOOD.leak}" stroke-width="2" stroke-linecap="round" marker-end="url(#arrowLeak)" />`
    : `<path d="M148,146 Q157,152 166,146 Q157,149 148,146" fill="#FFF6F1" stroke="#8C4A32" stroke-width="1.2" />`;
  return `<g class="valves">${tricuspid}${mitral}
    ${kind === 'normal'
    ? `${txt(238, 152, '판막', { size: 9.5, anchor: 'start', fill: '#8A5F58' })}
       <path d="M236,150 L224,148" stroke="#C9A79E" stroke-width="1" />`
    : (mmvd
      ? `${txt(238, 156, '이첨판 역류', { size: 9, anchor: 'start', fill: '#B07716', weight: 800 })}
         <path d="M234,154 L222,150" stroke="#C9A79E" stroke-width="1" />`
      : (tr
        ? `${txt(112, 156, '삼첨판 역류', { size: 8.5, anchor: 'end', fill: '#B07716', weight: 800 })}
           <path d="M116,154 L148,150" stroke="#C9A79E" stroke-width="1" />`
        : `${txt(238, 152, '판막', { size: 9.5, anchor: 'start', fill: '#8A5F58' })}
           <path d="M236,150 L224,148" stroke="#C9A79E" stroke-width="1" />`))}</g>`;
}

function defs() {
  return `<defs>
    <marker id="arrowLeak" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M0,0 L10,5 L0,10 z" fill="${BLOOD.leak}" />
    </marker>
  </defs>`;
}

/**
 * 심장 혈류 그림.
 * @param {'normal'|'mmvd'|'tr'|'trph'} kind (`trph`는 기존 호출 호환용 별칭)
 */
function heartFigureSvg(kind = 'normal') {
  if (kind === 'trph') kind = 'tr';
  // 역류 자체만으로 폐울혈을 뜻하지 않으므로 이 그림에서는 울혈을 기본 표시하지 않는다.
  const congested = false;
  const body = `<ellipse cx="180" cy="262" rx="64" ry="14" fill="#8B5A3C" opacity=".9" />
    ${txt(180, 265, '간 · 온몸', { size: 9.5, fill: '#FFF3EA' })}`;
  const vessels = `
    ${vessel('M150,250 C140,224 146,190 152,152', BLOOD.blue, 9)}
    ${vessel('M155,140 L155,166', BLOOD.blue, 8)}
    ${vessel('M150,166 C142,154 140,132 140,112 L140,80', BLOOD.blue, 8)}
    ${vessel('M140,80 L60,80 C48,80 42,86 40,92', BLOOD.blue, 8)}
    ${vessel('M140,80 L300,80 C312,80 318,86 320,92', BLOOD.blue, 8)}
    ${vessel('M46,112 C60,108 76,106 90,106', BLOOD.red, 7)}
    ${vessel('M90,106 L196,112 C204,113 208,116 208,120', BLOOD.red, 7)}
    ${vessel('M316,112 C302,108 286,106 272,106', BLOOD.red, 7)}
    ${vessel('M272,106 L216,112', BLOOD.red, 7)}
    ${vessel('M210,136 L210,164', BLOOD.red, 8)}
    ${vessel('M216,164 C220,146 222,126 222,108 L222,74', BLOOD.red, 9)}
    ${vessel('M222,74 C222,60 238,50 252,56 C266,62 268,78 268,94', BLOOD.red, 9)}
    ${vessel('M268,94 L268,196 C268,222 244,242 214,250', BLOOD.red, 9)}`;
  const flow = `
    ${drops('M150,246 C142,224 146,192 152,154', BLOOD.blue, { n: 2, dur: 3.4 })}
    ${drops('M155,142 L155,164', BLOOD.blue, { n: 1, dur: 1.1 })}
    ${drops('M150,166 C142,154 140,132 140,112 L140,84', BLOOD.blue, { n: 2, dur: 2.2 })}
    ${drops('M140,80 L64,80 C52,80 44,86 42,94', BLOOD.blue, { n: 1, dur: 1.8 })}
    ${drops('M140,80 L298,80 C310,80 316,86 318,94', BLOOD.blue, { n: 1, dur: 1.8 })}
    ${drops('M48,110 C64,106 78,104 92,104', BLOOD.red, { n: 1, dur: 1.6 })}
    ${drops('M92,106 L196,112 C204,113 208,116 208,120', BLOOD.red, { n: 1, dur: 1.8 })}
    ${drops('M314,110 C300,106 284,104 270,104', BLOOD.red, { n: 1, dur: 1.6 })}
    ${drops('M270,106 L216,112', BLOOD.red, { n: 1, dur: 1.1 })}
    ${drops('M210,138 L210,162', BLOOD.red, { n: 1, dur: 1.1 })}
    ${drops('M216,166 C222,146 222,126 222,106 L222,76', BLOOD.red, { n: 2, dur: 2.4 })}
    ${drops('M222,74 C222,60 238,50 252,56 C266,62 268,78 268,92', BLOOD.red, { n: 1, dur: 1.6 })}
    ${drops('M268,96 L268,196 C268,222 244,242 214,250', BLOOD.red, { n: 2, dur: 2.8 })}`;
  const labels = `
    ${txt(58, 146, '폐', { size: 10.5, fill: '#8A5F58' })}
    ${txt(302, 146, '폐', { size: 10.5, fill: '#8A5F58' })}
    ${txt(96, 72, '폐동맥', { size: 9.5, fill: '#4A6E96' })}
    ${txt(96, 124, '폐정맥', { size: 9.5, fill: '#9B4A40' })}
    ${txt(252, 44, '대동맥', { size: 9.5, fill: '#9B4A40' })}
    ${txt(128, 244, '후대정맥', { size: 9.5, fill: '#4A6E96', anchor: 'end' })}`;
  // 역류: 좌심실 → 좌심방
  const leak = kind !== 'mmvd' ? '' : `
    <path d="M212,172 C210,160 209,150 211,140 C213,132 206,126 199,126" fill="none" stroke="${BLOOD.leak}" stroke-width="2" stroke-dasharray="4 3" opacity=".85" />
    ${drops('M212,172 C210,160 209,150 211,140 C213,132 206,126 199,126', BLOOD.leak, { n: 3, dur: 2.2, r: 2.9 })}`;
  // TR: 우심실 → 우심방. TR 만으로 폐고혈압을 뜻하지 않으므로 압력 상승 표시는 하지 않는다.
  const tr = kind !== 'tr' ? '' : `
    <path d="M157,170 C154,160 153,152 155,144 C156,138 150,134 146,132" fill="none" stroke="${BLOOD.leak}" stroke-width="2" stroke-dasharray="4 3" opacity=".85" />
    ${drops('M157,170 C154,160 153,152 155,144 C156,140 150,136 146,132', BLOOD.leak, { n: 2, dur: 2, r: 2.9 })}`;
  const caption = kind === 'normal' ? '정상 심장 — 혈액이 한 방향으로 흐릅니다'
    : (kind === 'tr' ? '삼첨판 역류 — 우심실에서 우심방으로 거꾸로' : 'MMVD 심장 — 이첨판 사이로 거꾸로 새는 혈액');
  return `<svg class="heart-svg" viewBox="0 0 360 280" role="img" aria-label="${caption}">
      ${defs()}
      ${lungs({ congested })}
      ${vessels}
      ${heartChambers({ kind })}
      ${valves({ kind })}
      ${body}
      ${flow}
      ${leak}
      ${tr}
      ${labels}
    </svg>`;
}

const HEART_FIGURE_CSS = `
.heart-figure { margin: 0; background: #f6f9fd; border: 1px solid #d5e0ec; border-radius: 12px; padding: 6px 6px 2px; }
.heart-figure figcaption { text-align: center; font-size: 13px; color: #455f7c; font-weight: 700; padding: 2px 0 8px; }
.heart-svg { display: block; width: 100%; height: auto; max-width: 420px; margin-inline: auto; }
.heart-svg text { font-family: inherit; }
.heart-svg .beat { animation: hb-beat 1.15s ease-in-out infinite; transform-box: fill-box; transform-origin: 50% 55%; }
.heart-svg .congest { animation: hb-congest 2.6s ease-in-out infinite; }
.heart-svg .press { animation: hb-press 1.8s ease-in-out infinite; }
.heart-svg .leak-arrow { animation: hb-leak 1.1s ease-in-out infinite; }
@keyframes hb-beat { 0%, 100% { transform: scale(1); } 45% { transform: scale(1.028); } }
@keyframes hb-congest { 0%, 100% { opacity: .28; } 50% { opacity: .8; } }
@keyframes hb-press { 0%, 100% { transform: translateY(0); opacity: .85; } 50% { transform: translateY(-2.5px); opacity: 1; } }
@keyframes hb-leak { 0%, 100% { opacity: .35; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .heart-svg .beat, .heart-svg .congest, .heart-svg .press, .heart-svg .leak-arrow { animation: none; }
  .heart-svg .drop { display: none; }
}
`;
  return { heartFigureSvg, HEART_FIGURE_CSS };
})();

const HRReport = (() => {
  const { localDate, todayISO, fmtDate, escapeHtml: h, ageFromBirth } = HRUtil;
  const { echoAssessment, ECHO_LIMITS } = HREcho;
  const { mineScore2, MINE2_CUTS, MINE2_GRADES, isHighRiskB2 } = HRMine;
  const { isEchoStudy, stagesFromText } = HRTrack;
  const { assessVhs } = HRImaging;
// 보호자용 심장 보고서 — 심초음파 회차를 모아 한 장의 HTML 로 만든다 (순수 계산 + 문자열)
//
// ① 재진 누적: 기존 PACS 심초음파 기록(echoMeasure)을 날짜순으로 모은다 — 새 테이블을 만들지 않는다.
// ② 판정: echo.js(ACVIM MMVD) · minescore.js(MINE score 2) 와 같은 표를 그대로 쓴다.
// ③ 그림: 정상 심장 / MMVD 심장 / (TR·PH 동반 시) 삼첨판 역류 그림을 SVG 로 그린다.
//    움직임은 SVG animateMotion(SMIL) + CSS 만 쓴다 — 외부 영상·인터넷 없이 단일 파일에서 바로 돈다.
// ④ 내보내기: 이 파일이 만드는 문자열 하나가 그대로 .html 파일이 된다 (오프라인·카톡 열기).
//
// 화면(ui/heartreport.js)은 이 모듈의 계산·문자열만 쓰고, 수치·문구는 모두 여기서 만든다.

const num = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

const fmt = (v, digits = 2) => {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '';
  const n = Number(v);
  return String(Number(n.toFixed(digits)));
};

/** 자리수를 지키는 표기 — LA/Ao 2.00 처럼 '2' 가 아니라 '2.00' 으로 보이게 */
const fx = (v, digits = 2) => {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '';
  return Number(v).toFixed(digits);
};

const kg = (v) => {
  const n = num(v);
  return n === null ? '' : `${n.toFixed(2)}`;
};

/** YY.M.D — 표·그래프의 짧은 날짜 (24.7.20) */
function shortDate(iso) {
  const d = localDate(iso);
  const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[1].slice(2)}.${Number(m[2])}.${Number(m[3])}` : '';
}

/** 그래프 X축에 붙일 날짜 인덱스 — 좁은 폭에서도 라벨이 겹치지 않게 고른다 */
function xLabelIndices(count, { width = 300, minGap = 72 } = {}) {
  const n = Math.max(0, Math.floor(count));
  if (!n) return [];
  if (n === 1) return [0];
  const stepPx = width / Math.max(1, n - 1);
  const step = Math.max(1, Math.ceil(minGap / Math.max(1, stepPx)));
  const out = [];
  for (let i = 0; i < n; i += step) out.push(i);
  if (out[out.length - 1] !== n - 1) {
    // 마지막 라벨이 직전 라벨과 너무 붙으면 직전 라벨을 빼고 마지막을 넣는다
    if (out.length > 1 && (n - 1 - out[out.length - 1]) * stepPx < minGap) out.pop();
    out.push(n - 1);
  }
  return out;
}

/** 꺾은선 좌표 — 결측값은 건너뛴다(선이 끊긴다) */
function trendGeometry(series, { limit = null, width = 300, height = 96, padX = 8, padTop = 16, padBottom = 18 } = {}) {
  const pts = (series || [])
    .map((s, i) => ({ i, date: s.date, value: num(s.value) }))
    .filter((s) => s.value !== null);
  if (!pts.length) return { points: [], path: '', limitY: null, yMin: 0, yMax: 0, width, height };
  const values = pts.map((p) => p.value);
  const extras = limit !== null && Number.isFinite(Number(limit)) ? [Number(limit)] : [];
  let min = Math.min(...values, ...extras);
  let max = Math.max(...values, ...extras);
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  min -= span * 0.18;
  max += span * 0.18;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const xOf = (i) => {
    if (series.length <= 1) return padX + plotW / 2;
    return padX + (plotW * i) / (series.length - 1);
  };
  const yOf = (v) => padTop + plotH - ((v - min) / (max - min)) * plotH;
  const points = pts.map((p) => ({ ...p, x: Math.round(xOf(p.i) * 10) / 10, y: Math.round(yOf(p.value) * 10) / 10 }));
  const path = points.map((p, i) => `${i && p.i === points[i - 1].i + 1 ? 'L' : 'M'}${p.x},${p.y}`).join(' ');
  return {
    points,
    path,
    limitY: limit === null || !Number.isFinite(Number(limit)) ? null : Math.round(yOf(Number(limit)) * 10) / 10,
    yMin: min,
    yMax: max,
    width,
    height,
    plot: { padX, padTop, plotW, plotH },
  };
}

const HEART_TRENDS = [
  {
    key: 'laAo', title: '좌심방 크기', label: 'LA/Ao', limit: ECHO_LIMITS.laAo, digits: 2, unit: '',
    up: '커짐', down: '작아짐', worseUp: true, limitText: '기준 1.6',
  },
  {
    key: 'lviddn', title: '좌심실 크기', label: 'LVIDDn', limit: ECHO_LIMITS.lviddn, digits: 2, unit: '',
    up: '커짐', down: '작아짐', worseUp: true, limitText: '기준 1.7',
  },
  {
    key: 'fs', title: '심장 수축력', label: 'FS', limit: null, digits: 0, unit: '%',
    up: '증가', down: '감소', worseUp: false, limitText: '참고 25% 이상',
  },
  {
    key: 'e', title: '좌심실 충만 지표', label: 'E파', limit: 1.2, digits: 2, unit: 'm/s',
    up: '증가', down: '감소', worseUp: true, limitText: '기준 1.2',
  },
  {
    key: 'trpg', title: '우심실–우심방 압력차 (TRPG)', label: 'TRPG', limit: null, digits: 0, unit: 'mmHg',
    up: '상승', down: '하강', worseUp: true, limitText: '4 × TR Vmax²', onlyTr: true,
  },
];

const STAGE_DESC = {
  A: 'A — 심잡음·심장 크기 변화 없음 (위험군 · 소인)',
  B1: 'B1 — 심잡음은 있지만 심장 크기는 아직 정상 범위',
  B2: 'B2 — 심장이 커진 단계, 아직 임상 증상은 없음',
  C: 'C — 심부전 증상이 나타난 단계',
  D: 'D — 표준 치료에 잘 반응하지 않는 말기 단계',
  '-': '심비대 기준 미해당',
};

/** 심장 추적 대상인가 — 심초음파 기록이 있는 환자만 보고서를 만든다 */
function heartVisitsOf(pacs = [], patient = {}) {
  if (!patient || !patient.id) return [];
  const studies = (pacs || [])
    .filter((p) => p && p.patientId === patient.id && isEchoStudy(p))
    .sort((a, b) => String(localDate(a.requestedAt || a.date)).localeCompare(String(localDate(b.requestedAt || b.date))));
  const byDate = new Map();
  for (const st of studies) {
    const date = localDate(st.requestedAt || st.date);
    if (!date) continue;
    const meas = st.echoMeasure || {};
    let assess = null;
    // 환자 정보의 체중은 이번 검사에서만 보완한다. 과거 회차는 당시 체중으로만 계산한다.
    const subject = st === studies.at(-1) ? patient : { ...patient, weight: null };
    try { assess = echoAssessment(meas, subject); } catch { assess = null; }
    if (!assess) continue;
    const v = assess.values;
    const mine = mineScore2({ laAo: v.laAo, lviddn: v.lviddn, e: v.e });
    const stageOverride = String(meas.stageOverride || '').trim();
    const stage = stageOverride ? String(stageOverride).replace(/^MMVD\s*/i, '') : assess.stage;
    // 고양이 심근 두께(D1·D2·D3·IVSd/LVPWd, mm) — 측정한 값만 최대 두께 계산에 쓴다
    const walls = [meas.wall1, meas.wall2, meas.wall3, meas.wall4].map((x) => num(x)).filter((x) => x !== null && x > 0);
    const visit = {
      id: st.id,
      date,
      dateLabel: shortDate(date),
      weight: v.weight || num(meas.weight) || null,
      la: v.la || null,
      ao: v.ao || null,
      lvidd: v.lvidd || null,
      lvids: v.lvids || null,
      ePrime: v.ePrime || null,
      vhs: num(st.imagingVhs),
      laAo: v.laAo || null,
      lviddn: v.lviddn || null,
      fs: v.fs || null,
      ef: v.ef || null,
      e: v.e || null,
      a: v.a || null,
      ea: v.ea || null,
      eePrime: v.eePrime || null,
      trVmax: v.trVmax || null,
      trpg: v.trpg || null,
      trPresent: Boolean(v.trPresent),
      phGrade: v.phGrade || '',
      stage,
      stageManual: Boolean(stageOverride),
      stageLabel: stage === 'HCM' ? 'HCM' : (STAGE_DESC[stage] || stage),
      assess,
      mine,
      murmurGrade: num(meas.murmurGrade),
      mrGrade: v.mrGrade && v.mrGrade !== '없음' ? v.mrGrade : '',
      clinicalSigns: Boolean(meas.clinicalSigns),
      refractory: Boolean(meas.refractory),
      meds: String(meas.meds || '').trim(),
      ntProBnp: num(meas.ntProBnp),
      note: String(meas.note || st.note || '').trim(),
      findings: String(st.echoFindings || '').trim(),
      walls,
      wallMax: walls.length ? Math.max(...walls) : null,
    };
    // 같은 날 여러 번 찍었으면 마지막 기록을 남긴다
    byDate.set(date, visit);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** 가장 최근 흉부 X-ray 의 VHS (없으면 null) */
function latestVhs(pacs = [], patient = {}) {
  const list = (pacs || [])
    .filter((p) => p && p.patientId === patient.id && num(p.imagingVhs) !== null)
    .sort((a, b) => String(localDate(b.requestedAt || b.date)).localeCompare(String(localDate(a.requestedAt || a.date))));
  const hit = list[0];
  if (!hit) return null;
  const a = assessVhs(hit.imagingVhs, patient.species);
  return { value: a.value, limit: a.limit, high: a.high, date: localDate(hit.requestedAt || hit.date) };
}

function deltaOf(metric, visits) {
  // '직전 대비'는 서로 이웃한 두 회차 모두에 같은 측정값이 있을 때만 계산한다.
  const latest = visits.at(-1);
  const prev = visits.at(-2);
  if (num(latest?.[metric.key]) === null || num(prev?.[metric.key]) === null) return null;
  const diff = Number(metric.key === 'fs' ? fmt(latest[metric.key], 1) : latest[metric.key])
    - Number(metric.key === 'fs' ? fmt(prev[metric.key], 1) : prev[metric.key]);
  const worse = metric.worseUp ? diff > 0 : diff < 0;
  return {
    from: prev[metric.key], to: latest[metric.key], diff,
    dir: diff > 0 ? 'up' : (diff < 0 ? 'down' : 'flat'),
    worse,
    label: diff === 0 ? '유지' : `${diff > 0 ? '▲' : '▼'} ${diff > 0 ? metric.up : metric.down}`,
    valueLabel: diff === 0 ? '' : `${diff > 0 ? '+' : ''}${fmt(diff, metric.digits)}`,
  };
}

const speciesLabel = (s) => ({ dog: '강아지', cat: '고양이', rabbit: '토끼', bird: '조류', hamster: '햄스터' }[s] || s || '');
const sexLabel = (s) => ({ M: '수컷', F: '암컷', MN: '중성화 수컷', FS: '중성화 암컷', ME: '중성화 수컷', FE: '중성화 암컷' }[String(s || '').toUpperCase()] || s || '');

/** 다음 심초음파 권장 간격(개월) — 고양이 심근병증(cat)은 C·D 에서 더 짧게, B2 는 항상 3개월 */
function nextIntervalMonths(stage, { advanced = false, worsening = false, signs = false, cat = false } = {}) {
  if (stage === 'D') return cat ? 1 : 3;
  if (signs || stage === 'C') return cat ? 2 : 3;
  if (stage === 'HCM') return 6;
  if (stage === 'B2') return (advanced || worsening || cat) ? 3 : 6;
  return 6;
}

function addMonths(iso, months) {
  const m = String(localDate(iso)).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const day = d.getDate();
  const t = new Date(d.getFullYear(), d.getMonth() + Number(months || 0), 1);
  const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
  t.setDate(Math.min(day, last));
  return todayISO(t);
}

/**
 * 보고서 모델 — 화면·HTML·문구가 모두 이 한 묶음을 쓴다.
 * @param {{patient:object, pacs?:Array, today?:string}} src
 */
function buildHeartReport({ patient = {}, pacs = [], soaps = [] } = {}, { today = todayISO(), trendPoints = 12 } = {}) {
  const visits = heartVisitsOf(pacs, patient);
  const latest = visits[visits.length - 1] || null;
  // 심초음파에서 병기가 안 나와도 진단·기저질환에 HCM/MMVD 가 있으면 그 병기로 보여 준다(추적 보드와 같은 문구)
  const chartText = `${patient.chronic || ''} ${(soaps || []).filter(Boolean).flatMap((c) => [
    ...(c.diagnoses || []).filter(Boolean).map((d) => `${(d && d.name) || ''} ${(d && d.memo) || ''}`),
    c.A || '', c.P || '',
  ]).join(' ')}`.replace(/심장\s*사상충|heart\s*worm/gi, ' ');
  const textStage = (() => { try { return stagesFromText(chartText).heart; } catch { return null; } })();
  if (latest && textStage && textStage.stage) {
    const hcmInText = textStage.stage === 'HCM';
    // HCM 은 MMVD 병기(ACVIM)가 적용되지 않는다 — 진단이 HCM 이면 HCM 으로 보여 준다.
    // 수동 병기를 넣은 회차는 그 값이 우선.
    if (!latest.stageManual && (hcmInText || latest.stage === '-')) {
      latest.stage = textStage.stage;
      latest.stageLabel = textStage.label || textStage.stage;
      latest.stageFromText = true;
    }
  }
  if (latest?.stage === 'HCM') {
    for (const visit of visits) visit.mine = null;
  }
  // 심근병증(고양이 HCM/DCM/RCM 또는 HCM 판정) — MMVD 병기·MINE 대신 심근 두께·좌심방 기준으로 본다
  const hdRaw = String(patient.heartDisease || '').toUpperCase();
  const isCatSpecies = (patient.species || '') === 'cat';
  const stageNow = latest ? latest.stage : '-';
  const cmDisease = ['HCM', 'DCM', 'RCM'].includes(hdRaw) ? hdRaw : (isCatSpecies ? 'HCM' : (stageNow === 'HCM' ? 'HCM' : ''));
  const isCM = Boolean(cmDisease);
  if (isCM) {
    for (const visit of visits) visit.mine = null;
  }
  const previous = visits.length > 1 ? visits[visits.length - 2] : null;
  const shown = visits.slice(-Math.max(1, trendPoints));
  const omitted = Math.max(0, visits.length - shown.length);
  const lastVhs = latestVhs(pacs, patient);
  const vhs = lastVhs && lastVhs.date === latest?.date ? lastVhs : null;
  const mine = latest?.mine?.complete && ['B1','B2'].includes(latest.stage) && !isCM ? latest.mine : null;
  const stage = latest ? latest.stage : '-';
  const hasMmvd = !isCM && stage !== 'A' && (['B1', 'B2', 'C', 'D'].includes(stage) || Boolean(latest && latest.mrGrade));
  const highRiskB2 = isHighRiskB2(stage, mine);

  // TR 또는 수의사가 입력한 PH 평가가 기록된 경우에만 카드가 붙는다.
  const trVisits = visits.filter((v) => v.trPresent || v.trVmax || v.trpg || v.phGrade);
  const hasTrPh = trVisits.includes(latest);
  const trph = hasTrPh ? {
    trPresent: Boolean(latest && latest.trPresent),
    trVmax: latest && latest.trVmax ? latest.trVmax : null,
    trpg: latest && latest.trpg ? latest.trpg : null,
    phGrade: (latest && latest.phGrade) || '',
    everCount: trVisits.length,
    firstDate: trVisits[0].date,
  } : null;

  const trends = HEART_TRENDS.map((m) => {
    if (isCM) m = { ...m, limit: null, limitText: '' };
    const series = shown.map((v) => ({ date: v.date, dateLabel: v.dateLabel, value: v[m.key] }));
    const filled = series.filter((s) => num(s.value) !== null);
    const geo = trendGeometry(series, { limit: m.limit });
    const idx = xLabelIndices(shown.length, { width: geo.plot ? geo.plot.plotW : 284 });
    const labelX = (i) => (shown.length <= 1
      ? (geo.plot ? geo.plot.padX + geo.plot.plotW / 2 : 150)
      : (geo.plot ? geo.plot.padX + (geo.plot.plotW * i) / (shown.length - 1) : 0));
    const labels = idx.map((i) => ({ i, x: labelX(i), text: shown[i].dateLabel }));
    return {
      ...m,
      series,
      filled: filled.length,
      geo,
      labels,
      first: filled[0] || null,
      last: filled[filled.length - 1] || null,
      delta: deltaOf(m, visits),
      hasData: filled.length > 0,
    };
  }).filter((t) => t.hasData && t.last.date === latest.date && !(isCM && t.key === 'lviddn') && (!t.onlyTr || hasTrPh));

  const worsening = (() => {
    const la = trends.find((t) => t.key === 'laAo');
    const lv = trends.find((t) => t.key === 'lviddn');
    const fs = trends.find((t) => t.key === 'fs');
    return Boolean((la && la.delta && la.delta.worse) || (lv && lv.delta && lv.delta.worse) || (fs && fs.delta && fs.delta.worse));
  })();
  const months = nextIntervalMonths(stage, { advanced: highRiskB2, worsening, signs: Boolean(latest && (latest.clinicalSigns || stage === 'C' || stage === 'D')), cat: Boolean(isCM && isCatSpecies) });
  const nextDue = latest ? addMonths(latest.date, months) : '';

  const criteria = [
    { label: '심잡음', limit: '3/6 이상', value: latest && latest.murmurGrade ? `${latest.murmurGrade}/6` : '', met: Boolean(latest && latest.murmurGrade >= 3), raw: latest ? latest.murmurGrade : null },
    { label: 'LA/Ao', limit: '1.6 이상', value: latest && latest.laAo ? fmt(latest.laAo, 2) : '', met: Boolean(latest && latest.laAo >= ECHO_LIMITS.laAo) },
    { label: 'LVIDDn', limit: '1.7 이상', value: latest && latest.lviddn ? fmt(latest.lviddn, 2) : '', met: Boolean(latest && latest.lviddn >= ECHO_LIMITS.lviddn) },
    { label: 'VHS', limit: '10.5 초과', value: vhs ? fmt(vhs.value, 1) : '', met: Boolean(vhs && vhs.high) },
  ].filter((item) => item.value);

  const meta = {
    count: visits.length,
    range: { from: visits[0] ? visits[0].date : '', to: latest ? latest.date : '' },
    previousDate: previous ? previous.date : '',
    weightFrom: previous ? previous.weight : null,
    weightTo: latest ? latest.weight : null,
    stage,
    advanced: highRiskB2,
    highRiskB2,
    mine,
    months,
    nextDue,
    hasTrPh,
    hasMmvd,
  };

  const model = {
    patient: {
      id: patient.id,
      name: patient.name || '',
      chartNo: patient.chartNo || '',
      species: patient.species || '',
      speciesLabel: speciesLabel(patient.species),
      breed: patient.breed || '',
      sex: sexLabel(patient.sex),
      birth: patient.birth || '',
      age: patient.birth ? ageFromBirth(patient.birth, latest ? new Date(latest.date) : new Date()) : (patient.ageText || ''),
      ownerName: patient.ownerName || '',
      phone: patient.phone || patient.ownerPhone || '',
      weight: latest && latest.weight ? latest.weight : num(patient.weight),
    },
    visits: shown,
    allVisits: visits,
    omitted,
    latest,
    previous,
    trends,
    hasTrPh,
    hasMmvd,
    trph,
    vhs,
    criteria,
    stage,
    stageDesc: STAGE_DESC[stage] || '',
    disease: isCM ? cmDisease : 'MMVD',
    diseaseLabel: isCM ? cmDisease : 'MMVD',
    diseaseName: isCM ? ((CM_DISEASES[cmDisease] && CM_DISEASES[cmDisease].name) || cmDisease) : '',
    isCM,
    advancedB2: highRiskB2, // 이전 화면과 호환 — MINE score 2 고위험 표기
    highRiskB2,
    mine,
    meta,
    title: heartTitle({ patient, stage, latest, disease: isCM ? cmDisease : '' }),
    empty: !latest,
  };
  model.conclusion = conclusionOf(model);
  return model;
}

/** 문서 제목 — "테스트 환자의 심부전 관리평가 (이첨판 폐쇄부전 MMVD, ACVIM B2)"·"… (비대성 심근증 HCM, B2)" */
function heartTitle({ patient = {}, stage = '-', latest = null, disease = '' } = {}) {
  const name = patient.name || '환자';
  if (disease && CM_DISEASES[disease]) {
    const d = CM_DISEASES[disease];
    if (!latest || stage === '-' || stage === 'HCM') return `${name}의 심장 관리평가 (${d.title})`;
    const cnt2 = ['C','D'].includes(stage) ? '심부전 관리평가' : '심장 관리평가';
    return `${name}의 ${cnt2} (${d.title}, ${stage})`;
  }
  if (stage === 'HCM') return `${name}의 심장 관리평가 (비대성 심근증 HCM)`;
  if (stage === 'A') return `${name}의 심장 관리평가 (ACVIM A · 위험군)`;
  if (stage === '-' || !latest) return `${name}의 심장 초음파 관리평가`;
  const cnt = ['C','D'].includes(stage) ? '심부전 관리평가' : '심장 관리평가';
  return `${name}의 ${cnt} (이첨판 폐쇄부전 MMVD, ACVIM ${stage})`;
}

/** 결론 요약 — 제목 한 줄 + 보호자 말로 푼 문단 + 관리 포인트 */
function conclusionOf(model) {
  const { latest, previous, meta, trends, criteria } = model;
  if (!latest) {
    return {
      headline: '아직 심초음파 기록이 없습니다. 심초음파 판독을 저장하면 이 보고서가 만들어집니다.',
      paragraphs: [],
      points: [],
      tone: 'none',
    };
  }
  const stage = meta.stage;
  const highRiskB2 = meta.highRiskB2 ?? meta.advancedB2;
  const isCM = Boolean(model.isCM);
  const cmD = isCM ? (CM_DISEASES[model.disease] || CM_DISEASES.HCM) : null;
  const srr = model.patient && model.patient.species === 'cat' ? 30 : 35;
  const sign = Boolean(latest.clinicalSigns);
  const la = trends.find((t) => t.key === 'laAo');
  const lv = trends.find((t) => t.key === 'lviddn');
  const fs = trends.find((t) => t.key === 'fs');
  const e = trends.find((t) => t.key === 'e');
  const worseKeys = [la, lv, fs].filter((t) => t && t.delta && t.delta.worse);
  const betterKeys = [la, lv, fs].filter((t) => t && t.delta && !t.delta.worse && t.delta.dir !== 'flat');

  const nextTxt = `약 ${meta.months}개월 뒤(${fmtDate(meta.nextDue)})에 다시 심장 검사를 합니다.`;
  let headline = '';
  if (stage === 'C' || stage === 'D') {
    headline = isCM
      ? `심부전 증상이 동반된 ${cmD.name} ${stage} 단계입니다. 약물 치료와 함께 ${meta.months}개월마다 심장 검사로 상태를 확인합니다.`
      : `심부전 증상이 동반된 ${stage} 단계입니다. 약물 치료와 함께 ${meta.months}개월마다 심장 검사로 상태를 확인합니다.`;
  } else if (isCM) {
    if (stage === 'B2') headline = `${cmD.name} B2 단계입니다. 좌심방이 확장된 상태로, 약물 치료와 함께 상태를 확인합니다. ${nextTxt}`;
    else if (stage === 'B1') headline = `${cmD.name} B1 단계입니다. 심근 변화는 있으나 아직 심부전 증상은 없습니다. ${nextTxt}`;
    else if (stage === 'A') headline = `ACVIM A 단계(위험군)입니다. 정기 청진과 심장 검사로 변화를 지켜봅니다. ${nextTxt}`;
    else headline = `${cmD.name}으로 관리 중입니다. ${nextTxt}`;
  } else if (stage === 'B2') {
    headline = previous && worseKeys.length
      ? `지난 검사와 비교해 일부 지표가 변했습니다. B2 단계로 판정되었습니다. ${nextTxt}`
      : `심장이 커진 B2 단계이며, 아직 임상 증상은 없습니다. ${nextTxt}`;
    if (highRiskB2) headline += ' MINE score 2는 고위험 범위입니다.';
  } else if (stage === 'B1') {
    headline = previous && worseKeys.length
      ? `아직 심장이 커지지는 않았지만(B1), 지난 검사보다 조금씩 변하고 있습니다. ${nextTxt}`
      : `심잡음은 있지만 심장이 커진 단계는 아닙니다(B1). ${nextTxt}`;
  } else if (stage === 'HCM') {
    headline = `비대성 심근증(HCM)으로 관리 중입니다. ${nextTxt}`;
  } else if (stage === 'A') {
    headline = `아직 심잡음이나 심장 크기 변화가 없습니다(ACVIM A · 위험군). 정기 청진과 심장 검사로 변화를 지켜봅니다. ${nextTxt}`;
  } else {
    headline = `현재 기록만으로 병기를 확정하기 어렵습니다. 담당 수의사의 판독을 확인해 주세요. ${nextTxt}`;
  }

  const paragraphs = [];
  // ① 크기 변화 — 보호자가 읽는 문장이라 '넘었다/정상'을 함께 적는다
  const sizeParts = [];
  if (isCM) {
    if (latest.wallMax) {
      const wg = wallGradeOf(latest.wallMax);
      const wtag = wg && wg.key === 'high' ? ' — 이번 검사는 고위험군(> 8.0 mm) 범위입니다' : (wg && wg.key === 'suspect' ? ' — 이번 검사는 비대 의심(≥ 6.0 mm) 범위입니다' : (wg && wg.key === 'border' ? ' — 6.0 mm 경계 범위로 주의해 지켜봅니다' : ''));
      sizeParts.push(`심장 근육(심벽) 두께는 최대 ${fx(latest.wallMax, 1)} mm로 측정되었습니다(비대 의심 ≥ 6.0 mm, 고위험군 > 8.0 mm)${wtag}`);
    }
    if (latest.laAo) {
      const cmCat = model.patient && model.patient.species === 'cat';
      const laTxt = cmCat
        ? (latest.laAo >= 1.6 ? `좌심방 확장 기준(1.6)을 넘은 상태입니다` : (latest.laAo > 1.5 ? `경계 범위(1.5~1.6)로 주의가 필요합니다` : `정상 범위(LA/Ao ≤ 1.5)입니다`))
        : (latest.laAo >= ECHO_LIMITS.laAo ? `확대 기준(${ECHO_LIMITS.laAo})을 넘은 상태입니다` : `정상 기준(${ECHO_LIMITS.laAo}) 아래입니다`);
      sizeParts.push(`이번 좌심방과 대동맥의 크기 비율(LA/Ao)은 ${fx(latest.laAo, 2)}로 ${laTxt}`);
    }
  } else if (la && la.last && latest.laAo) {
    const over = la.last.value >= ECHO_LIMITS.laAo;
    const changed = la.delta && la.delta.dir !== 'flat';
    sizeParts.push(changed
      ? `좌심방 크기(LA/Ao)는 지난 검사보다 ${la.delta.dir === 'up' ? '커졌습니다' : '작아졌습니다'}(${fx(la.delta.from, 2)} → ${fx(la.delta.to, 2)}) — ${over ? `확대 기준(${ECHO_LIMITS.laAo})을 넘었습니다` : `정상 기준(${ECHO_LIMITS.laAo}) 아래입니다`}`
      : `좌심방 크기(LA/Ao)는 ${fx(la.last.value, 2)}로 ${la.delta ? '지난 검사와 비슷하고,' : '측정되었고,'} ${over ? `확대 기준(${ECHO_LIMITS.laAo})을 넘었습니다` : `정상 기준(${ECHO_LIMITS.laAo}) 아래입니다`}`);
  }
  if (!isCM && lv && lv.last && latest.lviddn) {
    const over = lv.last.value >= ECHO_LIMITS.lviddn;
    const changed = lv.delta && lv.delta.dir !== 'flat';
    sizeParts.push(changed
      ? `좌심실 크기(LVIDDn)는 지난 검사보다 ${lv.delta.dir === 'up' ? '커졌습니다' : '작아졌습니다'}(${fx(lv.delta.from, 2)} → ${fx(lv.delta.to, 2)}) — ${over ? `확대 기준(${ECHO_LIMITS.lviddn})을 넘었습니다` : `정상 기준(${ECHO_LIMITS.lviddn}) 아래입니다`}`
      : `좌심실 크기(LVIDDn)는 ${fx(lv.last.value, 2)}로 ${lv.delta ? '지난 검사와 비슷하고,' : '측정되었고,'} ${over ? `확대 기준(${ECHO_LIMITS.lviddn})을 넘었습니다` : `정상 기준(${ECHO_LIMITS.lviddn}) 아래입니다`}`);
  }
  if (sizeParts.length) {
    let line = `${sizeParts.join('. ')}.`;
    if (stage === 'B2' && !isCM) {
      line += ' 병기 평가는 심잡음, 흉부 영상과 임상 병력을 함께 고려합니다.';
    }
    paragraphs.push(line);
  }
  // ② 수축력·충만
  const fnParts = [];
  if (fs && fs.last && latest.fs) {
    const low = model.patient.species === 'cat' ? 30 : 25;
    fnParts.push(fs.last.value >= low
      ? `심장이 수축하는 힘(FS ${fx(fs.last.value, 0)}%)은 충분히 유지되고 있습니다`
      : `심장이 수축하는 힘(FS ${fx(fs.last.value, 0)}%)이 기준(${low}%)보다 낮습니다`);
  }
  if (!isCM && e && e.last && latest.e) {
    const over = e.last.value > 1.5;
    fnParts.push(over
      ? `좌심실로 혈액이 들어오는 속도(E파 ${fx(e.last.value, 2)} m/s)는 기준(1.5)을 넘어 올라 있습니다`
      : `좌심실로 혈액이 들어오는 속도(E파 ${fx(e.last.value, 2)} m/s)는 아직 기준 아래입니다`);
  }
  if (fnParts.length) paragraphs.push(`${fnParts.join(', ')}.`);
  // ③ MINE score
  if (model.hasMmvd && model.mine && model.mine.total !== null) {
    const p = model.mine.points;
    paragraphs.push(`MINE score 2로 계산하면 ${model.mine.total}점(${model.mine.label})입니다 — 좌심방 ${p.laAo}점, 좌심실 ${p.lviddn}점, 충만 속도 ${p.e}점. 7점 이상은 2025년 연구에서 고위험 점수 범위로 분류되었습니다.`);
  }
  // ④ TR / PH
  if (model.hasTrPh) {
    const t = model.trph;
    const parts = [];
    if (t.trPresent) parts.push('삼첨판 역류(TR)가 함께 있습니다');
    if (t.trpg) parts.push(`TRPG ${fx(t.trpg, 0)} mmHg의 우심실–우심방 압력차가 측정되었습니다`);
    if (t.phGrade && t.phGrade !== '없음') parts.push(`수의사 평가상 PH 가능성은 ${t.phGrade}입니다`);
    if (parts.length) paragraphs.push(`${parts.join(', ')}.${t.trpg ? ' TRPG만으로 폐동맥압이나 PH 가능성을 확정하지 않으며, 관련 심장 구조와 임상 소견을 함께 평가합니다.' : ''}`);
  }
  // ⑤ 좋아진 점
  if (betterKeys.length) {
    paragraphs.push(`${betterKeys.map((t) => t.title).join(', ')} 항목은 지난 검사보다 좋아졌습니다.`);
  }

  const points = [];
  if (stage === 'C' || stage === 'D' || sign) {
    points.push('처방약은 정해진 시간에 빠짐없이 먹이고, 이뇨제는 보호자가 임의로 끊지 않습니다.');
  } else if (stage === 'B2') {
    points.push(highRiskB2
      ? '심장이 커지는 속도를 줄이기 위해 진료에서 상담한 처방을 꾸준히 이어갑니다.'
      : '아직 증상은 없지만 심장이 커진 단계라, 진료에서 정한 처방과 재검 주기를 지킵니다.');
  } else {
    points.push('심잡음·심장 크기 변화를 놓치지 않도록 정해진 시기에 재검합니다.');
  }
  if (model.hasTrPh || stage === 'C' || stage === 'D') {
    points.push(`자는 동안의 호흡수(SRR)를 재어 1분에 ${srr}회를 넘으면 병원에 연락합니다.`);
  } else {
    points.push(`자는 동안 호흡수(SRR)가 평소보다 빨라지면(1분 ${srr}회 초과) 병원에 알려 주세요.`);
  }
  if (latest.meds) points.push(`현재 처방: ${latest.meds}`);
  else points.push('처방·복약은 진료 기록을 따릅니다 — 임의로 약을 줄이거나 끊지 않습니다.');
  points.push(`다음 심초음파: ${fmtDate(meta.nextDue)} (${meta.months}개월 뒤)`);

  return {
    headline,
    paragraphs,
    points,
    tone: stage === 'C' || stage === 'D' ? 'red' : (stage === 'B2' ? 'amber' : (stage === 'B1' ? 'blue' : 'green')),
  };
}

/** 파일 이름 — {환자명}_심장보고서_{검사일}.html */
function heartReportFilename(model, { today = todayISO() } = {}) {
  const name = String((model && model.patient && model.patient.name) || '환자').replace(/[\\/:*?"<>|\s]+/g, '');
  const date = model && model.latest ? model.latest.date : today;
  return `${name || '환자'}_심장보고서_${date}.html`;
}

/** 문자·카톡에 붙일 요약 */
function heartReportPlainText(model, { clinic = DEFAULT_CLINIC.name, today = todayISO() } = {}) {
  if (!model || model.empty) return '';
  const v = model.latest;
  const lines = [];
  lines.push(`[${clinic}] ${model.patient.name} 심장 검사 결과 안내`);
  lines.push(`${fmtDate(v.date)} 기준 · 심초음파 ${model.meta.count}회 기록`);
  lines.push(`판정: ${model.title.replace(`${model.patient.name}의 `, '')}`);
  if (model.hasMmvd && model.mine && model.mine.total !== null) lines.push(`MINE score 2: ${model.mine.total}점 (${model.mine.label})`);
  const parts = [];
  if (v.laAo) parts.push(`LA/Ao ${fx(v.laAo, 2)}`);
  else if (v.la) parts.push(`LA ${fmt(v.la, 2)} mm`);
  else if (v.ao) parts.push(`Ao ${fmt(v.ao, 2)} mm`);
  if (model.isCM && v.wallMax) parts.push(`심벽 두께 최대 ${fx(v.wallMax, 1)} mm`);
  if (!model.isCM && v.lviddn) parts.push(`LVIDDn ${fx(v.lviddn, 2)}`);
  if (v.fs) parts.push(`FS ${fx(v.fs, 0)}%`);
  if (v.e) parts.push(`E파 ${fx(v.e, 2)} m/s`);
  if (parts.length) lines.push(parts.join(' · '));
  if (model.hasTrPh) {
    const t = model.trph;
    lines.push([
      t.trPresent && '삼첨판 역류',
      t.trVmax && `TR Vmax ${fx(t.trVmax, 1)} m/s`,
      t.trpg && `TRPG ${fx(t.trpg, 0)} mmHg (우심실–우심방 압력차)`,
      t.phGrade && `PH 수의사 평가 ${t.phGrade}`,
    ].filter(Boolean).join(' · '));
  }
  lines.push(model.conclusion.headline);
  lines.push(`다음 검사: ${fmtDate(model.meta.nextDue)}`);
  lines.push(`- ${fmtDate(today)} ${clinic}`);
  return lines.join('\n');
}
  return { shortDate, xLabelIndices, trendGeometry, heartVisitsOf, latestVhs, nextIntervalMonths, buildHeartReport, heartTitle, conclusionOf, heartReportFilename, heartReportPlainText, HEART_TRENDS };
})();

const HRHtml = (() => {
  const { escapeHtml: h, fmtDate, todayISO } = HRUtil;
  const { mineScoreClassic, MINE2_CUTS, MINE2_GRADES } = HRMine;
  const { ECHO_LIMITS } = HREcho;
  const { heartFigureSvg, HEART_FIGURE_CSS } = HRFigure;
// 보호자용 심장 보고서 — 단일 HTML 문서 문자열 (오프라인·카톡에서 그대로 열린다)
//
// 이 파일이 돌려주는 문자열 하나가 곧 .html 파일이다. 외부 폰트·스크립트·이미지를 쓰지 않는다.
// 디자인: 건강검진 결과안내서의 네이비 밴드와 환자 정보 카드 · 모바일 · A4 인쇄 대응.

const fmt = (v, digits = 2) => {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '';
  return String(Number(Number(v).toFixed(digits)));
};

/** 자리수를 지키는 표기 — 2 → 2.00 */
const fx = (v, digits = 2) => {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '';
  return Number(v).toFixed(digits);
};

const toneClass = (tone) => (tone ? ` t-${tone}` : '');

const PILL = { red: 'up-bad', amber: 'up-warn', green: 'up-good', '': 'flat' };

const HEART_REPORT_CSS = `
:root {
  --page: #e9edf3; --card: #fff; --line: #d5e0ec; --line-2: #e5edf5;
  --ink: #112e50; --ink-2: #344962; --ink-3: #586f89;
  --navy: #10335e; --accent: #1d5186; --accent-soft: #eaf3fc; --soft: #f6f9fd;
  --red: #a83227; --red-soft: #fcedea; --amber: #855612; --amber-soft: #fff1d5;
  --green: #166a50; --green-soft: #e4f4ec; --blue: #1d5186; --blue-soft: #e7f2fc;
  --font: "Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK KR", -apple-system, sans-serif;
}
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--page); color: var(--ink); font: 15px/1.65 var(--font); word-break: keep-all; overflow-wrap: anywhere; letter-spacing: -.015em; font-variant-numeric: tabular-nums; -webkit-font-smoothing: antialiased; }
.wrap { --gutter: clamp(15px, 5vw, 48px); max-width: 800px; margin: 0 auto; padding: 0 var(--gutter) 36px; background: #fff; box-shadow: 0 6px 26px #10335e16; counter-reset: section; }
.band { position: relative; display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 28px var(--gutter) 48px; margin-inline: calc(-1 * var(--gutter)); color: #fff; background: radial-gradient(ellipse 60% 160% at 88% -25%, #70a6e155, transparent 75%), linear-gradient(135deg, #0b294c, #10335e 46%, #1d4c80); }
.band .ecg { position: absolute; inset: 0; width: 100%; height: 100%; opacity: .2; }
.brand, .band-right { position: relative; line-height: 1.3; }
.brand { display: flex; align-items: center; gap: clamp(7px, 1.8vw, 14px); font-size: clamp(13px, 2.65vw, 18px); font-weight: 700; }
.logo { width: clamp(30px, 7vw, 52px); aspect-ratio: 1; flex-shrink: 0; background: center / contain no-repeat; filter: brightness(0) invert(1); }
.brand-en, .band-en { display: block; font: 600 clamp(6.4px, 1.2vw, 9px)/1.35 Arial, sans-serif; letter-spacing: .18em; color: #b2cdea; }
.brand-en { margin-top: 5px; }
.band-right { text-align: right; font-size: clamp(15px, 3.2vw, 23px); font-weight: 800; }
.band-right em { font-style: normal; color: #cfe3f8; }
.band-en { margin: 0 0 5px; letter-spacing: .27em; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 17px 18px; margin: 12px 0; }
.sec-title { font-size: 18px; font-weight: 800; letter-spacing: -.025em; margin: 26px 0 10px; line-height: 1.45; color: var(--navy); }
h2.sec-title { display: flex; align-items: center; gap: 9px; counter-increment: section; }
h2.sec-title::before { content: counter(section, decimal-leading-zero); display: grid; place-items: center; flex: none; width: 25px; height: 25px; border-radius: 6px; background: var(--navy); color: #fff; font: bold 12px Arial, sans-serif; letter-spacing: 0; }
h2.sec-title::after { content: ""; height: 1px; flex: 1; background: linear-gradient(90deg, var(--line), #eaf1f755); }
.sec-title small { font: bold 9px Arial, sans-serif; color: #647f9e; letter-spacing: .15em; text-transform: uppercase; }
.sec-sub { font-size: 13px; color: var(--ink-3); margin: -2px 0 10px; }
.patient-grid { display: grid; grid-template-columns: 1fr 1.18fr 1.25fr; gap: 12px 0; padding: 15px 0; border: 1px solid var(--line); background: #fff; border-radius: 10px; margin-top: -24px; position: relative; box-shadow: 0 4px 12px #10335e11; }
.patient-grid div { min-width: 0; padding: 0 clamp(10px, 3vw, 23px); }
.patient-grid div:not(:nth-child(3n+1)) { border-left: 1px solid var(--line-2); }
.patient-grid span { display: block; font-size: 11px; color: var(--ink-3); font-weight: 600; margin-bottom: 3px; letter-spacing: .03em; }
.patient-grid b { display: block; font-size: 14px; line-height: 1.4; color: var(--navy); }
.metrics { display: grid; grid-template-columns: repeat(var(--count), minmax(0, 1fr)); gap: clamp(6px, 2vw, 13px); }
.measure { padding: 12px clamp(10px, 2.6vw, 17px); border-radius: 10px; background: var(--soft); border: 1px solid var(--line); }
.measure b { display: block; color: var(--accent); font-size: 13px; font-weight: 750; }
.measure strong { display: block; font-size: clamp(24px, 4.7vw, 29px); font-weight: 750; line-height: 1.3; margin: 3px 0; letter-spacing: -.035em; }
.measure small { font-size: 12px; margin-left: 3px; color: var(--ink-3); letter-spacing: 0; }
.measure span { font-size: 12px; color: var(--ink-3); display: block; line-height: 1.4; }
.awaiting { display: flex; align-items: center; margin: 14px 0 0; gap: 8px; font-size: 13px; color: var(--ink-3); }
.awaiting::before { content: ""; display: inline-block; flex: none; width: 7px; height: 7px; background: #6a91bd; border-radius: 50%; margin: 0 3px; }
.example { margin: 0; display: grid; grid-template-columns: 1fr 1.16fr; align-items: center; gap: 6px 12px; border: 1px solid var(--line); border-radius: 12px; padding: 4px 12px 12px; background: linear-gradient(125deg, var(--soft), #fff 74%); }
.example figcaption { padding: 10px; }
.example b { font-size: 15px; color: var(--navy); }
.example p { color: var(--ink-3); font-size: 13px; margin: 4px 0 10px; }
.example .legend { margin: 0; }
.verdict { border: 1px solid var(--line); background: #fff; }
.verdict h1 { font-size: 17px; margin: 0; font-weight: 750; letter-spacing: -.025em; line-height: 1.45; }
.verdict .submeta { font-size: 12px; color: var(--ink-3); margin: 4px 0 11px; }
.verdict .lead { font-size: 15px; font-weight: 700; color: var(--navy); line-height: 1.65; margin: 0 0 12px; border-left: 3px solid #6096c8; background: var(--soft); border-radius: 0 6px 6px 0; padding: 10px 12px; }
.verdict p { margin: 0 0 9px; color: var(--ink-2); font-size: 14px; }
.stage-chip { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 750; padding: 3px 9px; border-radius: 6px; margin-bottom: 8px; }
.t-red { color: var(--red); } .t-amber { color: var(--amber); } .t-green { color: var(--green); } .t-blue { color: var(--blue); }
.chip-red { background: var(--red-soft); color: var(--red); } .chip-amber { background: var(--amber-soft); color: var(--amber); }
.chip-green { background: var(--green-soft); color: var(--green); } .chip-blue { background: var(--blue-soft); color: var(--blue); }
.points { list-style: none; margin: 12px 0 0; padding: 0; display: grid; gap: 7px; }
.points li { position: relative; padding-left: 20px; font-size: 14px; color: var(--ink-2); }
.points li::before { content: "✓"; position: absolute; left: 2px; top: 0; color: var(--accent); font-weight: 800; }
.next { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; margin-top: 12px; padding-top: 11px; border-top: 1px dashed var(--line); font-size: 13.5px; color: var(--ink-2); }
.next b { font-size: 15px; color: var(--accent); }
.legend { display: grid; gap: 6px; margin: 4px 0 12px; font-size: 12.5px; color: var(--ink-2); }
.legend span { display: inline-flex; align-items: center; gap: 7px; }
.dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
.figures { display: grid; gap: 12px; }
.trend { display: grid; grid-template-columns: minmax(0, .75fr) minmax(0, 1.25fr); gap: 8px; align-items: center; }
.trend h3 { font-size: 15.5px; margin: 0; font-weight: 800; }
.trend .lbl { font-size: 12.5px; color: var(--ink-3); margin-top: 1px; }
.pill { display: inline-flex; align-items: center; gap: 4px; margin-top: 7px; font-size: 12px; font-weight: 800; padding: 2px 8px; border-radius: 999px; background: var(--line-2); color: var(--ink-2); }
.pill.up-bad { background: var(--red-soft); color: var(--red); }
.pill.up-warn { background: var(--amber-soft); color: var(--amber); }
.pill.up-good { background: var(--green-soft); color: var(--green); }
.chart { min-width: 0; }
.chart svg { display: block; width: 100%; height: auto; overflow: visible; }
.chart-note { font-size: 11px; color: var(--ink-3); text-align: center; margin-top: 2px; }
.chart-note .dash { display: inline-block; width: 14px; border-top: 1.5px dashed #8098ab; vertical-align: middle; margin-right: 4px; }
.mini { font-size: .82em; color: var(--ink-3); font-weight: 600; }
.tblwrap { overflow-x: auto; -webkit-overflow-scrolling: touch; border-radius: 10px; border: 1px solid var(--line); background: var(--card); }
table.cmp { border-collapse: collapse; width: 100%; font-size: 12px; }
table.cmp th, table.cmp td { padding: 7px 8px; border-bottom: 1px solid var(--line-2); text-align: right; white-space: nowrap; }
table.cmp th:first-child, table.cmp td:first-child { text-align: left; position: sticky; left: 0; background: var(--card); font-weight: 700; color: var(--ink-2); width: 84px; }
table.cmp thead th { font-size: 11px; color: var(--ink-3); font-weight: 700; background: #f0f5fa; min-width: 52px; }
table.cmp thead th:first-child { z-index: 2; }
table.cmp.with-delta tbody td:nth-last-child(2), table.cmp:not(.with-delta) tbody td:last-child { background: var(--soft); font-weight: 700; }
table.cmp tbody tr:hover td { background: var(--accent-soft); }
table.cmp tbody tr:last-child td, table.cmp tbody tr:last-child th { border-bottom: 0; }
table.cmp td.late { font-weight: 800; }
table.cmp th.delta, table.cmp td.delta { border-left: 1px solid var(--line); }
table.cmp td.delta { font-weight: 800; }
.crit { border-collapse: collapse; width: 100%; font-size: 13.5px; }
.crit th, .crit td { padding: 9px 6px; border-bottom: 1px solid var(--line-2); text-align: left; }
.crit th { font-size: 11.5px; color: var(--ink-3); font-weight: 700; }
.crit td:nth-child(2), .crit th:nth-child(2) { text-align: center; }
.crit td:nth-child(3), .crit th:nth-child(3) { text-align: right; font-weight: 800; white-space: nowrap; }
.crit tr:last-child td { border-bottom: 0; }
.mine-tbl { border-collapse: collapse; width: 100%; font-size: 12.5px; }
.mine-tbl th, .mine-tbl td { border: 1px solid var(--line-2); padding: 7px 5px; text-align: center; white-space: nowrap; }
.mine-tbl th { background: #f0f5fa; font-size: 11px; color: var(--ink-3); }
.mine-tbl td:first-child, .mine-tbl th:first-child { text-align: left; font-weight: 800; color: var(--ink-2); }
.mine-tbl td.on { background: var(--accent-soft); font-weight: 800; color: var(--accent); }
.mine-tbl td.pt { font-weight: 800; color: var(--accent); }
.grade-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin-top: 10px; }
.grade-strip div { border: 1px solid var(--line); border-radius: 12px; padding: 8px 4px; text-align: center; font-size: 11px; color: var(--ink-3); }
.grade-strip div b { display: block; font-size: 13px; color: var(--ink-2); }
.grade-strip div.on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
.grade-strip div.on b { color: var(--accent); }
.monitor { display: grid; gap: 10px; }
.monitor .box { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; background: #f6f9fd; }
.monitor .box b { font-size: 14px; }
.monitor .box p { margin: 4px 0 0; font-size: 13px; color: var(--ink-2); }
.monitor .box.alert { background: #FDF2EF; border-color: #EBC7BD; }
.srr { font-size: 26px; font-weight: 800; color: var(--accent); letter-spacing: -.02em; }
.srr small { font-size: 12px; color: var(--ink-3); font-weight: 700; margin-left: 4px; }
.clinic { border-top: 2px solid var(--navy); padding-top: 18px; text-align: center; font-size: 12.5px; color: var(--ink-3); margin-top: 22px; }
.clinic b { color: var(--ink-2); font-size: 14px; }
.note { font-size: 11.5px; color: var(--ink-3); margin-top: 10px; text-align: center; }
.empty { text-align: center; color: var(--ink-3); padding: 30px 6px; }
${HEART_FIGURE_CSS}
@media screen and (min-width: 830px) {
  .wrap { margin: 24px auto; }
}
@media (min-width: 670px) {
  .figures { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .figures .legend { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px 16px; }
  .figures .heart-figure:only-of-type { grid-column: 1 / -1; }
  .trend .chart { padding: 3px 10px 0; }
}
@media screen and (max-width: 470px) {
  .band { padding-block: 21px 42px; gap: 6px; }
  .brand-en { letter-spacing: .08em; font-size: 6px; }
  .band-en { letter-spacing: .16em; }
  .card { padding: 14px 13px; }
  .sec-title { margin-top: 22px; font-size: 16px; }
  .sec-title small { font-size: 8px; letter-spacing: .1em; }
  .patient-grid { padding-block: 12px; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 0; }
  .patient-grid div:nth-child(n) { border-left: 0; padding-inline: 14px; }
  .patient-grid div:nth-child(2n) { border-left: 1px solid var(--line-2); }
  .patient-grid b { font-size: 13.5px; }
  .patient-grid span { font-size: 10.5px; margin-bottom: 2px; }
  .measure { padding: 10px 8px; }
  .measure b { font-size: 12px; }
  .measure span, .measure small { font-size: 11px; }
  .example { grid-template-columns: 1fr; }
  .example svg { max-width: 250px; margin: 0 auto; }
  .example figcaption { text-align: center; padding-top: 0; }
  .example .legend { justify-content: center; }
  .trend { grid-template-columns: minmax(0, 1fr); }
  .trend .chart { margin-top: 2px; }
  .legend { font-size: 11.5px; }
  .crit { font-size: 12.5px; }
  .grade-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .mine-tbl { font-size: 11px; }
  .mine-tbl th, .mine-tbl td { padding: 6px 4px; }
}
@media screen and (max-width: 360px) {
  .brand { font-size: 12px; }
  .band-right { font-size: 13px; }
  .brand-en, .band-en { letter-spacing: .025em; }
  .measure strong { font-size: 21px; }
}
@media print {
  @page { size: A4; margin: 11mm; }
  body { background: #fff; font-size: 10pt; }
  .wrap { --gutter: 0px; max-width: none; padding: 0; box-shadow: none; }
  .band { padding: 20px 24px 40px; }
  .patient-grid { margin-inline: 22px; box-shadow: none; padding-block: 12px; gap: 8px 0; }
  .card { break-inside: avoid; box-shadow: none; margin-block: 8px; padding: 13px 16px; }
  .verdict p, .points li { font-size: 13px; line-height: 1.55; }
  .verdict .lead { font-size: 14px; }
  .sec-title { margin: 20px 0 9px; }
  .sec-title, .sec-sub, .legend, h3 { break-after: avoid; }
  .tblwrap, .metrics, .clinic, .patient-grid, tr, .example { break-inside: avoid; }
  .tblwrap { overflow: visible; }
  table.cmp { table-layout: fixed; }
  table.cmp th, table.cmp td, table.cmp thead th { min-width: 0; padding: 3px 4px; white-space: normal; overflow-wrap: anywhere; font-size: 11px; line-height: 1.5; }
  table.cmp.compact th, table.cmp.compact td { padding: 4px 1px; font-size: 8.5px; }
  table.cmp th:first-child { width: 88px; }
  table.cmp.compact th:first-child { width: 68px; }
  table.cmp th:first-child, table.cmp td:first-child { position: static; }
  .figures .heart-figure { break-inside: avoid; }
  .heart-svg .beat, .heart-svg .congest, .heart-svg .press, .heart-svg .leak-arrow { animation: none; }
  .heart-svg .drop { display: none; }
  .heart-figure .heart-svg { max-width: 310px; }
  .chart svg { max-width: 300px; margin-inline: auto; }
  .echo-img img { max-height: 95mm; object-fit: contain; }
}
`;

/** 비교표에서 개별 회차의 결측값은 빈칸으로 둔다. */
function cell(value, digits = 2, { tone = '', unit = '' } = {}) {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) {
    return '<td></td>';
  }
  return `<td class="${tone}">${fx(value, digits)}${unit ? `<span class="mini"> ${unit}</span>` : ''}</td>`;
}

/** 비교 표의 값 톤 — 기준을 넘으면 붉게 */
function cmpTone(key, v, species) {
  if (v === null || v === undefined) return '';
  const n = Number(v);
  if (key === 'laAo') return n >= ECHO_LIMITS.laAo ? 't-red' : '';
  if (key === 'lviddn') return n >= ECHO_LIMITS.lviddn ? 't-red' : '';
  if (key === 'fs') return n < (species === 'cat' ? 30 : 25) ? 't-red' : '';
  if (key === 'e') return n > 1.5 ? 't-amber' : '';
  return '';
}

/** 추이 카드 — 왼쪽 글, 오른쪽 SVG */
function trendCard(t) {
  const geo = t.geo;
  const w = 300;
  const height = 96;
  const dots = geo.points.map((p) => {
    const isLast = p.i === (geo.points.length ? geo.points[geo.points.length - 1].i : -1);
    return `<circle cx="${p.x}" cy="${p.y}" r="${isLast ? 4.4 : 3}" fill="${isLast ? '#126b77' : '#386fa4'}" ${isLast ? 'stroke="#fff" stroke-width="1.6"' : ''} />`;
  }).join('');
  const limitLine = geo.limitY !== null
    ? `<line x1="0" y1="${geo.limitY}" x2="${w}" y2="${geo.limitY}" stroke="#8098ab" stroke-width="1.4" stroke-dasharray="5 4" />`
    : '';
  const labels = (t.labels || []).map((l) => `<text x="${Math.min(Math.max(l.x, 14), w - 14)}" y="${height - 3}" font-size="9.5" fill="#586f89" text-anchor="${l.x < 20 ? 'start' : (l.x > w - 20 ? 'end' : 'middle')}">${h(l.text)}</text>`).join('');
  // 마지막 두 점의 값 라벨 (시안처럼)
  const pair = geo.points.slice(-2);
  const lastTwo = pair.length === 2 && pair[1].x - pair[0].x < 42 ? pair.slice(-1) : pair;
  const valueLabels = lastTwo.map((p, i) => {
    const isLast = i === lastTwo.length - 1;
    const nearLimit = geo.limitY !== null && Math.abs(p.y - geo.limitY) < 12;
    const y = Math.max(12, p.y - (nearLimit ? 14 : 9));
    const x = Math.min(Math.max(p.x, 18), w - 18);
    return `<text x="${x}" y="${y}" font-size="${isLast ? 12 : 10}" font-weight="${isLast ? 800 : 600}" fill="${isLast ? '#126b77' : '#586f89'}" text-anchor="middle">${fx(p.value, t.digits)}${t.unit === '%' ? '%' : ''}</text>`;
  }).join('');
  const empty = !geo.points.length
    ? '<text x="150" y="52" font-size="11" fill="#70879f" text-anchor="middle">기록 없음</text>'
    : '';
  const pill = t.delta ? `<span class="pill ${PILL[t.delta.worse ? 'red' : (t.delta.dir === 'flat' ? '' : 'green')] || 'flat'}">${h(t.delta.label)}</span>` : '';
  return `<div class="card trend" data-metric="${h(t.key)}">
      <div>
        <h3>${h(t.title)}</h3>
        <div class="lbl">${h(t.label)}${t.unit ? ` (${h(t.unit)})` : ''}</div>
        ${pill}
      </div>
      <div class="chart">
        <svg viewBox="0 0 ${w} ${height}" role="img" aria-label="${h(`${t.title} 추이`)}">
          ${limitLine}
          ${geo.path ? `<path d="${geo.path}" fill="none" stroke="#356da2" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />` : ''}
          ${dots}
          ${valueLabels}
          ${labels}
          ${empty}
        </svg>
        <div class="chart-note">${geo.limitY !== null || t.limitText ? `<span class="dash"></span>${h(t.limitText)}` : ''}</div>
      </div>
    </div>`;
}

/** 검사 항목별 비교 표 */
function comparisonTable(model) {
  const visits = model.visits;
  // 한 번이라도 측정한 항목만 남기고, 측정하지 않은 날짜의 칸은 비운다.
  const rows = [
    { key: 'stage', label: '병기', text: true, get: v => v.stage !== '-' && v.stage !== 'HCM' ? v.stage : '' },
    { key: 'mine', label: 'MINE score 2', digits: 0, unit: '점', get: v => ['B1','B2'].includes(v.stage) ? v.mine?.total : null },
    { key: 'murmurGrade', label: '심잡음', text: true, get: v => v.murmurGrade ? `${v.murmurGrade}/6` : '' },
    { key: 'mrGrade', label: '승모판 역류', text: true },
    { key: 'la', label: 'LA', digits: 1, unit: 'mm' },
    { key: 'ao', label: 'Ao', digits: 1, unit: 'mm' },
    { key: 'laAo', label: 'LA/Ao', digits: 2 },
    { key: 'lvidd', label: 'LVIDd', digits: 1, unit: 'mm' },
    { key: 'lvids', label: 'LVIDs', digits: 1, unit: 'mm' },
    model.isCM ? { key: 'wallMax', label: '심벽 두께(최대)', digits: 1, unit: 'mm' }
      : { key: 'lviddn', label: 'LVIDDn', digits: 2 },
    { key: 'fs', label: 'FS', digits: 0, unit: '%' },
    { key: 'e', label: 'E파', digits: 2, unit: 'm/s' },
    { key: 'a', label: 'A파', digits: 2, unit: 'm/s' },
    { key: 'ePrime', label: 'E′', digits: 3, unit: 'm/s' },
    { key: 'trPresent', label: '삼첨판 역류', text: true, get: v => v.trPresent ? '있음' : '' },
    { key: 'trVmax', label: 'TR Vmax', digits: 1, unit: 'm/s' },
    { key: 'trpg', label: 'TRPG', digits: 1, unit: 'mmHg' },
    { key: 'ph', label: 'PH 평가', text: true, get: v => v.phGrade },
    { key: 'vhs', label: 'VHS', digits: 1 },
    { key: 'ntProBnp', label: 'NT-proBNP', digits: 0, unit: 'pmol/L' },
    { key: 'weight', label: '체중', digits: 2, unit: 'kg' },
  ].map(row => {
    const values = visits.map(row.get || (v => v[row.key]));
    const prev = values.at(-2), last = values.at(-1);
    const delta = !row.text && Number.isFinite(prev) && Number.isFinite(last)
      ? Number(fx(last, row.digits)) - Number(fx(prev, row.digits)) : null;
    return { ...row, values, delta };
  }).filter(row => row.values.some(value => value != null && value !== ''));
  if (!rows.length) return '';
  const compare = rows.some(row => row.delta !== null);
  const head = `<tr><th>항목</th>${visits.map((v) => `<th title="${h(fmtDate(v.date))}">${h(v.dateLabel)}</th>`).join('')}${compare ? '<th class="delta">직전 대비</th>' : ''}</tr>`;
  const body = rows.map(row => {
    const cells = row.values.map(raw => {
      if (row.text) {
        const tone = /^[CD]$/.test(raw) ? 't-red' : (/B2|높음|중간/.test(raw) ? 't-amber' : '');
        return `<td class="${tone}">${h(raw || '')}</td>`;
      }
      const tone = row.key === 'mine' && raw >= 7 ? 't-red' : (model.isCM ? '' : cmpTone(row.key, raw, model.patient.species));
      return cell(raw, row.digits, { tone, unit: row.unit });
    }).join('');
    let delta = '';
    if (compare) {
      const diff = row.delta;
      // 단순 크기·체중 차이는 수치만 비교하고 호전/악화 색을 붙이지 않는다.
      const directional = ['mine','laAo','lviddn','fs','e','trpg','trVmax','wallMax'].includes(row.key);
      const worse = row.key === 'fs' ? diff < 0 : diff > 0;
      const tone = directional && diff ? (worse ? 't-red' : 't-green') : '';
      const change = diff === null ? '' : diff === 0 ? '유지' : `${diff > 0 ? '▲' : '▼'}${fx(Math.abs(diff), row.digits)}`;
      delta = `<td class="delta ${tone}">${change}</td>`;
    }
    return `<tr data-row="${h(row.key)}"><th>${h(row.label)}</th>${cells}${delta}</tr>`;
  }).join('');
  const omitted = model.omitted ? `<div class="sec-sub">이전 ${model.omitted}회는 지면 관계로 생략하고 최근 ${visits.length}회를 보여 줍니다.</div>` : '';
  return `${omitted}<div class="tblwrap"><table class="cmp${compare ? ' with-delta' : ''}${visits.length > 6 ? ' compact' : ''}" data-testid="heart-comparison">
      <thead>${head}</thead><tbody>${body}</tbody>
    </table></div>`;
}

/** B2 · MINE score 2 고위험 참고 표 */
function criteriaCard(model) {
  const { latest, mine } = model;
  const advanced = [];
  if (mine?.complete) advanced.push({ label: 'MINE score 2', limit: '7점 이상', value: `${mine.total}점`, met: mine.total >= 7 });
  if (latest.ntProBnp) advanced.push({ label: 'NT-proBNP', limit: '> 1,500 pmol/L', value: fx(latest.ntProBnp, 0) });
  const table = (items, title, id) => !items.length ? '' : `
      <div class="sec-sub" style="margin:8px 0 6px">${h(title)}</div>
      <table class="crit" data-testid="${id}">
        <thead><tr><th>항목</th><th>기준</th><th>${h(fmtDate(latest.date))}</th></tr></thead>
        <tbody>${items.map(c => `<tr><td>${h(c.label)}</td><td>${h(c.limit)}</td><td class="${c.met ? 't-red' : ''}">${h(c.value)}</td></tr>`).join('')}</tbody>
      </table>`;
  const tables = table(model.criteria, 'B2 기준', 'heart-b2-criteria')
    + table(advanced, '고위험 참고 항목', 'heart-advanced-criteria');
  return tables ? `<div class="card">${tables}</div>` : '';
}

/** 심근병증 참고 카드(HCM·DCM·RCM) — MMVD 의 B2·MINE 표 대신 심벽 두께·좌심방·수축력·이완을 본다 */
function hcmCard(model) {
  const v = model.latest || {};
  const cat = model.patient.species === 'cat';
  const laLimit = cat ? 1.5 : 1.6;
  const fsLow = cat ? 30 : 25;
  const d = (typeof CM_DISEASES !== 'undefined' && CM_DISEASES[model.disease]) || null;
  const wg = v.wallMax ? wallGradeOf(v.wallMax) : null;
  const laTone = cat ? (v.laAo >= 1.6 ? 't-red' : (v.laAo > 1.5 ? 't-amber' : '')) : (v.laAo >= laLimit ? 't-red' : '');
  const rows = [
    { label: '최대 심벽 두께', ref: '비대 의심 ≥ 6.0 · 고위험 > 8.0 mm', value: v.wallMax, tone: wg && wg.key === 'high' ? 't-red' : (wg && (wg.key === 'suspect' || wg.key === 'border') ? 't-amber' : ''), digits: 1, unit: ' mm' },
    { label: '좌심방 (LA/Ao)', ref: cat ? '정상 ≤ 1.5 · 1.5~1.6 경계 · ≥ 1.6 확장' : `참고 < ${laLimit}`, value: v.laAo, tone: laTone, digits: 2 },
    { label: '수축력 (FS)', ref: `참고 ${fsLow}% 이상`, value: v.fs, tone: v.fs && v.fs < fsLow ? 't-red' : '', digits: 0, unit: '%' },
    { label: '이완 (E/A)', ref: '참고 0.8–2.0', value: v.ea, tone: v.ea && (v.ea > 2 || v.ea < 0.8) ? 't-amber' : '', digits: 2 },
    { label: '충만압 (E/E′)', ref: '참고 < 12', value: v.eePrime, tone: v.eePrime > 12 ? 't-amber' : '', digits: 2 },
  ].filter(r => r.value != null);
  if (!rows.length) return '';
  const wallsNote = (v.walls && v.walls.length)
    ? `측정된 심벽 두께: ${v.walls.map((w) => fx(w, 1)).join(' · ')} mm — 최대 <b>${fx(v.wallMax, 1)} mm</b>${wg && wg.label ? ` (${h(wg.label)})` : ''}.`
    : '';
  return `<div class="card" data-testid="heart-hcm-criteria" data-disease="${h(model.disease || 'HCM')}">
      ${d ? `<p class="sec-sub" style="margin:0 0 8px">${h(d.intro)}</p>` : ''}
      <table class="crit">
        <thead><tr><th>항목</th><th>참고</th><th>${h(v.date ? fmtDate(v.date) : '이번 검사')}</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${h(r.label)}</td><td>${h(r.ref)}</td>
          <td class="${r.tone}">${fx(r.value, r.digits)}${r.unit || ''}</td></tr>`).join('')}</tbody>
      </table>
      ${wallsNote ? `<p class="note" style="text-align:left;margin:10px 0 0">${wallsNote}</p>` : ''}
      <p class="note" style="text-align:left;margin:6px 0 0">벽 두께·유출로 폐쇄·혈류 상태는 심장초음파 판독지와 함께 설명드립니다. 수치 하나만으로 중증도나 수명을 판단하지 않습니다.</p>
    </div>`;
}

/** MINE score 2 점수표 */
function mineCard(model) {
  const mine = model.mine;
  if (!mine?.complete) return '';
  const points = mine.points || {};
  const rows = MINE2_CUTS.map((c) => {
    const pt = points[c.key];
    const bands = c.bands.map((band, i) => `<td class="${pt === i + 1 ? 'on' : ''}">${h(band)}</td>`).join('');
    return `<tr><td>${h(c.label)}</td>${bands}${c.bands.length === 3 ? '<td style="color:#8aa2bc">–</td>' : ''}<td class="pt">${pt ? `${pt}점` : '–'}</td></tr>`;
  }).join('');
  const grades = MINE2_GRADES.map((g) => `<div class="${mine.grade === g.key ? 'on' : ''}"><b>${h(g.label)}</b>${h(g.range)}</div>`).join('');
  const classic = mineScoreClassic({ laAo: model.latest && model.latest.laAo, lviddn: model.latest && model.latest.lviddn, fs: model.latest && model.latest.fs, e: model.latest && model.latest.e });
  return `<div class="card">
      <div class="tblwrap" style="border:0;background:transparent">
      <table class="mine-tbl" data-testid="heart-mine-table">
        <thead><tr><th>항목</th><th>1점</th><th>2점</th><th>3점</th><th>4점</th><th>이번</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      </div>
      <div class="grade-strip">${grades}</div>
      <p class="note" style="text-align:left;margin:10px 0 0">합계 <b>${mine.total}점 · ${h(mine.label)}</b>${classic.total !== null ? ` · 참고로 FS를 넣은 원본 MINE score는 ${classic.total}점(${h(classic.label)})입니다` : ''}.</p>
    </div>`;
}

function figuresSection(model) {
  const legend = `<div class="legend">
      <span><i class="dot" style="background:#5D8FC4"></i>산소가 적은 혈액 (몸 → 폐)</span>
      <span><i class="dot" style="background:#C05246"></i>산소가 많은 혈액 (폐 → 몸)</span>
      <span><i class="dot" style="background:#E8A63A"></i>판막 사이로 거꾸로 새는 혈액 (역류)</span>
    </div>`;
  const fig = (kind, caption, id) => `<figure class="heart-figure" data-testid="${id}">
      ${heartFigureSvg(kind)}
      <figcaption>${h(caption)}</figcaption>
    </figure>`;
  if (model.isCM) {
    return `<div class="figures">
      ${legend}
      ${fig('normal', '정상 심장 — 혈액이 한 방향으로 흐릅니다', 'heart-figure-normal')}
      ${model.latest && model.latest.trPresent ? fig('tr', '삼첨판 역류 — 우심실의 혈액이 우심방으로 거꾸로 샙니다', 'heart-figure-tr') : ''}
    </div>`;
  }
  return `<div class="figures">
      ${legend}
      ${fig('normal', '정상 심장 — 혈액이 한 방향으로 흐릅니다', 'heart-figure-normal')}
      ${model.hasMmvd ? fig('mmvd', 'MMVD 심장 — 이첨판이 제대로 닫히지 않아 좌심실의 혈액이 좌심방으로 거꾸로 샙니다', 'heart-figure-mmvd') : ''}
      ${model.latest && model.latest.trPresent ? fig('tr', '삼첨판 역류 — 우심실의 혈액이 우심방으로 거꾸로 샙니다', 'heart-figure-tr') : ''}
    </div>`;
}

function trphCard(model) {
  if (!model.hasTrPh) return '';
  const t = model.trph;
  const phTone = /높음/.test(t.phGrade) ? 't-red' : (/중간|낮음/.test(t.phGrade) ? 't-amber' : '');
  return `<div class="card" data-testid="heart-trph-card">
      <div class="sec-title" style="margin:0 0 4px">삼첨판 역류(TR) · 폐고혈압(PH) 참고 평가</div>
      <p class="sec-sub" style="margin:0 0 8px">오른쪽 심장(우심방·우심실)에 부담이 걸리는지 보는 항목입니다. 기록이 있는 회차에만 표시됩니다.</p>
      <table class="crit">
        <tbody>
          ${t.trPresent ? '<tr><td>삼첨판 역류(TR)</td><td>유무</td><td class="t-amber">있음</td></tr>' : ''}
          ${t.trVmax ? `<tr><td>TR Vmax</td><td>속도</td><td>${fx(t.trVmax, 1)} m/s</td></tr>` : ''}
          ${t.trpg ? `<tr><td>TRPG</td><td>압력차</td><td>${fx(t.trpg, 0)} mmHg</td></tr>` : ''}
          ${t.phGrade ? `<tr><td>PH 가능성</td><td>수의사 평가</td><td class="${phTone}">${h(t.phGrade)}</td></tr>` : ''}
        </tbody>
      </table>
      ${t.trpg ? `<p style="margin:10px 0 0;font-size:13.5px;color:#344962">TRPG = 4 × TR Vmax²는 우심실과 우심방 사이의 압력차입니다. 이 값 하나만으로 폐동맥압이나 PH를 판정하지 않으며, 삼첨판 역류 속도와 심실·폐동맥·우심방/후대정맥의 구조적 소견을 함께 평가합니다.</p>` : ''}
    </div>`;
}

function monitorCard(model) {
  const urgent = ['C', 'D'].includes(model.stage);
  const cat = model.patient.species === 'cat';
  const srr = cat ? 30 : 35;
  const signs = cat
    ? '입을 벌리고 숨 쉬기(개구호흡) · 갑자기 뒷다리를 못 쓰거나 심한 통증 · 발이 차가워짐(동맥혈전색전증) · 가만히 있어도 숨이 참 · 기절(실신) · 배가 불러오는 복수/흉수'
    : '입을 벌리고 헐떡이는 호흡 · 가만히 있어도 숨이 참 · 기절(실신) · 배가 불러오는 복수 · 잇몸이 파래짐 · 밤새 앉아서 자려 함';
  const home = cat
    ? '매일 같은 시간의 체중 · 식욕과 물 섭취 · 숨쉬는 모습과 숨는 행동 · 활동량 변화(고양이는 증상을 잘 드러내지 않습니다)'
    : '매일 같은 시간의 체중(1주에 0.2kg 이상 늘면 확인) · 식욕과 물 섭취 · 산책 중 숨참 여부 · 기침 횟수';
  return `<div class="card monitor" data-testid="heart-monitoring" data-species="${cat ? 'cat' : 'dog'}">
      <div class="box">
        <b>자는 동안 호흡수(SRR)</b>
        <p><span class="srr" data-testid="heart-srr">${srr}<small>회/분 이하</small></span></p>
        <p>잠든 지 5분 뒤 30초 동안 숨 쉬는 횟수를 세어 두 배로 계산합니다. 평소보다 ${srr}회를 넘거나 5회 이상 늘면 병원에 연락하세요.</p>
      </div>
      <div class="box ${urgent ? 'alert' : ''}">
        <b>바로 병원에 와야 하는 증상</b>
        <p>${signs}</p>
      </div>
      <div class="box">
        <b>집에서 기록하면 좋은 것</b>
        <p>${home}</p>
      </div>
    </div>`;
}

/** 단계별 안내 · Q&A · 초음파 영상 · 철학 카드에만 쓰는 추가 스타일 */
const HR_GUIDE_CSS = `
.guide-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.guide-head b { font-size: 15.5px; line-height: 1.45; }
.guide-head .stage-chip { margin-bottom: 0; }
.guide-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
.guide-list li { position: relative; padding-left: 18px; font-size: 14.5px; color: var(--ink-2); }
.guide-list li::before { content: ""; position: absolute; left: 3px; top: .62em; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
.philosophy { background: linear-gradient(125deg, #f4f8fc, #eaf3fc); border: 0; }
.philosophy .phi-kicker { font-size: 12px; font-weight: 800; letter-spacing: .08em; color: var(--accent); margin-bottom: 6px; }
.philosophy blockquote { margin: 0 0 10px; font-size: 15px; font-weight: 700; line-height: 1.6; color: var(--ink); }
.philosophy p { margin: 0 0 8px; font-size: 13.5px; color: var(--ink-2); }
.philosophy .phi-sign { text-align: right; font-size: 12px; color: var(--ink-3); margin-top: 4px; }
.qa-list { display: grid; gap: 10px; }
.qa-list .qa { margin: 0; }
.qa h3.q { font-size: 15.5px; margin: 0 0 8px; line-height: 1.45; color: var(--ink); }
.qa ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 7px; }
.qa li { position: relative; padding-left: 16px; font-size: 14px; color: var(--ink-2); }
.qa li::before { content: "•"; position: absolute; left: 2px; color: var(--accent); font-weight: 800; }
.echo-imgs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.echo-imgs.one { grid-template-columns: minmax(0, 1fr); }
.echo-img { margin: 0; background: #111; border-radius: 10px; overflow: hidden; border: 1px solid var(--line); }
.echo-img img { display: block; width: 100%; height: auto; }
.echo-img figcaption { background: var(--card); color: var(--ink-2); font-size: 12.5px; padding: 8px 10px; text-align: center; }
@media (max-width: 420px) { .echo-imgs { grid-template-columns: minmax(0, 1fr); } }
.epigraph { text-align: center; background: var(--soft); border: 0; }
.epigraph .epi-src { font-size: 12.5px; color: var(--ink-3); font-weight: 700; letter-spacing: .02em; }
.epigraph .epi-en { font-size: 17px; font-weight: 800; color: var(--ink); margin: 6px 0 2px; line-height: 1.45; }
.epigraph .epi-ko { margin: 6px 0 0; font-size: 14px; color: var(--ink-2); }
.prognosis .prog-intro { font-size: 14px; color: var(--ink); font-weight: 600; margin-bottom: 12px; }
.prognosis .prog-sec { margin: 12px 0; }
.prognosis .prog-sec h3 { font-size: 14.5px; font-weight: 800; color: var(--ink); margin-bottom: 5px; }
.prognosis .prog-sec p { font-size: 13.5px; color: var(--ink-2); margin: 0 0 6px; }
.prognosis .prog-tbl { border-collapse: collapse; width: 100%; font-size: 12.5px; }
.prognosis .prog-tbl th, .prognosis .prog-tbl td { border-bottom: 1px solid var(--line-2); padding: 7px 6px; text-align: left; }
.prognosis .prog-tbl thead th { background: #f0f5fa; color: var(--ink-3); font-size: 11.5px; }
.prognosis .prog-tbl thead tr:first-child th { text-align: left; font-size: 13px; color: var(--ink-2); }
.prognosis .prog-tbl td:first-child { font-weight: 700; color: var(--ink-2); }
.prognosis .prog-foot { font-size: 12.5px; color: var(--ink-3); margin-top: 10px; }
@media print {
  .qa, .guide, .philosophy, .echo-img, .prog-sec, .epigraph, .flow { break-inside: avoid; }
  .card.prognosis { break-inside: auto; }
  .prognosis .prog-intro, .prognosis .tblwrap { break-after: avoid; }
  .prognosis .prog-intro { margin-block: 0 7px; }
  .prognosis .prog-sec { margin: 9px 0; }
  .prognosis .prog-sec p { font-size: 13px; line-height: 1.55; }
  .prog-foot { margin-bottom: 0; }
  .figures:has(figure:nth-of-type(3)) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .figures { gap: 8px; }
  .figures .legend { margin: 0; font-size: 11px; }
  .heart-figure figcaption { font-size: 11.5px; }
  .guide-list, .qa ul { gap: 5px; }
  .qa li, .guide-list li { font-size: 13px; line-height: 1.55; }
  .qa-list { gap: 9px; }
  .qa h3.q { margin: 0 0 5px; font-size: 14px; }
  .trends { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .trend { display: block; margin: 0; padding: 9px 12px; }
  .trend > div:first-child { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; margin-bottom: 5px; }
  .trend h3 { font-size: 13px; }
  .trend .lbl, .trend .pill, .chart-note { font-size: 11px; }
  .trend .pill { margin: 0 0 0 auto; }
  .trend .chart { padding: 0; }
  .chart svg { max-width: 260px; }
  .monitor { grid-template-columns: 1fr 1.6fr; }
  .monitor .box:first-child { grid-row: span 2; }
  .monitor .box { padding: 9px 11px; }
  .mine-tbl th, .mine-tbl td { padding: 5px; }
  .crit th, .crit td { padding: 5px 6px; line-height: 1.55; }
  .clinic { padding-top: 12px; margin-top: 14px; font-size: 12px; line-height: 1.55; }
  .clinic .note { margin-top: 6px; }
  .home-section { break-inside: avoid; }
  .grade-strip div { padding: 5px 4px; }
  .echo-imgs { break-inside: avoid; }
  .echo-imgs:not(.one) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
`;

// 검진서와 같은 로고를 내장하여 오프라인 파일에서도 외부 요청 없이 표시한다.
const REPORT_MARK = 'data:image/webp;base64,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';

function reportHeader(model, clinic, date) {
  const p = model?.patient || {};
  const rows = [
    ['환자', p.name],
    ['품종', [p.speciesLabel, p.breed].filter(Boolean).join(' · ')],
    ['나이 · 성별', [p.age, p.sex].filter(Boolean).join(' · ')],
    ['보호자', p.ownerName],
    ['검사일', date ? fmtDate(date) : ''],
    ['체중', p.weight ? `${fx(p.weight, 2)} kg` : ''],
  ];
  const v = model?.latest || {};
  const metrics = [
    ['LA/Ao', '좌심방 크기', v.laAo, 2, ''],
    model?.isCM ? ['Wall', '최대 심벽 두께', v.wallMax, 1, 'mm'] : ['LVIDDn', '좌심실 크기', v.lviddn, 2, ''],
    ['FS', '심장 수축력', v.fs, 0, '%'],
  ].filter(([, , value]) => value != null);
  return `<header class="band">
    <svg class="ecg" viewBox="0 0 600 120" fill="none" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 62 H118 l10 -3 l7 8 l8 -46 l9 74 l9 -33 l8 6 H300 l12 -4 l8 9 l9 -50 l10 78 l10 -35 l8 6 H600"
         stroke="#9dc4ee" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M0 84 H600" stroke="#9dc4ee" opacity=".45"/>
    </svg>
    <div class="brand"><span class="logo" aria-hidden="true" style="background-image:url(${REPORT_MARK})"></span>
      <div>${h(clinic.name)}<span class="brand-en">WECARE ANIMAL MEDICAL CENTER</span></div>
    </div>
    <div class="band-right"><span class="band-en">CARDIOLOGY REPORT</span>심장검사 <em>결과안내서</em></div>
  </header>
  <section class="patient-grid" data-testid="heart-patient" aria-label="환자 정보">
    ${rows.filter(([, val]) => val).map(([k, val]) => `<div><span>${h(k)}</span><b>${h(val)}</b></div>`).join('')}
  </section>
  ${metrics.length ? `<h2 class="sec-title">주요 측정값 <small>Echocardiography</small></h2>
  <div class="metrics" style="--count:${metrics.length}">
    ${metrics.map(([key, label, value, digits, unit]) => `<div class="measure">
      <b>${key}</b><strong>${fx(value, digits)}${unit ? `<small>${unit}</small>` : ''}</strong>
      <span>${label}</span>
    </div>`).join('')}
  </div>` : ''}`;
}

// 검사일만 입력된 상태에서는 병기·진단·재검일을 표시하지 않는다.
function emptyReport(model, clinic, date, images) {
  return `<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${h(model?.patient?.name || '')} 심장 보고서</title>
<style>${HEART_REPORT_CSS}${HR_GUIDE_CSS}</style></head><body><main class="wrap">
  ${reportHeader(model, clinic, date)}
  <p class="awaiting">심장 검사 기록이 아직 없습니다. 수치 또는 병기를 입력해 주세요.</p>
  ${hrEchoImagesHtml(images)}
  <h2 class="sec-title">심장과 혈액의 흐름 <small>Blood flow</small></h2>
  <figure class="example">
    ${heartFigureSvg('normal')}
    <figcaption><b>정상 심장의 혈류 모식도</b>
      <p>혈액이 심장을 거쳐 폐와 온몸을 순환하는 모습입니다.</p>
      <div class="legend">
        <span><i class="dot" style="background:#5D8FC4"></i>산소가 적은 혈액 (몸 → 폐)</span>
        <span><i class="dot" style="background:#C05246"></i>산소가 많은 혈액 (폐 → 몸)</span>
      </div>
    </figcaption>
  </figure>
</main></body></html>`;
}

/**
 * 보고서 HTML 한 장.
 * @param {object} model buildHeartReport() 결과
 * @param {{clinic?:object, today?:string, guide?:object, images?:Array, emptyDate?:string}} opts
 *   guide === undefined → model.stage 기본 단계 멘트 자동 생성 · null → 안내 카드 생략
 *   images: [{ dataUrl, caption }] (브라우저에서만 처리한 내장 이미지 — 외부 요청 없음)
 */
function heartReportHtml(model, opts = {}) {
  const { clinic = DEFAULT_CLINIC, today = todayISO(), images = [] } = opts;
  const c = { ...DEFAULT_CLINIC, ...(clinic || {}) };
  if (!model || model.empty) return emptyReport(model, c, opts.emptyDate || '', images);
  const hcm = Boolean(model.isCM);
  const p = model.patient;
  const v = model.latest;
  const m = model.meta;
  const isCat = p.species === 'cat';
  const resolvedGuide = hrResolveGuide(opts.guide, model);
  const guideHtml = resolvedGuide ? hrGuideSectionHtml(resolvedGuide) : '';
  const philosophyHtml = resolvedGuide ? hrPhilosophyHtml(resolvedGuide) : '';
  const qaHtml = resolvedGuide ? hrQaSectionHtml(resolvedGuide) : '';
  const prognosisHtml = (resolvedGuide && resolvedGuide.prognosis && model.isCM && model.disease === 'HCM' && p.species === 'cat') ? hrPrognosisHtml() : '';
  const epigraphHtml = isCat ? hrCatEpigraphHtml() : '';
  const imagesHtml = hrEchoImagesHtml(images, v.laAo);
  const comparison = comparisonTable(model);
  const criteria = hcm ? hcmCard(model) : (model.hasMmvd ? criteriaCard(model) + mineCard(model) : '');
  const trends = model.visits.length > 1 ? model.trends : [];
  const directorLine = [c.director ? `대표원장 ${c.director}` : '', (c.doctor && c.doctor !== c.director) ? `담당의 ${c.doctor}` : ''].filter(Boolean).join(' · ');
  const weightTxt = m.weightFrom && m.weightTo && Number(m.weightFrom) !== Number(m.weightTo)
    ? `체중 ${fx(m.weightFrom, 2)}kg → ${fx(m.weightTo, 2)}kg`
    : (m.weightTo ? `체중 ${fx(m.weightTo, 2)}kg` : '');
  const subParts = [
    m.count > 1 ? `심초음파 ${m.count}회 기록 (${(model.allVisits[0] || v).dateLabel} ~ ${v.dateLabel})` : '심초음파 1회 기록',
    m.previousDate ? `직전 검사 ${fmtDate(m.previousDate)}` : '첫 검사',
    weightTxt,
  ].filter(Boolean);
  const stageChip = `<span class="stage-chip chip-${model.conclusion.tone === 'none' ? 'blue' : model.conclusion.tone}" data-testid="heart-stage-chip">
      ${model.highRiskB2 ? 'B2 · MINE 고위험' : h(model.isCM ? (model.stage === 'HCM' ? 'HCM' : (model.stage === '-' ? '병기 확인 필요' : `${model.disease} ${model.stage}`)) : (model.stage === '-' ? '병기 확인 필요' : `ACVIM ${model.stage}`))}
    </span>`;
  const mineTxt = model.isCM
    ? `${model.diseaseName || 'HCM'} 참고 기준으로 평가`
    : (model.hasMmvd && model.mine && model.mine.total !== null ? `MINE score 2 ${model.mine.total}점 (${model.mine.label})` : '');
  const points = model.conclusion.points.map((t) => `<li>${h(t)}</li>`).join('');
  const paragraphs = model.conclusion.paragraphs.map((t) => `<p>${h(t)}</p>`).join('');

  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light" />
<title>${h(model.title)}</title>
<style>${HEART_REPORT_CSS}${HR_GUIDE_CSS}</style>
</head>
<body>
<main class="wrap" data-testid="heart-report-doc">
  ${reportHeader(model, c, v.date)}
  <h2 class="sec-title">종합 소견 <small>Summary</small></h2>
  <section class="card verdict" data-testid="heart-verdict">
    ${stageChip}
    <h1 data-testid="heart-report-title">${h(model.title)}</h1>
    <p class="submeta">${h(subParts.join(' · '))}</p>
    <p class="lead">${h(model.conclusion.headline)}</p>
    ${paragraphs}
    <ul class="points">${points}</ul>
    <div class="next"><span>다음 심초음파</span><b>${h(fmtDate(m.nextDue))}</b><span>${h(mineTxt)}</span></div>
  </section>

  ${epigraphHtml}
  ${imagesHtml}
  ${guideHtml}
  ${philosophyHtml}

  <section class="flow">
  <h2 class="sec-title">${hcm ? '정상 심장의 혈액 흐름' : (model.hasMmvd ? '정상 심장과 MMVD 심장' : '심장 혈류와 검사 기록')}</h2>
  <p class="sec-sub">${hcm || !model.hasMmvd ? '심장 안에서 혈액이 흐르는 방향을 움직이는 그림으로 보여 드립니다.' : '혈액이 흐르는 방향과, 판막이 닫히지 않아 새는 혈액을 움직이는 그림으로 보여 드립니다.'}</p>
  ${figuresSection(model)}
  </section>
  ${trphCard(model)}

  ${trends.length ? `<h2 class="sec-title">수치 변화 한눈에 보기</h2>
  <p class="sec-sub">${h(trends.map((t) => t.label).join(' · '))}${trends.some(t => t.geo.limitY !== null) ? ' · 점선은 참고 기준입니다.' : ''}</p>
  <div class="trends">${trends.map(trendCard).join('')}</div>` : ''}

  ${comparison ? `<h2 class="sec-title">${model.visits.length > 1 ? '검사 항목별 비교' : '검사 항목별 결과'}</h2>
  ${model.visits.length > 3 ? '<p class="sec-sub">표를 옆으로 넘겨 이전 검사 결과를 볼 수 있습니다.</p>' : ''}
  ${comparison}` : ''}

  ${criteria ? `<h2 class="sec-title">${hcm ? `${h(model.diseaseName || 'HCM')} 참고 기준` : (model.mine ? '병기 · MINE score 기준' : '병기 참고 기준')}</h2>
  ${criteria}` : ''}

  ${qaHtml}
  ${prognosisHtml}

  <section class="home-section">
  <h2 class="sec-title">가정 내 모니터링</h2>
  ${monitorCard(model)}

  <div class="clinic" data-testid="heart-clinic-footer">
    <b>${h(c.name)}</b><br />
    ${h(c.address || '')}<br />
    ${c.phone ? `Tel. ${h(c.phone)}` : ''}${c.phone && c.email ? ' · ' : ''}${c.email ? `E-mail ${h(c.email)}` : ''}<br />
    ${h(directorLine)}
    <div class="note">이 보고서는 ${h(c.name)}의 심초음파 기록 ${m.count}회를 바탕으로 작성되었습니다 (${h(fmtDate(today))}). 수치 해석과 치료 방향은 진료실에서 함께 설명드립니다.</div>
    <div class="note">${hcm ? '심근병증은 심장초음파 판독지를 함께 확인해 주세요.' : !model.hasMmvd ? '' : `ACVIM MMVD consensus (2019)${model.mine ? ' · MINE score 2 (Vezzosi et al., 2025)' : ''}`}${model.hasTrPh ? ' · ACVIM PH (2020)' : ''}</div>
  </div>
  </section>
</main>
</body>
</html>`;
}
  return { heartReportHtml, HEART_REPORT_CSS };
})();


// ═══════════════════════════════════════════════════════════════════════════
// 단계별 안내 · Q&A 기본 멘트 (ACVIM A / B1 / B2 / C / D / HCM)
// 매번 다시 입력하던 단계별 안내 멘트와 보호자 Q&A 를 병기만 고르면 채운다.
// {name} {la} {ao} {laAo} {lvidd} {lviddn} {fs} {e} {murmur} {valves} {recheck}
// 기본 안내의 {measurements}와 {valveNote}에는 이번 회차에 기록된 소견만 넣는다.
// ═══════════════════════════════════════════════════════════════════════════

const PHILOSOPHY = {
  quote: '“심장병은 완치라는 것보다는 관리라는 말이 어울리는 질환입니다. 계속 진행하는 질환일 수 있지만, 적절한 상황에서의 적절한 약물의 처방 및 제외를 통해 올바른 약물 처방을 추구하며 아이를 항상 편안하게 만드는 것이 목적입니다.”',
  notes: [
    '전체 심장병 환자의 약 1% 정도는 빠르게 병이 진행되기도 하고, 반대로 약 1%는 호전되기도 합니다. 하지만 나머지 98%는 비교적 예측 가능한 경과를 보입니다.',
    '심장병 환자는 항상 응급 상황의 가능성을 염두에 두어야 합니다. 특히 아이가 잠자는 동안 분당 호흡수가 35회를 초과하는지 주의 깊게 관찰하시길 권장드립니다. 이는 응급 상황을 조기에 발견하고 대처하는 데 매우 중요한 지표가 됩니다.',
  ],
};

/** 고양이 심장병(심근병증) — 위케어 고양이 보고서와 같은 일반적인 치료 목적 문구 (수면호흡수 30회) */
const CAT_PHILOSOPHY = {
  quote: '“심장병은 완치라는 것보다는 관리라는 말이 어울리는 질환입니다. 계속 진행하는 질환일 수 있지만, 적절한 상황에서의 적절한 약물의 처방 및 제외를 통해 올바른 약물 처방을 추구하며 아이를 항상 편안하게 만드는 것이 목적입니다.”',
  notes: [
    '고양이 심장병은 갑자기 증상이 나타나고 빠르게 악화될 수 있습니다. 고양이는 증상을 잘 드러내지 않으므로, 평소 생활 모습의 작은 변화를 관찰하는 것이 중요합니다.',
    '심장병 환자는 항상 응급 상황의 가능성을 염두에 두어야 합니다. 잠자는 동안 분당 호흡수가 30회를 초과하거나, 입을 벌리고 숨 쉬거나 갑자기 뒷다리를 못 쓰는 증상이 보이면 즉시 내원해 주세요.',
  ],
};

/** 고양이 심근병증 유형 — HCM(기본)·DCM·RCM */
const CM_DISEASES = {
  HCM: {
    short: 'HCM',
    name: '비대성 심근증(HCM)',
    title: '비대성 심근증 HCM',
    intro: '고양이 심장병 중 가장 흔한 질환인 비대성 심근증(HCM)은 심장 근육(심벽)이 두꺼워지는 질환입니다. 근육이 두꺼워지면서 심장이 충분히 이완해 혈액을 받아들이기 어려워지고, 진행하면 좌심방과 폐혈관의 압력이 높아져 폐수종이나 혈전 같은 합병증이 생길 수 있습니다. 초기에는 증상이 없어 겉으로는 정상처럼 보일 수 있습니다.',
  },
  DCM: {
    short: 'DCM',
    name: '확장형 심근병증(DCM)',
    title: '확장형 심근병증 DCM',
    intro: '확장형 심근병증(DCM)은 심장 근육이 얇아지고 심장 안 공간이 넓어지면서 수축력이 떨어지는 질환입니다. “힘이 빠진 고무풍선”처럼 심장이 혈액을 온몸으로 충분히 펌프질하지 못하게 됩니다. 대부분 특별한 원인을 찾을 수 없는 특발성이며, 드물게 유전적 소인이나 타우린 결핍 등이 관련될 수 있습니다.',
  },
  RCM: {
    short: 'RCM',
    name: '제한형 심근병증(RCM)',
    title: '제한형 심근병증 RCM',
    intro: '제한형 심근병증(RCM)은 심장 벽의 이완 기능이 떨어져 심장이 혈액을 제대로 받아들이지 못하는 질환입니다. 쉽게 말해 심장이 “딱딱하고 굳어져서” 펌프질은 되지만 혈액을 받아들이는 기능이 저하된 상태로, 수축력은 비교적 정상처럼 보일 수 있으나 심방이 점점 늘어나는 것이 특징입니다. 대부분 특발성이며, 드물게 심근 섬유화·침습성 질환·심근염·아밀로이드증 등이 원인이 될 수 있습니다.',
  },
};

/** 고양이 보고서 첫머리 인용구 (위케어 고양이 심장검진 보고서 문구) */
const CAT_EPIGRAPH = {
  source: 'Charles Dickens (찰스 디킨스)',
  en: '“What greater gift than the love of a cat.”',
  ko: '“고양이의 사랑보다 더 큰 선물이 있을까.”',
};

/** 고양이 HCM 일반적인 예후 참고 카드 (선택 · 기본 켜짐) */
const HCM_PROGNOSIS = {
  title: 'HCM의 일반적인 예후',
  intro: '비대성 심근증은 심장 근육이 두꺼워지면서 심장이 충분히 이완하고 혈액을 받아들이는 데 어려움이 생기는 질환입니다. 다만 HCM으로 진단받았다고 해서 곧바로 수명이 짧아지는 것은 아닙니다. 오랫동안 증상 없이 생활하는 아이도 있고, 심부전이나 혈전 등의 합병증이 발생하면서 상태가 빠르게 나빠지는 아이도 있습니다.',
  sections: [
    { title: '1. 증상이 없는 단계에서는 수년 이상 안정적으로 지낼 수 있습니다.', body: [
      '아직 폐수종·흉수·혈전색전증이 발생하지 않은 고양이 1,008마리를 분석한 연구에서는, 진단 후 전체 사망 원인을 포함한 중앙생존기간이 약 5.1년으로 보고되었습니다.',
      '이 숫자는 “우리 아이에게 5년이 남았다”는 의미가 아닙니다. 다양한 나이와 심장 상태를 가진 고양이를 모아 분석한 통계이며, 일부는 훨씬 오래 생존하고 정상적인 수명을 누리기도 합니다.',
      '특히 좌심방이 크게 늘어나지 않았고 심장 기능이 유지되는 경우에는 비교적 안정적인 경과를 기대할 수 있습니다.',
    ] },
    { title: '2. 심부전이나 혈전이 발생하면 예후가 달라집니다.', body: [
      '심장병이 진행하면 폐에 물이 차는 폐수종이나 가슴 안에 물이 고이는 흉수가 발생할 수 있습니다. 또한 심장 안에서 만들어진 혈전이 혈관을 막으면 갑작스러운 통증과 다리 마비가 나타날 수 있습니다.',
      '과거 연구에서 심부전이 발생한 HCM 고양이의 중앙생존기간은 연구에 따라 약 3개월에서 1년 6개월로 보고되었습니다. 다만 이는 서로 다른 연구의 결과이며, 모든 아이가 이 기간 안에 사망한다는 뜻은 아닙니다. 치료 후 안정적으로 지내는 경우도 있고, 치료에도 상태가 빠르게 악화되는 경우도 있습니다.',
    ] },
    { title: '3. 수명을 판단할 때는 심장 근육 두께만 보지 않습니다.', body: [
      '예후를 판단할 때에는 다음 내용을 함께 확인합니다: 좌심방이 얼마나 커져 있는지 · 심장이 혈액을 받아들이고 내보내는 기능이 얼마나 유지되는지 · 심장 안에 혈액 정체나 혈전이 있는지 · 폐수종·흉수·혈전이 발생한 적이 있는지 · 재검사에서 심장 상태가 얼마나 빠르게 변하는지.',
      '따라서 같은 HCM 진단을 받았더라도 아이마다 예상 경과는 상당히 다를 수 있습니다.',
    ] },
    { title: '4. 연구 결과와 검사로도 예측하기 어려운 부분이 있습니다.', body: [
      '현재의 검사만으로 정확한 남은 수명이나 합병증 발생 시점을 알 수는 없습니다. 연구에는 나이, 중증도, 치료 방법이 서로 다른 고양이가 포함되어 있습니다.',
      '치료와 관리의 목표는 현재 상태에 맞게 심장의 부담과 합병증 위험을 줄이고, 편안하게 생활하는 시간을 최대한 유지하는 것입니다. 아이의 예후는 한 번의 검사 결과로 확정하기보다, 정기적인 검사와 실제 생활 상태를 함께 보면서 판단하겠습니다.',
    ] },
  ],
  table: {
    title: '고양이 그룹별 평균 B1 지속 기간',
    head: ['고양이 그룹', '평균 B1 지속 기간', '비고'],
    rows: [
      ['전체 HCM 고양이 (일반)', '약 3–4년', 'Murphy et al., 2017'],
      ['좌심실 벽 두께 6 mm 초과, LA 정상 고양이', '2–5년', 'Payne et al., 2015'],
      ['매우 경미한 비대 (5.5–6.0 mm)', '5년 이상 가능', ''],
      ['고위험군 (벽 두께 > 8 mm / MYBPC3 변이)', '1–2년 내 B2 진행 많음', ''],
    ],
  },
  footer: '수명은 심장벽 두께 하나만으로 정해지지 않습니다. 좌심방 크기 · 심장 기능 · 혈류/혈전 · 증상 · 재검에서의 변화 속도를 함께 봅니다.',
};

const STAGE_LIST = [
  { key: 'A', label: 'ACVIM A · 소인/위험군' },
  { key: 'B1', label: 'ACVIM B1 · 심잡음만' },
  { key: 'B2', label: 'ACVIM B2 · 심비대' },
  { key: 'C', label: 'ACVIM C · 울혈성 심부전 경험' },
  { key: 'D', label: 'ACVIM D · 난치성 심부전' },
  { key: 'HCM', label: 'HCM · 비대성 심근증' },
];

const STAGE_GUIDE = {
  A: {
    label: 'ACVIM A', title: '심장병 위험군(소인) — 아직 심잡음·구조 변화 없음', recheck: '6~12개월',
    bullets: [
      '{name} 아이는 현재 심잡음이나 심장 크기 변화가 확인되지 않는 단계(ACVIM A · 위험군/소인)입니다.',
      '아직 심장 구조의 변화가 확인되지 않아 심장약은 일반적으로 필요하지 않습니다. 정기적인 청진과 건강검진으로 변화를 지켜봅니다.',
      '6~12개월 간격의 정기 진찰(청진)을 권장하며, 심잡음이나 활동량·호흡의 변화가 보이면 더 일찍 심장초음파를 시행합니다.',
      '적정 체중 유지, 정기 예방접종과 심장사상충 예방, 구강 관리를 꾸준히 해 주세요.',
    ],
    questions: [
      { q: '지금 심장약을 먹이지 않아도 괜찮나요?', a: [
        '아직 심잡음이나 심장 구조의 변화가 없어 심장약이 필요한 단계는 아닙니다. 이 단계에서는 약을 먼저 시작하기보다 정기적인 청진과 검진으로 변화를 조기에 확인하는 것이 중요합니다.',
        '추후 심잡음이나 심장 크기 변화가 생기면 그 시점에 맞춰 약물 치료 필요성을 다시 평가합니다.',
      ] },
      { q: '집에서는 어떤 변화를 살펴봐야 하나요?', a: [
        '평소 아이의 호흡 양상을 알아두시면 도움이 됩니다. 잠들었을 때 가슴이 오르내리는 횟수를 1분 동안 세거나, 30초 동안 센 횟수에 2를 곱해 기록해 주세요. 운동 직후, 더워서 헐떡일 때, 꿈을 꾸며 몸을 움직일 때의 측정은 피해 주세요.',
        '기침이 잦아지거나 활동량이 줄고 쉽게 지치는 경우에는 병원에 알려 주세요. 숨쉬기 힘들어하거나 갑자기 쓰러지는 경우에는 예정된 검사일을 기다리지 말고 바로 진료받아 주세요.',
      ] },
      { q: '재검은 언제 필요한가요?', a: [
        '6~12개월 간격의 정기 청진·검진을 권장합니다. 심잡음이나 호흡 관련 증상이 새로 생기면 예정된 검사일을 기다리지 말고 내원해 주세요.',
      ] },
    ],
  },
  B1: {
    label: 'ACVIM B1', title: '심잡음은 있으나 심장 크기는 아직 정상 범위', recheck: '3~6개월',
    bullets: [
      '{name} 아이는 현재 ACVIM B1 단계의 이첨판 폐쇄부전(MMVD)으로 평가됩니다. 심잡음은 있지만 아직 심장이 커진 증거(심비대)는 없습니다.',
      '{measurements}', '{valveNote}',
      '현재는 심부전 증상이 없고 약물치료가 필요한 정도의 심장 확장도 나타나지 않은 단계입니다. 지금은 예방적 심장약을 시작하기보다, 변화가 생기는지 정기적으로 확인하는 것이 중요합니다.',
      '3~6개월 간격으로 심장초음파와 흉부 X-ray(VHS) 재검을 권장합니다. 강아지의 경우 B1에서 B2로 진행되는 데 평균적으로 2~3년이 걸리는 것으로 알려져 있습니다.',
    ],
    questions: [
      { q: '지금 심장약을 먹이지 않아도 괜찮나요?', a: [
        '다른 치료 사유가 없다면, 일반적으로 B1 단계에서는 심장약을 미리 시작하지 않습니다. 이 단계에서 예방적으로 심장약을 투여하는 것이 질병의 진행을 늦춘다는 효과가 충분히 입증되어 있지 않기 때문입니다.',
        '약을 먹이지 않고 지켜본다는 것은 치료를 놓치는 것이 아니라, 현재 단계에 맞춰 정기적으로 상태를 확인하고 필요한 시점에 치료를 시작한다는 의미입니다. 추후 심장 크기나 다른 검사 지표에 변화가 생기면 약물치료 필요성을 다시 평가하게 됩니다.',
      ] },
      { q: '집에서는 어떤 변화를 살펴봐야 하나요?', a: [
        '아이가 편안하게 잠들었을 때의 호흡 양상을 평소에 알아두시면 도움이 됩니다. 가슴이 올라갔다 내려오는 것을 한 번으로 세어 1분 동안 관찰하거나, 30초간 센 횟수에 2를 곱해 기록해 주세요. 운동 직후나 더워서 헐떡일 때, 꿈을 꾸며 몸을 움직일 때는 측정을 피해주세요.',
        '한 번의 수치보다는 평소와 비교한 변화가 중요합니다. 잠잘 때 호흡이 지속적으로 빨라지거나, 산책 중 쉽게 지치고 기침이 반복되는 경우에는 병원에 알려주세요. 기침이 생겼다고 반드시 심장병이 악화된 것은 아니므로, 호흡기 질환 등 다른 원인도 함께 확인해야 합니다. 숨쉬기 힘들어하거나 갑자기 쓰러지는 경우에는 예정된 검사일까지 기다리지 말고 바로 진료받아 주세요.',
      ] },
      { q: '재검은 언제 필요한가요?', a: [
        '안정적인 B1 단계에서는 일반적으로 3~6개월 간격으로 심장 재검을 진행하며, 판막 변화와 다른 검사 결과에 따라 더 짧은 간격으로 확인할 수 있습니다. 재검에서는 심장 크기가 유지되는지, 역류나 다른 지표에 변화가 있는지를 비교합니다.',
        'B1 단계라고 해서 반드시 빠르게 악화되는 것은 아니며, 오랫동안 안정적으로 지내는 아이들도 있습니다. 평소처럼 생활하면서 정기적인 검사를 통해 변화를 확인해 주시면 됩니다.',
      ] },
    ],
  },
  B2: {
    label: 'ACVIM B2', title: '심잡음과 심비대가 확인된 단계 — 내복약 시작', recheck: '3개월',
    bullets: [
      '{name} 아이는 현재 ACVIM B2 단계의 이첨판 폐쇄부전(MMVD)으로 평가됩니다. 심잡음과 함께 심장 크기 증가 기준을 충족한 단계이며, 아직 심부전 증상은 없습니다.',
      '병기 평가는 청진, 심장초음파, 흉부 영상과 임상 병력을 함께 고려합니다.',
      '{measurements}', '{valveNote}',
      '이 단계부터는 내복약(피모벤단 등) 투여를 시작하는 단계입니다. 심장이 커진 상태에서 약을 일찍 시작하면 심부전으로 진행되는 것을 늦출 수 있다는 연구 결과가 있습니다.',
      '약물 복용 이유를 이해하고 꾸준히 먹이는 것이 가장 중요합니다. 증상이 없어 보여도 임의로 중단하지 마세요.',
      '다음 심초음파는 {recheck} 뒤로 안내드립니다.',
    ],
    questions: [
      { q: '지금은 증상이 없는데 왜 약을 먹여야 하나요?', a: [
        'B2는 심잡음 3/6 이상과 함께 심장 크기 증가{sizeCriteria}가 확인된 단계입니다. 이 단계에서 피모벤단 같은 심장약을 시작하면 심장 크기의 추가 확장과 심부전 증상 발현을 늦추는 데 도움이 된다는 근거가 충분합니다.',
        '증상이 없을 때 시작하는 것이 가장 효과적입니다. 처방된 약은 꾸준히, 정해진 시간에 먹여 주세요. 구토·식욕 저하 같은 부작용이 보이면 임의로 중단하지 말고 병원에 알려 주세요.',
      ] },
      { q: '집에서는 어떤 변화를 살펴봐야 하나요?', a: [
        '아이가 편안하게 잠들었을 때의 호흡 양상을 평소에 알아두시면 도움이 됩니다. 가슴이 올라갔다 내려오는 것을 한 번으로 세어 1분 동안 관찰하거나, 30초간 센 횟수에 2를 곱해 기록해 주세요. 운동 직후나 더워서 헐떡일 때, 꿈을 꾸며 몸을 움직일 때는 측정을 피해주세요.',
        '잠잘 때 호흡수가 평소보다 지속적으로 빨라지거나(1분에 30회 초과), 기침·헐떡임·기력 저하·실신이 나타나면 예정된 검사일까지 기다리지 말고 병원에 알려 주세요.',
      ] },
      { q: '재검은 언제 필요한가요?', a: [
        '다음 심초음파는 {recheck} 뒤로 안내드립니다. 재검에서는 심장 크기{scoreFollowUp}, 약물 반응을 확인합니다.',
        '검사 결과가 악화되었거나 {riskScore}에 해당하면 더 짧은 간격으로 경과를 볼 수 있습니다.',
      ] },
    ],
  },
  C: {
    label: 'ACVIM C', title: '울혈성 심부전(폐수종 등)을 경험한 단계 — 다제 치료', recheck: '1~2개월',
    bullets: [
      '{name} 아이는 현재 ACVIM C 단계입니다. 과거 또는 현재 폐수종 같은 울혈성 심부전 증상을 경험한 상태로, 이뇨제를 포함한 다제 심부전 치료가 필요한 단계입니다.',
      '이 단계부터는 심장약과 이뇨제를 함께 쓰며, 처방된 약을 정해진 시간에 빠짐없이 먹이는 것이 가장 중요합니다. 이뇨제는 보호자가 임의로 줄이거나 끊지 마세요.',
      '1~2개월 간격으로 재진을 권장하며, 상태에 따라 더 짧은 간격으로 확인합니다.',
      '수면호흡수(SRR)를 매일 기록하고, 호흡수 상승·기침·기력 저하·실신 같은 악화 신호가 보이면 즉시 내원해 주세요.',
      '{measurements}', '{valveNote}',
    ],
    questions: [
      { q: '여러 약을 꼭 다 먹여야 하나요?', a: [
        'C 단계는 폐수종 같은 울혈성 심부전이 나타난 단계로, 강심제(피모벤단)와 이뇨제, 필요에 따라 다른 심장약을 함께 사용하는 다제 심부전 치료가 필요합니다. 각 약은 서로 다른 역할을 하므로 하나라도 빠지면 증상이 다시 악화될 수 있습니다.',
        '특히 이뇨제는 보호자가 임의로 용량을 줄이거나 끊으면 폐수종이 재발할 수 있습니다. 약물과 관련한 변화(식욕·기력·소변량 등)는 병원과 상의해 조절합니다.',
      ] },
      { q: '집에서는 어떤 변화를 살펴봐야 하나요?', a: [
        '잠잘 때 호흡수를 매일 같은 상황에서 측정해 기록해 주세요. 잠든 지 5분 뒤 30초 동안 숨 쉬는 횟수를 세어 두 배로 계산하거나 1분 동안 세면 됩니다. 운동 직후, 더워서 헐떡일 때, 꿈을 꾸며 몸을 움직일 때는 측정을 피해 주세요.',
        '수면호흡수가 평소보다 5회 이상 늘거나 1분에 30회를 넘으면 병원에 연락해 주세요. 입을 벌리고 헐떡이는 호흡, 가만히 있어도 숨이 참, 기력 저하, 기침 증가, 실신, 배가 불러오는 복수 같은 증상이 나타나면 즉시 내원해 주세요.',
      ] },
      { q: '재검은 언제 필요한가요?', a: [
        '1~2개월 간격으로 재진을 권장하며, 약물 조절이나 상태 변화에 따라 더 자주 확인할 수 있습니다. 재검에서는 폐수종 재발 여부와 심장 크기, 신장·전해질 상태를 함께 확인합니다.',
      ] },
    ],
  },
  D: {
    label: 'ACVIM D', title: '난치성(말기) 심부전 — 고용량·복합 약물 조절 단계', recheck: '수일~수주 (밀착 추적)',
    bullets: [
      '{name} 아이는 현재 ACVIM D 단계입니다. 고용량·복합 약물 조절에도 폐수종이 반복되는 난치성 심부전 단계이며, 말기 관리가 필요한 상태입니다.',
      '짧은 간격으로 밀착 추적하며, 약물 용량과 조합을 지속적으로 조절합니다.',
      '응급 상황(호흡 곤란·헐떡임·실신·복수 등)이 발생하면 지체 없이 내원해 주세요.',
      '{measurements}', '{valveNote}',
    ],
    questions: [
      { q: '약을 더 추가하거나 용량을 늘려야 하나요?', a: [
        'D 단계는 표준 치료(강심제·이뇨제 등)에 잘 반응하지 않아 폐수종이 반복되는 단계입니다. 고용량·복합 약물 요법으로 증상을 조절하며, 상태에 따라 추가 약물이나 용량 조절이 필요합니다.',
        '약물 조절은 보호자가 임의로 하지 말고, 식욕·기력·호흡수 변화를 병원과 자주 공유해 주세요.',
      ] },
      { q: '집에서는 어떤 변화를 살펴봐야 하나요?', a: [
        '수면호흡수를 매일 측정해 기록하고, 평소보다 5회 이상 늘거나 1분에 30회를 넘으면 바로 병원에 연락해 주세요. 잠을 못 자고 앉아 있으려 하거나 입을 벌리고 헐떡이는 호흡, 기력이 크게 떨어지는 경우, 실신, 복수가 불어나는 경우는 응급 상황입니다.',
        '예정된 재진 간격과 상관없이 응급 신호가 보이면 지체 없이 내원해 주세요.',
      ] },
      { q: '재검은 언제 필요한가요?', a: [
        '상태에 따라 짧은 간격(수일~수주)으로 밀착 추적합니다. 퇴원 후 약물 조절 시기, 폐수종 재발 여부에 따라 담당 수의사가 다음 재진 날짜를 정합니다.',
      ] },
    ],
  },
  HCM: {
    label: 'HCM', title: '비대성 심근증 — 벽두께·좌심방·이완을 보는 단계', recheck: '6개월',
    bullets: [
      '{name} 아이는 비대성 심근증(HCM)으로 관리 중입니다. 심실 벽이 두꺼워지는 질환으로, ACVIM MMVD 병기 대신 HCM 기준으로 평가합니다.',
      'HCM은 좌심방 확장{laLabel}, 수축력, 이완 기능과 폐수종 여부로 평가하며, 벽 두께와 유출로 폐쇄는 심초음파 판독지와 함께 설명드립니다.',
      '{measurements}', '{valveNote}',
      '6개월 간격으로 재검을 권장하며, 상태에 따라 더 자주 확인합니다.',
    ],
    questions: [
      { q: '지금 심장약을 먹이지 않아도 괜찮나요?', a: [
        'HCM에서는 좌심방 확장과 이완 기능, 폐수종 위험도에 따라 약물 사용 여부를 정합니다. 현재 측정값과 판독 소견을 바탕으로 담당 수의사가 약물 필요성을 판단합니다.',
        '약을 먹이고 있거나 새로 처방받았다면 임의로 중단하지 말고 병원에 알려 주세요.',
      ] },
      { q: '집에서는 어떤 변화를 살펴봐야 하나요?', a: [
        '잠잘 때 호흡수를 평소처럼 알아두고, 갑자기 빠른 호흡·호흡 곤란·기력 저하·갑자기 다리를 쓰지 못하는 증상(혈전)이 보이면 즉시 내원해 주세요.',
      ] },
      { q: '재검은 언제 필요한가요?', a: [
        '6개월 간격의 심장초음파 재검을 권장하며, 상태 변화에 따라 더 짧은 간격으로 확인할 수 있습니다.',
      ] },
    ],
  },
};

/** 고양이 심근병증(HCM·DCM·RCM) 단계별 안내 멘트 · Q&A — {diseaseShort} {diseaseLabel} {diseaseIntro} {wallMax} {wallGrade} 토큰 사용 */
const CAT_STAGE_GUIDE = {
  A: {
    label: '{diseaseShort} A', title: '{diseaseLabel} 위험군(소인)', recheck: '6~12개월',
    bullets: [
      '{diseaseIntro}',
      '{name} 아이는 현재 위험군(소인) 단계입니다.',
      '{measurements}',
      '현재는 심장약이 필요한 단계는 아닙니다. 정기적인 청진과 심장 검사로 변화를 지켜봅니다.',
      '6~12개월 간격의 정기 검진을 권장하며, 품종·가족력상 위험이 있으면 수의사와 상담해 간격을 정합니다.',
      '고양이는 증상을 잘 드러내지 않으므로, 잠잘 때의 호흡수와 평소 활동량을 꾸준히 관찰해 주세요.',
    ],
    questions: [
      { q: '지금 심장약을 먹이지 않아도 괜찮나요?', a: [
        '위험군 단계에서는 일반적으로 심장약이 필요하지 않습니다. 정기적인 청진과 심장초음파로 변화를 조기에 확인하는 것이 중요합니다.',
        '추후 심근 비대나 좌심방 확장이 생기면 그 시점에 맞춰 약물 치료 필요성을 다시 평가합니다.',
      ] },
      { q: '집에서는 어떤 변화를 살펴봐야 하나요?', a: [
        '잠잘 때의 호흡수를 평소처럼 알아두세요. 30초 동안 숨 쉬는 횟수를 세어 두 배로 계산하거나 1분 동안 세면 됩니다. 분당 30회를 넘는 상태가 반복되거나 평소보다 지속적으로 증가하면 병원에 연락해 주세요.',
        '입을 벌리고 숨 쉬거나(개구호흡) 호흡이 힘들어 보일 때, 갑자기 뒷다리를 못 쓰거나 심한 통증을 보일 때는 즉시 진료가 필요합니다. 고양이는 증상을 잘 드러내지 않으므로 숨는 행동·활동량·식욕 변화도 함께 살펴 주세요.',
      ] },
      { q: '재검은 언제 필요한가요?', a: [
        '6~12개월 간격의 정기 청진·심장 검사를 권장합니다. 품종이나 가족력상 위험이 있거나 변화가 보이면 더 일찍 심장초음파를 시행합니다.',
      ] },
    ],
  },
  B1: {
    label: '{diseaseShort} B1', title: '{diseaseLabel} B1{laB1}', recheck: '3~6개월',
    bullets: [
      '{diseaseIntro}',
      '{name} 아이는 현재 {diseaseLabel} B1 단계입니다. 심근 변화 소견이 있으나 아직 심부전 증상은 없습니다.',
      '{measurements}',
      '현재는 약물치료가 필요한 정도의 심장 확장이나 울혈이 없는 단계입니다. 일반적으로 예방적 심장약은 투여하지 않으며, 아이의 위험도에 따라 개별적으로 평가합니다.',
      '3~6개월 간격으로 심장초음파와 흉부 X-ray 재검을 권장합니다.',
    ],
    questions: [
      { q: '지금 심장약을 먹이지 않아도 괜찮나요?', a: [
        '다른 치료 사유가 없다면, 일반적으로 B1 단계에서는 심장약을 바로 시작하지 않습니다. 이 단계에서 약물 치료가 진행을 늦춘다는 근거가 충분하지 않기 때문입니다. 다만 심벽 두께가 두껍거나(> 8 mm) 위험도가 높은 경우에는 항혈전제 등 약물을 고려할 수 있어, 담당 수의사가 개별적으로 평가합니다.',
        '약을 먹이지 않고 지켜본다는 것은 현재 단계에 맞춰 정기적으로 상태를 확인하고, 필요한 시점에 치료를 시작한다는 의미입니다.',
      ] },
      { q: '집에서는 어떤 변화를 살펴봐야 하나요?', a: [
        '잠잘 때의 호흡수를 평소처럼 알아두세요. 30초 동안 숨 쉬는 횟수를 세어 두 배로 계산하거나 1분 동안 세면 됩니다. 분당 30회를 넘는 상태가 반복되거나 평소보다 지속적으로 증가하면 병원에 연락해 주세요.',
        '입을 벌리고 숨 쉬는 모습(개구호흡), 갑자기 뒷다리를 못 쓰거나 심한 통증·발이 차가워짐(동맥혈전색전증), 가만히 있어도 숨이 참이 보이면 즉시 내원해 주세요. 고양이는 증상을 잘 드러내지 않으므로 숨는 행동·활동량·식욕 변화도 함께 살펴 주세요.',
      ] },
      { q: '재검은 언제 필요한가요?', a: [
        '일반적으로 3~6개월 간격으로 심장 재검을 진행합니다. 재검에서는 심근 두께와 좌심방 크기{laLabel}, 심장 기능 변화를 비교합니다.',
        'B1 단계에 머무는 기간은 고양이마다 달라, 몇 년 이상 안정적으로 유지되는 아이도 있고, 심벽이 두껍거나 유전적 소인(MYBPC3 변이 등)이 있으면 1~2년 내 B2로 진행하기도 합니다.',
      ] },
    ],
  },
  B2: {
    label: '{diseaseShort} B2', title: '{diseaseLabel} B2{laB2}', recheck: '3개월',
    bullets: [
      '{diseaseIntro}',
      '{name} 아이는 현재 {diseaseLabel} B2 단계입니다. 심초음파에서 좌심방이 확장된 상태입니다.',
      '{measurements}',
      '좌심방이 커진 B2 단계부터는 내복약(항혈전제 등) 투여를 시작하거나 고려하는 단계입니다. 좌심방 확장은 폐수종과 혈전(동맥혈전색전증) 위험을 높이기 때문입니다.',
      '3개월 간격으로 재검을 권장하며, 폐수종·혈전 예방을 위해 호흡수와 활동 변화를 관찰합니다.',
    ],
    questions: [
      { q: '지금은 증상이 없는데 왜 약을 먹여야 하나요?', a: [
        'B2는 좌심방이 확장된 단계로, 겉으로는 괜찮아 보여도 폐수종이나 혈전(동맥혈전색전증) 위험이 높아진 상태입니다. 이 단계부터는 항혈전제 등 내복약을 시작하거나 고려하며, 좌심방 확장과 혈류 정체가 있는지에 따라 약물을 선택합니다.',
        '고양이는 증상을 잘 드러내지 않기 때문에, 증상이 없을 때 관리하는 것이 중요합니다. 처방된 약은 꾸준히 먹여 주세요.',
      ] },
      { q: '집에서는 어떤 변화를 살펴봐야 하나요?', a: [
        '잠잘 때의 호흡수를 매일 같은 상황에서 측정해 기록해 주세요. 잠든 지 5분 뒤 30초 동안 숨 쉬는 횟수를 세어 두 배로 계산하거나 1분 동안 세면 됩니다. 분당 30회를 넘는 상태가 반복되거나 평소보다 지속적으로 증가하면 병원에 연락해 주세요.',
        '입을 벌리고 숨 쉬는 모습(개구호흡), 갑자기 뒷다리를 못 쓰거나 심한 통증·발이 차가워짐(동맥혈전색전증), 가만히 있어도 숨이 참, 기력 저하가 보이면 예정된 검사일을 기다리지 말고 즉시 내원해 주세요.',
      ] },
      { q: '재검은 언제 필요한가요?', a: [
        'B2 단계에서는 3개월 간격으로 심장초음파 재검을 권장합니다. 재검에서는 좌심방 크기{laLabel}, 심근 두께, 혈류 정체·혈전 여부를 확인합니다.',
        '상태 변화가 빠르거나 약물 조절이 필요하면 더 짧은 간격으로 경과를 볼 수 있습니다.',
      ] },
    ],
  },
  C: {
    label: '{diseaseShort} C', title: '{diseaseLabel} — 폐수종·흉수 등 울혈성 심부전을 경험한 단계', recheck: '1~2개월',
    bullets: [
      '{diseaseIntro}',
      '{name} 아이는 현재 {diseaseLabel} C 단계입니다. 폐수종(폐에 물이 차는 질환)이나 흉수 등 울혈성 심부전을 겪은 상태로, 이뇨제를 포함한 다제 심부전 치료가 필요한 단계입니다.',
      '{measurements}', '{valveNote}',
      '처방된 약은 정해진 시간에 빠짐없이 먹이고, 이뇨제는 보호자가 임의로 줄이거나 끊지 마세요.',
      '1~2개월 간격으로 재진을 권장하며, 수면호흡수(30회/분)를 매일 기록하고 악화 신호가 보이면 즉시 내원해 주세요.',
    ],
    questions: [
      { q: '여러 약을 꼭 다 먹여야 하나요?', a: [
        'C 단계는 폐수종·흉수 같은 울혈성 심부전이 나타난 단계로, 이뇨제와 심장약 등 다제 심부전 치료가 필요합니다. 각 약은 서로 다른 역할을 하므로 하나라도 빠지면 증상이 다시 악화될 수 있습니다.',
        '특히 이뇨제는 보호자가 임의로 용량을 줄이거나 끊으면 폐수종이 재발할 수 있습니다. 약물과 관련한 변화(식욕·기력·호흡)는 병원과 상의해 조절합니다.',
      ] },
      { q: '집에서는 어떤 변화를 살펴봐야 하나요?', a: [
        '잠잘 때 호흡수를 매일 같은 상황에서 측정해 기록해 주세요. 잠든 지 5분 뒤 30초 동안 숨 쉬는 횟수를 세어 두 배로 계산하거나 1분 동안 세면 됩니다. 분당 30회를 넘는 상태가 반복되거나 평소보다 지속적으로 증가하면 병원에 연락해 주세요.',
        '입을 벌리고 숨 쉬는 모습(개구호흡), 가만히 있어도 숨이 참, 갑자기 뒷다리를 못 쓰거나 심한 통증·발이 차가워짐(동맥혈전색전증), 기력 저하가 보이면 즉시 내원해 주세요.',
      ] },
      { q: '재검은 언제 필요한가요?', a: [
        '1~2개월 간격으로 재진을 권장하며, 약물 조절이나 상태 변화에 따라 더 자주 확인할 수 있습니다. 재검에서는 폐수종·흉수 재발 여부와 좌심방·심근 상태, 신장·전해질을 함께 확인합니다.',
      ] },
    ],
  },
  D: {
    label: '{diseaseShort} D', title: '{diseaseLabel} — 난치성(말기) 심부전', recheck: '수일~수주 (밀착 추적)',
    bullets: [
      '{diseaseIntro}',
      '{name} 아이는 현재 {diseaseLabel} D 단계입니다. 약을 처방해도 폐수종이나 흉수가 자주 재발하는 난치성 심부전 단계로, 말기 관리가 필요한 상태입니다.',
      '짧은 간격으로 밀착 추적하며, 약물 용량과 조합을 지속적으로 조절합니다.',
      '응급 상황(개구호흡·호흡 곤란·실신·갑자기 뒷다리를 못 씀·복수/흉수 등)이 발생하면 지체 없이 내원해 주세요.',
      '{measurements}', '{valveNote}',
    ],
    questions: [
      { q: '약을 더 추가하거나 용량을 늘려야 하나요?', a: [
        'D 단계는 약을 처방해도 폐수종·흉수가 자주 재발하는 단계로, 고용량·복합 약물 요법으로 증상을 조절하며 상태에 따라 추가 약물이나 용량 조절이 필요합니다.',
        '약물 조절은 보호자가 임의로 하지 말고, 호흡수·식욕·기력 변화를 병원과 자주 공유해 주세요.',
      ] },
      { q: '집에서는 어떤 변화를 살펴봐야 하나요?', a: [
        '수면호흡수를 매일 측정해 기록하고, 분당 30회를 넘는 상태가 반복되거나 평소보다 지속적으로 증가하면 바로 병원에 연락해 주세요. 입을 벌리고 숨 쉬는 모습(개구호흡), 잠을 못 자고 앉아 있으려 함, 갑자기 뒷다리를 못 쓰거나 심한 통증·발이 차가워짐(동맥혈전색전증), 복수·흉수가 불어나는 경우는 응급 상황입니다.',
        '예정된 재진 간격과 상관없이 응급 신호가 보이면 지체 없이 내원해 주세요.',
      ] },
      { q: '재검은 언제 필요한가요?', a: [
        '상태에 따라 짧은 간격(수일~수주)으로 밀착 추적합니다. 폐수종·흉수 재발 여부와 약물 조절 시기에 따라 담당 수의사가 다음 재진 날짜를 정합니다.',
      ] },
    ],
  },
};

/** 심벽 두께 판정 — 고양이 HCM: ≥ 6.0 mm 비대 의심, > 8.0 mm 고위험군, 5.5~6.0 경계 */
function wallGradeOf(max) {
  const w = Number(max);
  if (!Number.isFinite(w) || w <= 0) return { key: '', label: '', text: '' };
  if (w > 8.0) return { key: 'high', label: '고위험군', text: '> 8.0 mm 고위험군' };
  if (w >= 6.0) return { key: 'suspect', label: '비대 의심', text: '≥ 6.0 mm 비대 의심' };
  if (w >= 5.5) return { key: 'border', label: '경계', text: '5.5~6.0 mm 경계' };
  return { key: 'normal', label: '정상 범위', text: '< 6.0 mm 정상 범위' };
}

/**
 * 고양이 심근병증 자동 병기.
 * HCM: 좌심방 확장(LA/Ao ≥ 1.6) → B2 · 심근 비대(≥ 6.0 mm)에 LA 정상 → B1 · 둘 다 없으면 A
 * DCM/RCM: 좌심방 확장(≥ 1.6) → B2 · 구조/기능 변화 있으면 B1
 * 임상 증상(폐수종·흉수 등) → C, 표준 치료 불응 → D
 */
function catStageOf(m = {}) {
  const disease = ['HCM', 'DCM', 'RCM'].includes(m.disease) ? m.disease : 'HCM';
  if (m.clinicalSigns) return m.refractory ? 'D' : 'C';
  const wall = Number(m.wallMax) || 0;
  const laAo = Number(m.laAo) || 0;
  if (laAo >= 1.6) return 'B2';
  if (disease === 'HCM') {
    if (wall > 0 && wall >= 6.0) return 'B1';
    if (laAo > 1.5) return 'B1'; // 1.5~1.6 경계
    if (wall > 0 || laAo > 0) return 'A';
    return '-';
  }
  if (wall > 0 || laAo > 0 || (Number(m.fs) || 0) > 0) return 'B1';
  return '-';
}

/** 현재 모델에 맞는 단계 템플릿 정보(라벨·재검 주기) — 고양이 심근병증이면 CAT_STAGE_GUIDE */
function guideTemplateInfo(stage, model) {
  const ctx = model && model.patient ? guidanceContext(model) : (model || {});
  const useCat = Boolean(ctx.feline && ctx.diseaseCode && ctx.diseaseCode !== 'MMVD');
  const tpl = (useCat ? CAT_STAGE_GUIDE : STAGE_GUIDE)[stage] || null;
  if (!tpl) return null;
  return { label: applyGuideTokens(tpl.label, ctx), recheck: stage === ctx.stage && ctx.recheck || tpl.recheck, useCat };
}

/** 보고서 모델에서 단계별 안내 토큰에 넣을 값 묶음 */
function guidanceContext(model) {
  const latest = model && model.latest ? model.latest : null;
  const av = (latest && latest.assess && latest.assess.values) || {};
  const p = (model && model.patient) || {};
  const stage = model && model.stage ? model.stage : '-';
  const diseaseCode = (model && model.disease) || 'MMVD';
  const cm = model && model.isCM && CM_DISEASES[diseaseCode] ? CM_DISEASES[diseaseCode] : null;
  const def = (p.species === 'cat' && cm ? CAT_STAGE_GUIDE : STAGE_GUIDE)[stage] || null;
  const mr = latest && latest.mrGrade ? latest.mrGrade : '';
  const tr = Boolean(latest && latest.trPresent);
  let valves = '';
  if (mr && tr) valves = '이첨판(승모판)·삼첨판 역류';
  else if (mr) valves = '이첨판(승모판) 역류';
  else if (tr) valves = '삼첨판 역류';
  const f2 = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? '' : Number(v).toFixed(2));
  const f1 = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? '' : String(Number(Number(v).toFixed(1))));
  const f0 = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? '' : Number(v).toFixed(0));
  const wg = latest && latest.wallMax ? wallGradeOf(latest.wallMax) : null;
  return {
    name: p.name || '',
    species: p.speciesLabel || '',
    feline: p.species === 'cat',
    diseaseCode: cm ? diseaseCode : 'MMVD',
    diseaseShort: cm ? cm.short : 'MMVD',
    disease: cm ? cm.short : 'MMVD',
    diseaseLabel: cm ? cm.name : '이첨판 폐쇄부전(MMVD)',
    diseaseIntro: cm ? cm.intro : '',
    stage,
    stageLabel: def ? def.label : stage,
    la: av.la ? f1(av.la) : '',
    ao: av.ao ? f1(av.ao) : '',
    lvidd: av.lvidd ? f1(av.lvidd) : '',
    laAo: latest && latest.laAo ? f2(latest.laAo) : '',
    lviddn: latest && latest.lviddn ? f2(latest.lviddn) : '',
    fs: latest && latest.fs ? f0(latest.fs) : '',
    e: latest && latest.e ? f2(latest.e) : '',
    murmur: latest && latest.murmurGrade ? `${latest.murmurGrade}/6` : '',
    valves,
    walls: latest && latest.walls && latest.walls.length ? latest.walls.map((w) => String(Number(w))).join(' · ') : '',
    wallMax: latest && latest.wallMax ? f1(latest.wallMax) : '',
    wallGrade: wg && wg.text ? wg.text : '',
    srr: p.species === 'cat' ? '30' : '35',
    weight: latest && latest.weight ? f2(latest.weight) : (p.weight ? f2(p.weight) : ''),
    // B2 재검 문구는 종합 소견의 기존 날짜 계산과 같은 간격을 사용한다.
    recheck: stage === 'B2' && model?.meta?.months ? `${model.meta.months}개월` : (def ? def.recheck : ''),
    nextDue: model && model.meta && model.meta.nextDue ? fmtDate(model.meta.nextDue) : '',
    date: latest && latest.date ? fmtDate(latest.date) : '',
    trpg: latest && latest.trpg ? String(Math.round(latest.trpg)) : '',
  };
}

/** 문구 안의 {토큰}을 지금 값으로 바꾼다. 값이 없으면 '—' */
function applyGuideTokens(text, ctx, fallback = '—') {
  return String(text === null || text === undefined ? '' : text).replace(/\{([A-Za-z0-9_]+)\}/g, (_, key) => {
    const v = ctx && ctx[key] !== null && ctx[key] !== undefined ? String(ctx[key]) : '';
    return v !== '' ? v : fallback;
  });
}

/**
 * 병기 기본 안내 멘트 — 모델(또는 guidanceContext 결과)의 값으로 토큰을 채워 돌려준다.
 * @returns {{stage:string,label:string,title:string,recheck:string,bullets:string[],qa:{q:string,a:string[]}[]}|null}
 */
function defaultGuide(stage, modelOrCtx) {
  const ctx = modelOrCtx && modelOrCtx.patient ? guidanceContext(modelOrCtx) : (modelOrCtx || {});
  const useCat = Boolean(ctx.feline && ctx.diseaseCode && ctx.diseaseCode !== 'MMVD');
  const tpl = (useCat ? CAT_STAGE_GUIDE : STAGE_GUIDE)[stage];
  if (!tpl) return null;
  // 수치를 넣은 항목만 단위와 함께 조합한다. 직접 편집한 문구에는 적용하지 않는다.
  const measured = [
    ctx.la && `LA ${ctx.la} mm`,
    ctx.ao && `Ao ${ctx.ao} mm${ctx.laAo ? ` (LA/Ao ${ctx.laAo})` : ''}`,
    ctx.lviddn && `LVIDDn ${ctx.lviddn}`,
    ctx.wallMax && `최대 심벽 두께 ${ctx.wallMax} mm${ctx.wallGrade ? ` (${ctx.wallGrade})` : ''}`,
    ctx.fs && `FS ${ctx.fs}%`,
    ctx.murmur && `심잡음 ${ctx.murmur}`,
  ].filter(Boolean);
  const tokens = {
    ...ctx,
    recheck: stage === ctx.stage && ctx.recheck || tpl.recheck,
    measurements: measured.length ? `이번 검사 수치 · ${measured.join(' · ')}` : '',
    valveNote: ctx.valves ? `이번 검사에서 판막 소견은 ${ctx.valves}입니다.` : '',
    sizeCriteria: ctx.laAo && ctx.lviddn ? '(LA/Ao 1.6 이상, LVIDDn 1.7 이상)' : '',
    laLabel: ctx.laAo ? '(LA/Ao)' : '',
    laB1: ctx.laAo && Number(ctx.laAo) <= 1.5 ? ' — 심근 변화는 있으나 좌심방은 정상 범위 (LA/Ao ≤ 1.5)' : '',
    laB2: ctx.laAo && Number(ctx.laAo) >= 1.6 ? ' — 좌심방 확장 (LA/Ao ≥ 1.6)' : '',
    scoreFollowUp: ctx.laAo && ctx.lviddn && ctx.e ? '와 MINE score 변화' : ' 변화',
    riskScore: ctx.laAo && ctx.lviddn && ctx.e ? 'MINE score 2가 7점 이상인 고위험군' : '고위험군',
  };
  const sub = s => applyGuideTokens(s, tokens, '').trim();
  return {
    stage,
    label: sub(tpl.label),
    title: sub(tpl.title),
    recheck: tokens.recheck,
    bullets: tpl.bullets.map(sub).filter(Boolean),
    qa: tpl.questions.map((x) => ({ q: sub(x.q), a: x.a.map(sub) })),
  };
}

/** heartReportHtml 로 넘어온 guide 를 정리한다 — undefined 면 현재 병기의 기본 멘트, null 이면 생략 */
function hrResolveGuide(guide, model) {
  const cat = Boolean(model && model.patient && model.patient.species === 'cat');
  if (guide === null || guide === false) return null;
  if (guide && typeof guide === 'object') {
    const g = { ...guide };
    if (!g.philosophy) g.philosophy = cat ? CAT_PHILOSOPHY : PHILOSOPHY;
    if (g.prognosis === undefined) g.prognosis = true;
    return g;
  }
  const stage = model && model.stage ? model.stage : '';
  if (!stage || !model || model.empty) return null;
  const d = defaultGuide(stage, model);
  if (d) { d.philosophy = cat ? CAT_PHILOSOPHY : PHILOSOPHY; d.prognosis = true; }
  return d;
}

function hrGuideSectionHtml(guide) {
  const bullets = (guide.bullets || []).filter((b) => String(b || '').trim());
  if (!bullets.length) return '';
  return `<h2 class="sec-title">단계별 안내</h2>
  <p class="sec-sub">${escapeHtml(guide.label || guide.stage || '')} 단계에서 보호자님께 드리는 안내입니다.</p>
  <section class="card guide" data-testid="heart-guide" data-stage="${escapeHtml(guide.stage || '')}">
    <div class="guide-head"><span class="stage-chip chip-blue">${escapeHtml(guide.label || guide.stage || '')}</span><b>${escapeHtml(guide.title || '')}</b></div>
    <ul class="guide-list">${bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>
  </section>`;
}

function hrPhilosophyHtml(guide) {
  const phi = (guide && guide.philosophy) || PHILOSOPHY;
  const quote = phi.quote || PHILOSOPHY.quote;
  const notes = (phi.notes && phi.notes.length ? phi.notes : PHILOSOPHY.notes).filter(Boolean);
  return `<section class="card philosophy" data-testid="heart-philosophy">
    <div class="phi-kicker">심장병 치료의 목적</div>
    <blockquote>${escapeHtml(quote)}</blockquote>
    ${notes.map((n) => `<p>${escapeHtml(n)}</p>`).join('')}
    <div class="phi-sign">— ${escapeHtml(DEFAULT_CLINIC.name)} 심장진료팀</div>
  </section>`;
}

function hrQaSectionHtml(guide) {
  const qa = (guide && guide.qa ? guide.qa : []).filter((x) => x && (String(x.q || '').trim() || (x.a && x.a.length)));
  if (!qa.length) return '';
  const cards = qa.map((item) => `<section class="card qa" data-testid="heart-qa">
      <h3 class="q">Q. ${escapeHtml(item.q || '')}</h3>
      <ul>${(item.a || []).filter((l) => String(l || '').trim()).map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>
    </section>`).join('');
  return `<h2 class="sec-title">자주 묻는 질문</h2>
  <p class="sec-sub">진료실에서 자주 여쭤보시는 질문을 정리했습니다.</p>
  <div class="qa-list">${cards}</div>`;
}

function hrEchoImagesHtml(images, laAo) {
  const list = (images || []).filter((x) => x && x.dataUrl);
  if (!list.length) return '';
  const figs = list.map((img, i) => `<figure class="echo-img" data-testid="heart-echo-image">
      <img src="${escapeHtml(img.dataUrl)}" alt="${escapeHtml(img.caption || `심장초음파 영상 ${i + 1}`)}" />
      ${img.caption ? `<figcaption>${escapeHtml(img.caption)}</figcaption>` : ''}
    </figure>`).join('');
  return `<h2 class="sec-title">심장초음파 · 영상</h2>
  <p class="sec-sub">이번 검사에서 촬영한 영상입니다.${laAo ? ' 좌심방(LA)·대동맥(Ao) 크기와 그 비율(LA/Ao)은 수치 설명과 함께 봐 주세요.' : ''}</p>
  <div class="echo-imgs${list.length === 1 ? ' one' : ''}" data-testid="heart-echo-images">${figs}</div>`;
}

/** 고양이 보고서 첫머리 인용구 카드 */
function hrCatEpigraphHtml() {
  return `<section class="card epigraph" data-testid="heart-cat-quote">
    <div class="epi-src">${escapeHtml(CAT_EPIGRAPH.source)}</div>
    <p class="epi-en">${escapeHtml(CAT_EPIGRAPH.en)}</p>
    <p class="epi-ko">${escapeHtml(CAT_EPIGRAPH.ko)}</p>
  </section>`;
}

/** 고양이 HCM 일반적인 예후 참고 카드 */
function hrPrognosisHtml() {
  const P = HCM_PROGNOSIS;
  const secs = P.sections.map((s) => `<div class="prog-sec"><h3>${escapeHtml(s.title)}</h3>${s.body.map((t) => `<p>${escapeHtml(t)}</p>`).join('')}</div>`).join('');
  const t = P.table;
  const rows = t.rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('');
  return `<h2 class="sec-title">${escapeHtml(P.title)}</h2>
  <section class="card prognosis" data-testid="heart-prognosis">
    <p class="prog-intro">${escapeHtml(P.intro)}</p>
    ${secs}
    <div class="tblwrap"><table class="prog-tbl" data-testid="heart-prognosis-table">
      <thead><tr><th colspan="3">${escapeHtml(t.title)}</th></tr><tr>${t.head.map((h2) => `<th>${escapeHtml(h2)}</th>`).join('')}</tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="prog-foot">${escapeHtml(P.footer)}</p>
  </section>`;
}

// ═══════════════════════════════════════════════════════════════════════════
// 심초음파 화면 글자(OCR) → 계측값 (순수 문자열 파서 — 브라우저·Node 공용)
// Siemens Sequoia 등 초음파 화면 왼쪽 위 노란 글씨
//   "1 AO=11.20 mm" / "2 LA=15.68 mm" / "LA/AO=1.40"
// 를 Tesseract 로 읽은 글자에서 숫자만 뽑는다. 못 찾으면 null — 값을 지어내지 않는다.
// ═══════════════════════════════════════════════════════════════════════════

/** OCR 숫자 토큰 → 숫자 (O→0, l/I→1, S→5, B→8, G→6, Z→2 같은 흔한 글자 혼동 보정) */
function ocrNum(token) {
  if (token === null || token === undefined) return null;
  let s = String(token).trim().replace(/,/g, '.').replace(/\s+/g, '');
  if (!s) return null;
  if (/^[0-9.]+$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  s = s.replace(/[Oo]/g, '0').replace(/[lI|!]/g, '1').replace(/[Ss]/g, '5').replace(/B/g, '8').replace(/G/g, '6').replace(/[Zz]/g, '2').replace(/[·:]/g, '.');
  s = s.replace(/[^0-9.]/g, '');
  if (!s || s === '.' || (s.match(/\./g) || []).length > 1) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 초음파 직경 값 → mm. 단위가 cm 이거나 단위 없이 4.5 미만이면 cm 로 보고 ×10 */
function ocrLengthMm(value, unit, decimals = 1) {
  const n = ocrNum(value);
  if (n === null || n <= 0) return null;
  const u = String(unit || '').toLowerCase().replace(/\s+/g, '');
  let mm;
  if (u === 'cm') mm = n * 10;
  else if (u === 'mm') mm = n;
  else mm = n < 4.5 ? n * 10 : n;
  const f = Math.pow(10, decimals);
  mm = Math.round(mm * f) / f;
  if (mm < 3 || mm > 90) return null;
  return mm;
}

const OCR_NUMTOK = '([0-9OoIlSBGZ|.,·:]+)';

function ocrCleanText(raw) {
  return String(raw || '').replace(/\r/g, '\n').replace(/[ \t]+/g, ' ');
}

function ocrFirstInt(re, text) {
  const m = re.exec(text);
  return m ? m[1] : null;
}

/** 초음파 화면 날짜 — 2026-11-08 / 26/11/08 / 26.11.08 → YYYY-MM-DD */
function parseEchoDate(raw) {
  const text = ocrCleanText(raw);
  let m = text.match(/(?:^|[^0-9])(20\d{2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})(?![0-9])/);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  m = text.match(/(?:^|[^0-9])(\d{2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})(?![0-9])/);
  if (m) {
    const yy = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (yy >= 15 && yy <= 40 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `20${yy}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  return null;
}

/**
 * OCR 글자 → 심초음파 계측값.
 * 찾은 값만 채우고 나머지는 null. LA·Ao 가 있으면 LA/Ao 를 계산하고, OCR 이 읽은
 * LA/Ao 와 눈에 띄게 다르면 laAoMismatch = true 로 알린다.
 */
function parseEchoOverlayText(rawText) {
  const text = ocrCleanText(rawText);
  const out = {
    ao: null, la: null, laAo: null, laAoComputed: null, laAoMismatch: false,
    lvidd: null, lvids: null, lviddn: null, fs: null, ef: null,
    e: null, a: null, ea: null, ePrime: null, eePrime: null,
    trVmax: null, trpg: null, mrVmax: null, date: null, raw: text,
  };
  let work = text;
  let m;

  // 1) LA/Ao 비율 — 먼저 찾아 지운다 (뒤의 LA·AO 직경 검색이 비율에 걸리지 않게)
  const reLAAo = new RegExp('L\\s*A\\s*[/:：]\\s*A\\s*[O0]\\s*[=:：\\-]?\\s*' + OCR_NUMTOK, 'ig');
  m = reLAAo.exec(work);
  if (m) {
    const v = ocrNum(m[1]);
    if (v !== null && v > 0.3 && v < 6) out.laAo = Math.round(v * 100) / 100;
    work = work.replace(reLAAo, ' ');
  }

  // 2) E/A · E/E' 비율 — E·A·E' 보다 먼저 찾아 지운다
  const reEA = new RegExp('E\\s*/\\s*A\\s*[=:]?\\s*' + OCR_NUMTOK, 'ig');
  m = reEA.exec(work);
  if (m) { const v = ocrNum(m[1]); if (v !== null && v > 0 && v < 10) out.ea = v; work = work.replace(reEA, ' '); }
  const reEEp = new RegExp("E\\s*/\\s*E\\s*['′’]?\\s*[=:]?\\s*" + OCR_NUMTOK, 'ig');
  m = reEEp.exec(work);
  if (m) { const v = ocrNum(m[1]); if (v !== null && v > 0 && v < 60) out.eePrime = v; work = work.replace(reEEp, ' '); }

  // 3) LVIDDn · LVIDd · LVIDs (직경, mm)
  const reLviddn = new RegExp('L\\s*V\\s*I\\s*D\\s*[dD]\\s*N\\s*[=:]?\\s*' + OCR_NUMTOK, 'ig');
  m = reLviddn.exec(work);
  if (m) { const v = ocrNum(m[1]); if (v !== null && v > 0.5 && v < 5) out.lviddn = Math.round(v * 100) / 100; work = work.replace(reLviddn, ' '); }
  const reLvidd = new RegExp('L\\s*V\\s*I\\s*D\\s*([dDsS])\\s*[=:]\\s*' + OCR_NUMTOK + '\\s*(m\\s*m|c\\s*m)?', 'ig');
  const lvMatches = [];
  while ((m = reLvidd.exec(work)) !== null) lvMatches.push(m);
  for (const mm of lvMatches) {
    const v = ocrLengthMm(mm[2], (mm[3] || '').replace(/\s+/g, ''));
    if (v === null) continue;
    if (/d/i.test(mm[1])) { if (out.lvidd === null) out.lvidd = v; }
    else if (out.lvids === null) out.lvids = v;
  }
  if (lvMatches.length) work = work.replace(reLvidd, ' ');

  // 4) AO · LA 직경 (mm/cm)
  const reAo = new RegExp('(?:^|[^A-Za-z/])A\\s*[Oo0]\\s*[=:]\\s*' + OCR_NUMTOK + '\\s*(m\\s*m|c\\s*m)?', 'ig');
  m = reAo.exec(work);
  if (m) out.ao = ocrLengthMm(m[1], (m[2] || '').replace(/\s+/g, ''));
  const reLa = new RegExp('(?:^|[^A-Za-z/])L\\s*A\\s*[=:]\\s*' + OCR_NUMTOK + '\\s*(m\\s*m|c\\s*m)?', 'ig');
  m = reLa.exec(work);
  if (m) out.la = ocrLengthMm(m[1], (m[2] || '').replace(/\s+/g, ''));

  // 5) FS · EF (%)
  m = new RegExp('(?:^|[^A-Za-z])F\\s*S\\s*[=:]?\\s*' + OCR_NUMTOK + '\\s*%?', 'i').exec(work);
  if (m) { const v = ocrNum(m[1]); if (v !== null && v >= 5 && v <= 90) out.fs = Math.round(v * 10) / 10; }
  m = new RegExp('(?:^|[^A-Za-z])E\\s*F\\s*[=:]?\\s*' + OCR_NUMTOK + '\\s*%?', 'i').exec(work);
  if (m) { const v = ocrNum(m[1]); if (v !== null && v >= 5 && v <= 95) out.ef = Math.round(v * 10) / 10; }

  // 6) E' · E · A (m/s — E' 와 E 가 cm/s 로 찍혔으면 m/s 로 바꾼다. EMR E/E' = E(m/s) ÷ E'(m/s))
  m = new RegExp("E\\s*['′’]\\s*[=:]?\\s*" + OCR_NUMTOK + '\\s*(c\\s*m\\s*/\\s*s)?', 'i').exec(work);
  if (m) {
    let v = ocrNum(m[1]);
    if (v !== null && m[2]) v = v / 100;
    if (v !== null && v > 0 && v < 30) out.ePrime = Math.round(v * 1000) / 1000;
  }
  m = new RegExp('(?:^|[^A-Za-z])E\\s*[=:]\\s*' + OCR_NUMTOK + '\\s*(m\\s*/\\s*s|c\\s*m\\s*/\\s*s)?', 'i').exec(work);
  if (m) {
    let v = ocrNum(m[1]);
    if (v !== null && m[2] && /cm/i.test(m[2])) v = v / 100;
    if (v !== null && v > 0.05 && v <= 3) out.e = Math.round(v * 100) / 100;
  }
  m = new RegExp('(?:^|[^A-Za-z])A\\s*[=:]\\s*' + OCR_NUMTOK + '\\s*(m\\s*/\\s*s|c\\s*m\\s*/\\s*s)?', 'i').exec(work);
  if (m) {
    let v = ocrNum(m[1]);
    if (v !== null && m[2] && /cm/i.test(m[2])) v = v / 100;
    if (v !== null && v > 0.05 && v <= 3) out.a = Math.round(v * 100) / 100;
  }

  // 7) TR Vmax · TRPG · MR Vmax
  m = new RegExp('T\\s*R\\s*(?:V\\s*max|max)?\\s*[=:]\\s*' + OCR_NUMTOK + '\\s*(m\\s*/\\s*s)?', 'i').exec(work);
  if (m) { const v = ocrNum(m[1]); if (v !== null && v >= 0.5 && v <= 8) out.trVmax = Math.round(v * 100) / 100; }
  m = new RegExp('(?:^|[^A-Za-z])T\\s*R\\s*P\\s*G\\s*[=:]?\\s*' + OCR_NUMTOK + '\\s*(mm\\s*Hg)?', 'i').exec(work);
  if (m) { const v = ocrNum(m[1]); if (v !== null && v >= 5 && v <= 300) out.trpg = Math.round(v * 10) / 10; }
  m = new RegExp('M\\s*R\\s*(?:V\\s*max|max)\\s*[=:]?\\s*' + OCR_NUMTOK + '\\s*(m\\s*/\\s*s)?', 'i').exec(work);
  if (m) { const v = ocrNum(m[1]); if (v !== null && v >= 0.5 && v <= 8) out.mrVmax = Math.round(v * 100) / 100; }

  // 7.5) 심벽 두께 D1·D2·D3 (고양이 HCM 단축면: "1 D=7.42 mm" / "2 D=5.81 mm" / "3 D=8.36 mm")
  const walls = [];
  const reWall = new RegExp('(?:^|[^A-Za-z0-9])([1-9])?\\s*D\\s*[=:]\\s*' + OCR_NUMTOK + '\\s*(m\\s*m|c\\s*m)?', 'ig');
  let wm;
  while ((wm = reWall.exec(work)) !== null) {
    const mm = ocrLengthMm(wm[2], (wm[3] || '').replace(/\s+/g, ''), 2);
    if (mm !== null && walls.length < 4) walls.push(mm);
  }
  out.walls = walls;
  out.wallMax = walls.length ? Math.max(...walls) : null;

  // 8) LA/Ao 계산 · 대조
  if (out.la && out.ao) out.laAoComputed = Math.round((out.la / out.ao) * 100) / 100;
  if (out.laAo !== null && out.laAoComputed !== null && Math.abs(out.laAo - out.laAoComputed) > 0.03) out.laAoMismatch = true;
  if (out.laAo === null && out.laAoComputed !== null) out.laAo = out.laAoComputed;

  // 9) 날짜
  out.date = parseEchoDate(text);
  return out;
}
/** OCR 로 찾은 것을 한 줄로 — "Ao 11.2mm · LA 15.7mm · LA/Ao 1.40" */
function describeOcrResult(parsed) {
  const p = parsed || {};
  const parts = [];
  if (p.ao !== null && p.ao !== undefined) parts.push(`Ao ${Number(p.ao).toFixed(1)}mm`);
  if (p.la !== null && p.la !== undefined) parts.push(`LA ${Number(p.la).toFixed(1)}mm`);
  if (p.laAo !== null && p.laAo !== undefined) parts.push(`LA/Ao ${Number(p.laAo).toFixed(2)}`);
  if (p.lvidd !== null && p.lvidd !== undefined) parts.push(`LVIDd ${Number(p.lvidd).toFixed(1)}mm`);
  if (p.lvids !== null && p.lvids !== undefined) parts.push(`LVIDs ${Number(p.lvids).toFixed(1)}mm`);
  if (p.lviddn !== null && p.lviddn !== undefined) parts.push(`LVIDDn ${Number(p.lviddn).toFixed(2)}`);
  if (p.fs !== null && p.fs !== undefined) parts.push(`FS ${Number(p.fs).toFixed(0)}%`);
  if (p.ef !== null && p.ef !== undefined) parts.push(`EF ${Number(p.ef).toFixed(0)}%`);
  if (p.e !== null && p.e !== undefined) parts.push(`E ${Number(p.e).toFixed(2)}m/s`);
  if (p.a !== null && p.a !== undefined) parts.push(`A ${Number(p.a).toFixed(2)}m/s`);
  if (p.ea !== null && p.ea !== undefined) parts.push(`E/A ${Number(p.ea).toFixed(2)}`);
  if (p.trVmax !== null && p.trVmax !== undefined) parts.push(`TR Vmax ${Number(p.trVmax).toFixed(2)}m/s`);
  if (p.trpg !== null && p.trpg !== undefined) parts.push(`TRPG ${Number(p.trpg).toFixed(0)}mmHg`);
  if (Array.isArray(p.walls) && p.walls.length) parts.push(`심벽 ${p.walls.map((w) => Number(w).toFixed(1)).join('·')}mm`);
  return parts.join(' · ');
}

/** 찾은 OCR 값을 회차 입력칸(state의 visit 문자열 필드)으로 바꾸는 패치. 못 찾은 칸은 건드리지 않는다. */
function ocrVisitPatch(parsed, visit = {}, { weight } = {}) {
  const p = parsed || {};
  const patch = {};
  const notes = [];
  const put = (key, val) => {
    if (val === null || val === undefined || val === '') return;
    patch[key] = String(val);
  };
  put('la', p.la);
  put('ao', p.ao);
  let lvidd = p.lvidd;
  const w = Number(weight || visit.weight);
  if (lvidd === null && p.lviddn !== null && p.lviddn !== undefined && w > 0) {
    lvidd = Math.round(p.lviddn * Math.pow(w, 0.294) * 10 * 100) / 100;
    lvidd = Math.round(lvidd * 10) / 10;
    notes.push('사진의 LVIDDn과 체중으로 LVIDd를 역산해 넣었습니다');
  }
  if (lvidd !== null && lvidd !== undefined) {
    patch.lvidd = String(lvidd);
    if (p.lvids !== null && p.lvids !== undefined) patch.lvids = String(p.lvids);
    else if (p.fs !== null && p.fs !== undefined) {
      const lvids = Math.round(lvidd * (1 - p.fs / 100) * 10) / 10;
      if (lvids > 0) { patch.lvids = String(lvids); notes.push('사진의 FS로 LVIDs를 계산해 넣었습니다'); }
    }
  } else if (p.lvids !== null && p.lvids !== undefined) {
    patch.lvids = String(p.lvids);
  }
  put('e', p.e);
  put('a', p.a);
  put('ePrime', p.ePrime);
  put('trVmax', p.trVmax);
  put('trpg', p.trpg);
  if (p.trVmax !== null && p.trVmax !== undefined) patch.trPresent = true;
  if (Array.isArray(p.walls) && p.walls.length) {
    p.walls.slice(0, 4).forEach((w, i) => { if (w !== null && w !== undefined) patch['wall' + (i + 1)] = String(w); });
    const mx = Math.max(...p.walls.filter((w) => w !== null && w !== undefined));
    const wg = wallGradeOf(mx);
    if (wg && wg.text) notes.push(`심벽 두께 최대 ${Number(mx).toFixed(1)} mm — ${wg.text}`);
  }
  if (p.date) patch.date = p.date;
  if (p.laAoMismatch && p.laAoComputed !== null && p.laAoComputed !== undefined) {
    notes.push(`사진의 LA/Ao ${Number(p.laAo).toFixed(2)} 이(가) LA÷Ao 계산값 ${Number(p.laAoComputed).toFixed(2)} 과 달라요 — 값을 확인해 주세요`);
  }
  if (p.mrVmax !== null && p.mrVmax !== undefined) notes.push(`MR Vmax ${Number(p.mrVmax).toFixed(2)} m/s 도 인식됐습니다 — 승모판 역류(MR) 등급을 직접 선택해 주세요`);
  if (p.ef !== null && p.ef !== undefined && patch.lvidd) notes.push('EF(구혈률)는 LVIDd·LVIDs 로 자동 계산됩니다');
  if (p.ea !== null && p.ea !== undefined && !patch.a && patch.e) notes.push('사진의 E/A로 A파를 역산하기 어려워 E파만 넣었습니다');
  return { patch, notes };
}

// ── 내보내기 ────────────────────────────────────────────────
export const { todayISO, localDate, fmtDate, escapeHtml, ageFromBirth } = HRUtil;
export const { trpgFromVmax, phGradeFromTrpg, round, lviddn, laAoRatio, fractionalShortening, ejectionFraction, eaRatio, eePrimeRatio, mmvdStage, echoValues, echoAssessment, echoDraftText, echoSummaryLine, ECHO_LIMITS, PH_GRADES, MMVD_STAGE_LABEL } = HREcho;
export const { laAoPoint, lviddnPoint, eVelPoint, fsPoint, gradeOf, mineScore2, mineScoreClassic, isHighRiskB2, MINE2_CUTS, MINE2_GRADES, MINE_GRADES, MINE_GRADE_LABEL, isAdvancedB2 } = HRMine;
export const { isEchoStudy, stagesFromText } = HRTrack;
export const { assessVhs, vhsLimit, VHS_LIMIT } = HRImaging;
export const { heartFigureSvg, HEART_FIGURE_CSS } = HRFigure;
export const { shortDate, xLabelIndices, trendGeometry, heartVisitsOf, latestVhs, nextIntervalMonths, buildHeartReport, heartTitle, conclusionOf, heartReportFilename, heartReportPlainText, HEART_TRENDS } = HRReport;
export const { heartReportHtml, HEART_REPORT_CSS } = HRHtml;
export { DEFAULT_CLINIC, PHILOSOPHY, CAT_PHILOSOPHY, CM_DISEASES, CAT_EPIGRAPH, HCM_PROGNOSIS, STAGE_LIST, STAGE_GUIDE, CAT_STAGE_GUIDE, guidanceContext, applyGuideTokens, defaultGuide, guideTemplateInfo, wallGradeOf, catStageOf, hrResolveGuide, ocrNum, ocrLengthMm, parseEchoOverlayText, parseEchoDate, describeOcrResult, ocrVisitPatch };
