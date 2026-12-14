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
  memo: '', ck0: 1, ck1: 1, ck2: 1, ck3: 1, ck4: 1, op: '', prob: '경미한 치석', plan: '스케일링 상담',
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
check('문제점 반영', t1.includes('주요 문제점으로 경미한 치석 등이 확인되어'), true);

// 2) 주의 항목 + 청진 잡음 의심
reset({
  pt_date: '2026. 12. 14.', wt: '5.4', temp: '39.6', hr: '96', rr: '22', bp: '158', bcs: '6',
  memo: '치석. 우측 외이도 홍조. 피부 발진·긁음 없음', ck0: 1, ck1: 1, op: '', prob: '', plan: '',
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
reset({ pt_date: '', wt: '', temp: '', hr: '', rr: '', bp: '', bcs: '', memo: '', op: '', prob: '', plan: '' }, {}, []);
check('입력 없음 → 빈 문자열', buildAssessmentText(), '');

// 4) 주요 문제점 + 권고(이미 권장 표현)
reset({
  pt_date: '2026. 12. 14.', wt: '3.2', temp: '38.7', bcs: '5', ck0: 1,
  op: '', prob: '과체중(BCS 6/9)\n경미한 치석', plan: '체중 감량과 스케일링을 권장합니다.',
}, {}, []);
const t4 = buildAssessmentText();
console.log('\n[문제점+권고]\n' + t4 + '\n');
check('문제점 여러 줄', t4.includes('과체중(BCS 6/9), 경미한 치석 등이'), true);
check('권고 중복 없음', t4.includes('권장합니다.를 권장'), false);
check('권고 문장 포함', t4.includes('권장합니다'), true);

console.log('\nSUMMARY: ' + pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);
