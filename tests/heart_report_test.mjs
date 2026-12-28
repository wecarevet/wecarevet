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
  eq('병기만으로 다음 검사일을 잡지 않음', m.meta.nextDue, '');
  eq('TR 없음', m.hasTrPh, false);
  eq('TR 없으면 TRPG 추이 없음', m.trends.length, 4);
  ok('LA/Ao 상승 delta', m.trends.some((t) => t.key === 'laAo' && t.delta && t.delta.dir === 'up'));
  match('제목 승모판 질환', m.title, /심장 검사 결과.*승모판/);
  match('B2 심장 크기와 증상', m.conclusion.headline, /심장이 커졌.*심부전 증상은 없/);
  match('다음 초음파 3개월', C.defaultGuide(m.stage, m).bullets.join(' '), /초음파.*3개월/);
  match('좌심방 크기 변화를 쉬운 말로 설명', m.conclusion.paragraphs.join(' '), /피를 받는 좌심방은 지난번보다 커졌/);
  noMatch('결론에 계산식·약어 나열 없음', m.conclusion.paragraphs.join(' '), /LA\/Ao|LVIDDn|MINE score|TRPG/);

  const hcm = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-01-05', weight: 4, laAo: 1.2, lviddn: 1.2, stage: 'HCM' }]) });
  eq('수동 HCM', hcm.stage, 'HCM');
  match('HCM 제목', hcm.title, /비대성 심근증/);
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
  match('TR 카드 출력', htmlTr, /data-testid="heart-trph-card"/);
  match('오른쪽 판막 설명', htmlTr, /오른쪽의? 판막.*거꾸로 새/);
  match('TR 그림 출력', htmlTr, /heart-figure-tr/);
  match('TRPG 한 항목으로 폐고혈압 판정 금지', htmlTr, /압력 차이\(TRPG\) 수치만으로는 폐고혈압이라고 단정할 수 없습니다/);
  noMatch('TRPH 카드 — 아래 표 지칭 없음', htmlTr, /아래 표에서/);
  match('TRPG 46.2 mmHg 측정값 보존', htmlTr, /data-row="trpg".*46\.2<span class="mini"> mmHg/);
  noMatch('PH 미평가 시 가능성 행 없음', htmlTr, /data-row="ph"/);

  // 병기와 폐고혈압 가능성만 기록해도 두 의미를 구분하고 측정하지 않은 값을 보충하지 않는다.
  for (const [grade, explanation] of [
    ['없음', /의심할 만한 소견은 보이지 않/],
    ['낮음', /가능성이 낮/],
    ['중간', /가능성(?:은|이) 중간/],
    ['높음', /가능성이 (?:높|큽)/],
  ]) {
    const phOnly = C.buildHeartReport({
      patient: { ...patient, weight: '' },
      pacs: [{ ...SEVEN[0], requestedAt: '2026-12-26', echoMeasure: { stageOverride: 'C', phGrade: grade } }],
    });
    const html = C.heartReportHtml(phOnly);
    match('C단계 현재 또는 과거 심부전', phOnly.conclusion.headline, /심부전.*(?:적이 있|전에).*지금/);
    match('폐고혈압 명칭', phOnly.conclusion.paragraphs.join(' '), /폐고혈압/);
    match('폐고혈압 가능성 ' + grade, phOnly.conclusion.paragraphs.join(' '), explanation);
    match('폐로 가는 혈관에 대한 설명', html, /폐로 피를 보내는 혈관.*압력/);
    match('TRPH 카드 — 폐고혈압 정의', html, /심장에서 폐로 피를 보내는 혈관의 압력이 높아진 상태입니다\. 이 압력이 높아지면 심장 오른쪽이 평소보다 더 힘껏 일해야 합니다\./);
    noMatch('PH 단독 시 TR 소견·측정값 생성 금지', html, /heart-figure-tr|data-row="(?:trpg|trVmax|trPresent)"/);
    eq('C와 PH만 기록하면 결과표 행도 두 개', [...html.matchAll(/data-row="([^"]+)"/g)].map(x => x[1]), ['stage', 'ph']);
    noMatch('기존 약어 제목·검사실 문구 없음', html, /PH 평가|PH 가능성|기록이 있는 회차/);
    if (grade === '높음') {
      match('가능성과 중증도를 구별', html, /초음파에서 평가한 ‘높음’은 폐고혈압이 있을 가능성을 나타냅니다\. 정확한 상태와 치료 필요 여부는 심장 모양 변화, 수치, 아이 증상을 함께 보고 판단합니다\./);
      noMatch('높음 카드에서 TRPG 보조 문장 중복 없음', html, /단정할 수 없습니다/);
    }
  }

  const plainHtml = C.heartReportHtml(m);
  noMatch('TR 없으면 TR 카드 없음', plainHtml, /data-testid="heart-trph-card"/);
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
  match('제목', plainHtml, /테스트 환자의 심장 검사 결과/);
  match('B2 단계 표시', plainHtml, /data-testid="heart-stage-chip">[^<]*B2/);
  match('상세표에 MINE 6점', plainHtml, /data-row="mine".*>6<span class="mini"> 점/);
  noMatch('외부 script 없음', plainHtml, /<script[^>]+src=/i);
  match('Pretendard 글꼴 link(작성기와 같은 ui.css)', plainHtml, /<link rel="stylesheet" href="fonts\/checkup\/ui\.css">/);
  noMatch('외부 link 없음(로컬 글꼴 외)', plainHtml, /<link[^>]+href="(?!fonts\/checkup\/ui\.css")/i);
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
  match('문자 요약 제목', text, /테스트 환자의 심장 검사 결과/);
  match('문자 요약 좌심방 변화', text, /좌심방은 지난번보다 커졌/);
  match('문자 요약 현재 단계', text, /B2단계/);
  noMatch('문자에 약어 나열 없음', text, /LA\/Ao|LVIDDn|MINE score|TRPG/);
  noMatch('문자 요약에서 자동 재진일 제외', text, /권장일|재진일|2027\.03\.12/);
  noMatch('HTML에서 자동 재진일 제외', plainHtml, /권장일|재진일|2027\.03\.12/);
  const scheduled = C.buildHeartReport({ patient, pacs: SEVEN, manualNextDue: '2027-01-28' });
  match('직접 지정한 재진일만 HTML에 표시', C.heartReportHtml(scheduled), /다음 재진일.*2027\.01\.28/);
  match('직접 지정한 재진일만 문자에 표시', C.heartReportPlainText(scheduled), /다음 재진일은 2027\.01\.28/);
  noMatch('재진일 지정 시 기본 B2 멘트에서 기간 생략', JSON.stringify(C.defaultGuide('B2', scheduled).bullets), /개월/);
  for (const manualNextDue of ['2026-12-12','2026-12-11','2027-02-29','2027-03-32','<b>']) {
    eq('잘못된 재진일 제외 ' + manualNextDue, C.buildHeartReport({ patient, pacs: SEVEN, manualNextDue }).meta.nextDue, '');
  }
  const optional = C.measurementTrend({ key: 'weight', label: '체중', title: '체중 변화', unit: 'kg', digits: 3 }, m.visits);
  const selectedHtml = C.heartReportHtml(m, { trends: [optional] });
  match('선택한 체중 그래프 포함', selectedHtml, /data-metric="weight"/);
  noMatch('선택하지 않은 LA\/Ao 그래프 제외', selectedHtml, /data-metric="laAo"/);
  noMatch('한 번만 기록된 TRPG는 그래프에서 제외', htmlTr, /data-metric="trpg"/);
  eq('결측값 앞뒤를 잇지 않음', geo.path.match(/M/g).length, 2);

  const empty = C.buildHeartReport({ patient, pacs: [] });
  eq('기록 없음 empty', empty.empty, true);
  match('빈 상태 문서', C.heartReportHtml(empty), /심장 검사 기록이 아직 없습니다/);

  const noMeas = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-01', weight: 5.6 }]) });
  eq('측정값 없으면 MINE null', noMeas.mine, null);
  eq('측정값 없으면 추이 없음', noMeas.trends.length, 0);
  noMatch('측정값 없으면 추이 섹션 없음', C.heartReportHtml(noMeas), /class="trends"/);

  const hcmCat = C.buildHeartReport({ patient: { ...patient, species: 'cat', name: '고양이 환자', chronic: 'HCM (경계)' }, pacs: visits([{ date: '2026-11-11', weight: 5.6 }]) });
  eq('진단 텍스트 HCM 반영', hcmCat.stage, 'HCM');
  match('HCM 제목 문구', hcmCat.title, /비대성 심근증/);
  const htmlHcm = C.heartReportHtml(hcmCat);
  noMatch('HCM 계측값이 없으면 참고 기준 생략', htmlHcm, /heart-hcm-criteria/);
  const measuredCat = C.buildHeartReport({ patient: hcmCat.patient, pacs: visits([{ date: '2026-11-11', weight: 5.6, laAo: 1.7, stage: 'HCM' }]) });
  match('HCM 계측값이 있으면 참고 기준 표시', C.heartReportHtml(measuredCat), /heart-hcm-criteria/);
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
  eq('STAGE_GUIDE 단계 목록', Object.keys(C.STAGE_GUIDE), ['N', 'A', 'B1', 'B2', 'C', 'D', 'HCM']);
  eq('STAGE_LIST 7단계', C.STAGE_LIST.map((s) => s.key), ['N', 'A', 'B1', 'B2', 'C', 'D', 'HCM']);

  const mB2 = C.buildHeartReport({ patient, pacs: SEVEN }, { today: '2026-12-14' });
  // 단계별 재검 주기 (안내용)
  const recheck = { A: '6~12개월', B1: '3~6개월', B2: '3개월', C: '1~2개월', D: '수일~수주', HCM: '6개월' };
  for (const [st, want] of Object.entries(recheck)) {
    const g = C.defaultGuide(st, mB2);
    ok(`기본 멘트 ${st} 있음`, Boolean(g));
    eq(`재검 주기 ${st}`, g.recheck, want);
    ok(`${st} 각 안내가 비어 있지 않음`, g.bullets.length >= (st === 'D' ? 2 : 3) && g.bullets.every(line => line.trim()));
    ok(`${st} Q&A 3개`, g.qa.length === 3);
    ok(`${st} 질문마다 답변`, g.qa.every((x) => x.q && x.a.length >= 1));
  }
  // 동적 값 치환
  const b2 = C.defaultGuide('B2', mB2);
  ok('B2 이름 치환', b2.bullets[0].includes('테스트 환자'));

  const ctx = C.guidanceContext(mB2);
  eq('B2 맞춤 안내 호흡수 토큰', ctx.srr, '30');
  eq('B2 LA·Ao·LA/Ao', [ctx.la, ctx.ao, ctx.laAo], ['30', '15', '2.00']);
  eq('B2 LVIDDn·FS·심잡음', [ctx.lviddn, ctx.fs, ctx.murmur], ['1.74', '68', '4/6']);
  eq('B2 판막 기록 없음', ctx.valves, '');
  noMatch('미입력 판막을 정상으로 표현하지 않음', b2.bullets.join(' '), /정상|유의한 역류 없음/);
  eq('B2 측정값이 있는 기준만', mB2.criteria.map(c => c.limit), ['3/6 이상', '1.6 이상', '1.7 이상']);
  match('B2 피모벤단 안내', b2.qa[0].a.join(' '), /피모벤단.*심부전.*늦추/);
  match('B2 Q&A 약 이유', b2.qa[0].q, /왜 약/);
  noMatch('B2 Q&A 간격 중복 없음', b2.qa[2].a.join(' '), /개월/);
  const b1 = C.defaultGuide('B1', mB2);
  match('B1 예방적 심장약 미투여 안내', b1.qa[0].a.join(' '), /미리 약.*근거가 부족.*정기 검사/);
  match('B1 3~6개월 재검 안내', b1.bullets.join(' '), /3~6개월/);
  noMatch('B1 Q&A 간격 중복 없음', b1.qa[2].a.join(' '), /개월/);
  const cc = C.defaultGuide('C', mB2);
  match('C 이뇨제 임의 변경 금지', cc.bullets.join(' '), /이뇨제.*임의로 줄이거나 끊지/);
  match('C 초음파와 1~2개월 재진 구분', cc.bullets.join(' '), /초음파 검사와 별도로.*1~2개월마다 진료/);
  match('C 악화 신호 즉시 내원', cc.qa[1].a.join(' '), /쓰러지면 즉시 응급 진료/);
  match('C Q&A 다제 복용', cc.qa[0].a.join(' '), /피를 내보내도록 돕는 약.*물을 빼는 약/);
  const dd = C.defaultGuide('D', mB2);
  match('D 기존 약으로 증상 조절 어려움', dd.title, /기존 약.*증상을 조절하기 어려운/);
  match('D 응급 진료', dd.qa[0].a.join(' '), /숨쉬기 힘들.*즉시 응급 진료/);
  match('D 짧은 간격 진료', dd.qa[2].a.join(' '), /며칠에서 몇 주 간격/);
  const aa = C.defaultGuide('A', mB2);
  match('A 심잡음·구조 변화 없음', aa.bullets.join(' '), /잡음이 없고.*모양과 크기도 정상/);
  match('A 약물 불필요 안내', aa.qa[0].a.join(' '), /보통은 필요하지 않/);
  match('A 6~12개월', aa.bullets.join(' '), /6~12개월/);
  // 공통 문구에는 획일적인 예후나 단계별 안내와 충돌하는 호흡 기준을 넣지 않는다.
  match('치료 목표', C.PHILOSOPHY.quote, /편하게 숨.*평소처럼/);
  match('상태별 치료 안내', C.PHILOSOPHY.notes.join(' '), /아이마다 다릅니다/);
  noMatch('공통 치료 안내에 단정적인 비율·호흡 기준 없음', C.PHILOSOPHY.notes.join(' '), /1%|98%|35회/);

  // 토큰 치환 규칙
  eq('토큰 치환 기본', C.applyGuideTokens('{name}의 LA/Ao {laAo} ({la}·{ao})', { name: '환자', laAo: '2.00', la: '30', ao: '15' }), '환자의 LA/Ao 2.00 (30·15)');
  eq('없는 토큰은 —', C.applyGuideTokens('LVIDDn {lviddn}', { lviddn: '' }), 'LVIDDn —');

  // 판막 토큰 — 이첨판만 / 삼첨판만 / 둘 다 / 미기록
  const valvesOf = (row) => {
    const m = C.buildHeartReport({ patient, pacs: visits([row]) });
    return C.guidanceContext(m).valves;
  };
  eq('판막 토큰 MR만', valvesOf({ date: '2026-12-12', weight: 7.5, laAo: 1.5, lviddn: 1.5, mr: '경도', murmur: 2 }), '이첨판(승모판) 역류');
  eq('판막 토큰 TR만', valvesOf({ date: '2026-12-12', weight: 7.5, laAo: 1.5, lviddn: 1.5, murmur: 0, tr: true }), '삼첨판 역류');
  eq('판막 토큰 둘 다', valvesOf({ date: '2026-12-12', weight: 7.5, laAo: 1.5, lviddn: 1.5, mr: '중등도', tr: true, trVmax: 3.0 }), '이첨판(승모판)·삼첨판 역류');
  eq('판막 토큰 미기록', valvesOf({ date: '2026-12-12', weight: 7.5, laAo: 1.5, lviddn: 1.5, murmur: 0 }), '');

  // ACVIM A 모델
  const mA = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-12', weight: 7.5, laAo: 1.05, lviddn: 1.3, murmur: 0, stage: 'A' }]) });
  eq('A 병기', mA.stage, 'A');
  match('A 제목', mA.title, /테스트 환자의 심장 검사 결과/);
  match('A 결론', mA.conclusion.headline, /심장병을 의심할 만한 소견은 없.*정기적으로 확인/);
  eq('A MINE 없음', mA.mine, null);
  eq('A hasMmvd false', mA.hasMmvd, false);
  eq('A 녹색 톤', mA.conclusion.tone, 'green');

  // HTML 포함/제외 토글 + 이미지 내장
  const htmlAuto = C.heartReportHtml(mB2, { today: '2026-12-14' });
  match('병기 기본 안내 자동 포함', htmlAuto, /data-testid="heart-guide" data-stage="B2"/);
  eq('자동 Q&A 3장', (htmlAuto.match(/data-testid="heart-qa"/g) || []).length, 3);
  match('철학 카드', htmlAuto, /data-testid="heart-philosophy"/);
  ok('치료 목적 문구', htmlAuto.includes(C.PHILOSOPHY.quote));
  match('철학 카드 서명 — 병원명만', htmlAuto, /<div class="phi-sign">— 위케어동물의료센터<\/div>/);
  noMatch('철학 카드 서명에 심장진료팀 없음', htmlAuto, /심장진료팀/);
  // 초음파 사진 카드 — 짧은 쪽 카드 아래 검정 틈 방지(카드 배경은 캡션색, 사진은 contain 으로 잘림 금지)
  ok('초음파 카드 배경 = 캡션색(검정 틈 없음)', /\.echo-img \{[^}]*background: #f3f8fd;/.test(htmlAuto));
  ok('초음파 카드 세로 flex(캡션 하단 정렬)', /\.echo-img \{[^}]*display: flex;[^}]*flex-direction: column;/.test(htmlAuto));
  ok('초음파 사진 contain(잘림 금지)', /\.echo-img img \{[^}]*object-fit: contain;/.test(htmlAuto));
  noMatch('초음파 사진 cover 사용 안 함', htmlAuto, /\.echo-img img \{[^}]*object-fit: cover/);
  ok('두 장일 때 사진 상자 4:3 고정', htmlAuto.includes('.echo-imgs:not(.one) .echo-img img { aspect-ratio: 4 / 3; }'));
  ok('캡션 flex:1 가운데 정렬', /\.echo-img figcaption \{[^}]*flex: 1;[^}]*display: flex;[^}]*align-items: center;[^}]*justify-content: center;/.test(htmlAuto));
  ok('모바일 1열은 원본 비율', htmlAuto.includes('@media screen and (max-width: 420px) { .echo-imgs { grid-template-columns: minmax(0, 1fr); } .echo-imgs:not(.one) .echo-img img { aspect-ratio: auto; } }'));
  noMatch('획일적인 예후 없음', htmlAuto, /나머지 98%/);
  match('B2 수면호흡수 연락 기준 30회', htmlAuto, /data-testid="heart-srr">1분에 30회를 넘거나 평소보다 5회 이상/);
  noMatch('B2 35회 혼용 방지', htmlAuto, /35회/);
  match('A 수면호흡수 연락 기준 35회', C.heartReportHtml(mA), /data-testid="heart-srr">1분에 35회를 넘거나 평소보다 5회 이상/);
  const htmlOff = C.heartReportHtml(mB2, { guide: null });
  noMatch('guide null → 단계 안내 없음', htmlOff, /data-testid="heart-guide"/);
  noMatch('guide null → Q&A 없음', htmlOff, /data-testid="heart-qa"/);
  noMatch('guide null → 철학 없음', htmlOff, /data-testid="heart-philosophy"/);
  const gCustom = { ...C.defaultGuide('B1', mB2), bullets: ['직접 고친 안내'], qa: [{ q: '직접 질문', a: ['직접 답변'] }] };
  const htmlCustom = C.heartReportHtml(mB2, { guide: gCustom });
  match('직접 고친 안내 렌더', htmlCustom, /직접 고친 안내/);
  match('직접 고친 Q&A 렌더', htmlCustom, /Q\. 직접 질문/);
  ok('직접 안내면 기본 B2 문구 없음', !htmlCustom.includes(b2.bullets[0]));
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
  eq('윤년 검증', C.parseEchoDate('2026-02-29'), null);
  eq('환자 생년월일 제외', C.parseEchoDate('DOB: 2018-09-09'), null);
  eq('검사일 우선', C.parseEchoDate('DOB:2018-09-09\nStudyDate:26/11/08'), '2026-11-08');
  eq('다른 날짜 혼재 시 적용 보류', C.parseEchoDate('26/11/08\n26/12/03'), null);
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
  eq('고양이 최대 두께 추이', mCat.trends.find(t => t.key === 'wallMax')?.filled, 2);
  const gap = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{...CAT_ROWS[0], wall2: '', wall3: 6.12}]) });
  eq('고양이 측정 위치 보존', [gap.latest.wall2, gap.latest.wall3], [null,6.12]);
  eq('고양이: 측정 두께 목록', mCat.latest.walls, [7.4, 5.8, 8.4]);
  eq('고양이 B2 재진일 기본값 없음', mCat.meta.nextDue, '');
  eq('고양이: 제목', mCat.title, '고양이 환자의 심장 검사 결과 · 비대성 심근증(HCM)');
  match('고양이: 결론에서 B2 위험과 증상 구분', mCat.conclusion.headline, /합병증.*위험.*아직 심부전 증상은 없습니다/);
  const catSummary = mCat.conclusion.paragraphs.join(' ');
  match('고양이: 실제 측정한 최대 두께', catSummary, /심장 근육이 가장 두꺼운 곳은 8\.4 mm/);
  match('고양이: 고위험 두께이면 주의 안내', catSummary, /많이 두꺼워져 더 자주 살펴/);
  eq('고양이: LA/Ao 측정값 유지', mCat.latest.laAo, 1.75);
  match('고양이: 좌심방이 더 커져 기준에 해당', catSummary, /좌심방은 지난번보다 커졌고, 이번에도 기준보다 큰 상태/);
  noMatch('고양이: MINE 문단 없음', catSummary, /MINE/);
  match('고양이: 수면 중 호흡 확인과 연락', mCat.conclusion.points.join(' '), /잠들었을 때 1분 동안.*숨.*1분에 30회.*병원에 연락/);
  ok('고양이: 35회 안내 없음', !mCat.conclusion.points.some((p) => p.includes('35회')));
  ok('고양이: 추이에 LVIDDn 없음', !mCat.trends.some((t) => t.key === 'lviddn'));
  ok('고양이: 좌심방 크기, 수축과 혈류 추이', ['laAo', 'fs', 'e'].every(k => mCat.trends.some(t => t.key === k)), mCat.trends.map((t) => t.key).join(','));

  // 단계별 안내 멘트 — 고양이 HCM
  const gB2 = C.defaultGuide('B2', mCat);
  eq('고양이 안내 라벨', gB2.label, 'HCM B2');
  eq('고양이 B2 재검', gB2.recheck, '3개월');
  const guideB2 = gB2.bullets.join(' ');
  match('고양이 B2 질환 설명', guideB2, /비대성 심근증.*심장 근육.*두꺼워/);
  match('고양이 B2 좌심방 문구', guideB2, /왼쪽 윗방.*좌심방이 커진/);
  noMatch('고양이 B2 설명에 계측 약어나 미입력 토큰 없음', guideB2, /LA\/Ao|LVIDD[nN]|FS |[{][a-zA-Z]+[}]/);
  match('고양이 B2 혈전 예방약 고려', guideB2, /혈전을 예방하는 약이 필요할 수/);
  match('고양이 B2 약을 고려하는 이유', gB2.qa[0].a.join(' '), /좌심방이 커지면.*혈전.*예방약이 필요한지/);
  const emergency = gB2.qa[1].a.join(' ');
  match('고양이 Q&A 수면호흡수 30회', emergency, /잠들었을 때.*1분.*30회.*병원에 연락/);
  match('고양이 Q&A 응급 신호(개구호흡·뒷다리·발 차가움)', emergency, /입을 벌리고 숨.*즉시 병원.*뒷다리를 못 쓰거나 발이 차가워.*응급/);
  match('고양이 Q&A 혈전이 혈관을 막을 때', gB2.qa[0].a.join(' '), /혈전이 혈관을 막으면.*다리를 못 쓰/);
  // B1 안내에는 실제 좌심방 측정값이 정상 범위인 경우에만 정상 안내가 있어야 한다.
  const mCatB1 = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([CAT_ROWS[0]]) });
  const gB1 = C.defaultGuide('B1', mCatB1);
  eq('고양이 B1 측정값', mCatB1.latest.laAo, 1.3);
  match('고양이 B1 LA 정상 기준', gB1.title, /좌심방.*정상/);
  const missingLA = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{date:'2026-11-20', wall1:6.1}]) });
  noMatch('좌심방 미측정 시 정상 단정 금지', C.defaultGuide('B1', missingLA).title, /정상/);
  noMatch('좌심방 확대 시 정상 단정 금지', C.defaultGuide('B1', mCat).title, /정상/);
  match('고양이 B1 예방적 심장약 미투여', gB1.bullets.join(' '), /보통은 바로 약을 시작하지 않/);
  ok('고양이 B1 3~6개월 재검', gB1.recheck === '3~6개월' && gB1.bullets.join(' ').includes('3~6개월'));
  match('고양이 B1 Q&A 개별 평가', gB1.qa[0].a.join(' '), /심장 근육.*다른 검사 결과.*약이 필요한지/);
  const gA = C.defaultGuide('A', mCat);
  ok('고양이 A 정기검사', gA.title.includes('정기 검사로') && gA.recheck === '6~12개월' && gA.bullets.join(' ').includes('심장 소리'));
  const gC = C.defaultGuide('C', mCat);
  match('고양이 C 울혈성 심부전 문구', gC.bullets.join(' '), /폐 안이나 폐 주변에 물이 차서.*이뇨제.*임의로 줄이거나 끊지/);
  ok('고양이 C 1~2개월 재진', gC.recheck === '1~2개월' && gC.bullets.join(' ').includes('1~2개월'));
  match('고양이 C 수면호흡수 30회 관리', gC.qa[1].a.join(' '), /잘 때.*1분에 30회.*바로 병원에 연락/);
  match('고양이 C Q1 여러 약의 역할', gC.qa[0].a.join(' '), /약마다.*이뇨제를 줄이거나 끊으면.*다시 물이/);
  const gD = C.defaultGuide('D', mCat);
  ok('고양이 D 난치성 문구', gD.title.includes('증상을 조절하기 어려워') && gD.recheck.includes('수일~수주'));
  match('고양이 D 응급 시 지체 없이', gD.bullets.join(' '), /입을 벌리고 숨.*쓰러지는.*뒷다리를 못 쓰는.*지체 없이 병원/);
  eq('고양이 단계별 재검 서로 다름', new Set(['A', 'B1', 'B2', 'C', 'D'].map((s) => C.defaultGuide(s, mCat).recheck)).size, 5);
  eq('고양이 단계별 첫 질문 서로 다름', new Set(['B1', 'B2', 'C', 'D'].map((s) => C.defaultGuide(s, mCat).qa[0].q)).size, 4);

  // 안내 템플릿 정보·개 35회와 구분
  eq('guideTemplateInfo 고양이 B2', C.guideTemplateInfo('B2', mCat), { label: 'HCM B2', recheck: '3개월', useCat: true });
  const mDog = C.buildHeartReport({ patient, pacs: SEVEN }, { today: '2026-12-14' });
  const dogHtml = C.heartReportHtml(mDog, { today: '2026-12-14' });
  eq('guideTemplateInfo 개 B2', C.guideTemplateInfo('B2', mDog), { label: 'ACVIM B2', recheck: '3개월', useCat: false });
  noMatch('개 공통 안내에서 단계별 기준과 겹치는 숫자 없음', C.PHILOSOPHY.notes.join(' '), /(?:30|35)(?:회|번)/);
  match('고양이 안내 30회와 응급 증상', C.CAT_PHILOSOPHY.notes.join(' '), /1분에 30번.*병원에 연락.*입을 벌리고 숨.*뒷다리.*응급/);

  // 고양이 보고서 HTML
  const htmlCat = C.heartReportHtml(mCat, { today: '2026-12-26' });
  match('고양이: 단계 안내 data-stage', htmlCat, /data-testid="heart-guide" data-stage="B2"/);
  match('고양이: 인용구 작가', htmlCat, /Charles Dickens \(찰스 디킨스\)/);
  match('고양이: 인용구 영문', htmlCat, /“What greater gift than the love of a cat\./);
  match('고양이: 인용구 한글', htmlCat, /“고양이의 사랑보다 더 큰 선물이 있을까\./);
  match('고양이: SRR 30회 카드', htmlCat, /data-testid="heart-srr">1분에 30회를 넘거나 평소보다 5회 이상 늘면 병원에 연락/);
  noMatch('고양이: SRR 35회 없음', htmlCat, /35회/);
  match('고양이: 고양이 응급 증상(동맥혈전색전증)', htmlCat, /data-testid="heart-monitoring".*뒷다리를 못 쓰거나.*발이 차가워/s);
  match('고양이: HCM 참고 기준 제목', htmlCat, /비대성 심근증\(HCM\) 참고 기준/);
  match('고양이: 심벽 두께 기준 행', htmlCat, /비대 의심 ≥ 6\.0 · 고위험 &gt; 8\.0 mm/);
  match('고양이: 측정 심장 근육 두께 요약', htmlCat, /측정된 심장 근육 두께: 7\.4 · 5\.8 · 8\.4 mm — 최대 <b>8\.4 mm<\/b> \(고위험군\)/);
  match('고양이: 질환 설명 카드', htmlCat, /비대성 심근증은 심장 근육이 두꺼워지는 병입니다/);
  match('고양이: 병기 칩 HCM B2', htmlCat, /data-testid="heart-stage-chip">\s*HCM B2/);
  match('고양이: 좌심방 정상, 경계, 확대 기준', htmlCat, /정상 ≤ 1\.5 · 1\.5~1\.6 경계 · ≥ 1\.6 확장/);
  match('고양이: 수치 하나만으로 심한 정도를 단정하지 않음', htmlCat, /숫자 하나로 병이 얼마나 심한지 알 수는 없습니다/);
  // 측정값은 설명과 중복하지 않고 표에서 원래 단위와 함께 확인한다.
  const catRow = key => htmlCat.split('data-row="' + key + '"')[1]?.split('</tr>')[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  match('고양이: 좌심방 측정값', catRow('la'), /좌심방.*15\.6 mm 21\.0 mm/);
  match('고양이: 대동맥 측정값', catRow('ao'), /대동맥.*12\.0 mm 12\.0 mm/);
  match('고양이: 비율 변화', catRow('laAo'), /LA\/Ao.*1\.30 1\.75/);
  match('고양이: 근육 두께 변화', catRow('wallMax'), /심장 근육 두께.*6\.1 mm 8\.4 mm/);
  match('고양이: 수축 정도', catRow('fs'), /FS.*44 % 44 %/);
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
  const dogB1 = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-12', weight: 7.55, stage: 'B1', laAo: 1.30, lviddn: 1.45 }]) });
  match('개 B1 보고서 35회 유지', C.heartReportHtml(dogB1), /data-testid="heart-srr">1분에 35회를 넘거나 평소보다 5회 이상 늘면 병원에 연락/);
  match('개 B1 결론 35회 유지', dogB1.conclusion.points.join(' '), /1분에 35회를 넘거나/);
  match('개 B2 안내에 별도 기준이 있으면 30회 적용', dogHtml, /1분에 30회를 넘거나 평소보다 빨라지면 연락/);
  match('개 B2 카드에서도 30회 적용', dogHtml, /data-testid="heart-srr">1분에 30회를 넘거나/);
  noMatch('개 B2 호흡 기준 중복 금지', dogHtml, /35회/);

  // DCM · RCM
  const mDcm = C.buildHeartReport({ patient: catPatient({ heartDisease: 'DCM' }), pacs: catVisits(CAT_ROWS) }, { today: '2026-12-26' });
  eq('DCM 질환', mDcm.disease, 'DCM');
  eq('DCM 제목', mDcm.title, '고양이 환자의 심장 검사 결과 · 확장형 심근병증(DCM)');
  match('DCM 설명 문단', C.defaultGuide('B2', mDcm).bullets.join(' '), /확장형 심근병증\(DCM\).*심장이 수축하는 힘이 약해.*피를 보내기 어려워/);
  eq('DCM 안내 라벨', C.defaultGuide('B2', mDcm).label, 'DCM B2');
  const htmlDcm = C.heartReportHtml(mDcm);
  match('DCM 참고 기준 제목', htmlDcm, /확장형 심근병증\(DCM\) 참고 기준/);
  noMatch('DCM 은 HCM 예후 카드 없음', htmlDcm, /data-testid="heart-prognosis"/);
  const mRcm = C.buildHeartReport({ patient: catPatient({ heartDisease: 'RCM' }), pacs: catVisits(CAT_ROWS) }, { today: '2026-12-26' });
  eq('RCM 제목', mRcm.title, '고양이 환자의 심장 검사 결과 · 제한형 심근병증(RCM)');
  match('RCM 설명 문단', C.defaultGuide('B2', mRcm).bullets.join(' '), /제한형 심근병증\(RCM\).*심장.*받아들이/);
  match('RCM 병기 칩', C.heartReportHtml(mRcm), /data-testid="heart-stage-chip">\s*RCM B2/);

  // 고양이 A · C · D 모델과 재검 간격
  const mCatA = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{ date: '2026-11-20', la: 14.4, ao: 12.0, lvidd: 15.0, lvids: 9.0, wall1: 5.1, stage: 'A' }]) }, { today: '2026-12-26' });
  eq('고양이 A 병기', mCatA.stage, 'A');
  match('고양이 A headline', mCatA.conclusion.headline, /심장병을 의심할 만한 소견은 없습니다.*정기적으로 확인/);
  eq('고양이 A 재진일 기본값 없음', mCatA.meta.nextDue, '');
  eq('고양이 A 안내 라벨', C.defaultGuide('A', mCatA).label, 'HCM A');
  const mCatC = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{ date: '2026-11-20', la: 21.0, ao: 12.0, wall1: 7.4, signs: true }]) }, { today: '2026-12-26' });
  eq('고양이 C 병기', mCatC.stage, 'C');
  eq('고양이 C 재진일 기본값 없음', mCatC.meta.nextDue, '');
  match('고양이 C headline', mCatC.conclusion.headline, /숨이 차거나.*혈관을 막는.*겪고 있거나.*전에 겪은 적이/);
  const mCatD = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{ date: '2026-11-20', la: 21.0, ao: 12.0, wall1: 7.4, signs: true, refractory: true }]) }, { today: '2026-12-26' });
  eq('고양이 D 병기', mCatD.stage, 'D');
  eq('고양이 D 재진일 기본값 없음', mCatD.meta.nextDue, '');
  // 수동 병기(HCM)는 고양이에서도 예전처럼 HCM 카드 경로를 탄다
  const mCatHcm = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{ date: '2026-11-20', la: 21.0, ao: 12.0, wall1: 7.4, stage: 'HCM' }]) }, { today: '2026-12-26' });
  eq('고양이 수동 HCM 병기', mCatHcm.stage, 'HCM');
  eq('고양이 수동 HCM 제목', mCatHcm.title, '고양이 환자의 심장 검사 결과 · 비대성 심근증(HCM)');
  match('고양이 수동 HCM 병기 칩', C.heartReportHtml(mCatHcm), /data-testid="heart-stage-chip">\s*HCM\s*</);

  // 평문·파일 이름(고양이)
  const txtCat = C.heartReportPlainText(mCat, { today: '2026-12-26' });
  match('고양이 문자 요약 제목과 단계', txtCat, /심장 검사 결과 · 비대성 심근증\(HCM\)\n2026\.11\.20 · B2단계/);
  match('고양이 문자 요약 심벽 두께', txtCat, /심장 근육이 가장 두꺼운 곳은 8\.4 mm/);
  noMatch('고양이 문자 요약 MINE 없음', txtCat, /MINE score 2/);
  eq('고양이 파일 이름', C.heartReportFilename(mCat), '고양이환자_심장보고서_2026-11-20.html');
}

