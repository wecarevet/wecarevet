// 위케어 심장 보고서 작성기 — 순수 계산 · 문서 생성 · 단계별 멘트 · OCR 파서 회귀 테스트
// 실행: node tests/heart_report_test.mjs
// core.js(WeCare EMR 로직 이식 + 독립 페이지용 확장)를 임시 .mjs 로 복사해 불러온다
// (이 저장소에는 package.json type:module 이 없다).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const corePath = new URL('../assets/heart-report/core.js', import.meta.url);
const src = fs.readFileSync(corePath, 'utf8');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-hr-test-'));
const tmpFile = path.join(tmpDir, 'core.mjs');
fs.writeFileSync(tmpFile, src);
const C = await import(pathToFileURL(tmpFile).href);

let pass = 0, fail = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else { fail++; console.log(`FAIL ${label} → ${JSON.stringify(got)} (want ${JSON.stringify(want)})`); }
}
function ok(label, cond, extra = '') {
  if (cond) pass++; else { fail++; console.log(`FAIL ${label}${extra ? ' — ' + extra : ''}`); }
}
function match(label, text, re) { ok(label, re.test(String(text)), String(text).slice(0, 160)); }
function noMatch(label, text, re) { ok(label, !re.test(String(text)), String(text).slice(0, 160)); }

// ── 픽스처 (전부 가상) ──────────────────────────────────────
const patient = {
  id: 'p1', name: '테스트 환자', chartNo: 'T-1', species: 'dog', breed: '말티즈',
  sex: 'MN', birth: '2019-05-01', ownerName: '테스트 보호자', weight: 7.55,
};
function visits(rows) {
  return rows.map((r, i) => {
    const ao = 15;
    const la = Number((r.laAo * ao).toFixed(1));
    const lvidd = Number((r.lviddn * Math.pow(r.weight, 0.294) * 10).toFixed(1));
    const lvids = r.fs ? Number((lvidd * (1 - r.fs / 100)).toFixed(1)) : '';
    return {
      id: `e${i}`, patientId: patient.id, requestedAt: `${r.date}T10:00:00+09:00`,
      kind: 'Echo', region: 'Heart', category: 'Cardiac', status: '판독완료', origin: '원내', doctor: '박성수',
      echoMeasure: {
        weight: r.weight, la, ao, lvidd, lvids, e: r.e || '', a: r.e ? 0.6 : '', ePrime: r.ePrime || '',
        murmurGrade: r.murmur ?? 4, mrGrade: r.mr || '없음',
        trPresent: Boolean(r.tr), trVmax: r.trVmax || '', trpg: r.trpg || '',
        phGrade: r.ph || '', ntProBnp: r.nt || '', stageOverride: r.stage || '',
        meds: r.meds || '', note: '', clinicalSigns: Boolean(r.signs),
      },
    };
  });
}
const SEVEN = visits([
  { date: '2025-07-20', weight: 7.30, laAo: 1.66, lviddn: 1.63 },
  { date: '2025-10-12', weight: 7.32, laAo: 1.67, lviddn: 1.64 },
  { date: '2026-01-11', weight: 7.28, laAo: 1.66, lviddn: 1.54 },
  { date: '2026-03-29', weight: 7.20, laAo: 1.60, lviddn: 1.39 },
  { date: '2026-06-14', weight: 7.35, laAo: 1.64, lviddn: 1.57 },
  { date: '2026-09-19', weight: 7.30, laAo: 1.52, lviddn: 1.65, fs: 55, e: 0.75 },
  { date: '2026-12-12', weight: 7.55, laAo: 2.00, lviddn: 1.74, fs: 68, e: 0.98 },
]);

// ═══════════════════════════════════════════════════════════════
// 1. MINE score (minescore.js 이식)
// ═══════════════════════════════════════════════════════════════
eq('LA/Ao 점수 경계 1.69', C.laAoPoint(1.69), 1);
eq('LA/Ao 점수 경계 1.70', C.laAoPoint(1.7), 2);
eq('LA/Ao 점수 경계 1.90', C.laAoPoint(1.9), 2);
eq('LA/Ao 점수 경계 1.91', C.laAoPoint(1.91), 3);
eq('LA/Ao 점수 경계 2.50', C.laAoPoint(2.5), 3);
eq('LA/Ao 점수 경계 2.51', C.laAoPoint(2.51), 4);
eq('LA/Ao 빈 값', C.laAoPoint(''), null);
eq('LVIDDn 1.63→1', C.lviddnPoint(1.63), 1);
eq('LVIDDn 1.74→2', C.lviddnPoint(1.74), 2);
eq('LVIDDn 2.00→2', C.lviddnPoint(2.0), 2);
eq('LVIDDn 2.01→3', C.lviddnPoint(2.01), 3);
eq('LVIDDn 2.30→3', C.lviddnPoint(2.3), 3);
eq('LVIDDn 2.31→4', C.lviddnPoint(2.31), 4);
eq('E파 0.98→1', C.eVelPoint(0.98), 1);
eq('E파 1.20→2', C.eVelPoint(1.2), 2);
eq('E파 1.50→2', C.eVelPoint(1.5), 2);
eq('E파 1.51→3', C.eVelPoint(1.51), 3);
eq('FS 44.9→1', C.fsPoint(44.9), 1);
eq('FS 45→2', C.fsPoint(45), 2);
eq('FS 51→3', C.fsPoint(51), 3);
eq('등급 3 mild', C.gradeOf(3, 'mine2'), 'mild');
eq('등급 4 mild', C.gradeOf(4, 'mine2'), 'mild');
eq('등급 5 moderate', C.gradeOf(5, 'mine2'), 'moderate');
eq('등급 6 moderate', C.gradeOf(6, 'mine2'), 'moderate');
eq('등급 7 severe', C.gradeOf(7, 'mine2'), 'severe');
eq('등급 10 severe', C.gradeOf(10, 'mine2'), 'severe');
eq('등급 11 late', C.gradeOf(11, 'mine2'), 'late');
eq('원본 등급 8 severe', C.gradeOf(8, 'mine'), 'severe');
eq('원본 등급 13 late', C.gradeOf(13, 'mine'), 'late');
{
  const s = C.mineScore2({ laAo: 2.0, lviddn: 1.74, e: 0.98 });
  eq('MINE2 점수', s.points, { laAo: 3, lviddn: 2, e: 1 });
  eq('MINE2 합계 6', s.total, 6);
  eq('MINE2 등급 moderate', s.grade, 'moderate');
  eq('MINE2 라벨 중등도', s.label, '중등도');
  eq('MINE2 complete', s.complete, true);
  const miss = C.mineScore2({ laAo: 2.0, lviddn: '', e: 0.98 });
  eq('MINE2 결측이면 합계 없음', miss.total, null);
  eq('MINE2 결측 항목', miss.missing, ['lviddn']);
  const zero = C.mineScore2({ laAo: 0, lviddn: 0, e: 0 });
  eq('MINE2 0은 미측정', zero.missing, ['laAo', 'lviddn', 'e']);
  const seven = C.mineScore2({ laAo: 2.4, lviddn: 1.8, e: 1.3 });
  eq('MINE2 7점', seven.total, 7);
  eq('B2 고위험 7점', C.isHighRiskB2('B2', seven), true);
  eq('B1 고위험 아님', C.isHighRiskB2('B1', seven), false);
  const classic = C.mineScoreClassic({ laAo: 2.0, lviddn: 1.74, fs: 68, e: 0.98 });
  eq('원본 MINE 9점', classic.total, 9);
  eq('MINE2_CUTS 3항목', C.MINE2_CUTS.map((c) => c.key), ['laAo', 'lviddn', 'e']);
  eq('MINE2_GRADES 범위', C.MINE2_GRADES.map((g) => g.range), ['3–4점', '5–6점', '7–10점', '11점']);
}

