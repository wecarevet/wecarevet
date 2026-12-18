// Local-only playback. The browser never sends the selected presentation to a server.
(() => {
  'use strict';
  // ZIP fingerprints still identify each clip if PowerPoint renames it mediaN.mp4.
  // BEGIN generated media
  const clips = {
    "artery1": [11267187, 0xe9522aa5],
    "artery2": [7384209, 0x4d3cd790],
    "cough1": [498375, 0x2d5c6693],
    "cough10": [760193, 0x4e2090d6],
    "cough2": [1672436, 0x07b9ef39],
    "cough3": [2832707, 0x7a362005],
    "cough4": [3310690, 0x4fb8013d],
    "cough5": [933787, 0xa6231e56],
    "cough6": [298069, 0xa5555461],
    "cough7": [3966874, 0x5fd3715d],
    "cough8": [142814, 0xc5b02bcf],
    "cough9": [76333, 0xe0f1576f],
    "gait1": [6255852, 0xa97a2d13],
    "gait2": [1323536, 0xc451014d],
    "heart1": [2149891, 0x6a680124],
    "heart2": [432487, 0xaafd5dcb],
    "heart3": [830539, 0x933b2114],
    "heart4": [1673505, 0xe58a53cf],
    "heart5": [11289099, 0x131bd7dc],
    "heart6": [460926, 0xa34b2382],
    "liver1": [1832663, 0x51ac2e6e],
    "liver2": [2651235, 0x0ed9126a],
    "meds1": [4838698, 0x5c3fb889],
    "meds2": [3812760, 0x2117b011],
    "meds3": [3030042, 0x5c57a715],
    "neuro1": [3544427, 0xea2333a2],
    "reverse1": [1974838, 0xe3fc3567],
    "seizure1": [1698975, 0x521882fb],
    "seizure2": [1854698, 0xe32041b4],
    "seizure3": [1124755, 0xff31afea],
    "seizure4": [735287, 0x7f12c98d],
    "seizure5": [5463678, 0xcf3ea0fc],
    "seizure6": [7172302, 0x2b2be6fd],
    "seizure7": [4734286, 0xe6e90d5b],
    "seizure8": [3730993, 0xc61afdae],
    "seizure9": [1795843, 0xcf1c6b64],
    "tremor1": [10923875, 0x58dbbc30],
  };
  const figures = {
    "figures/abdomen.jpg": [79608, 0xb099c760, "image/jpeg"],
    "figures/airway.jpg": [172235, 0x257cb96c, "image/jpeg"],
    "figures/bladder.jpg": [53372, 0xdc1948a2, "image/jpeg"],
    "figures/brace.jpg": [12627, 0x4a803ae7, "image/jpeg"],
    "figures/bronchus.jpg": [41634, 0xc45b80a2, "image/jpeg"],
    "figures/ccl.jpg": [98997, 0x8de2087e, "image/jpeg"],
    "figures/chest1.jpg": [77590, 0x31ccef81, "image/jpeg"],
    "figures/chest2.jpg": [58546, 0x2d917459, "image/jpeg"],
    "figures/dent13_0.jpeg": [47969, 0x510a0768, "image/jpeg"],
    "figures/dent3_1.jpeg": [26280, 0x81a84950, "image/jpeg"],
    "figures/dentalx.jpg": [547399, 0x426215f7, "image/jpeg"],
    "figures/edema1.jpg": [254119, 0x1c7e7c31, "image/jpeg"],
    "figures/edema2.jpg": [143629, 0x7de26033, "image/jpeg"],
    "figures/exam1-jpeg.jpeg": [269141, 0xc77e1f77, "image/jpeg"],
    "figures/fistula.jpg": [89999, 0xe9300525, "image/jpeg"],
    "figures/flow.jpg": [135645, 0x1ee1e17c, "image/jpeg"],
    "figures/flow2026.jpg": [502099, 0x72b077ea, "image/jpeg"],
    "figures/fracture.jpg": [86226, 0x1dcb46a7, "image/jpeg"],
    "figures/frontal.jpg": [164680, 0x679d7829, "image/jpeg"],
    "figures/gall.jpg": [94023, 0x0d274972, "image/jpeg"],
    "figures/gallnormal.jpg": [48852, 0xc27f4f51, "image/jpeg"],
    "figures/heart33.jpeg": [34394, 0xdf783505, "image/jpeg"],
    "figures/heartclose.jpg": [54111, 0xdec668ac, "image/jpeg"],
    "figures/heartphoto.jpg": [50804, 0x27e6a395, "image/jpeg"],
    "figures/hernia.jpg": [52262, 0x58fd880a, "image/jpeg"],
    "figures/ibdfood.jpg": [135549, 0xd7f52763, "image/jpeg"],
    "figures/lateral.jpg": [248159, 0x8f4361e4, "image/jpeg"],
    "figures/lungs.jpg": [91701, 0xc43b700b, "image/jpeg"],
    "figures/miliary.jpg": [99166, 0xa99c5440, "image/jpeg"],
    "figures/normalchest.jpg": [203385, 0xa0843c3c, "image/jpeg"],
    "figures/onc8-png.png": [332787, 0x28eab280, "image/png"],
    "figures/protein.jpg": [35988, 0x44389af8, "image/jpeg"],
    "figures/psoas.jpg": [246281, 0x67a41ba0, "image/jpeg"],
    "figures/recession.jpg": [196678, 0x60d0a656, "image/jpeg"],
    "figures/spondylosis.jpg": [23825, 0x42ee99e1, "image/jpeg"],
    "figures/sunken.jpg": [48910, 0x8606a14b, "image/jpeg"],
    "figures/testis.jpg": [48039, 0x5998bc6a, "image/jpeg"],
    "figures/tooth.jpg": [35562, 0x4ff31c6d, "image/jpeg"],
    "figures/toothnormal.jpg": [40779, 0x08c52c64, "image/jpeg"],
    "figures/uterus.jpg": [75861, 0x52b062cb, "image/jpeg"],
  };
  // END generated media
  const ids = Object.keys(clips), all = {...clips, ...figures};
  const mediaIds = Object.keys(all);
  const urls = new Map();
  let saved = false, queue = Promise.resolve();
  const invalid = '영상이 포함된 위케어 진료실용 PPTX 원본을 선택해 주세요.';
  const damaged = '영상을 읽을 수 없습니다. PPTX 원본을 다시 내려받아 연결해 주세요.';
  const check = (ok, text = invalid) => { if (!ok) throw new Error(text); };
  const lut = Uint32Array.from({length: 256}, (_, n) => {
    for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
    return n;
  });
  const view = async blob => new DataView(await blob.arrayBuffer());
  const u16 = (v, p) => v.getUint16(p, true);
  const u32 = (v, p) => v.getUint32(p, true);

  async function extract(file) {
    check(file instanceof Blob && file.size >= 22);
    const end = await view(file.slice(-65557));
    let p = end.byteLength - 22;
    while (p >= 0 && (u32(end,p) !== 0x06054b50 || p + 22 + u16(end,p+20) !== end.byteLength)) p--;
    check(p >= 0);
    const count = u16(end,p+10), size = u32(end,p+12), off = u32(end,p+16);
    check(size <= 8388608 && off + size <= file.size && count < 65535);
    const dir = await view(file.slice(off,off+size));
    const entries = new Map(), utf = new TextDecoder();
    p = 0;
    for (let i = 0; i < count; i++) {
      check(p + 46 <= size && u32(dir,p) === 0x02014b50);
      const n = u16(dir,p+28), next = p + 46 + n + u16(dir,p+30) + u16(dir,p+32);
      check(next <= size);
      const path = utf.decode(new Uint8Array(dir.buffer,p+46,n));
      if (/^ppt\/media\/[^/]+\.(?:mp4|png|jpe?g)$/i.test(path)) {
        const crc = u32(dir,p+16), bytes = u32(dir,p+24);
        for (const id of mediaIds) {
          if (all[id][0] === bytes && all[id][1] === crc) {
            entries.set(id, {path, pos:u32(dir,p+42), method:u16(dir,p+10), packed:u32(dir,p+20)});
          }
        }
      }
      p = next;
    }
    const found = ids.filter(k => entries.has(k)).length;
    check(found === ids.length, '진료실 영상 ' + ids.length + '개 중 ' + found + '개를 찾았습니다. ' + invalid);
    const files = {};
    for (const [id, {path,pos,method,packed}] of entries) {
      const [bytes, expected, type = 'video/mp4'] = all[id];
      try {
        check(pos + 30 <= off && packed <= bytes + 65536 && (method === 0 || method === 8), damaged);
        const h = await view(file.slice(pos,pos+30));
        check(u32(h,0) === 0x04034b50 && !(u16(h,6) & 1) && u16(h,8) === method, damaged);
        const start = pos + 30 + u16(h,26) + u16(h,28);
        check(start + packed <= off && utf.decode(await file.slice(pos+30,pos+30+u16(h,26)).arrayBuffer()) === path, damaged);
        let stream = file.slice(start,start+packed).stream();
        if (method === 8) {
          try { stream = stream.pipeThrough(new DecompressionStream('deflate-raw')); }
          catch { throw new Error('압축된 영상을 풀려면 최신 Chrome 또는 Edge에서 다시 열어 주세요.'); }
        }
        const reader = stream.getReader(), parts = [];
        let length = 0, crc = -1;
        for (;;) {
          const {done,value} = await reader.read();
          if (done) break;
          length += value.length;
          if (length > bytes) { await reader.cancel(); throw new Error(damaged); }
          for (let j = 0; j < value.length; j++) crc = lut[(crc ^ value[j]) & 255] ^ (crc >>> 8);
          parts.push(value);
        }
        check(length === bytes && (~crc >>> 0) === expected, damaged);
        files[id] = new Blob(parts,{type});
        if (clips[id]) check((await view(files[id].slice(4,8))).getUint32(0) === 0x66747970, damaged);
      } catch (err) {
        if (clips[id]) throw err;
        delete files[id]; // The text-only view also works without optional illustrations.
      }
    }
    return files;
  }

  // One atomic record. Store only approved media blobs, never the PPTX or its other entries.
  function cache(mode, files) {
    return new Promise((resolve,reject) => {
      const open = indexedDB.open('wecare-clinic-video',1);
      open.onupgradeneeded = () => open.result.createObjectStore('local');
      open.onerror = open.onblocked = () => reject(new Error('브라우저 저장소를 열 수 없습니다.'));
      open.onsuccess = () => {
        const db = open.result;
        try {
          const tx = db.transaction('local',mode === 'get' ? 'readonly' : 'readwrite');
          const table = tx.objectStore('local');
          const req = mode === 'put' ? table.put(files,'videos') : table[mode]('videos');
          tx.oncomplete = () => resolve(req.result);
          tx.onabort = () => reject(tx.error);
        } catch (err) { reject(err); }
        finally { db.close(); }
      };
    });
  }

  function use(files, remember) {
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
    if (files) for (const id of mediaIds) {
      if (files[id] instanceof Blob && files[id].size === all[id][0] && files[id].type === (all[id][2] || 'video/mp4')) {
        urls.set(id,URL.createObjectURL(files[id]));
      }
    }
    saved = !!remember;
    return files ? ids.length : 0;
  }
  function serial(fn) {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  }
  async function forget() {
    try { await cache('delete'); }
    catch { if (saved) throw new Error('영상을 지우지 못했습니다. 브라우저에서 이 사이트의 저장 데이터를 삭제해 주세요.'); }
  }
  window.ClinicMedia = Object.freeze({
    saved: () => saved,
    url: id => urls.get(id) || '',
    restore: () => serial(async () => {
      if (urls.size) return ids.length;
      const files = await cache('get').catch(() => null);
      if (!files || !ids.every(k => files[k] instanceof Blob && files[k].size === clips[k][0] && files[k].type === 'video/mp4')) return 0;
      return use(files,true);
    }),
    connect: (file, remember = false) => serial(async () => {
      let files;
      try { files = await extract(file); }
      catch (err) { throw new Error(/[가-힣]/.test(err.message) ? err.message : damaged); }
      if (remember) {
        try { await cache('put',files); }
        catch { throw new Error('브라우저에 저장할 수 없습니다. 저장 옵션을 끄고 다시 연결해 주세요.'); }
      } else await forget();
      return use(files,remember);
    }),
    clear: () => serial(async () => { await forget(); use(null,false); })
  });
})();
