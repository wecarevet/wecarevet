# 위케어 오픈·마감표 클라우드 동기화 패치

## 포함 파일

- `checklist.html` 기존 항목·레이아웃·인쇄 화면을 유지하고 브라우저 로컬 백업과 클라우드 저장을 함께 사용합니다.
- `staff.html` 원내 홈의 오픈·마감 진행률 카드가 같은 클라우드 기록을 읽습니다.
- `checklist-cloud.js` 건강검진·심장보고서의 직원 세션을 재사용하고 `public.is_staff()`로 권한을 확인합니다. Supabase Realtime을 사용하며 웹소켓 연결이 안 되면 2.5초 간격으로 확인합니다.
- `migrations/staff_checklist_cloud_20261227.sql` 운영 Supabase에 적용한 직원 전용 일일 기록 테이블과 원자적 revision 비교 RPC입니다.
- `tests/checklist_cloud.test.js` 가짜 API를 이용하는 회귀 테스트입니다.

## Required rollout steps

운영 Supabase의 `wecare-emr` 프로젝트에 마이그레이션을 2026년 12월 27일 적용했습니다. 직원 인증은 기존 `is_staff()` RPC를 사용합니다.

직원은 `heart-report.html`에서 공유 세션을 연결할 수 있습니다. 체크리스트에 유효한 세션이 없으면 기존 브라우저 저장을 계속 사용하고, “직원 계정 연결” 링크로 해당 화면을 열 수 있습니다.

`checklist.html`, `staff.html`, `checklist-cloud.js`를 함께 배포합니다.

## Conflict and attribution behavior

날짜별 기록에 증가하는 revision을 둡니다. 저장은 DB 잠금 안에서 예상 revision을 확인하는 `save_staff_checklist` RPC를 거칩니다. 오래된 revision의 저장은 거절되며, 직원이 클라우드 저장본을 다시 열기 전까지 입력 내용은 로컬에 보존됩니다. 현재 항목별 담당자 표시는 유지됩니다. 클라우드 저장에는 인증된 직원 UUID도 `updated_by`로 기록됩니다.

## Tests

이 폴더에서 `node --test tests/checklist_cloud.test.js`를 실행합니다. 테스트는 Supabase를 모의하며 운영 데이터에는 쓰지 않습니다. HTML 인라인 스크립트 구문을 확인했고 운영 DB에서 테이블·RPC·직원 RLS 정책·Realtime 등록을 확인했습니다. 실제 직원 세션으로 두 기기 간 E2E는 아직 실행하지 않았습니다.