// ═══════════════════════════════════════════════════════════════
// 2. echo.js — TRPG · ACVIM 판정 · FORMULAS
// ═══════════════════════════════════════════════════════════════
eq('TRPG = 4×3²', C.trpgFromVmax(3), 36);
eq('TRPG = 4×3.4²', C.trpgFromVmax(3.4), 46.2);
eq('TRPG 빈값', C.trpgFromVmax(''), 0);
for (const v of [20, 30, 50, 60, 80, '']) eq(`phGradeFromTrpg(${v}) 미평가`, C.phGradeFromTrpg(v), '');
eq('LVIDDn (44mm, 7.5kg)', C.lviddn(44, 7.5), 2.43);
eq('LA/Ao 30/15', C.laAoRatio(30, 15), 2);
eq('FS (40, 26)', C.fractionalShortening(40, 26), 35);
eq('EF (40, 26)', C.ejectionFraction(40, 26), 72.5);
eq('E/A', C.eaRatio(0.9, 0.6), 1.5);
{
  const a = C.echoAssessment({ lvidd: 44, lvids: 30, la: 30, ao: 15, weight: 7.5, trPresent: true, trVmax: 3.4, murmurGrade: 4 });
  eq('TR flag', a.flags.tr, true);
  eq('TRPG 자동 계산', a.values.trpg, 46.2);
  eq('PH 자동 등급 없음', a.values.phGrade, '');
  ok('TR 소견 있음', a.findings.some((f) => f.includes('삼첨판 역류')));
  ok('PH 자동 소견 없음', !a.findings.some((f) => f.includes('폐고혈압(PH)')));
  const reviewed = C.echoAssessment({ trVmax: 3.4, phGrade: '낮음' });
  ok('PH 수의사 평가 반영', reviewed.findings.some((f) => f.includes('PH 가능성 수의사 평가: 낮음')));
}

