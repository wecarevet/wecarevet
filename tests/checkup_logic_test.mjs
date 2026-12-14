// DOM 없이 파서·자동소견 로직만 뽑아 검증하는 임시 하네스
// 검진서 작성기(checkup.html)의 체중 파서·종합소견 자동 작성 로직 회귀 테스트
// 실행: node tests/checkup_logic_test.mjs
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../checkup.html', import.meta.url), 'utf8');

function slice(startMark, endMark) {
  const a = src.indexOf(startMark);
  const b = src.indexOf(endMark, a);
  if (a < 0 || b < 0) throw new Error('slice 실패: ' + startMark);
  return src.slice(a, b);
}

const parsePart = slice('/* ---- OCR 텍스트 → 환자정보 ---- */', 'var OCR_FIELDS');
const asmPart = slice('var ASM_METRICS', 'function opRawText');
const sexPart = slice('function parseSexCode', 'function fileToDataUrl');

// DOM 스텁 — 테스트에서 넘긴 필드 맵을 그대로 읽는다
const DOM = { fields: {}, chips: {}, state: { pd: [] } };
function el(k) {
  const v = DOM.fields[k];
  if (v === undefined) return null;
  return { value: v, isContentEditable: false, innerText: v, checked: !!v };
}
function $(sel) {
  let m = sel.match(/^\[data-k="(.+)"\]$/);
  if (m) return el(m[1]);
  m = sel.match(/^\.chips\[data-group="(.+)"\]$/);
  if (m) {
    const t = DOM.chips[m[1]];
    if (t === undefined) return null;
    return {
      getAttribute: () => String(t),
      querySelector: () => ({ getAttribute: () => String(t) }),
    };
  }
  return null;
}
const state = DOM.state;
function toast(msg) { DOM.lastToast = msg; }
function syncPid() {}
function layoutAll() {}
function save() {}
function confirmFn() { return true; }

const code = [sexPart, parsePart, asmPart].join('\n') + '\nreturn {parsePlusVet,buildAssessmentText};';
const { parsePlusVet, buildAssessmentText } = new Function(
  '$', 'state', 'toast', 'syncPid', 'layoutAll', 'save', 'confirm', code,
)($, state, toast, syncPid, layoutAll, save, confirmFn);

let pass = 0, fail = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + label + ' → ' + JSON.stringify(got) + (ok ? '' : ' (want ' + JSON.stringify(want) + ')'));
}

// --- 체중 파서 ---
const cases = [
  ['체중/체표면적 3.2kg(0.219)', '3.2'],
  ['체중/체표면적 3.2(0.219)', '3.2'],
  ['체중 / 체표면적 3.2kg (0.219)', '3.2'],
  ['체중/체표면적 32(0.219)', '3.2'],
  ['체중 3.2 kq', '3.2'],
  ['체중3.2k9', '3.2'],
  ['체중 3.2kq(0.219)', '3.2'],
  ['3.2kg(0.219)', '3.2'],
  ['체중 3.2', '3.2'],
  ['체중/체표면적 12.4(0.52)', '12.4'],
  ['체중/체표면적 32', '32'],
  ['체중 표시 없음', ''],
];
for (const [txt, want] of cases) check('체중 "' + txt + '"', parsePlusVet(txt).weight, want);

const full = '위케어동물의료센터 통합검색 이세희(9703) 010-3006-4880 루이(2389) 접수 종/품종 개/포메라니안 성별 CM 나이 7세2개월 체중/체표면적 3.2kg(0.219) 2026.12.14(월) 박성수';
const pv = parsePlusVet(full);
check('실캡처 보호자', pv.guardian, '이세희');
check('실캡처 환자', pv.patient, '루이');
check('실캡처 품종', pv.species + '/' + pv.breed, '개/포메라니안');
check('실캡처 성별', pv.sex, '중성화 수컷(CM)');
check('실캡처 나이', pv.age, '7세 2개월');
check('실캡처 체중', pv.weight, '3.2');
check('실캡처 날짜', pv.date, '2026. 12. 14.');

const fullNoKg = '이세희(9703) 010-3006-4880 루이(2389) 종/품종 개/포메라니안 성별 CM 나이 7세2개월 체중/체표면적 3.2(0.219) 2026.12.14(월)';
check('kg 흐린 캡처 체중', parsePlusVet(fullNoKg).weight, '3.2');

