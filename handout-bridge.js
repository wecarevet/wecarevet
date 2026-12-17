// Send one owner-facing draft to a single new tab on this origin.
// No record fields in the address, clipboard, browser storage or server requests.
(function () {
  'use strict';
  window.openHandoutDraft = function (draft, notify) {
    if (!draft.body.trim()) return notify('먼저 보호자 안내 내용을 작성해 주세요.', true);
    if (!/^https?:$/.test(location.protocol) || !window.BroadcastChannel || !window.crypto?.getRandomValues) {
      return notify('이 브라우저에서는 안내 내용을 복사해 안내문 편집기에 붙여넣어 주세요.', true);
    }
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2, '0')).join('');
    const channel = new BroadcastChannel('wc-handout-' + nonce);
    let sent = false;
    const timer = setTimeout(() => {
      channel.close();
      notify('편집기 연결을 확인하지 못했습니다. 팝업을 허용하거나 복사 기능을 이용하세요.', true);
    }, 20000);
    channel.onmessage = function (event) {
      if (event.data === 'ready' && !sent) {
        sent = true;
        channel.postMessage({type:'draft', draft});
      } else if (sent && event.data === 'received') {
        clearTimeout(timer);
        channel.close();
        notify('안내문 편집기에 초안을 열었습니다. 내용을 확인한 뒤 저장하세요.');
      }
    };
    window.open('handout.html#draft-' + nonce, '_blank', 'noopener,noreferrer');
  };
})();