// ═══════════════════════════════════════════════════════════════
// 4.6 OCR — 고양이 심벽 두께 "1 D=7.42 mm · 2 D=5.81 mm · 3 D=8.36 mm"
// ═══════════════════════════════════════════════════════════════
{
  const w = C.parseEchoOverlayText('1 D=7.42 mm\n2 D=5.81 mm\n3 D=8.36 mm');
  const gap = C.parseEchoOverlayText('1 D=7.42 mm\n3 D=8.36 mm');
  eq('OCR에서 빠진 심벽 위치를 보존', gap.walls, [7.42, null, 8.36]);
  eq('D3만 확인된 값을 D2에 넣지 않음', C.ocrVisitPatch(gap).patch, { wall1: '7.42', wall3: '8.36' });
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

// ═══════════════════════════════════════════════════════════════
// 4.7 동반 진단 — 병기 + 폐고혈압 · 삼첨판 부전 (복합 진단)
// ═══════════════════════════════════════════════════════════════
{
  // 정리 · 별칭 · 순서
  eq('동반 진단 기본 후보 앞 두 개', C.COMORBID_PRESETS.slice(0, 2), ['폐고혈압', '삼첨판 부전']);
  eq('동반 진단 PH 별칭', C.normalizeComorbidityLabel('PH'), '폐고혈압');
  eq('동반 진단 TR 별칭', C.normalizeComorbidityLabel('TR'), '삼첨판 부전');
  eq('동반 진단 띄어쓰기 없는 표기', C.normalizeComorbidityLabel(' 삼첨판부전 '), '삼첨판 부전');
  eq('동반 진단 괄호 약어', C.normalizeComorbidityLabel('폐고혈압(PH)'), '폐고혈압');
  eq('동반 진단 빈 값', C.normalizeComorbidityLabel(' + '), '');
  eq('동반 진단 중복 제거', C.normalizeComorbidities(['폐고혈압', '폐고혈압', '', '심방세동']), ['폐고혈압', '심방세동']);
  eq('동반 진단 정렬(기본 후보 먼저)', C.sortComorbidities(['심방세동', '삼첨판 부전', '폐고혈압']), ['폐고혈압', '삼첨판 부전', '심방세동']);
  eq('동반 진단 8개 제한', C.normalizeComorbidities(['a','b','c','d','e','f','g','h','i']).length, 8);

  // 기록 연동 규칙 — TRPG 수치만으로 폐고혈압을 붙이지 않는다
  eq('TRPG 수치만으로는 폐고혈압 없음', C.visitComorbidities({ trPresent: true, trVmax: 3.4, trpg: 46.2 }), ['삼첨판 부전']);
  eq('TR Vmax>0 → 삼첨판 부전', C.visitComorbidities({ trVmax: 2.8 }), ['삼첨판 부전']);
  eq('trPresent → 삼첨판 부전', C.visitComorbidities({ trPresent: true }), ['삼첨판 부전']);
  eq('PH 가능성 낮음 → 폐고혈압 없음', C.visitComorbidities({ trVmax: 3.4, phGrade: '낮음' }), ['삼첨판 부전']);
  eq('PH 가능성 없음 → 폐고혈압 없음', C.visitComorbidities({ phGrade: '없음' }), []);
  eq('PH 가능성 중간 → 폐고혈압', C.visitComorbidities({ phGrade: '중간' }), ['폐고혈압']);
  eq('PH 가능성 높음 → 폐고혈압', C.visitComorbidities({ phGrade: '높음' }), ['폐고혈압']);
  eq('직접 선택 + 연동 합침', C.visitComorbidities({ comorbidities: ['삼첨판 부전'], phGrade: '높음' }), ['폐고혈압', '삼첨판 부전']);
  eq('phGradeFromTrpg 여전히 미평가', C.phGradeFromTrpg(60), '');

  const withComorb = (extra = {}, base = {}) => C.buildHeartReport({
    patient,
    pacs: visits([{ date: '2026-12-12', weight: 7.55, laAo: 2.0, lviddn: 1.74, fs: 68, e: 0.98, mr: '중등도', ...base }])
      .map((p, i) => (i === 0 ? { ...p, echoMeasure: { ...p.echoMeasure, ...extra } } : p)),
  }, { today: '2026-12-14' });

  // B2 + 폐고혈압 + 삼첨판 부전 — 제목·배지·판정 카드·카톡 문구·파일명
  const m = withComorb({ comorbidities: ['삼첨판 부전', '폐고혈압'] });
  eq('복합 진단 병기 B2', m.stage, 'B2');
  eq('복합 진단 목록 순서', m.comorbidities, ['폐고혈압', '삼첨판 부전']);
  eq('복합 진단 문자열', m.diagnosis, 'B2 + 폐고혈압 + 삼첨판 부전');
  eq('복합 진단 제목', m.title, '테스트 환자의 심장 검사 결과 · 승모판 질환 · B2 + 폐고혈압 + 삼첨판 부전');
  const html = C.heartReportHtml(m);
  match('복합 진단 판정 배지', html, /data-testid="heart-stage-chip">\s*B2 \+ 폐고혈압 \+ 삼첨판 부전\s*</);
  match('복합 진단 문서 제목', html, /<title>테스트 환자의 심장 검사 결과 · 승모판 질환 · B2 \+ 폐고혈압 \+ 삼첨판 부전<\/title>/);
  match('복합 진단 요약 배지', html, /data-testid="heart-comorbid-summary"[\s\S]*?폐고혈압[\s\S]*?삼첨판 부전/);
  match('복합 진단 TR 그림', html, /heart-figure-tr/);
  match('복합 진단 TRPH 카드', html, /data-testid="heart-trph-card"/);
  match('폐고혈압 동반 설명', m.conclusion.paragraphs.join(' '), /폐고혈압이 동반되어 있습니다/);
  match('삼첨판 부전 설명', m.conclusion.paragraphs.join(' '), /삼첨판 역류.*삼첨판 부전/);
  const text = C.heartReportPlainText(m, { today: '2026-12-14' });
  match('카톡 문구 제목 복합 진단', text, /테스트 환자의 심장 검사 결과 · 승모판 질환 · B2 \+ 폐고혈압 \+ 삼첨판 부전/);
  match('카톡 문구 단계 줄 복합 진단', text, /\n2026\.12\.12 · B2 \+ 폐고혈압 \+ 삼첨판 부전\n/);
  eq('파일명 복합 진단', C.heartReportFilename(m), '테스트환자_심장보고서_2026-12-12_B2+폐고혈압+삼첨판부전.html');

  // 선택 해제 — 폐고혈압만/삼첨판 부전만/없음
  const phOnlyC = withComorb({ comorbidities: ['폐고혈압'] });
  eq('폐고혈압만', phOnlyC.diagnosis, 'B2 + 폐고혈압');
  match('폐고혈압만 TRPH 카드 제목', C.heartReportHtml(phOnlyC), /폐고혈압이란 무엇인가요/);
  const trOnlyC = withComorb({ comorbidities: ['삼첨판 부전'] });
  eq('삼첨판 부전만', trOnlyC.diagnosis, 'B2 + 삼첨판 부전');
  noMatch('폐고혈압 없으면 폐고혈압 문구 없음', trOnlyC.title + C.heartReportHtml(trOnlyC), /폐고혈압/);
  match('삼첨판 부전만 TRPH 카드', C.heartReportHtml(trOnlyC), /오른쪽의 판막\(삼첨판\)은 피가 한 방향으로 흐르도록 여닫히는 문/);
  const noneC = withComorb({});
  eq('동반 진단 없으면 빈 배열', noneC.comorbidities, []);
  eq('동반 진단 없으면 진단 없음', noneC.diagnosis, '');
  eq('동반 진단 없으면 기존 제목', noneC.title, '테스트 환자의 심장 검사 결과 · 승모판 질환');
  eq('동반 진단 없으면 기존 파일명', C.heartReportFilename(noneC), '테스트환자_심장보고서_2026-12-12.html');
  match('동반 진단 없으면 기존 카톡 단계', C.heartReportPlainText(noneC), /\n2026\.12\.12 · B2단계\n/);
  noMatch('동반 진단 없으면 요약 배지 없음', C.heartReportHtml(noneC), /heart-comorbid-summary/);
  eq('동반 진단 없는 회차는 빈 배열', noneC.visits[0].comorbidities, []);

  // 하위 호환 — 필드 없는 옛 기록: trPresent·phGrade 에서 연동
  const legacyTr = withComorb({ trPresent: true, trVmax: 3.4 });
  eq('구 기록 TR → 삼첨판 부전', legacyTr.comorbidities, ['삼첨판 부전']);
  eq('구 기록 TR 진단', legacyTr.diagnosis, 'B2 + 삼첨판 부전');
  noMatch('구 기록 TRPG 로 폐고혈압 자동 단정 금지', legacyTr.title + ' ' + legacyTr.diagnosis, /폐고혈압/);
  noMatch('구 기록 TRPG 폐고혈압 동반 설명 없음', legacyTr.conclusion.paragraphs.join(' '), /폐고혈압이 (?:동반|있을 가능성은)/);
  const legacyPh = withComorb({ phGrade: '중간' });
  eq('구 기록 PH 중간 → 폐고혈압', legacyPh.comorbidities, ['폐고혈압']);
  eq('구 기록 PH 중간 진단', legacyPh.diagnosis, 'B2 + 폐고혈압');
  const legacyLow = withComorb({ trPresent: true, trVmax: 3.4, phGrade: '낮음' });
  eq('구 기록 PH 낮음은 폐고혈압 미포함', legacyLow.comorbidities, ['삼첨판 부전']);
  noMatch('PH 낮음에는 폐고혈압 동반 진단 없음', legacyLow.title, /폐고혈압/);

  // 직접 입력 — 어떤 동반 진단이든 자유롭게
  const custom = withComorb({ comorbidities: ['심방세동'] });
  eq('직접 입력 동반 진단 진단명', custom.diagnosis, 'B2 + 심방세동');
  match('직접 입력 판정 카드 배지', C.heartReportHtml(custom), /heart-comorbid-summary[\s\S]*?심방세동/);
  match('직접 입력 결론 한 줄', custom.conclusion.paragraphs.join(' '), /동반 진단은 심방세동입니다/);
  eq('직접 입력 파일명', C.heartReportFilename(custom), '테스트환자_심장보고서_2026-12-12_B2+심방세동.html');
  const multiCustom = withComorb({ comorbidities: ['폐수종', '심방세동', '복수'] });
  eq('복수 직접 입력 순서', multiCustom.comorbidities, ['심방세동', '폐수종', '복수']);
  eq('복수 직접 입력 진단', multiCustom.diagnosis, 'B2 + 심방세동 + 폐수종 + 복수');

  // 고양이 HCM — HCM B2 + 폐고혈압
  const catC = C.buildHeartReport({ patient: catPatient(), pacs: catVisits(CAT_ROWS)
    .map((p, i) => i === 1 ? { ...p, echoMeasure: { ...p.echoMeasure, phGrade: '높음' } } : p) }, { today: '2026-12-26' });
  eq('고양이 동반 진단', catC.comorbidities, ['폐고혈압']);
  eq('고양이 복합 진단', catC.diagnosis, 'HCM B2 + 폐고혈압');
  match('고양이 복합 제목', catC.title, /고양이 환자의 심장 검사 결과 · 비대성 심근증\(HCM\) · B2 \+ 폐고혈압/);
  match('고양이 복합 배지', C.heartReportHtml(catC), /data-testid="heart-stage-chip">\s*HCM B2 \+ 폐고혈압\s*</);
  match('고양이 복합 카톡 줄', C.heartReportPlainText(catC, { today: '2026-12-26' }), /\n2026\.11\.20 · HCM B2 \+ 폐고혈압\n/);

  // 이스케이프 — 직접 입력한 동반 진단도 HTML 에 그대로 넣지 않는다
  const evilC = withComorb({ comorbidities: ['<b>위험</b>'] });
  const evilHtml = C.heartReportHtml(evilC);
  ok('동반 진단 HTML 이스케이프', !evilHtml.includes('<b>위험</b>') && evilHtml.includes('&lt;b&gt;위험&lt;/b&gt;'));
  eq('동반 진단 파일명 안전 문자', C.heartReportFilename(evilC), '테스트환자_심장보고서_2026-12-12_B2+b위험b.html');
}

// ═══════════════════════════════════════════════════════════════
// 4.8 정상 병기 (N) — 심장병 소견 없음 (개 · 고양이 · 동반 진단 · 파일명 · 안내문)
// ═══════════════════════════════════════════════════════════════
{
  const mN = C.buildHeartReport({ patient, pacs: visits([
    { date: '2026-12-12', weight: 7.55, laAo: 1.20, lviddn: 1.40, fs: 55, e: 0.70, murmur: 0, stage: 'N' },
  ]) }, { today: '2026-12-28' });
  eq('정상 병기 N', mN.stage, 'N');
  eq('정상 병기 설명', mN.stageDesc, '정상 — 심장 구조·기능 정상 범위 (이상 소견 없음)');
  eq('정상 제목 — 병명 없음', mN.title, '테스트 환자의 심장 검사 결과');
  eq('정상 주 진단명', mN.diagnosisMain, '정상');
  eq('정상 동반 진단 없음', mN.diagnosis, '');
  eq('정상 hasMmvd false', mN.hasMmvd, false);
  eq('정상 MINE 없음', mN.mine, null);
  eq('정상 톤 green', mN.conclusion.tone, 'green');
  match('정상 요약 — 정상 범위', mN.conclusion.headline, /심장 구조와 기능이 정상 범위입니다/);
  match('정상 요약 — 소견 없음', mN.conclusion.headline, /심장병을 의심할 소견은 보이지 않았/);
  match('정상 결론 정기 검진 안내', mN.conclusion.points.join(' '), /정기 검진.*심장 소리/);
  eq('정상은 자동 재검 간격 없음(null)', mN.meta.months, null);
  eq('정상은 자동 재진일 없음', mN.meta.nextDue, '');
  eq('정상 파일명', C.heartReportFilename(mN), '테스트환자_심장보고서_2026-12-12_정상.html');
  const gN = C.defaultGuide('N', mN);
  ok('정상 기본 멘트 있음', Boolean(gN));
  eq('정상 라벨', gN.label, '정상');
  eq('정상 재검 주기 비움', gN.recheck, '');
  match('정상 안내 제목', gN.title, /심장 구조와 기능이 정상 범위/);
  match('정상 안내 — 구조·기능 정상', gN.bullets.join(' '), /심장 크기와 판막, 수축 기능이 모두 정상 범위/);
  match('정상 안내 — 정기적으로 심장 소리 확인', gN.bullets.join(' '), /정기적으로 심장 소리를 확인/);
  noMatch('정상 안내 — 12개월 자동 일정 없음', gN.bullets.join(' ') + ' ' + gN.qa.map(x => x.a.join(' ')).join(' '), /12개월/);
  ok('정상 Q&A — 별도 심장 재검 필요 없음 · 정기 건강검진 안내',
    gN.qa[2].a.join(' ').includes('별도 심장 재검은 필요하지 않습니다') && gN.qa[2].a.join(' ').includes('정기 건강검진 때')
    && gN.qa[2].a.join(' ').includes('새 심잡음이 들리거나 호흡·활동량이 달라지면'));
  ok('정상 Q&A 3개', gN.qa.length === 3 && gN.qa.every((x) => x.q && x.a.length >= 1));
  noMatch('정상 안내에 토큰 없음', gN.bullets.join(' '), /[{][a-zA-Z]+[}]/);
  eq('정상 guideTemplateInfo (개)', C.guideTemplateInfo('N', mN), { label: '정상', recheck: '', useCat: false });
  const htmlN = C.heartReportHtml(mN, { today: '2026-12-28' });
  match('정상 병기 배지', htmlN, /data-testid="heart-stage-chip">\s*정상\s*</);
  match('정상 판정 카드 green', htmlN, /class="card verdict tone-green"/);
  noMatch('정상 — ACVIM A 라벨 없음', htmlN, /ACVIM/);
  noMatch('정상 — 승모판 질환명 없음', htmlN, /승모판 질환/);
  noMatch('정상 — MMVD 그림 없음', htmlN, /heart-figure-mmvd/);
  match('정상 — 정상 심장 그림', htmlN, /heart-figure-normal/);
  noMatch('정상 — MMVD 기준표·MINE 표 없음', htmlN, /heart-b2-criteria|heart-mine-table/);
  match('정상 — 단계 안내 N', htmlN, /data-testid="heart-guide" data-stage="N"/);
  match('정상 — 안내 칩 green', htmlN, /<span class="stage-chip chip-green">정상<\/span>/);
  match('정상 — 정상 심장 관리 목적', htmlN, /정상 심장 관리의 목적/);
  noMatch('정상 — 심장병 치료 목적 없음', htmlN, /심장병 치료의 목적/);
  noMatch('정상 — HCM 예후 없음', htmlN, /heart-prognosis/);
  match('정상 — 서명 병원명 유지', htmlN, /<div class="phi-sign">— 위케어동물의료센터<\/div>/);
  noMatch('정상 — 심장진료팀 없음', htmlN, /심장진료팀/);
  noMatch('정상 — 위험군·소인 라벨 없음', htmlN, /위험군|소인/);
  match('정상 비교표 — 정상 표기', htmlN, /data-row="stage">.*?>정상<\/td>/);
  noMatch('정상 비교표 — N단계 없음', htmlN, /N단계/);
  match('정상 카톡 단계 줄', C.heartReportPlainText(mN, { today: '2026-12-28' }), /\n2026\.12\.12 · 정상\n/);

  // 정상 + 동반 진단
  const mNC = C.buildHeartReport({ patient, pacs: visits([
    { date: '2026-12-12', weight: 7.55, laAo: 1.20, lviddn: 1.40, murmur: 0, stage: 'N', ph: '중간' },
  ]) }, { today: '2026-12-28' });
  eq('정상 + 폐고혈압 목록', mNC.comorbidities, ['폐고혈압']);
  eq('정상 복합 진단', mNC.diagnosis, '정상 + 폐고혈압');
  eq('정상 복합 제목', mNC.title, '테스트 환자의 심장 검사 결과 · 정상 + 폐고혈압');
  eq('정상 복합 파일명', C.heartReportFilename(mNC), '테스트환자_심장보고서_2026-12-12_정상+폐고혈압.html');
  const htmlNC = C.heartReportHtml(mNC, { today: '2026-12-28' });
  match('정상 복합 배지', htmlNC, /data-testid="heart-stage-chip">\s*정상 \+ 폐고혈압\s*</);
  match('정상 복합 동반 진단 배지', htmlNC, /data-testid="heart-comorbid-summary"[\s\S]*?폐고혈압/);
  match('정상 복합 TRPH 카드', htmlNC, /data-testid="heart-trph-card"/);
  match('정상 복합 카톡 줄', C.heartReportPlainText(mNC), /\n2026\.12\.12 · 정상 \+ 폐고혈압\n/);
  noMatch('정상 복합 MMVD 그림 없음', htmlNC, /heart-figure-mmvd/);
  noMatch('정상 복합 승모판 질환명 없음', htmlNC, /승모판 질환/);

  // 정상 + 삼첨판 역류(TR) — 기존 로직대로 TR 그림·동반 진단만 안전하게
  const mNTr = C.buildHeartReport({ patient, pacs: visits([
    { date: '2026-12-12', weight: 7.55, laAo: 1.20, lviddn: 1.40, murmur: 0, stage: 'N', tr: true, trVmax: 3.0 },
  ]) }, { today: '2026-12-28' });
  eq('정상 + TR 동반 진단', mNTr.comorbidities, ['삼첨판 부전']);
  ok('정상 + TR — TRPG 로 폐고혈압 자동 단정 안 함', !mNTr.diagnosis.includes('폐고혈압'), mNTr.diagnosis);
  const htmlNTr = C.heartReportHtml(mNTr, { today: '2026-12-28' });
  match('정상 + TR 그림', htmlNTr, /heart-figure-tr/);
  noMatch('정상 + TR MMVD 그림 없음', htmlNTr, /heart-figure-mmvd/);
  match('정상 + TR 배지', htmlNTr, /data-testid="heart-stage-chip">\s*정상 \+ 삼첨판 부전\s*</);

  // 고양이 정상
  const catN = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{
    date: '2026-11-20', la: 15.0, ao: 12.0, lvidd: 15.5, lvids: 9.0, e: 0.7, a: 0.5, wall1: 5.1, wall2: 4.8, wall3: 5.2, murmur: 0, stage: 'N',
  }]) }, { today: '2026-12-28' });
  eq('고양이 정상 병기', catN.stage, 'N');
  eq('고양이 정상 제목 — 심근병증 없음', catN.title, '고양이 환자의 심장 검사 결과');
  eq('고양이 정상 hasMmvd false', catN.hasMmvd, false);
  eq('고양이 정상 MINE 없음', catN.mine, null);
  eq('고양이 정상 톤 green', catN.conclusion.tone, 'green');
  match('고양이 정상 요약', catN.conclusion.headline, /심장 구조와 기능이 정상 범위/);
  match('고양이 정상 심벽 두께 안내', catN.conclusion.paragraphs.join(' '), /심장 근육이 가장 두꺼운 곳은 5\.2 mm입니다\. 정상 범위입니다\./);
  match('고양이 정상 정기 검진 안내', catN.conclusion.points.join(' '), /정기 검진.*심장 소리/);
  ok('고양이 정상 수면호흡 30회 기준 유지', catN.conclusion.points.join(' ').includes('1분에 30회'));
  eq('고양이 정상 자동 재검 간격 없음(null)', catN.meta.months, null);
  const gCatN = C.defaultGuide('N', catN);
  eq('고양이 정상 라벨', gCatN.label, '정상');
  eq('고양이 정상 재검 주기 비움', gCatN.recheck, '');
  noMatch('고양이 정상 안내 — 12개월 자동 일정 없음', gCatN.bullets.join(' ') + ' ' + gCatN.qa.map(x => x.a.join(' ')).join(' '), /12개월/);
  ok('고양이 정상 Q&A — 별도 심장 재검 필요 없음 · 품종·가족력 안내',
    gCatN.qa[2].a.join(' ').includes('별도 심장 재검은 필요하지 않습니다') && gCatN.qa[2].a.join(' ').includes('품종·가족력상 위험이 있거나 변화가 보이면'));
  match('고양이 정상 안내 문구', gCatN.bullets.join(' '), /심근 두께와 좌심방 크기, 수축 기능이 모두 정상 범위/);
  eq('고양이 정상 guideTemplateInfo', C.guideTemplateInfo('N', catN), { label: '정상', recheck: '', useCat: true });
  const htmlCatN = C.heartReportHtml(catN, { today: '2026-12-28' });
  match('고양이 정상 병기 배지', htmlCatN, /data-testid="heart-stage-chip">\s*정상\s*</);
  match('고양이 정상 단계 안내 N', htmlCatN, /data-testid="heart-guide" data-stage="N"/);
  noMatch('고양이 정상 — HCM 예후 카드 자동 숨김', htmlCatN, /heart-prognosis/);
  noMatch('고양이 정상 — HCM 참고 기준 없음', htmlCatN, /heart-hcm-criteria/);
  noMatch('고양이 정상 — HCM 병기 없음', htmlCatN, /HCM [ABCD]/);
  match('고양이 정상 — 정상 심장 혈액 흐름', htmlCatN, /정상 심장의 혈액 흐름/);
  match('고양이 정상 — 정상 심장 관리 목적', htmlCatN, /정상 심장 관리의 목적/);
  noMatch('고양이 정상 — 심장병 치료 목적 없음', htmlCatN, /심장병 치료의 목적/);
  match('고양이 정상 — 고양이 인용구 유지', htmlCatN, /heart-cat-quote/);
  eq('고양이 정상 파일명', C.heartReportFilename(catN), '고양이환자_심장보고서_2026-11-20_정상.html');
  match('고양이 정상 카톡 줄', C.heartReportPlainText(catN, { today: '2026-12-28' }), /\n2026\.11\.20 · 정상\n/);
  const catNForced = C.heartReportHtml(catN, { guide: { ...C.defaultGuide('N', catN), philosophy: C.CAT_NORMAL_PURPOSE, prognosis: true } });
  noMatch('고양이 정상 — prognosis 를 켜도 예후 카드 없음', catNForced, /heart-prognosis/);

  // 정상은 수동 선택지 — 기존 자동 판정·기본 동작은 바꾸지 않는다
  eq('정상 미선택 시 기존 자동 병기 유지 (개)', C.buildHeartReport({ patient, pacs: visits([
    { date: '2026-12-12', weight: 7.55, laAo: 1.30, lviddn: 1.40, murmur: 0 },
  ]) }).stage, '-');
  eq('정상 미선택 시 기존 자동 병기 유지 (고양이)', C.buildHeartReport({ patient: catPatient(), pacs: catVisits([
    { date: '2026-11-20', la: 15, ao: 12, wall1: 5.1 },
  ]) }).stage, 'A');
  eq('정상 병기 간격 없음(null)', C.nextIntervalMonths('N'), null);
  ok('정상 — 수동 12개월 재진일은 그대로 표시', C.nextDueInfo('2027-12', { examDate: '2026-12-28', months: 12 }).label === '2027년 12월 (12개월 뒤)');
  eq('NORMAL_PURPOSE 제목', C.NORMAL_PURPOSE.kicker, '정상 심장 관리의 목적');
  eq('CAT_NORMAL_PURPOSE 30회 안내', /30번/.test(C.CAT_NORMAL_PURPOSE.notes.join(' ')), true);
}