// --- 자동 소견 ---
function reset(fields, chips, pd) {
  DOM.fields = fields; DOM.chips = chips || {}; state.pd = pd || [];
  for (const g of ['wt', 'temp', 'hr', 'rr', 'bp', 'bcs', 'heart', 'lung']) {
    if (!(g in DOM.chips)) DOM.chips[g] = '0';
  }
}
// 1) 정상 + 사진 설명
reset({
  pt_date: '2026. 12. 14.', wt: '5.4', temp: '38.7', hr: '96', rr: '22', bp: '125', bcs: '5',
  memo: '', ck0: 1, ck1: 1, ck2: 1, ck3: 1, ck4: 1, op: '',
  next_y: '2027', next_m: '03', next_d: '12', exam_y: '2027', exam_m: '06', exam_d: '12',
  check_points: '식욕 및 음수량 변화\n수면 중 호흡수(분당 30회 미만)\n체중 변화(2주 간격)',
}, {}, [
  { desc: '흉부 방사선에서 폐야 음영은 균일하고 심장 실루엣은 정상 크기입니다. 흉부 방사선에서 폐야 음영은 균일하고 심장 실루엣은 정상 크기입니다.' },
  { desc: '복부 초음파에서 간 실질 에코는 정상입니다.' },
]);
const t1 = buildAssessmentText();
console.log('\n[정상 케이스]\n' + t1 + '\n');
check('검진 항목 문장', /신체검사 · 혈액검사 · 요검사 · 방사선 검사 · 복부 초음파를 실시하였습니다/.test(t1), true);
check('전반적 양호 문장', t1.includes('전반적으로 양호합니다'), true);
check('수치 문장', t1.includes('체중 5.4kg, 체온 38.7℃'), true);
check('청진 정상', t1.includes('심음과 폐음에서도 특이 소견은 확인되지 않았습니다'), true);
check('사진 설명 중복 제거', (t1.match(/폐야 음영은 균일/g) || []).length, 1);
check('사진 설명 순서', t1.indexOf('폐야 음영') < t1.indexOf('간 실질 에코'), true);
check('다음 내원일 반영', t1.includes('다음 내원일은 2027년 3월 12일이며'), true);
check('체크사항 반영', t1.includes('그때까지 식욕 및 음수량 변화, 수면 중 호흡수(분당 30회 미만), 체중 변화(2주 간격)를 집에서 체크해 주시기 바랍니다'), true);
check('체크사항 마무리 한 번만', (t1.match(/체크해 주시기 바랍니다/g) || []).length, 1);

// 2) 주의 항목 + 청진 잡음 의심
reset({
  pt_date: '2026. 12. 14.', wt: '5.4', temp: '39.6', hr: '96', rr: '22', bp: '158', bcs: '6',
  memo: '치석. 우측 외이도 홍조. 피부 발진·긁음 없음', ck0: 1, ck1: 1, op: '',
}, { wt: '1', temp: '1', bcs: '1', heart: '1' }, []);
const t2 = buildAssessmentText();
console.log('\n[주의 케이스]\n' + t2 + '\n');
check('주의 — 과체중 언급', t2.includes('과체중'), true);
check('주의 — 체온 높음', t2.includes('다소 높게 측정'), true);
check('주의 — BCS', t2.includes('BCS 6/9로 과체중'), true);
check('주의 — 심음 잡음', t2.includes('심음 잡음이 의심'), true);
check('주의 — 기타 소견', t2.includes('기타 소견으로 치석, 우측 외이도 홍조 등이 확인되었습니다'), true);
check('주의 — 없음 문장 분리', t2.includes('그 외 피부 발진·긁음 없었습니다'), true);
check('주의 — 기본 권고', t2.includes('3개월 후 재검사'), true);
check('주의 — 양호 문장 없음', t2.includes('전반적으로 양호'), false);

// 3) 전부 비어 있음
reset({ pt_date: '', wt: '', temp: '', hr: '', rr: '', bp: '', bcs: '', memo: '', op: '', next_y: '', next_m: '', next_d: '', exam_y: '', exam_m: '', exam_d: '', check_points: '' }, {}, []);
check('입력 없음 → 빈 문자열', buildAssessmentText(), '');

// 4) 체크사항을 문장으로 쓴 경우 — 문장을 그대로 살린다
reset({
  pt_date: '2026. 12. 14.', wt: '3.2', temp: '38.7', bcs: '5', ck0: 1,
  op: '', next_y: '2027', next_m: '03', next_d: '12',
  check_points: '수면 중 호흡수를 체크해 주세요',
}, {}, []);
const t4 = buildAssessmentText();
console.log('\n[문장형 체크사항]\n' + t4 + '\n');
check('문장형 체크사항 그대로', t4.includes('다음 내원일은 2027년 3월 12일이며, 수면 중 호흡수를 체크해 주세요.'), true);
check('문장형 — 이중 서술 없음', t4.includes('주세요를'), false);

