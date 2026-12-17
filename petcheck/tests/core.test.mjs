/* 펫체크 코어 회귀 검사 — 수의독성학 용량 계산과 칼로리 계산
 * 실행:  node petcheck/tests/core.test.mjs
 */
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const C = require(path.join(here, '..', 'core.js'));

let pass = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) pass++;
  else fails.push(name + (extra ? ' — ' + JSON.stringify(extra) : ''));
}
function eq(name, a, b) { ok(name + ` (${a} = ${b})`, a === b, { got: a, want: b }); }
function near(name, a, b, tol = 0.05) { ok(name + ` (${a} ≈ ${b})`, Math.abs(a - b) <= tol, { got: a, want: b }); }

const ev = (id, o) => C.evaluate(id, o);
const lv = (id, o) => { const r = ev(id, o); return r ? r.level : null; };

/* ── 1. 데이터 무결성 ── */
ok('항목 50개 이상', C.ITEMS.length >= 50, C.ITEMS.length);
ok('트리아지 20개 이상', C.TRIAGE.length >= 20, C.TRIAGE.length);
const ids = C.ITEMS.map((i) => i.id);
eq('id 중복 없음', new Set(ids).size, ids.length);
let bad = [];
for (const it of C.ITEMS) {
  if (!it.name || !it.emoji || !it.rule) bad.push(it.id);
  if (!Array.isArray(it.signs) || !Array.isArray(it.todos) || !Array.isArray(it.donts)) bad.push(it.id + ':text');
  if (it.rule.type === 'safe' && !it.kcalPer100g) bad.push(it.id + ':kcal');
  if (['conc', 'gkg', 'mgkg', 'cocoa'].includes(it.rule.type) && (!it.units || !it.units.length)) bad.push(it.id + ':units');
  const tiers = it.rule.tiers;
  if (tiers && Array.isArray(tiers)) {
    for (let i = 1; i < tiers.length; i++) if (!(tiers[i].at > tiers[i - 1].at)) bad.push(it.id + ':tier-order');
  }
  if (tiers && !Array.isArray(tiers)) {
    for (const sp of Object.keys(tiers)) {
      const t = tiers[sp];
      for (let i = 1; i < t.length; i++) if (!(t[i].at > t[i - 1].at)) bad.push(it.id + ':' + sp + ':tier-order');
    }
  }
}
ok('모든 항목 필드·기준 정렬', bad.length === 0, bad);
ok('모든 트리아지에 할 일·금기·이유', C.TRIAGE.every((t) => t.todo.length && t.donts.length && t.reason && C.LEVELS[t.level]));

/* ── 2. 초콜릿 (MSD: 0.04 / 2.3 / 5.5 / 15.5 / 28.5 mg/g) ── */
const choc = (id, g, w = 5, sp = 'dog') => ev(id, { species: sp, weightKg: w, amount: g, unitId: 'g' });
near('다크초콜릿 40g/5kg = 44mg/kg', choc('choco-dark', 40).dose.value, 44);
eq('다크초콜릿 40g/5kg → 심장독성 구간(call)', choc('choco-dark', 40).level, 'call');
eq('다크초콜릿 60g/5kg → 발작(er)', choc('choco-dark', 60).level, 'er');
near('밀크초콜릿 44g/5kg = 20.2mg/kg', choc('choco-milk', 44).dose.value, 20.2);
eq('밀크초콜릿 44g/5kg → 경미(watch)', choc('choco-milk', 44).level, 'watch');
near('화이트초콜릿 40g/5kg = 0.32mg/kg', choc('choco-white', 40).dose.value, 0.32);
eq('화이트초콜릿 40g → 안전', choc('choco-white', 40).level, 'safe');
eq('무가당 7g/5kg → 경미', choc('choco-bakers', 7).level, 'watch');
eq('무가당 20g/5kg → 응급', choc('choco-bakers', 20).level, 'er');
near('코코아파우더 5g/5kg = 28.5mg/kg', choc('cocoa-powder', 5).dose.value, 28.5);
eq('코코아파우더 5g/5kg → 경미', choc('cocoa-powder', 5).level, 'watch');
eq('코코아파우더 8g/5kg(45.6) → 심장독성', choc('cocoa-powder', 8).level, 'call');
const pct70 = ev('choco-cocoa-pct', { species: 'dog', weightKg: 5, amount: 10, unitId: 'g', cocoaPct: 70 });
near('코코아70% 10g/5kg = 21.7mg/kg', pct70.dose.value, 21.7);
eq('코코아70% 10g/5kg → 경미', pct70.level, 'watch');
ok('코코아% 계산식(15.5×0.7)', Math.abs(15.5 * 0.7 - 10.85) < 1e-9);
ok('같은 무게에서 다크가 밀크보다 위험', C.LEVELS[choc('choco-dark', 30).level].rank > C.LEVELS[choc('choco-milk', 30).level].rank, {
  dark: choc('choco-dark', 30).level, milk: choc('choco-milk', 30).level
});