// ═══════════════════════════════════════════════════════════════
// 3. 회차 누적 · 모델 · HTML · 문구 (heart-report.js / heart-report-html.js 이식)
// ═══════════════════════════════════════════════════════════════
{
  const extra = { ...SEVEN[6], id: 'same-day', requestedAt: '2026-12-12T16:00:00+09:00' };
  const out = C.heartVisitsOf([...SEVEN, extra], patient);
  eq('같은 날 회차는 마지막 기록', out.length, 7);
  eq('같은 날 마지막 id', out[6].id, 'same-day');
  eq('날짜순 정렬', out[0].date, '2025-07-20');
  const other = { ...SEVEN[6], patientId: 'p2' };
  const xray = { id: 'x', patientId: 'p1', requestedAt: '2026-12-12', kind: 'X-ray', region: 'Thorax', imagingVhs: 11.1 };
  eq('다른 환자·X-ray 섞이지 않음', C.heartVisitsOf([...SEVEN, other, xray], patient).length, 7);

  const m = C.buildHeartReport({ patient, pacs: SEVEN }, { today: '2026-12-14' });
  eq('보고서 empty 아님', m.empty, false);
  eq('회차 7', m.meta.count, 7);
  eq('기간 시작', m.meta.range.from, '2025-07-20');
  eq('기간 끝', m.meta.range.to, '2026-12-12');
  eq('병기 B2', m.stage, 'B2');
  eq('MINE 6', m.mine.total, 6);
  eq('체중 변화 from', m.meta.weightFrom, 7.30);
  eq('체중 변화 to', m.meta.weightTo, 7.55);
  eq('B2 악화 → 3개월', m.meta.months, 3);
  eq('다음 검사일', m.meta.nextDue, '2027-03-12');
  eq('TR 없음', m.hasTrPh, false);
  eq('TR 없으면 TRPG 추이 없음', m.trends.length, 4);
  ok('LA/Ao 상승 delta', m.trends.some((t) => t.key === 'laAo' && t.delta && t.delta.dir === 'up'));
  match('제목 B2', m.title, /이첨판 폐쇄부전 MMVD, ACVIM B2/);
  match('결론 headline', m.conclusion.headline, /B2 단계로 판정되었습니다/);
  match('결론 3개월', m.conclusion.headline, /3개월/);
  match('결론 문단 LA/Ao', m.conclusion.paragraphs.join(' '), /좌심방 크기\(LA\/Ao\)/);
  match('결론 문단 MINE 6점', m.conclusion.paragraphs.join(' '), /MINE score 2로 계산하면 6점/);

  const hcm = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-01-05', weight: 4, laAo: 1.2, lviddn: 1.2, stage: 'HCM' }]) });
  eq('수동 HCM', hcm.stage, 'HCM');
  match('HCM 제목', hcm.title, /HCM/);
  const cstage = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-01-05', weight: 4, laAo: 1.9, lviddn: 1.9, signs: true }]) });
  eq('임상 증상 C', cstage.stage, 'C');
  eq('C 3개월', cstage.meta.months, 3);

  const withTr = C.buildHeartReport({ patient, pacs: visits([
    { date: '2026-09-19', weight: 7.3, laAo: 1.9, lviddn: 1.7, fs: 50, e: 1.0 },
    { date: '2026-12-12', weight: 7.55, laAo: 2.0, lviddn: 1.74, fs: 60, e: 1.1, tr: true, trVmax: 3.4 },
  ]) });
  eq('TR·PH 있음', withTr.hasTrPh, true);
  eq('TRPG 46.2', withTr.trph.trpg, 46.2);
  eq('PH 등급 미입력', withTr.trph.phGrade, '');
  ok('TRPG 추이', withTr.trends.some((t) => t.key === 'trpg'));
  const htmlTr = C.heartReportHtml(withTr);
  match('TR 카드 출력', htmlTr, /삼첨판 역류\(TR\) · 폐고혈압\(PH\) 참고 평가/);
  match('TR 그림 출력', htmlTr, /heart-figure-tr/);
  match('TRPG 안내 문구', htmlTr, /TRPG = 4 × TR Vmax²는 우심실과 우심방 사이의 압력차/);
  match('TRPG 46 mmHg 표기', htmlTr, /46 mmHg/);

  const plainHtml = C.heartReportHtml(m);
  noMatch('TR 없으면 TR 카드 없음', plainHtml, /삼첨판 역류\(TR\) · 폐고혈압\(PH\) 참고 평가/);
  noMatch('TR 없으면 TR 그림 없음', plainHtml, /heart-figure-tr/);
  noMatch('TR 없으면 비교표 TR 행 없음', plainHtml, /data-row="trVmax"/);

  const trOnly = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-12', weight: 7.5, laAo: 1.3, lviddn: 1.4, murmur: 0, tr: true }]) });
  eq('TR만 있으면 hasTrPh', trOnly.hasTrPh, true);
  eq('TR만 있으면 hasMmvd false', trOnly.hasMmvd, false);
  const htmlTrOnly = C.heartReportHtml(trOnly);
  match('TR만 그림 TR', htmlTrOnly, /heart-figure-tr/);
  noMatch('TR만 MMVD 그림 없음', htmlTrOnly, /heart-figure-mmvd/);
  noMatch('TR만 MINE 표 없음', htmlTrOnly, /heart-mine-table/);

  // X축 라벨 비겹침
  for (const n of [2, 3, 5, 7, 9, 12, 18]) {
    const idx = C.xLabelIndices(n, { width: 284, minGap: 52 });
    eq(`xLabel ${n} 첫 라벨`, idx[0], 0);
    eq(`xLabel ${n} 마지막 라벨`, idx[idx.length - 1], n - 1);
    const xs = idx.map((i) => (284 * i) / Math.max(1, n - 1));
    let gapOk = true;
    for (let k = 1; k < xs.length; k++) if (xs[k] - xs[k - 1] < 51.999) gapOk = false;
    ok(`xLabel ${n} 간격 유지`, gapOk);
  }
  eq('xLabel 1회', C.xLabelIndices(1), [0]);
  eq('xLabel 0회', C.xLabelIndices(0), []);

  const geo = C.trendGeometry([
    { date: '2026-01-01', value: 1.5 }, { date: '2026-02-01', value: null },
    { date: '2026-03-01', value: 1.7 }, { date: '2026-04-01', value: 1.9 },
  ], { limit: 1.6 });
  eq('결측 건너뛰기 점 3개', geo.points.length, 3);
  match('path 시작 M', geo.path, /^M/);
  ok('limitY 범위', geo.limitY > 0 && geo.limitY < geo.height);

  // 단일 HTML 문서 — 외부 요청 없음
  match('DOCTYPE', plainHtml, /^<!DOCTYPE html>/);
  match('lang ko', plainHtml, /<html lang="ko">/);
  match('제목', plainHtml, /테스트 환자의 심장 관리평가/);
  match('ACVIM B2', plainHtml, /ACVIM B2/);
  noMatch('외부 script 없음', plainHtml, /<script[^>]+src=/i);
  noMatch('외부 link 없음', plainHtml, /<link[^>]+href=/i);
  noMatch('외부 img 없음', plainHtml, /<img[^>]+src="(?!data:)/i);
  noMatch('url(http 없음', plainHtml, /url\(\s*['"]?https?:/i);
  noMatch('@import 없음', plainHtml, /@import/i);
  match('SMIL 애니메이션', plainHtml, /animateMotion/);
  match('정상 심장 그림', plainHtml, /heart-figure-normal/);
  match('MMVD 심장 그림', plainHtml, /heart-figure-mmvd/);
  match('비교표 nowrap', plainHtml, /table\.cmp th, table\.cmp td \{[^}]*white-space: nowrap/);
  match('비교표 가로 스크롤', plainHtml, /\.tblwrap \{ overflow-x: auto/);
  const head = plainHtml.match(/<thead><tr><th>항목<\/th>([\s\S]*?)<th class="delta">/);
  ok('비교표 헤더 있음', Boolean(head));
  if (head) {
    const dates = [...head[1].matchAll(/>(\d\d\.\d{1,2}\.\d{1,2})</g)].map((x) => x[1]);
    eq('비교표 날짜 7열', dates.length, 7);
    eq('비교표 날짜 중복 없음', new Set(dates).size, 7);
  }
  // 병원 연락처 푸터 (공개 정보)
  match('푸터 병원명', plainHtml, /위케어동물의료센터/);
  match('푸터 전화', plainHtml, /031-994-6346/);
  match('푸터 이메일', plainHtml, /wecarevet@naver\.com/);
  match('푸터 주소', plainHtml, /경기도 고양시 일산동구 위시티4로 46, 상가동 302,303,303A,304호 \(식사동, 위시티일산자이2단지아파트\)/);
  ok('푸터에 사업자등록번호 형식 없음', !/\d{3}-\d{2}-\d{5}/.test(plainHtml));

  // 이스케이프
  const evil = { ...patient, name: '<b>돌돌</b>', ownerName: '"보호자"' };
  const htmlEvil = C.heartReportHtml(C.buildHeartReport({ patient: evil, pacs: SEVEN }));
  ok('이름 이스케이프', !htmlEvil.includes('<b>돌돌</b>'));
  match('이스케이프 &lt;b&gt;', htmlEvil, /&lt;b&gt;돌돌&lt;\/b&gt;/);
  match('보호자 따옴표 이스케이프', htmlEvil, /&quot;보호자&quot;/);

  eq('파일 이름', C.heartReportFilename(m), '테스트환자_심장보고서_2026-12-12.html');
  eq('파일 이름 공백·기호 제거', C.heartReportFilename(C.buildHeartReport({ patient: { ...patient, name: '테 스 트/환' }, pacs: SEVEN })), '테스트환_심장보고서_2026-12-12.html');

  const text = C.heartReportPlainText(m, { today: '2026-12-14' });
  match('문자 요약 제목', text, /테스트 환자 심장 검사 결과 안내/);
  match('문자 요약 LA/Ao', text, /LA\/Ao 2\.00/);
  match('문자 요약 MINE', text, /MINE score 2: 6점/);
  match('문자 요약 다음 검사', text, /2027\.03\.12/);

  const empty = C.buildHeartReport({ patient, pacs: [] });
  eq('기록 없음 empty', empty.empty, true);
  match('빈 상태 문서', C.heartReportHtml(empty), /심장 검사 기록이 아직 없습니다/);

  const noMeas = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-01', weight: 5.6 }]) });
  eq('측정값 없으면 MINE null', noMeas.mine, null);
  eq('측정값 없으면 추이 없음', noMeas.trends.length, 0);
  noMatch('측정값 없으면 추이 섹션 없음', C.heartReportHtml(noMeas), /수치 변화 한눈에 보기/);

  const hcmCat = C.buildHeartReport({ patient: { ...patient, species: 'cat', name: '고양이 환자', chronic: 'HCM (경계)' }, pacs: visits([{ date: '2026-11-11', weight: 5.6 }]) });
  eq('진단 텍스트 HCM 반영', hcmCat.stage, 'HCM');
  match('HCM 제목 문구', hcmCat.title, /비대성 심근증 HCM/);
  const htmlHcm = C.heartReportHtml(hcmCat);
  match('HCM 참고 기준 카드', htmlHcm, /heart-hcm-criteria/);
  noMatch('HCM MINE 표 없음', htmlHcm, /heart-mine-table/);
  noMatch('HCM B2 기준 없음', htmlHcm, /heart-b2-criteria/);
  noMatch('HCM MMVD 그림 없음', htmlHcm, /heart-figure-mmvd/);

  eq('다음 검진 B1', C.nextIntervalMonths('B1'), 6);
  eq('다음 검진 B2', C.nextIntervalMonths('B2'), 6);
  eq('다음 검진 B2 악화', C.nextIntervalMonths('B2', { worsening: true }), 3);
  eq('다음 검진 B2 고위험', C.nextIntervalMonths('B2', { advanced: true }), 3);
  eq('다음 검진 C', C.nextIntervalMonths('C'), 3);
  eq('다음 검진 D', C.nextIntervalMonths('D'), 3);
  eq('다음 검진 HCM', C.nextIntervalMonths('HCM'), 6);

  // 그림 SVG
  for (const kind of ['normal', 'mmvd', 'tr', 'trph']) {
    const svg = C.heartFigureSvg(kind);
    match(`그림 ${kind} svg`, svg, /^<svg /);
    match(`그림 ${kind} animateMotion`, svg, /animateMotion/);
    noMatch(`그림 ${kind} 외부 링크 없음`, svg, /https?:/);
    noMatch(`그림 ${kind} image 태그 없음`, svg, /<image/);
  }
  noMatch('TR 그림에 폐동맥 압력 표시 없음', C.heartFigureSvg('tr'), /폐동맥 압력|이첨판 역류|class="congest"/);
  match('TR 그림 삼첨판 역류', C.heartFigureSvg('tr'), /삼첨판 역류/);
  match('reduced-motion 대응', C.HEART_FIGURE_CSS, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.drop \{ display: none/);
}

// ═══════════════════════════════════════════════════════════════
// 4. ACVIM A 확장 · 단계별 안내 멘트 · 토큰 치환
// ═══════════════════════════════════════════════════════════════
{
  eq('STAGE_GUIDE 단계 목록', Object.keys(C.STAGE_GUIDE), ['A', 'B1', 'B2', 'C', 'D', 'HCM']);
  eq('STAGE_LIST 6단계', C.STAGE_LIST.map((s) => s.key), ['A', 'B1', 'B2', 'C', 'D', 'HCM']);

  const mB2 = C.buildHeartReport({ patient, pacs: SEVEN }, { today: '2026-12-14' });
  // 단계별 재검 주기 (안내용)
  const recheck = { A: '6~12개월', B1: '3~6개월', B2: '3개월', C: '1~2개월', D: '수일~수주 (밀착 추적)', HCM: '6개월' };
  for (const [st, want] of Object.entries(recheck)) {
    const g = C.defaultGuide(st, mB2);
    ok(`기본 멘트 ${st} 있음`, Boolean(g));
    eq(`재검 주기 ${st}`, g.recheck, want);
    ok(`${st} 안내 멘트 3줄 이상`, g.bullets.length >= 3);
    ok(`${st} Q&A 3개`, g.qa.length === 3);
    ok(`${st} 질문마다 답변`, g.qa.every((x) => x.q && x.a.length >= 1));
  }
  // 동적 값 치환
  const b2 = C.defaultGuide('B2', mB2);
  ok('B2 이름 치환', b2.bullets[0].includes('테스트 환자'));
  ok('B2 LA·Ao·LA/Ao 치환', b2.bullets[2].includes('LA 30 mm · Ao 15 mm (LA/Ao 2.00)'));
  ok('B2 LVIDDn·FS·심잡음 치환', b2.bullets[2].includes('LVIDDn 1.74') && b2.bullets[2].includes('FS 68%') && b2.bullets[2].includes('심잡음 4/6'));
  ok('B2 판막 토큰', b2.bullets[2].includes('정상(유의한 역류 없음)'));
  ok('B2 기준 문구(심장초음파 측정)', b2.bullets[1].includes('LVIDDn 1.7 이상(심장초음파 측정)') && b2.bullets[1].includes('VHS 10.5 초과(흉부 X-ray)'));
  ok('B2 피모벤단 안내', b2.bullets.join(' ').includes('피모벤단'));
  ok('B2 Q&A 약 이유', b2.qa[0].q.includes('왜 약을 먹여야') && b2.qa[0].a.join(' ').includes('LVIDDn 1.7 이상, 심장초음파 측정'));
  ok('B2 Q&A 재검 3개월', b2.qa[2].a.join(' ').includes('3개월 간격'));
  const b1 = C.defaultGuide('B1', mB2);
  ok('B1 예방적 심장약 미투여 안내', b1.bullets.join(' ').includes('예방적 심장약') && b1.qa[0].a.join(' ').includes('미리 시작하지 않습니다'));
  ok('B1 3~6개월 재검 안내', b1.bullets.join(' ').includes('3~6개월 간격'));
  ok('B1 Q&A 재검 3~6개월', b1.qa[2].a.join(' ').includes('3~6개월 간격'));
  const cc = C.defaultGuide('C', mB2);
  ok('C 이뇨제 포함 다제 치료', cc.bullets.join(' ').includes('이뇨제를 포함한 다제'));
  ok('C 1~2개월 재진', cc.bullets.join(' ').includes('1~2개월 간격'));
  ok('C 악화 신호 즉시 내원', cc.bullets.join(' ').includes('즉시 내원'));
  ok('C Q&A 다제 복용', cc.qa[0].q.includes('여러 약'));
  const dd = C.defaultGuide('D', mB2);
  ok('D 난치성 안내', dd.bullets.join(' ').includes('난치성') && dd.bullets.join(' ').includes('지체 없이 내원'));
  ok('D 짧은 간격 밀착', dd.bullets.join(' ').includes('밀착 추적'));
  const aa = C.defaultGuide('A', mB2);
  ok('A 심잡음·구조 변화 없음', aa.bullets.join(' ').includes('심잡음이나 심장 크기 변화가 확인되지 않는'));
  ok('A 약물 불필요 안내', aa.bullets.join(' ').includes('심장약은 일반적으로 필요하지 않습니다'));
  ok('A 6~12개월', aa.bullets.join(' ').includes('6~12개월'));
  // 철학·1%/98%·35회 문구
  ok('철학 문구', C.PHILOSOPHY.quote.includes('심장병은 완치라는 것보다는 관리'));
  ok('1%·98% 문구', C.PHILOSOPHY.notes[0].includes('약 1%') && C.PHILOSOPHY.notes[0].includes('98%'));
  ok('수면호흡수 35회 문구', C.PHILOSOPHY.notes[1].includes('35회'));

  // 토큰 치환 규칙
  eq('토큰 치환 기본', C.applyGuideTokens('{name}의 LA/Ao {laAo} ({la}·{ao})', { name: '환자', laAo: '2.00', la: '30', ao: '15' }), '환자의 LA/Ao 2.00 (30·15)');
  eq('없는 토큰은 —', C.applyGuideTokens('LVIDDn {lviddn}', { lviddn: '' }), 'LVIDDn —');

  // 판막 토큰 — 이첨판만 / 삼첨판만 / 둘 다 / 정상
  const valvesOf = (row) => {
    const m = C.buildHeartReport({ patient, pacs: visits([row]) });
    return C.guidanceContext(m).valves;
  };
  eq('판막 토큰 MR만', valvesOf({ date: '2026-12-12', weight: 7.5, laAo: 1.5, lviddn: 1.5, mr: '경도', murmur: 2 }), '이첨판(승모판) 역류');
  eq('판막 토큰 TR만', valvesOf({ date: '2026-12-12', weight: 7.5, laAo: 1.5, lviddn: 1.5, murmur: 0, tr: true }), '삼첨판 역류');
  eq('판막 토큰 둘 다', valvesOf({ date: '2026-12-12', weight: 7.5, laAo: 1.5, lviddn: 1.5, mr: '중등도', tr: true, trVmax: 3.0 }), '이첨판(승모판)·삼첨판 역류');
  eq('판막 토큰 정상', valvesOf({ date: '2026-12-12', weight: 7.5, laAo: 1.5, lviddn: 1.5, murmur: 0 }), '정상(유의한 역류 없음)');

  // ACVIM A 모델
  const mA = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-12', weight: 7.5, laAo: 1.05, lviddn: 1.3, murmur: 0, stage: 'A' }]) });
  eq('A 병기', mA.stage, 'A');
  match('A 제목', mA.title, /ACVIM A · 위험군/);
  match('A 결론', mA.conclusion.headline, /심잡음이나 심장 크기 변화가 없습니다\(ACVIM A · 위험군\)/);
  eq('A MINE 없음', mA.mine, null);
  eq('A hasMmvd false', mA.hasMmvd, false);
  eq('A 녹색 톤', mA.conclusion.tone, 'green');

  // HTML 포함/제외 토글 + 이미지 내장
  const htmlAuto = C.heartReportHtml(mB2, { today: '2026-12-14' });
  match('병기 기본 안내 자동 포함', htmlAuto, /data-testid="heart-guide" data-stage="B2"/);
  eq('자동 Q&A 3장', (htmlAuto.match(/data-testid="heart-qa"/g) || []).length, 3);
  match('철학 카드', htmlAuto, /data-testid="heart-philosophy"/);
  match('치료 목적 문구', htmlAuto, /심장병은 완치라는 것보다는 관리/);
  match('98% 문구', htmlAuto, /98%/);
  match('35회 문구', htmlAuto, /35회/);
  const htmlOff = C.heartReportHtml(mB2, { guide: null });
  noMatch('guide null → 단계 안내 없음', htmlOff, /data-testid="heart-guide"/);
  noMatch('guide null → Q&A 없음', htmlOff, /data-testid="heart-qa"/);
  noMatch('guide null → 철학 없음', htmlOff, /data-testid="heart-philosophy"/);
  const gCustom = { ...C.defaultGuide('B1', mB2), bullets: ['직접 고친 안내'], qa: [{ q: '직접 질문', a: ['직접 답변'] }] };
  const htmlCustom = C.heartReportHtml(mB2, { guide: gCustom });
  match('직접 고친 안내 렌더', htmlCustom, /직접 고친 안내/);
  match('직접 고친 Q&A 렌더', htmlCustom, /Q\. 직접 질문/);
  ok('직접 안내면 기본 B2 문구 없음', !htmlCustom.includes('내복약(피모벤단 등) 투여를 시작하는'));
  // 이미지(데이터 URL) 내장
  const img = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD';
  const htmlImg = C.heartReportHtml(mB2, { images: [{ dataUrl: img, caption: '좌심방·대동맥 단면' }] });
  match('내장 이미지 src', htmlImg, /<img src="data:image\/jpeg;base64,\/9j\//);
  match('이미지 설명', htmlImg, /<figcaption>좌심방·대동맥 단면<\/figcaption>/);
  const htmlNoImg = C.heartReportHtml(mB2, { images: [] });
  noMatch('이미지 없으면 영상 섹션 없음', htmlNoImg, /data-testid="heart-echo-images"/);
  noMatch('이미지 없어도 외부 img 없음', htmlNoImg, /<img /);

  // 모든 단계 HTML — 단계별 문구가 실제로 달라진다
  const guides = {};
  for (const st of ['A', 'B1', 'B2', 'C', 'D']) {
    const mm = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-12', weight: 7.5, laAo: 1.5, lviddn: 1.5, murmur: 2, stage: st }]) });
    eq(`단계 ${st} 모델`, mm.stage, st);
    const g = C.defaultGuide(st, mm);
    guides[st] = g;
    const html = C.heartReportHtml(mm, { guide: g });
    match(`${st} HTML 안내`, html, new RegExp(`data-testid="heart-guide" data-stage="${st}"`));
    ok(`${st} HTML 첫 안내 문장`, html.includes(g.bullets[0].replace(/&/g, '&amp;')));
  }
  eq('단계별 재검 문구 서로 다름', new Set(['A', 'B1', 'B2', 'C', 'D'].map((s) => guides[s].recheck)).size, 5);
  eq('단계별 첫 질문 서로 다름(B1/B2/C/D)', new Set(['B1', 'B2', 'C', 'D'].map((s) => guides[s].qa[0].q)).size, 4);
}

// ═══════════════════════════════════════════════════════════════
// 5. OCR 파서 — 초음파 화면 글자 → 계측값 (지어내지 않는다)
// ═══════════════════════════════════════════════════════════════
{
  // Sequoia 노란 글씨: "1 AO=11.20 mm / 2 LA=15.68 mm / LA/AO=1.40"
  const p = C.parseEchoOverlayText('1 AO=11.20 mm\n2 LA=15.68 mm\nLA/AO=1.40');
  eq('기본 AO', p.ao, 11.2);
  eq('기본 LA', p.la, 15.7);
  eq('기본 LA/Ao', p.laAo, 1.40);
  eq('LA/Ao 계산값', p.laAoComputed, 1.40);
  eq('LA/Ao 오차 없음', p.laAoMismatch, false);
  eq('없는 값은 null (LVIDd)', p.lvidd, null);
  eq('없는 값은 null (FS)', p.fs, null);

  // cm 단위 → mm
  const cm = C.parseEchoOverlayText('1 AO=1.05 cm\n2 LA=1.32 cm\nLA/Ao: 1.25');
  eq('cm → mm AO', cm.ao, 10.5);
  eq('cm → mm LA', cm.la, 13.2);
  eq('LA/Ao 콜론 표기', cm.laAo, 1.25);

  // 단위 없는 값: 4.5 미만이면 cm 로 해석
  eq('단위 없음 1.05 → 10.5mm', C.ocrLengthMm('1.05', ''), 10.5);
  eq('단위 없음 21.0 → 21mm', C.ocrLengthMm('21.0', ''), 21);
  eq('명시 cm 0.9 → 9mm', C.ocrLengthMm('0.9', 'cm'), 9);
  eq('명시 mm 9.4 → 9.4mm', C.ocrLengthMm('9.4', 'mm'), 9.4);
  eq('비정상 값 버림', C.ocrLengthMm('500', 'mm'), null);

  // 흔한 OCR 글자 혼동: 0↔O, 1↔l, 6↔G, LA/A0
  const noisy = C.parseEchoOverlayText('LA/A0=1.40\nA0=11.2O mm\nLA=15.6B mm');
  eq('노이즈 AO(O→0)', noisy.ao, 11.2);
  eq('노이즈 LA(B→8)', noisy.la, 15.7);
  eq('노이즈 LA/A0', noisy.laAo, 1.40);
  eq('ocrNum l→1', C.ocrNum('l5.2'), 15.2);
  eq('ocrNum G→6', C.ocrNum('1.3G'), 1.36);
  eq('ocrNum I→1', C.ocrNum('I1.O'), 11.0);

  // LA·Ao 가 있으면 LA/Ao 자동 계산, OCR 비율과 어긋나면 경고
  const mis = C.parseEchoOverlayText('AO=10.0 mm\nLA=20.0 mm\nLA/AO=1.80');
  eq('비율 계산 2.00', mis.laAoComputed, 2);
  eq('비율 어긋남 표시', mis.laAoMismatch, true);
  eq('OCR 비율 유지(검증용)', mis.laAo, 1.80);
  const noRatio = C.parseEchoOverlayText('AO=10.0 mm\nLA=15.0 mm');
  eq('비율 없으면 계산값 채움', noRatio.laAo, 1.5);
  eq('비율 어긋남 없음', noRatio.laAoMismatch, false);

  // 다른 계측값 (best-effort)
  const full = C.parseEchoOverlayText('LVIDd=31.5 mm LVIDs=10.1 mm FS=68% EF=55% E=0.98 m/s A=0.60 m/s E/A=1.63 TR Vmax=3.4 m/s TRPG=46 mmHg MR Vmax=5.1 m/s');
  eq('LVIDd', full.lvidd, 31.5);
  eq('LVIDs', full.lvids, 10.1);
  eq('FS', full.fs, 68);
  eq('EF', full.ef, 55);
  eq('E', full.e, 0.98);
  eq('A', full.a, 0.6);
  eq('E/A', full.ea, 1.63);
  eq('TR Vmax', full.trVmax, 3.4);
  eq('TRPG', full.trpg, 46);
  eq('MR Vmax', full.mrVmax, 5.1);
  eq('TRPG = 4×Vmax² 로 맞는지', C.trpgFromVmax(full.trVmax), 46.2);
  const lviddnOnly = C.parseEchoOverlayText('LVIDDn=1.52\nFS=44%');
  eq('LVIDDn 단독', lviddnOnly.lviddn, 1.52);
  eq('FS 단독', lviddnOnly.fs, 44);
  eq('LVIDDn 은 LVIDd 로 잡히지 않음', lviddnOnly.lvidd, null);
  const cmps = C.parseEchoOverlayText('E=98 cm/s A=60 cm/s');
  eq('E cm/s → m/s', cmps.e, 0.98);
  eq('A cm/s → m/s', cmps.a, 0.6);
  const ep = C.parseEchoOverlayText("E'=8.5 cm/s E/E'=11.5");
  eq("E' 인식 (cm/s → m/s)", ep.ePrime, 0.085);
  eq("E/E' 인식", ep.eePrime, 11.5);

  // 날짜
  eq('날짜 YYYY-MM-DD', C.parseEchoDate('Scan 2026-11-08'), '2026-11-08');
  eq('날짜 YY/MM/DD', C.parseEchoDate('26/11/08 10:32'), '2026-11-08');
  eq('날짜 YY.MM.DD', C.parseEchoDate('26.11.8'), '2026-11-08');
  eq('날짜 잘못된 월은 null', C.parseEchoDate('26/13/40'), null);
  eq('날짜 없음', C.parseEchoDate('LA/AO=1.40'), null);
  const pDate = C.parseEchoOverlayText('1 AO=11.20 mm\n2 LA=15.68 mm\nLA/AO=1.40\n26/11/08');
  eq('텍스트 속 날짜', pDate.date, '2026-11-08');

  // 아무것도 없으면 전부 null — 값을 만들지 않는다
  const none = C.parseEchoOverlayText('hello ultrasound image');
  for (const k of ['ao', 'la', 'laAo', 'lvidd', 'lvids', 'lviddn', 'fs', 'ef', 'e', 'a', 'ea', 'ePrime', 'eePrime', 'trVmax', 'trpg', 'mrVmax', 'date']) {
    eq(`없는 값 ${k} null`, none[k], null);
  }
  eq('빈 문자열도 null', C.parseEchoOverlayText('').ao, null);

  // 한 줄 요약
  eq('describeOcrResult', C.describeOcrResult(p), 'Ao 11.2mm · LA 15.7mm · LA/Ao 1.40');

  // 회차 패치 — 찾은 것만 채우고 못 찾은 칸은 건드리지 않는다
  const patch1 = C.ocrVisitPatch(p, {}, { weight: 6.0 });
  eq('패치 la', patch1.patch.la, '15.7');
  eq('패치 ao', patch1.patch.ao, '11.2');
  ok('날짜 없는 텍스트면 date 패치 없음', !('date' in patch1.patch));
  eq('날짜 있는 텍스트 date 패치', C.ocrVisitPatch(pDate, {}, {}).patch.date, '2026-11-08');
  ok('패치에 없는 칸 없음', !('lvidd' in patch1.patch) && !('e' in patch1.patch) && !('trVmax' in patch1.patch));
  // LVIDDn 만 있으면 체중으로 LVIDd 역산 → LVIDDn 일치
  const pLv = C.parseEchoOverlayText('LVIDDn=1.52');
  const patch2 = C.ocrVisitPatch(pLv, {}, { weight: 6.0 });
  ok('LVIDDn → LVIDd 역산', patch2.patch.lvidd && Math.abs(Number(patch2.patch.lvidd) - 1.52 * Math.pow(6.0, 0.294) * 10) < 0.1, patch2.patch.lvidd);
  ok('역산 안내 문구', patch2.notes.some((n) => n.includes('역산')));
  // FS 만 있으면 LVIDd 로 LVIDs 계산
  const pFs = C.parseEchoOverlayText('LVIDd=40 mm FS=50%');
  const patch3 = C.ocrVisitPatch(pFs, {}, { weight: 6.0 });
  eq('FS → LVIDs 계산', patch3.patch.lvids, '20');
  // TR Vmax → trPresent
  const pTr = C.parseEchoOverlayText('TR Vmax=3.4 m/s');
  const patch4 = C.ocrVisitPatch(pTr, {}, { weight: 6.0 });
  eq('TR Vmax 패치', patch4.patch.trVmax, '3.4');
  eq('TR 있음 체크', patch4.patch.trPresent, true);
  // 비율 불일치 안내
  ok('불일치 안내 문구', C.ocrVisitPatch(mis, {}, {}).notes.some((n) => n.includes('달라요')));
  // 인식 결과로 만든 회차 → EMR 모델에서 LA/Ao 가 그대로 계산된다
  const vtest = { ...C.parseEchoOverlayText('AO=11.20 mm\nLA=15.68 mm\nLA/AO=1.40\nFS=55%'), lvidd: 28, lvids: 12.6 };
  const mOcr = C.buildHeartReport({ patient: { ...patient, id: 'p1' }, pacs: [{
    id: 'o1', patientId: 'p1', requestedAt: '2026-11-08', kind: 'Echo',
    echoMeasure: { weight: 6.0, la: 15.7, ao: 11.2, lvidd: 28, lvids: 12.6, e: '', murmurGrade: 2 },
  }] });
  eq('OCR 값 → LA/Ao 1.40', mOcr.latest.laAo, 1.40);
  eq('OCR 값 → Stage B1 (자동)', mOcr.stage, 'B1');
}

// ═══════════════════════════════════════════════════════════════
// 4.5 고양이 심근병증(HCM · DCM · RCM) · 심벽 두께 · SRR 30회 · 예후 카드
// ═══════════════════════════════════════════════════════════════
const catPatient = (extra = {}) => ({
  id: 'cat1', name: '고양이 환자', chartNo: 'C-1', species: 'cat', breed: '코리안숏헤어',
  sex: 'FS', birth: '2020-02-01', ownerName: '고양이 보호자', weight: 4.2, heartDisease: 'HCM', ...extra,
});
function catVisits(rows) {
  return rows.map((r, i) => ({
    id: `c${i}`, patientId: 'cat1', requestedAt: `${r.date}T10:00:00+09:00`, kind: 'Echo',
    echoMeasure: {
      weight: r.weight ?? 4.2, la: r.la ?? '', ao: r.ao ?? '', lvidd: r.lvidd ?? '', lvids: r.lvids ?? '',
      e: r.e ?? '', a: r.a ?? '', murmurGrade: r.murmur ?? '', mrGrade: r.mr || '없음',
      wall1: r.wall1 ?? '', wall2: r.wall2 ?? '', wall3: r.wall3 ?? '', wall4: r.wall4 ?? '',
      trPresent: Boolean(r.tr), trVmax: r.trVmax ?? '', clinicalSigns: Boolean(r.signs), refractory: Boolean(r.refractory),
      stageOverride: r.stage ?? C.catStageOf({
        disease: r.disease || 'HCM',
        wallMax: Math.max(...[r.wall1, r.wall2, r.wall3, r.wall4].map(Number).filter((x) => x > 0), 0) || null,
        laAo: r.la && r.ao ? r.la / r.ao : 0,
        fs: r.lvidd && r.lvids ? ((r.lvidd - r.lvids) / r.lvidd) * 100 : 0,
        clinicalSigns: Boolean(r.signs), refractory: Boolean(r.refractory),
      }),
    },
  }));
}
const CAT_ROWS = [
  { date: '2026-08-10', la: 15.6, ao: 12.0, lvidd: 15.6, lvids: 8.8, e: 0.72, murmur: 2, wall1: 6.1, wall2: 5.7, wall3: 6.0 },
  { date: '2026-11-20', la: 21.0, ao: 12.0, lvidd: 16.0, lvids: 9.0, e: 0.82, a: 0.6, murmur: 3, wall1: 7.4, wall2: 5.8, wall3: 8.4 },
];
{
  // 심벽 두께 판정
  eq('두께 5.0 정상', C.wallGradeOf(5.0).key, 'normal');
  eq('두께 5.5 경계', C.wallGradeOf(5.5).key, 'border');
  eq('두께 5.99 경계', C.wallGradeOf(5.99).key, 'border');
  eq('두께 6.0 비대 의심', C.wallGradeOf(6.0).key, 'suspect');
  eq('두께 8.0 비대 의심', C.wallGradeOf(8.0).key, 'suspect');
  eq('두께 8.01 고위험군', C.wallGradeOf(8.01).key, 'high');
  eq('두께 없음', C.wallGradeOf('').key, '');

  // 고양이 자동 병기
  eq('HCM B1 (비대 6.1 · LA 정상)', C.catStageOf({ disease: 'HCM', wallMax: 6.1, laAo: 1.3 }), 'B1');
  eq('HCM A (정상 두께 · LA 정상)', C.catStageOf({ disease: 'HCM', wallMax: 5.2, laAo: 1.25 }), 'A');
  eq('HCM B2 (LA/Ao 1.6 경계값)', C.catStageOf({ disease: 'HCM', wallMax: 7.4, laAo: 1.6 }), 'B2');
  eq('HCM 경계 1.55 + 비대 → B1 주의', C.catStageOf({ disease: 'HCM', wallMax: 6.1, laAo: 1.55 }), 'B1');
  eq('HCM C (임상 증상)', C.catStageOf({ disease: 'HCM', wallMax: 7.4, laAo: 1.3, clinicalSigns: true }), 'C');
  eq('HCM D (불응)', C.catStageOf({ disease: 'HCM', wallMax: 7.4, laAo: 1.7, clinicalSigns: true, refractory: true }), 'D');
  eq('값 없으면 판정 안 함', C.catStageOf({ disease: 'HCM' }), '-');
  eq('DCM B1 (LA 정상 · 구조 변화)', C.catStageOf({ disease: 'DCM', wallMax: 4.2, laAo: 1.2, fs: 22 }), 'B1');
  eq('RCM B2 (LA 확장)', C.catStageOf({ disease: 'RCM', wallMax: 5.0, laAo: 1.7 }), 'B2');

  const mCat = C.buildHeartReport({ patient: catPatient(), pacs: catVisits(CAT_ROWS) }, { today: '2026-12-26' });
  eq('고양이: 병기 B2', mCat.stage, 'B2');
  eq('고양이: 질환 HCM', mCat.disease, 'HCM');
  eq('고양이: isCM', mCat.isCM, true);
  eq('고양이: hasMmvd false', mCat.hasMmvd, false);
  eq('고양이: MINE 없음', mCat.mine, null);
  eq('고양이: 최대 심벽 두께', mCat.latest.wallMax, 8.4);
  eq('고양이: 측정 두께 목록', mCat.latest.walls, [7.4, 5.8, 8.4]);
  eq('고양이: B2 다음 검사 3개월', mCat.meta.nextDue, '2027-02-20');
  eq('고양이: 제목', mCat.title, '고양이 환자의 심장 관리평가 (비대성 심근증 HCM, B2)');
  match('고양이: 결론 headline', mCat.conclusion.headline, /비대성 심근증\(HCM\) B2 단계입니다/);
  match('고양이: 심벽 두께 문장', mCat.conclusion.paragraphs[0], /심장 근육\(심벽\) 두께는 최대 8\.4 mm/);
  match('고양이: 고위험군 표시', mCat.conclusion.paragraphs[0], /고위험군\(> 8\.0 mm\)/);
  match('고양이: LA/Ao 문장', mCat.conclusion.paragraphs[0], /LA\/Ao\)은 1\.75로 좌심방 확장 기준\(1\.6\)을 넘은 상태입니다/);
  noMatch('고양이: MINE 문단 없음', mCat.conclusion.paragraphs.join(' '), /MINE score 2로 계산/);
  ok('고양이: SRR 30회 안내', mCat.conclusion.points.some((p) => p.includes('1분 30회')), mCat.conclusion.points.join(' | '));
  ok('고양이: 35회 안내 없음', !mCat.conclusion.points.some((p) => p.includes('35회')));
  ok('고양이: 추이에 LVIDDn 없음', !mCat.trends.some((t) => t.key === 'lviddn'));
  ok('고양이: 추이에 LA/Ao · 심벽 두께 없음(추이 4개)', mCat.trends.length >= 3, mCat.trends.map((t) => t.key).join(','));

  // 단계별 안내 멘트 — 고양이 HCM
  const gB2 = C.defaultGuide('B2', mCat);
  eq('고양이 안내 라벨', gB2.label, 'HCM B2');
  eq('고양이 B2 재검', gB2.recheck, '3개월');
  ok('고양이 B2 질환 설명 첫 줄', gB2.bullets[0].includes('비대성 심근증(HCM)은 심장 근육(심벽)이 두꺼워지는 질환입니다'));
  ok('고양이 B2 좌심방 문구', gB2.bullets[1].includes('LA/Ao ≥ 1.6 — 1.5~1.6은 경계로 주의'));
  ok('고양이 B2 수치 토큰', gB2.bullets[2].includes('LA 21 mm · Ao 12 mm (LA/Ao 1.75)') && gB2.bullets[2].includes('최대 심벽 두께 8.4 mm (> 8.0 mm 고위험군)') && gB2.bullets[2].includes('FS 44%'), gB2.bullets[2]);
  ok('고양이 B2 항혈전제 문구', gB2.bullets.join(' ').includes('내복약(항혈전제 등)'));
  ok('고양이 B2 Q1', gB2.qa[0].q.includes('왜 약을 먹여야') && gB2.qa[0].a.join(' ').includes('항혈전제'));
  ok('고양이 Q&A 수면호흡수 30회', gB2.qa[1].a.join(' ').includes('분당 30회를 넘는 상태'));
  ok('고양이 Q&A 응급 신호(개구호흡·뒷다리·발 차가움)', gB2.qa[1].a.join(' ').includes('개구호흡') && gB2.qa[1].a.join(' ').includes('뒷다리') && gB2.qa[1].a.join(' ').includes('발이 차가워짐'));
  ok('고양이 Q&A 동맥혈전색전증', gB2.qa[1].a.join(' ').includes('동맥혈전색전증'));
  const gB1 = C.defaultGuide('B1', mCat);
  ok('고양이 B1 LA 정상 기준', gB1.bullets[1].includes('좌심방 크기는 정상 범위(LA/Ao ≤ 1.5)'));
  ok('고양이 B1 예방적 심장약 미투여', gB1.bullets.join(' ').includes('예방적 심장약은 투여하지 않으며'));
  ok('고양이 B1 3~6개월 재검', gB1.recheck === '3~6개월' && gB1.bullets.join(' ').includes('3~6개월 간격'));
  ok('고양이 B1 Q&A 개별 평가', gB1.qa[0].a.join(' ').includes('개별적으로 평가'));
  const gA = C.defaultGuide('A', mCat);
  ok('고양이 A 위험군', gA.title.includes('위험군(소인)') && gA.recheck === '6~12개월' && gA.bullets.join(' ').includes('정기적인 청진'));
  const gC = C.defaultGuide('C', mCat);
  ok('고양이 C 울혈성 심부전 문구', gC.bullets[1].includes('울혈성 심부전을 겪은 상태') && gC.bullets.join(' ').includes('이뇨제를 포함한 다제'));
  ok('고양이 C 1~2개월 재진', gC.recheck === '1~2개월' && gC.bullets.join(' ').includes('1~2개월 간격'));
  ok('고양이 C 수면호흡수 30회 관리', gC.bullets.join(' ').includes('수면호흡수(30회/분)'));
  ok('고양이 C Q1 다제', gC.qa[0].q.includes('여러 약'));
  const gD = C.defaultGuide('D', mCat);
  ok('고양이 D 난치성 문구', gD.bullets[1].includes('난치성 심부전') && gD.recheck.includes('수일~수주'));
  ok('고양이 D 응급 시 지체 없이', gD.bullets.join(' ').includes('지체 없이 내원'));
  eq('고양이 단계별 재검 서로 다름', new Set(['A', 'B1', 'B2', 'C', 'D'].map((s) => C.defaultGuide(s, mCat).recheck)).size, 5);
  eq('고양이 단계별 첫 질문 서로 다름', new Set(['B1', 'B2', 'C', 'D'].map((s) => C.defaultGuide(s, mCat).qa[0].q)).size, 4);

  // 안내 템플릿 정보·개 35회와 구분
  eq('guideTemplateInfo 고양이 B2', C.guideTemplateInfo('B2', mCat), { label: 'HCM B2', recheck: '3개월', useCat: true });
  const mDog = C.buildHeartReport({ patient, pacs: SEVEN }, { today: '2026-12-14' });
  const dogHtml = C.heartReportHtml(mDog, { today: '2026-12-14' });
  eq('guideTemplateInfo 개 B2', C.guideTemplateInfo('B2', mDog), { label: 'ACVIM B2', recheck: '3개월', useCat: false });
  ok('개 치료 목적 문구 35회', C.PHILOSOPHY.notes.join(' ').includes('35회'));
  ok('고양이 치료 목적 문구 30회', C.CAT_PHILOSOPHY.notes.join(' ').includes('30회') && !C.CAT_PHILOSOPHY.notes.join(' ').includes('35회'));

  // 고양이 보고서 HTML
  const htmlCat = C.heartReportHtml(mCat, { today: '2026-12-26' });
  match('고양이: 단계 안내 data-stage', htmlCat, /data-testid="heart-guide" data-stage="B2"/);
  match('고양이: 인용구 작가', htmlCat, /Charles Dickens \(찰스 디킨스\)/);
  match('고양이: 인용구 영문', htmlCat, /“What greater gift than the love of a cat\./);
  match('고양이: 인용구 한글', htmlCat, /“고양이의 사랑보다 더 큰 선물이 있을까\./);
  match('고양이: SRR 30회 카드', htmlCat, /data-testid="heart-srr">30<small>회\/분 이하/);
  noMatch('고양이: SRR 35회 없음', htmlCat, /data-testid="heart-srr">35</);
  match('고양이: 고양이 응급 증상(동맥혈전색전증)', htmlCat, /발이 차가워짐\(동맥혈전색전증\)/);
  match('고양이: HCM 참고 기준 제목', htmlCat, /비대성 심근증\(HCM\) 참고 기준/);
  match('고양이: 심벽 두께 기준 행', htmlCat, /비대 의심 ≥ 6\.0 · 고위험 &gt; 8\.0 mm/);
  match('고양이: 측정 심벽 두께 요약', htmlCat, /측정된 심벽 두께: 7\.4 · 5\.8 · 8\.4 mm — 최대 <b>8\.4 mm<\/b> \(고위험군\)/);
  match('고양이: 질환 설명 카드', htmlCat, /비대성 심근증\(HCM\)은 심장 근육\(심벽\)이 두꺼워지는 질환입니다/);
  match('고양이: 병기 칩 HCM B2', htmlCat, /data-testid="heart-stage-chip">\s*HCM B2/);
  match('고양이: 판독 기준 문구', htmlCat, /비대성 심근증\(HCM\) 참고 기준으로 평가/);
  match('고양이: 비교표 심벽 두께 행', htmlCat, /data-row="wallMax"/);
  noMatch('고양이: 비교표 LVIDDn 없음', htmlCat, /data-row="lviddn"/);
  noMatch('고양이: MINE 표 없음', htmlCat, /data-testid="heart-mine-table"/);
  noMatch('고양이: B2 기준표 없음', htmlCat, /data-testid="heart-b2-criteria"/);
  noMatch('고양이: MMVD 그림 없음', htmlCat, /heart-figure-mmvd/);
  match('고양이: 정상 심장 그림 있음', htmlCat, /heart-figure-normal/);
  match('고양이: 정상 심장 제목', htmlCat, /정상 심장의 혈액 흐름/);
  // 예후 카드 (기본 켜짐 — 고양이 HCM)
  match('고양이 HCM: 예후 카드', htmlCat, /data-testid="heart-prognosis"/);
  match('예후: 1,008마리 연구', htmlCat, /1,008마리를 분석한 연구/);
  match('예후: 중앙생존 약 5.1년', htmlCat, /중앙생존기간이 약 5\.1년으로 보고/);
  match('예후: "5년이 남았다"는 뜻이 아님', htmlCat, /“우리 아이에게 5년이 남았다”는 의미가 아닙니다/);
  match('예후: 심부전 후 3개월~1년 6개월', htmlCat, /약 3개월에서 1년 6개월로 보고/);
  match('예후: B1 평균 지속 기간 표', htmlCat, /고양이 그룹별 평균 B1 지속 기간/);
  match('예후: Murphy 2017', htmlCat, /약 3–4년.*Murphy et al\., 2017/s);
  match('예후: Payne 2015', htmlCat, /2–5년.*Payne et al\., 2015/s);
  match('예후: 경미 5.5–6.0 mm', htmlCat, /매우 경미한 비대 \(5\.5–6\.0 mm\)/);
  match('예후: 고위험 > 8 mm / MYBPC3', htmlCat, /고위험군 \(벽 두께 &gt; 8 mm \/ MYBPC3 변이\)/);
  match('예후: 마무리 문구', htmlCat, /수명은 심장벽 두께 하나만으로 정해지지 않습니다.*좌심방 크기 · 심장 기능 · 혈류\/혈전 · 증상 · 재검에서의 변화 속도를 함께 봅니다\./s);
  const gWithProg = { ...C.defaultGuide('B2', mCat), philosophy: C.CAT_PHILOSOPHY };
  noMatch('예후 토글 OFF → 카드 없음', C.heartReportHtml(mCat, { guide: { ...gWithProg, prognosis: false } }), /data-testid="heart-prognosis"/);
  match('예후 토글 ON → 카드 있음', C.heartReportHtml(mCat, { guide: { ...gWithProg, prognosis: true } }), /data-testid="heart-prognosis"/);
  noMatch('개 보고서에는 예후 카드 없음', dogHtml, /data-testid="heart-prognosis"/);
  noMatch('개 보고서에는 고양이 인용구 없음', dogHtml, /heart-cat-quote/);
  match('개 보고서 SRR 35회 유지', dogHtml, /data-testid="heart-srr">35</);
  match('개 결론 SRR 35회', dogHtml, /1분 35회/);

  // DCM · RCM
  const mDcm = C.buildHeartReport({ patient: catPatient({ heartDisease: 'DCM' }), pacs: catVisits(CAT_ROWS) }, { today: '2026-12-26' });
  eq('DCM 질환', mDcm.disease, 'DCM');
  eq('DCM 제목', mDcm.title, '고양이 환자의 심장 관리평가 (확장형 심근병증 DCM, B2)');
  ok('DCM 설명 문단', C.defaultGuide('B2', mDcm).bullets[0].includes('확장형 심근병증(DCM)') && C.defaultGuide('B2', mDcm).bullets[0].includes('고무풍선'));
  eq('DCM 안내 라벨', C.defaultGuide('B2', mDcm).label, 'DCM B2');
  const htmlDcm = C.heartReportHtml(mDcm);
  match('DCM 참고 기준 제목', htmlDcm, /확장형 심근병증\(DCM\) 참고 기준/);
  noMatch('DCM 은 HCM 예후 카드 없음', htmlDcm, /data-testid="heart-prognosis"/);
  const mRcm = C.buildHeartReport({ patient: catPatient({ heartDisease: 'RCM' }), pacs: catVisits(CAT_ROWS) }, { today: '2026-12-26' });
  eq('RCM 제목', mRcm.title, '고양이 환자의 심장 관리평가 (제한형 심근병증 RCM, B2)');
  ok('RCM 설명 문단', C.defaultGuide('B2', mRcm).bullets[0].includes('제한형 심근병증(RCM)') && C.defaultGuide('B2', mRcm).bullets[0].includes('딱딱하고 굳어져서'));
  match('RCM 병기 칩', C.heartReportHtml(mRcm), /data-testid="heart-stage-chip">\s*RCM B2/);

  // 고양이 A · C · D 모델과 재검 간격
  const mCatA = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{ date: '2026-11-20', la: 14.4, ao: 12.0, lvidd: 15.0, lvids: 9.0, wall1: 5.1, stage: 'A' }]) }, { today: '2026-12-26' });
  eq('고양이 A 병기', mCatA.stage, 'A');
  match('고양이 A headline', mCatA.conclusion.headline, /아직 심근 비대나 좌심방 확장이 없는 단계\(ACVIM A · 위험군\)/);
  eq('고양이 A 다음 검사 6개월', mCatA.meta.nextDue, '2027-05-20');
  eq('고양이 A 안내 라벨', C.defaultGuide('A', mCatA).label, 'HCM A');
  const mCatC = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{ date: '2026-11-20', la: 21.0, ao: 12.0, wall1: 7.4, signs: true }]) }, { today: '2026-12-26' });
  eq('고양이 C 병기', mCatC.stage, 'C');
  eq('고양이 C 다음 검사 2개월', mCatC.meta.nextDue, '2027-01-20');
  match('고양이 C headline', mCatC.conclusion.headline, /비대성 심근증\(HCM\) C 단계/);
  const mCatD = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{ date: '2026-11-20', la: 21.0, ao: 12.0, wall1: 7.4, signs: true, refractory: true }]) }, { today: '2026-12-26' });
  eq('고양이 D 병기', mCatD.stage, 'D');
  eq('고양이 D 다음 검사 1개월', mCatD.meta.nextDue, '2026-12-20');
  // 수동 병기(HCM)는 고양이에서도 예전처럼 HCM 카드 경로를 탄다
  const mCatHcm = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{ date: '2026-11-20', la: 21.0, ao: 12.0, wall1: 7.4, stage: 'HCM' }]) }, { today: '2026-12-26' });
  eq('고양이 수동 HCM 병기', mCatHcm.stage, 'HCM');
  eq('고양이 수동 HCM 제목', mCatHcm.title, '고양이 환자의 심장 관리평가 (비대성 심근증 HCM)');
  match('고양이 수동 HCM 병기 칩', C.heartReportHtml(mCatHcm), /data-testid="heart-stage-chip">\s*HCM\s*</);

  // 평문·파일 이름(고양이)
  const txtCat = C.heartReportPlainText(mCat, { today: '2026-12-26' });
  match('고양이 문자 요약 제목', txtCat, /비대성 심근증 HCM, B2/);
  match('고양이 문자 요약 심벽 두께', txtCat, /심벽 두께 최대 8\.4 mm/);
  noMatch('고양이 문자 요약 MINE 없음', txtCat, /MINE score 2/);
  eq('고양이 파일 이름', C.heartReportFilename(mCat), '고양이환자_심장보고서_2026-11-20.html');
}

