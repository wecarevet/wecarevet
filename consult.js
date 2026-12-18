(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const all = selector => [...document.querySelectorAll(selector)];
  const topics = window.CONSULT, media = window.ClinicMedia;
  const parts = [...new Set(topics.map(t => t.part))];
  const pad = n => String(n).padStart(2, '0');
  const normal = s => String(s || '').toLowerCase().replace(/[\s,·.()]/g, '');
  const directoryTitle = document.title;
  let scope = '', photos = [], activePhotos = [], activePic = 0, zoom = 1;
  const entries = topics.flatMap(t => t.slides.map((s,i) => ({s,i,t})));
  const isNormal = t => t.part === '정상 모음';
  function imageURL(s) {
    const local = s.fig && media?.url(s.fig);
    if (local) return local;
    if (typeof s.publicImg !== 'string' || !s.publicImg) return '';
    try {
      const u = new URL(s.publicImg,location.href);
      if (u.origin === location.origin && u.protocol === location.protocol) return u.href;
    } catch {}
    return '';
  }
  function previewAvailable() {
    return entries.some(({s}) => imageURL(s));
  }
  function counterpart(s) {
    const [slug,num] = String(s.compare || '').replace(/^#/,'').split('/');
    return entries.find(e => e.t.slug === slug && e.i + 1 === Number(num));
  }
  let topic, index = 0, read = false, connected = 0, timer, homeScroll = 0, hiddenFull = false;
  const el = (tag, value, cls) => {
    const n = document.createElement(tag);
    if (value) n.textContent = value;
    if (cls) n.className = cls;
    return n;
  };
  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns,'svg'), use = document.createElementNS(ns,'use');
    use.setAttribute('href','#' + name);
    svg.setAttribute('aria-hidden','true'); svg.append(use);
    return svg;
  }
  function toast(text) {
    clearTimeout(timer);
    $('toast').textContent = text; $('toast').hidden = false;
    timer = setTimeout(() => $('toast').hidden = true, 2600);
  }
  function route(t, i = 0, reading = read) {
    return '#' + t.slug + '/' + (i + 1) + (reading ? '/read' : '');
  }
  function lookup() {
    const q = normal($('query').value);
    const list = $('chapters'), gallery = scope === '#gallery', normals = scope === '#normal-photos';
    for (const tab of all('.scope a')) {
      if (tab.hash === scope) tab.setAttribute('aria-current','page');
      else tab.removeAttribute('aria-current');
    }
    $('normalOnly').hidden = !topics.some(isNormal);
    $('openPhotos').hidden = !previewAvailable() && !gallery;
    $('photos').replaceChildren();
    $('photos').hidden = !gallery && !normals;
    list.hidden = gallery;
    list.classList.toggle('normal-lessons',normals);
    document.querySelector('.switch').hidden = gallery;
    document.querySelector('.library').classList.toggle('showing-pictures',gallery);
    document.querySelector('.library').classList.toggle('many',parts.length > 8);
    $('query').placeholder = gallery ? '사진 제목이나 부위로 검색' : normals ? '정상 사진이나 주제 찾기' : '기침, 심장병, 발작 등으로 검색';
    list.replaceChildren();
    let count = 0;
    if (!gallery) parts.forEach((part, n) => {
      if (normals && part !== '정상 모음') return;
      const group = el('section', '', 'group'), head = el('h3');
      head.append(el('span', pad(n+1), 'number'), part);
      group.append(head);
      topics.filter(t => t.part === part).forEach(t => {
        const base = !q || normal(t.part + ' ' + t.name).includes(q);
        let match = !q ? -1 : t.slides.findIndex(s => normal(s.title).includes(q));
        const hit = normal(t.keys).includes(q);
        if (!base && match < 0 && !hit) {
          match = t.slides.findIndex(s => normal([s.a,s.b,s.c,s.d].join(' ')).includes(q));
          if (match < 0) return;
        }
        const start = base || match === -1 ? 0 : match;
        const link = el('a','','lesson'), label = el('span',t.name);
        link.href = route(t,start);
        link.onclick = e => {
          if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
          e.preventDefault(); go(t,start);
        };
        if (!base && match >= 0) label.append(el('span', (start + 1) + '장  ' + t.slides[start].title, 'match'));
        link.append(label, el('small', t.slides.length + '장'), icon('arr'));
        group.append(link); count++;
      });
      if (group.childElementCount > 1) list.append(group);
    });
    if (gallery || normals) {
      photos = entries.filter(({s,t}) => (!normals || isNormal(t)) && imageURL(s) &&
        (!q || normal([t.part,t.name,t.keys,s.title,s.figAlt,s.a,s.b,s.c,s.d].join(' ')).includes(q)));
      drawPhotos();
    }
    if (gallery) count = photos.length;
    else if (normals && !count) count = photos.length;
    $('result').textContent = gallery ? '사진 ' + count + '장' : normals ? (photos.length ? '정상 사진 ' + photos.length + '장' : '정상 자료 ' + count + '개') : (q ? '검색 결과 ' : '주제 ') + count + '개';
    if (gallery && !count && !previewAvailable()) {
      $('photos').append(el('p','사진을 보려면 상단에서 진료실용 PPTX를 연결해 주세요.','muted'));
      $('result').textContent = '';
      count = 1;
    }
    $('noMatch').hidden = count > 0;
    $('asRead').setAttribute('aria-pressed',String(read));
    $('asSlides').setAttribute('aria-pressed',String(!read));
  }
  function switchScope(hash) {
    $('query').value = '';
    history.replaceState(null,'',location.pathname + location.search + hash);
    scope = hash;
    lookup();
  }
  for (const tab of all('.scope a')) {
    tab.onclick = e => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      switchScope(tab.hash);
    };
  }
  $('query').oninput = lookup;
  $('query').onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) document.querySelector('.lesson,.thumb')?.click();
  };
  $('reset').onclick = () => { $('query').value = ''; lookup(); $('query').focus(); };
  $('asRead').onclick = () => { read = true; lookup(); };
  $('asSlides').onclick = () => { read = false; lookup(); };
  const getNext = () => topics[topics.indexOf(topic)+1];
  function go(t, i = 0, reading = read) {
    $('drawer').close();
    const hash = t ? route(t,i,reading) : scope;
    if (location.hash === hash) return render();
    // A browser's Back key should not walk through every slide.
    if (topic) {
      history.replaceState(null, '', location.pathname + location.search + hash);
      render();
    } else {
      history.pushState(null, '', location.pathname + location.search + hash);
      render();
    }
  }
  function step(dir) {
    if (!topic || read) return;
    if (dir < 0 && index === 0) return;
    const next = index + dir;
    if (next >= topic.slides.length) go(null);
    else go(topic,next,false);
  }
  function pause() {
    const v = $('stage').querySelector('video');
    if (v) v.pause();
  }
  function compareLink(s, reading) {
    const dest = counterpart(s);
    if (!dest) return;
    let label = s.compareLabel || '비교 사진 보기';
    if (!imageURL(dest.s)) label = label.replace(/ 크게 보기$/, ' 설명').replace('폐수종 사진 비교','폐수종 설명').replace('치과 사진 비교','잇몸뼈 소실 설명');
    const available = dest.s.v && media?.url(dest.s.v);
    const link = el('a',available ? label : label.replace(/ 영상 보기$/, ' 설명 보기').replace(/ 영상$/, ' 설명'),'compare');
    link.href = route(dest.t,dest.i,reading);
    link.append(icon('arr'));
    link.onclick = e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      e.preventDefault();
      if ($('lightbox').open) $('lightbox').close();
      go(dest.t,dest.i,reading);
    };
    return link;
  }
  function drawPhotos() {
    const panel = $('photos');
    for (const part of parts) {
      const matches = photos.filter(e => e.t.part === part);
      if (!matches.length) continue;
      const segment = el('section','','photo-group');
      const head = el('h3',part);
      head.append(el('small',matches.length + '장'));
      const grid = el('div','','photo-grid');
      for (const entry of matches) {
        const {s,t,i} = entry;
        const card = el('article','','photo-card');
        const thumb = el('button','','thumb');
        thumb.setAttribute('aria-label',s.title + (s.sensitive ? ' 실제 검체 사진 보기' : ' 크게 보기'));
        if (s.sensitive) {
          thumb.classList.add('private-pic');
          thumb.append(el('span','실제 검체 사진'),el('strong','눌러서 보기'));
        } else {
          const image = el('img');
          image.alt = s.figAlt || s.title; image.loading='lazy';
          image.src = imageURL(s);
          image.onerror = () => thumb.replaceChildren(el('span','사진을 불러올 수 없습니다.'));
          thumb.append(image,icon('zoom'));
        }
        thumb.onclick = () => showPhoto(photos,photos.indexOf(entry),true);
        const info = el('a','','photo-caption');
        info.href = route(t,i,false);
        info.append(el('strong',s.title),icon('arr'));
        info.onclick = e => {
          if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
          e.preventDefault(); go(t,i,false);
        };
        card.append(thumb,info); grid.append(card);
      }
      segment.append(head,grid); panel.append(segment);
    }
  }
  function specimen(show) {
    const guard = el('div','','shield specimen'), reveal = el('button','검체 사진 보기','light');
    reveal.prepend(icon('photo')); reveal.onclick = show;
    guard.append(el('p','실제 검체 사진이 포함되어 있습니다.'),reveal);
    return guard;
  }
  function rescale(n) {
    const canvas = $('canvas'), image = canvas.querySelector('img');
    if (!image) return;
    const x = (canvas.scrollLeft + canvas.clientWidth/2)/zoom;
    const y = (canvas.scrollTop + canvas.clientHeight/2)/zoom;
    zoom = Math.max(1,Math.min(4,n));
    image.style.width = image.style.height = zoom*100 + '%';
    canvas.scrollLeft = x*zoom - canvas.clientWidth/2;
    canvas.scrollTop = y*zoom - canvas.clientHeight/2;
    $('less').disabled = zoom <= 1; $('more').disabled = zoom >= 4;
    $('original').textContent = Math.round(zoom*100)+'%';
    image.style.cursor = zoom === 1 ? 'zoom-in' : 'zoom-out';
  }
  function showPhoto(list,pos,permission=false) {
    if (!list[pos]) return;
    pause(); activePhotos = list; activePic = pos;
    const {s,t,i} = list[pos];
    const box = $('lightbox'), canvas = $('canvas'), goTo = $('picGo');
    $('figureTitle').textContent = s.title;
    $('picNo').textContent = (pos+1)+' / '+list.length;
    $('prevPic').disabled = pos === 0; $('nextPic').disabled = pos === list.length-1;
    box.querySelector('.walk').hidden = list.length === 1;
    canvas.replaceChildren(); goTo.replaceChildren();
    const link = compareLink(s,false);
    if (link) goTo.append(link);
    if (topic !== t || read || index !== i) {
      const explain = el('button','설명 보기','light');
      explain.onclick = () => {box.close();go(t,i,false);};
      goTo.append(explain);
    }
    if (!box.open) box.showModal();
    canvas.scrollLeft = canvas.scrollTop = 0; zoom = 1;
    function reveal() {
      box.querySelector('.scale').hidden = false;
      const image = el('img');
      image.src = imageURL(s); image.alt = s.figAlt || s.title;
      image.onclick = () => rescale(zoom === 1 ? 2 : 1);
      image.onerror = () => {canvas.replaceChildren(el('p','사진을 불러올 수 없습니다.')); box.querySelector('.scale').hidden = true;};
      canvas.replaceChildren(image); rescale(1);
    }
    if (s.sensitive && !permission) {
      box.querySelector('.scale').hidden = true;
      canvas.append(specimen(reveal));
    } else reveal();
  }
  $('lightbox').addEventListener('close',() => {
    if (!$('lightbox').open) { $('canvas').replaceChildren(); activePhotos = []; }
  });
  $('prevPic').onclick = () => showPhoto(activePhotos,activePic-1);
  $('nextPic').onclick = () => showPhoto(activePhotos,activePic+1);
  $('more').onclick = () => rescale(zoom+.5);
  $('less').onclick = () => rescale(zoom-.5);
  $('original').onclick = () => rescale(1);
  $('lightbox').onkeydown = e => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      showPhoto(activePhotos,activePic+(e.key === 'ArrowRight'?1:-1));
    }
    if (e.key === '+' || e.key === '=') rescale(zoom+.5);
    if (e.key === '-') rescale(zoom-.5);
  };
  function presentFigure(s,url) {
    if (!s.pair || !imageURL(s.pair)) return diagram(s,url);
    const pair = el('div','','pair');
    const label = s.pair.alt || s.pair.figAlt || '정상 참고 사진';
    const ref = {...s.pair,title:label,figAlt:label};
    const i = topic.slides.indexOf(s);
    const context = [{t:topic,i,s:ref},{t:topic,i,s}];
    for (const e of context) {
      const side = el('figure');
      side.append(diagram(e.s,imageURL(e.s),context),el('figcaption',e.s.figAlt || e.s.title));
      pair.append(side);
    }
    return pair;
  }
  function diagram(s,url,context) {
    const place = el('div','','picture');
    const paint = () => {
      const button = el('button','','expand');
      button.setAttribute('aria-label',(s.figAlt || s.title) + ' 크게 보기');
      const image = el('img','','diagram');
      image.alt = s.figAlt || s.title;
      image.src = url;
      image.onerror = () => {
        if (place.parentElement?.classList.contains('with-clip')) place.parentElement.classList.remove('with-clip');
        place.remove();
      };
      button.append(image,icon('zoom'));
      button.onclick = () => {
        const set = context || entries.filter(e => e.t === topic && imageURL(e.s));
        showPhoto(set,set.findIndex(e => e.s === s),true);
      };
      place.replaceChildren(button);
      if (s.sensitive) {
        const hide = el('button','다시 가리기','hide-image');
        hide.onclick = () => place.replaceChildren(specimen(paint));
        place.append(hide);
      }
    };
    if (s.sensitive) place.append(specimen(paint));
    else paint();
    return place;
  }
  function clip(s,url) {
    const holder = el('div','','video');
    const v = el('video');
    v.controls = true; v.playsInline = true; v.preload = 'metadata';
    v.setAttribute('aria-label',s.title);
    v.onloadedmetadata = () => holder.classList.toggle('vertical',v.videoHeight > v.videoWidth);
    const controls = el('div','','credit'), rate = el('select');
    rate.setAttribute('aria-label','재생 속도');
    [0.5,0.75,1,1.25,1.5,2].forEach(n => rate.add(new Option(n+'배속', n, n===1, n===1)));
    rate.onchange = () => v.playbackRate = +rate.value;
    const summary = el('span','진료실 영상  ' + s.duration + (s.silent || s.v === 'tremor1' ? '  (무음)' : ''));
    controls.append(summary,rate);
    v.onerror = () => { summary.textContent = '재생할 수 없습니다. 다른 브라우저에서 열어 주세요.'; };
    function activate(play) {
      v.src = url;
      holder.replaceChildren(v,controls);
      if (play) v.play().catch(() => {});
    }
    if (s.sensitive) {
      const seizure = /^seizure/.test(s.v);
      const shield = el('div','','shield'), show = el('button',(seizure ? '증상 영상 재생  ' : '시술 영상 재생  ') + s.duration,'light');
      show.prepend(icon('movie')); show.onclick = () => activate(true);
      shield.append(el('p',seizure ? '실제 발작이나 쓰러지는 장면 등이 포함됩니다.' : '실제 검사나 시술 장면이 나옵니다.'),show);
      holder.append(shield);
    } else activate(false);
    return holder;
  }
  function crumb(t) {
    const n = el('div','','crumb');
    n.append(el('span',pad(parts.indexOf(t.part)+1)+'  '+t.part), el('span',t.name));
    return n;
  }
  function displayCopy(s) {
    if (!s.plain || imageURL(s) || (!s.fig && connected)) return s;
    return {...s, ...s.plain, displaySource:s};
  }
  function slide() {
    const s = displayCopy(topic.slides[index]), url = s.v && media?.url(s.v);
    const fig = imageURL(s);
    const frame = el('section','','frame' + (s.urgent?' urgent':''));
    frame.append(crumb(topic),el('h1',s.title));
    const body = el('div','',url || fig ? 'with-clip' : ''), points = el('div','','points');
    if (url) body.append(clip(s,url));
    else if (fig) body.append(presentFigure(s,fig));
    [[s.a,s.b],[s.c,s.d]].forEach(([label,copy]) => {
      const row = el('div','','point');
      row.append(el('h2',label),el('p',copy));
      points.append(row);
    });
    const compare = compareLink(s,false);
    if (compare) points.append(compare);
    body.append(points); frame.append(body); $('stage').append(frame);
    const last = index === topic.slides.length-1;
    $('next').querySelector('span').textContent = last ? '전체 주제' : '다음';
    $('prev').disabled = index === 0;
    $('forward').hidden = !getNext();
    $('counter').textContent = (index+1) + ' / ' + topic.slides.length;
    $('completed').style.width = (index + 1) / topic.slides.length * 100 + '%';
  }
  function article() {
    const page = el('article','','paper'), sources = new Set();
    page.append(el('div',pad(parts.indexOf(topic.part)+1)+'  '+topic.part,'crumb'),el('h1',topic.name));
    topic.slides.forEach((raw,i) => {
      const s=displayCopy(raw);
      const item = el('section','','article' + (s.urgent?' urgent':''));
      item.append(el('h2',s.title));
      const fig = imageURL(s);
      if (fig) item.append(presentFigure(s,fig));
      item.append(el('h3',s.a),el('p',s.b),el('h3',s.c),el('p',s.d));
      const compare = compareLink(s,true);
      if (compare) item.append(compare);
      if (s.v && media?.url(s.v)) {
        const see = el('button','진료실 영상 보기  '+s.duration, 'text');
        see.prepend(icon('movie')); see.onclick = () => go(topic,i,false);
        item.append(see);
      }
      for (const src of s.sources || []) if (/^https:\/\//.test(src)) sources.add(src);
      page.append(item);
    });
    if (sources.size) {
      const notes = el('details');
      notes.append(el('summary','참고 자료'));
      sources.forEach(src => {
        const link = el('a',src);
        link.href = src; link.target = '_blank'; link.rel = 'noopener noreferrer';
        notes.append(link);
      });
      page.append(notes);
    }
    page.append(el('p','환자에 따라 필요한 검사와 치료가 다릅니다. 약이나 관리 방법을 바꾸기 전에는 담당 수의사와 상의해 주세요.','note'));
    const actions = el('div','','actions'), home = el('button','전체 주제','light');
    home.onclick = () => go(null); actions.append(home);
    if (getNext()) {
      const next = el('button','다음 주제','primary');
      next.append(icon('arr')); next.onclick = () => go(getNext());
      actions.append(next);
    }
    page.append(actions); $('stage').append(page);
    if (index) page.querySelectorAll('.article')[index].scrollIntoView({block:'start'});
  }
  function current() {
    if (!read || !topic) return index;
    const stage = $('stage');
    if (stage.scrollTop > 0 && stage.scrollHeight - stage.scrollTop - stage.clientHeight < 2) return topic.slides.length - 1;
    const y = stage.getBoundingClientRect().top + 90;
    const sections = [...$('stage').querySelectorAll('.article')];
    return Math.max(0,sections.filter(a => a.getBoundingClientRect().top <= y).length-1);
  }
  function render() {
    if ($('lightbox').open) $('lightbox').close();
    const [slug,num,style] = location.hash.slice(1).split('/');
    const t = topics.find(t => t.slug === slug);
    if (!topic && t) homeScroll = scrollY;
    pause(); $('drawer').close(); $('stage').replaceChildren();
    topic = t;
    $('viewer').hidden = !t; $('directory').hidden = !!t;
    if (!t) {
      scope = ['#gallery','#normal-photos'].includes(location.hash) ? location.hash : '';
      document.title = directoryTitle;
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      hiddenFull = false; fullscreenStatus();
      lookup(); scrollTo(0,homeScroll);
      return;
    }
    index = Math.max(0,Math.min(t.slides.length-1,(parseInt(num,10)||1)-1));
    read = style === 'read';
    document.title = (read ? t.name : t.slides[index].title) + ' | 위케어동물의료센터';
    $('viewer').classList.toggle('reading',read);
    $('steps').hidden = read; $('stage').scrollTop = 0;
    const mode = read ? '슬라이드' : '모아 읽기';
    $('mode').replaceChildren(icon(read?'slides':'book'),el('span',mode));
    $('mode').setAttribute('aria-label',mode); $('mode').title = mode;
    if (read) article(); else slide();
    if (!document.querySelector('dialog[open]')) $('stage').focus({preventScroll:true});
  }
  $('videos').onclick = () => {
    $('topicName').textContent = '진료실 영상 ' + connected + '개';
    const menu = $('jump');
    menu.replaceChildren();
    topics.forEach(t => {
      const clips = t.slides.filter(s => s.v && media?.url(s.v));
      if (!clips.length) return;
      menu.append(el('h3',t.name,'clip-title'));
      clips.forEach(s => {
        const i = t.slides.indexOf(s), link = el('a','','entry');
        link.href = route(t,i,false);
        link.append(el('strong',s.title),el('small',(s.sensitive ? (/^seizure/.test(s.v) ? '증상 영상  ' : '시술  ') : '') + s.duration));
        link.onclick = e => {e.preventDefault();go(t,i,false);};
        menu.append(link);
      });
    });
    $('drawer').showModal();
    $('drawer').scrollTop = 0;
  };
  $('outline').onclick = () => {
    pause();
    $('topicName').textContent = topic.name;
    const menu = $('jump'), pos = current();
    menu.replaceChildren();
    topic.slides.forEach((s,i) => {
      const entry = el('a','','entry');
      entry.href = route(topic,i);
      entry.append(el('span',pad(i+1),'number'),el('strong',s.title));
      if (s.v && media?.url(s.v)) entry.append(el('small','영상 '+s.duration));
      else if (imageURL(s)) entry.append(el('small','사진'));
      if (i === pos) entry.setAttribute('aria-current','step');
      entry.onclick = e => {e.preventDefault();go(topic,i);};
      menu.append(entry);
    });
    $('drawer').showModal();
    menu.children[pos].scrollIntoView({block:'nearest'});
  };
  $('prev').onclick = () => step(-1);
  $('next').onclick = () => step(1);
  $('home').onclick = () => go(null);
  $('forward').onclick = () => go(getNext());
  $('mode').onclick = () => go(topic,current(),!read);
  $('copy').onclick = async () => {
    const url = new URL(location.href); url.hash = route(topic,current());
    try {
      await navigator.clipboard.writeText(url.href);
      toast('링크를 복사했습니다. 이 기기에 연결한 자료는 공유되지 않습니다.');
    } catch {
      $('manual').value = url.href;
      $('copyFallback').showModal(); $('manual').select();
    }
  };
  function fullscreenStatus() {
    const active = document.fullscreenElement || hiddenFull;
    const name = active ? '전체 화면 종료' : '전체 화면';
    $('full').querySelector('span').textContent = name;
    $('full').title = name + ' (F)';
    $('full').setAttribute('aria-label',name);
    $('viewer').classList.toggle('focus-view',hiddenFull);
  }
  async function fullscreen() {
    try {
      if (document.fullscreenElement) return await document.exitFullscreen();
      if (hiddenFull) { hiddenFull = false; fullscreenStatus(); return; }
      await document.documentElement.requestFullscreen();
    } catch {
      hiddenFull = true; fullscreenStatus();
      toast('이 브라우저에서는 간편 화면으로 표시합니다.');
    }
  }
  $('full').onclick = fullscreen;
  document.addEventListener('fullscreenchange',fullscreenStatus);
  window.addEventListener('hashchange',render);
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.isComposing || document.querySelector('dialog[open]')) return;
    if (e.target.closest('input,textarea,select,video,[contenteditable]') || !topic) return;
    if (e.key === 'Escape') hiddenFull ? fullscreen() : go(null);
    else if (e.key.toLowerCase() === 'f') fullscreen();
    else if (!read && ['ArrowLeft','ArrowRight','PageUp','PageDown'].includes(e.key)) {
      e.preventDefault(); step(e.key === 'ArrowLeft' || e.key === 'PageUp' ? -1 : 1);
    }
  });
  let start;
  $('stage').addEventListener('touchstart',e => {
    start = !read && e.touches.length === 1 && !e.target.closest('video,button,select,a') && e.touches[0];
  },{passive:true});
  $('stage').addEventListener('touchend',e => {
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.clientX, dy = e.changedTouches[0].clientY - start.clientY;
    start = null;
    if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy)*1.7) step(dx<0 ? 1 : -1);
  },{passive:true});
  document.addEventListener('visibilitychange',() => { if (document.hidden) pause(); });
  all('[data-close]').forEach(button => button.onclick = () => button.closest('dialog').close());
  all('dialog').forEach(modal => modal.addEventListener('click',e => {
    const r = modal.getBoundingClientRect();
    if (e.target === modal && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) modal.close();
  }));
  function updateMedia(n) {
    connected = n || 0;
    const label = connected ? '영상 ' + connected + '개 연결됨' : '진료실 영상 연결';
    document.body.classList.toggle('linked',!!connected);
    all('.connect').forEach(button => {
      button.querySelector('span').textContent = label;
      button.setAttribute('aria-label',label);
    });
    $('remember').checked = !!media?.saved();
    $('videos').hidden = $('disconnect').hidden = !connected;
    $('choose').textContent = connected ? 'PPTX 다시 선택' : 'PPTX 선택';
    if (!topic) lookup();
    if (topic && !read) render();
    if (topic && read) { const y = $('stage').scrollTop; render(); $('stage').scrollTop = y; }
  }
  all('.connect').forEach(button => button.onclick = () => {
    pause();
    $('mediaStatus').className = '';
    $('mediaStatus').textContent = connected ? '영상 ' + connected + '개 연결됨' + (media.saved() ? ' (저장됨)' : ' (현재 창에서만 사용)') : '';
    $('media').showModal();
  });
  $('choose').onclick = () => $('file').click();
  async function changeMedia(file) {
    $('choose').disabled = $('disconnect').disabled = true;
    $('mediaStatus').className = '';
    $('mediaStatus').textContent = file ? '영상과 그림을 확인하고 있습니다.' : '연결을 해제하고 있습니다.';
    try {
      if (!media) throw new Error('연결 기능을 불러올 수 없습니다. 페이지를 새로 열어 주세요.');
      const n = file ? await media.connect(file,$('remember').checked) : await media.clear();
      updateMedia(n); $('media').close();
      toast(file ? '진료실 영상 '+n+'개를 연결했습니다.' : '연결을 해제하고 저장한 영상과 그림을 삭제했습니다.');
    } catch (e) {
      $('mediaStatus').textContent = e.message;
      $('mediaStatus').className = 'error';
    } finally {
      $('choose').disabled = $('disconnect').disabled = false;
      $('file').value = '';
    }
  }
  $('file').onchange = () => { if ($('file').files[0]) changeMedia($('file').files[0]); };
  $('disconnect').onclick = () => changeMedia(null);
  render();
  media?.restore().then(n => {if (n) updateMedia(n);}).catch(() => {});
})();
