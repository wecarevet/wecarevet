# 펫체크 (PetCheck) — 반려동물 독성·응급·칼로리 체커

먹은 양으로 독성 위험도를, 증상으로 응급도를 4단계로 판정하는 보호자용 웹 서비스.
정적 파일만으로 동작하며(GitHub Pages), 로그인·서버·개인정보 수집이 없습니다.

- 라이브: https://wecarevet.github.io/wecarevet/petcheck/
- 구성: 탭 3개(독성 체커 / 응급 트리아지 / 칼로리·물) + SEO 랜딩 6개

## 파일

| 파일 | 역할 |
|---|---|
| `index.html` | 앱 본체 (탭 3개) |
| `core.js` | **데이터·계산 엔진** — 항목 53개, 트리아지 29개, RER/DER. 브라우저·Node 공용 |
| `app.js` | 앱 UI (탭 전환, 입력, 결과 렌더, URL 상태, 복사) |
| `landing.js` | 랜딩 페이지 미니 계산기 |
| `style.css` | 전체 스타일 (모바일 390px 우선, 1440px 확장) |
| `config.js` | 수익화 설정 (애드센스·제휴) — **여기만 고치면 됩니다** |
| `dog-chocolate.html` 등 6개 | SEO 랜딩 (JSON-LD FAQ 포함) |
| `sitemap.xml` | 펫체크 사이트맵 |
| `tools/build_landings.py` | 랜딩 6개 생성기 (내용 수정 후 재실행) |
| `tools/build_og.py` | 공유 카드 이미지(1200×630) 생성기 |
| `og.png`, `og-*.png` | OpenGraph·트위터 카드 이미지 |
| `tests/core.test.mjs` | 용량·칼로리 계산 회귀 90건 |
| `tests/e2e_petcheck.py` | Playwright E2E 108건 (390px·1440px) |

## 검사

```bash
node petcheck/tests/core.test.mjs          # 계산 90건
python3 petcheck/tests/e2e_petcheck.py     # 화면 108건 (playwright 필요)
```

E2E는 `petcheck/`의 상위 폴더를 임시 http 서버로 띄워 검사합니다(외부 요청 없음).
이 환경에서 chromium 라이브러리를 못 찾으면
`LD_LIBRARY_PATH=/workspace/debs/root/usr/lib/x86_64-linux-gnu:/workspace/debs/root/lib/x86_64-linux-gnu`를 붙입니다.

## 데이터 고치기

`core.js`의 `ITEMS` 배열이 전부입니다. 항목 하나는 다음 모양입니다.

```js
{
  id:'choco-dark', name:'다크초콜릿', cat:'food', emoji:'🍫',
  keywords:['다크','chocolate'],                 // 검색어
  units:[{id:'g',label:'g',g:1}, {id:'piece',label:'조각(약 5g)',g:5}],
  rule:{ type:'conc', per:5.5, base:'g',        // g당 5.5mg
         scale:'테오브로민+카페인',
         tiers:[{at:20,level:'watch',note:'…'},{at:40,level:'call',note:'…'},{at:60,level:'er',note:'…'}] },
  onset:'6~12시간', signs:[…], todos:[…], donts:[…], notes:[…]
}
```

`rule.type`은 6가지입니다.

- `conc` — 제품 g(또는 mL)당 독성 mg → `mg/kg`으로 환산
- `gkg` — 먹은 g을 체중 kg으로 나눔 (양파·자일리톨·마카다미아)
- `mgkg` — 정·시럽의 mg을 체중으로 나눔 (사람 약)
- `cocoa` — 코코아 %로 환산(15.5mg/g × %)
- `fixed` — 섭취량과 무관한 등급 (`levels:{dog:'er',cat:'call'}`)
- `safe` — 급여 가능 + `kcalPer100g`로 하루 간식 허용량 계산

`below`를 넣으면 기준선 아래일 때의 등급을 바꿀 수 있습니다(기본 `safe`, 사람 약·주류·알리움 등은 `watch`).
`level`은 `safe` / `watch` / `call` / `er` 네 가지이며 `LEVELS`에 문구가 있습니다.

수치 근거는 MSD Veterinary Manual(2024–2025 개정)과 ASPCA APCC 기준입니다. 값을 바꿀 때는 `tests/core.test.mjs`의 해당 검사도 함께 고치고 다시 실행하세요.

## 랜딩 페이지

`tools/build_landings.py`의 `PAGES`에 본문·FAQ·기준표가 들어 있습니다.
수정 후:

```bash
python3 petcheck/tools/build_landings.py
```

생성물(html)을 직접 고치면 다음 실행 때 덮어써집니다.

## 수익화 켜기

`config.js`:

```js
ads: { client: 'ca-pub-0000000000000000', slots: { main: '1234567890', guide: '' } },
partners: { items: [{ title:'…', price:'…', url:'…', image:'', note:'…' }] }
```

- 값이 비어 있으면 광고·제휴 영역은 **화면에서 완전히 사라집니다**(빈 칸·깨진 이미지 없음).
- 값이 있으면 `광고`/`제휴` 라벨과 함께 렌더링되고, 제휴 링크에는 `rel="sponsored nofollow noopener"`가 붙습니다.
- 응급(🔴) 결과 문구보다 위에 광고를 두지 않는다는 원칙을 지켜 주세요.

## 경계

- 공개 소스에 개인정보(사업자번호·연락처·계정)를 넣지 않습니다.
- 이 서비스는 참고 도구이며 진단을 대체하지 않는다는 문구를 모든 화면 하단에 둡니다.
- 응급 상황에서 임의 구토 유도·사람 약 투여를 권하지 않는 문구를 결과마다 고정으로 노출합니다.
