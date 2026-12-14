// 혈액검사 사전(보호자 설명·높음/낮음 안내) · 이상 소견 안내문 · ChatGPT 프롬프트 · 다음 검진일 규칙 회귀
// 실행: node tests/checkup_lab_test.mjs
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../checkup.html', import.meta.url), 'utf8');

function slice(startMark, endMark) {
  const a = src.indexOf(startMark);
  const b = src.indexOf(endMark, a);
  if (a < 0 || b < 0) throw new Error('slice 실패: ' + startMark);
  return src.slice(a, b);
}

const dictPart = slice('var LAB_REFS = {', '/* 장비·인쇄지가 쓰는 여러 표기');
const aliasPart = slice('/* 장비·인쇄지가 쓰는 여러 표기', 'function labStatusText');
const judgePart = slice('function labStatusText', '/* ================= 👤 검사 결과지 머리말');
const refPart = slice('function labRefText(it){', 'function labValText(it){');
const agePart = slice('function labMetaClean(v){', 'var META_NOISE') + slice('function labAgeText(v){', 'function labAgeFromBirth(');
const notePart = slice('/* ================= 📝 04 혈액검사 이상 소견', 'function labCopyPrompt');
const examPart = slice('function isoParts(iso){ return String(iso).split',
  "doc.addEventListener('click', function(e){\n  var b = e.target.closest && e.target.closest('.sc-q button[data-qd]');");

// ---- DOM 스텁 ----
const FIELDS = {};
const state = { labs: [], labsDesc: true, labNotes: null, labNotesAuto: null, labNotesOn: true };
function asmField(k) { return FIELDS[k] === undefined ? '' : FIELDS[k]; }
function currentDateRaw() { return FIELDS.pt_date || ''; }
function dateKey(raw) {
  const m = String(raw || '').match(/((?:19|20)\d{2})\D{1,3}(\d{1,2})\D{1,3}(\d{1,2})/);
  if (!m) return '';
  const p = (n) => (n < 10 ? '0' : '') + n;
  return m[1] + '-' + p(Number(m[2])) + '-' + p(Number(m[3]));
}
function setField(k, v) { FIELDS[k] = String(v); }
function toast() {}
function save() {}
function renderLabDoc() {}
function layoutAll() {}
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function trimNum(n) { return String(Math.round(n * 100) / 100).replace(/\.0+$/, ''); }
function labDocRows() {
  return (state.labs || []).filter((l) => l && l.pick !== false && isFinite(l.value));
}
function labDocRef(it) {
  if (it.lo != null || it.hi != null) return { lo: it.lo, hi: it.hi };
  const breed = String(asmField('pt_breed') || '');
  const sp = /고양이|cat|feline/i.test(breed) ? 'cat' : 'dog';
  return labRefOf(it.key, sp) || { lo: null, hi: null };
}
const code = [dictPart, aliasPart, judgePart, refPart, agePart, notePart, examPart].join('\n')
  + '\nreturn {LAB_REFS, labNoteText, labPromptText, labDescOf, labStatusText, labRefText, labJudge,'
  + ' labParseText, labKeyLabel,'
  + ' ageYearsOf, examAutoIso, examAutoSync, isoAddMonths, isoAddDays, setLock:(v)=>{examDateLocked=v;},'
  + ' locked:()=>examDateLocked};';
const api = new Function('state', 'asmField', 'currentDateRaw', 'dateKey', 'setField', 'toast', 'save',
  'renderLabDoc', 'layoutAll', 'pad2', 'labDocRows', 'labDocRef', 'trimNum', code)(
  state, asmField, currentDateRaw, dateKey, setField, toast, save, renderLabDoc, layoutAll, pad2, labDocRows, labDocRef, trimNum);

let pass = 0, fail = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + label + ' → ' + JSON.stringify(got) + (ok ? '' : ' (want ' + JSON.stringify(want) + ')'));
}
function checkTrue(label, cond, detail) {
  check(label + (detail && !cond ? ' [' + detail + ']' : ''), !!cond, true);
}