// 5) 다음 내원일만 있고 체크사항이 비었을 때
reset({ pt_date: '2026. 12. 14.', ck0: 1, op: '', next_y: '2027', next_m: '03', next_d: '12', check_points: '' }, {}, []);
const t5 = buildAssessmentText();
check('내원일만 — 안내 문장', t5.includes('다음 내원일은 2027년 3월 12일입니다'), true);


// ================= 검사지 OCR 파서 · 판정 · 요약 · 날짜 · 카톡 =================
const labPart = slice('var LAB_REFS', '/* ---- 검토 표 · 모달 ---- */');
const datePart = slice('function isoParts', 'function quickDateApply');
const kakaoPart = slice('function buildKakaoText', 'function kakaoOpen');
const helper = 'function trimNum(n){ return String(Math.round(n * 100) / 100).replace(/\\.0+$/, ""); }\n';
const labCode = helper + parsePart + labPart + datePart + kakaoPart +
  '\nreturn { labParseText, labSummaryText, labJudge, isoAddDays, isoAddMonths, buildKakaoText, labParsePatientMeta };';
const LAB = new Function('$', 'state', 'toast', 'syncPid', 'layoutAll', 'save', 'asmSentences',
  labCode)($, state, toast, syncPid, layoutAll, save, (s) => {
    const out = [];
    String(s == null ? '' : s).replace(/\u00a0/g, ' ').split(/\n+/).forEach((line) => {
      let buf = '';
      for (let i = 0; i < line.length; i++) {
        const ch = line.charAt(i);
        buf += ch;
        if ((ch === '.' || ch === '!' || ch === '?') && (i === line.length - 1 || /\s/.test(line.charAt(i + 1)))) {
          out.push(buf.trim()); buf = '';
        }
      }
      if (buf.trim()) out.push(buf.trim());
    });
    return out.filter(Boolean);
  });

const LAB_SHEET = [
  'IDEXX Catalyst One  Chemistry',
  'ALT 142 U/L 10 - 100',
  'AST 38 U/L 0 - 50',
  'ALKP 320 U/L 23 - 212',
  'BUN 38 mg/dL 7 - 27',
  'CREA 12 mg/dL 0.5 - 1.8',
  'GLU 96 mg/dL 74 - 143',
  'SDMA 11 ug/dL 0 - 14',
  'WBC 12400 /uL 6000 - 17000',
  'PLT 310 10^3/uL 200 - 500',
  'CRP 4.2 mg/L 0 - 10',
  'Lipase 320 U/L 0 - 200',
].join('\n');
const li = LAB.labParseText(LAB_SHEET, 'dog');
const byKey = (k) => li.find((x) => x.key === k) || {};
check('검사지 — 항목 11개', li.length, 11);
check('검사지 — ALT 높음', byKey('ALT').st, 'high');
check('검사지 — ALKP→ALP 높음', byKey('ALP').st, 'high');
check('검사지 — BUN 높음', byKey('BUN').st, 'high');
check('검사지 — CREA 소수점 보정', [byKey('CREA').value, byKey('CREA').st, byKey('CREA').fixed], [1.2, 'normal', '소수점']);
check('검사지 — SDMA 정상(11 유지)', [byKey('SDMA').value, byKey('SDMA').st], [11, 'normal']);
check('검사지 — WBC 단위 보정(12400→12.4)', [byKey('WBC').value, byKey('WBC').unit], [12.4, '10³/µL']);
check('검사지 — PLT 정상', byKey('PLT').st, 'normal');
check('검사지 — 리파제 높음', byKey('LIP').st, 'high');
const catSheet = LAB.labParseText('ALP 90 U/L 0 - 62\nBUN 20 mg/dL 15 - 34', 'cat');
check('고양이 기준 — ALP 높음', catSheet.find((x) => x.key === 'ALP').st, 'high');
check('고양이 기준 — BUN 정상', catSheet.find((x) => x.key === 'BUN').st, 'normal');

