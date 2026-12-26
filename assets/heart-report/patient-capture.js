// 플러스벳 환자 정보 캡처. 원본이나 OCR 전문은 보고서·임시저장·웹 요청에 넣지 않는다.
const VENDOR = new URL('../../vendor/checkup/', import.meta.url).href;
const FIELDS = [
  ['name', '환자명'], ['chartNo', '차트번호'], ['ownerName', '보호자'],
  ['species', '종', { dog: '강아지', cat: '고양이' }], ['breed', '품종'],
  ['sex', '성별', { M: '수컷', MN: '중성화 수컷', F: '암컷', FS: '중성화 암컷' }],
  ['birth', '생년월일', 'date'], ['ageText', '나이'], ['weight', '체중 (kg)', 'number'],
];

// 여러 칸이 한 줄로 합쳐지거나, 한글 라벨 사이에 공백이 생긴 경우도 구분한다.
// 주소·연락처 등은 값의 끝을 찾는 데만 쓴다.
const LABELS = {
  skip: '동물등록번호|보호자등록번호|보호자번호|보호자연락처|소유자번호|연락처|휴대전화|휴대폰|전화번호|전화|주소|이메일|검사일|진료일|접수일|접수번호|담당의|환자정보|보호자정보|phone|address|email|date',
  chartNo: '차트번호|차트No|환자등록번호|환자번호|등록번호|동물번호|환자ID|차트|chart number|chart no|patient id|patient no|reg no',
  name: '환자명|동물명|동물이름|환자이름|반려동물명|반려동물이름|환자|수진자명|patient name|pet name|animal name|patient',
  ownerName: '보호자성함|보호자이름|보호자성명|보호자명|보호자|소유자명|소유자|고객명|owner name|owner|client name|client|guardian',
  species: '축종/품종|종/품종|동물종류|동물종|축종|종류|종|species',
  breed: '견종|묘종|품종|breed',
  sex: '성별|sex|gender',
  neuter: '중성화여부|중성화',
  birth: '생년월일|생일|출생일|birth date|date of birth|birth|dob',
  ageText: '나이|연령|age',
  weight: '몸무게|체중|체증|body weight|weight|bw',
};
const lookup = new Map(Object.entries(LABELS).flatMap(([field, names]) =>
  names.split('|').map(n => [n.replaceAll(' ', '').toLowerCase(), field])));
const labelKey = label => lookup.get(label.replace(/\s/g, '').toLowerCase());
const LABEL = new RegExp([...lookup.keys()].sort((a, b) => b.length - a.length)
  .map(n => {
    if (n === '종') return '(?<![가-힣])종(?=\\s|[:=]|고양이|강아지|개(?![가-힣]))';
    if (n === '중성화') return '중\\s*성\\s*화(?=\\s*[:=]|\\s+(?:예|완료|유|O|Y|Yes|1|true|아니오|미완료|무|X|N|No|0|false)(?:\\s|$))';
    if (n === 'dateofbirth') return '\\bdate\\s*of\\s*birth\\b';
    if (/^[a-z]/.test(n)) return '(?<![a-z])' + n.replace(/(name|number|no|id|date|weight|ofbirth)$/, '\\s*$1') + '(?![a-z])';
    return [...n].join('\\s*');
  }).join('|'), 'gi');