/* ── 3. 포도·건포도·백합: 섭취량 무관 응급 ── */
eq('포도 1알(5g)/5kg → er', lv('grape', { species: 'dog', weightKg: 5, amount: 1, unitId: 'berry' }), 'er');
eq('포도 200g/30kg → er', lv('grape', { species: 'dog', weightKg: 30, amount: 200, unitId: 'g' }), 'er');
eq('건포도 1알 → er', lv('raisin', { species: 'dog', weightKg: 10, amount: 1, unitId: 'berry' }), 'er');
eq('백합 고양이 → er', lv('lily', { species: 'cat', weightKg: 4, amount: 0 }), 'er');
eq('백합 강아지 → call', lv('lily', { species: 'dog', weightKg: 4, amount: 0 }), 'call');
eq('건전지 → er', lv('battery', { species: 'dog', weightKg: 5 }), 'er');
eq('실·끈 → er', lv('linear-object', { species: 'cat', weightKg: 4 }), 'er');
eq('익힌 닭뼈 → er', lv('bone-cooked', { species: 'dog', weightKg: 5 }), 'er');

/* ── 4. 자일리톨 (0.1 / 0.5 g/kg) ── */
const xyl = (g, w = 5, sp = 'dog') => ev('xylitol', { species: sp, weightKg: w, amount: g, unitId: 'g' });
eq('자일리톨 0.2g/5kg(0.04) → watch', xyl(0.2).level, 'watch');
eq('자일리톨 0.4g/5kg(0.08) → call', xyl(0.4).level, 'call');
eq('자일리톨 0.5g/5kg(0.10) → er', xyl(0.5).level, 'er');
eq('자일리톨 2.4g/5kg(0.48) → er', xyl(2.4).level, 'er');
eq('자일리톨 2.5g/5kg(0.50) → er', xyl(2.5).level, 'er');
eq('껌 1개(0.3g)/2kg(0.15) → er', lv('xylitol', { species: 'dog', weightKg: 2, amount: 1, unitId: 'gum' }), 'er');
eq('껌 1개(0.3g)/10kg(0.03) → watch', lv('xylitol', { species: 'dog', weightKg: 10, amount: 1, unitId: 'gum' }), 'watch');
eq('자일리톨 고양이 → watch', xyl(2.5, 4, 'cat').level, 'watch');
eq('함량 모르는 자일리톨 제품(개) → call', lv('xylitol-unknown', { species: 'dog', weightKg: 5 }), 'call');