// --- PDF 결과지(pdf.js 로 뽑은 글자) 표 형식 ---
// 항목명·수치·참고범위가 줄마다 갈라지고, 두 칸 표는 이웃 항목의 이름이 수치 줄 끝에 붙는다
const PDF_TEXT = [
  'IDEXX VetConnect PLUS',
  'Patient: RUI Species: Canine Age: 2 years Collected: 2026-12-14',
  'CHEMISTRY',
  'Result Reference Range',
  'ALT (GPT)',
  '142 U/L',
  '10 - 125',
  'ALKP',
  '320 U/L',
  '23 - 212',
  'BUN',
  '38 mg/dL 7 - 27',
  'CREA',
  '1.2 mg/dL 0.5 - 1.8',
  'GLU',
  '96 mg/dL 74 - 143',
  'SDMA',
  '15 ug/dL 0 - 14',
  'TP',
  '6.8 g/dL',
  '5.2 - 8.2',
  'ALB',
  '3.1 g/dL',
  '2.3 - 4.0',
  'HEMATOLOGY',
  'HEMATOLOGY (cont.)',
  'WBC',
  '12.4 10^3/uL 6.0 - 17.0 HCT',
  '44.0 % 37 - 55',
  'PLT',
  '310 10^3/uL 200 - 500 HGB',
  '15.2 g/dL 12.0 - 18.0',
  'REFERENCE LABORATORY',
  'T4',
  '2.1 ug/dL 1.0 - 4.0',
  'LIP',
  '320 U/L 0 - 200',
  'CRP',
  '4.2 mg/L 0 - 10',
  'Printed: 2026-12-14 10:22 Page 1 of 1',
].join('\n');
const pdi = LAB.labParseText(PDF_TEXT, 'dog');
const pdfBy = (k) => pdi.find((x) => x.key === k) || {};
check('PDF 표 — 15개 항목', pdi.length, 15);
check('PDF 표 — 줄이 갈라진 ALT 142 높음', [pdfBy('ALT').value, pdfBy('ALT').st], [142, 'high']);
check('PDF 표 — ALKP 320 높음', pdfBy('ALP').st, 'high');
check('PDF 표 — 두 칸 표 HCT 44 정상', [pdfBy('HCT').value, pdfBy('HCT').st], [44, 'normal']);
check('PDF 표 — 두 칸 표 HGB 15.2 정상', [pdfBy('HGB').value, pdfBy('HGB').st], [15.2, 'normal']);
check('PDF 표 — 이웃 칸 이름에 수치가 먹히지 않음', [pdfBy('WBC').value, pdfBy('PLT').value], [12.4, 310]);
check('PDF 표 — TP 6.8 g/dL 정상', [pdfBy('TP').value, pdfBy('TP').unit], [6.8, 'g/dL']);
check('PDF 표 — SDMA 15 높음', pdfBy('SDMA').st, 'high');
check('PDF 표 — T4 2.1 정상', [pdfBy('T4').value, pdfBy('T4').st], [2.1, 'normal']);
check('한 줄에 두 항목 — 둘 다 집는다',
  LAB.labParseText('ALT 142 U/L 10 - 125 BUN 38 mg/dL 7 - 27', 'dog').map((x) => x.key), ['ALT', 'BUN']);
check('천 단위 쉼표 — PLT 1,150 높음(1.15 로 읽지 않음)',
  [LAB.labParseText('PLT 1,150 10^3/uL 200 - 500', 'dog')[0].value,
   LAB.labParseText('PLT 1,150 10^3/uL 200 - 500', 'dog')[0].st], [1150, 'high']);
check('비율 표기 — BUN/CREA 는 CREA 로 읽지 않는다',
  LAB.labParseText('BUN/CREA Ratio 22\nBUN 38 mg/dL 7 - 27', 'dog').map((x) => x.key), ['BUN']);
check('단위가 L 로 끝나도 낮음으로 오판하지 않음',
  LAB.labParseText('K 4.2 mmol/L', 'dog')[0].st, 'normal');
