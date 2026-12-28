// DOM 없이 경량 목록 메타·행 id(SHA-256)·같은 기록 판별만 뽑아 검증하는 회귀 테스트
// 실행: node tests/checkup_cloud_meta_test.mjs
import fs from 'node:fs';
import crypto from 'node:crypto';
const src = fs.readFileSync(new URL('../checkup.html', import.meta.url), 'utf8');

function slice(startMark, endMark) {
  const a = src.indexOf(startMark);
  const b = src.indexOf(endMark, a);
  if (a < 0 || b < 0) throw new Error('slice 실패: ' + startMark);
  return src.slice(a, b);
}

const code = [
  slice('function ckCompareDate(raw){', 'function ckCompareValue'),
  slice('function ckNumber(row){', 'function ckLinked(){'),
  slice('var CK_SHA256_K = [', 'async function cloudDraftId'),
  slice('function cloudParseMeta(row){', '/* 목록 조회'),
  slice('function ckMergeDone(hit, cr){', '/* 임시저장 목록'),
  slice('function cloudSameRecord(rec, cr){', '/* ---------- 기기 보관 초안 자동 업로드'),
  'return { ckCompareDate, ckNumber, identityOf, ckSha256Hex, cloudDraftIdSync, cloudParseMeta, ckMergeDone, cloudSameRecord };',
].join('\n');
const M = new Function(code)();

let pass = 0, fail = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + label + ' → ' + JSON.stringify(got) + (ok ? '' : ' (want ' + JSON.stringify(want) + ')'));
}
const sha = (s) => crypto.createHash('sha256').update(Buffer.from(String(s), 'utf8')).digest('hex');

// --- 동기 SHA-256 == Node crypto SHA-256 (영문·한글·여러 블록) ---
check('sha256 빈 문자열', M.ckSha256Hex(''), sha(''));
check('sha256 abc', M.ckSha256Hex('abc'), sha('abc'));
check('sha256 한글', M.ckSha256Hex('보리 · 2살'), sha('보리 · 2살'));
check('sha256 64바이트 경계', M.ckSha256Hex('a'.repeat(64)), sha('a'.repeat(64)));
const longId = JSON.stringify(['draft', 'f'.repeat(32), '', '피클', '2026-12-14']);
check('sha256 identity 길이(>64B)', M.ckSha256Hex(longId), sha(longId));

// --- identityOf — 전체 payload 행과 경량(meta) 행이 같은 값 ---
const F1 = { // 차트번호 있음 — 'chart' 기준
  id: 't-1', name: '보리', age: '2살', dateKey: '2026-12-14', at: 1000,
  payload: { v: 2, draftKey: 'a'.repeat(32), name: '보리', dateKey: '2026-12-14',
             fields: { pt_name: '보리', pt_chart: '000731842', pt_date: '2026. 12. 14.' } },
};
const F2 = { // 번호 없음 + draftKey — 'draft' 기준
  id: 't-2', name: '보리', age: '2살', dateKey: '2026-12-14', at: 2000,
  payload: { v: 2, draftKey: 'b'.repeat(32), name: '보리', dateKey: '2026-12-14',
             fields: { pt_name: '보리', pt_date: '2026. 12. 14.' } },
};
const LEGACY_ID = 'ckdraft_20261214_' + 'c'.repeat(32);
const F3 = { // 예전 형식 — 번호 없음 + draftKey 없음 → 클라우드 행 id 기준
  id: LEGACY_ID, name: '보리', age: '2살', dateKey: '2026-12-14', at: 3000,
  payload: { v: 2, name: '보리', dateKey: '2026-12-14', fields: { pt_name: '보리', pt_date: '2026-12-14' } },
};
check('identity F1 chart', M.identityOf(F1), JSON.stringify(['chart', '000731842', '보리', '2026-12-14']));
check('identity F2 draft', M.identityOf(F2), JSON.stringify(['draft', 'b'.repeat(32), '', '보리', '2026-12-14']));
check('identity F3 legacy(클라우드 행 id)', M.identityOf(F3), JSON.stringify(['legacy', LEGACY_ID, '보리', '2026-12-14']));

