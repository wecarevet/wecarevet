// Build a local inquiry for the guardian to copy. No appointment data is sent or saved.
(function () {
  'use strict';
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
  document.querySelector('a[href="#ask"]').addEventListener('click',e=>{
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
    note.textContent=error || (chosen?(dow===5?'금요일은 ':'')+until+'에 접수를 마감합니다.':'날짜를 비우면 병원과 일정을 조율합니다.')+' 점심시간은 13:00–14:00입니다.';
    copy.disabled=!!error;
    info.textContent='';
    const when = [chosen,slot.value].filter(Boolean).join(' ');
    text.textContent=error?'':'안녕하세요. '+kind.value+'입니다. '+reason.value+' 예약을 문의드립니다. '+(when?when+'에 진료 가능한 시간이 있을까요?':'예약 가능한 날짜와 시간을 알려주세요.');
  }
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