/* ── 5. 알리움 (개 15~30g/kg, 고양이 5g/kg) ── */
const onion = (g, w, sp = 'dog') => lv('onion', { species: sp, weightKg: w, amount: g, unitId: 'g' });
eq('양파 10g/10kg(1g/kg) → watch', onion(10, 10), 'watch');
eq('양파 50g/10kg(5g/kg) → call', onion(50, 10), 'call');
eq('양파 150g/10kg(15g/kg) → er', onion(150, 10), 'er');
eq('양파 고양이 5g/5kg(1g/kg) → call', onion(5, 5, 'cat'), 'call');
eq('양파 고양이 25g/5kg(5g/kg) → er', onion(25, 5, 'cat'), 'er');
eq('마늘 5g/5kg(1g/kg) → call', lv('garlic', { species: 'dog', weightKg: 5, amount: 5, unitId: 'g' }), 'call');
eq('마늘 25g/5kg → er', lv('garlic', { species: 'dog', weightKg: 5, amount: 25, unitId: 'g' }), 'er');
ok('마늘이 양파보다 낮은 양에서 위험', C.LEVELS[lv('garlic', { species: 'dog', weightKg: 5, amount: 25, unitId: 'g' })].rank > C.LEVELS[lv('onion', { species: 'dog', weightKg: 5, amount: 25, unitId: 'g' })].rank, {garlic: lv('garlic',{species:'dog',weightKg:5,amount:25,unitId:'g'}), onion: lv('onion',{species:'dog',weightKg:5,amount:25,unitId:'g'})});

/* ── 6. 사람 약 ── */
eq('타이레놀 500mg 1정/4kg 고양이(125mg/kg) → er', lv('acetaminophen', { species: 'cat', weightKg: 4, amount: 1, unitId: 't500' }), 'er');
eq('타이레놀 1정/5kg 개(100mg/kg) → er', lv('acetaminophen', { species: 'dog', weightKg: 5, amount: 1, unitId: 't500' }), 'er');
eq('타이레놀 1/4정/5kg 개(25mg/kg) → watch', lv('acetaminophen', { species: 'dog', weightKg: 5, amount: 0.25, unitId: 't500' }), 'watch');
eq('이부프로펜 1정(200)/4kg 고양이(50mg/kg) → er', lv('ibuprofen', { species: 'cat', weightKg: 4, amount: 1, unitId: 't200' }), 'er');
eq('이부프로펜 200mg/5kg 개(40mg/kg) → watch', lv('ibuprofen', { species: 'dog', weightKg: 5, amount: 1, unitId: 't200' }), 'watch');
eq('나프록센 250mg/4kg 고양이 → er', lv('naproxen', { species: 'cat', weightKg: 4, amount: 1, unitId: 't250' }), 'er');
eq('아스피린 500mg/5kg 개(100mg/kg) → er', lv('aspirin', { species: 'dog', weightKg: 5, amount: 1, unitId: 't500' }), 'er');
eq('카페인정 200mg/5kg 개(40mg/kg) → er', lv('caffeine-pill', { species: 'dog', weightKg: 5, amount: 1, unitId: 'p200' }), 'er');
eq('종합감기약 → call', lv('cold-medicine', { species: 'dog', weightKg: 5 }), 'call');

/* ── 7. 음료·주류 ── */
eq('소주 한 잔(50mL)/5kg 개 → er', lv('soju', { species: 'dog', weightKg: 5, amount: 1, unitId: 'glass' }), 'er');
eq('맥주 100mL/20kg 개(0.18g/kg) → watch', lv('beer', { species: 'dog', weightKg: 20, amount: 100, unitId: 'ml' }), 'watch');
eq('커피 200mL/20kg 개(4mg/kg) → call', lv('coffee', { species: 'dog', weightKg: 20, amount: 200, unitId: 'ml' }), 'call');
eq('에스프레소 30mL/5kg 개(12.6mg/kg) → er', lv('espresso', { species: 'dog', weightKg: 5, amount: 30, unitId: 'ml' }), 'er');

/* ── 8. 안전 음식 ── */
eq('사과 → safe', lv('apple', { species: 'dog', weightKg: 5 }), 'safe');
ok('사과 5kg 간식 허용량 50~100g', (() => { const g = ev('apple', { species: 'dog', weightKg: 5 }).treatGrams; return g > 40 && g < 120; })(), ev('apple', { species: 'dog', weightKg: 5 }).treatGrams);
eq('아보카도 → watch', lv('avocado', { species: 'dog', weightKg: 5 }), 'watch');
eq('우유 → watch', lv('milk', { species: 'cat', weightKg: 4 }), 'watch');

