// Staff and the daily form must use identical day rules, task ids and storage.
(function () {
  'use strict';
  const opening = [
    "조명과 PC 켜기 (로비 2대·진료실·처치실)",
    "CCTV·스탠바이미·로비 음악 켜기",
    "고양이실 문 닫힘 및 음악 볼륨 확인",
    "로비 의자와 용품 정돈",
    "처치대와 진료실 닦기",
    "출입구에 물 뿌리고 안전문 닦기",
    "키보드 먼지 제거",
    "정수기 물받이통 장착",
    "아이덱스 장비 가동",
    "입원 환자 사료·물·배변 관리",
    "네이버 예약 및 보호자 정보 수집 확인",
    "전날 진료 환자 연락 목록 작성·안부 메시지 발송",
    "전날 차트 정리 및 예약 일정 확정",
    "약과 소분 필요 품목 확인 후 당일 처리",
    "오늘 수술 일정 확인 및 수술 준비",
    "내일 수술 보호자에게 안내 문자 발송",
    "마약류·약품 재고 확인 후 주문",
    "로봇청소기 걸레 교체·다이슨 청소",
    "건조기 필터 물세척 (마감 때)",
    "아이덱스 시약 주문",
    "사료·용품 재고 확인 후 주문",
    "마약류 차트 기입",
    "로봇청소기 분해 청소·초음파실 정리",
    "유효기간 6개월 남은 안약 구분",
    "병원 신규 고객 비용 정리",
    "병원 대청소",
    "마감 때 소파 습식 청소"
  ];
  const closing = [
    "용품 판매 내역 기입",
    "구충제 수량을 세고 기록표에 기입",
    "오늘 받은 영수증을 영수증함에 정리",
    "추가 입고된 사료·용품을 재고 엑셀에 반영",
    "심장 초음파 검사 환자 기록",
    "건강검진 환자 보고서 작성",
    "검체 확인 후 수거할 검체를 문 앞에 두기",
    "정수기 받침 세척 및 주변 테이블 닦기",
    "약제실 도구·분쇄기·칼날·분포기 청소",
    "커피머신 닦고 커피 찌꺼기 비우기",
    "초음파 기기 닦기 (물행주 사용·알코올 금지)",
    "로봇청소기 주변 정리·물 교체·오물통 비우기",
    "로봇청소기 먼지 필터 확인 및 청소",
    "싱크대 배수구 청소 및 곰팡이 확인",
    "홀 2곳·처치실·강아지 진료실 쓰레기통 비우기",
    "원장님 진료실·직원실 쓰레기통 비우기",
    "아이덱스 소모품 정리 및 혈액 폐기물 비우기",
    "의자 정돈·돌돌이 청소 및 선반·소파 하단 닦기",
    "처치실 용품 정돈 및 진료대 닦기",
    "창문틀과 입원장 닦기",
    "건조기 필터 먼지 제거",
    "입원 환자 유무 및 야간 관리 담당 확인",
    "산소 사용 환자 확인 후 미사용 시 밸브 잠금 확인",
    "PC·엑스레이·초음파·CCTV 종료 여부 확인",
    "홀·원장님 진료실 냉난방기와 공기청정기 확인",
    "음악과 조명 끄기",
    "출입문 잠금 확인"
  ];
  const dueDay = ['일','월','화','수','목','금','토'];
  function keyFor(day) { return 'wc_chk_v2_' + day; }
  function daySets(day) {
    // The date picker and the KST dashboard both supply a calendar date, not a timestamp.
    const date = new Date(day + 'T00:00:00Z');
    const dow = date.getUTCDay(), dom = date.getUTCDate();
    const open = [], close = [];
    opening.forEach(function (text, i) {
      const n = i + 1;
      let when = '';
      if (n >= 17 && n <= 19) {
        if (dow !== 1) return;
        when = '매주 월요일';
      } else if (n === 20 || n === 21) {
        if (dow !== 2) return;
        when = '매주 화요일';
      } else if (n >= 22 && n <= 26) {
        if (dom !== 1) return;
        when = '매월 1일';
      } else if (n === 27) {
        if (dow !== 5 || dom > 7) return;
        when = '매월 첫째 주 금요일';
      }
      const atClose = n === 19 || n === 27;
      (atClose ? close : open).push({id:'op-'+n, t:text, tip:when,
        crit:[10,15].includes(n)});
    });
    const extra = close.splice(0);
    closing.forEach(function (text, i) {
      const n = i+1;
      close.push({id:'cl-'+n, t:text, crit:[7,22,23,24,25,26,27].includes(n)});
    });
    close.push(...extra);
    const label = dueDay[dow] + '요일';
    return [
      {id:'open', title:'오픈 점검', icon:'', when:label+' · 매일 16개와 해당일 정기 업무',
       intro:'오늘 하지 않는 업무는 해당 없음으로 표시하고 남은 일은 인계 메모에 적어 주세요.', items:open},
      {id:'close', title:'마감 점검', icon:'', when:label+' · 기록 및 재고 · 세척 및 정리 · 퇴근 직전 확인',
       intro:'계속 사용할 장비와 미완료 업무는 인계 메모에 남겨 주세요.',items:close}
    ];
  }
  function counts(set,state) {
    const marks = (state && state.done) || {};
    let done = 0, skipped = 0, pending = 0;
    for (const row of set.items) {
      if (marks[row.id] === true) done++;
      if (marks[row.id] === 'skip') skipped++;
      if (marks[row.id] === 'pending') pending++;
    }
    return {done, skipped, pending, total:set.items.length, checked:done+skipped};
  }
  window.WeCareChecklist = Object.freeze({daySets, keyFor, counts});
})();
