// 플러스벳 환자 정보 캡처. 원본이나 OCR 전문은 보고서·임시저장·웹 요청에 넣지 않는다.
import { ageFromBirth } from './core.js?v=20261228-4';
const VENDOR = new URL('../../vendor/checkup/', import.meta.url).href;
const FIELDS = [
  ['name', '환자명'], ['chartNo', '차트번호'], ['ownerName', '보호자'],
  ['species', '종', { dog: '강아지', cat: '고양이' }], ['breed', '품종'],
  ['sex', '성별', { M: '수컷', MN: '중성화 수컷', F: '암컷', FS: '중성화 암컷' }],
  ['ageText', '나이'], ['weight', '체중 (kg)', 'number'],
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
  weight: '체중/체표면적|체중(kg)|몸무게|체중|체증|body weight|weight|bw',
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
    return [...n].map(c => '()'.includes(c) ? '\\' + c : c).join('\\s*');
  }).join('|'), 'gi');
const SPECIES = /^(강아지|개|견|고양이|묘|canine|dog|feline|cat)(?=$|[\s,/(·-])/i;
const AGE = /(?:^|[^\d])(\d{1,2})\s*(?:세|살|년|y(?:ears?|rs?)?)(?:\s*(\d{1,2})\s*(?:개월|달|m(?:onths?|os?)?))?/i;
const KG = /(?<![\d.,+−-])(\d{1,3}(?:[.,]\d{1,3})?)\s*k\s*g(?![a-z0-9])/i;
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

// 한국어 OCR이 kg를 '18' 등으로 오독하면 숫자를 추정하지 않고 해당 영역을 다시 읽는다.
// 단위가 없는 체중/체표면적 쌍에서는 체표면적 앞의 숫자만 후보로 삼는다.
function weightText(raw) {
  return String(raw || '').normalize('NFKC')
    .replace(/(\d)\s*([.,])\s*(?=\d)/g, '$1$2')
    .replace(/체\s*[중증층]\s*[/|]?\s*[체세]\s*표\s*면\s*적/g, '체중/체표면적');
}
function readWeight(raw) {
  const text = weightText(raw);
  const units = [...text.matchAll(new RegExp(KG, 'gi'))];
  if (units.length) return units.length === 1 ? weightKg(units[0][1]) : '';
  const pair = text.match(/체중\/체표면적[\s:=_]*(\d{1,3}(?:[.,]\d{1,3})?)\s*(?:\(|\/|\[)\s*\d[.,]\d/i);
  return pair ? weightKg(pair[1]) : '';
}
function multipleWeights(raw) {
  return weightText(raw).match(new RegExp(KG, 'gi'))?.length > 1;
}
function reconcileWeight(a, b) {
  if (!a || !b || a === b) return a || b;
  // 소수점만 누락된 판독이 있으면 소수점이 선명한 결과를 쓴다.
  if (a.includes('.') && a.replace('.', '') === b) return a;
  if (b.includes('.') && b.replace('.', '') === a) return b;
  return '';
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

// 플러스벳의 한 줄 진료 화면에는 보호자(고객번호), 전화번호, 환자(차트번호)가 차례로 나온다.
// 환자 이름과 번호가 함께 보일 때만 번호를 가져오고, 전화번호나 체표면적은 보관하지 않는다.
function readChip(str) {
  const match = String(str).normalize('NFKC').trim()
    .match(/([가-힣a-zA-Z][가-힣a-zA-Z0-9.'-]{0,22})\s*[(\[]\s*(\d{1,10})\s*[)\]]/);
  return match ? { name: match[1], chartNo: match[2] } : null;
}

function barDetails(source) {
  const s = String(source || '').normalize('NFKC').replace(/\s+/g, '');
  const values = {};
  const breed = s.match(/(고양이|강아지|개|견|묘|dog|cat|canine|feline)[/|](.{1,32}?)(?=성별|성명|[|,]|(?:CM|MN|FS|SF|NM|MC|NF|FN)나이|$)/i);
  if (breed) {
    values.species = /^(고양이|묘|cat|feline)$/i.test(breed[1]) ? 'cat' : 'dog';
    if (/^[가-힣a-z.&'\-]+$/i.test(breed[2]) && !/나이|체중|개월|성별/.test(breed[2])) values.breed = clean(breed[2]).replace(/숫헤어/g, '숏헤어');
  }
  const code = s.match(/(?:성별|성명|sex)[:=]?(CM|MN|FS|SF|NM|MC|NF|FN|M|F|중성화[암수]컷?|[암수]컷)/i)
    || s.match(/(CM|MN|FS|SF|NM|MC|NF|FN)(?=나이|연령|\d{1,2}세)/i);
  if (code && sexCode(code[1])) values.sex = sexCode(code[1]);
  const age = s.match(/(\d{1,2}(?:세|살|년)(?:\d{1,2}개월)?|\d{1,2}개월)/);
  if (age && readAge(age[1])) values.ageText = readAge(age[1]);
  // 수치 뒤의 괄호는 체표면적이다.
  const kilos = readWeight(source);
  if (kilos) values.weight = kilos;
  return values;
}

function parsePlusVetBar(source) {
  const text = String(source).replace(/[\t\n]/g, ' ');
  const header = text.match(/종\s*\/\s*품\s*종|(?:개|견|묘|강아지|고양이|dog|cat)\s*\//i);
  if (!header || !/체\s*표\s*면\s*적|접\s*수|k\s*g\s*\(/i.test(text)) return null;
  const prefix = text.slice(0, header.index);
  const parts = prefix.split(/01[016789][ -]?\d{3,4}[ -]?\d{4}/);
  const chips = [...prefix.matchAll(/[가-힣a-zA-Z][가-힣a-zA-Z0-9.'-]{0,22}\s*[(\[]\s*\d{1,10}\s*[)\]]/g)].map(m => readChip(m[0]));
  if (parts.length > 2 || chips.length > 2 || (text.match(/체\s*표\s*면\s*적/g) || []).length > 1) return {};
  const values = barDetails(text.slice(header.index));
  const pet = parts.length === 2 ? readChip(parts[1]) : chips.length === 2 ? chips[1] : null;
  const owner = parts.length === 2 ? readChip(parts[0]) : chips.length === 2 ? chips[0] : null;
  if (pet) Object.assign(values, pet);
  if (owner) values.ownerName = owner.name;
  return values;
}

export function parsePatientText(text) {
  const lines = String(text || '').slice(0, 12000).normalize('NFKC').replace(/[\u200b\ufeff]/g, '')
    .split(/[\r\n]+/).map(s => s.trim()).filter(Boolean).slice(0, 50);
  const result = {};
  // 플러스벳 진단 검사 결과의 '동물 등록 번호'는 짧은 원내 번호일 때만 후보로 쓴다.
  // 별도의 차트번호가 있으면 그 값을 우선하고 장문의 동물등록 식별자는 제외한다.
  const header = lines.slice(0, 24).join(' ');
  const bar = parsePlusVetBar(header);
  if (bar) return bar;
  const clinicNo = /동\s*물\s*명/.test(header) && /축\s*종\s*\/\s*품\s*종/.test(header)
    ? header.match(/동\s*물\s*등\s*록\s*번\s*호\s*[:#]?\s*(\d{1,8})(?=\s|$)/)?.[1] : '';
  let ambiguous = false, conflictingWeight = false, neutered = false;
  function put(key, v) {
    if (!v) return;
    if (result[key] && result[key] !== v && ['chartNo', 'name', 'ownerName', 'species'].includes(key)) ambiguous = true;
    if (key === 'weight' && result.weight && result.weight !== v) conflictingWeight = true;
    if (!result[key]) result[key] = v;
  }
  function read(field, raw, paired = false) {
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
      const text = weightText(raw).replace(/^[\s:=_]+/, '').trim();
      const num = !paired && text.match(/^(?:\(kg\)\s*:?\s*)?(\d{1,3}(?:[.,]\d{1,3})?)\s*(?:k\s*g)?$/i);
      put(field, num ? weightKg(num[1]) : readWeight((paired ? '체중/체표면적 ' : '') + text));
    }
  }
  // 표를 복사한 경우에는 첫 행의 열 이름으로 단일 환자의 행을 매핑한다.
  const headers = (lines[0] || '').split('\t');
  const columns = headers.map(labelKey);
  if (columns.includes('name') && columns.filter(Boolean).length >= 2 && columns.every(Boolean)) {
    if (lines.length !== 2) return {};
    const row = lines[1].split('\t');
    if (row.length !== columns.length) return {};
    columns.forEach((key, i) => read(key, row[i], headers[i].includes('/')));
    lines.length = 0;
  }
  for (const [index, line] of lines.entries()) {
    const marks = [...line.matchAll(LABEL)];
    const next = lines[index + 1] || '';
    marks.forEach((mark, i) => {
      const key = labelKey(mark[0]);
      const raw = line.slice(mark.index + mark[0].length, marks[i + 1]?.index);
      const paired = mark[0].includes('/');
      if (clean(raw)) read(key, raw, paired);
      else if (marks.length === 1 && next.length < 60 && !next.match(LABEL)) read(key, next, paired);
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
    if (marks.length || result.name) {
      if (multipleWeights(line)) conflictingWeight = true;
      else put('weight', readWeight(line));
    }
    // '나이' 라벨이 깨진 경우에도 단위가 명확한 나이는 읽는다.
    if (result.name && !result.ageText) {
      const age = line.match(/(?:^|\s)\d{1,2}\s*(?:세|살|Y)\s*\d{1,2}\s*(?:개월|M)(?![a-z])/i);
      if (age) put('ageText', readAge(age[0]));
    }
  }
  if (ambiguous) return {};
  if (conflictingWeight) delete result.weight;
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
      const prev = weightText(words.slice(Math.max(0, i - 12), i).map(w => w.text).join(''));
      if (KG.test(word.text) ||
          (/(체[중증](?:\/체표면적)?|몸무게|weight|bw)[:=_]*$/i.test(prev) && /^[_:=]*\d/.test(word.text))) {
        const unit = words[i + 1];
        const end = unit && /^kg/i.test(unit.text) ? unit : word;
        candidates.push({ ...word.bbox, x1: end.bbox.x1, y0: Math.min(word.bbox.y0, end.bbox.y0), y1: Math.max(word.bbox.y1, end.bbox.y1) });
      }
    });
  }
  if (candidates.length > 1) { delete values.weight; return; }
  if (!candidates.length || values.weight?.includes('.')) return;
  const { x0, x1, y0, y1 } = candidates[0];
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
    await job.worker.setParameters({ tessedit_pageseg_mode: '7' });
    if (!job.worker) return;
    const text = (await job.worker.recognize(crop)).data.text.trim();
    const kg = reconcileWeight(values.weight, readWeight(text));
    if (kg) values.weight = kg;
    else delete values.weight;
  } finally {
    crop.width = crop.height = 0;
  }
}

// 화면 배율·좌우 여백과 이름 길이가 달라져도 글자가 모이는 행과 열로 영역을 구분한다.
function bands(histogram, gap, minWidth = 1) {
  const groups = [];
  histogram.forEach((count, x) => {
    if (!count) return;
    const last = groups.at(-1);
    if (last && x - last.end <= gap) last.end = x + 1;
    else groups.push({ start: x, end: x + 1 });
  });
  return groups.filter(group => group.end - group.start >= minWidth);
}

function locateBar(canvas) {
  const { width: w, height: h } = canvas;
  if (w < 260 || w / h < 3.5) return null;
  const pixels = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  const neutral = i => {
    const r = pixels[i], g = pixels[i+1], b = pixels[i+2];
    return .3*r + .59*g + .11*b < 194 && Math.max(r,g,b) - Math.min(r,g,b) < 60;
  };
  const density = new Uint32Array(h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (neutral((y*w+x)*4)) density[y]++;
    if (density[y] > w * .68) density[y] = 0;
  }
  const peak = Math.max(...density);
  if (peak < w * .06) return null;
  const lines = bands(density.map(v => v >= peak * .16 ? 1 : 0), 1, 6);
  if (lines.length !== 1) return null;
  const line = lines[0], size = line.end - line.start;
  const ink = new Uint32Array(w), blue = new Uint32Array(w);
  for (let y = line.start; y < line.end; y++) for (let x = 0; x < w; x++) {
    const i = 4*(y*w+x);
    if (neutral(i)) ink[x]++;
    if (pixels[i+2] - pixels[i] > 70 && pixels[i+2] - pixels[i+1] > 25 && pixels[i] < 150) blue[x]++;
  }
  const marks = bands(blue, .5*size, 2.5*size);
  // 파란색 통화 링크와 접수 버튼 사이의 선택 칸이 환자이다.
  // 숫자 몇 획이 진한 전화번호와 배경 전체가 채워진 접수 버튼을 구분한다.
  const submit = marks.find(b => {
    const width = b.end - b.start;
    const coverage = blue.slice(b.start,b.end).reduce((sum,v) => sum+v, 0) / (width*size);
    return coverage >= .64 && width < 8*size && b.end < w * .77;
  });
  if (!submit) return null;
  const phone = marks.filter(b => b.end < submit.start).at(-1);
  const fields = bands(ink, Math.round(size * .53), size * 1.8);
  const widest = list => list.sort((a,b) => (b.end-b.start) - (a.end-a.start))[0];
  const candidates = fields.filter(b => b.end < submit.start && b.start >= (phone?.end || 0));
  const pet = candidates.at(-1);
  if (!pet || submit.start - pet.end > 4*size) return null;
  const owner = phone && widest(fields.filter(b => b.end < phone.start));
  const info = bands(ink, Math.round(size * 1.04), size * 2.2).filter(b => b.start > submit.end);
  if (info.length < 2) return null;
  // 밝은 회색 라벨을 빼고 우측의 실제 값만 한 번 더 읽을 수 있도록 위치를 잡는다.
  const valueInk = new Uint32Array(w);
  for (let y = line.start; y < line.end; y++) for (let x = submit.end; x < w; x++) {
    const i = 4*(y*w+x);
    if (neutral(i) && pixels[i+1] < 120) valueInk[x]++;
  }
  const values = bands(valueInk, Math.round(size*.43), size*.68);
  const focus = info.map(field => widest(values.filter(v => v.start >= field.start && v.end <= field.end)));
  return { pet, owner, info, focus, size, line };
}

async function readBar(job, image, valid) {
  if (job.canvas.width / job.canvas.height < 3.5) return null;
  const bitmap = await createImageBitmap(image);
  const raw = document.createElement('canvas');
  raw.width = Math.min(4000, bitmap.width);
  raw.height = Math.max(1, Math.round(bitmap.height * raw.width / bitmap.width));
  const ctx = raw.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0,0,raw.width,raw.height);
  ctx.drawImage(bitmap,0,0,raw.width,raw.height);
  bitmap.close();
  try {
    const layout = locateBar(raw);
    if (!layout || !valid()) return null;
    const { pet, owner, info, focus, size, line } = layout;
    await job.worker.setParameters({ tessedit_pageseg_mode:'7', preserve_interword_spaces:'1' });
    const read = async (box, target = 72) => {
      if (!valid() || !box) return '';
      const margin = Math.max(1, Math.round(.28 * size));
      const x = Math.max(0,box.start-margin), y = Math.max(0,line.start-Math.round(.5*size));
      const w = Math.min(raw.width,box.end+margin)-x;
      const h = Math.min(raw.height,line.end+Math.round(.5*size))-y;
      const scale = Math.min(8, Math.round(target/size) || 1, 3200/w);
      const crop = document.createElement('canvas');
      crop.width = Math.round(w*scale)+40;
      crop.height = Math.round(h*scale)+40;
      const t = crop.getContext('2d');
      t.fillStyle = '#fff'; t.fillRect(0,0,crop.width,crop.height);
      t.imageSmoothingQuality = 'high';
      t.drawImage(raw,x,y,w,h,20,20,crop.width-40,crop.height-40);
      try { return (await job.worker.recognize(crop)).data.text.trim(); }
      finally { crop.width = crop.height = 0; }
    };
    const whole = { start:info[0].start, end:info.at(-1).end };
    const header = await read(whole);
    const detail = barDetails(header);
    const petInfo = readChip(joinHangul(await read(pet)));
    const ownerInfo = readChip(joinHangul(await read(owner)));
    if (!petInfo && Object.keys(detail).length < 2) return null;
    if (info.length === 4) {
      for (const [i,key] of ['species','sex','ageText'].entries()) {
        if (detail[key] && (key !== 'species' || detail.breed)) continue;
        const rawField = await read(info[i], 60);
        const single = barDetails(rawField);
        if (key === 'sex' && !single.sex) {
          const token = rawField.trim().match(/(?:^|[^a-z])(CM|MN|FS|SF|NM|MC|NF|FN|M|F)$/i);
          single.sex = token ? sexCode(token[1]) : sexCode(await read(focus[i]));
        }
        const value = single[key];
        if (value) {
          detail[key] = value;
          if (key === 'species' && single.breed) detail.breed = single.breed;
        }
      }
    }
    // 플러스벳 배율에 따라 라벨과 값이 별도 영역으로 갈린다. 네 칸으로
    // 분리되지 않아도 마지막 칸을 재검사하되 무단위 숫자만으로는 채우지 않는다.
    if (!multipleWeights(header) && valid()) {
      const last = info.at(-1);
      let kilos = readWeight(await read(last, 60));
      if (!kilos && !detail.weight?.includes('.') && valid()) {
        await job.worker.reinitialize('eng', 1);
        if (!valid()) return null;
        await job.worker.setParameters({ tessedit_pageseg_mode:'7' });
        kilos = readWeight(await read(last, 52));
      }
      const weight = reconcileWeight(detail.weight, kilos);
      if (weight) detail.weight = weight;
      else delete detail.weight;
    }
    if (petInfo) Object.assign(detail, petInfo);
    if (ownerInfo) detail.ownerName = ownerInfo.name;
    return detail;
  } finally { raw.width = raw.height = 0; }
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

// 클립보드의 플러스벳 캡처와 보호자에게 보낼 초음파 사진은 별도 경로로 처리한다.
// 밝고 긴 환자 정보 띠가 사진 칸에 붙여넣어져도 보고서 사진에는 넣지 않는다.
async function pasteKind(file) {
  const bitmap = await createImageBitmap(file);
  const c = document.createElement('canvas');
  const ratio = bitmap.width / bitmap.height;
  c.width = 128;
  c.height = Math.min(150, Math.max(12, Math.round(128/ratio)));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0,0,c.width,c.height);
  ctx.drawImage(bitmap,0,0,c.width,c.height);
  bitmap.close();
  const p = ctx.getImageData(0,0,c.width,c.height).data;
  let dark = 0, light = 0;
  for (let i = 0; i < p.length; i+=4) {
    const l = .3*p[i]+.59*p[i+1]+.11*p[i+2];
    if (l < 69) dark++;
    if (l > 205) light++;
  }
  const total = p.length / 4;
  if (ratio > 3.5 && light > .42*total) return 'patient';
  if (ratio < 3.5 && dark > .48*total && light < .22*total) return 'echo';
  if (light > .85*total && dark < .08*total) return 'patient';
  return 'review';
}

function askPasteKind(file) {
  const picker = document.createElement('dialog');
  picker.className = 'paste-picker';
  picker.setAttribute('aria-label','붙여넣을 위치 선택');
  picker.innerHTML = `<form method="dialog">
    <h2>어떤 사진인가요?</h2>
    <img alt="붙여넣을 사진 확인">
    <p class="hint">심초음파 사진은 보호자용 보고서에 표시됩니다. 환자 정보 화면은 플러스벳으로 선택하세요.</p>
    <div class="capture-actions">
      <button class="abtn sm" value="cancel" autofocus>취소</button>
      <button class="abtn sm" value="patient">플러스벳 환자 정보</button>
      <button class="abtn sm primary" value="echo">심초음파 사진</button>
    </div></form>`;
  const url = URL.createObjectURL(file);
  picker.querySelector('img').src = url;
  document.body.appendChild(picker);
  return new Promise(resolve => {
    picker.addEventListener('close', () => {
      URL.revokeObjectURL(url);
      picker.remove();
      resolve(picker.returnValue);
    }, { once:true });
    picker.showModal();
  });
}

export function initPatientCapture({ onApply, getPatient, getTarget, onEchoPaste, toast, loadTesseract, onShow }) {
  const root = document.getElementById('patientCapture');
  const $ = sel => root.querySelector(sel);
  root.innerHTML = `
    <div class="capture-drop">
      <svg class="capture-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/><circle cx="12" cy="9" r="2.5"/><path d="M7 17a5.5 5.5 0 0 1 10 0"/>
      </svg>
      <div class="capture-desc"><strong>플러스벳 환자 정보</strong><small><span class="desk-hint">플러스벳 상단 바를 캡처해 <kbd>Ctrl+V</kbd></span><span class="touch-hint">플러스벳 상단 바를 캡처해 <b>이미지 선택</b></span></small></div>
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
      <p class="hint">차트번호와 환자명, 체중을 확인해 주세요. 체중은 최근 검사 회차에 입력됩니다. 캡처 원본은 저장하지 않습니다.</p>
      <div class="capture-actions"><button type="button" class="abtn sm" id="captureCancel">취소</button>
        <button type="button" class="abtn sm primary" id="captureApply">환자 정보 적용</button></div>
    </div>`;
  const drop = $('.capture-drop'), file = $('#captureFile'), status = $('.capture-status');
  const textBox = $('.capture-text'), text = $('#captureText'), review = $('.capture-review');
  const inputs = [...root.querySelectorAll('[data-capture]')];
  const original = $('.capture-original img');
  const weightField = $('#capture-weight');
  function showWeight() {
    const kg = weightField.validity.valid && weightField.value;
    $('#captureApply').textContent = kg ? '환자 정보 · ' + kg + ' kg 적용' : '환자 정보 적용';
  }
  weightField.addEventListener('input', showWeight);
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
  const targetState = v => JSON.stringify([v?.id, v?.date, v?.weight]);
  function start() {
    reset();
    onShow?.();
    const patient = getPatient();
    const target = getTarget?.();
    active = { patient, before: JSON.stringify(patient), target, beforeTarget: targetState(target) };
    return active;
  }
  function current(job) {
    if (!job || job !== active) return false;
    if (job.patient === getPatient() && job.before === JSON.stringify(getPatient()) &&
        job.target === getTarget?.() && job.beforeTarget === targetState(getTarget?.())) return true;
    reset();
    toast('환자 정보나 검사 회차가 바뀌어 인식 결과를 취소했습니다. 다시 넣어 주세요.');
    return false;
  }
  function showResult(job, values, image) {
    if (!current(job)) return;
    stop(job);
    $('#captureStop').hidden = true;
    // 생년월일을 새 보고서에 입력하지 않고, 필요한 경우 나이로만 환산한다.
    const { birth, ...reviewValues } = values;
    values = reviewValues;
    if (!values.ageText && birth) values.ageText = ageFromBirth(birth);
    const count = Object.keys(values).filter(key => values[key]).length;
    if (!count) {
      say('환자 한 명의 정보만 보이도록 항목명과 값을 함께 캡처하거나 텍스트로 입력해 주세요.', 'warn');
      return;
    }
    textBox.hidden = true;
    text.value = '';
    $('#captureTextBtn').setAttribute('aria-expanded', 'false');
    inputs.forEach(el => { el.value = values[el.dataset.capture] || ''; });
    showWeight();
    if (image) {
      original.src = URL.createObjectURL(image);
      original.parentNode.hidden = false;
    }
    review.hidden = false;
    const differs = ['name', 'chartNo', 'ownerName'].some(key => values[key] && job.patient[key] && job.patient[key] !== values[key]);
    if (differs) say('작성 중인 환자와 정보가 다릅니다. 차트번호와 환자명을 확인해 주세요.', 'warn');
    else if (image && !values.weight) say('체중을 확인하지 못했습니다. 캡처와 대조해 체중(kg)을 입력해 주세요.', 'warn');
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
      const bar = await readBar(job, image, () => current(job));
      if (!current(job)) return;
      if (bar) return showResult(job, bar, image);
      await job.worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      if (!current(job)) return;
      const result = await job.worker.recognize(canvas, {}, { blocks: true });
      if (!current(job)) return;
      const values = parsePatientText(result.data.text);
      let conflictingWeight = multipleWeights(result.data.text);
      // 확대율에 따라 작은 한글 획이 사라질 수 있다. 표의 빈칸만 한 번 더 확인한다.
      if (!values.name || !values.sex || !values.species || !values.weight ||
          (!values.breed && /품종|축종|breed/i.test(result.data.text))) {
        const retry = await prepare(image, 3);
        if (!current(job)) return;
        // 두 번째 확인은 줄을 하나의 덩어리로 보는 기본 모드(6) 대신, 흩어진 글자를 따로 읽는
        // 희소 텍스트 모드(11)로 다시 본다 — 라벨을 잘못 읽거나 빠졌을 때 다른 판독이 나온다.
        await job.worker.setParameters({ tessedit_pageseg_mode: '11' });
        if (!current(job)) return;
        const secondText = (await job.worker.recognize(retry)).data.text;
        const other = parsePatientText(secondText);
        conflictingWeight ||= multipleWeights(secondText);
        retry.width = retry.height = 0;
        const consistent = ['name', 'chartNo', 'ownerName', 'species'].every(k => !values[k] || !other[k] || other[k] === values[k]);
        if (consistent && Object.keys(values).length) {
          const weight = reconcileWeight(values.weight, other.weight);
          if (weight) values.weight = weight;
          else if (values.weight || other.weight) conflictingWeight = true;
          for (const k of ['name', 'species', 'breed', 'sex', 'ageText', 'birth', 'chartNo', 'ownerName']) {
            if (!values[k] && other[k]) values[k] = other[k];
          }
        }
      }
      if (!current(job)) return;
      if (conflictingWeight) delete values.weight;
      else await checkWeight(job, result.data.blocks, values);
      showResult(job, values, image);
    } catch { failed(); }
  }
  let handling = Promise.resolve();
  function paste(event) {
    if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
    const data = event.clipboardData;
    const images = Array.from(data?.files || []).filter(f => f.type.startsWith('image/'));
    if (!images.length) {
      const file = Array.from(data?.items || []).find(i => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile();
      if (file) images.push(file);
    }
    if (!images.length) return;
    event.preventDefault();
    const patient = getPatient(), target = getTarget?.();
    const before = JSON.stringify(patient);
    const unchanged = () => patient === getPatient() && before === JSON.stringify(getPatient()) && target === getTarget?.();
    // 사진을 연달아 붙여넣어도 앞선 사진의 인식이 끝난 다음 같은 환자와 회차에만 추가한다.
    handling = handling.then(async () => {
      for (const image of images.slice(0,2)) {
        if (!unchanged()) return;
        let kind = await pasteKind(image);
        if (!unchanged()) return;
        if (kind === 'review') kind = await askPasteKind(image);
        if (!unchanged()) return;
        if (kind === 'patient') return readImage(image);
        if (kind !== 'echo') return;
        if (!review.hidden || !textBox.hidden || !$('#captureStop').hidden) {
          onShow?.();
          return toast('환자 정보를 먼저 적용하거나 취소한 뒤 사진을 붙여넣어 주세요.');
        }
        await onEchoPaste(image);
      }
      if (images.length > 2) toast('심초음파 사진은 최대 2장까지 첨부됩니다.');
    }).catch(() => toast('사진을 읽을 수 없습니다. 사진을 다시 복사하거나 파일을 선택해 주세요.'));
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
