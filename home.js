// Build a local inquiry for the guardian to copy. No appointment data is sent or saved.
(function () {
  'use strict';
  const header = document.querySelector('.site-head');
  if(!header)return;
  const onHome = document.body.classList.contains('wc-home');
  const nav = `
    <nav id="siteMenu" aria-label="주요 메뉴">
      <a href="#core">진료 안내</a>
      <a href="#doctor">의료진</a>
      <a href="#stories">진료 후기</a>
      <a href="#notes">블로그</a>
      <a href="pricing.html">진료비</a>
      <a href="visit.html#way">오시는 길</a>
      <a class="mobile-link" href="intake.html">사전 문진</a>
      <a class="mobile-link" href="#guides">질환 안내</a>
      <a class="mobile-link" href="#tools">보호자 도구</a>
      <a class="mobile-link" href="faq.html">응급 · FAQ</a>
    </nav>
    <div class="head-links">
      <a class="head-button" href="#ask" aria-label="보호자 질문 검색"><svg aria-hidden="true" class="ui-icon" viewBox="0 0 24 24"><path d="M18 10.5A7.5 7.5 0 1 1 3 10.5a7.5 7.5 0 1 1 15 0ZM16 16l5 5"/></svg></a>
      <a class="nav-book" href="https://pf.kakao.com/_lxhxmxnG" data-book><svg aria-hidden="true" class="ui-icon" viewBox="0 0 24 24"><path d="M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18m-13 5 3 3 5-5"/></svg> 예약 문의</a>
      <button class="head-button menu-open" type="button" aria-expanded="false" aria-controls="siteMenu" aria-label="전체 메뉴"><svg aria-hidden="true" class="ui-icon" viewBox="0 0 24 24"><path d="M3 6h18M3 12h18M3 18h18"/></svg></button>
    </div>
  `;
  header.querySelector('.wc-fallback')?.remove();
  header.insertAdjacentHTML('beforeend',onHome?nav:nav.replaceAll('href="#','href="index.html#'));
  document.body.insertAdjacentHTML('beforeend',`
<dialog id="booking" aria-labelledby="bookingTitle">
  <div class="book-heading"><h2 id="bookingTitle">진료 예약 문의</h2><button type="button" class="head-button" aria-label="닫기" id="bookClose"><svg aria-hidden="true" class="ui-icon" viewBox="0 0 24 24"><path d="M5 5l14 14M5 19 19 5"/></svg></button></div>
  <p>희망 일정을 고르면 문의 문구가 완성됩니다. 카카오톡 채널에 붙여넣어 보내 주세요. <b>병원의 답변을 받아야 예약이 확정됩니다.</b></p>
  <div class="book-options">
    <label>방문 구분<select id="kind"><option>첫 방문</option><option>재진</option></select></label>
    <label>진료 분야<select id="reason"><option>일반 진료</option><option>심장초음파</option><option>신장 진료</option><option>내과 진료</option><option>피부·귀 진료</option><option>건강검진</option><option>예방접종</option><option>기타 상담</option></select></label>
    <label>희망일<input id="date" type="date" aria-describedby="calendarNote"></label>
    <label>희망 시간대<select id="slot"><option value="">시간 협의</option><option value="오전">오전</option><option value="오후">오후</option></select></label>
  </div>
  <div class="book-quick" style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 4px"><button type="button" class="contact white" id="bookNextDate">가장 가까운 진료일 선택</button><button type="button" class="contact white" id="bookClearDate">날짜 미정</button></div>
  <p id="calendarNote" role="status"></p>
  <p id="bookingText"></p>
  <div class="book-actions">
    <button id="copyRequest" class="contact ink" type="button"><svg aria-hidden="true" class="ui-icon" viewBox="0 0 24 24"><path d="M9 9h12v12H9zM6 15H3V3h12v3"/></svg> 문구 복사</button>
    <a class="contact yellow" href="https://pf.kakao.com/_lxhxmxnG" target="_blank" rel="noopener"><svg aria-hidden="true" class="ui-icon" viewBox="0 0 24 24"><path d="M21 11c0 4.6-4 8-9 8-1.3 0-2.5-.2-3.5-.6L3 21l1.4-5.5A7.3 7.3 0 0 1 3 11c0-4.4 4-8 9-8s9 3.6 9 8Z"/></svg> 카카오톡 열기</a>
  </div>
  <p id="copyState" role="status"></p>
  <a href="tel:031-994-6346" class="call-direct"><svg aria-hidden="true" class="ui-icon" viewBox="0 0 24 24"><path d="M6.4 3H4a2 2 0 0 0-2 2.3c1 8.8 7.9 15.7 16.7 16.7a2 2 0 0 0 2.3-2v-2.4c0-.9-.6-1.7-1.5-1.9l-3.3-.8a2 2 0 0 0-2 .6l-1.1 1.2a14 14 0 0 1-5.8-5.8l1.2-1.1a2 2 0 0 0 .6-2l-.8-3.3A2 2 0 0 0 6.4 3Z"/></svg> 전화 문의 031-994-6346</a>
</dialog>
`);
  const byId = id => document.getElementById(id);
  const menu = byId('siteMenu');
  const trigger = document.querySelector('.menu-open');
  function toggleMenu(show) {
    menu.dataset.open = String(show);
    trigger.setAttribute('aria-expanded',String(show));
    trigger.setAttribute('aria-label',show?'메뉴 닫기':'전체 메뉴');
  }
  trigger.addEventListener('click', () => {
    const show = menu.dataset.open !== 'true';
    toggleMenu(show);
    if(show) menu.querySelector('a').focus({preventScroll:true});
  });
  document.addEventListener('click', e => {
    if(!trigger.contains(e.target) && (!menu.contains(e.target) || e.target.closest('a'))) toggleMenu(false);
  });
  document.addEventListener('keydown', e => {
    if(e.key === 'Escape' && menu.dataset.open==='true'){
      toggleMenu(false);
      trigger.focus();
    }
  });
  document.addEventListener('focusin',e=>{
    if(!menu.contains(e.target) && !trigger.contains(e.target)) toggleMenu(false);
  });
  const narrow = window.matchMedia('(max-width:980px)');
  if(narrow.addEventListener) narrow.addEventListener('change',()=>toggleMenu(false));
  else narrow.addListener(()=>toggleMenu(false));
  if(onHome) document.querySelector('a[href="#ask"]').addEventListener('click',e=>{
    if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    e.preventDefault();
    byId('ask').scrollIntoView({block:'start'});
    byId('askInput').focus({preventScroll:true});
  });

  const dialog = byId('booking');
  // Without dialog or schedule support the link still opens the clinic's Kakao channel.
  const clinic = window.WCUI;
  if(typeof dialog.showModal !== 'function' || !clinic || !clinic.lastCheckIn)return;
  const date = byId('date'), slot=byId('slot'), reason=byId('reason'), kind=byId('kind');
  const copy=byId('copyRequest'), text=byId('bookingText'), note=byId('calendarNote'), info=byId('copyState');
  function update(){
    const now = new Date(Date.now()+9*3600000);
    const today = now.toISOString().slice(0,10);
    date.min=today;
    const chosen=date.value;
    const dow=chosen?new Date(chosen+'T00:00:00Z').getUTCDay():null;
    const mins=now.getUTCHours()*60+now.getUTCMinutes();
    const cutoff=clinic.lastCheckIn(dow);
    const until=cutoff===null?'':Math.floor(cutoff/60)+':'+String(cutoff%60).padStart(2,'0');
    let error='';
    if(date.validity.badInput)error='희망일을 다시 확인해 주세요.';
    else if(chosen && chosen<today)error='오늘 또는 이후 날짜를 선택해 주세요.';
    else if(chosen && cutoff===null)error='수요일은 정기휴무입니다. 다른 날짜를 선택해 주세요.';
    else if(chosen===today && mins>=cutoff)error='오늘은 접수가 마감되었습니다. 다른 날짜를 선택해 주세요.';
    else if(chosen===today && mins>=clinic.lunchStart && slot.value==='오전')error='오늘 오전 진료가 끝났습니다. 시간대를 변경해 주세요.';
    date.setAttribute('aria-invalid',String(!!error));
    note.dataset.error=String(!!error);
    if(error)note.textContent=error;
    else if(!chosen)note.textContent='날짜를 비우면 병원과 일정을 조율합니다. 점심시간은 13:00–14:00이며 금요일은 쉬지 않고 진료합니다.';
    else if(clinic.hasLunchBreak(dow))note.textContent='점심시간은 13:00–14:00이며 '+until+'에 접수를 마감합니다.';
    else note.textContent='금요일은 점심시간 없이 10:00–16:00 진료하며 '+until+'에 접수를 마감합니다.';
    copy.disabled=!!error;
    info.textContent='';
    const when = [chosen,slot.value].filter(Boolean).join(' ');
    text.textContent=error?'':'안녕하세요. '+kind.value+'입니다. '+reason.value+' 예약을 문의드립니다. '+(when?when+'에 진료 가능한 시간이 있을까요?':'예약 가능한 날짜와 시간을 알려주세요.');
  }
  byId('bookNextDate').addEventListener('click',()=>{
    const now = new Date(Date.now()+9*3600000);
    const mins=now.getUTCHours()*60+now.getUTCMinutes();
    for(let offset=0;offset<=7;offset++){
      const candidate=new Date(now.getTime()+offset*86400000);
      const cutoff=clinic.lastCheckIn(candidate.getUTCDay());
      if(cutoff===null||(offset===0&&mins>=cutoff))continue;
      date.value=candidate.toISOString().slice(0,10);
      if(offset===0&&mins>=clinic.lunchStart&&slot.value==='오전')slot.value='';
      update();return;
    }
  });
  byId('bookClearDate').addEventListener('click',()=>{date.value='';update()});
  document.querySelectorAll('[data-book]').forEach(el=>el.addEventListener('click',e=>{
    if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    e.preventDefault();
    toggleMenu(false);
    update();
    dialog.showModal();
  }));
  byId('bookClose').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{
    [date,slot,reason,kind].forEach(el=>el.value=el.options?el.options[0].value:'');
    text.textContent=info.textContent='';
  });
  dialog.addEventListener('input',update);
  dialog.addEventListener('change',update);
  copy.addEventListener('click',async()=>{
    update();
    if(copy.disabled)return;
    const draft=text.textContent;
    try{
      await navigator.clipboard.writeText(draft);
      if(text.textContent===draft)info.textContent='복사했습니다. 카카오톡을 열어 붙여넣고 보내 주세요.';
    }catch(e){
      const range=document.createRange();
      range.selectNodeContents(text);
      const selection=window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      info.textContent='위 문구를 직접 복사해 카카오톡에 붙여넣어 주세요.';
    }
  });
})();
