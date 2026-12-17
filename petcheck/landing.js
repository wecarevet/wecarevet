/* PetCheck 랜딩 페이지 — 미니 계산기 (core.js 필요) */
(function () {
  'use strict';
  var C = window.PetCheckCore;
  if (!C) return;
  var boxes = document.querySelectorAll('[data-mini]');
  if (!boxes.length) return;

  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  Array.prototype.forEach.call(boxes, function (box) {
    var state = {
      species: box.getAttribute('data-species') === 'cat' ? 'cat' : 'dog',
      itemId: box.getAttribute('data-item'),
      weight: 5,
      amount: '',
      unitId: null
    };
    var variants = (box.getAttribute('data-variants') || '').split(',').filter(Boolean).map(function (s) {
      var p = s.split(':');
      return { id: p[0], name: p[1] || p[0] };
    });
    if (state.itemId && C.getItem(state.itemId)) {
      var it0 = C.getItem(state.itemId);
      state.unitId = it0.units && it0.units.length ? it0.units[0].id : null;
    }

    var wrap = document.createElement('div');
    wrap.className = 'mini-body';
    box.appendChild(wrap);

    function item() { return C.getItem(state.itemId); }
    function unit() {
      var it = item();
      if (!it || !it.units || !it.units.length) return null;
      return it.units.filter(function (u) { return u.id === state.unitId; })[0] || it.units[0];
    }
    function needsAmount() {
      var it = item();
      if (!it) return false;
      return ['conc', 'gkg', 'mgkg', 'cocoa'].indexOf(it.rule.type) >= 0;
    }

    function render() {
      var it = item();
      var u = unit();
      var html = '';
      html += '<div class="mini-row">' +
        '<button type="button" class="chip sm" data-ls="dog" aria-pressed="' + (state.species === 'dog') + '">🐶 강아지</button>' +
        '<button type="button" class="chip sm" data-ls="cat" aria-pressed="' + (state.species === 'cat') + '">🐱 고양이</button>' +
        '<span class="mini-w">체중 <input class="inp" id="lsW" type="number" inputmode="decimal" min="0.3" max="90" step="0.1" value="' + state.weight + '"><span class="suffix">kg</span></span>' +
        '</div>';
      if (variants.length) {
        html += '<div class="mini-row"><select class="inp" id="lsItem" aria-label="종류">' +
          variants.map(function (v) {
            return '<option value="' + v.id + '"' + (v.id === state.itemId ? ' selected' : '') + '>' + esc(v.name) + '</option>';
          }).join('') + '</select></div>';
      }
      if (needsAmount() && it) {
        html += '<div class="mini-row"><input class="inp" id="lsAmt" type="number" inputmode="decimal" min="0" step="any" placeholder="먹은 양" value="' + esc(state.amount) + '" aria-label="먹은 양">' +
          '<select class="unit-sel" id="lsUnit" aria-label="단위">' +
          (it.units || []).map(function (x) {
            return '<option value="' + x.id + '"' + (u && x.id === u.id ? ' selected' : '') + '>' + esc(x.label) + '</option>';
          }).join('') + '</select></div>';
      } else if (it) {
        html += '<div class="hint">이 항목은 먹은 양과 관계없이 등급이 정해집니다.</div>';
      }
      html += '<div id="lsOut"></div>';
      wrap.innerHTML = html;

      var w = wrap.querySelector('#lsW');
      if (w) w.addEventListener('input', function () {
        var v = Number(w.value);
        if (v > 0) { state.weight = C.clampWeight(v); out(); }
      });
      Array.prototype.forEach.call(wrap.querySelectorAll('[data-ls]'), function (b) {
        b.addEventListener('click', function () {
          state.species = b.getAttribute('data-ls');
          render();
        });
      });
      var sel = wrap.querySelector('#lsItem');
      if (sel) sel.addEventListener('change', function () {
        state.itemId = sel.value;
        var it2 = C.getItem(state.itemId);
        state.unitId = it2.units && it2.units.length ? it2.units[0].id : null;
        state.amount = '';
        render();
      });
      var amt = wrap.querySelector('#lsAmt');
      if (amt) amt.addEventListener('input', function () { state.amount = amt.value; out(); });
      var un = wrap.querySelector('#lsUnit');
      if (un) un.addEventListener('change', function () { state.unitId = un.value; out(); });
      out();
    }

    function out() {
      var it = item();
      var outBox = wrap.querySelector('#lsOut');
      if (!it) return;
      var r = C.evaluate(it.id, {
        species: state.species,
        weightKg: state.weight,
        amount: state.amount === '' ? 0 : Number(state.amount),
        unitId: state.unitId
      });
      if (!r) return;
      if (r.draft) {
        outBox.innerHTML = '<div class="r-draft" style="font-size:12.5px">먹은 양을 입력하면 위험도가 나옵니다.</div>';
        return;
      }
      var lv = r.levelInfo;
      var href = 'index.html?item=' + encodeURIComponent(it.id) + '&species=' + state.species + '&w=' + state.weight +
        (state.amount ? '&amount=' + encodeURIComponent(state.amount) + '&unit=' + encodeURIComponent(state.unitId || '') : '');
      var why = {
        safe: '급여 가능한 범위입니다. 양을 지켜 주세요.',
        watch: '많지 않은 양입니다. 6~12시간 관찰하세요.',
        call: '위험 구간입니다. 오늘 안에 병원에 전화하세요.',
        er: '지금 바로 동물병원으로 가야 합니다.'
      }[r.level];
      outBox.innerHTML = '<div class="result" data-tone="' + lv.tone + '" data-level="' + r.level + '">' +
        '<div class="r-head"><div class="r-emoji">' + lv.emoji + '</div><div>' +
        '<div class="r-level">' + lv.emoji + ' ' + esc(lv.label) + '</div>' +
        '<div class="r-title" style="font-size:15px">' + esc(it.name) + ' · ' + esc(r.species === 'cat' ? '고양이' : '강아지') + ' ' + C.fmt(r.weightKg, 1) + 'kg</div>' +
        '<div class="r-sub">' + esc(why) + '</div></div></div>' +
        (r.dose ? '<div class="r-dose"><b>' + C.fmt(r.dose.value, 2) + '</b><span>' + r.dose.unit + ' 환산</span></div>' +
          '<div class="r-basis" style="padding:0 16px 4px">' + esc(r.basis) + '</div>' : '') +
        (r.scaleText ? '<div class="r-scale"><strong>기준</strong> · ' + esc(r.scaleText) + '</div>' : '') +
        '<div class="r-actions" style="padding:10px 16px 14px"><a class="btn primary wide" href="' + href + '">전체 안내 · 지금 할 일 보기 →</a></div>' +
        '</div>';
    }

    render();
  });
})();