// 경량 행 — RPC checkup_draft_list 컬럼만
const metaF1 = M.cloudParseMeta({ id: 'ckdraft_20261214_' + 'd'.repeat(32), row_name: '건강검진 결과안내서 (작성기 임시저장)',
  draft_name: '보리', age: '2살', date_key: '2026-12-14', chart_no: '000731842', at_ms: 1000,
  photos_skipped: false, updated_at: '2026-12-27T01:00:00Z', taken_at: null });
const metaF3 = M.cloudParseMeta({ id: LEGACY_ID, row_name: '건강검진 결과안내서 (작성기 임시저장)',
  draft_name: '보리', age: '2살', date_key: '2026-12-14', chart_no: '', at_ms: 3000,
  photos_skipped: false, updated_at: '2026-12-27T01:00:00Z', taken_at: null });
const metaF2 = M.cloudParseMeta({ id: M.cloudDraftIdSync(F2), row_name: '건강검진 결과안내서 (작성기 임시저장)',
  draft_name: '보리', age: '2살', date_key: '2026-12-14', chart_no: '', at_ms: 2000,
  photos_skipped: true, updated_at: '2026-12-27T01:00:00Z', taken_at: null });
check('metaOnly 표시', [metaF1.metaOnly, metaF1.payload, metaF1.name, metaF1.dateKey, metaF1.chartNo, metaF1.photosSkipped],
  [true, null, '보리', '2026-12-14', '000731842', false]);
check('metaOnly — 사진 생략 표시', metaF2.photosSkipped, true);
check('metaOnly — photo_count 가 없으면 null (옛 서버 응답)', metaF1.photoCount, null);
// --- photo_count — RPC 가 내려주는 경량 사진 장수(사진 배열 길이) ---
const metaP3 = M.cloudParseMeta({ id: 'ckdraft_20261214_' + 'f'.repeat(32), draft_name: '보리', age: '2살',
  date_key: '2026-12-14', chart_no: '000731842', at_ms: 1000, photos_skipped: false,
  photo_count: 3, updated_at: '2026-12-27T01:00:00Z', taken_at: null });
check('meta photo_count 3', metaP3.photoCount, 3);
const metaP0 = M.cloudParseMeta({ id: 'ckdraft_20261214_' + '1'.repeat(32), draft_name: '보리',
  photo_count: 0, updated_at: '2026-12-27T01:00:00Z' });
check('meta photo_count 0', metaP0.photoCount, 0);
const metaPnull = M.cloudParseMeta({ id: 'ckdraft_20261214_' + '2'.repeat(32), draft_name: '보리',
  photo_count: null, updated_at: '2026-12-27T01:00:00Z' });
check('meta photo_count null → null', metaPnull.photoCount, null);
const metaPbad = M.cloudParseMeta({ id: 'ckdraft_20261214_' + '3'.repeat(32), draft_name: '보리',
  photo_count: 'x', updated_at: '2026-12-27T01:00:00Z' });
check('meta photo_count 이상값 → 0', metaPbad.photoCount, 0);
check('metaOnly — 차트번호 표시(ckNumber)', M.ckNumber(metaF1), '000731842');
check('metaOnly — 번호 없음', M.ckNumber(metaF3), '');
// --- done — RPC 가 내려주는 완료 표시(done·done_at) ---
const metaD1 = M.cloudParseMeta({ id: 'ckdraft_20261214_' + '4'.repeat(32), draft_name: '보리',
  done: true, done_at: 1766900000000, updated_at: '2026-12-27T01:00:00Z' });