const SPECIES = /^(강아지|개|견|고양이|묘|canine|dog|feline|cat)(?=$|[\s,/(·-])/i;
const AGE = /(?:^|[^\d])(\d{1,2})\s*(?:세|살|년|y(?:ears?|rs?)?)(?:\s*(\d{1,2})\s*(?:개월|달|m(?:onths?|os?)?))?/i;
const KG = /(?:^|[^\d.,])(\d{1,3}(?:[.,]\d{1,3})?)\s*k\s*g\b/i;
const clean = s => s.replace(/^[\s:;=\-–—_/|·,.#”"']+|[\s:;=\-–—_/|·,.、”"']+$/g, '').replace(/\s+/g, ' ');
const joinHangul = s => s.replace(/([가-힣])\s+(?=[가-힣])/g, '$1');

function sexCode(s) {
  const sex = s.toUpperCase().replace(/^(MN|FS|SF|CM|MC|NM|FN|NF)\s+.+$/, '$1')
    .replace(/^(중성화\s*[암수]컷?)\s*\([A-Z ]+\)$/, '$1').replace(/[\s./()\-]/g, '');
  if (/^(CM|MC|MN|NM|NEUTEREDMALE|MALE(NEUTERED|CASTRATED)|CASTRATEDMALE|중성화(수컷?|남아)|(수컷?|남아)중성화)$/.test(sex)) return 'MN';
  if (/^(SF|FS|FN|NF|SPAYEDFEMALE|FEMALESPAYED|중성화(암컷?|여아)|(암컷?|여아)중성화)$/.test(sex)) return 'FS';
  if (/^(M|MALE|수컷?|남아|♂)$/.test(sex)) return 'M';
  if (/^(F|FEMALE|암컷?|여아|♀)$/.test(sex)) return 'F';
  return '';
}
function weightKg(value) {
  const n = Number(value.replace(',', '.'));
  return n > 0 && n <= 150 ? String(n) : '';
}
function birthDate(value) {
  const m = value.match(/^((?:19|20)\d{2})\s*[-./년]?\s*(\d\d?)\s*[-./월]?\s*(\d\d?)(?!\d)/);
  if (!m) return '';
  const iso = m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
  const date = new Date(iso);
  return date <= new Date() && date.toISOString().slice(0, 10) === iso ? iso : '';
}
function readAge(value) {
  const m = value.match(AGE);
  if (m && +m[1] < 45) return Number(m[1]) + '세' + (+m[2] ? ' ' + Number(m[2]) + '개월' : '');
  const months = value.match(/^(\d{1,3})\s*(?:개월|달|months?|mo|m)$/i);
  if (months) return Number(months[1]) + '개월';
  return /^\d{1,2}$/.test(value) && +value < 45 ? value + '세' : '';
}

export function parsePatientText(text) {
  const lines = String(text || '').slice(0, 12000).normalize('NFKC').replace(/[\u200b\ufeff]/g, '')
    .split(/[\r\n]+/).map(s => s.trim()).filter(Boolean).slice(0, 50);
  const result = {};
  // 플러스벳 진단 검사 결과의 '동물 등록 번호'는 짧은 원내 번호일 때만 후보로 쓴다.
  // 별도의 차트번호가 있으면 그 값을 우선하고 장문의 동물등록 식별자는 제외한다.
  const header = lines.slice(0, 24).join(' ');
  const clinicNo = /동\s*물\s*명/.test(header) && /축\s*종\s*\/\s*품\s*종/.test(header)
    ? header.match(/동\s*물\s*등\s*록\s*번\s*호\s*[:#]?\s*(\d{1,8})(?=\s|$)/)?.[1] : '';
  let ambiguous = false, neutered = false;
  function put(key, v) {
    if (!v) return;
    if (result[key] && result[key] !== v && ['chartNo', 'name', 'ownerName', 'species'].includes(key)) ambiguous = true;
    if (!result[key]) result[key] = v;
  }
  function read(field, raw) {
    const s = clean(raw).split(/[|;\t]/)[0].trim();
    if (!s || field === 'skip') return;
    if (field === 'chartNo') {
      const id = s.match(/^([A-Z0-9-]{1,20})(?:\s|$)/i)?.[1];
      if (id && /\d/.test(id) && !/^01\d-?\d{3,4}-?\d{4}$/.test(id)) put(field, id);
    } else if (field === 'name' || field === 'ownerName') {
      const id = s.match(/[(\[]\s*(\d{2,10})\s*[)\]]$/);
      const v = joinHangul(s.replace(/^(\S+)\s+(?:[A-Z0-9]{2,4}\s+)?(?:고양이|강아지|개|묘|견|feline|canine|dog|cat)$/i, '$1').replace(/^\d+\s*[.):]?\s*/, '').replace(/[(\[].*$/, '').trim());
      if (field === 'name' && id) put('chartNo', id[1]);
      if (/^[가-힣a-z][가-힣a-z0-9 .'-]{0,24}$/i.test(v) && !/^(정보|이름|성함|성명|번호|없음)$/.test(v)) put(field, v);
    } else if (field === 'species' || field === 'breed') {
      const tag = s.match(SPECIES)?.[1];
      if (tag) put('species', /^(고양이|묘|feline|cat)$/i.test(tag) ? 'cat' : 'dog');
      const breed = clean(s.slice(tag?.length || 0).replace(/[()]/g, '')).replace(/숫헤어/g, '숏헤어');
      if (breed && (tag || field === 'breed') && /^[가-힣a-z .&'-]{1,40}$/i.test(breed)) put('breed', breed);
    } else if (field === 'sex') put(field, sexCode(s));
    else if (field === 'neuter') neutered = /^(예|완료|유|O|Y|Yes|1|true)$/i.test(s);
    else if (field === 'ageText') put(field, readAge(s));
    else if (field === 'birth') put(field, birthDate(s));
    else if (field === 'weight') {
      const num = s.match(/^(?:\(kg\)\s*:?\s*)?(\d{1,3}(?:[.,]\d{1,3})?)\s*(?:kg)?$/i);
      if (num) put(field, weightKg(num[1]));
    }
  }
  // 표를 복사한 경우에는 첫 행의 열 이름으로 단일 환자의 행을 매핑한다.
  const columns = (lines[0] || '').split('\t').map(labelKey);
  if (columns.includes('name') && columns.filter(Boolean).length >= 2 && columns.every(Boolean)) {
    if (lines.length !== 2) return {};
    const row = lines[1].split('\t');
    if (row.length !== columns.length) return {};
    columns.forEach((key, i) => read(key, row[i]));
    lines.length = 0;
  }
  for (const [index, line] of lines.entries()) {
    const marks = [...line.matchAll(LABEL)];
    const next = lines[index + 1] || '';
    marks.forEach((mark, i) => {
      const key = labelKey(mark[0]);
      const value = clean(line.slice(mark.index + mark[0].length, marks[i + 1]?.index));
      if (value) read(key, value);
      else if (marks.length === 1 && next.length < 60 && !next.match(LABEL)) read(key, next);
    });
    // 무라벨 한 줄 형식은 종과 성별 등 환자 머리말임이 분명할 때만 사용한다.
    if (!marks.length || (marks.length === 1 && labelKey(marks[0][0]) === 'name')) {
      const body = marks.length ? line.slice(marks[0].index + marks[0][0].length) : line;
      const parts = body.split(/[/|·\t]/).map(clean).filter(Boolean);
      const i = parts.findIndex(p => SPECIES.test(p));
      const hasId = /\(\d{2,10}\)$/.test(parts[0]) && AGE.test(body) && KG.test(body);
      if ((i >= 0 || hasId) && parts.length >= 4 && parts.some(sexCode)) {
        if (i === 1 || hasId) read('name', parts[0]);
        if (i >= 0) read('species', parts[i]);
        const breed = parts[Math.max(i, 0) + 1];
        if (breed && !sexCode(breed)) read('breed', breed);
        put('sex', parts.map(sexCode).find(Boolean));
        if (AGE.test(line)) put('ageText', readAge(line));
      }
    }
    // 일부 작은 표에서는 종 또는 체중 값만 읽힌다.
    const species = line.match(/(?:^|[\s|,])(고양이|강아지|feline|canine|dog|cat)(?=$|[\s|,/])/i);
    if (species && (marks.length || result.name || line === species[1])) read('species', species[1]);
    const kg = line.match(KG);
    if (kg && (marks.length || result.name)) put('weight', weightKg(kg[1]));
    // '나이' 라벨이 깨진 경우에도 단위가 명확한 나이는 읽는다.
    if (result.name && !result.ageText) {
      const age = line.match(/(?:^|\s)\d{1,2}\s*(?:세|살|Y)\s*\d{1,2}\s*(?:개월|M)(?![a-z])/i);
      if (age) put('ageText', readAge(age[0]));
    }
  }
  if (ambiguous) return {};
  if (clinicNo && !result.chartNo) result.chartNo = clinicNo;
  if (neutered && ['M', 'F'].includes(result.sex)) result.sex = result.sex === 'M' ? 'MN' : 'FS';
  if (!result.species && result.breed) {
    const b = result.breed.replace(/\s/g, '');
    if (/코리안숏|코숏|러시안블루|페르시안|스코티시폴드|샴|벵갈|먼치킨|메인쿤|숏헤어|랙돌|아비시니안|shorthair|persian|siamese|ragdoll|russianblue/i.test(b)) result.species = 'cat';
    else if (/푸들|말티즈|비숑|시츄|요크셔|포메라니안|리트리버|테리어|진돗개|치와와|웰시코기|닥스훈트|슈나우저|poodle|maltese|retriever|chihuahua|shihtzu|terrier|pomeranian/i.test(b)) result.species = 'dog';
  }
  return result;
}

// 작은 UI 글자를 확대하고 대비를 높이되 한글 획은 이진화하지 않는다.
async function prepare(file, maxScale = 4) {
  if (!/^image\/(png|jpe?g|webp|bmp|gif)$/i.test(file.type) || file.size > 16 * 1024 * 1024) throw new Error('image');
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const { width, height } = bitmap;
  const scale = Math.min(maxScale, 3200 / Math.max(width, height), Math.sqrt(5200000 / (width * height)));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  try {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally { bitmap.close(); }
  const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const p = frame.data;
  let min = 255, max = 0, total = 0;
  for (let i = 0; i < p.length; i += 4) {
    p[i] = .299 * p[i] + .587 * p[i + 1] + .114 * p[i + 2];
    min = Math.min(min, p[i]); max = Math.max(max, p[i]); total += p[i];
  }
  const invert = total * 4 / p.length < (min + max) / 2;
  const k = 255 / Math.max(1, max - min);
  for (let i = 0; i < p.length; i += 4) {
    p[i] = p[i + 1] = p[i + 2] = (invert ? max - p[i] : p[i] - min) * k;
  }
  ctx.putImageData(frame, 0, 0);
  return canvas;
}

// 한국어 본문에서 소수점 또는 kg가 빠진 경우 해당 단어의 원본 픽셀만 다시 읽는다.
// 여러 체중이 보이거나 이미 읽은 값과 다르면 직접 대조하도록 비운다.
async function checkWeight(job, blocks, values) {
  if (!Object.keys(values).length) return;
  const candidates = [];
  for (const block of blocks || []) for (const para of block.paragraphs) for (const line of para.lines) {
    const words = line.words;
    words.forEach((word, i) => {
      const prev = words.slice(Math.max(0, i - 3), i).map(w => w.text).join('');
      if (/^\D{0,2}\d{1,4}([.,]\d+)?kg$/i.test(word.text) ||
          (/(체[중증]|몸무게|weight|bw)[:=]?$/i.test(prev) && /\d/.test(word.text))) candidates.push(word);
    });
  }
  if (candidates.length > 1) { delete values.weight; return; }
  if (!candidates.length || values.weight?.includes('.')) return;
  const word = candidates[0];
  const { x0, x1, y0, y1 } = word.bbox;
  const w = x1 - x0 + 6, h = y1 - y0 + 6;
  const crop = document.createElement('canvas');
  crop.width = w + 42;
  crop.height = h + 42;
  const ctx = crop.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, crop.width, crop.height);
  ctx.drawImage(job.canvas, x0 - 3, y0 - 3, w, h, 21, 21, w, h);
  try {
    await job.worker.reinitialize('eng', 1);
    if (!job.worker) return;
    await job.worker.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789.,kgKG' });
    if (!job.worker) return;
    const text = (await job.worker.recognize(crop)).data.text.trim();
    const match = text.match(/^(\d{1,3}[.,]\d{1,3})\s*kg$/i);
    if (!match || !word.text.replace(/\D/g, '').startsWith(match[1].replace(/\D/g, ''))) return;
    const kg = weightKg(match[1]);
    if (kg && !values.weight) values.weight = kg;
    else if (kg && values.weight !== kg) delete values.weight;
  } finally {
    crop.width = crop.height = 0;
  }
}

function reviewField([key, label, type]) {
  const attrs = 'id="capture-' + key + '" data-capture="' + key + '" autocomplete="off"';
  const control = typeof type === 'object'
    ? '<select ' + attrs + '><option value="">선택</option>' + Object.entries(type)
      .map(([v, text]) => '<option value="' + v + '">' + text + '</option>').join('') + '</select>'
    : '<input ' + attrs + ' type="' + (type || 'text') + '" ' +
      (key === 'weight' ? 'inputmode="decimal" min="0.001" max="150" step="0.001"' : '') + '>';
  return '<div class="field"><label for="capture-' + key + '">' + label + '</label>' + control + '</div>';
}

export function initPatientCapture({ onApply, getPatient, toast, loadTesseract, onShow }) {
  const root = document.getElementById('patientCapture');
  const $ = sel => root.querySelector(sel);
  root.innerHTML = `
    <div class="capture-drop">
      <svg class="capture-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/><circle cx="12" cy="9" r="2.5"/><path d="M7 17a5.5 5.5 0 0 1 10 0"/>
      </svg>
      <div class="capture-desc"><strong>플러스벳 환자 정보</strong><small>캡처 후 <kbd>Ctrl+V</kbd> 또는 여기로 끌어 놓기</small></div>
      <div class="capture-actions">
        <input type="file" hidden id="captureFile" accept="image/png,image/jpeg,image/webp,image/bmp,image/gif">
        <button type="button" class="abtn sm" id="captureChoose">이미지 선택</button>
        <button type="button" class="abtn sm" id="captureTextBtn" aria-expanded="false" aria-controls="captureTextBox">텍스트 입력</button>
      </div>
    </div>
    <div class="capture-status" role="status" aria-live="polite" hidden></div>
    <button type="button" class="abtn sm" id="captureStop" hidden>인식 취소</button>
    <div class="capture-text" id="captureTextBox" hidden>
      <div class="field"><label for="captureText">플러스벳에서 복사한 환자 정보</label>
        <textarea id="captureText" placeholder="환자명, 품종, 성별, 체중 등 항목명과 값을 함께 붙여넣으세요." rows="3" maxlength="12000" spellcheck="false" autocomplete="off"></textarea>
      </div>
      <div class="capture-actions"><button type="button" class="abtn sm" id="captureTextCancel">취소</button>
        <button type="button" class="abtn sm primary" id="captureParse">정보 읽기</button></div>
    </div>
    <div class="capture-review" hidden>
      <div class="capture-original" hidden><img alt="대조용 플러스벳 원본"></div>
      <div class="grid g3">${FIELDS.map(reviewField).join('')}</div>
      <p class="hint">환자명과 체중의 소수점을 확인해 주세요. 빈칸은 기존 값을 유지하며 캡처 원본은 저장하지 않습니다.</p>
      <div class="capture-actions"><button type="button" class="abtn sm" id="captureCancel">취소</button>
        <button type="button" class="abtn sm primary" id="captureApply">환자 정보 적용</button></div>
    </div>`;
  const drop = $('.capture-drop'), file = $('#captureFile'), status = $('.capture-status');
  const textBox = $('.capture-text'), text = $('#captureText'), review = $('.capture-review');
  const inputs = [...root.querySelectorAll('[data-capture]')];
  const original = $('.capture-original img');
  let active;
  function say(message = '', tone = '') {
    status.hidden = !message;
    status.textContent = message;
    status.dataset.tone = tone;
  }
  function stop(job) {
    if (!job) return;
    clearTimeout(job.timer);
    if (job.worker) {
      Promise.resolve(job.worker.terminate()).catch(() => {});
      job.worker = null;
    }
    if (job.canvas) {
      job.canvas.width = job.canvas.height = 0;
      job.canvas = null;
    }
  }
  function reset() {
    stop(active);
    active = null;
    if (original.hasAttribute('src')) URL.revokeObjectURL(original.src);
    original.removeAttribute('src');
    original.parentNode.hidden = true;
    say();
    file.value = text.value = '';
    inputs.forEach(el => { el.value = ''; });
    $('#captureStop').hidden = textBox.hidden = review.hidden = true;
    $('#captureTextBtn').setAttribute('aria-expanded', 'false');
    drop.classList.remove('is-over');
  }
  function start() {
    reset();
    onShow?.();
    const patient = getPatient();
    active = { patient, before: JSON.stringify(patient) };
    return active;
  }
  function current(job) {
    if (!job || job !== active) return false;
    if (job.patient === getPatient() && job.before === JSON.stringify(getPatient())) return true;
    reset();
    toast('환자 정보가 바뀌어 인식 결과를 취소했습니다. 다시 넣어 주세요.');
    return false;
  }
  function showResult(job, values, image) {
    if (!current(job)) return;
    stop(job);
    $('#captureStop').hidden = true;
    const count = Object.keys(values).length;
    if (!count) {
      say('환자 한 명의 정보만 보이도록 항목명과 값을 함께 캡처하거나 텍스트로 입력해 주세요.', 'warn');
      return;
    }
    textBox.hidden = true;
    text.value = '';
    $('#captureTextBtn').setAttribute('aria-expanded', 'false');
    inputs.forEach(el => { el.value = values[el.dataset.capture] || ''; });
    if (image) {
      original.src = URL.createObjectURL(image);
      original.parentNode.hidden = false;
    }
    review.hidden = false;
    const differs = ['name', 'chartNo', 'ownerName'].some(key => values[key] && job.patient[key] && job.patient[key] !== values[key]);
    if (differs) say('작성 중인 환자와 정보가 다릅니다. 차트번호와 환자명을 확인해 주세요.', 'warn');
    else say(count + '개 항목을 읽었습니다. 내용을 확인하고 적용해 주세요.', 'ok');
  }
  async function readImage(image) {
    const job = start();
    say('이 기기에서 환자 정보를 읽는 중입니다. 처음에는 조금 더 걸립니다.', 'busy');
    function failed() {
      if (!current(job)) return;
      reset();
      say('이미지를 읽지 못했습니다. PNG·JPG 캡처(16MB 이하)로 다시 시도하거나 텍스트로 입력해 주세요.', 'warn');
    }
    $('#captureStop').hidden = false;
    job.timer = setTimeout(() => {
      if (!current(job)) return;
      reset();
      say('인식 시간이 길어져 중단했습니다. 환자 정보만 작게 캡처해 주세요.', 'warn');
    }, 75000);
    try {
      const canvas = await prepare(image);
      if (!current(job)) return;
      job.canvas = canvas;
      const engine = await loadTesseract();
      if (!current(job)) return;
      job.worker = await engine.createWorker('kor+eng', 1, {
        workerPath: VENDOR + 'worker.min.js', corePath: VENDOR, langPath: VENDOR,
        errorHandler: failed,
        logger(msg) {
          if (msg.status === 'recognizing text' && job === active) say('환자 정보 읽는 중 · ' + Math.round(msg.progress * 100) + '%', 'busy');
        },
      });
      if (!current(job)) { stop(job); return; }
      await job.worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      if (!current(job)) return;
      const result = await job.worker.recognize(canvas, {}, { blocks: true });
      if (!current(job)) return;
      const values = parsePatientText(result.data.text);
      // 확대율에 따라 작은 한글 획이 사라질 수 있다. 표의 빈칸만 한 번 더 확인한다.
      if (Object.keys(values).length && (!values.name || !values.sex || !values.species ||
          (!values.breed && /품종|축종|breed/i.test(result.data.text)))) {
        const retry = await prepare(image, 3);
        if (!current(job)) return;
        if (retry.width === canvas.width) await job.worker.setParameters({ tessedit_pageseg_mode: '11' });
        if (!current(job)) return;
        const other = parsePatientText((await job.worker.recognize(retry)).data.text);
        retry.width = retry.height = 0;
        const consistent = ['name', 'chartNo', 'ownerName', 'species'].every(k => !values[k] || !other[k] || other[k] === values[k]);
        if (consistent) {
          for (const k of ['name', 'species', 'breed', 'sex', 'ageText', 'birth']) {
            if (!values[k] && other[k]) values[k] = other[k];
          }
        }
      }
      if (!current(job)) return;
      await checkWeight(job, result.data.blocks, values);
      showResult(job, values, image);
    } catch { failed(); }
  }
  function paste(event) {
    if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
    const data = event.clipboardData;
    const image = Array.from(data?.files || []).find(f => f.type.startsWith('image/'))
      || Array.from(data?.items || []).find(i => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile();
    if (!image) return;
    event.preventDefault();
    readImage(image);
  }
  document.addEventListener('paste', paste);
  const frame = document.getElementById('preview');
  const listenInPreview = () => frame?.contentDocument?.addEventListener('paste', paste);
  frame?.addEventListener('load', listenInPreview);
  listenInPreview();
  $('#captureChoose').onclick = () => file.click();
  file.onchange = () => { if (file.files[0]) readImage(file.files[0]); };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('is-over'); };
  drop.ondragleave = () => drop.classList.remove('is-over');
  drop.ondrop = e => {
    e.preventDefault();
    drop.classList.remove('is-over');
    if (e.dataTransfer.files[0]) readImage(e.dataTransfer.files[0]);
  };
  $('#captureTextBtn').onclick = () => {
    if (!textBox.hidden) { reset(); return; }
    start();
    textBox.hidden = false;
    $('#captureTextBtn').setAttribute('aria-expanded', 'true');
    text.focus();
  };
  $('#captureParse').onclick = () => showResult(active, parsePatientText(text.value));
  $('#captureCancel').onclick = $('#captureStop').onclick = $('#captureTextCancel').onclick = reset;
  $('#captureApply').onclick = () => {
    if (!current(active)) return;
    const patch = {};
    for (const el of inputs) {
      if (!el.reportValidity()) return;
      if (el.value.trim()) patch[el.dataset.capture] = el.value.trim();
    }
    if (!Object.keys(patch).length) { say('적용할 값이 없습니다.', 'warn'); return; }
    if (onApply(patch)) reset();
  };
  return reset;
}