// ═══════════════════════════════════════════════════════════════
// 4.9 임시저장 완료 표시 — summary · 필터 순수 함수 (스키마 변경 없이 summary.done)
// ═══════════════════════════════════════════════════════════════
{
  const hrDir = new URL('../assets/heart-report/', import.meta.url);
  for (const f of ['core.js', 'cloud.js', 'drafts.js', 'wecare-guide.js']) {
    fs.writeFileSync(path.join(tmpDir, f), fs.readFileSync(new URL(f, hrDir), 'utf8').replace(/\?v=[0-9-]+/g, ''));
  }
  const D = await import(pathToFileURL(path.join(tmpDir, 'drafts.js')).href);
  const snap = {
    patient: { name: '나비', chartNo: '012345', ownerName: '예시인', birth: '2018-01-02', ageText: '', sex: 'FS', species: 'cat', breed: '코리안숏헤어' },
    visits: [{ id: 'v1', date: '2026-10-24' }, { id: 'v2', date: '2026-12-01' }], historyCount: 1, images: [{}, {}],
  };
  const s = D.draftSummary(snap);
  eq('draftSummary 기본 필드', [s.name, s.chartNo, s.date, s.visitIds.length, s.photos], ['나비', '012345', '2026-12-01', 2, 2]);
  ok('draftSummary 는 완료 표시를 스스로 켜지 않음(작성 중 기본)', !s.done && !D.draftIsDone(s));
  const rows = [
    { id: 'a', name: '나비', chartNo: '012345', date: '2026-12-01', at: 3, done: true, sent: false },
    { id: 'b', name: '초코', chartNo: '000999', date: '2026-11-20', at: 2 },
    { id: 'c', name: '보리', chartNo: '012345', date: '2026-10-24', at: 1, done: true, sent: true, sentAt: 111 },
  ];
  eq('완료·발송 개수', D.draftDoneCounts(rows), { all: 3, done: 2, pending: 1, sent: 1, open: 1 });
  eq('전체 필터', D.filterDraftRows(rows, '', 'all').map((r) => r.id), ['a', 'b', 'c']);
  eq('완료 필터(전체)', D.filterDraftRows(rows, '', 'done').map((r) => r.id), ['a', 'c']);
  eq('발송 대기 필터', D.filterDraftRows(rows, '', 'pending').map((r) => r.id), ['a']);
  eq('발송 완료 필터', D.filterDraftRows(rows, '', 'sent').map((r) => r.id), ['c']);
  eq('작성 중 필터', D.filterDraftRows(rows, '', 'open').map((r) => r.id), ['b']);
  eq('차트번호 정확 일치 + 날짜 최신순', D.filterDraftRows(rows, '012345', 'all').map((r) => r.id), ['a', 'c']);
  eq('검색어 + 완료 필터', D.filterDraftRows(rows, '012345', 'done').map((r) => r.id), ['a', 'c']);
  eq('검색어 + 발송 대기 필터', D.filterDraftRows(rows, '012345', 'pending').map((r) => r.id), ['a']);
  eq('검색어 + 발송 완료 필터', D.filterDraftRows(rows, '012345', 'sent').map((r) => r.id), ['c']);
  eq('검색어 + 작성 중 필터', D.filterDraftRows(rows, '012345', 'open').map((r) => r.id), []);
  eq('이름 검색', D.filterDraftRows(rows, '초코', 'all').map((r) => r.id), ['b']);
  eq('옛 초안(done 없음)은 작성 중', D.draftDoneCounts([{ id: 'old' }]), { all: 1, done: 0, pending: 0, sent: 0, open: 1 });
  eq('done 없는 sent 값은 무시(작성 중)', D.draftDoneCounts([{ id: 'x', sent: true }]), { all: 1, done: 0, pending: 0, sent: 0, open: 1 });
  eq('구역 분리 — 완료(발송 대기 → 발송 완료)', D.groupDraftRows(rows).done.map((r) => r.id), ['a', 'c']);
  eq('구역 분리 — 작성 중', D.groupDraftRows(rows).open.map((r) => r.id), ['b']);
  eq('구역 분리 — 빈 목록', D.groupDraftRows([]), { done: [], open: [] });
  eq('구역 분리 — 발송 완료가 섮여도 발송 대기가 항상 위', D.groupDraftRows([
    { id: 's1', done: true, sent: true, sentAt: 9 }, { id: 'p1', done: true }, { id: 's2', done: true, sent: true, sentAt: 5 }, { id: 'p2', done: true }, { id: 'o1' },
  ]).done.map((r) => r.id), ['p1', 'p2', 's1', 's2']);
  eq('구역 분리 — 필터·정렬 순서 유지', D.groupDraftRows(D.filterDraftRows(rows, '012345', 'all')).done.map((r) => r.id), ['a', 'c']);
  eq('구역 분리 — 검색 결과 작성 중 없음', D.groupDraftRows(D.filterDraftRows(rows, '012345', 'all')).open.map((r) => r.id), []);
  const draftsSrc = fs.readFileSync(new URL('drafts.js', hrDir), 'utf8');
  match('완료 버튼 라벨', draftsSrc, /done \? '완료 취소' : '완료'/);
  match('완료 배지 문구', draftsSrc, /✅ 완료 · 발송 가능/);
  match('발송 완료 배지 문구', draftsSrc, /📨 발송 완료/);
  match('발송 버튼 라벨 — 발송 완료 / 발송 취소', draftsSrc, /sent \? '발송 취소' : '발송 완료'/);
  match('필터 칩 — 전체/발송 대기/발송 완료/작성 중', draftsSrc, /data-filter="all"[\s\S]*?data-filter="pending"[\s\S]*?data-filter="sent"[\s\S]*?data-filter="open"/);
  match('목록 구역 — ✅ 완료 · 발송 가능 머리글', draftsSrc, /sectionNode\('done', '✅ 완료 · 발송 가능'/);
  match('목록 구역 — 📝 작성 중 머리글', draftsSrc, /sectionNode\('open', '📝 작성 중'/);
  match('목록 구역 — 완료 구역이 위, 작성 중 구역이 아래', draftsSrc, /if \(showDone\) list\.append[\s\S]*?if \(showOpen\) list\.append/);
  match('목록 구역 — (N건) 머리글 수', draftsSrc, /count\.textContent = `\(\$\{items\.length\}건\)`/);
  ok('완료 0건이면 전체 보기에서 완료 구역 숨김', /const showDone = filter !== 'open' && \(groups\.done\.length > 0 \|\| filter === 'pending' \|\| filter === 'sent'\)/.test(draftsSrc));
  ok('검색어가 한쪽에만 걸리면 그 구역만 표시', /const showOpen = \(filter === 'all' \|\| filter === 'open'\) && \(groups\.open\.length > 0 \|\| filter === 'open'\)/.test(draftsSrc) && /'검색 결과가 없습니다\.'/.test(draftsSrc));
  match('발송 완료 행 — is-sent 클래스', draftsSrc, /\(sent \? ' is-sent' : ''\)/);
  match('완료 취소는 발송 표시도 함께 지움', draftsSrc, /action === 'undone' \? \{ done: false, sent: false, sentAt: 0 \}/);
  ok('완료·발송 표시는 색인 행 필드만 바꿈(본문·스키마 변경 없음)', /const next = \{ \.\.\.current, \.\.\.patch \}/.test(draftsSrc) && /markLocalState\(row, state\)/.test(draftsSrc));
}

// ══════════════════════════════════════════════════════════════
// 4.9b 정상(N) — 위케어 기존 멘트도 자동 12개월 재검 일정 없음
// ══════════════════════════════════════════════════════════════
{
  const W = await import(pathToFileURL(path.join(tmpDir, 'wecare-guide.js')).href);
  const mN = C.buildHeartReport({ patient, pacs: visits([
    { date: '2026-12-12', weight: 7.55, laAo: 1.20, lviddn: 1.40, fs: 55, e: 0.70, murmur: 0, stage: 'N' },
  ]) }, { today: '2026-12-28' });
  const wN = W.wecareGuide('N', mN);
  eq('위케어 정상 재검 주기 비움', wN.recheck, '');
  noMatch('위케어 정상 안내 — 12개월 자동 일정 없음', wN.bullets.join(' ') + ' ' + wN.qa.map(x => x.a.join(' ')).join(' '), /12개월/);
  noMatch('위케어 정상 안내 — “ 간격의” 빈 간격 없음', wN.bullets.join(' '), /^\s*간격의|\s간격의/);
  ok('위케어 정상 안내 — 정기 검진에서 심장 소리 확인', wN.bullets.join(' ').includes('정기 검진에서 심장 소리와 건강 상태를 확인'));
  ok('위케어 정상 Q&A — 별도 심장 재검 필요 없음', wN.qa[2].a.join(' ').includes('별도 심장 재검은 필요하지 않습니다')
    && wN.qa[2].a.join(' ').includes('정기 검진 때 심장 소리를 확인하고'));
  const catN = C.buildHeartReport({ patient: catPatient(), pacs: catVisits([{
    date: '2026-11-20', la: 15.0, ao: 12.0, lvidd: 15.5, lvids: 9.0, e: 0.7, a: 0.5, wall1: 5.1, wall2: 4.8, wall3: 5.2, murmur: 0, stage: 'N',
  }]) }, { today: '2026-12-28' });
  const wCatN = W.wecareGuide('N', catN);
  eq('위케어 고양이 정상 재검 주기 비움', wCatN.recheck, '');
  noMatch('위케어 고양이 정상 안내 — 12개월 자동 일정 없음', wCatN.bullets.join(' ') + ' ' + wCatN.qa.map(x => x.a.join(' ')).join(' '), /12개월/);
  ok('위케어 고양이 정상 Q&A — 별도 심장 재검 필요 없음', wCatN.qa[2].a.join(' ').includes('별도 심장 재검은 필요하지 않습니다'));
  // 다른 병기(A)는 기존처럼 간격 문구를 유지한다.
  const mA = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-12', weight: 7.55, laAo: 1.30, lviddn: 1.40, murmur: 1 }]) }, { today: '2026-12-28' });
  const wA = W.wecareGuide('A', mA);
  ok('위케어 A 간격 문구 유지', wA.recheck === '6~12개월' && wA.bullets.join(' ').includes('6~12개월 간격의'));
}

// ═══════════════════════════════════════════════════════════════
// 4.10 02 이번 검사에서 확인한 점 문구 직접 수정 — verdictEdit
// ═══════════════════════════════════════════════════════════════
{
  const mAuto = C.buildHeartReport({ patient, pacs: SEVEN }, { today: '2026-12-14' });
  eq('수정 전 verdictBase 는 자동 결론과 같음', mAuto.verdictBase.headline, mAuto.conclusion.headline);
  eq('수정 전 자동 문구 — edited 모두 false', mAuto.conclusion.edited, { lead: false, body: false, bullets: false });

  // 빈 수정본은 자동 문구 그대로
  const mEmpty = C.buildHeartReport({ patient, pacs: SEVEN, verdictEdit: { lead: '', body: '  \n ', bullets: '\n' } }, { today: '2026-12-14' });
  eq('빈 칸·공백만 있는 칸은 자동 유지 — 요약', mEmpty.conclusion.headline, mAuto.conclusion.headline);
  eq('빈 칸·공백만 있는 칸은 자동 유지 — 본문', mEmpty.conclusion.paragraphs, mAuto.conclusion.paragraphs);
  eq('빈 칸·공백만 있는 칸은 자동 유지 — 체크', mEmpty.conclusion.points, mAuto.conclusion.points);
  eq('빈 칸 edited 모두 false', mEmpty.conclusion.edited, { lead: false, body: false, bullets: false });

  // 요약 한 줄만 직접 작성 — 나머지는 자동 유지
  const mLead = C.buildHeartReport({ patient, pacs: SEVEN, verdictEdit: { lead: '  보호자용 한 줄 요약입니다.  ', body: '', bullets: '' } }, { today: '2026-12-14' });
  eq('요약 한 줄 직접 작성', mLead.conclusion.headline, '보호자용 한 줄 요약입니다.');
  eq('요약만 작성 시 본문은 자동 유지', mLead.conclusion.paragraphs, mAuto.conclusion.paragraphs);
  eq('요약만 작성 시 체크는 자동 유지', mLead.conclusion.points, mAuto.conclusion.points);
  eq('요약만 edited', mLead.conclusion.edited, { lead: true, body: false, bullets: false });
  eq('직접 작성해도 톤 유지', mLead.conclusion.tone, mAuto.conclusion.tone);
  eq('verdictBase 는 자동 문구 그대로', mLead.verdictBase.headline, mAuto.conclusion.headline);

  // 본문 — 빈 줄로 문단 구분 · 한 줄 안의 줄바꿈은 유지
  const mBody = C.buildHeartReport({ patient, pacs: SEVEN, verdictEdit: { body: '첫 문단 첫 줄\n첫 문단 둘째 줄\n\n\n둘째 문단\n  \n셋째 문단' } }, { today: '2026-12-14' });
  eq('본문 빈 줄로 문단 분리', mBody.conclusion.paragraphs, ['첫 문단 첫 줄\n첫 문단 둘째 줄', '둘째 문단', '셋째 문단']);
  eq('본문만 edited', mBody.conclusion.edited, { lead: false, body: true, bullets: false });
  eq('본문만 작성 시 요약은 자동 유지', mBody.conclusion.headline, mAuto.conclusion.headline);

  // 체크 항목 — 한 줄에 하나, 빈 줄 제거
  const mBul = C.buildHeartReport({ patient, pacs: SEVEN, verdictEdit: { bullets: '첫째 항목\n\n  둘째 항목  \n' } }, { today: '2026-12-14' });
  eq('체크 항목 줄 단위 분리', mBul.conclusion.points, ['첫째 항목', '둘째 항목']);
  eq('체크만 edited', mBul.conclusion.edited, { lead: false, body: false, bullets: true });

  // 세 칸 모두 직접 작성 → HTML·카톡 요약 모두 반영
  const editAll = { lead: '직접 요약', body: '직접 문단 하나\n\n직접 문단 둘', bullets: '직접 체크 하나\n직접 체크 둘' };
  const mAll = C.buildHeartReport({ patient, pacs: SEVEN, verdictEdit: editAll }, { today: '2026-12-14' });
  const htmlAll = C.heartReportHtml(mAll);
  match('HTML 직접 요약', htmlAll, /<p class="lead">직접 요약<\/p>/);
  match('HTML 직접 본문 두 문단', htmlAll, /<p>직접 문단 하나<\/p>\s*<p>직접 문단 둘<\/p>/);
  match('HTML 직접 체크 두 항목', htmlAll, /<li>직접 체크 하나<\/li><li>직접 체크 둘<\/li>/);
  noMatch('HTML 자동 요약 대체됨', htmlAll, new RegExp(mAuto.conclusion.headline.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const plainAll = C.heartReportPlainText(mAll, { today: '2026-12-28' });
  match('카톡 요약 — 직접 작성 문구', plainAll, /직접 요약\n.*직접 문단 하나\n.*직접 문단 둘\n/);
  match('카톡 요약 — 직접 체크 • 불릿', plainAll, /• 직접 체크 하나\n• 직접 체크 둘/);

  // 줄바꿈은 이스케이프한 뒤 <br> — XSS 없음
  const evilEdit = { lead: '<script>alert(1)</script>\n둘째 줄', body: '<img src=x onerror=alert(2)>\n\n<b>굵게</b>', bullets: '<svg onload=alert(3)>\n"따옴표" & 기호' };
  const mEvil = C.buildHeartReport({ patient, pacs: SEVEN, verdictEdit: evilEdit }, { today: '2026-12-14' });
  const htmlEvil = C.heartReportHtml(mEvil);
  noMatch('XSS 요약 — script 실행 태그 없음', htmlEvil, /<script>alert\(1\)<\/script>/);
  noMatch('XSS 본문 — img onerror 원본 없음', htmlEvil, /<img src=x onerror/);
  noMatch('XSS 체크 — svg onload 원본 없음', htmlEvil, /<svg onload=alert/);
  match('XSS 요약 — 이스케이프 후 줄바꿈만 <br>', htmlEvil, /<p class="lead">&lt;script&gt;alert\(1\)&lt;\/script&gt;<br>둘째 줄<\/p>/);
  match('XSS 본문 — 이스케이프 + <br>', htmlEvil, /<p>&lt;img src=x onerror=alert\(2\)&gt;<\/p>/);
  match('XSS 체크 — 이스케이프', htmlEvil, /<li>&lt;svg onload=alert\(3\)&gt;<\/li>/);
  match('XSS 체크 — 따옴표·& 이스케이프', htmlEvil, /<li>&quot;따옴표&quot; &amp; 기호<\/li>/);

  // 병기와 무관하게 직접 수정 가능 — 자동 판정 불가(′-′)·정상·A~D·HCM·고양이 HCM
  const dashModel = C.buildHeartReport({ patient: { ...patient, weight: 3.5 }, pacs: visits([
    { date: '2026-11-03', weight: 3.5, laAo: 1.23, lviddn: 1.25, fs: 50, murmur: 0, tr: true, ph: '중간' },
  ]), verdictEdit: { lead: '자동 판정 불가에서도 직접 작성' } });
  eq('자동 판정 불가(′-′) 병기', dashModel.stage, '-');
  eq('자동 판정 불가 — 직접 요약 적용', dashModel.conclusion.headline, '자동 판정 불가에서도 직접 작성');
  ok('자동 판정 불가 — 자동 본문은 유지', dashModel.conclusion.paragraphs.length > 0 && JSON.stringify(dashModel.conclusion.paragraphs) === JSON.stringify(dashModel.verdictBase.paragraphs));
  match('자동 판정 불가 — 카드 출력', C.heartReportHtml(dashModel), /<p class="lead">자동 판정 불가에서도 직접 작성<\/p>/);
  for (const st of ['N', 'A', 'B1', 'B2', 'C', 'D', 'HCM']) {
    const mm = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-12', weight: 7.55, laAo: 1.9, lviddn: 1.7, murmur: 0, stage: st }]), verdictEdit: { lead: `병기 ${st} 직접 요약` } });
    eq(`병기 ${st} — 직접 요약 적용`, mm.conclusion.headline, `병기 ${st} 직접 요약`);
    match(`병기 ${st} — HTML 반영`, C.heartReportHtml(mm), new RegExp(`<p class="lead">병기 ${st} 직접 요약<\/p>`));
  }
  const catModel = C.buildHeartReport({ patient: catPatient(), pacs: catVisits(CAT_ROWS), verdictEdit: { body: '고양이 HCM 직접 본문' } });
  eq('고양이 HCM — 병기 유지', catModel.stage, 'B2');
  eq('고양이 HCM — 직접 본문 적용', catModel.conclusion.paragraphs, ['고양이 HCM 직접 본문']);
  match('고양이 HCM — HTML 반영', C.heartReportHtml(catModel), /<p>고양이 HCM 직접 본문<\/p>/);

  // 빈 보고서(검사 기록 없음) — 자동 문구 없음, 직접 작성 시 저장은 되지만 카드 없음
  const mEmptyReport = C.buildHeartReport({ patient, pacs: [], verdictEdit: { lead: '기록 전 요약' } });
  eq('기록 없음 — empty 유지', mEmptyReport.empty, true);
  noMatch('기록 없음 — 판정 카드 없음', C.heartReportHtml(mEmptyReport), /heart-verdict/);

  // 소스 — 편집 UI·저장·이스케이프 배선 확인
  const appSrc = fs.readFileSync(new URL('../assets/heart-report/app.js', import.meta.url), 'utf8');
  const pageSrc = fs.readFileSync(new URL('../heart-report.html', import.meta.url), 'utf8');
  match('편집 UI — heart-report.html #verdictEditor', pageSrc, /id="verdictEditor"[^>]*data-testid="verdict-editor"/);
  match('편집 UI — 요약/본문/체크 입력칸', pageSrc, /id="verdictLead" data-ve="lead"[\s\S]*?id="verdictBody" data-ve="body"[\s\S]*?id="verdictBullets" data-ve="bullets"/);
  match('편집 UI — 자동 문구 불러와 수정 버튼', pageSrc, /id="btnVerdictLoad"[^>]*>자동 문구 불러와 수정</);
  match('편집 UI — 자동 문구로 복원 버튼', pageSrc, /data-ve-restore="lead"[^>]*>자동 문구로 복원</);
  match('상태 — blankState verdictEdit', appSrc, /verdictEdit: \{ lead: '', body: '', bullets: '' \}/);
  match('상태 — normalizeState 옛 초안 호환', appSrc, /const ve = \(raw && raw\.verdictEdit && typeof raw\.verdictEdit === 'object'\) \? raw\.verdictEdit : \{\}/);
  match('모델 — buildModel 이 verdictEdit 전달', appSrc, /verdictEdit: state\.verdictEdit/);
  match('저장 — 기본 문구 복원 시 verdictEdit 초기화', appSrc, /state\.verdictEdit = \{ lead: '', body: '', bullets: '' \}/);
  match('캐시 버스터 20261228-6', pageSrc, /app\.js\?v=20261228-6/);
  noMatch('캐시 버스터 20261228-5 잔존 없음', pageSrc, /\?v=20261228-5/);
}

// ══════════════════════════════════════════════════════════════
// 4.11 다음 재진일 — 월 단위 표시 · 1/3/6/12개월 뒤 · 기존 날짜 하위 호환
// ══════════════════════════════════════════════════════════════
{
  // 개월 더하기 — 연도 넘김 포함
  eq('3개월 뒤 연도 넘김', C.addMonthsYM('2026-12-28', 3), '2027-03');
  eq('3개월 뒤 11월 검사', C.addMonthsYM('2026-11-20', 3), '2027-02');
  eq('1개월 뒤 12월', C.addMonthsYM('2026-12-31', 1), '2027-01');
  eq('12개월 뒤', C.addMonthsYM('2026-12-28', 12), '2027-12');
  eq('연·월에서 6개월 뒤', C.addMonthsYM('2027-10', 6), '2028-04');
  eq('잘못된 날짜 → 빈 값', C.addMonthsYM('', 3), '');
  eq('0개월 → 빈 값', C.addMonthsYM('2026-12-28', 0), '');
  eq('숫자 아닌 개월 → 빈 값', C.addMonthsYM('2026-12-28', 'abc'), '');

  // 재진일 검증 — 정확한 날짜 + 연·월 모두 허용, 검사일 이후만
  eq('정확한 날짜 유지', C.validNextDue('2027-01-28', '2026-12-12'), '2027-01-28');
  eq('연·월 허용', C.validNextDue('2027-03', '2026-12-12'), '2027-03');
  eq('검사일과 같은 달은 제외', C.validNextDue('2026-12', '2026-12-02'), '');
  eq('검사일보다 이전 달 제외', C.validNextDue('2026-11', '2026-12-02'), '');
  eq('13월 제외', C.validNextDue('2027-13', '2026-12-02'), '');
  eq('날짜 같음 제외', C.validNextDue('2026-12-12', '2026-12-12'), '');
  eq('잘못된 날짜 제외', C.validNextDue('2027-02-29', '2026-12-12'), '');
  for (const bad of ['2027-03-32', '<b>', '2027/03', '']) eq('잘못된 재진일 제외 ' + bad, C.validNextDue(bad, '2026-12-12'), '');

  // 표시 정보 — 버튼(개월 뒤) / 연·월 직접 / 기존 정확한 날짜
  const info3 = C.nextDueInfo('2027-03', { examDate: '2026-12-28', months: 3 });
  eq('버튼 3개월 뒤 종류', info3.kind, 'month');
  eq('버튼 3개월 뒤 값', info3.value, '2027-03');
  eq('버튼 3개월 뒤 표시', info3.label, '2027년 3월 (3개월 뒤)');
  eq('연·월 직접 입력 표시', C.nextDueInfo('2027-03', { examDate: '2026-12-28' }).label, '2027년 3월');
  eq('연·월 직접 입력에 개월 없음', C.nextDueInfo('2027-03', { examDate: '2026-12-28' }).months, null);
  const legacy = C.nextDueInfo('2027-02-28', { examDate: '2026-12-28' });
  eq('기존 정확한 날짜 종류', legacy.kind, 'date');
  eq('기존 정확한 날짜 값 유지', legacy.value, '2027-02-28');
  eq('기존 정확한 날짜 표시 유지', legacy.label, '2027.02.28');
  eq('개월 버튼은 바뀐 검사일을 따라감', C.nextDueInfo('2027-03', { examDate: '2027-01-05', months: 3 }).label, '2027년 4월 (3개월 뒤)');
  eq('잘못된 연·월 표시 없음', C.nextDueInfo('2026-12', { examDate: '2026-12-28' }).label, '');
  eq('값 없음', C.nextDueInfo('', { examDate: '2026-12-28' }).label, '');

  // 모델 · HTML · 카톡 요약 — 2026-12-28 검사 + 3개월 뒤 → 2027년 3월 (3개월 뒤)
  const mDue = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-28', weight: 7.55, laAo: 2.0, lviddn: 1.74, fs: 68, e: 0.98 }]), manualNextDue: '2027-03', manualNextMonths: '3' }, { today: '2026-12-28' });
  eq('모델 nextDue 값', mDue.meta.nextDue, '2027-03');
  eq('모델 nextDueLabel', mDue.meta.nextDueLabel, '2027년 3월 (3개월 뒤)');
  eq('모델 nextDueMonths', mDue.meta.nextDueMonths, 3);
  const htmlDue = C.heartReportHtml(mDue);
  match('HTML 재진일 — 월 단위 + 개월 표시', htmlDue, /data-testid="heart-next-due">2027년 3월 \(3개월 뒤\)</);
  noMatch('HTML 재진일 — 날짜 표기 없음', htmlDue, /2027\.03\./);
  match('카톡 요약 — 월 단위 재진일', C.heartReportPlainText(mDue), /다음 재진일은 2027년 3월 \(3개월 뒤\)입니다\./);
  noMatch('재진일 지정 시 B2 안내에서 기간 생략', JSON.stringify(C.defaultGuide('B2', mDue).bullets), /개월/);
  eq('안내 ctx nextDue — 월 단위 표시', C.guidanceContext(mDue).nextDue, '2027년 3월 (3개월 뒤)');

  // 연·월만 직접 입력 — (N개월 뒤) 없이
  const mYm = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-28', weight: 7.55, laAo: 2.0, lviddn: 1.74, fs: 68, e: 0.98 }]), manualNextDue: '2027-03' }, { today: '2026-12-28' });
  eq('연·월 직접 nextDueLabel', mYm.meta.nextDueLabel, '2027년 3월');
  match('HTML 연·월 직접 표시', C.heartReportHtml(mYm), /data-testid="heart-next-due">2027년 3월</);
  match('카톡 연·월 직접 표시', C.heartReportPlainText(mYm), /다음 재진일은 2027년 3월입니다\./);

  // 기존 저장 초안의 정확한 날짜 — 하위 호환 그대로
  const mLegacy = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-28', weight: 7.55, laAo: 2.0, lviddn: 1.74, fs: 68, e: 0.98 }]), manualNextDue: '2027-02-28' }, { today: '2026-12-28' });
  eq('기존 날짜 nextDue 유지', mLegacy.meta.nextDue, '2027-02-28');
  eq('기존 날짜 nextDueLabel 유지', mLegacy.meta.nextDueLabel, '2027.02.28');
  match('HTML 기존 날짜 표시 유지', C.heartReportHtml(mLegacy), /data-testid="heart-next-due">2027\.02\.28</);
  match('카톡 기존 날짜 표시 유지', C.heartReportPlainText(mLegacy), /다음 재진일은 2027\.02\.28입니다\./);

  // 잘못된 값은 표시하지 않는다 (검사일과 같은 달 포함)
  const mBad = C.buildHeartReport({ patient, pacs: visits([{ date: '2026-12-28', weight: 7.55, laAo: 2.0, lviddn: 1.74, fs: 68, e: 0.98 }]), manualNextDue: '2026-12', manualNextMonths: '' }, { today: '2026-12-28' });
  eq('검사일과 같은 달 → 재진일 없음', mBad.meta.nextDue, '');
  noMatch('잘못된 재진일 HTML 없음', C.heartReportHtml(mBad), /heart-next-due/);

  // 소스 — 작성기 UI·저장 배선
  const pageDue = fs.readFileSync(new URL('../heart-report.html', import.meta.url), 'utf8');
  const appDue = fs.readFileSync(new URL('../assets/heart-report/app.js', import.meta.url), 'utf8');
  match('재진일 버튼 4종 — 1/3/6/12개월 뒤', pageDue, /data-due-months="1"[\s\S]*?data-due-months="3"[\s\S]*?data-due-months="6"[\s\S]*?data-due-months="12"/);
  match('재진일 버튼 — 1·3·6·12개월 뒤 라벨', pageDue, />1개월 뒤<[\s\S]*?>3개월 뒤<[\s\S]*?>6개월 뒤<[\s\S]*?>12개월 뒤</);
  match('재진일 현재 선택값 표시', pageDue, /id="dueDisplay"[^>]*data-testid="due-display"/);
  match('재진일 날짜 입력 토글', pageDue, /id="toggleDueDate"[^>]*data-testid="due-date-toggle"[^>]*aria-controls="dueDateRow"/);
  match('재진일 날짜·월 입력은 접힌 상태로 시작', pageDue, /id="dueDateRow" hidden/);
  match('재진일 월 직접 입력칸 유지', pageDue, /id="manualNextMonth"[^>]*data-testid="manual-next-month"/);
  match('재진일 지우기 버튼 유지', pageDue, /id="clearDue"/);
  match('상태 — blankVisit manualNextMonths', appDue, /manualNextDue: '', manualNextMonths: ''/);
  match('모델 — buildModel manualNextMonths 전달', appDue, /manualNextMonths: latestVisit\(\)\?\.manualNextMonths/);
  match('저장 — normalizeState 옛 초안 호환', appDue, /monthMode && nv\.date/);
}

console.log(`\n${fail ? 'FAILED' : 'PASS'} — ${pass} passed, ${fail} failed`);
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
process.exit(fail ? 1 : 0);