// ---------- 1) 사전: 52종 모두 설명·높음·낮음이 있다 ----------
const keys = Object.keys(api.LAB_REFS);
check('사전 항목 수', keys.length, 52);
const missing = keys.filter((k) => {
  const r = api.LAB_REFS[k];
  return !r.n || !r.d || !r.hi || !r.lo;
});
check('모든 항목에 이름·설명·높음·낮음 설명', missing, []);
const longD = keys.filter((k) => api.LAB_REFS[k].d.length > 26);
check('한 줄 설명은 26자 이하(표에서 한 줄)', longD, []);
const dupD = keys.filter((k, i) => keys.findIndex((j) => api.LAB_REFS[j].d === api.LAB_REFS[k].d) !== i);
check('설명이 겹치는 항목 없음', dupD, []);

// ---------- 1-1) 망상적혈구: 절대 수치(K/µL)와 비율(%)을 갈라 읽는다 ----------
// ProCyte One 은 RETIC 90.8 K/µL(정상)를 찍는데, 예전에는 RETIC 한 항목(0~1.5 %)으로만 판정해 '높음'이 됐다
for (const [raw, key, val] of [
 ['RETIC 1.2 K/µL','RETIC',1.2], ['RETIC 0.8 10^3/uL','RETIC',0.8],
 ['RETIC 0.8 %','RETICPCT',0.8], ['USG 1.015','USG',1.015], ['USG 1,035','USG',1.035],
 ['K 12 mmol/L','K',12], ['WBC 120 K/uL','WBC',120]
]) {
 const r = api.labParseText(raw,'dog')[0];
 check(raw,[r?.key,r?.value],[key,val]);
}
check('참고 범위만 인쇄된 줄',api.labParseText('ALT 10 - 100','dog'),[]);
checkTrue('중복값은 검토 표시', !!api.labParseText('ALT 22\nALT 123','dog')[0].review);
checkTrue('단위 없는 RETIC은 검토 표시', !!api.labParseText('RETIC 1.2','dog')[0].review);
const r1 = api.labParseText('RETIC 90.8 K/uL 10 - 110', 'dog')[0];
check('RETIC 90.8 K/µL — 항목', r1.key, 'RETIC');
check('RETIC 90.8 K/µL — 단위·참고범위', [r1.unit, r1.lo, r1.hi], ['K/µL', 10, 110]);
check('RETIC 90.8 K/µL — 정상', r1.st, 'normal');
const r2 = api.labParseText('RETIC% 1.2 % 0 - 1.5', 'dog')[0];
check('RETIC% 1.2 % — 항목', r2.key, 'RETICPCT');
check('RETIC% 1.2 % — 단위·참고범위', [r2.unit, r2.lo, r2.hi], ['%', 0, 1.5]);
check('RETIC% 1.2 % — 정상', r2.st, 'normal');
check('RETIC% 표시명', api.labKeyLabel('RETICPCT'), 'RETIC%');
const r3 = api.labParseText('RETIC 0.8 % 0.0 - 1.5', 'dog')[0];
check('RETIC 0.8 %(단위가 %) — 비율로 읽음', [r3.key, r3.st], ['RETICPCT', 'normal']);
const r4 = api.labParseText('RETIC 90.8 10 - 110', 'dog')[0];
check('RETIC 단위 없이 10-110 — 절대 수치', [r4.key, r4.st], ['RETIC', 'normal']);
const r5 = api.labParseText('%RETIC 2.4', 'dog')[0];
check('%RETIC 2.4 — 비율 높음', [r5.key, r5.st], ['RETICPCT', 'high']);
const r6 = api.labParseText('RETIC 60 K/uL 3 - 50', 'cat')[0];
check('고양이 RETIC 60 — 높음', [r6.key, r6.st], ['RETIC', 'high']);
const r7 = api.labParseText('RETIC 20 K/uL 3 - 50', 'cat')[0];
check('고양이 RETIC 20 — 정상', r7.st, 'normal');
const r8 = api.labParseText('RETIC 0.4 % 0 - 0.6', 'cat')[0];
check('고양이 RETIC 0.4 % — 비율 정상', [r8.key, r8.st], ['RETICPCT', 'normal']);
// 감별 비율도 절대 수치와 섮이지 않는다 (NEU 62.5 % 를 8.2 K/µL 기준으로 판정하던 것)
const r9 = api.labParseText('NEU 8.2 K/uL 2.92 - 13.8', 'dog')[0];
check('NEU 8.2 K/µL — 정상', [r9.key, r9.st], ['NEU', 'normal']);
const r10 = api.labParseText('NEU% 62.5 % 52 - 81', 'dog')[0];
check('NEU% 62.5 — 비율 정상', [r10.key, r10.st, r10.unit], ['NEUPCT', 'normal', '%']);
const r11 = api.labParseText('LYM% 45 % 12 - 33', 'dog')[0];
check('LYM% 45 — 비율 높음', [r11.key, r11.st], ['LYMPCT', 'high']);
const r12 = api.labParseText('MONO% 3 % 2 - 10', 'dog')[0];
check('MONO% 3 — 비율 정상', [r12.key, r12.st], ['MONPCT', 'normal']);
const r13 = api.labParseText('EOS% 12 % 0 - 8', 'dog')[0];
check('EOS% 12 — 비율 높음', [r13.key, r13.st], ['EOSPCT', 'high']);
const r14 = api.labParseText('BASO% 0.5 % 0 - 1', 'dog')[0];
check('BASO% 0.5 — 비율 정상', [r14.key, r14.st], ['BASOPCT', 'normal']);
// 한 줄에 절대 수치와 비율이 함께 있어도 각각 집는다
const both = api.labParseText('RETIC 90.8 K/uL 10 - 110\nRETIC% 1.2 % 0 - 1.5', 'dog');
check('RETIC + RETIC% 두 줄 — 둘 다', both.map((x) => x.key), ['RETIC', 'RETICPCT']);
check('RETIC + RETIC% — 판정', both.map((x) => x.st), ['normal', 'normal']);

