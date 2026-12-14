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

const code = [sexPart, parsePart, asmPart].join('\n') + '\nreturn {parsePlusVet,buildAssessmentText,suggestCheckPoints};';
const { parsePlusVet, buildAssessmentText, suggestCheckPoints } = new Function(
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

// 6) 체크사항 추천 — 수치·청진·기타 소견에 맞춰 항목을 고른다
reset({
  pt_date: '2026. 12. 14.', wt: '5.4', temp: '38.7', hr: '96', rr: '22', bp: '125', bcs: '6',
  memo: '경미한 치석, 우측 외이도 홍조', ck0: 1, op: '',
}, { bcs: '1', wt: '1' }, []);
const s6 = suggestCheckPoints().split('\n');
check('추천 — 기본 3항목', s6.slice(0, 3), ['식욕 및 음수량 변화', '구토·설사 및 배변 상태', '활력·기력 변화']);
check('추천 — 과체중이면 체중', s6.includes('체중 변화(2주 간격, 같은 시간에 측정)'), true);
check('추천 — 기타 소견(치석·외이도)', s6.includes('구강 냄새와 치아 상태') && s6.includes('피부·귀의 홍조와 긁는 행동'), true);
check('추천 — 정상이면 호흡수 항목 없음', s6.includes('수면 중 호흡수(분당 30회 미만 유지 여부)'), false);

console.log('\nSUMMARY: ' + pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);