check('요약 — 상승·감소를 나눈 여러 줄 블록', LAB.labSummaryText([
  { key: 'BUN', value: 29.2, unit: 'mg/dL', st: 'high', lo: 7, hi: 27 },
  { key: 'ALT', value: 137, unit: 'U/L', st: 'high', lo: 10, hi: 100 },
  { key: 'CL', value: 107, unit: 'mmol/L', st: 'low', lo: 109, hi: 122 },
  { key: 'MCV', value: 59, unit: 'fL', st: 'low', lo: 61, hi: 73 },
  { key: 'CREA', value: 1.2, unit: 'mg/dL', st: 'normal', lo: 0.5, hi: 1.8 },
]).split('\n'), [
  '[혈액검사 주요 소견]',
  '▲ 상승: BUN 29.2 mg/dL (참고 7~27) · ALT 137 U/L (참고 10~100)',
  '▼ 감소: CL 107 mmol/L (참고 109~122) · MCV 59 fL (참고 61~73)',
]);
check('요약 — 위험 수치를 먼저', LAB.labSummaryText([
  { key: 'GLU', value: 520, unit: 'mg/dL', st: 'critical', lo: 74, hi: 143 },
  { key: 'ALT', value: 137, unit: 'U/L', st: 'high', lo: 10, hi: 100 },
]).split('\n')[1], '▲▲ 위험: GLU 520 mg/dL (참고 74~143)');
check('요약 — 참고 범위 없으면 콸호 생략', LAB.labSummaryText([{ key: 'PLT', value: 546, unit: '10³/µL', st: 'high' }]),
  '[혈액검사 주요 소견]\n▲ 상승: PLT 546 10³/µL');
check('요약 — 이상 없음', LAB.labSummaryText([{ key: 'CREA', value: 1.2, unit: 'mg/dL', st: 'normal' }]),
  '[혈액검사 주요 소견]\n이상 수치 없음 (1항목 참고 범위 내).');
check('요약 — 예전 한 줄 형식이 아니다', LAB.labSummaryText([{ key: 'ALT', value: 142, unit: 'U/L', st: 'high', lo: 10, hi: 100 }])
  .includes('혈액검사 요약:'), false);
check('판정 — 위험 구간', LAB.labJudge('GLU', 520, 'dog', ''), 'critical');
// 날짜 계산
check('날짜 — 1/31 +1개월', LAB.isoAddMonths('2026-01-31', 1), '2026-02-28');
check('날짜 — 12/14 +2주', LAB.isoAddDays('2026-12-14', 14), '2026-12-28');
check('날짜 — 윤년 2/29 +1년', LAB.isoAddMonths('2028-02-29', 12), '2029-02-28');
// 카톡 안내문
const kak = LAB.buildKakaoText({
  name: '피클', breed: '개 / 포메라니안', age: '2살', date: '2026. 12. 14.',
  op: '전반적으로 양호합니다. 체중이 증가해 과체중 경향을 보입니다.',
  lab: '혈액검사 주요 소견\n▲ 상승: ALT 142 U/L (참고 10~100)',
  chk: '식욕 및 음수량 변화\n체중 변화(2주 간격)',
  next: '2027년 3월 12일', exam: '2027년 6월 12일',
});
check('카톡 — 머리말', kak.split('\n')[0], '[위케어동물의료센터 건강검진 결과 안내]');
check('카톡 — 환자·품종·나이', kak.includes('피클(개 / 포메라니안, 2살)의 건강검진 결과'), true);
check('카톡 — 항목들', ['■ 검진일', '■ 종합 소견', '■ 혈액검사', '■ 집에서 체크해 주세요', '■ 다음 일정'].every((s) => kak.includes(s)), true);
check('카톡 — 체크사항 불릿', kak.includes('· 식욕 및 음수량 변화') && kak.includes('· 체중 변화(2주 간격)'), true);
check('카톡 — 일정', kak.includes('· 다음 내원일: 2027년 3월 12일') && kak.includes('· 다음 건강검진: 2027년 6월 12일'), true);
check('카톡 — 연락처', kak.includes('031-994-6346'), true);
const kakEmpty = LAB.buildKakaoText({});
check('카톡 — 빈 문서', kakEmpty.includes('· 검진 결과는 함께 보내드린 결과안내서'), true);

// ================= 검사지 머리말 → 환자 기본정보 =================
const metaA = LAB.labParsePatientMeta(
  'IDEXX VetConnect PLUS\n' +
  'Patient: RUI    Species: Canine    Age: 2 years    Collected: 2026-12-14\n' +
  'ALT (GPT) 142 U/L 10 - 125');
check('머리말 — 한 줄에 라벨 여러 개', [metaA.patient, metaA.species, metaA.age, metaA.date],
  ['RUI', '개', '2세', '2026. 12. 14.']);
const metaB = LAB.labParsePatientMeta([
  'IDEXX Catalyst One', 'Patient Name  LUIGI', 'Client Name   LEE SEHEE', 'Species       Canine',
  'Breed         POMERANIAN', 'Sex           CM', 'Age           7Y', 'Test Date     12/14/2026',
  'ALT 142 U/L']
  .join('\n'));