check('meta done true · done_at', [metaD1.done, metaD1.doneAt], [true, 1766900000000]);
const metaD0 = M.cloudParseMeta({ id: 'ckdraft_20261214_' + '5'.repeat(32), draft_name: '보리',
  done: false, done_at: null, updated_at: '2026-12-27T01:00:00Z' });
check('meta done false · done_at 없음', [metaD0.done, metaD0.doneAt], [false, 0]);
const metaDold = M.cloudParseMeta({ id: 'ckdraft_20261214_' + '6'.repeat(32), draft_name: '보리',
  updated_at: '2026-12-27T01:00:00Z' });
check('meta done 없음(옛 RPC) → null', metaDold.done, null);
const metaDstr = M.cloudParseMeta({ id: 'ckdraft_20261214_' + '7'.repeat(32), draft_name: '보리',
  done: 'true', done_at: '123', updated_at: '2026-12-27T01:00:00Z' });
check('meta done 문자열·문자열 done_at 도 읽음', [metaDstr.done, metaDstr.doneAt], [true, 123]);
// --- sent — RPC 가 내려주는 발송 완료 표시(sent·sent_at) ---
const metaS1 = M.cloudParseMeta({ id: 'ckdraft_20261214_' + '8'.repeat(32), draft_name: '보리',
  done: true, done_at: 1, sent: true, sent_at: 1766911111111, updated_at: '2026-12-27T01:00:00Z' });
check('meta sent true · sent_at', [metaS1.sent, metaS1.sentAt], [true, 1766911111111]);
const metaS0 = M.cloudParseMeta({ id: 'ckdraft_20261214_' + '9'.repeat(32), draft_name: '보리',
  done: true, done_at: 1, sent: false, sent_at: null, updated_at: '2026-12-27T01:00:00Z' });
check('meta sent false · sent_at 없음', [metaS0.sent, metaS0.sentAt], [false, 0]);
check('meta sent 없음(옛 RPC) → null', M.cloudParseMeta({ id: 'ckdraft_20261214_' + 'a'.repeat(32), draft_name: '보리',
  updated_at: '2026-12-27T01:00:00Z' }).sent, null);
