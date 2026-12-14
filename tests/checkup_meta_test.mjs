// 05 보호자 체크사항 옛 자동 5줄 정리(stripLegacyCheckPoints) · 검사지 머리말 날짜 해석(labParsePatientMeta) 회귀
// 실행: node tests/checkup_meta_test.mjs
// 근거 캡처: attachments/2026-12-14/115346-…(옛 5줄이 남은 05 칸) · 115348-…(플러스벳 진단 검사 결과 상단)
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../checkup.html', import.meta.url), 'utf8');

function slice(startMark, endMark) {
  const a = src.indexOf(startMark);
  const b = src.indexOf(endMark, a);
  if (a < 0 || b < 0) throw new Error('slice 실패: ' + startMark);
  return src.slice(a, b);
}

const stripPart = slice('var CP_LEGACY = [', '/* 저장된 모양(자동저장·파일·보관함)을 화면에 되살린다 */');
const metaPart = slice('/* ================= 👤 검사 결과지 머리말', 'function labRejudge(');

// ---- 스텁: 이 테스트가 보지 않는 바깥 함수 ----
// fixBreed 는 품종 표기를 다듬는 함수 — 여기서는 원문을 그대로 쓰게 둔다
function fixBreed() { return ''; }
// labFindKey(수치 표 줄 판별) — 실제 사전(LAB_ALIAS/LAB_REFS) 대신 최소 판별만
function labFindKey(line) {
  return /^(SDMA|Cl|K|Na|Na\/K|BUN|CREA|ALT|AST|ALP|WBC|RBC|HGB|PLT)\b/.test(String(line || '')) ? { key: 'X' } : null;
}

const code = [stripPart, metaPart].join('\n')
  + '\nreturn {stripLegacyCheckPoints, cpKey, CP_LEGACY, labParsePatientMeta, labMetaDate};';
const api = new Function('fixBreed', 'labFindKey', code)(fixBreed, labFindKey);
const { stripLegacyCheckPoints, CP_LEGACY, labParsePatientMeta, labMetaDate } = api;

let pass = 0, fail = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + label + ' → ' + JSON.stringify(got)
    + (ok ? '' : ' (want ' + JSON.stringify(want) + ')'));
}
function checkTrue(label, cond, detail = '') {
  check(label + ((detail && !cond) ? ' [' + detail + ']' : ''), !!cond, true);
}

// ================= 1. 옛 5줄 정리 =================
check('옛 5줄 목록은 5개', CP_LEGACY.length, 5);
checkTrue('옛 5줄 1 — 구토·설사/전해질', CP_LEGACY[0] === '구토·설사 여부와 음수량 관찰, 전해질 재검사');
checkTrue('옛 5줄 3 — 간 수치(긴 줄표)', CP_LEGACY[2] === '간 수치 상승 항목 — 2~4주 후 재검사, 처방약·식이 변화 확인');

const LEGACY = CP_LEGACY.slice();

// (a) 그냥 줄바꿈으로 저장된 옛 자동저장본 — 5줄 전부
check('a) \\n 저장본 5줄 → 전부 지움', stripLegacyCheckPoints(LEGACY.join('\n')), { html: '', changed: true });

// (b) <br> 로 저장된 본 — 원장님이 쓴 줄은 남긴다
const b = stripLegacyCheckPoints('수면 중 호흡수 체크<br>' + LEGACY[0] + '<br>' + LEGACY[3] + '<br>식욕 변화 관찰');
check('b) <br> 저장본 — 쓴 줄만 남김', b.html, '수면 중 호흡수 체크<br>식욕 변화 관찰');
check('b) changed', b.changed, true);

// (c) <div> 로 저장된 본(크롬 plaintext-only) — 사이 빈 줄 포함
const c = stripLegacyCheckPoints('<div>' + LEGACY[1] + '</div><div><br></div><div>보호자님이 직접 쓴 줄</div><div>' + LEGACY[4] + '</div>');
check('c) <div> 저장본 — 쓴 줄만 남김', c.html, '보호자님이 직접 쓴 줄');

// (d) 옛 줄이 없으면 원문 그대로 (changed=false → 저장본을 건드리지 않는다)
const d = stripLegacyCheckPoints('수면 중 호흡수(분당 30회 미만)<br>음수량 및 배뇨 횟수');
check('d) 옛 줄 없음 — 원문 유지', d, { html: '수면 중 호흡수(분당 30회 미만)<br>음수량 및 배뇨 횟수', changed: false });

// (e) 빈 값·undefined
check('e) 빈 값', stripLegacyCheckPoints(''), { html: '', changed: false });
check('e) undefined', stripLegacyCheckPoints(undefined), { html: '', changed: false });

// (f) 옛 줄 앞뒤에 □·- 를 붙였거나 공백이 달라도 같은 줄로 본다
check('f) 기호·공백 변형도 지움', stripLegacyCheckPoints('□ ' + LEGACY[2].replace(', ', ',  ') + '\n남길 줄').html, '남길 줄');

// (g) 옛 줄을 한 줄에 이어 붙인 경우(줄바꿈 유실) — 그 줄은 통째로 지운다
check('g) 붙은 한 줄도 지움', stripLegacyCheckPoints(LEGACY[0] + ' ' + LEGACY[1]).html, '');

// (h) &nbsp; 엔티티가 섞여도 지움
check('h) &nbsp; 섞임', stripLegacyCheckPoints('남길 줄<br>' + LEGACY[4].replace(' ', '&nbsp;')).html, '남길 줄');

