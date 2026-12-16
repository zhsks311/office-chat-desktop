# 오피스 채팅 데스크탑 앱

여러 AI 페르소나가 한 채팅방에서 역할을 나눠 협업하는 Electron 데스크탑 앱.
기존 VM 프로토타입(`office-chat`, Python HTTP 서버)을 Python 의존성 없이
Node 메인 프로세스 + IPC 구조로 포팅한 것이다.

사용자가 안건을 올리면 @멘션된 페르소나가 답하고, 멘션이 없으면 COO(MUSE)가
먼저 받아 작업을 배정한다. 각 페르소나는 사용자 PC에 설치된 **omp CLI**를
subprocess로 실행해 서로 다른 모델을 호출한다.

## 실행 전제 (Windows·macOS 공통)

이 앱 자체에는 모델이 들어 있지 않다. **사용자 PC에 omp가 설치되고 로그인돼
있어야** 페르소나가 응답한다. 앱이 자동으로 설치하지 않는다.

1. [Bun](https://bun.sh) 설치 후 omp 설치:
   ```sh
   bun install -g @oh-my-pi/pi-coding-agent
   ```
2. 터미널에서 `omp`를 한 번 실행해 Anthropic·Codex 계정 로그인
   (MUSE/AUDIT/SCOUT는 Anthropic, CODEX는 Codex 구독을 쓴다).
3. 앱 실행. omp를 못 찾으면 앱 화면 상단에 설치 안내가 뜬다.

앱은 omp를 다음 순서로 찾는다: PATH → `~/.bun/bin/omp`
(Windows는 `%USERPROFILE%\.bun\bin\omp.exe` / `omp.cmd`,
macOS는 `/opt/homebrew/bin`, `/usr/local/bin`도 추가로 확인).

## Windows 실행법

- **portable exe**: `OfficeChat-0.1.0.exe`를 더블클릭하면 설치 없이 바로 실행된다.
- **설치형(nsis)**: `OfficeChat Setup 0.1.0.exe`를 실행해 설치한다.
- 코드 서명이 없어 SmartScreen 경고("Windows의 PC 보호")가 뜰 수 있다.
  **추가 정보 → 실행**을 누르면 된다.
- 실행 전에 위 "실행 전제"대로 omp 설치·로그인이 끝나 있어야 한다.
  Windows에서 omp는 `%USERPROFILE%\.bun\bin\omp.exe`를 우선 탐지한다.

## macOS 빌드·실행법

macOS용 dmg는 **Mac에서 빌드해야 한다.** electron-builder는 Linux/Windows에서
macOS 타깃(dmg) 빌드를 지원하지 않는다 (Apple 도구체인 필요).
그래서 이 프로젝트는 Mac에서 한 번에 빌드할 수 있게 설정만 완비해 뒀다.

```sh
# Mac에서
cd office-chat-desktop
npm install
npm run dist:mac     # dist/ 에 dmg와 zip 생성
```

- 산출물: `dist/OfficeChat-0.1.0.dmg`, `dist/OfficeChat-0.1.0-mac.zip`
  (아키텍처는 빌드한 Mac 기준 — Apple Silicon이면 arm64)
- 코드 서명·공증이 없어 Gatekeeper가 "확인되지 않은 개발자"라며 막는다.
  우회 방법 중 하나:
  - Finder에서 앱을 **우클릭(Control+클릭) → 열기 → 열기** 확인
  - 또는 터미널에서 격리 속성 제거:
    `xattr -dr com.apple.quarantine /Applications/OfficeChat.app`
- 실행 전제는 Windows와 같다 (omp 설치 + Anthropic/Codex 로그인).

## 개발 실행법

```sh
npm install
npm start            # Electron 앱 실행
npm test             # 오케스트레이션·omp 모듈 단위 테스트 (모델 호출 없음)
npm run probe        # omp 실호출 1회로 stdin 전달 방식 검증 (구독 한도 소량 사용)
```

## 패키징법

```sh
npm run dist:win-portable   # Windows portable exe만
npm run dist:win            # Windows portable + nsis 설치형
npm run dist:mac            # macOS dmg + zip (Mac에서만 가능)
```

- Windows **portable** 빌드는 `signAndEditExecutable: false` 설정 덕에
  Linux에서도 wine 없이 빌드된다 (실측 완료). 대신 exe 아이콘·버전 정보
  편집과 코드 서명은 하지 않는다 (기본 Electron 아이콘 사용).
- Windows **nsis 설치형** 빌드는 Linux에서 wine이 필요하다 (실측: wine 없으면
  실패). Windows PC에서 빌드하거나 wine을 설치한 뒤 `npm run dist:win`을 쓴다.
- 산출물은 `dist/` 폴더에 생긴다.

## 구성

- `src/main.js` — Electron 메인 프로세스, IPC 핸들러, 창 생성
- `src/preload.js` — 렌더러에 노출하는 최소 IPC API (`window.officeChat`)
- `src/orchestrator.js` — @멘션 라우팅, COO 배정, 안건당 최대 8회 제한,
  `[완료]` 종료, 히스토리 24개 제한, pending 표시 (server.py 포팅)
- `src/omp.js` — omp 실행 파일 탐지와 subprocess 호출
  (프롬프트는 **stdin**으로 전달 — 인자로 주면 omp가 stdin 대기로 멈춘다.
  print 모드 출력의 `Working...` 줄은 제거한다)
- `src/personas.json` — 페르소나 정의 (기존 프로토타입과 동일)
- `renderer/index.html` — 채팅 UI (기존 UI 재사용, HTTP 폴링 → IPC 푸시)
- `test/` — 단위 테스트와 omp 실호출 프로브

상태와 작업 폴더는 Electron `userData` 아래에 둔다:

- `<userData>/state.json` — 메시지 기록
- `<userData>/workspace/` — CODEX/AUDIT/SCOUT 작업 폴더

## 페르소나

| 이름 | 역할 | 모델 | 도구 |
|---|---|---|---|
| MUSE | COO · 조율 | anthropic/claude-fable-5-2 | 없음 (채팅 전용) |
| CODEX | 개발 | openai-codex/gpt-6.2-sol | read/edit/write/bash/grep/glob |
| AUDIT | CSO · 감사 | anthropic/claude-opus-5-5 | read/grep/glob (읽기 전용) |
| SCOUT | 리서처 | anthropic/claude-haiku-5-5 | web_search/read |

## 한계와 주의

- **구독 한도 소모**: 모델 호출은 사용자의 Anthropic·Codex 구독 한도를 쓴다.
  안건당 응답 최대 8회 제한이 있지만, 안건을 많이 던지면 그만큼 소모된다.
- **소프트 경계**: CODEX의 파일 작업은 `workspace/` 폴더 안에서 이뤄지도록
  프롬프트로 지시할 뿐, 폴더 밖 접근을 기술적으로 차단하지 않는다.
  도구 호출은 `--auto-approve`라 승인 없이 실행된다. 중요한 파일이 있는
  환경에서는 이 점을 감안할 것.
- **응답 속도**: 페르소나 응답은 안건당 약 1~2분 걸릴 수 있다 (모델 호출 순차 처리).
- **서명 없음**: Windows SmartScreen, macOS Gatekeeper 경고는 위 우회 방법으로 넘긴다.
- omp 로그인이 만료되면 페르소나 응답이 `(응답 실패: ...)`로 표시된다.
  터미널에서 `omp`를 실행해 재로그인하면 된다.