check('머리말 — 라벨/값 다음 줄 배치', [metaB.patient, metaB.guardian, metaB.species, metaB.breed, metaB.sex, metaB.age, metaB.date],
  ['LUIGI', 'LEE SEHEE', '개', 'Pomeranian', '중성화 수컷', '7세', '2026. 12. 14.']);
const metaC = LAB.labParsePatientMeta('이원의료재단\n수진자명: 루이\n보호자명: 이세희\n종/품종: 개 / 포메라니안\n성별: CM\n나이: 7세 3개월\n검사일: 2026.12.14');
check('머리말 — 한글 외주 랩', [metaC.patient, metaC.guardian, metaC.species, metaC.breed, metaC.sex, metaC.age, metaC.date],
  ['루이', '이세희', '개', '포메라니안', '중성화 수컷', '7세 3개월', '2026. 12. 14.']);
const metaD = LAB.labParsePatientMeta('Patient\nLUIGI\nOwner\nLEE SEHEE\nSpecies\nFeline\nBreed\nRUSSIAN BLUE\nSex\nSF\nAge\n84 mo\nCollected Date\n2026-12-14\nBUN 20');
check('머리말 — 고양이 · 개월 나이', [metaD.patient, metaD.species, metaD.breed, metaD.sex, metaD.age],
  ['LUIGI', '고양이', 'Russian Blue', '중성화 암컷', '7세']);
check('머리말 — 성별 코드 표시용', [metaB.sexCode, metaD.sexCode], ['CM', 'SF']);
const metaE = LAB.labParsePatientMeta('Breed: 코리안숏헤어\nSex: MF');
check('머리말 — 품종으로 종 추정(고양이)', metaE.species, '고양이');
check('머리말 — 연령 없음 성별 미인식', [LAB.labParsePatientMeta('Age: 3Y').age, LAB.labParsePatientMeta('Sex: MF').sex],
  ['3세', '']);
const metaF = LAB.labParsePatientMeta('CHEMISTRY\nALT 142 U/L 10 - 125\nBUN 38 mg/dL');
check('머리말 — 없는 결과지는 모두 빈 값',
  [metaF.patient, metaF.guardian, metaF.species, metaF.breed, metaF.sex, metaF.age, metaF.date], ['', '', '', '', '', '', '']);
check('머리말 — Patient ID 는 이름으로 쓰지 않음', LAB.labParsePatientMeta('Patient ID: 9703').patient, '');
check('머리말 — 날짜 12/14/2026 (월/일)', LAB.labParsePatientMeta('Test Date 12/14/2026').dateKey, '2026-12-14');
check('머리말 — 날짜 14/12/2026 (일/월)', LAB.labParsePatientMeta('Test Date 14/12/2026').dateKey, '2026-12-14');
// 2026-12-14 #23367 — 검사일 라벨·표기 보강
check('머리말 — 검사일시', LAB.labParsePatientMeta('검사일시 2026-12-14 14:22').dateKey, '2026-12-14');
check('머리말 — 측정일', LAB.labParsePatientMeta('측정일자: 2026.12.14').dateKey, '2026-12-14');
check('머리말 — 보고일', LAB.labParsePatientMeta('보고일 2026-12-14').dateKey, '2026-12-14');
check('머리말 — 검체채취일', LAB.labParsePatientMeta('검체채취일: 2026년 12월 14일').dateKey, '2026-12-14');
check('머리말 — Run Date', LAB.labParsePatientMeta('Run Date: 12/14/2026').dateKey, '2026-12-14');
check('머리말 — Analysis Date', LAB.labParsePatientMeta('Analysis Date 2026-12-14').dateKey, '2026-12-14');
check('머리말 — Date 슬래시', LAB.labParsePatientMeta('Date: 2026/12/14').dateKey, '2026-12-14');
check('머리말 — Date/Time', LAB.labParsePatientMeta('Date/Time  2026-12-14 14:22').dateKey, '2026-12-14');
check('머리말 — 두 자리 연도', LAB.labParsePatientMeta('검사일 26.12.14').dateKey, '2026-12-14');
check('머리말 — 라벨 없이 헤더에만 찍힌 날짜', LAB.labParsePatientMeta('위케어동물의료센터\n2026-12-14 14:22\n곰순이  보호자 성향 최미옥\nALT 137 U/L').dateKey, '2026-12-14');
check('머리말 — 생년월일은 검사일로 쓰지 않음', LAB.labParsePatientMeta('생년월일 2019.05.03\nBUN 20').dateKey, '');

console.log('\nSUMMARY: ' + pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);