// (i) 비슷하지만 다른 문장(원장님이 직접 쓴 것)은 남긴다
const other = '구토·설사 여부와 음수량 관찰, 전해질 재검사는 2주 뒤에';
check('i) 비슷한 다른 줄은 유지', stripLegacyCheckPoints(other), { html: other, changed: false });

// ================= 2. 플러스벳 「진단 검사 결과」 날짜 =================
// 실제 캡처(115348) — PDF 글자 추출처럼 칸마다 줄이 갈라진 경우
const PLUSVET_SPLIT = [
  '진단 검사 결과', '위케어 동물 의료센터',
  '경기 고양시 일산동구 위시티4로 46', '031-994-6346',
  '보호자 성함', '최미옥', '동물명', '곰순이',
  '동물 등록 번호', '92', '축종/품종', '개/말티즈',
  '연락처', '010-5275-6114', '나이', '11Y 8M',
  '주소', '경기 고양시 일산동구 위시티4로 46', '성별', '중성화 암컷',
  '2026.12.08 12:15 Biochemical Analysis (Biochemical Analysis) Catalyst One',
  'SDMA 11 µg/dL 0-14',
  '2026.12.08 12:14 Serum Analysis (Serum Analysis) PT10V',
  'Cl 107 mEq/L 107-122',
  'K 3.8 mEq/L 3.2-5.5',
  'Na 151 mEq/L 138-158',
].join('\n');
const m1 = labParsePatientMeta(PLUSVET_SPLIT);
check('플러스벳 캡처 — 날짜(환자 표가 20줄을 넘어도)', m1.date, '2026. 12. 08.');
check('플러스벳 캡처 — 날짜키', m1.dateKey, '2026-12-08');
check('플러스벳 캡처 — 동물명', m1.patient, '곰순이');
check('플러스벳 캡처 — 보호자', m1.guardian, '최미옥');
check('플러스벳 캡처 — 축종', m1.species, '개');
check('플러스벳 캡처 — 품종', m1.breed, '말티즈');
check('플러스벳 캡처 — 나이', m1.age, '11세 8개월');
check('플러스벳 캡처 — 성별', m1.sex, '중성화 암컷');

// 표가 한 줄로 합쳐진 경우(OCR)
const PLUSVET_ONE = [
  '진단 검사 결과 위케어 동물 의료센터 경기 고양시 일산동구 위시티4로 46 031-994-6346',
  '보호자 성함 최미옥 동물명 곰순이 동물 등록 번호 92 축종/품종 개/말티즈',
  '연락처 010-5275-6114 나이 11Y 8M 주소 경기 고양시 일산동구 위시티4로 46 성별 중성화 암컷',
  '2026.12.08 12:15 Biochemical Analysis (Biochemical Analysis) Catalyst One',
  // 표가 길어 날짜가 위쪽 12줄을 넘는 상황
  'BUN 29.2 mg/dL 7-27', 'CREA 1.2 mg/dL 0.5-1.8', 'SDMA 11 µg/dL 0-14', 'GLU 96 mg/dL 74-143',
  'ALT 137 U/L 10-100', 'AST 32 U/L 0-50', 'ALP 118 U/L 23-212', 'GGT 4 U/L 0-11',
  'TP 6.4 g/dL 5.2-8.2', 'ALB 3.1 g/dL 2.2-3.9', 'WBC 12.4 K/µL 5.0-16.8',
].join('\n');
const m2 = labParsePatientMeta(PLUSVET_ONE);
check('한 줄 표 + 12줄 넘은 날짜', m2.date, '2026. 12. 08.');
check('한 줄 표 — 동물명', m2.patient, '곰순이');

// 하이픈 표기·시각 포함
check('2026-12-08 12:15 형태', labParsePatientMeta('검사 결과\n2026-12-08 12:15 Serum Analysis PT10V\nBUN 29.2').date, '2026. 12. 08.');
// 날짜만 있는 회색 띠(시각 없음) — 위쪽 12줄 안이면 지금처럼 읽는다
check('시각 없는 위쪽 날짜', labParsePatientMeta('2026.12.08 분석 결과\nBUN 29.2').date, '2026. 12. 08.');
// 생년월일 줄의 날짜는 검진일로 쓰지 않는다
check('생년월일은 제외', labParsePatientMeta('생년월일 2015.03.02\n나이 11Y 8M\n보호자 성함 최미옥').date, '');
// 생년월일 + 진짜 검사일이 함께 있으면 검사일
const m3 = labParsePatientMeta('생년월일 2015.03.02\n나이 11Y 8M\n2026.12.08 12:15 Biochemical Analysis Catalyst One\nSDMA 11 µg/dL 0-14');
check('생년월일 무시하고 검사일', m3.date, '2026. 12. 08.');
// 라벨 있는 검사일이 있으면 그 값을 먼저 쓴다
const m4 = labParsePatientMeta('검사일 2026.12.09\n2026.12.08 12:15 Biochemical Analysis');
check('라벨 있는 검사일 우선', m4.date, '2026. 12. 09.');
// 날짜가 아예 없으면 비운다
check('날짜 없음', labParsePatientMeta('BUN 29.2 mg/dL 7-27\nSDMA 11 µg/dL 0-14').date, '');
check('labMetaDate — 2026.12.08', labMetaDate('2026.12.08'), { text: '2026. 12. 08.', key: '2026-12-08' });

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
