/* PetCheck core — 반려동물 독성·응급·칼로리 계산 엔진
 * 브라우저(window.PetCheckCore)와 Node(module.exports) 양쪽에서 쓴다.
 * 수치 근거: MSD Veterinary Manual (2024~2025 개정판) 및 ASPCA APCC 기준.
 * 이 파일은 계산·데이터만 담당한다. 화면은 app.js / landing.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PetCheckCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ─────────────────────────── 등급 ─────────────────────────── */
  const LEVELS = {
    safe:  { key: 'safe',  emoji: '🟢', label: '안전',              short: '급여 가능',      rank: 0, tone: 'green'  },
    watch: { key: 'watch', emoji: '🟡', label: '주의 · 경과관찰',    short: '집에서 관찰',    rank: 1, tone: 'yellow' },
    call:  { key: 'call',  emoji: '🟠', label: '병원 전화 · 진료 권장', short: '오늘 안에 연락', rank: 2, tone: 'orange' },
    er:    { key: 'er',    emoji: '🔴', label: '즉시 응급 내원',     short: '지금 바로',      rank: 3, tone: 'red'    }
  };

  const AUTHORITY = 'MSD Veterinary Manual(2024–2025) · ASPCA Animal Poison Control Center 기준을 수의사가 정리';

  /* ─────────────────────── 공용 기준선(tier) ─────────────────────── */
  // 초콜릿: 테오브로민+카페인 합계 mg/kg (MSD: 20 / 40–50 / ≥60)
  const MX_TIERS = [
    { at: 20, level: 'watch', note: '구역·구토·설사·갈증' },
    { at: 40, level: 'call',  note: '빠른 맥·부정맥 등 심장 독성' },
    { at: 60, level: 'er',    note: '발작·경련' }
  ];
  const CAFFEINE_TIERS = [
    { at: 3,  level: 'call', note: '안절부절·구토·빈맥' },
    { at: 10, level: 'er',   note: '근육 떨림·부정맥·경련' }
  ];
  const ALLIUM_ONION = {
    dog: [{ at: 5, level: 'call', note: '용혈성 빈혈 위험 시작' }, { at: 15, level: 'er', note: '임상 증상이 보고된 양' }],
    cat: [{ at: 1, level: 'call', note: '고양이는 훨씬 적은 양에도 위험' }, { at: 5, level: 'er', note: '임상 증상이 보고된 양' }]
  };
  const ALLIUM_GARLIC = {
    dog: [{ at: 1, level: 'call', note: '마늘은 양파의 3~5배 독성' }, { at: 5, level: 'er', note: '임상 증상이 보고된 양' }],
    cat: [{ at: 0.5, level: 'call', note: '고양이는 소량도 위험' }, { at: 2, level: 'er', note: '임상 증상이 보고된 양' }]
  };

  const G = [ // 결과에 항상 함께 나가는 공통 원칙
    '임의로 구토를 유도하지 마세요. 구토 유도는 약물 종류·시간·상태에 따라 금기가 있고, 잘못하면 흡인성 폐렴이 생깁니다.',
    '우유나 물을 억지로 먹이지 마세요. 흡인·구토를 키울 수 있습니다.',
    '사람 약을 임의로 먹이지 마세요. 해독제로 쓰이는 약도 수의사 판단 없이는 위험합니다.'
  ];

  /* ─────────────────────────── 데이터 ─────────────────────────── */
  const CHOC_UNITS = [
    { id: 'g', label: 'g', g: 1 },
    { id: 'piece', label: '조각(약 5g)', g: 5 },
    { id: 'bar', label: '한 개(50g)', g: 50 }
  ];
  const chocSigns = ['구토·설사·복부 팽만', '안절부절·과잉 흥분·근육 떨림', '빠른 맥·호흡 곤란·체온 상승', '심한 경우 경련·혼수'];
  const chocTodos = ['먹은 시각·제품·양을 메모하세요(포장지 사진이 가장 정확합니다).', '지금 상태(구토·떨림·맥박)를 30분마다 확인하세요.', '위험 구간이면 이동 중에도 몸을 따뜻하게 유지하고 목줄은 느슨하게 하세요.'];
  const chocDonts = ['커피·에너지드링크를 먹여 깨우려 하지 마세요(카페인이 증상을 악화시킵니다).', '겉포장의 "다크" 표기만 믿지 말고 코코아 함량을 확인하세요.'];

  const ITEMS = [
    /* ── 초콜릿 계열 ── */
    {
      id: 'choco-white', name: '화이트초콜릿', cat: 'food', emoji: '🤍',
      keywords: ['화이트', 'white', '초콜릿', 'chocolate'],
      units: CHOC_UNITS,
      rule: { type: 'conc', per: 0.04, base: 'g', scale: '테오브로민+카페인', tiers: MX_TIERS },
      onset: '6~12시간',
      signs: ['대개 증상 없음(메틸잔틴이 거의 없음)', '과량이면 지방·당분에 의한 구토·설사'],
      todos: ['양이 많으면 구토·설사 여부만 관찰하세요.', '다른 초콜릿이 섞여 있었는지 확인하세요.'],
      donts: ['화이트초콜릿은 안전하다고 다른 초콜릿까지 괜찮은 것은 아닙니다.'],
      notes: ['화이트초콜릿은 메틸잔틴이 0.04mg/g으로 사실상 무시할 수준입니다(MSD). 문제는 지방·당분에 의한 위장 장애와 췌장염 위험입니다.']
    },
    {
      id: 'choco-milk', name: '밀크초콜릿', cat: 'food', emoji: '🍫',
      keywords: ['밀크', 'milk', '초콜릿', 'chocolate', '초코'],
      units: CHOC_UNITS,
      rule: { type: 'conc', per: 2.3, base: 'g', scale: '테오브로민+카페인', tiers: MX_TIERS },
      onset: '6~12시간',
      signs: chocSigns, todos: chocTodos, donts: chocDonts,
      notes: ['밀크초콜릿은 2.3mg/g입니다. 5kg 강아지 기준 44g(약 9조각)부터 경미한 증상 구간에 들어갑니다.']
    },
    {
      id: 'choco-dark', name: '다크초콜릿', cat: 'food', emoji: '🍫',
      keywords: ['다크', 'dark', '초콜릿', 'chocolate', '초코', '카카오'],
      units: CHOC_UNITS,
      rule: { type: 'conc', per: 5.5, base: 'g', scale: '테오브로민+카페인', tiers: MX_TIERS },
      onset: '6~12시간',
      signs: chocSigns, todos: chocTodos, donts: chocDonts,
      notes: ['다크·세미스위트 초콜릿은 5.3~5.6mg/g입니다. 같은 무게라도 밀크초콜릿의 2배 이상 위험합니다.']
    },
    {
      id: 'choco-bakers', name: '무가당 베이킹초콜릿', cat: 'food', emoji: '🧱',
      keywords: ['베이킹', 'baking', '무가당', 'baker', '제과'],
      units: CHOC_UNITS,
      rule: { type: 'conc', per: 15.5, base: 'g', scale: '테오브로민+카페인', tiers: MX_TIERS },
      onset: '6~12시간',
      signs: chocSigns, todos: chocTodos, donts: chocDonts,
      notes: ['무가당 베이킹초콜릿은 15.5mg/g으로 초콜릿 중 독성이 매우 높습니다. 5kg 강아지 기준 7g(한 조각 반)만으로도 주의 구간입니다.']
    },
    {
      id: 'cocoa-powder', name: '코코아 파우더', cat: 'food', emoji: '🥄',
      keywords: ['코코아', '카카오', 'cocoa', '파우더', '가루', '초콜릿'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'spoon', label: '큰술(약 5g)', g: 5 }],
      rule: { type: 'conc', per: 28.5, base: 'g', scale: '테오브로민+카페인', tiers: MX_TIERS },
      onset: '6~12시간',
      signs: chocSigns, todos: chocTodos, donts: chocDonts,
      notes: ['코코아 파우더는 28.5mg/g으로 가장 농도가 높습니다(MSD). 5kg 강아지 기준 4g(큰술 하나)이면 심장 독성 구간에 가깝습니다.']
    },
    {
      id: 'choco-cocoa-pct', name: '초콜릿(코코아 % 표기)', cat: 'food', emoji: '🏷️',
      keywords: ['몰%', '코코아함량', '카카오%', '다크', '초콜릿'],
      units: CHOC_UNITS,
      rule: { type: 'cocoa', tiers: MX_TIERS },
      onset: '6~12시간',
      signs: chocSigns, todos: chocTodos, donts: chocDonts,
      notes: ['포장에 적힌 코코아 함량(%)으로 계산합니다. MSD 기준 "무가당초콜릿 15.5mg/g × 함량"으로 환산합니다. 예: 70% → 10.9mg/g.']
    },
    {
      id: 'cocoa-mulch', name: '카카오 껍질 멀치(정원용)', cat: 'object', emoji: '🌱',
      keywords: ['멀치', '껍질', 'mulch', '정원', '카카오'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'handful', label: '한 줌(약 30g)', g: 30 }],
      rule: { type: 'conc', per: 9, base: 'g', scale: '테오브로민+카페인', tiers: MX_TIERS },
      onset: '6~12시간',
      signs: chocSigns, todos: chocTodos, donts: chocDonts,
      notes: ['정원용 카카오 멀치는 9mg/g입니다. 냄새가 달콤해 개가 잘 먹습니다. 일부 제품은 메틸잔틴을 제거했지만 표기만으로는 알 수 없습니다.']
    },

    /* ── 과일·건과 ── */
    {
      id: 'grape', name: '포도', cat: 'food', emoji: '🍇',
      keywords: ['포도', 'grape', '포도알', '과일'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'berry', label: '알(약 5g)', g: 5 }],
      rule: { type: 'fixed', levels: { dog: 'er', cat: 'er' } },
      onset: '6~12시간(GI) · 24~72시간(신부전)',
      signs: ['구토·설사(6~12시간 내)', '무기력·식욕 저하·복통', '소변량 감소 → 24~72시간 내 무뇨성 신부전'],
      todos: ['먹은 시각과 알 수를 세어 두세요.', '지금 바로 병원에 전화해 구토 유도·활성탄 여부를 상의하세요.', '이동 전 마지막 소변 시간을 확인하세요.'],
      donts: ['"한 알은 괜찮다"고 판단하지 마세요. 개체차가 커서 안전한 양이 정해져 있지 않습니다.', '구토를 시키려고 소금물을 먹이지 마세요(소금 중독 위험).'],
      notes: ['포도·건포도 중독은 특이체질 반응이라 섭취량과 무관하게 신부전이 올 수 있습니다. MSD는 "체중 4.5kg당 1알을 넘으면 위험"으로 봅니다. 신부전이 시작되면 예후가 매우 나쁘므로, 증상이 없어도 빨리 평가받는 것이 원칙입니다.']
    },
    {
      id: 'raisin', name: '건포도', cat: 'food', emoji: '🍇',
      keywords: ['건포도', 'raisin', 'sultana', '커런트'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'berry', label: '알(약 0.5g)', g: 0.5 }],
      rule: { type: 'fixed', levels: { dog: 'er', cat: 'er' } },
      onset: '6~12시간(GI) · 24~72시간(신부전)',
      signs: ['구토·설사', '무기력·식욕 저하', '소변량 감소·무뇨'],
      todos: ['먹은 양과 시각을 확인하고 바로 병원에 전화하세요.', '건포도가 든 빵·쿠키·시리얼도 같은 위험입니다.'],
      donts: ['건포도는 수분이 빠져 포도보다 단위 무게당 위험이 큽니다. 적은 양이라도 넘기지 마세요.'],
      notes: ['건포도·커런트는 포도와 같은 신부전 위험이 있습니다. 4.5kg당 1알을 넘으면 위험 구간으로 봅니다.']
    },
    {
      id: 'macadamia', name: '마카다미아', cat: 'food', emoji: '🌰',
      keywords: ['마카다미아', 'macadamia', '견과', '너트'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'nut', label: '알(약 2g)', g: 2 }],
      rule: { type: 'gkg', below: 'watch', tiers: [{ at: 1, level: 'call', note: '구토·뒷다리 허약·떨림' }, { at: 2.4, level: 'call', note: '임상 증상이 보고된 양(대개 48시간 내 회복)' }] },
      onset: '12시간 이내',
      signs: ['뒷다리 허약·비틀거림', '구토·우울·떨림', '체온 상승'],
      todos: ['먹은 알 수와 무게를 확인하세요.', '12~48시간은 계단·높은 곳을 막고 미끄러지지 않게 해 주세요.'],
      donts: ['마카다미아가 든 초콜릿 쿠키라면 초콜릿 계산도 함께 하세요.'],
      notes: ['개에서만 보고된 증후군입니다. 대개 12~48시간 내 스스로 회복하지만, 1~2g/kg 이상 먹었고 2시간 이내라면 구토 유도를 고려합니다(MSD). 지방 함량이 높아 췌장염 위험도 있습니다.']
    },

    /* ── 감미료 ── */
    {
      id: 'xylitol', name: '자일리톨', cat: 'food', emoji: '🍬',
      keywords: ['자일리톨', 'xylitol', '껌', '무설탕', '민트', 'sugarfree'],
      units: [{ id: 'g', label: 'g(자일리톨)', g: 1 }, { id: 'gum', label: '껌 1개(자일리톨 0.3g)', g: 0.3 }, { id: 'mint', label: '민트 1개(0.2g)', g: 0.2 }],
      rule: {
        type: 'gkg', below: 'watch',
        tiers: {
          dog: [{ at: 0.05, level: 'call', note: '저혈당 위험 시작' }, { at: 0.1, level: 'er', note: '저혈당 위험(30분~12시간) — 즉시 혈당 확인' }, { at: 0.5, level: 'er', note: '급성 간부전 위험' }],
          cat: [{ at: 99, level: 'watch', note: '고양이 저혈당·간손상 보고 없음' }]
        }
      },
      onset: '30분~12시간(저혈당) · 24~48시간(간손상)',
      signs: ['구토·무기력·비틀거림', '저혈당에 의한 경련·혼수', '간손상 시 황달·혈액 응고 이상'],
      todos: ['제품 라벨의 자일리톨 함량을 확인해 g으로 계산하세요.', '저혈당은 30분 만에 올 수 있습니다. 이미 비틀거리면 즉시 응급입니다.', '먹은 시각을 정확히 기록해 병원에 알리세요.'],
      donts: ['"무설탕" 표기만 보고 안전하다고 넘기지 마세요. 껌·민트·비타민·시럽·치약까지 자일리톨이 들어 있습니다.', '집에서 설탕물을 먹여 저혈당을 버티려 하지 마세요. 흡인 위험이 큽니다.'],
      notes: ['개는 자일리톨 0.1g/kg 이상에서 저혈당, 0.5g/kg 이상에서 급성 간부전이 보고되었습니다(MSD). 껌 1개의 자일리톨은 제품마다 0.1~1g 이상 차이가 크므로 라벨 확인이 가장 정확합니다. 고양이는 현재까지 자일리톨 저혈당·간손상 보고가 없습니다.']
    },
    {
      id: 'xylitol-unknown', name: '자일리톨 제품(함량 모름)', cat: 'food', emoji: '❓',
      keywords: ['자일리톨', '함량', '모름', '무설탕', '시럽', '땅콩버터'],
      units: [],
      rule: { type: 'fixed', levels: { dog: 'call', cat: 'watch' } },
      onset: '30분~12시간',
      signs: ['구토·무기력·비틀거림', '경련(저혈당)'],
      todos: ['제품명과 라벨 사진을 찍어 병원에 보내세요.', '먹은 양(개수·무게)을 확인하세요.'],
      donts: ['함량을 모르면 "조금이라도 괜찮다"고 판단하지 마세요.'],
      notes: ['자일리톨 함량을 알 수 없는 제품(무설탕 땅콩버터·시럽·액상 영양제·치약 등)은 개는 병원 상의가 원칙입니다. 액상 가바펜틴처럼 자일리톨이 들어간 사람 약도 있습니다.']
    },

    /* ── 알리움(양파·마늘) ── */
    {
      id: 'onion', name: '양파', cat: 'food', emoji: '🧅',
      keywords: ['양파', 'onion', '카레', '볶음', '국물'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'each', label: '중간 크기 1개(약 150g)', g: 150 }],
      rule: { type: 'gkg', below: 'watch', tiers: ALLIUM_ONION },
      onset: '1~5일(빈혈)',
      signs: ['구토·설사·복통·식욕 저하', '점막 창백·무기력', '호흡·심박 증가, 황달, 붉거나 갈색 소변'],
      todos: ['익힌 양파·양파즙·양파가루도 독성이 그대로입니다. 요리 이름보다 실제 양을 확인하세요.', '먹은 날로부터 3~5일은 잇몸 색과 소변 색을 확인하세요.', '한 번에 많이 먹었거나 이미 창백하다면 즉시 내원하세요.'],
      donts: ['증상이 바로 없어도 안심하지 마세요. 빈혈은 3~5일 뒤에 나타납니다.', '집에서 철분제를 먹이지 마세요.'],
      notes: ['개는 생양파 15~30g/kg, 고양이는 5g/kg에서 임상 증상이 보고되었습니다(MSD). 체중의 0.5%를 넘으면 위험하다는 기준도 있습니다. 양파가루·튀김옷·국물은 농축되어 더 적은 양으로도 위험합니다.']
    },
    {
      id: 'garlic', name: '마늘', cat: 'food', emoji: '🧄',
      keywords: ['마늘', 'garlic', '갈릭', '마늘가루'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'clove', label: '쪽(약 6g)', g: 6 }],
      rule: { type: 'gkg', below: 'watch', tiers: ALLIUM_GARLIC },
      onset: '1~5일(빈혈)',
      signs: ['구토·설사·식욕 저하', '점막 창백·무기력', '황달·붉은 소변'],
      todos: ['마늘가루·마늘 오일·마늘 함유 간식의 함량을 확인하세요.', '먹은 뒤 3~5일은 잇몸 색을 확인하세요.'],
      donts: ['"마늘은 벼룩 예방에 좋다"는 민간요법은 하지 마세요. 독성만 있습니다.'],
      notes: ['마늘은 양파보다 3~5배 독성이 강합니다. 개 5g/kg 전후, 고양이는 그보다 훨씬 적은 양에서 위험합니다.']
    },
    {
      id: 'leek', name: '대파 · 쪽파', cat: 'food', emoji: '🌿',
      keywords: ['대파', '쪽파', '파', 'leek', 'scallion', 'green onion'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'stalk', label: '대 1개(약 50g)', g: 50 }],
      rule: { type: 'gkg', below: 'watch', tiers: ALLIUM_ONION },
      onset: '1~5일(빈혈)',
      signs: ['구토·설사', '점막 창백·무기력', '황달·붉은 소변'],
      todos: ['국·찌개·전골처럼 파가 든 음식을 먹었다면 전체 양을 확인하세요.', '3~5일간 잇몸 색을 확인하세요.'],
      donts: ['파가 든 국물만 먹은 경우도 무시하지 마세요.'],
      notes: ['대파·쪽파·부추는 모두 알리움 계열입니다. 양파와 같은 기전으로 용혈성 빈혈을 일으킵니다.']
    },
    {
      id: 'chives', name: '부추 · 차이브', cat: 'food', emoji: '🌱',
      keywords: ['부추', '차이브', 'chive', '만두', '잡채'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'handful', label: '한 줌(약 20g)', g: 20 }],
      rule: { type: 'gkg', below: 'watch', tiers: ALLIUM_GARLIC },
      onset: '1~5일(빈혈)',
      signs: ['구토·설사', '점막 창백·무기력', '황달·붉은 소변'],
      todos: ['만두·잡채·전처럼 다진 채소가 든 음식은 총량을 확인하세요.'],
      donts: ['소량이 든 음식을 반복해서 먹이지 마세요. 누적되면 빈혈이 옵니다.'],
      notes: ['부추·차이브는 알리움 중에서도 농축된 편입니다. 마늘에 준하는 기준으로 봅니다.']
    },

    /* ── 음료·주류 ── */
    {
      id: 'coffee', name: '커피(원두 추출)', cat: 'food', emoji: '☕',
      keywords: ['커피', 'coffee', '아메리카노', '카페인'],
      units: [{ id: 'ml', label: 'mL', g: 1 }, { id: 'cup', label: '한 잔(200mL)', g: 200 }],
      rule: { type: 'conc', below: 'watch', per: 0.4, base: 'mL', scale: '카페인', tiers: CAFFEINE_TIERS },
      onset: '1~4시간',
      signs: ['안절부절·과잉 흥분', '구토·빈맥·호흡 증가', '근육 떨림·경련'],
      todos: ['커피·커피 찌꺼기·커피 캡슐을 모두 확인하세요.', '증상이 있으면 조용하고 어두운 곳에서 안정시키세요.'],
      donts: ['커피로 잠을 깨우려 하지 마세요.', '카페인 함량이 높은 에너지드링크·다이어트 보조제도 같은 위험입니다.'],
      notes: ['커피는 카페인 0.4mg/mL 정도입니다. 카페인은 개에서 3mg/kg 전후부터 안절부절, 10mg/kg 이상에서 떨림·경련이 보고됩니다.']
    },
    {
      id: 'espresso', name: '에스프레소 · 진한 커피', cat: 'food', emoji: '☕',
      keywords: ['에스프레소', 'espresso', '샷', '진한커피'],
      units: [{ id: 'ml', label: 'mL', g: 1 }, { id: 'shot', label: '샷(30mL)', g: 30 }],
      rule: { type: 'conc', below: 'watch', per: 2.1, base: 'mL', scale: '카페인', tiers: CAFFEINE_TIERS },
      onset: '1~4시간',
      signs: ['안절부절·과잉 흥분', '구토·빈맥', '근육 떨림·경련'],
      todos: ['샷 수와 남은 잔을 확인하세요.'],
      donts: ['찌꺼기를 핥은 경우도 계산에 넣으세요.'],
      notes: ['에스프레소는 카페인 2mg/mL 이상으로 커피보다 5배 진합니다. 30mL 한 샷이 5kg 강아지에게 12mg/kg이 넘습니다.']
    },
    {
      id: 'energy-drink', name: '에너지드링크', cat: 'food', emoji: '🥤',
      keywords: ['에너지드링크', '레드불', '몬스터', 'energy', '카페인'],
      units: [{ id: 'ml', label: 'mL', g: 1 }, { id: 'can', label: '캔(250mL)', g: 250 }],
      rule: { type: 'conc', below: 'watch', per: 0.32, base: 'mL', scale: '카페인', tiers: CAFFEINE_TIERS },
      onset: '1~4시간',
      signs: ['안절부절·빈맥', '구토·호흡 증가', '떨림·경련'],
      todos: ['캔 용량과 남은 양을 확인하세요.', '자일리톨·타우린이 든 제품도 많습니다.'],
      donts: ['카페인 외에 각성제가 들어 있어 소량도 증상이 클 수 있습니다.'],
      notes: ['에너지드링크는 카페인 0.3mg/mL 전후입니다. 250mL 캔 하나에 80mg 전후의 카페인이 들어 있습니다.']
    },
    {
      id: 'caffeine-pill', name: '카페인 정(각성제)', cat: 'med', emoji: '💊',
      keywords: ['카페인', 'caffeine', '각성제', '정'],
      units: [{ id: 'p100', label: '정(100mg)', mg: 100 }, { id: 'p200', label: '정(200mg)', mg: 200 }],
      rule: { type: 'mgkg', below: 'watch', tiers: CAFFEINE_TIERS },
      onset: '30분~2시간',
      signs: ['심한 안절부절·빈맥', '구토·고열', '떨림·경련·부정맥'],
      todos: ['먹은 정 수를 정확히 세어 알려주세요.', '포장을 함께 가져가세요.'],
      donts: ['구토를 임의로 유도하지 마세요.'],
      notes: ['카페인 정은 1정에 100~200mg으로, 5kg 강아지가 1정만 먹어도 20~40mg/kg입니다. 즉시 응급 구간입니다.']
    },
    {
      id: 'soju', name: '소주', cat: 'food', emoji: '🍶',
      keywords: ['소주', '술', '알코올', 'soju', 'ethanol'],
      units: [{ id: 'ml', label: 'mL', g: 1 }, { id: 'glass', label: '잔(50mL)', g: 50 }],
      rule: { type: 'conc', below: 'watch', per: 0.126, base: 'mL', scale: '에탄올', tiers: { dog: [{ at: 0.3, level: 'call', note: '비틀거림·구토' }, { at: 1, level: 'er', note: '저체온·경련·호흡 억제' }], cat: [{ at: 0.2, level: 'call', note: '고양이는 더 민감' }, { at: 0.6, level: 'er', note: '혼수·호흡 억제' }] } },
      onset: '30분~1시간',
      signs: ['비틀거림·몸을 못 가눔', '구토·침 흘림', '저체온·느린 호흡·경련'],
      todos: ['먹은 양(mL)과 도수를 확인하세요.', '체온을 재고, 젖은 털은 말려 주세요.', '의식이 있으면 물을 권하지 말고 바로 병원으로 가세요.'],
      donts: ['술을 물로 희석해 토하게 하지 마세요. 흡인 위험이 큽니다.', '커피로 깨우려 하지 마세요.'],
      notes: ['에탄올 위험 구간은 개 0.3g/kg(경증)~1g/kg 이상(중증)입니다. 5kg 강아지가 소주 한 잔(50mL)을 먹으면 약 1.26g/kg으로 중증 구간입니다. 저혈당·저체온이 동반될 수 있습니다.']
    },
    {
      id: 'beer', name: '맥주', cat: 'food', emoji: '🍺',
      keywords: ['맥주', 'beer', '알코올'],
      units: [{ id: 'ml', label: 'mL', g: 1 }, { id: 'can', label: '캔(355mL)', g: 355 }],
      rule: { type: 'conc', below: 'watch', per: 0.036, base: 'mL', scale: '에탄올', tiers: { dog: [{ at: 0.3, level: 'call', note: '비틀거림·구토' }, { at: 1, level: 'er', note: '저체온·경련' }], cat: [{ at: 0.2, level: 'call', note: '고양이는 더 민감' }, { at: 0.6, level: 'er', note: '혼수·호흡 억제' }] } },
      onset: '30분~1시간',
      signs: ['비틀거림·졸림', '구토·저체온', '느린 호흡'],
      todos: ['먹은 양(mL)을 확인하세요.', '체온 유지와 안정이 우선입니다.'],
      donts: ['맥주에 든 홉도 개에게는 위험합니다.'],
      notes: ['맥주(4.5%)는 에탄올 0.036g/mL 정도입니다. 5kg 강아지가 캔 하나(355mL)를 먹으면 약 2.5g/kg으로 치명 구간에 가깝습니다.']
    },
    {
      id: 'wine', name: '와인', cat: 'food', emoji: '🍷',
      keywords: ['와인', 'wine', '알코올'],
      units: [{ id: 'ml', label: 'mL', g: 1 }, { id: 'glass', label: '잔(150mL)', g: 150 }],
      rule: { type: 'conc', below: 'watch', per: 0.095, base: 'mL', scale: '에탄올', tiers: { dog: [{ at: 0.3, level: 'call', note: '비틀거림·구토' }, { at: 1, level: 'er', note: '저체온·경련' }], cat: [{ at: 0.2, level: 'call', note: '고양이는 더 민감' }, { at: 0.6, level: 'er', note: '혼수·호흡 억제' }] } },
      onset: '30분~1시간',
      signs: ['비틀거림·졸림', '구토·저체온', '느린 호흡'],
      todos: ['먹은 양과 도수를 확인하세요.', '포도가 들어간 와인이라면 포도 중독도 함께 봐야 합니다.'],
      donts: ['적은 양이라도 안심하지 마세요.'],
      notes: ['와인(12%)은 에탄올 0.095g/mL 정도입니다.']
    },

    /* ── 음식 기타 ── */
    {
      id: 'bread-dough', name: '생빵반죽', cat: 'food', emoji: '🍞',
      keywords: ['빵반죽', '반죽', 'dough', '생빵', '이스트'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'lump', label: '덩어리(약 100g)', g: 100 }],
      rule: { type: 'gkg', below: 'watch', tiers: [{ at: 5, level: 'call', note: '위 팽창·에탄올' }, { at: 10, level: 'er', note: '위 확장·염전 위험' }] },
      onset: '30분~2시간',
      signs: ['복부 팽만·구토 시도', '비틀거림(에탄올)', '심한 경우 위 확장·염전'],
      todos: ['먹은 양과 시간을 확인하세요.', '복부 팽만과 헛구역질이 보이면 즉시 응급입니다.'],
      donts: ['물을 많이 먹이지 마세요. 위에서 반죽이 더 부풉니다.', '구토를 억지로 유도하지 마세요.'],
      notes: ['생빵반죽은 위에서 발효해 부풀고 에탄올을 만듭니다. 5g/kg 이상이면 위험하고, 10g/kg 이상이면 위 확장·염전 위험이 큽니다.']
    },
    {
      id: 'avocado', name: '아보카도', cat: 'food', emoji: '🥑',
      keywords: ['아보카도', 'avocado', '페르신'],
      units: [],
      rule: { type: 'fixed', levels: { dog: 'watch', cat: 'watch' } },
      onset: '수 시간',
      signs: ['구토·설사', '복통', '과량이면 췌장염(지방)'],
      todos: ['씨와 껍질은 특히 잘 먹지 않게 치우세요.', '구토·설사가 24시간 넘으면 병원에 가세요.'],
      donts: ['아보카도 오일·과카몰리(양파·마늘 함유)를 먹이지 마세요.'],
      notes: ['개의 아보카도 중독은 드물고 대개 위장 증상 정도입니다. 다만 조류·토끼에게는 치명적이고, 지방 함량이 높아 췌장염 위험이 있습니다.']
    },
    {
      id: 'milk', name: '우유', cat: 'food', emoji: '🥛',
      keywords: ['우유', 'milk', '유당', '락토'],
      units: [{ id: 'ml', label: 'mL', g: 1 }, { id: 'cup', label: '컵(200mL)', g: 200 }],
      rule: { type: 'fixed', levels: { dog: 'watch', cat: 'watch' } },
      onset: '수 시간~1일',
      signs: ['설사·복부 팽만', '구토·가스'],
      todos: ['설사가 있으면 물을 마실 수 있게 두세요.', '증상이 2일 넘으면 병원에 가세요.'],
      donts: ['우유로 약을 먹이지 마세요.'],
      notes: ['대부분의 개·고양이는 유당 분해 능력이 떨어져 설사·가스가 생깁니다. 중독은 아니지만 어린 동물에서는 탈수로 이어질 수 있습니다.']
    },
    {
      id: 'cheese', name: '치즈', cat: 'food', emoji: '🧀',
      keywords: ['치즈', 'cheese', '유제품'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'slice', label: '한 장(약 20g)', g: 20 }],
      rule: { type: 'fixed', levels: { dog: 'watch', cat: 'watch' } },
      onset: '수 시간',
      signs: ['설사·구토', '복부 팽만'],
      todos: ['염분·지방이 높습니다. 한 조각 이상은 피하세요.'],
      donts: ['곰팡이 치즈·양파가 든 치즈는 먹이지 마세요.'],
      notes: ['치즈는 유당·지방·염분 때문에 위장 장애와 췌장염 위험이 있습니다. 약 먹일 때 소량 쓰는 경우도 있지만 반복 급여는 권하지 않습니다.']
    },
    {
      id: 'ham', name: '햄 · 소시지', cat: 'food', emoji: '🥓',
      keywords: ['햄', '소시지', '베이컨', '짠음식', 'salt'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'slice', label: '한 장(약 20g)', g: 20 }],
      rule: { type: 'gkg', below: 'watch', tiers: [{ at: 30, level: 'call', note: '염분·지방 과다' }, { at: 80, level: 'er', note: '소금 중독·췌장염 위험' }] },
      onset: '수 시간~1일',
      signs: ['구토·설사·복통', '과량이면 갈증·경련(소금 중독)', '췌장염 시 심한 복통'],
      todos: ['먹은 양과 제품의 나트륨 표시를 확인하세요.', '물은 자유롭게 마시게 하고, 억지로 먹이지 마세요.'],
      donts: ['마늘이 든 소시지·햄은 알리움 중독도 함께 계산하세요.', '짠 음식 후 물을 억지로 많이 먹이지 마세요.'],
      notes: ['가공육은 나트륨 2~4% 수준입니다. 소금(NaCl) 중독은 개 2~3g/kg 전후에서 나타나므로 체중 5kg 기준 햄 300~400g이면 위험합니다.']
    },
    {
      id: 'bone-cooked', name: '닭뼈(익힘) · 갈라진 뼈', cat: 'food', emoji: '🍗',
      keywords: ['닭뼈', '뼈', 'bone', '치킨뼈', '익힌뼈'],
      units: [],
      rule: { type: 'fixed', levels: { dog: 'er', cat: 'er' } },
      onset: '수 시간~3일',
      signs: ['구토·식욕 저하', '침 흘림·삼킴 곤란', '복통·혈변·무기력'],
      todos: ['닭뼈를 먹었다면 양과 상관없이 병원에 전화하세요.', '입 안·목에 걸린 느낌이면 입을 벌려 확인하되 손을 넣지 마세요.'],
      donts: ['뼈를 뺄 목적이 아니라면 구토를 유도하지 마세요. 식도에서 더 다칠 수 있습니다.', '익힌 뼈는 부러지면 바늘처럼 갈라져 천공을 일으킵니다.'],
      notes: ['익힌 닭뼈는 갈라진 조각이 식도·위·장을 뚫을 수 있고, CT·수술이 필요한 경우가 많습니다. 증상이 없어도 48~72시간은 확인이 필요합니다.']
    },
    {
      id: 'bone-raw', name: '생뼈 · 큰 뼈', cat: 'food', emoji: '🦴',
      keywords: ['생뼈', '사골', '족발', 'raw bone'],
      units: [],
      rule: { type: 'fixed', levels: { dog: 'call', cat: 'call' } },
      onset: '수 시간~3일',
      signs: ['치아 손상·잇몸 출혈', '구토·변비·혈변', '식욕 저하'],
      todos: ['먹은 양과 뼈 종류를 확인하세요.', '48~72시간은 구토·혈변·배변 상태를 보세요.'],
      donts: ['익힌 뼈로 바꿔 주지 마세요. 더 위험합니다.', '뼈를 뺄 목적으로 억지로 토하게 하지 마세요.'],
      notes: ['생뼈는 갈라지지 않아 천공 위험은 낮지만, 치아 골절·장 폐색·세균 오염 위험이 있습니다. 큰 뼈를 통째로 삼키면 폐색 위험이 커집니다.']
    },
    {
      id: 'nuts', name: '호두 · 아몬드 등 견과', cat: 'food', emoji: '🥜',
      keywords: ['호두', '아몬드', '견과', 'nut', '피칸'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'nut', label: '알(약 3g)', g: 3 }],
      rule: { type: 'gkg', below: 'watch', tiers: [{ at: 5, level: 'call', note: '지방·폐색 위험' }, { at: 20, level: 'er', note: '췌장염·폐색 위험' }] },
      onset: '수 시간~1일',
      signs: ['구토·설사', '복통', '과량이면 췌장염'],
      todos: ['먹은 알 수를 세세요.', '호두 곰팡이(진균독)가 있으면 더 위험합니다.'],
      donts: ['마카다미아는 따로 계산하세요(신경 증상).'],
      notes: ['견과류 자체의 독성은 크지 않지만 지방이 많아 췌장염·위장 장애를 일으키고, 통째로 삼키면 폐색 위험이 있습니다.']
    },

    /* ── 사람 약 ── */
    {
      id: 'acetaminophen', name: '아세트아미노펜(타이레놀)', cat: 'med', emoji: '💊',
      keywords: ['타이레놀', '아세트아미노펜', 'tylenol', 'acetaminophen', '해열제', '파라세타몰'],
      units: [{ id: 't500', label: '정(500mg)', mg: 500 }, { id: 't325', label: '정(325mg)', mg: 325 }, { id: 'syrup', label: '시럽 1mL(32mg)', mg: 32 }],
      rule: { type: 'mgkg', below: 'watch', tiers: { dog: [{ at: 50, level: 'call', note: '간손상·메트헤모글로빈 위험' }, { at: 100, level: 'er', note: '임상 증상이 나타나는 양' }], cat: [{ at: 1, level: 'call', note: '고양이는 소량도 위험' }, { at: 10, level: 'er', note: '일부 고양이에서 증상이 보고된 양' }] } },
      onset: '수 시간~24시간',
      signs: ['구토·무기력·식욕 저하', '잇몸·혀가 갈색/청색(메트헤모글로빈)', '얼굴·발 부종, 호흡 곤란', '황달(간손상)'],
      todos: ['먹은 정 수와 제품(500mg/325mg/시럽)을 정확히 알려주세요.', '포장지나 약통을 가지고 바로 병원으로 가세요.', '고양이는 한 알만 먹어도 응급입니다.'],
      donts: ['절대 집에서 해열제를 먹이지 마세요. 개·고양이용 해열제는 따로 있습니다.', '구토를 임의로 유도하지 마세요.'],
      notes: ['개는 100mg/kg 이상에서 증상이 나타나고 200mg/kg 이상에서 메트헤모글로빈혈증이 보고됩니다. 고양이는 40~50mg/kg에서 중독되며 10mg/kg에서도 증상이 보고되었습니다(MSD). 해독제(N-아세틸시스테인)는 빠를수록 효과적입니다.']
    },
    {
      id: 'ibuprofen', name: '이부프로펜(부루펜)', cat: 'med', emoji: '💊',
      keywords: ['이부프로펜', '부루펜', 'ibuprofen', '소염진통제', 'NSAIDs'],
      units: [{ id: 't200', label: '정(200mg)', mg: 200 }, { id: 't400', label: '정(400mg)', mg: 400 }],
      rule: { type: 'mgkg', below: 'watch', tiers: { dog: [{ at: 50, level: 'call', note: '위장관 궤양' }, { at: 100, level: 'er', note: '신장 손상' }], cat: [{ at: 5, level: 'call', note: '고양이는 매우 민감' }, { at: 25, level: 'er', note: '신부전·신경 증상' }] } },
      onset: '수 시간~3일',
      signs: ['구토·흑변·복통', '식욕 저하·무기력', '소변량 변화(신장 손상)', '경련(고용량)'],
      todos: ['먹은 정 수와 시간을 알려주세요.', '흑변·구토가 있으면 바로 내원하세요.'],
      donts: ['다른 소염진통제(나프록센·아스피린)와 함께 먹었다면 더 위험합니다. 반드시 알리세요.'],
      notes: ['개는 50mg/kg 전후 위장관 궤양, 100mg/kg 이상에서 신장 손상이 보고됩니다. 고양이는 5~10mg/kg만으로 위험해 훨씬 민감합니다.']
    },
    {
      id: 'naproxen', name: '나프록센(낙센)', cat: 'med', emoji: '💊',
      keywords: ['나프록센', '낙센', 'naproxen', '소염진통제'],
      units: [{ id: 't250', label: '정(250mg)', mg: 250 }],
      rule: { type: 'mgkg', below: 'watch', tiers: { dog: [{ at: 2.5, level: 'call', note: '위장관 손상' }, { at: 5, level: 'er', note: '신장·위장관 중증 손상' }], cat: [{ at: 1, level: 'call', note: '고양이는 매우 민감' }, { at: 2.5, level: 'er', note: '신부전 위험' }] } },
      onset: '수 시간~3일',
      signs: ['구토·흑변·복통', '무기력·식욕 저하', '소변량 감소'],
      todos: ['먹은 정 수를 알려주세요.', '흑변이 나오면 즉시 응급입니다.'],
      donts: ['나프록센은 반감기가 길어 한 알도 오래 작용합니다. 적은 양이라도 넘기지 마세요.'],
      notes: ['나프록센은 개 5mg/kg 전후부터 위장관·신장 손상이 보고되는 강한 NSAID입니다. 고양이는 1정(250mg)만으로 치명적일 수 있습니다.']
    },
    {
      id: 'aspirin', name: '아스피린', cat: 'med', emoji: '💊',
      keywords: ['아스피린', 'aspirin', '아세틸살리실산'],
      units: [{ id: 't100', label: '정(100mg)', mg: 100 }, { id: 't500', label: '정(500mg)', mg: 500 }],
      rule: { type: 'mgkg', below: 'watch', tiers: { dog: [{ at: 25, level: 'call', note: '위장관 자극·출혈' }, { at: 50, level: 'er', note: '중증 출혈·신장 손상' }], cat: [{ at: 10, level: 'call', note: '고양이는 대사가 느림' }, { at: 25, level: 'er', note: '중증 중독' }] } },
      onset: '수 시간~2일',
      signs: ['구토·복통·흑변', '잇몸 출혈·멍', '빠른 호흡(산성화)'],
      todos: ['먹은 정 수와 시간을 알려주세요.', '다른 약(스테로이드·소염제)을 함께 먹였는지 알리세요.'],
      donts: ['출혈 위험이 있어 임의로 다른 진통제를 추가하지 마세요.'],
      notes: ['개는 25mg/kg 전후에서 위장관 자극, 고양이는 10mg/kg 전후에서 위험합니다. 고양이는 글루쿠론산 포합 능력이 낮아 아스피린이 오래 남습니다.']
    },
    {
      id: 'cold-medicine', name: '종합감기약 · 종합영양제', cat: 'med', emoji: '🧴',
      keywords: ['감기약', '종합감기약', '콜드', '영양제', 'pseudoephedrine'],
      units: [],
      rule: { type: 'fixed', levels: { dog: 'call', cat: 'call' } },
      onset: '수 시간',
      signs: ['안절부절·빈맥(슈도에페드린)', '구토·졸림', '간손상(아세트아미노펜)'],
      todos: ['제품 이름과 성분표를 사진으로 찍어 병원에 보내세요.', '한 알에 여러 성분이 들어 있어 계산이 어렵습니다.'],
      donts: ['성분을 모른 채 "한 알은 괜찮다"고 판단하지 마세요.'],
      notes: ['종합감기약은 아세트아미노펜·슈도에페드린·항히스타민이 섞여 있어 개·고양이에게 위험합니다. 성분표가 가장 중요한 정보입니다.']
    },

    /* ── 식물 ── */
    {
      id: 'lily', name: '백합(나리)', cat: 'plant', emoji: '🌸',
      keywords: ['백합', '나리', 'lily', '꽃', '꽃가루', '꽃병'],
      units: [],
      rule: { type: 'fixed', levels: { dog: 'call', cat: 'er' } },
      onset: '6~24시간(신부전)',
      signs: ['구토·침 흘림·무기력', '식욕 저하', '소변량 감소 → 24~72시간 내 신부전'],
      todos: ['고양이는 잎·꽃가루·꽃병 물만 접촉해도 위험합니다. 바로 병원으로 가세요.', '꽃 종류를 사진으로 찍어 가져가세요(백합인지 확인이 중요합니다).', '털에 묻은 꽃가루를 씻어 주세요(핥아 먹는 것을 막습니다).'],
      donts: ['증상이 없어도 기다리지 마세요. 신부전이 시작되면 회복이 어렵습니다.', '집에서 물을 억지로 먹이지 마세요.'],
      notes: ['진짜 백합(Lilium·Hemerocallis)은 고양이에게 치명적입니다. 잎·꽃·꽃가루·꽃병 물 어느 것도 소량이 안전하지 않습니다. 개는 위장 증상 정도지만 구토·설사가 심할 수 있습니다.']
    },
    {
      id: 'aloe', name: '알로에', cat: 'plant', emoji: '🪴',
      keywords: ['알로에', 'aloe', '식물'],
      units: [{ id: 'g', label: 'g', g: 1 }, { id: 'leaf', label: '잎 조각(약 20g)', g: 20 }],
      rule: { type: 'fixed', levels: { dog: 'watch', cat: 'watch' } },
      onset: '6~12시간',
      signs: ['구토·설사', '복통', '무기력'],
      todos: ['먹은 부위(잎·젤)와 양을 확인하세요.', '설사가 심하면 물을 마실 수 있게 하세요.'],
      donts: ['알로에 젤을 치료 목적으로 먹이지 마세요.'],
      notes: ['알로에의 안트라퀴논 성분이 설사를 일으킵니다. 대개 경미하지만 어린 동물은 탈수에 주의해야 합니다.']
    },
    {
      id: 'houseplant-unknown', name: '이름 모르는 식물', cat: 'plant', emoji: '🌿',
      keywords: ['식물', '풀', '잎', '꽃', '모름'],
      units: [],
      rule: { type: 'fixed', levels: { dog: 'call', cat: 'call' } },
      onset: '수 시간',
      signs: ['구토·침 흘림', '입 안 자극·부종', '무기력'],
      todos: ['먹은 식물 사진(잎·꽃·줄기)을 찍어 병원에 보내세요.', '토사물에 식물 조각이 있으면 함께 가져가세요.'],
      donts: ['이름을 모르면 "흔한 풀이겠지"라고 넘기지 마세요.'],
      notes: ['식물 중독은 종에 따라 위험도가 크게 다릅니다. 사진 한 장이 진단에 가장 도움이 됩니다.']
    },

    /* ── 사물 ── */
    {
      id: 'battery', name: '건전지', cat: 'object', emoji: '🔋',
      keywords: ['건전지', '배터리', 'battery', '버튼전지'],
      units: [],
      rule: { type: 'fixed', levels: { dog: 'er', cat: 'er' } },
      onset: '수십 분~수 시간',
      signs: ['침 흘림·입 통증', '구토·식욕 저하', '복통·흑변(소화관 손상)'],
      todos: ['먹은 건전지 종류(알카라인/리튬·버튼형)와 시각을 알려주세요.', '버튼형 리튬 전지는 식도에 걸리면 수 시간 안에 구멍이 뚫립니다. 즉시 내원하세요.', '같은 종류의 새 건전지를 가져가면 크기 확인에 도움이 됩니다.'],
      donts: ['토하게 하지 마세요. 식도에서 다시 손상을 줍니다.', '물을 먹이지 마세요.'],
      notes: ['알카라인 건전지는 내용물이 액화 괴사를 일으키고, 버튼형 리튬 전지는 식도에 걸리면 2시간 안에도 천공이 올 수 있습니다. 증상이 없어도 응급입니다.']
    },
    {
      id: 'linear-object', name: '실 · 끈 · 스타킹', cat: 'object', emoji: '🧵',
      keywords: ['실', '끈', '스타킹', '노끈', 'string', 'linear'],
      units: [],
      rule: { type: 'fixed', levels: { dog: 'er', cat: 'er' } },
      onset: '수 시간~2일',
      signs: ['구토·구역질', '혀에 걸린 실', '복통·무기력(장 절개 위험)'],
      todos: ['입 밖으로 나온 실을 절대 당기지 말고, 보이는 길이만큼 잘라 두세요.', '바로 병원으로 가세요.'],
      donts: ['실을 잡아당기면 장이 칼처럼 잘립니다. 절대 당기지 마세요.', '구토를 유도하지 마세요.'],
      notes: ['선형 이물은 장에 고정된 채 조여져 장 절개가 필요합니다. 시간이 지날수록 예후가 나빠집니다.']
    },
    {
      id: 'object-plastic', name: '장난감 조각 · 비닐', cat: 'object', emoji: '🧸',
      keywords: ['장난감', '비닐', '플라스틱', '이물', '봉제'],
      units: [],
      rule: { type: 'fixed', levels: { dog: 'call', cat: 'call' } },
      onset: '수 시간~3일',
      signs: ['구토·식욕 저하', '복통·배변 곤란', '무기력'],
      todos: ['무엇을 먹었는지, 크기와 재질을 알려주세요.', '48~72시간은 구토·배변을 확인하세요.'],
      donts: ['설사제를 임의로 먹이지 마세요. 폐색이면 더 위험해집니다.'],
      notes: ['크기·모양에 따라 폐색 위험이 달라집니다. 구멍이 뚫리거나 걸릴 수 있는 것은 수술이 필요할 수 있습니다.']
    },

    /* ── 안전 음식 ── */
    { id: 'apple', name: '사과(과육)', cat: 'safe', emoji: '🍎', keywords: ['사과', 'apple'], kcalPer100g: 52,
      rule: { type: 'safe' }, portionNote: '씨와 심지는 제거하세요(씨에 시안화물 전구체).',
      signs: [], todos: ['껍질째 소량은 괜찮지만 잘게 썰어 주세요.'], donts: ['사과씨·심지·파이(버터·설탕)는 주지 마세요.'],
      notes: ['사과 과육은 대표적인 안전 간식입니다. 씨앗은 아주 소량이면 문제가 드물지만 씹어 먹이지 않는 것이 좋습니다.'] },
    { id: 'blueberry', name: '블루베리', cat: 'safe', emoji: '🫐', keywords: ['블루베리', 'blueberry'], kcalPer100g: 57,
      rule: { type: 'safe' }, portionNote: '한 번에 5~6알 이내가 적당합니다.',
      signs: [], todos: ['씻어서 물기를 없애고 주세요.'], donts: ['말린 블루베리(당 첨가)를 많이 주지 마세요.'],
      notes: ['작고 부드러워 간식으로 좋습니다. 당도가 있으니 소량만.' ] },
    { id: 'watermelon', name: '수박(씨·껍질 제거)', cat: 'safe', emoji: '🍉', keywords: ['수박', 'watermelon'], kcalPer100g: 30,
      rule: { type: 'safe' }, portionNote: '씨와 흰 껍질을 제거하고 과육만 주세요.',
      signs: [], todos: ['한입 크기로 잘라 주세요.'], donts: ['씨를 삼키면 장 폐색 위험이 있습니다.'],
      notes: ['수분이 많아 더운 날 좋은 간식입니다. 당분이 있으니 과량은 피하세요.' ] },
    { id: 'carrot', name: '당근', cat: 'safe', emoji: '🥕', keywords: ['당근', 'carrot'], kcalPer100g: 41,
      rule: { type: 'safe' }, portionNote: '익혀서 주면 소화가 쉽습니다.',
      signs: [], todos: ['작게 썰거나 익혀서 주세요.'], donts: ['큰 조각을 통째로 주면 목에 걸릴 수 있습니다.'],
      notes: ['저열량·고섬유 간식으로 체중 관리에 좋습니다.' ] },
    { id: 'broccoli', name: '브로콜리(익힘)', cat: 'safe', emoji: '🥦', keywords: ['브로콜리', 'broccoli'], kcalPer100g: 35,
      rule: { type: 'safe' }, portionNote: '살짝 익혀 소량만(하루 간식의 일부).',
      signs: [], todos: ['푹 익혀 부드럽게 주세요.'], donts: ['가스가 찰 수 있어 많이 주지 마세요.'],
      notes: ['소량은 괜찮지만 과하면 가스·복부 팽만이 생깁니다.' ] },
    { id: 'cucumber', name: '오이', cat: 'safe', emoji: '🥒', keywords: ['오이', 'cucumber'], kcalPer100g: 15,
      rule: { type: 'safe' }, portionNote: '얇게 썰어 소량, 물기 제거 후.',
      signs: [], todos: ['씨를 제거하고 얇게 썰어 주세요.'], donts: ['절임·피클은 소금 때문에 주지 마세요.'],
      notes: ['열량이 거의 없어 다이어트 간식으로 좋습니다.' ] },
    { id: 'sweet-potato', name: '고구마(익힘)', cat: 'safe', emoji: '🍠', keywords: ['고구마', 'sweet potato'], kcalPer100g: 90,
      rule: { type: 'safe' }, portionNote: '삶거나 쪄서 소량. 생고구마는 소화가 어렵습니다.',
      signs: [], todos: ['껍질을 벗기고 익혀서 주세요.'], donts: ['과량은 설사·가스를 유발합니다.'],
      notes: ['섬유질이 많아 소량은 좋지만 과하면 설사가 생깁니다.' ] },
    { id: 'chicken', name: '닭가슴살(익힘·무염)', cat: 'safe', emoji: '🍗', keywords: ['닭가슴살', 'chicken', '닭고기'], kcalPer100g: 165,
      rule: { type: 'safe' }, portionNote: '기름·소금·양념 없이 완전히 익혀서.',
      signs: [], todos: ['속까지 완전히 익히고 잘게 찢어 주세요.'], donts: ['뼈·껍질·양념은 주지 마세요.'],
      notes: ['단백질 간식으로 가장 무난합니다. 다만 간식은 하루 열량의 10% 이내로.' ] },
    { id: 'egg', name: '계란(완전히 익힘)', cat: 'safe', emoji: '🥚', keywords: ['계란', '달걀', 'egg'], kcalPer100g: 155,
      rule: { type: 'safe' }, portionNote: '완숙으로, 하루 1/4~1/2개 이내.',
      signs: [], todos: ['노른자까지 완전히 익혀 주세요.'], donts: ['날계란은 살모넬라·아비딘 문제가 있습니다.'],
      notes: ['완숙 계란은 좋은 단백질 간식입니다. 생계란은 피하세요.' ] },
    { id: 'banana', name: '바나나', cat: 'safe', emoji: '🍌', keywords: ['바나나', 'banana'], kcalPer100g: 89,
      rule: { type: 'safe' }, portionNote: '소량(체중 5kg 기준 하루 1~2조각).',
      signs: [], todos: ['껍질을 벗기고 작게 잘라 주세요.'], donts: ['당분이 많아 비만·당뇨 아이에게는 과량을 주지 마세요.'],
      notes: ['칼륨·당분이 있어 신장 질환 아이에게는 수의사와 상의하세요.' ] },
    { id: 'strawberry', name: '딸기', cat: 'safe', emoji: '🍓', keywords: ['딸기', 'strawberry'], kcalPer100g: 32,
      rule: { type: 'safe' }, portionNote: '1~3알, 꼭지 제거 후.',
      signs: [], todos: ['씻어서 꼭지를 떼고 주세요.'], donts: ['잼·설탕 절임은 주지 마세요.'],
      notes: ['비타민이 많고 열량이 낮은 간식입니다.' ] }
  ];

  /* ─────────────────────────── 계산 도우미 ─────────────────────────── */
  const clampWeight = (w) => {
    const n = Number(w);
    if (!isFinite(n) || n <= 0) return 5;
    return Math.min(90, Math.max(0.3, n));
  };
  const round = (v, d) => {
    const p = Math.pow(10, d === undefined ? 1 : d);
    return Math.round(v * p) / p;
  };
  const fmt = (v, d) => {
    const n = round(v, d === undefined ? 1 : d);
    return Number.isInteger(n) ? String(n) : n.toFixed(d === undefined ? 1 : d).replace(/0+$/, '').replace(/\.$/, '');
  };

  const byId = {};
  ITEMS.forEach((it) => { byId[it.id] = it; });

  function getItem(id) { return byId[id] || null; }

  function searchItems(query, cat) {
    const q = String(query || '').trim().toLowerCase();
    return ITEMS.filter((it) => {
      if (cat && cat !== 'all' && it.cat !== cat) return false;
      if (!q) return true;
      return (it.name + ' ' + it.keywords.join(' ')).toLowerCase().indexOf(q) >= 0;
    });
  }

  function tiersFor(rule, species) {
    if (!rule.tiers) return [];
    if (Array.isArray(rule.tiers)) return rule.tiers.slice().sort((a, b) => a.at - b.at);
    const t = rule.tiers[species] || rule.tiers.dog || [];
    return t.slice().sort((a, b) => a.at - b.at);
  }

  function levelOfTiers(tiers, value, below) {
    let out = below || 'safe';
    tiers.forEach((t) => { if (value >= t.at) out = t.level; });
    return out;
  }

  function kcalFrom(opts) { return calories(opts); }

  /* ─────────────────────────── 독성 평가 ─────────────────────────── */
  function evaluate(itemId, opts) {
    opts = opts || {};
    const item = getItem(itemId);
    if (!item) return null;
    const species = opts.species === 'cat' ? 'cat' : 'dog';
    const weightKg = clampWeight(opts.weightKg);
    const rule = item.rule;
    const units = item.units || [];
    let unit = units.find((u) => u.id === opts.unitId) || units[0] || null;
    const amountRaw = Number(opts.amount);
    const amount = isFinite(amountRaw) && amountRaw > 0 ? amountRaw : 0;
    const cocoaPct = Math.min(100, Math.max(1, Number(opts.cocoaPct) || 70));

    let level = 'watch';
    let dose = null;          // { value, unit }
    let basis = '';           // 계산 근거 문장
    let tiers = [];
    let needsAmount = rule.type === 'conc' || rule.type === 'gkg' || rule.type === 'mgkg' || rule.type === 'cocoa';

    if (!needsAmount) {
      if (rule.type === 'safe') {
        level = 'safe';
      } else {
        const lv = rule.levels || { dog: rule.level, cat: rule.level };
        level = lv[species] || lv.dog || 'watch';
      }
      basis = rule.type === 'safe'
        ? '일반적으로 급여 가능한 식품으로 분류됩니다.'
        : '섭취량과 관계없이 이 등급이 적용됩니다.';
    } else if (amount <= 0) {
      return { item, species, weightKg, level: null, levelInfo: null, needsAmount: true, draft: true };
    } else if (rule.type === 'conc' || rule.type === 'cocoa') {
      const per = rule.type === 'cocoa' ? 15.5 * (cocoaPct / 100) : rule.per;
      const grams = amount * (unit ? unit.g : 1);
      const mg = grams * per;
      const perKg = mg / weightKg;
      tiers = tiersFor(rule, species);
      level = levelOfTiers(tiers, perKg, rule.below);
      dose = { value: round(perKg, perKg < 10 ? 2 : 1), unit: 'mg/kg' };
      basis = '먹은 양 ' + fmt(grams, 1) + 'g × ' + fmt(per, 2) + 'mg/g ÷ ' + fmt(weightKg, 1) + 'kg = ' + fmt(perKg, perKg < 10 ? 2 : 1) + 'mg/kg';
    } else if (rule.type === 'gkg') {
      const grams = amount * (unit ? unit.g : 1);
      const perKg = grams / weightKg;
      tiers = tiersFor(rule, species);
      level = levelOfTiers(tiers, perKg, rule.below);
      dose = { value: round(perKg, 2), unit: 'g/kg' };
      basis = '먹은 양 ' + fmt(grams, 1) + 'g ÷ ' + fmt(weightKg, 1) + 'kg = ' + fmt(perKg, 2) + 'g/kg';
    } else if (rule.type === 'mgkg') {
      const mg = amount * (unit && unit.mg ? unit.mg : 0);
      const perKg = mg / weightKg;
      tiers = tiersFor(rule, species);
      level = levelOfTiers(tiers, perKg, rule.below);
      dose = { value: round(perKg, perKg < 10 ? 2 : 1), unit: 'mg/kg' };
      basis = '먹은 양 ' + fmt(amount, 2) + ' × ' + fmt(unit && unit.mg ? unit.mg : 0, 0) + 'mg ÷ ' + fmt(weightKg, 1) + 'kg = ' + fmt(perKg, perKg < 10 ? 2 : 1) + 'mg/kg';
    }

    const info = LEVELS[level] || LEVELS.watch;
    const scaleUnit = dose ? dose.unit : '';

    // 기준표 문장
    let scaleText = '';
    if (tiers.length) {
      scaleText = tiers.map((t) => fmt(t.at, 2) + scaleUnit + ' ' + t.note).join(' · ');
    }

    // 간식 허용량(안전 음식)
    let treatGrams = null;
    if (rule.type === 'safe' && item.kcalPer100g) {
      const der = calories({ species, weightKg, neutered: true, stage: 'adult', activity: 'normal', goal: 'maintain', bcs: 5 }).der;
      treatGrams = Math.max(1, Math.round((der * 0.1) / (item.kcalPer100g / 100)));
    }

    // 포도·건포도 알 수 안내
    let extra = '';
    if (item.id === 'grape' || item.id === 'raisin') {
      const per = item.id === 'grape' ? 5 : 0.5;
      const pieces = amount * (unit ? unit.g : per) / per;
      const limit = weightKg / 4.5;
      extra = '참고: 체중 ' + fmt(weightKg, 1) + 'kg 기준 4.5kg당 1알(약 ' + fmt(limit, 1) + '알)을 넘으면 위험 구간입니다. 지금은 약 ' + fmt(Math.round(pieces * 10) / 10, 1) + '알입니다.';
    }

    const notes = (item.notes || []).slice();
    if (extra) notes.unshift(extra);
    if (rule.type === 'cocoa') notes.unshift('입력한 코코아 함량 ' + cocoaPct + '% → ' + fmt(15.5 * cocoaPct / 100, 2) + 'mg/g으로 계산했습니다.');

    return {
      item, species, weightKg, amount, unit, level, levelInfo: info,
      dose, basis, scaleText, treatGrams, notes,
      onset: item.onset || '',
      signs: item.signs || [],
      todos: item.todos || [],
      donts: (item.donts || []).concat(G),
      portionNote: item.portionNote || '',
      needsAmount,
      draft: false
    };
  }

  /* ─────────────────────────── 칼로리 ─────────────────────────── */
  const BCS_GUIDE = [
    { v: 1, t: '매우 마름 — 갈비·척추·골반뼈가 보이고 만져짐' },
    { v: 2, t: '마름 — 갈비가 쉽게 만져지고 허리 잘록함' },
    { v: 3, t: '약간 마름 — 갈비 만져짐, 지방 얇음' },
    { v: 4, t: '이상적(약간 마름) — 갈비 쉽게 만져지고 허리 잘록함' },
    { v: 5, t: '이상적 — 갈비 만져지되 보이지 않음' },
    { v: 6, t: '약간 과체중 — 갈비 만지기 어려움, 허리 약간' },
    { v: 7, t: '과체중 — 갈비 덮임, 허리 잘록함 사라짐' },
    { v: 8, t: '비만 — 갈비 만져지지 않음, 복부 처짐' },
    { v: 9, t: '심한 비만 — 복부 크게 처지고 허리 없음' }
  ];

  function calories(opts) {
    opts = opts || {};
    const species = opts.species === 'cat' ? 'cat' : 'dog';
    const weightKg = clampWeight(opts.weightKg != null ? opts.weightKg : opts.weight);
    const stage = opts.stage || 'adult';        // puppy | junior | adult | senior
    const activity = opts.activity || 'normal'; // low | normal | high
    const goal = opts.goal || 'maintain';       // maintain | loss | gain
    const bcs = Math.min(9, Math.max(1, Number(opts.bcs) || 5));
    const neutered = opts.neutered !== false;
    const foodKcal = Math.max(200, Math.min(600, Number(opts.foodKcalPer100g) || 350));

    const rer = 70 * Math.pow(weightKg, 0.75);
    let factor;
    if (species === 'dog') {
      if (stage === 'puppy') factor = 3.0;
      else if (stage === 'junior') factor = 2.0;
      else if (stage === 'senior') factor = 1.4;
      else factor = neutered ? 1.6 : 1.8;
      if (stage === 'adult') {
        if (activity === 'low') factor -= 0.2;
        if (activity === 'high') factor += 0.4;
      }
    } else {
      if (stage === 'puppy') factor = 2.5;
      else if (stage === 'senior') factor = 1.2;
      else factor = neutered ? 1.2 : 1.4;
      if (stage === 'adult') {
        if (activity === 'low') factor -= 0.2;
        if (activity === 'high') factor += 0.2;
      }
    }
    if (goal === 'loss') factor = species === 'cat' ? 0.8 : 1.0;
    if (goal === 'gain') factor = species === 'cat' ? 1.2 : 1.8;
    factor = Math.max(0.8, Math.round(factor * 10) / 10);

    let bcsMult = 1;
    if (goal === 'maintain') {
      if (bcs <= 3) bcsMult = 1.1;
      else if (bcs === 4 || bcs === 5) bcsMult = 1;
      else if (bcs === 6) bcsMult = 0.9;
      else bcsMult = 0.8;
    }

    const der = rer * factor * bcsMult;
    const waterBase = species === 'cat' ? 50 : 55;
    const waterAdj = activity === 'high' ? 1.1 : 1;
    const water = weightKg * waterBase * waterAdj;
    const treatKcal = der * 0.1;
    const treatGrams = (treatKcal / foodKcal) * 100;
    const foodGrams = (der / foodKcal) * 100;

    const notes = [];
    notes.push('같은 체중이라도 개체 차이가 ±20% 정도 납니다. 2~4주 체중 변화를 보고 10%씩 조정하세요.');
    if (bcs >= 7) notes.push('BCS ' + bcs + '은 비만 구간입니다. 감량은 목표체중의 RER×1.0으로 계산하고, 주 1~2% 속도로 줄이는 것이 안전합니다(급격한 감량은 간·근육 손실).');
    if (bcs <= 3) notes.push('BCS 3 이하는 저체중입니다. 증량 전에 기생충·소화기·내분비 질환을 먼저 확인하세요.');
    if (species === 'cat') notes.push('고양이는 2~3일 이상 거의 먹지 않으면 지방간(간지질증) 위험이 커집니다. 단식 다이어트는 절대 하지 마세요.');
    if (goal === 'loss') notes.push('감량 중에는 단백질을 유지하고, 급여량을 줄일 때는 간식부터 줄이세요.');
    if (stage === 'puppy') notes.push('성장기에는 3~4회 나눠 급여하고, 4~5개월에 성견 열량에 가깝게 줄여 갑니다.');
    if (species === 'dog' && stage === 'senior') notes.push('노령견은 근육량 유지를 위해 단백질과 수분을 신경 쓰세요.');

    return {
      species, weightKg, stage, activity, goal, bcs, neutered, foodKcal,
      rer: Math.round(rer), factor, bcsMult,
      der: Math.round(der),
      derRange: [Math.round(der * 0.9), Math.round(der * 1.1)],
      water: Math.round(water),
      waterRange: [Math.round(water * 0.9), Math.round(water * 1.1)],
      treatKcal: Math.round(treatKcal),
      treatGrams: Math.round(treatGrams),
      foodGrams: Math.round(foodGrams),
      notes,
      formula: 'RER = 70 × 체중(kg)^0.75 = ' + Math.round(rer) + ' kcal → DER = RER × ' + factor + ' × ' + bcsMult + ' = ' + Math.round(der) + ' kcal'
    };
  }

  /* ─────────────────────────── 응급 트리아지 ─────────────────────────── */
  const SYSTEMS = [
    { id: 'all', name: '전체' },
    { id: 'resp', name: '호흡 · 순환' },
    { id: 'gi', name: '소화기' },
    { id: 'uro', name: '비뇨기' },
    { id: 'neuro', name: '신경 · 행동' },
    { id: 'trauma', name: '외상 · 이물' },
    { id: 'other', name: '기타' }
  ];

  const PREP_DEFAULT = ['체중과 나이', '마지막 식사 시간', '증상이 시작된 시각', '현재 먹는 약·영양제'];
  const TRIAGE = [
    {
      id: 'dyspnea', system: 'resp', level: 'er',
      title: '숨이 가쁘고 입을 벌려 숨쉬어요',
      signals: ['고양이가 입을 벌리고 숨을 쉼', '배를 들썩이며 숨쉬기', '혀·잇몸이 파래짐', '앉은 자세로 목을 뻗고 숨쉬기'],
      todo: ['이동 중에도 조용히, 상자에 담아 흔들리지 않게 하세요.', '목줄·하네스를 풀어 목을 조이지 않게 하세요.', '산소가 필요할 수 있으니 병원에 미리 전화해 준비를 부탁하세요.'],
      donts: ['입을 벌려 목을 들여다보려 하지 마세요. 더 힘들어합니다.', '달리게 하거나 흥분시키지 마세요.'],
      reason: '고양이의 개구호흡은 거의 항상 응급입니다. 폐수종·흉수·천식·심장병이 원인일 수 있습니다.'
    },
    {
      id: 'cyanosis', system: 'resp', level: 'er',
      title: '잇몸·혀가 파랗거나 하얘요',
      signals: ['잇몸이 회색·보라·파란색', '혀가 파래짐', '숨이 얕고 빠름', '쓰러지거나 비틀거림'],
      todo: ['즉시 가장 가까운 동물병원으로 출발하세요.', '이동 중 체온을 유지하세요.', '산소 공급이 필요한 상태일 수 있습니다.'],
      donts: ['물을 먹이지 마세요.', '구토를 유도하지 마세요.'],
      reason: '청색증·창백은 산소 공급 부족이나 심한 빈혈을 뜻합니다. 분 단위로 대응이 필요합니다.'
    },
    {
      id: 'collapse', system: 'resp', level: 'er',
      title: '갑자기 쓰러졌어요 · 실신',
      signals: ['부르면 반응이 둔함', '몸에 힘이 빠짐', '눈이 돌아감', '호흡이 느리거나 불규칙'],
      todo: ['옆으로 눕히고 혀를 당기지 않은 채 기도를 확보하세요.', '체온을 유지하고 바로 병원으로 가세요.'],
      donts: ['입에 손가락이나 숟가락을 넣지 마세요.', '의식이 없을 때 물·약을 먹이지 마세요.'],
      reason: '실신은 심장 부정맥·저혈당·출혈·열사병 등 원인이 다양하고 재발 위험이 큽니다.'
    },
    {
      id: 'cough-persistent', system: 'resp', level: 'call',
      title: '기침이 멈추지 않아요',
      signals: ['밤새 계속 기침', '기침 끝에 헛구역질', '운동하면 더 심해짐', '식욕은 있지만 기운이 없음'],
      todo: ['기침 영상을 10~20초 찍어 두면 진료에 큰 도움이 됩니다.', '오늘 안에 병원에 전화해 진료 시간을 잡으세요.'],
      donts: ['기침 억제제를 임의로 먹이지 마세요.', '목줄 대신 하네스를 사용하세요.'],
      reason: '심장병·기관 허탈·기관지염·폐렴이 감별 대상입니다. 특히 노령견·고양이는 심장 평가가 필요합니다.'
    },
    {
      id: 'gdv', system: 'gi', level: 'er',
      title: '배가 부풀고 헛구역질만 해요 (GDV 의심)',
      signals: ['배가 북처럼 팽팽함', '토하려는데 아무것도 안 나옴', '침을 줄줄 흘림', '안절부절·복통'],
      todo: ['지금 바로 병원으로 출발하세요. 전화로 GDV 의심이라고 미리 알리세요.', '이동 중 배를 누르거나 주무르지 마세요.'],
      donts: ['구토를 유도하지 마세요.', '물을 먹이지 마세요.'],
      reason: '위 확장·염전은 몇 시간 안에 위벽 괴사와 쇼크로 이어집니다. 수술이 필요한 응급입니다.'
    },
    {
      id: 'hematemesis', system: 'gi', level: 'er',
      title: '피 섞인 토물(혈토)',
      signals: ['토물에 붉은 피·커피색 덩어리', '검은 변과 함께', '창백한 잇몸', '무기력'],
      todo: ['토물 사진을 찍어 두세요.', '바로 병원으로 가세요. 출혈량 평가가 필요합니다.'],
      donts: ['물을 억지로 먹이지 마세요.', '진통제·지혈제를 임의로 먹이지 마세요.'],
      reason: '위궤양·이물·중독·응고 장애가 원인일 수 있고, 출혈이 계속되면 쇼크로 진행합니다.'
    },
    {
      id: 'melena', system: 'gi', level: 'call',
      title: '검은 변(흑변)을 봤어요',
      signals: ['변 색이 검고 타르처럼 진함', '악취가 강함', '식욕 저하·무기력', '구토 동반'],
      todo: ['변 사진과 배변 시각을 기록하세요.', '오늘 안에 병원에 연락해 혈액검사 일정을 잡으세요.'],
      donts: ['철분제·비스무트가 든 약을 먹이지 마세요(변색 원인 혼동).'],
      reason: '흑변은 위·상부 소장 출혈의 신호입니다. NSAIDs·궤양·종양·응고 이상을 확인해야 합니다.'
    },
    {
      id: 'vomiting', system: 'gi', level: 'call',
      title: '구토가 반복돼요',
      signals: ['하루 6회 이상 구토', '24시간 이상 지속', '물도 못 마심', '처지고 소변량 감소'],
      todo: ['구토 횟수·시간·내용물을 메모하세요.', '12시간 정도 물을 소량씩 나눠 주고, 계속 토하면 병원에 가세요.'],
      donts: ['구토억제제를 사람 약으로 먹이지 마세요.', '기름진 음식으로 위를 달래려 하지 마세요.'],
      reason: '췌장염·이물·중독·신부전이 원인일 수 있습니다. 어린 동물은 탈수가 빨리 옵니다.'
    },
    {
      id: 'bloody-diarrhea', system: 'gi', level: 'call',
      title: '혈변 · 점액변',
      signals: ['변에 붉은 피·점액', '쪼그려 앉아 힘주기(테네스무스)', '복통', '구토 동반'],
      todo: ['변 사진을 찍고, 마지막 예방접종일을 확인하세요.', '오늘 안에 병원에 연락하세요. 어린 강아지는 즉시 진료가 필요합니다.'],
      donts: ['설사약을 임의로 먹이지 마세요.', '사람 음식으로 위를 달래지 마세요.'],
      reason: '세균·기생충·음식·염증성 장질환·중독이 원인입니다. 어린 개는 파보바이러스 감별이 필요합니다.'
    },
    {
      id: 'foreign-body', system: 'gi', level: 'call',
      title: '이물을 삼킨 것 같아요',
      signals: ['장난감·뼈·옷 조각이 사라짐', '구토·식욕 저하', '침 흘림·삼킴 곤란', '복통'],
      todo: ['무엇을, 언제, 얼마나 먹었는지 확인하세요.', '삼킨 물건과 같은 종류의 새 제품을 준비해 가면 크기 판단에 도움이 됩니다.'],
      donts: ['설사제·구토제를 임의로 먹이지 마세요.', '실·끈이 보여도 당기지 마세요.'],
      reason: '폐색·천공은 시간이 지날수록 수술 범위와 예후가 나빠집니다.'
    },
    {
      id: 'abdominal-pain', system: 'gi', level: 'call',
      title: '배를 만지면 아파하고 등이 굽어요',
      signals: ['기도 자세(기도 자세로 엎드림)', '배를 만지면 물거나 피함', '식욕 저하·구토', '떨림'],
      todo: ['복통 영상·사진을 찍어 두세요.', '금식하고 오늘 안에 진료를 받으세요.'],
      donts: ['진통제를 임의로 먹이지 마세요(궤양·신장 손상).', '배를 주무르지 마세요.'],
      reason: '췌장염·장염·이물·담낭 질환이 감별 대상입니다. 통증은 중증도의 신호입니다.'
    },
    {
      id: 'flutd', system: 'uro', level: 'er',
      title: '고양이가 화장실만 들락날락해요',
      signals: ['수컷 고양이가 자주 화장실에 감', '소변이 거의 안 나옴', '소변 볼 때 울음', '식욕 저하·구토'],
      todo: ['지금 바로 병원으로 가세요. 요도 폐색은 24시간 내 사망할 수 있습니다.', '이동 중 물을 먹이지 마세요.'],
      donts: ['기다리지 마세요. 소변이 한 방울이라도 나왔는지 확인하되, 안 나오면 즉시 출발합니다.', '소변 유도(배 누르기)를 하지 마세요. 방광이 터질 수 있습니다.'],
      reason: '수컷 고양이 요도 폐색은 가장 흔한 치명적 응급 중 하나입니다. 칼륨 상승으로 부정맥이 옵니다.'
    },
    {
      id: 'dysuria', system: 'uro', level: 'call',
      title: '소변을 볼 때 아파해요 · 혈뇨',
      signals: ['소변에 피가 섞임', '자주 소량만 봄', '화장실 밖에 실수', '소변 볼 때 울음'],
      todo: ['소변 사진(색·양)을 찍어 두세요.', '24시간 안에 진료를 받으세요. 수컷 고양이는 무뇨 여부를 먼저 확인하세요.'],
      donts: ['물을 억지로 많이 먹이지 마세요.'],
      reason: '방광염·결석·종양이 원인입니다. 수컷은 폐색으로 진행할 수 있어 경과 확인이 중요합니다.'
    },
    {
      id: 'anuria', system: 'uro', level: 'er',
      title: '24시간 동안 소변을 못 봤어요',
      signals: ['소변 패드가 마름', '복부 팽만', '구토·무기력', '식욕 없음'],
      todo: ['즉시 병원으로 출발하세요.', '마지막 소변 시각을 알려주세요.'],
      donts: ['물을 억지로 먹이지 마세요.', '배를 눌러 소변을 짜내려 하지 마세요.'],
      reason: '무뇨는 급성 신부전·요도 폐색의 신호입니다. 24시간 이상 지속되면 예후가 급격히 나빠집니다.'
    },
    {
      id: 'pu-pd', system: 'uro', level: 'call',
      title: '물을 많이 마시고 소변을 많이 봐요',
      signals: ['물그릇을 자주 비움', '소변 양·횟수 증가', '체중 감소', '털이 거칠어짐'],
      todo: ['하루 물 섭취량을 재어 보세요(체중 1kg당 50mL 초과면 확인 필요).', '1~2일 안에 혈액·소변 검사를 받으세요.'],
      donts: ['물을 제한하지 마세요.'],
      reason: '당뇨·신장 질환·갑상선 항진·쿠싱이 감별 대상입니다. 조기 발견이 예후를 크게 바꿉니다.'
    },
    {
      id: 'seizure', system: 'neuro', level: 'er',
      title: '경련을 해요 (5분 이상 또는 반복)',
      signals: ['5분 이상 경련이 멈추지 않음', '경련이 연속으로 반복', '의식이 돌아오지 않음', '체온 상승·침 흘림'],
      todo: ['주변의 딱딱한 물건을 치우고, 넘어지지 않게 낮은 곳에 두세요.', '경련 시작 시각과 지속 시간을 재세요.', '끝나면 바로 병원으로 가세요.'],
      donts: ['입에 손가락·숟가락을 넣지 마세요. 물리지 않고 다칠 수 있습니다.', '경련 중 안아 올리거나 억지로 눌러 고정하지 마세요.'],
      reason: '5분 이상 이어지는 경련(또는 24시간 내 2회 이상)은 뇌 손상·체온 상승으로 이어지는 응급입니다.'
    },
    {
      id: 'seizure-single', system: 'neuro', level: 'call',
      title: '경련을 한 번 했어요',
      signals: ['1~2분 내 멈춤', '후에 비틀거리거나 멍함', '침 흘림·배변 실수'],
      todo: ['경련 영상을 찍어 두세요(진단에 결정적입니다).', '24시간 안에 진료를 받으세요.'],
      donts: ['경련 후 혼란 상태에서 물·약을 먹이지 마세요.'],
      reason: '한 번의 경련도 원인 감별(간질·저혈당·중독·뇌병변)이 필요합니다.'
    },
    {
      id: 'head-tilt', system: 'neuro', level: 'call',
      title: '머리를 기울이고 비틀거려요',
      signals: ['고개가 한쪽으로 기움', '눈동자가 좌우로 떨림', '걷다가 한쪽으로 쏠림', '구토'],
      todo: ['영상을 찍어 두세요.', '24시간 안에 진료를 받으세요. 갑자기 시작했다면 응급입니다.'],
      donts: ['계단·높은 곳을 막아 주세요.'],
      reason: '전정 질환·중이염·뇌병변이 원인입니다. 갑작스러운 발생과 심한 증상은 응급입니다.'
    },
    {
      id: 'paralysis', system: 'neuro', level: 'er',
      title: '갑자기 다리에 힘이 없어요 · 마비',
      signals: ['뒷다리를 끌거나 못 씀', '대소변 실수', '통증 있음/없음', '꼬리를 못 움직임'],
      todo: ['움직이지 않게 평평한 판에 옮기세요.', '즉시 병원으로 가세요. 신경 손상은 시간이 생명입니다.'],
      donts: ['억지로 걷게 하거나 목·허리를 비틀지 마세요.', '마사지로 해결하려 하지 마세요.'],
      reason: '디스크 탈출·섬유연골 색전증·골절입니다. 24~48시간 내 처치가 회복률을 좌우합니다.'
    },
    {
      id: 'vision-loss', system: 'neuro', level: 'call',
      title: '갑자기 안 보이는 것 같아요',
      signals: ['벽에 부딪힘', '동공이 커져 있음', '눈을 못 뜸', '머리를 부딪히며 다님'],
      todo: ['조명을 켜고 주변 장애물을 치우세요.', '24시간 안에 안과 진료가 가능한 병원에 연락하세요.'],
      donts: ['계단·수영장을 막지 않은 채 두지 마세요.'],
      reason: '급성 녹내장·망막 박리·시신경염은 몇 시간 안에 시력을 잃을 수 있습니다. 안압 상승은 즉시 응급입니다.'
    },
    {
      id: 'trauma', system: 'trauma', level: 'er',
      title: '교통사고 · 추락',
      signals: ['차에 부딪힘', '높은 곳에서 떨어짐', '피가 남', '다리를 못 디딤'],
      todo: ['큰 수건으로 몸을 감싸 평평한 판에 옮기세요.', '출혈은 깨끗한 천으로 눌러 멈추게 하세요.', '증상이 없어도 바로 병원에서 확인하세요(내부 출혈·횡격막 손상).'],
      donts: ['목·허리를 비틀거나 안아 흔들지 마세요.', '물·약을 먹이지 마세요.', '스스로 걷게 하지 마세요.'],
      reason: '겉으로 멀쩡해도 폐·복부 출혈, 방광 파열, 횡격막 탈장이 숨어 있을 수 있습니다.'
    },
    {
      id: 'bite', system: 'trauma', level: 'call',
      title: '다른 동물에게 물렸어요',
      signals: ['피부에 구멍', '부종·통증', '숨 쉴 때 벌렁거림(가슴 상처)', '무기력'],
      todo: ['상처 부위를 생리식염수로 씻고 깨끗한 거즈로 덮으세요.', '가슴·배를 물렸거나 깊은 상처면 즉시 응급입니다.', '24시간 안에 진료(항생제·배액)를 받으세요.'],
      donts: ['상처를 봉합만 하고 끝내지 마세요. 교상은 감염 위험이 큽니다.'],
      reason: '개 교상은 표면보다 깊게 손상됩니다. 가슴을 물리면 기흉이 생길 수 있습니다.'
    },
    {
      id: 'heatstroke', system: 'trauma', level: 'er',
      title: '열사병 · 체온이 40℃ 이상',
      signals: ['펄쩍펄쩍 뛰며 헐떡임', '침이 끈적하게 흐름', '잇몸이 빨갛거나 보라색', '비틀거림·쓰러짐'],
      todo: ['미지근한 물로 목·겨드랑이·배·발바닥을 적셔 식히세요(얼음물은 금지).', '선풍기 바람을 쐬며 바로 병원으로 출발하세요.', '이동 중에도 계속 식히세요.'],
      donts: ['얼음물에 담그지 마세요(혈관 수축으로 악화).', '물을 억지로 먹이지 마세요.', '창문만 열어두고 집에 두지 마세요.'],
      reason: '체온 40.5℃ 이상은 장기 손상·응고 장애(DIC)로 이어집니다. 단시간 내 냉각이 생존을 좌우합니다.'
    },
    {
      id: 'eye', system: 'trauma', level: 'er',
      title: '눈을 다쳤어요 · 안구가 튀어나옴',
      signals: ['눈을 못 뜸·눈물 과다', '안구가 붉고 부음', '각막이 흐림', '안구 돌출'],
      todo: ['생리식염수로 씻고, 눈을 감게 두세요.', '안구 돌출은 즉시 응급입니다.', '이동 중 습한 거즈를 덮어 건조를 막으세요.'],
      donts: ['눈에 약을 임의로 넣지 마세요.', '눈을 문지르지 못하게 넥카라를 하세요.'],
      reason: '각막 궤양·천공·안구 돌출은 몇 시간 안에 시력을 잃을 수 있습니다.'
    },
    {
      id: 'bleeding', system: 'trauma', level: 'er',
      title: '출혈이 멈추지 않아요',
      signals: ['10분 눌러도 계속 남', '피가 뿜어져 나옴', '잇몸·코에서 출혈', '멍이 쉽게 듦'],
      todo: ['깨끗한 천으로 5~10분간 직접 압박하세요.', '지혈되면 붕대를 느슨하게 유지하고 병원으로 가세요.'],
      donts: ['지혈 확인 없이 붕대를 자꾸 들춰보지 마세요.', '지혈대를 오래 조이지 마세요.'],
      reason: '동맥 출혈·응고 장애(중독·간질환)일 수 있습니다. 코피가 반복되면 혈액검사가 필요합니다.'
    },
    {
      id: 'poison', system: 'trauma', level: 'er',
      title: '중독이 의심돼요',
      signals: ['약·세제·식물·초콜릿을 먹음', '침 흘림·구토', '동공 변화·떨림', '비틀거림'],
      todo: ['먹은 것·양·시각을 확인하고 포장을 챙기세요.', '이 체커의 독성 탭에서 위험도를 먼저 확인하세요.', '병원에 전화해 구토 유도 여부를 상의하세요.'],
      donts: ['임의로 토하게 하지 마세요.', '우유·물을 먹이지 마세요.'],
      reason: '중독은 물질마다 처치가 정반대입니다. 임의 처치는 상태를 악화시킵니다.'
    },
    {
      id: 'pale', system: 'other', level: 'er',
      title: '잇몸이 창백하고 기운이 없어요',
      signals: ['잇몸이 흰색·회색', '쓰러질 듯함', '숨이 빠름', '오줌 색이 붉거나 갈색'],
      todo: ['즉시 병원으로 가세요. 빈혈·출혈·쇼크 평가가 필요합니다.'],
      donts: ['철분제를 임의로 먹이지 마세요.'],
      reason: '용혈성 빈혈(양파·마늘, 면역매개), 출혈, 쇼크가 원인입니다. 수혈이 필요할 수 있습니다.'
    },
    {
      id: 'anaphylaxis', system: 'other', level: 'er',
      title: '예방접종·벌레 물림 후 얼굴이 부었어요',
      signals: ['얼굴·입술·눈가 부종', '구토·설사', '호흡 곤란', '쓰러짐'],
      todo: ['즉시 병원으로 가세요(아나필락시스는 분 단위).', '접종·물림 시각을 알려주세요.'],
      donts: ['항히스타민제를 임의로 먹이지 마세요.'],
      reason: '아나필락시스는 기도 부종과 쇼크로 급격히 진행합니다. 즉시 에피네프린·수액이 필요합니다.'
    },
    {
      id: 'dystocia', system: 'other', level: 'er',
      title: '분만이 진행되지 않아요',
      signals: ['30분 이상 힘주는데 새끼가 안 나옴', '2시간 이상 다음 새끼가 안 나옴', '녹색 분비물', '지치고 통증'],
      todo: ['즉시 병원으로 가세요.', '분만 시작 시각과 지금까지 태어난 수를 알려주세요.'],
      donts: ['배를 세게 누르지 마세요.', '집에서 힘을 빼게 하는 약을 먹이지 마세요.'],
      reason: '난산은 태아·모체 모두 위험합니다. 30분 이상 진통에도 진행이 없으면 응급입니다.'
    }
  ];

  const TRIAGE_PREP = {
    default: PREP_DEFAULT,
    er: ['체중·나이', '증상 시작 시각', '마지막 식사·물', '먹은 약·영양제', '최근 예방접종·수술']
  };

  function triageBySystem(system) {
    return TRIAGE.filter((t) => !system || system === 'all' || t.system === system);
  }

  /* ─────────────────────────── 내보내기 ─────────────────────────── */
  return {
    LEVELS, ITEMS, SYSTEMS, TRIAGE, TRIAGE_PREP, BCS_GUIDE, AUTHORITY,
    getItem, searchItems, evaluate, calories, triageBySystem,
    clampWeight, round, fmt
  };
});