// ---------- 2) 판정 문구 ----------
check('판정 — 높음', api.labStatusText('high'), '▲ 높음');
check('판정 — 낮음', api.labStatusText('low'), '▼ 낮음');
check('판정 — 위험', api.labStatusText('critical'), '▲▲ 위험');
check('판정 — 정상', api.labStatusText('normal'), '정상');

// ---------- 3) 이상 소견 안내문 ----------
const labs = [
  { key: 'WBC', value: 12.4, unit: '10³/µL', lo: 6, hi: 17, st: 'normal', pick: true },
  { key: 'BUN', value: 29.2, unit: 'mg/dL', lo: 7, hi: 27, st: 'high', pick: true },
  { key: 'CL', value: 107, unit: 'mmol/L', lo: 109, hi: 122, st: 'low', pick: true },
  { key: 'PLT', value: 40, unit: '10³/µL', lo: 200, hi: 500, st: 'critical', pick: true },
  { key: 'ALT', value: 60, unit: 'U/L', lo: 10, hi: 100, st: 'normal', pick: true },
];
state.labs = labs;
const note = api.labNoteText();
checkTrue('안내문 — 높음 묶음', note.includes('▲ 높음'), note);
checkTrue('안내문 — 낮음 묶음', note.includes('▼ 낮음'), note);
checkTrue('안내문 — 위험 묶음이 맨 위', note.indexOf('▲▲ 위험') < note.indexOf('▲ 높음'), note);
checkTrue('안내문 — BUN 높을 때 설명', note.includes('BUN (혈액요소질소) 29.2 mg/dL') && note.includes(api.LAB_REFS.BUN.hi), note);
checkTrue('안내문 — CL 낮을 때 설명', note.includes(api.LAB_REFS.CL.lo), note);
checkTrue('안내문 — 정상 항목은 넣지 않는다', !note.includes('WBC') && !note.includes('ALT'), note);
checkTrue('안내문 — 마무리 문장', note.includes('담당 수의사가 안내드립니다'), note);
check('안내문 — 줄 수', note.split('\n').length, 8);

// 정상만 있을 때
state.labs = [{ key: 'BUN', value: 20, unit: 'mg/dL', lo: 7, hi: 27, st: 'normal', pick: true }];
const noteOk = api.labNoteText();
checkTrue('안내문 — 이상 없음 문구', noteOk.includes('참고 범위를 벗어난 항목이 없었습니다'), noteOk);
check('안내문 — 표가 비면 빈 글', (state.labs = [], api.labNoteText()), '');