// --- ckMergeDone — 다른 기기의 완료 표시를 로컬 레코드에 합친다 ---
const localOpen = { done: false, doneAt: 0 };
M.ckMergeDone({ rec: localOpen }, { done: true, doneAt: 500 });
check('mergeDone — 다른 기기 완료(true, 더 최신) → 로컬 완료', [localOpen.done, localOpen.doneAt], [true, 500]);
const localDone = { done: true, doneAt: 900 };
M.ckMergeDone({ rec: localDone }, { done: false, doneAt: 500 });
check('mergeDone — 클라우드 undone 가 더 오래됨 → 로컬 완료 유지', [localDone.done, localDone.doneAt], [true, 900]);
const localDone2 = { done: true, doneAt: 500 };
M.ckMergeDone({ rec: localDone2 }, { done: false, doneAt: 900 });
check('mergeDone — 다른 기기 완료 취소가 더 최신 → 로컬 작성 중', [localDone2.done, localDone2.doneAt], [false, 900]);
const localDone3 = { done: true, doneAt: 900 };
M.ckMergeDone({ rec: localDone3 }, { done: null, doneAt: 0 });
check('mergeDone — 옛 RPC(done null) → 이 기기 값 유지', [localDone3.done, localDone3.doneAt], [true, 900]);
const localOpen2 = { done: false, doneAt: 0 };
M.ckMergeDone({ rec: localOpen2 }, { done: true, doneAt: 0 });
check('mergeDone — done_at 없는 완료도 반영', localOpen2.done, true);
// --- sent 합치기 — 발송 완료/발송 취소도 시각 기준, 완료 취소는 발송 표시 제거 ---
const localSent0 = { done: true, doneAt: 10, sent: false, sentAt: 0 };
M.ckMergeDone({ rec: localSent0 }, { done: true, doneAt: 10, sent: true, sentAt: 500 });
check('mergeSent — 다른 기기 발송 완료 → 로컬 발송 완료', [localSent0.sent, localSent0.sentAt], [true, 500]);
const localSent1 = { done: true, doneAt: 10, sent: true, sentAt: 900 };
M.ckMergeDone({ rec: localSent1 }, { done: true, doneAt: 10, sent: false, sentAt: 500 });
check('mergeSent — 클라우드 발송 취소가 더 오래됨 → 로컬 발송 완료 유지', [localSent1.sent, localSent1.sentAt], [true, 900]);
const localSent2 = { done: true, doneAt: 10, sent: true, sentAt: 500 };
M.ckMergeDone({ rec: localSent2 }, { done: true, doneAt: 10, sent: false, sentAt: 900 });
check('mergeSent — 다른 기기 발송 취소가 더 최신 → 발송 대기', [localSent2.sent, localSent2.sentAt], [false, 900]);
const localSent3 = { done: true, doneAt: 10, sent: true, sentAt: 900 };
M.ckMergeDone({ rec: localSent3 }, { done: true, doneAt: 10, sent: null, sentAt: 0 });
check('mergeSent — 옛 RPC(sent null) → 이 기기 값 유지', [localSent3.sent, localSent3.sentAt], [true, 900]);
const localSent4 = { done: true, doneAt: 10, sent: true, sentAt: 900 };
M.ckMergeDone({ rec: localSent4 }, { done: false, doneAt: 1200, sent: false, sentAt: 0 });
check('mergeDone — 다른 기기 완료 취소(더 최신) → 작성 중 · 발송 표시 제거', [localSent4.done, localSent4.sent, localSent4.sentAt], [false, false, 0]);
const localSent5 = { done: false, doneAt: 0, sent: false, sentAt: 0 };
M.ckMergeDone({ rec: localSent5 }, { done: true, doneAt: 100, sent: true, sentAt: 100 });
check('merge — 완료와 발송 완료를 함께 받아도 반영', [localSent5.done, localSent5.sent], [true, true]);
check('identity meta(F1) == identity full(F1)', M.identityOf(metaF1), M.identityOf(F1));
check('identity meta(F3) == identity full(F3)', M.identityOf(metaF3), M.identityOf(F3));

// --- 같은 기록 판별 ---
check('같은 기록 F1 (전체 ↔ 경량)', M.cloudSameRecord(F1, metaF1), true);
check('다른 기록 F1 ↔ F3 경량', M.cloudSameRecord(F1, metaF3), false);
check('같은 기록 F2 (draftKey ↔ 경량, 행 id 해시)', M.cloudSameRecord(F2, metaF2), true);
check('같은 기록 F3 (예전 형식, 클라우드 id 일치)', M.cloudSameRecord(F3, metaF3), true);
const F3local = Object.assign({}, F3, { id: 't-local-9' });
check('F3 로컬(다른 기기 id) ↔ 경량 — 행 id 해시로 같은 기록', M.cloudSameRecord(F3local, metaF3),
  M.cloudDraftIdSync(F3local) === LEGACY_ID);
check('다른 환자 — 경량끼리 이름이 다르면 다른 기록',
  M.cloudSameRecord(metaF2, Object.assign({}, metaF2, { id: 'ckdraft_20261214_' + 'e'.repeat(32), name: '초코' })), false);

// --- 결정적 행 id: cloudDraftId(구 비동기 crypto.subtle)와 같은 값 ---
check('draftId F1 = ckdraft_날짜_sha256앞32', M.cloudDraftIdSync(F1),
  'ckdraft_20261214_' + crypto.createHash('sha256')
    .update(Buffer.from(M.identityOf(F1), 'utf8')).digest('hex').slice(0, 32));
check('draftId F2 형식', /^ckdraft_20261214_[0-9a-f]{32}$/.test(M.cloudDraftIdSync(F2)), true);

console.log('\nSUMMARY: ' + pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);
