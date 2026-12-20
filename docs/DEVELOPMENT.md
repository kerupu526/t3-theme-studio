# 개발자 가이드

T3 Theme Studio를 소스 코드에서 빌드하고 테스트·배포하는 방법입니다. 일반 사용자용 설치·사용 안내 문서는 [README.md](../README.md)를 참고합니다.

## 개발 환경

- Node.js 24
- Rust (stable) 툴체인
- Windows에서는 Microsoft Edge WebView2 런타임

처음 한 번 의존성을 설치합니다. Tauri CLI와 Monaco 에디터가 함께 설치됩니다.

```powershell
npm install
```

## 명령

| 명령 | 설명 |
| --- | --- |
| `npm test` | `model.js` 테스트, `data.json`·버전 일치 확인, `cargo test`(Rust 핵심, golden 비교, 서버 API)를 차례로 실행합니다. |
| `npm run app -- my-theme.t3theme.css` | 개발 빌드 데스크톱 앱을 실행합니다. 파일 인자는 생략할 수 있습니다. |
| `npm run studio` | 앱 창 없이 로컬 서버만 켜고 기본 브라우저로 엽니다. |
| `npm run dist` | `dist/`에 설치형(`T3-Theme-Studio-Setup-<버전>.exe`), 포터블(`T3-Theme-Studio-<버전>-portable.exe`), `latest.json`을 빌드합니다. |
| `npm run dist:dir` | 설치 파일 없이 실행 파일만 빌드합니다. |
| `npm run build:data` | `lib/data.js`를 수정한 뒤 `src-tauri/data.json`을 다시 만듭니다. |
| `npm run build:icons` | `media/icon.svg`(32px 이하는 `media/icon-small.svg`)에서 `icon.png`와 `icon.ico`를 다시 만듭니다. 실행할 때만 Electron을 임시로 내려받습니다. |

설치 화면에 들어가는 그림은 `tools/build-installer-art.ps1`로 다시 만듭니다.

## 실행 옵션과 환경 변수

개발 빌드와 설치한 앱 모두 다음 실행 옵션을 지원합니다. 설치한 앱에서도 `T3 Theme Studio.exe --browser`처럼 쓸 수 있습니다.

| 옵션 / 변수 | 설명 |
| --- | --- |
| `--themes-dir DIR` | T3 Code 테마 폴더 경로를 지정합니다. |
| `--work-dir DIR` | 새 테마를 저장하는 작업 폴더를 지정합니다. 기본값은 `~/T3Themes`입니다. |
| `--state-file PATH` | 최근 파일 목록을 저장할 파일 경로를 지정합니다. |
| `--port N` | 로컬 서버 포트를 지정합니다. |
| `--cli PATH` | `t3` CLI 실행 파일 경로를 지정합니다. |
| `--browser` | 앱 창 대신 기본 브라우저로 엽니다. |
| `--no-open` | 서버만 켜고 접속 주소를 출력합니다. |
| `T3_THEME_STUDIO_SERVER_ASAR` | 설치된 T3 Code의 `resources/server.asar` 위치가 기본 경로와 다를 때 지정하는 환경 변수입니다. |

### 테스트 시 주의

수동 테스트나 자동화 테스트를 할 때는 실제 T3 Code 테마 폴더(`~/.t3/userdata/themes`)를 건드리지 말고 임시 폴더를 넘깁니다. `--cli`에 존재하지 않는 경로를 넘기면 `t3` CLI를 호출하지 않습니다.

```powershell
npm run studio -- --no-open --themes-dir <tmp>\themes --work-dir <tmp>\work --state-file <tmp>\recent.json --cli <tmp>\no-t3.exe
```

## 구조