// ---------- 4) ChatGPT 프롬프트 ----------
FIELDS.pt_name = '루이';
FIELDS.pt_breed = '개 / 포메라니안';
FIELDS.pt_sex = '중성화 수컷(CM)';
FIELDS.pt_age = '7세 2개월';
FIELDS.pt_date = '2026. 12. 14.';
state.labs = labs;
const prompt = api.labPromptText();
checkTrue('프롬프트 — 환자 정보', prompt.includes('루이') && prompt.includes('포메라니안') && prompt.includes('7세 2개월') && prompt.includes('2026. 12. 14.'), prompt);
checkTrue('프롬프트 — 이상 수치 목록', prompt.includes('- BUN (혈액요소질소) 29.2 mg/dL · 참고 7–27 · ▲ 높음'), prompt);
checkTrue('프롬프트 — 정상 항목 요약', prompt.includes('그 외 2개 항목') && prompt.includes('WBC'), prompt);
checkTrue('프롬프트 — 강아지 보호자 요청 문장', prompt.includes('위 강아지 보호자에게') && prompt.includes('진단을 단정하지 말고'), prompt);
FIELDS.pt_breed = '고양이 / 코리안숏헤어';
checkTrue('프롬프트 — 고양이는 고양이로', api.labPromptText().includes('위 고양이 보호자에게'), api.labPromptText().slice(0, 80));

// ---------- 5) 나이 → 다음 검진일 ----------
check('나이 — 7세 2개월', api.ageYearsOf('7세 2개월'), 7);
check('나이 — 11세', api.ageYearsOf('11세'), 11);
check('나이 — 84개월', api.ageYearsOf('84개월'), 7);
check('나이 — 7Y 3M', api.ageYearsOf('7Y 3M'), 7);
check('나이 — 없음', api.ageYearsOf(''), null);
FIELDS.pt_date = '2026. 12. 14.';
FIELDS.pt_age = '7세 2개월';
check('검진일 — 10세 미만 +1년', api.examAutoIso(), '2027-12-14');
FIELDS.pt_age = '10세';
check('검진일 — 10세는 +6개월', api.examAutoIso(), '2027-06-14');
FIELDS.pt_age = '11세 3개월';
check('검진일 — 11세 +6개월', api.examAutoIso(), '2027-06-14');
FIELDS.pt_age = '9세 11개월';
check('검진일 — 9세 11개월은 +1년', api.examAutoIso(), '2027-12-14');
FIELDS.pt_date = '';
FIELDS.pt_age = '7세';
const today = new Date();
const isoToday = today.getFullYear() + '-' + pad2(today.getMonth() + 1) + '-' + pad2(today.getDate());
check('검진일 — 검진일 없으면 오늘 기준', api.examAutoIso(), api.isoAddMonths(isoToday, 12));
FIELDS.pt_date = '2026. 12. 14.';

// 고정(수동 수정) 뒤에는 바뀌지 않는다
api.setLock(false);
setField('exam_y', ''); setField('exam_m', ''); setField('exam_d', '');
check('자동 — 잠금 전 채운다', api.examAutoSync(), true);
check('자동 — 채운 값', [FIELDS.exam_y, FIELDS.exam_m, FIELDS.exam_d], ['2027', '12', '14']);
api.setLock(true);
FIELDS.pt_age = '12세';
check('자동 — 잠그면 그대로', [api.examAutoSync(), FIELDS.exam_y], [false, '2027']);
api.setLock(false);
FIELDS.pt_age = '12세';
check('자동 — 잠금 풀면 다시 계산', [api.examAutoSync(), FIELDS.exam_m], [true, '06']);

// 월말 보정 (1/31 + 1개월 = 2/28)
check('날짜 — 1/31 +1개월 = 2/28', api.isoAddMonths('2027-01-31', 1), '2027-02-28');
check('날짜 — 윤년 2/29 +1년', api.isoAddMonths('2028-02-29', 12), '2029-02-28');

console.log('\n통과 ' + pass + ' · 실패 ' + fail);
process.exit(fail ? 1 : 0);