/* ── 9. 입력 방어 ── */
ok('체중 상한 90kg', C.clampWeight(200) === 90);
ok('체중 하한 0.3kg', C.clampWeight(0.01) === 0.3);
ok('체중 미입력 → 5kg', C.clampWeight('') === 5);
eq('양 미입력 → draft', ev('choco-dark', { species: 'dog', weightKg: 5, amount: 0 }).draft, true);
ok('없는 항목 → null', ev('nope', {}) === null);
const cats = C.searchItems('초콜릿', 'all').map((i) => i.id);
ok('검색: 초콜릿', cats.includes('choco-dark') && cats.includes('cocoa-powder'), cats);
ok('검색: 타이레놀 별칭', C.searchItems('타이레놀', 'all').some((i) => i.id === 'acetaminophen'));
ok('카테고리 필터', C.searchItems('', 'med').every((i) => i.cat === 'med'));
let nan = [];
for (const it of C.ITEMS) {
  const r = C.evaluate(it.id, { species: 'dog', weightKg: 7, amount: 10, unitId: it.units && it.units[0] ? it.units[0].id : undefined });
  if (!r || !C.LEVELS[r.level]) nan.push(it.id);
  if (r && r.dose && (!isFinite(r.dose.value) || isNaN(r.dose.value))) nan.push(it.id + ':dose');
}
ok('모든 항목이 유효한 등급 반환', nan.length === 0, nan);

/* ── 10. 칼로리 (RER = 70 × kg^0.75) ── */
near('10kg RER 394', C.calories({ species: 'dog', weightKg: 10 }).rer, 394, 1);
eq('10kg 중성화 성견 DER 630', C.calories({ species: 'dog', weightKg: 10 }).der, 630);
eq('2kg 고양이 RER 118', C.calories({ species: 'cat', weightKg: 2 }).rer, 118);
eq('2kg 중성화 성묘 DER 141', C.calories({ species: 'cat', weightKg: 2 }).der, 141);
eq('10kg 물 550mL', C.calories({ species: 'dog', weightKg: 10 }).water, 550);
eq('10kg 간식 63kcal', C.calories({ species: 'dog', weightKg: 10 }).treatKcal, 63);
eq('5kg 물 275mL', C.calories({ species: 'dog', weightKg: 5 }).water, 275);
const lose = C.calories({ species: 'dog', weightKg: 10, goal: 'loss' });
eq('감량 계수 1.0', lose.factor, 1);
eq('감량 DER 394', lose.der, 394);
const puppy = C.calories({ species: 'dog', weightKg: 5, stage: 'puppy' });
eq('성장기 계수 3.0', puppy.factor, 3);
eq('성장기 BCS 보정 없음', puppy.bcsMult, 1);
const fat = C.calories({ species: 'dog', weightKg: 10, bcs: 8 });
eq('BCS8 보정 0.8', fat.bcsMult, 0.8);
eq('BCS8 DER 504', fat.der, 504);
eq('미중성화 성견 계수 1.8', C.calories({ species: 'dog', weightKg: 10, neutered: false }).factor, 1.8);
eq('활동 적음 계수 1.4', C.calories({ species: 'dog', weightKg: 10, activity: 'low' }).factor, 1.4);
eq('사료 400kcal/100g → 10kg 157g', C.calories({ species: 'dog', weightKg: 10, foodKcalPer100g: 400 }).foodGrams, 157);
ok('고양이 감량에 지방간 경고', C.calories({ species: 'cat', weightKg: 4, goal: 'loss' }).notes.some((n) => n.includes('지방간')));
ok('BCS7 이상 감량 안내', C.calories({ species: 'dog', weightKg: 10, bcs: 8 }).notes.some((n) => n.includes('목표체중')));

/* ── 결과 ── */
console.log(`\n통과 ${pass}건 / 실패 ${fails.length}건`);
if (fails.length) {
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('✅ 코어 계산 검사 전부 통과');