| 경로 | 역할 |
| --- | --- |
| `src-tauri/src/main.rs` | 진입점. 실행 옵션을 읽고 앱 창 또는 서버를 띄웁니다. |
| `src-tauri/src/app.rs` | Tauri 창과 데스크톱 기능(파일 선택, 폴더 열기, 휴지통 등). |
| `src-tauri/src/server/hub.rs` | 홈 화면과 탭 서버. `127.0.0.1`의 `47615`~`47617` 포트를 차례로 쓰고, 열린 파일마다 `/d/<n>/`에 studio를 붙입니다. |
| `src-tauri/src/server/studio.rs` | 파일 하나를 편집하는 studio. HTTP API, SSE, 파일 감시, 되돌리기 기록을 맡습니다. |
| `src-tauri/src/server/page.rs` | HTML 생성. `media/`와 Monaco를 실행 파일 안에 넣습니다. |
| `src-tauri/src/core/theme.rs` | `.t3theme.css` 파싱, T3 테마 JSON 빌드, 색 역할 61개 처리. |
| `src-tauri/src/core/model.rs` | 모델 → CSS 변환, 프리셋 색 계산. |
| `src-tauri/src/core/host.rs` | T3 경로 탐색, 테마 게시, `t3` CLI 호출. |
| `src-tauri/src/core/t3assets.rs` | 설치된 T3 Code의 CSS와 폰트를 `%LOCALAPPDATA%\t3-theme-studio\t3-css`에 캐시합니다. |
| `lib/` | 브라우저 화면이 쓰는 모델과 데이터(`model.js`, `data.js`, `palettes.js`). |
| `media/` | 디자이너와 홈 화면 UI. `t3-preview.json`은 가짜 대화로 만든 T3 화면 스냅샷이고, `mock.html`은 T3 Code가 없을 때 쓰는 모의 화면입니다. |
| `src-tauri/tests/` | Rust 통합 테스트(golden 비교, 서버 API). |
| `test/golden/` | 0.8 JS 결과로 만든 기준값. 수정하지 않습니다. |

화면 코드는 창 버튼을 제외하면 Tauri IPC 없이 HTTP로만 서버와 통신합니다. 그래서 `--browser` 모드로 앱과 같은 화면을 테스트할 수 있습니다. 서버는 `127.0.0.1`에서만 열리며 임의 토큰을 붙여 접근을 제한합니다.

## 미리보기 스냅샷

T3 Code 미리보기 마크업(`media/t3-preview.json`)은 다음 명령으로 다시 만듭니다.

```powershell
node tools/build-preview.js
```

이 과정에서 컴퓨터 이름, 외부 이미지, 입력 칸 내용은 자동으로 지워집니다. 스냅샷에는 실제 대화 내용을 넣지 않습니다.

## 배포

1. `package.json`과 `src-tauri/Cargo.toml`의 `version`을 같은 값으로 올리고(Semantic Versioning), [CHANGELOG.md](../CHANGELOG.md)에 `## <버전> - <날짜>` 항목을 짧게 쓴 뒤 커밋합니다. 이 항목이 GitHub Release 설명에 들어가며, 없으면 `npm run release`가 멈춥니다.
2. `npm run release`를 실행합니다.
   - 로컬 테스트를 돌린 뒤 `main` 브랜치와 `v<버전>` 태그를 푸시합니다.
   - GitHub Actions(`.github/workflows/release.yml`)가 Windows에서 테스트와 빌드를 수행합니다.
   - 빌드가 끝나면 GitHub Release에 설치형 exe, portable exe, `latest.json`을 올립니다.
   - 스크립트는 Actions 실행이 끝날 때까지 진행 상황을 지켜봅니다.

옵션으로 `--no-test`(로컬 테스트 건너뛰기)와 `--no-watch`(Actions 완료를 기다리지 않음)를 쓸 수 있습니다. 배포 없이 빌드만 확인하려면 GitHub Actions 탭에서 **Run workflow**를 수동으로 실행합니다. 빌드 결과는 workflow artifact로 저장됩니다.

### 자동 업데이트 메타데이터와 미러

- `latest.json`은 나중에 붙일 자동 업데이트(Tauri updater)용 파일입니다. 현재 앱은 이 파일을 읽지 않으며 서명(`signature`)도 비어 있습니다.
- 다운로드 주소는 기본적으로 GitHub Release를 가리킵니다. 환경 변수 `T3TS_MIRROR_URL`을 설정하면 다른 미러 주소를 쓸 수 있습니다.
- 선택 사항으로 미러 서버에서 `tools/homesrv-pull.sh`를 cron으로 실행하면 새 Release를 자동으로 받아 오고 최신 3개 버전만 유지합니다.
