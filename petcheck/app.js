/* PetCheck 앱 — 3개 탭 UI (독성 / 응급 / 칼로리) */
(function () {
  'use strict';
  var C = window.PetCheckCore;
  var CFG = window.PETCHECK_CONFIG || { ads: { client: '', slots: {} }, partners: { items: [] } };
  if (!C) return;

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var fmt = C.fmt;

  /* ── 상태 ── */
  var S = {
    tab: 'tox',
    species: 'dog',
    weight: 5,
    q: '',
    cat: 'all',
    itemId: null,
    amount: '',
    unitId: null,
    cocoaPct: 70,
    triageSystem: 'all',
    triageId: null,
    cal: { species: 'dog', weight: 5, neutered: true, stage: 'adult', activity: 'normal', goal: 'maintain', bcs: 5, foodKcal: 350 }
  };

  var CATS = [
    { id: 'all', name: '전체' },
    { id: 'food', name: '음식' },
    { id: 'med', name: '사람 약' },
    { id: 'plant', name: '식물' },
    { id: 'object', name: '사물' },
    { id: 'safe', name: '안전 음식' }
  ];

  /* ── 저장 ── */
  function loadPref() {
    try {
      var sp = localStorage.getItem('petcheck.species');
      var w = localStorage.getItem('petcheck.weight');
      if (sp === 'cat' || sp === 'dog') { S.species = sp; S.cal.species = sp; }
      if (w && Number(w) > 0) { S.weight = Number(w); S.cal.weight = Number(w); }
    } catch (e) { /* private mode */ }
  }
  function savePref() {
    try {
      localStorage.setItem('petcheck.species', S.species);
      localStorage.setItem('petcheck.weight', String(S.weight));
    } catch (e) { /* ignore */ }
  }

  /* ── URL ── */
  function readURL() {
    var p = new URLSearchParams(location.search);
    var tab = p.get('tab');
    if (tab === 'triage' || tab === 'cal' || tab === 'tox') S.tab = tab;
    var sp = p.get('species');
    if (sp === 'cat' || sp === 'dog') { S.species = sp; S.cal.species = sp; }
    var w = Number(p.get('w'));
    if (w > 0) { S.weight = w; S.cal.weight = w; }
    var it = p.get('item');
    if (it && C.getItem(it)) { S.itemId = it; S.tab = tab || 'tox'; }
    var am = p.get('amount');
    if (am !== null && am !== '' && Number(am) > 0) S.amount = String(Number(am));
    var un = p.get('unit');
    var item = S.itemId ? C.getItem(S.itemId) : null;
    if (item && item.units && item.units.length) {
      S.unitId = (un && item.units.some(function (u) { return u.id === un; })) ? un : item.units[0].id;
    }
    var pct = Number(p.get('pct'));
    if (pct >= 1 && pct <= 100) S.cocoaPct = pct;
    if (location.hash === '#triage') S.tab = 'triage';
    if (location.hash === '#cal') S.tab = 'cal';
    if (location.hash === '#tox') S.tab = 'tox';
  }
  var urlTimer = null;
  function syncURL() {
    if (!window.history || !history.replaceState) return;
    clearTimeout(urlTimer);
    urlTimer = setTimeout(function () {
      var p = new URLSearchParams();
      if (S.tab !== 'tox') p.set('tab', S.tab);
      p.set('species', S.species);
      p.set('w', String(S.weight));
      if (S.itemId) {
        p.set('item', S.itemId);
        if (S.amount) { p.set('amount', S.amount); if (S.unitId) p.set('unit', S.unitId); }
        if (S.itemId === 'choco-cocoa-pct') p.set('pct', String(S.cocoaPct));
      }
      var q = p.toString();
      try { history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash); } catch (e) { /* file:// */ }
    }, 260);
  }

  /* ── 토스트 ── */
  var toastEl = null, toastTimer = null;
  function toast(msg) {
    if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'toast'; toastEl.setAttribute('role', 'status'); document.body.appendChild(toastEl); }
    toastEl.textContent = msg;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('on'); }, 1800);
  }

  /* ── 탭 ── */
  function setTab(tab, noScroll) {
    S.tab = tab;
    $$('.tab').forEach(function (b) {
      var on = b.getAttribute('data-tab') === tab;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    $$('.panel').forEach(function (p) { p.hidden = p.getAttribute('data-panel') !== tab; });
    if (!noScroll) {
      var t = document.querySelector('.tabs');
      if (t && t.getBoundingClientRect().top < 0) t.scrollIntoView({ block: 'start' });
    }
    syncURL();
  }

  /* ══════════════════════ 독성 탭 ══════════════════════ */
  function renderSpeciesChips() {
    $$('[data-species]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-species') === S.species ? 'true' : 'false');
    });
  }

  function renderItems() {
    var list = C.searchItems(S.q, S.cat);
    var box = $('#items');
    if (!list.length) {
      box.innerHTML = '<div class="empty">검색 결과가 없습니다.<br>목록에 없는 것은 <b>종합감기약·이름 모르는 식물</b>을 골라 상담하세요.</div>';
      return;
    }
    box.innerHTML = list.map(function (it) {
      return '<button type="button" class="item' + (it.id === S.itemId ? ' on' : '') + '" data-item="' + it.id + '" aria-pressed="' + (it.id === S.itemId) + '">' +
        '<span class="ie">' + it.emoji + '</span><span class="in">' + esc(it.name) + '</span></button>';
    }).join('');
  }

  function item() { return S.itemId ? C.getItem(S.itemId) : null; }

  function currentUnit(it) {
    if (!it || !it.units || !it.units.length) return null;
    return it.units.filter(function (u) { return u.id === S.unitId; })[0] || it.units[0];
  }

  function presetsFor(unit) {
    if (!unit) return [];
    if (unit.mg) return [1, 2, 3];
    if (unit.id === 'g') return [5, 10, 30, 50, 100];
    if (unit.id === 'ml') return [10, 50, 100, 200];
    if (unit.g >= 20) return [1, 2, 3];
    return [1, 2, 3, 5];
  }

  function renderAmountCard() {
    var it = item();
    var box = $('#amountCard');
    if (!it) {
      box.innerHTML = '<div class="r-draft"><b>① 종류를 고르세요</b>목록에서 먹은 것을 찾으면 바로 위험도를 계산합니다.</div>';
      return;
    }
    var unit = currentUnit(it);
    var needAmount = it.rule.type === 'conc' || it.rule.type === 'gkg' || it.rule.type === 'mgkg' || it.rule.type === 'cocoa';
    var unitOpts = (it.units || []).map(function (u) {
      return '<option value="' + u.id + '"' + (unit && u.id === unit.id ? ' selected' : '') + '>' + esc(u.label) + '</option>';
    }).join('');
    var presets = needAmount ? presetsFor(unit) : [];
    box.innerHTML =
      '<div class="section-head" style="margin:0 0 10px"><h2>' + it.emoji + ' ' + esc(it.name) + '</h2>' +
      (needAmount ? '<span class="sub">얼마나 먹었나요?</span>' : '<span class="sub">양과 무관한 등급</span>') + '</div>' +
      (needAmount
        ? '<div class="field"><div class="input-row">' +
            '<input class="inp" id="amtInput" type="number" inputmode="decimal" min="0" step="any" placeholder="먹은 양" value="' + esc(S.amount) + '" aria-label="먹은 양">' +
            (unitOpts ? '<select class="unit-sel" id="unitSel" aria-label="단위">' + unitOpts + '</select>' : '') +
          '</div>' +
          (presets.length ? '<div class="chips" style="margin-top:8px">' + presets.map(function (n) {
            return '<button type="button" class="chip sm" data-amt="' + n + '">' + n + (unit ? unit.label.replace(/\(.*/, '') : '') + '</button>';
          }).join('') + '</div>' : '') +
          (it.id === 'choco-cocoa-pct'
            ? '<div class="field" style="margin-top:12px"><div class="label">코코아 함량(%)</div><div class="chips">' +
              [50, 65, 70, 85].map(function (p) { return '<button type="button" class="chip sm' + (S.cocoaPct === p ? ' on' : '') + '" data-pct="' + p + '">' + p + '%</button>'; }).join('') +
              '</div><input class="inp" id="pctInput" type="number" inputmode="numeric" min="1" max="100" value="' + S.cocoaPct + '" style="margin-top:8px" aria-label="코코아 함량 퍼센트"><div class="hint">포장에 적힌 코코아 %를 넣으면 정확하게 계산합니다. 모르면 70%로 계산하세요.</div></div>'
            : '') +
          '<div class="hint">' + (unit ? '1' + esc(unit.label.replace(/\(.*/, '')) + ' = ' + (unit.mg ? unit.mg + 'mg' : fmt(unit.g, 2) + (unit.id === 'ml' ? 'mL' : 'g')) : '') + ' 기준으로 계산합니다.</div>' +
        '</div>'
        : '<div class="hint">이 항목은 먹은 양과 상관없이 등급이 정해집니다. 지금 상태를 확인해 아래 안내를 따라 주세요.</div>');
  }

  function levelWhy(r) {
    var name = r.item.name;
    switch (r.level) {
      case 'safe': return '급여해도 되는 것으로 분류됩니다. 양과 개체 차이만 지켜 주세요.';
      case 'watch': return '많지 않은 양입니다. 6~12시간은 구토·설사·처짐을 지켜보세요.';
      case 'call': return '위험 구간에 들어갑니다. 증상이 없어도 오늘 안에 병원에 전화하세요.';
      case 'er': return '지금 바로 동물병원으로 가야 합니다.';
      default: return '';
    }
  }
  var LEVEL_TITLE = {
    safe: '지금은 급여 가능한 범위입니다',
    watch: '집에서 경과를 관찰하세요',
    call: '병원에 전화해 상담하세요',
    er: '지금 바로 병원으로 가세요'
  };

  function resultHTML(r) {
    if (!r) return '';
    if (r.draft) {
      return '<div class="card"><div class="r-draft"><b>② 먹은 양을 입력하세요</b>' + esc(r.item.name) + ' — 숫자를 넣는 즉시 위험도가 계산됩니다.</div></div>';
    }
    var lv = r.levelInfo;
    var sec = function (title, items, cls) {
      if (!items || !items.length) return '';
      return '<div class="r-sec' + (cls ? ' ' + cls : '') + '"><h3>' + title + '</h3><ul>' +
        items.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul></div>';
    };
    var doseHTML = '';
    if (r.dose) {
      doseHTML = '<div class="r-dose"><b>' + fmt(r.dose.value, 2) + '</b><span>' + r.dose.unit + ' 환산</span></div>' +
        '<div class="r-basis" style="padding:0 16px">' + esc(r.basis) + '</div>';
    }
    var scaleHTML = r.scaleText
      ? '<div class="r-scale"><strong>기준</strong> · ' + esc(r.scaleText) + '</div>' : '';
    var treatHTML = r.treatGrams
      ? '<div class="r-sec"><h3>🍽 하루 간식 허용량</h3><ul><li>이 체중 기준 하루 열량의 10% 이내 → <b>' + r.treatGrams + 'g</b> 정도 (' + esc(r.item.name) + ' 기준)</li></ul></div>'
      : '';
    var portionHTML = r.portionNote
      ? '<div class="r-sec"><h3>📌 급여 팁</h3><ul><li>' + esc(r.portionNote) + '</li></ul></div>' : '';
    var onsetHTML = r.onset
      ? '<div class="r-sec"><h3>⏱ 증상이 나타나는 시점</h3><ul><li>' + esc(r.onset) + '</li></ul></div>' : '';
    var notesHTML = r.notes && r.notes.length
      ? '<div class="r-note"><b>참고</b><br>' + r.notes.map(esc).join('<br>') + '</div>' : '';

    return '<div class="result" data-tone="' + lv.tone + '" data-level="' + r.level + '">' +
      '<div class="r-head"><div class="r-emoji">' + lv.emoji + '</div><div>' +
        '<div class="r-level">' + lv.emoji + ' ' + esc(lv.label) + '</div>' +
        '<div class="r-title">' + esc(r.item.name) + ' · ' + esc(LEVEL_TITLE[r.level]) + '</div>' +
        '<div class="r-sub">' + esc(levelWhy(r)) + '</div>' +
      '</div></div>' +
      doseHTML + scaleHTML +
      '<div class="r-body">' +
        onsetHTML +
        sec('🩺 예상 증상', r.signs) +
        sec('✅ 지금 할 일', r.todos) +
        sec('⛔ 절대 하지 말 것', r.donts, 'danger') +
        portionHTML + treatHTML + notesHTML +
      '</div>' +
      '<div class="r-actions"><button type="button" class="btn primary" id="copyResult">결과 복사</button>' +
      '<button type="button" class="btn" id="copyLink">링크 복사</button></div>' +
    '</div>';
  }

  function renderResult() {
    var box = $('#result');
    var it = item();
    if (!it) {
      box.innerHTML = '<div class="card"><div class="r-draft"><b>무엇을 먹었나요?</b>왼쪽 목록에서 항목을 고르면 위험도를 계산합니다.<br><br>' +
        ['choco-dark', 'grape', 'xylitol', 'onion', 'lily'].map(function (id) {
          var x = C.getItem(id);
          return '<button type="button" class="chip sm" data-quick="' + id + '" style="margin:2px">' + x.emoji + ' ' + esc(x.name) + '</button>';
        }).join('') + '</div></div>';
      return;
    }
    var r = C.evaluate(it.id, {
      species: S.species, weightKg: S.weight,
      amount: S.amount === '' ? 0 : Number(S.amount),
      unitId: S.unitId || (it.units && it.units[0] && it.units[0].id),
      cocoaPct: S.cocoaPct
    });
    box.innerHTML = resultHTML(r);
    window.__lastResult = r;
    syncURL();
  }

  function summaryText(r) {
    if (!r || r.draft) return '';
    var L = ['[펫체크] ' + r.item.name + ' · ' + (r.species === 'cat' ? '고양이' : '강아지') + ' ' + fmt(r.weightKg, 1) + 'kg'];
    if (r.amount) L.push('먹은 양: ' + fmt(r.amount, 2) + ' ' + (r.unit ? r.unit.label : ''));
    L.push('결과: ' + r.levelInfo.emoji + ' ' + r.levelInfo.label);
    if (r.dose) L.push('환산: ' + fmt(r.dose.value, 2) + r.dose.unit);
    if (r.scaleText) L.push('기준: ' + r.scaleText);
    if (r.onset) L.push('발생 시점: ' + r.onset);
    if (r.todos.length) L.push('할 일: ' + r.todos.join(' / '));
    L.push('절대 금지: 임의 구토 유도, 사람 약 임의 투여');
    L.push(location.href.split('?')[0]);
    return L.join('\n');
  }

  /* ══════════════════════ 응급 탭 ══════════════════════ */
  function renderTriage() {
    var list = C.triageBySystem(S.triageSystem);
    $('#triageCards').innerHTML = list.map(function (t) {
      var lv = C.LEVELS[t.level];
      return '<button type="button" class="tcard' + (t.id === S.triageId ? ' on' : '') + '" data-triage="' + t.id + '" data-tone="' + lv.tone + '">' +
        '<span class="tlv" aria-hidden="true">' + lv.emoji + '</span><span><span class="tt">' + esc(t.title) + '</span>' +
        '<span class="ts">' + esc(lv.label) + ' · ' + esc(t.signals[0]) + '</span></span></button>';
    }).join('');
    var cur = C.TRIAGE.filter(function (t) { return t.id === S.triageId; })[0];
    var box = $('#triageDetail');
    if (!cur) { box.innerHTML = ''; return; }
    var lv = C.LEVELS[cur.level];
    var ul = function (arr) { return '<ul>' + arr.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ul>'; };
    box.innerHTML = '<div class="card" data-level="' + cur.level + '">' +
      '<div class="t-in" data-tone="' + lv.tone + '"><div><h3>' + esc(cur.title) + '</h3><div class="ts" style="font-size:12px;color:var(--ink-2);margin-top:3px">이런 증상일 때 해당됩니다</div></div><span class="badge">' + lv.emoji + ' ' + esc(lv.label) + '</span></div>' +
      '<div class="r-sec">' + ul(cur.signals) + '</div>' +
      '<div class="r-sec"><h3>✅ 지금 할 일</h3>' + ul(cur.todo) + '</div>' +
      '<div class="r-sec danger"><h3>⛔ 하지 말 것</h3>' + ul(cur.donts) + '</div>' +
      '<div class="redline"><b>왜 응급인가</b> — ' + esc(cur.reason) + '</div>' +
      '<div class="r-note"><b>병원에 알릴 것</b><br>' + (C.TRIAGE_PREP[cur.level] || C.TRIAGE_PREP.default).join(' · ') + '</div>' +
      '<div class="r-actions" style="padding:14px 0 0"><button type="button" class="btn primary" id="copyTriage">이 안내 복사</button></div>' +
    '</div>';
    window.__lastTriage = cur;
  }

  /* ══════════════════════ 칼로리 탭 ══════════════════════ */
  function num(v) { return v >= 1000 ? v.toLocaleString('ko-KR') : String(v); }

  function renderCal() {
    var c = C.calories({
      species: S.cal.species, weightKg: S.cal.weight, neutered: S.cal.neutered,
      stage: S.cal.stage, activity: S.cal.activity, goal: S.cal.goal,
      bcs: S.cal.bcs, foodKcalPer100g: S.cal.foodKcal
    });
    var box = $('#calOut');
    box.innerHTML =
      '<div class="metric hero-m"><div class="k">하루 필요 열량 (DER)</div><div class="v">' + num(c.der) + '<small>kcal</small></div>' +
      '<div class="u">' + num(c.derRange[0]) + '~' + num(c.derRange[1]) + ' kcal · ' + esc(c.formula) + '</div></div>' +
      '<div class="metric"><div class="k">기초 대사량 (RER)</div><div class="v">' + num(c.rer) + '<small>kcal</small></div><div class="u">가만히 있어도 쓰는 열량</div></div>' +
      '<div class="metric"><div class="k">하루 물 섭취 목표</div><div class="v">' + num(c.water) + '<small>mL</small></div><div class="u">' + num(c.waterRange[0]) + '~' + num(c.waterRange[1]) + 'mL · 체중 1kg당 ' + (c.species === 'cat' ? 50 : 55) + 'mL</div></div>' +
      '<div class="metric"><div class="k">간식 허용량 (10%)</div><div class="v">' + num(c.treatKcal) + '<small>kcal</small></div><div class="u">사료 ' + c.foodKcal + 'kcal/100g 기준 약 ' + num(c.treatGrams) + 'g</div></div>' +
      '<div class="metric"><div class="k">하루 사료량</div><div class="v">' + num(c.foodGrams) + '<small>g</small></div><div class="u">' + c.foodKcal + 'kcal/100g 사료 기준 · 하루 2~3회 나눠서</div></div>' +
      '<div class="metric"><div class="k">적용 계수</div><div class="v">×' + c.factor + '</div><div class="u">BCS 보정 ×' + c.bcsMult + ' · ' + (c.stage === 'puppy' ? '성장기' : c.stage === 'junior' ? '성장 후기' : c.stage === 'senior' ? '노령' : '성체') + '</div></div>';
    $('#calNotes').innerHTML = c.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');
    window.__lastCal = c;
  }

  /* ══════════════════════ 광고 ══════════════════════ */
  function mountAds() {
    var client = (CFG.ads && CFG.ads.client) || '';
    $$('[data-ad]').forEach(function (zone) {
      if (!client) { zone.hidden = true; return; }
      var slot = (CFG.ads.slots && CFG.ads.slots[zone.getAttribute('data-ad')]) || '';
      zone.hidden = false;
      zone.innerHTML = '<div class="ad-label">광고</div><div class="ad-box">' +
        '<ins class="adsbygoogle" style="display:block" data-ad-client="' + esc(client) + '" data-ad-slot="' + esc(slot) + '" data-ad-format="auto" data-full-width-responsive="true"></ins></div>';
      if (!document.getElementById('adsbygoogle-js')) {
        var s = document.createElement('script');
        s.id = 'adsbygoogle-js';
        s.async = true;
        s.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + encodeURIComponent(client);
        s.crossOrigin = 'anonymous';
        document.head.appendChild(s);
      }
      try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (e) { /* 애드센스 미승인 */ }
    });
    mountPartners();
  }
  function mountPartners() {
    var items = (CFG.partners && CFG.partners.items) || [];
    $$('[data-partners]').forEach(function (zone) {
      if (!items.length) { zone.hidden = true; return; }
      zone.hidden = false;
      zone.innerHTML = '<div class="ad-label">' + esc((CFG.partners && CFG.partners.label) || '제휴') + '</div><div class="aff-list">' +
        items.map(function (p) {
          return '<a class="aff" href="' + esc(p.url) + '" target="_blank" rel="sponsored nofollow noopener">' +
            (p.image ? '<img src="' + esc(p.image) + '" alt="" loading="lazy" width="52" height="52">' : '') +
            '<span><span class="an">' + esc(p.title) + '</span>' + (p.note ? '<span class="ap"> ' + esc(p.note) + '</span>' : '') +
            '<span class="ap"> ' + esc(p.price || '') + '</span></span>' +
            '<span class="ab">보기</span></a>';
        }).join('') + '</div>';
    });
  }

  /* ══════════════════════ 이벤트 ══════════════════════ */
  function bind() {
    $$('.tab').forEach(function (b) {
      b.addEventListener('click', function () { setTab(b.getAttribute('data-tab')); });
    });
    $$('[data-jump]').forEach(function (a) {
      a.addEventListener('click', function (e) { e.preventDefault(); setTab(a.getAttribute('data-jump')); });
    });

    // 종(강아지/고양이) — 두 탭 공용
    $$('[data-species]').forEach(function (b) {
      b.addEventListener('click', function () {
        var sp = b.getAttribute('data-species');
        S.species = sp; S.cal.species = sp;
        renderSpeciesChips(); renderCalSpecies(); renderResult(); savePref();
        renderCal();
      });
    });

    // 체중
    var wIn = $('#wInput');
    if (wIn) wIn.addEventListener('input', function () {
      var v = Number(wIn.value);
      if (v > 0) { S.weight = C.clampWeight(v); S.cal.weight = S.weight; renderResult(); savePref(); renderCal(); }
    });
    $$('[data-w]').forEach(function (b) {
      b.addEventListener('click', function () {
        S.weight = Number(b.getAttribute('data-w')); S.cal.weight = S.weight;
        if (wIn) wIn.value = S.weight;
        $$('[data-w]').forEach(function (x) { x.classList.toggle('on', x === b); });
        renderResult(); savePref(); renderCal();
      });
    });

    // 검색·카테고리
    var q = $('#q');
    if (q) q.addEventListener('input', function () { S.q = q.value; renderItems(); });
    var cats = $('#cats');
    if (cats) cats.addEventListener('click', function (e) {
      var b = e.target.closest('[data-cat]');
      if (!b) return;
      S.cat = b.getAttribute('data-cat');
      $$('[data-cat]', cats).forEach(function (x) { x.classList.toggle('on', x === b); });
      renderItems();
    });

    // 항목 선택
    document.addEventListener('click', function (e) {
      var b = e.target.closest('[data-item]');
      if (b) {
        var id = b.getAttribute('data-item');
        var it = C.getItem(id);
        S.itemId = id; S.amount = ''; S.cocoaPct = 70;
        S.unitId = it.units && it.units.length ? it.units[0].id : null;
        renderItems(); renderAmountCard(); renderResult();
        if (window.innerWidth < 1024) {
          var ac = $('#amountCard');
          if (ac) ac.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }
      var qb = e.target.closest('[data-quick]');
      if (qb) {
        var it2 = C.getItem(qb.getAttribute('data-quick'));
        S.itemId = it2.id; S.amount = ''; S.unitId = it2.units && it2.units.length ? it2.units[0].id : null;
        renderItems(); renderAmountCard(); renderResult();
        return;
      }
      var ab = e.target.closest('[data-amt]');
      if (ab) {
        S.amount = ab.getAttribute('data-amt');
        var ai = $('#amtInput'); if (ai) ai.value = S.amount;
        renderResult();
        return;
      }
      var pb = e.target.closest('[data-pct]');
      if (pb) {
        S.cocoaPct = Number(pb.getAttribute('data-pct'));
        var pi = $('#pctInput'); if (pi) pi.value = S.cocoaPct;
        $$('[data-pct]').forEach(function (x) { x.classList.toggle('on', x === pb); });
        renderResult();
        return;
      }
      var tb = e.target.closest('[data-triage]');
      if (tb) {
        S.triageId = tb.getAttribute('data-triage');
        renderTriage();
        var d = $('#triageDetail');
        if (d && window.innerWidth < 1024) d.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      var sys = e.target.closest('[data-sys]');
      if (sys) {
        S.triageSystem = sys.getAttribute('data-sys');
        $$('[data-sys]').forEach(function (x) { x.classList.toggle('on', x === sys); });
        S.triageId = null;
        renderTriage();
        return;
      }
    });

    // 동적 입력 (위임)
    document.addEventListener('input', function (e) {
      if (e.target.id === 'amtInput') { S.amount = e.target.value; renderResult(); }
      if (e.target.id === 'pctInput') { S.cocoaPct = Math.min(100, Math.max(1, Number(e.target.value) || 70)); renderResult(); }
      if (e.target.id === 'foodKcal') { S.cal.foodKcal = Number(e.target.value) || 350; renderCal(); }
    });
    document.addEventListener('change', function (e) {
      if (e.target.id === 'unitSel') { S.unitId = e.target.value; renderAmountCard(); renderResult(); }
      if (e.target.id === 'bcsSel') { S.cal.bcs = Number(e.target.value); renderCal(); }
    });
    document.addEventListener('click', function (e) {
      if (e.target.id === 'copyResult') {
        var t = summaryText(window.__lastResult);
        if (!t) return;
        copy(t, '결과를 복사했습니다');
      }
      if (e.target.id === 'copyLink') copy(location.href, '링크를 복사했습니다');
      if (e.target.id === 'copyTriage') {
        var c = window.__lastTriage;
        if (!c) return;
        copy('[펫체크] ' + c.title + ' — ' + C.LEVELS[c.level].label + '\n할 일: ' + c.todo.join(' / ') + '\n하지 말 것: ' + c.donts.join(' / '), '안내를 복사했습니다');
      }
      if (e.target.id === 'copyCal') {
        var k = window.__lastCal;
        if (!k) return;
        copy('[펫체크] ' + (k.species === 'cat' ? '고양이' : '강아지') + ' ' + fmt(k.weightKg, 1) + 'kg\n하루 필요 열량: ' + k.der + 'kcal (' + k.derRange[0] + '~' + k.derRange[1] + ')\n물: ' + k.water + 'mL\n간식: ' + k.treatKcal + 'kcal 이내\n사료: 약 ' + k.foodGrams + 'g/일', '결과를 복사했습니다');
      }
    });

    // 칼로리 탭 칩
    $$('[data-cal]').forEach(function (b) {
      b.addEventListener('click', function () {
        var k = b.getAttribute('data-cal');
        var v = b.getAttribute('data-val');
        if (k === 'neutered') S.cal.neutered = (v === 'true'); else S.cal[k] = v;
        var group = b.parentNode;
        $$('[data-cal]', group).forEach(function (x) { x.classList.toggle('on', x === b); });
        renderCal();
      });
    });
    var calW = $('#calWeight');
    if (calW) calW.addEventListener('input', function () {
      var v = Number(calW.value);
      if (v > 0) { S.cal.weight = C.clampWeight(v); S.weight = S.cal.weight; if (wIn) wIn.value = S.weight; renderCal(); savePref(); renderResult(); }
    });
  }

  function renderCalSpecies() { /* 칼로리 탭은 공용 종 칩 사용 */ }

  function copy(text, ok) {
    var done = function () { toast(ok); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallback(); });
    } else fallback();
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', '');
        ta.style.position = 'fixed'; ta.style.top = '-1000px';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy');
        document.body.removeChild(ta); done();
      } catch (e) { toast('복사가 차단되었습니다'); }
    }
  }

  /* ══════════════════════ 시작 ══════════════════════ */
  function init() {
    loadPref();
    readURL();

    var wIn = $('#wInput');
    if (wIn) wIn.value = S.weight;
    var cw = $('#calWeight');
    if (cw) cw.value = S.cal.weight;

    renderSpeciesChips();
    renderItems();
    renderAmountCard();
    renderResult();
    renderTriage();
    renderCal();

    // 칼로리 기본 칩 상태
    $$('[data-cal]').forEach(function (b) {
      var k = b.getAttribute('data-cal');
      var v = b.getAttribute('data-val');
      var on = (k === 'neutered') ? (String(S.cal.neutered) === v) : (String(S.cal[k]) === v);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var bcs = $('#bcsSel');
    if (bcs) bcs.value = String(S.cal.bcs);

    setTab(S.tab, true);
    bind();
    mountAds();
  }

  // 설정을 바꾼 뒤 광고 슬롯만 다시 그릴 때 쓰는 공개 훅
  window.PetCheckAds = mountAds;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