// ═══════════════════════════════════════════════════════════════
// 4.6 OCR — 고양이 심벽 두께 "1 D=7.42 mm · 2 D=5.81 mm · 3 D=8.36 mm"
// ═══════════════════════════════════════════════════════════════
{
  const w = C.parseEchoOverlayText('1 D=7.42 mm\n2 D=5.81 mm\n3 D=8.36 mm');
  eq('심벽 D1', w.walls[0], 7.42);
  eq('심벽 D2', w.walls[1], 5.81);
  eq('심벽 D3', w.walls[2], 8.36);
  eq('심벽 최대', w.wallMax, 8.36);
  eq('심벽 없으면 LA null', w.la, null);
  ok('심벽 요약 문자열', C.describeOcrResult(w).includes('심벽 7.4·5.8·8.4mm'), C.describeOcrResult(w));
  // cm 단위·단위 없음
  const wcm = C.parseEchoOverlayText('1 D=0.62 cm\n2 D=0.58 cm');
  eq('심벽 cm → mm', wcm.walls, [6.2, 5.8]);
  // 한 화면에 LA/Ao 와 두께가 같이 찍힌 경우
  const both = C.parseEchoOverlayText('1 AO=12.30 mm\n2 LA=16.40 mm\nLA/AO=1.33\n1 D=6.15 mm\n2 D=5.90 mm\n3 D=6.05 mm\n26/10/15');
  eq('같이 찍힘: LA/Ao', both.laAo, 1.33);
  eq('같이 찍힘: AO', both.ao, 12.3);
  eq('같이 찍힘: 심벽 3개', both.walls, [6.15, 5.9, 6.05]);
  eq('같이 찍힘: 날짜', both.date, '2026-10-15');
  // LVIDd 등 다른 계측은 심벽으로 오인하지 않는다
  const lv = C.parseEchoOverlayText('LVIDd=16.0 mm LVIDs=9.0 mm FS=44%');
  eq('LVIDd 는 심벽 아님', lv.walls, []);
  eq('LVIDd 정상 파싱', lv.lvidd, 16);
  eq('심벽 없는 이미지는 wallMax null', lv.wallMax, null);
  // 회차 패치 — wall1..3 + 판정 안내, 없는 칸은 건드리지 않는다
  const p1 = C.ocrVisitPatch(w, {}, { weight: 4.2 });
  eq('심벽 패치 wall1', p1.patch.wall1, '7.42');
  eq('심벽 패치 wall2', p1.patch.wall2, '5.81');
  eq('심벽 패치 wall3', p1.patch.wall3, '8.36');
  ok('심벽 패치에 wall4 없음', !('wall4' in p1.patch));
  ok('심벽 패치 안내 고위험군', p1.notes.some((n) => n.includes('심벽 두께 최대 8.4 mm') && n.includes('> 8.0 mm 고위험군')), p1.notes.join(' | '));
  ok('심벽만 있으면 LA/Ao 안내 없음', !('la' in p1.patch) && !('ao' in p1.patch));
  // 회차 패치 결과를 모델에 넣으면 B1/B2 자동
  eq('OCR 심벽 8.36 · LA 정상 → HCM B1', C.catStageOf({ disease: 'HCM', wallMax: w.wallMax, laAo: 1.3 }), 'B1');
  eq('OCR 심벽 8.36 · LA 확장 → HCM B2', C.catStageOf({ disease: 'HCM', wallMax: w.wallMax, laAo: 1.75 }), 'B2');
  eq('OCR 심벽 6.15 → HCM B1', C.catStageOf({ disease: 'HCM', wallMax: 6.15, laAo: 1.33 }), 'B1');
  // 노란 글씨 흔한 OCR 혼동 (D→O·0, mm→mn)
  const noisy = C.parseEchoOverlayText('1 D=7.42 mn\n2 O=5.81 mm');
  ok('혼동 글자(mm→mn)도 읽음', noisy.walls.length >= 1 && noisy.walls[0] === 7.42, JSON.stringify(noisy.walls));
}

console.log(`\n${fail ? 'FAILED' : 'PASS'} — ${pass} passed, ${fail} failed`);
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
process.exit(fail ? 1 : 0);
