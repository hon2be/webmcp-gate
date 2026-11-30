# webmcp-gate

로그인해 둔 웹앱 탭의 도구를 Claude Code, Codex 같은 MCP 에이전트에 연결합니다. 둘 사이에 작은 로컬 중계가 있습니다. 에이전트와는 MCP(stdio)로, 탭과는 `127.0.0.1` WebSocket으로 이야기하고, 위험한 작업의 승인은 에이전트가 아니라 페이지에서 합니다.

> **상태: 시범 · 아직 배포 전.** 중계 · 탭 모듈 · 플러그인 패키징은 완성돼 있고, 가짜 탭과 독립 프로토콜 클라이언트로 끝에서 끝까지 시험했습니다. **실제 운영 앱이나 실제 브라우저에서는 확인하지 않았고**, Codex 플러그인 설치도 실제 Codex에서는 아직 해 보지 못했습니다([docs/plugins.md](docs/plugins.md)). [English](README.md)

```
에이전트 ──(MCP · stdio)──▶ 중계 ◀──(WebSocket · 127.0.0.1)── 로그인한 탭
                                                            도구 실행 · 승인은 탭에서
```

브라우저 확장 · 별도 서버 · 디버깅 포트가 필요 없습니다. 앱이 `registerTool`(WebMCP의 `document.modelContext`와 같은 모양)로 도구를 등록하면 에이전트가 찾아서 부릅니다. 통신 규약이 문서로 공개돼 있어서([docs/protocol.md](docs/protocol.md)) 페이지 쪽이 꼭 우리 클라이언트를 쓸 필요는 없습니다.

## 패키지

| 패키지 | 용도 | 설치 |
|---|---|---|
| [`@webmcp-gate/client`](packages/client) | 웹 페이지에서 쓰는 모듈. 프로토콜 말고는 의존성이 없음 | `npm i @webmcp-gate/client` |
| [`@webmcp-gate/server`](packages/server) | 중계와 `webmcp-gate` CLI | `npx -y @webmcp-gate/server <명령>` |
| [`@webmcp-gate/protocol`](packages/protocol) | 둘이 함께 쓰는 메시지 타입과 상수 (자동으로 설치됨. 직접 클라이언트를 만들 때 쓰세요) | `npm i @webmcp-gate/protocol` |

아직 npm에는 올라가 있지 않아서 지금은 체크아웃에서 쓰세요. 아래의 `webmcp-gate`는 `npx -y @webmcp-gate/server`(체크아웃에서는 `node plugins/claude/dist/cli.mjs`)를 뜻합니다.

## 빠른 시작 (데모)

```bash
npm install && npm run build
python3 -m http.server 3000        # 저장소를 서빙해야 데모가 packages/client/dist/client.browser.mjs 를 읽음
# http://localhost:3000/examples/demo-app/ 을 연다
```

다른 터미널에서:

```bash
cd examples/demo-app
node ../../plugins/claude/dist/cli.mjs trust   # 예제 설정을 승인 (아래 "설정" 참고)
claude --plugin-dir ../../plugins/claude        # 이번 실행만 플러그인을 붙여 Claude Code 시작
```

에이전트에게 "WebMCP Gate 상태 보여줘"라고 하고, 알려 준 `wgate1.<포트>.<코드>`를 페이지에 붙여넣어 Connect를 누른 뒤 `demo.addNote`를 호출해 달라고 하면 됩니다. 페이지에 승인창이 먼저 뜹니다.

## 플러그인 설치

이 저장소가 곧 마켓플레이스입니다. 공개하기 전에는 `hon2be/webmcp-gate` 자리에 체크아웃한 폴더 경로를 넣으세요.

```
# Claude Code
/plugin marketplace add hon2be/webmcp-gate
/plugin install webmcp-gate@webmcp-gate

# Codex
codex plugin marketplace add hon2be/webmcp-gate
codex plugin add webmcp-gate@webmcp-gate
```

CLI가 위 명령을 대신 실행하게 할 수도 있습니다(명령을 먼저 출력하고, `--dry-run`이면 출력만 합니다).

```bash
webmcp-gate install claude      # 또는 codex | all   (--source <경로|owner/repo> 가능)
```

체크아웃에서는 `node plugins/claude/dist/cli.mjs install all`을 쓰세요. 플러그인은 Node 20 이상만 있으면 되고 `npm install`을 하지 않습니다.

## 앱에서 쓰기

```ts
import { connectBridge } from "@webmcp-gate/client";   // 번들러 없이 <script type="module">이면 @webmcp-gate/client/browser

const host = connectBridge({ connection, signal });     // connection 은 에이전트의 status 도구가 알려 준 값
await host.registerTool({
    name: "app.items.list",
    description: "Lists items",
    annotations: { readOnlyHint: true },                 // 조회 전용 도구는 `read` 로 실행할 수 있음
    execute: async (input, { confirmLive }) => ({ ok: true, result: [] }),
});
```

자세한 내용은 [docs/integrating.md](docs/integrating.md).

## 설정

프로젝트에 `webmcp-gate.config.ts`(또는 `.mts` `.js` `.mjs`)를 두면 됩니다. `vite.config.ts`와 같은 방식입니다. 중계는 에이전트를 시작한 폴더에서 위로 올라가며 찾습니다. `webmcp-gate init`으로 만들 수 있습니다.

```ts
import type { Config } from "@webmcp-gate/server";          // 타입만 가져오므로 설치가 필요 없음

export default {
    name: "my-admin",
    origins: ["http://localhost:3000", "https://dev.example.com"],
    instructions: "app.* are tab tool names. Pass them as `name` to read or call.",
    // dir 이 없으면 꺼짐: 에이전트가 파일을 붙일 수 있는 폴더 하나 (이 파일 기준 상대 경로)
    extras: { attachFile: { dir: "./uploads", allowedTypes: [".png", ".pdf"], maxMb: 50 } },
    // 직접 만든 MCP 도구. 일반 MCP 서버와 같은 방식이고 z 는 번들된 zod 라서 import 가 필요 없음
    tools(server, bridge, z) {
        server.registerTool("list_menus", { description: "Lists menus", inputSchema: { keyword: z.string().optional() } },
            async ({ keyword }) => ({ content: [{ type: "text", text: JSON.stringify(await bridge.call("app.menu.list", { keyword })) }] }));
    },
} satisfies Config;
```

설정 파일은 코드이고 에이전트 세션이 중계를 알아서 시작하므로, **승인하기 전에는 설정이 아무 일도 하지 않습니다.** `webmcp-gate trust`로 승인합니다(파일의 실제 경로와 sha256을 `~/.webmcp-gate/trusted.json`에 저장). 파일을 고치면 다시 승인해야 합니다. 에이전트는 승인할 수 없습니다. `trust`는 MCP 도구가 아니라 터미널 명령입니다. Claude Code 안에서는 `! webmcp-gate trust`를 실행하고 서버를 다시 연결하세요. 중계는 승인한 바이트와 똑같은 복사본을 실행하므로, 설정은 **파일 하나로 끝나야** 합니다. `import type`과 `node:` 모듈만 쓸 수 있고, 읽어 보지 않은 파일이 `import`로 딸려 들어오지 못하게 하려는 것입니다. 자세한 내용은 [docs/security.md](docs/security.md#config-trust).

| 항목 | 기본값 | 뜻 |
|---|---|---|
| `name` | `webmcp-gate` | 서버 이름. 짧게 두세요. Claude Code가 도구 이름 앞에 붙이고 64자 제한이 있습니다 |
| `origins` | `http://localhost:3000`, `http://localhost:5173` | 접속을 받는 페이지 주소. `http(s)://host[:port]`만 가능하고 와일드카드 · `null` · 경로가 있으면 설정 전체가 무효입니다. 기본값을 대신합니다 |
| `instructions` | 일반 문구 | 에이전트에게 도구 이름의 뜻을 알려 주는 안내 |
| `port` / `portRange` | `41357` / `10` | 시작 포트와 시도할 개수 (에이전트 세션마다 중계가 하나씩 뜸) |
| `callTimeoutMs` | `120000` | 호출 한 번의 제한 시간 (승인 시간 포함) |
| `maxResultChars` | `100000` | 이보다 긴 결과는 자름 |
| `extras.attachFile` | 꺼짐 | `attach_file`을 켬. **`dir`이 필수**이고 없으면 도구가 꺼진 채로 `status`가 이유를 알려 줌. `allowedTypes`, `maxMb`(기본 50)도 가능. `dir`은 전용 폴더로 두고 홈 폴더나 브라우저 다운로드 폴더는 절대 쓰지 마세요 |
| `tools(server, bridge, z)` | 없음 | 직접 만든 MCP 도구 등록 |

환경 변수가 파일보다 우선합니다: `WEBMCP_GATE_ORIGINS` `WEBMCP_GATE_PORT` `WEBMCP_GATE_PORT_RANGE` `WEBMCP_GATE_TIMEOUT_MS`. `WEBMCP_GATE_CONFIG`는 파일을 고르고 `WEBMCP_GATE_HOME`은 `~/.webmcp-gate` 위치를 바꿉니다. 모든 항목은 [docs/config.md](docs/config.md).

## 에이전트가 보는 도구

페이지에 도구가 수천 개일 수 있어서 그대로 올리면 이름 길이 제한과 입력 크기에 걸립니다. 그래서 몇 개만 엽니다.

| 도구 | 하는 일 |
|---|---|
| `status` | 연결 상태와 연결 문자열 |
| `search` | 탭 도구 찾기 (낱말 · 이름 앞부분) |
| `describe` | 탭 도구 하나의 입력 형식 |
| `read` | **조회 전용** 탭 도구 실행 |
| `call` | 그 밖의 탭 도구 실행 |
| `attach_file` | `extras.attachFile.dir`이 있을 때만. 그 폴더 안의 파일을 파일 입력칸에 넣음 (페이지에서 승인) |

`read`와 `call`을 나눈 것은 조회만 에이전트에서 자동 허용할 수 있게 하려는 것입니다. `tools()`로 만든 도구가 그 위에 얹힙니다.

## 안전 장치

| 장치 | 막는 것 |
|---|---|
| `127.0.0.1`에서만 대기 | 다른 컴퓨터의 접속 |
| 허용 주소 검사 | 다른 웹페이지의 접속 |
| 세션마다 새 연결 코드(20자, 약 100비트), 증명이 5번 틀리면 1분 차단, 중계의 증명은 분당 `hello` 10번까지만 발급 | 주소 흉내, 코드 추측 (오프라인 추측은 [docs/security.md](docs/security.md#offline-guessing)) |
| 양쪽이 코드를 안다는 것만 증명하고 코드는 보내지 않음, 자동 재접속 없음 | 포트를 가로챈 프로그램이 중계 행세 |
| 사람이 승인한 뒤 중계에 한 번 더 확인 | 승인창이 떠 있는 동안 취소 · 만료된 호출의 실행 |
| 연결된 탭은 하나 | 여러 탭에 섞여 실행 |
| `expiresAt` 이후에는 탭이 실행하지 않음 | 늦은 승인 뒤의 실행 · 두 번 실행 |
| `attach_file`: 지정한 폴더 하나 안의 파일만(심볼릭 링크는 실제 위치로 확인, `../`와 이름이 비슷한 옆 폴더 거절), 허용 형식만, 숨김 파일 제외, 비밀로 보이는 이름과 글 내용 거절, 최대 20개, 페이지 승인창에 전체 경로 | 속은 에이전트가 비밀 파일을 올리는 것 |
| 위 두 검사를 끄는 스위치 없음: 허용 주소 검사와 연결 코드를 끄는 옵션 · 환경 변수가 없고 주소 와일드카드도 없음 | 설정이나 환경 변수로 인증이 실수로 약해지는 것 |
| 설정은 `webmcp-gate trust` 필요, 확인한 내용 그대로의 파일 하나로만 실행 | 받아 온 저장소의 설정이나 그것이 불러오는 도우미 파일이 읽어 보지 않은 코드를 실행하는 것 |

더 자세한 내용은 [docs/security.md](docs/security.md), 인증 요소가 어떻게 맞물리는지는 [docs/architecture.md](docs/architecture.md).

## 관련 프로젝트

브라우저 탭을 에이전트에 연결하는 프로젝트가 이미 여럿 있습니다. 아래 내용은 **2026년 12월 기준, 각 프로젝트의 README에 적힌 사실**이니 현재 동작은 각 프로젝트에서 확인하세요.

- **`@mcp-b/webmcp-local-relay`** ([WebMCP-org/npm-packages](https://github.com/WebMCP-org/npm-packages)): 로컬 MCP 중계. 임베드 스크립트가 숨은 iframe을 불러와 페이지의 `document.modelContext`를 읽습니다. `127.0.0.1` WebSocket(기본 포트 9333). origin 허용 목록의 기본값은 `*`이고, README에 origin 검사는 로컬 프로세스 인증이 아니라고 적혀 있습니다. 연결 코드나 토큰은 문서에 없습니다. 페이지 도구마다 MCP 도구로 따로 등록하고 고정 도구 네 개가 더 있으며, 여러 탭을 지원합니다. MIT.
- **`webmcp-bridge`** ([nathan-gage/webmcp-bridge](https://github.com/nathan-gage/webmcp-bridge)): CLI와 Chrome 확장. 확장이 `navigator.modelContext` 등록을 가로챕니다. `127.0.0.1`의 13100-13199 범위 WebSocket, `~/.webmcp/token`의 256비트 공유 비밀키, origin 검증, 브리지 스크립트 마켓플레이스가 있습니다.
- **`mcp-page-bridge`** ([rytsh/mcp-page-bridge](https://github.com/rytsh/mcp-page-bridge)): Go 데몬과 MV3 확장(Chrome, Firefox). 탭마다의 MCP 서버를 `label__tool` 이름으로 모으고, 페이지 도구는 `document.modelContext`(네이티브 또는 폴리필)로 받습니다. DOM 자동화 내장 도구, 토큰 · TLS · 프로필을 쓰는 선택적 원격 모드, `--upload-dir` 폴더로 제한된 파일 업로드, 팝업에서 탭별로 켜는 방식이 있습니다.
- **Chrome DevTools MCP**는 CDP로 WebMCP 도구를 다루며 디버깅 포트가 필요합니다. **Playwright MCP의 확장**은 브라우저 확장으로 기존 탭을 조종합니다.

webmcp-gate가 다른 점:

- 확장이 필요 없습니다. 페이지가 스스로 참여합니다.
- 호출마다 승인 뒤 재확인을 합니다(`confirmLive`, `expiresAt`, 취소, 늦은 승인 거절).
- 세션마다 생기는 연결 코드를 보내지 않는 상호 HMAC 증명과, 기본이 거부인 origin 검사.
- 도구가 아주 많은 앱을 위한 `search` / `describe` / `read` / `call` 메타 도구.
- 설정 파일과 trust, `registerTool`로 만드는 커스텀 MCP 도구.
- 허용 폴더 방식으로 지킨 `attach_file`.
- Claude Code와 Codex 양쪽의 플러그인 패키징.

## 로드맵

계획일 뿐이고 아직 아무것도 없습니다.

- **v0.2**
  - 감사 로그: JSONL, 메타데이터만, 권한 `0600`, `webmcp-gate logs`, 기본이 꺼짐인 `audit_tail` 도구(선택).
  - `proof` 방식의 토큰 v2: 1회용 연결 코드, N분짜리 액세스 토큰, 재사용 탐지가 있는 교체형 리프레시 토큰. 토큰은 증명의 키로만 쓰고 WebSocket에서 Bearer 토큰으로 보내지 않습니다.
- **v0.3**
  - MCP 인증 규격에 따른 OAuth 2.1 + Bearer HTTP 모드: 중계는 외부 ID 공급자가 발급한 토큰을 검증하는 리소스 서버(SDK의 `requireBearerAuth`와 보호 리소스 메타데이터)가 됩니다. 자체 인가 서버는 만들지 않습니다.
  - 서명된 도구 목록: Ed25519 또는 ES256으로 서명한 매니페스트, `kid`, 짧은 만료, 설정에 고정한 공개키, 선택적인 `requireSigned`, 실행 중에 바뀌는 도구를 위한 `unverified` 등급. `keygen`, `sign`, 검증만 제공하고 서명 서버는 만들지 않으며, 빌드 · CI 서명 방법과 KMS 서명 개념을 문서로 안내합니다.
  - `document.modelContext` 어댑터와 콘솔 스니펫.
  - 여러 탭: 모든 호출에 탭 id를 명시합니다.
- **계획 없음:** CDP 내장. `chrome-devtools-mcp`를 함께 쓰세요.

## 한계

- 같은 컴퓨터에서 같은 사용자 권한으로 도는 프로그램은 막기 어렵습니다. 연결 코드는 에이전트 대화에 보입니다.
- 탭이 돌려준 데이터는 에이전트를 거쳐 그 AI 서비스로 전송됩니다.
- 서버의 권한 검사를 대신하지 않습니다.
- 비밀 검사는 모양으로 거르는 것이라 놓칠 수 있습니다. 승인창의 경로를 보고 승인하세요.
- 파일을 직접 읽을 수 있는 에이전트는 내용을 `call`로 보낼 수 있습니다. 막는 것은 그 에이전트의 파일 읽기 권한과 앱의 승인창뿐입니다.
- 페이지가 열려 있어야 합니다. 답이 오지 않으면 실행 여부를 알 수 없고, 에이전트에게 결과를 확인하라고 알립니다.
- 증명 계산에 WebCrypto를 쓰는데, 브라우저는 https 페이지와 `localhost`에서만 이를 제공합니다. 다른 호스트에서 일반 `http`로 서비스하는 페이지는 우리 클라이언트로 증명을 계산할 수 없습니다.
- https 페이지가 `127.0.0.1`에 접속하면 Chrome이 "로컬 네트워크 접속"을 물을 수 있습니다.
- Firefox와 Safari는 시험하지 않았습니다. https 페이지에서 loopback `ws://`를 허용하는지도 확인하지 못했습니다.
- 실제 브라우저에서 돌린 시험은 없습니다. 시험은 탭 대신 Node WebSocket을 썼고, 데모 페이지와 Chrome의 권한 창은 실행해 보지 않았습니다.
- Codex 플러그인은 실제 Codex에 설치해 보지 못했습니다. 상대 경로 `cwd`가 플러그인 폴더 기준으로 풀리는지는 확인하지 못했습니다.
- 한 번에 탭 하나만 조작하며, 다른 주소의 탭은 조작하지 못합니다.

## 개발

```bash
npm install
npm test        # 타입 검사 · 빌드 · 끝에서 끝까지 시험
```

`plugins/*/dist/cli.mjs`는 **두 곳 모두 커밋합니다.** 플러그인은 폴더째 복사돼 혼자 돌아야 하기 때문입니다. 소스를 고친 뒤에는 `npm run build`를 하고 결과를 함께 커밋하세요. 배치는 [`layout.mjs`](layout.mjs)에 있고 [docs/plugins.md](docs/plugins.md)에 설명했습니다.

| 경로 | 내용 |
|---|---|
| `packages/protocol/` | 메시지 모양과 상수 ([docs/protocol.md](docs/protocol.md)) |
| `packages/client/` | 탭이 쓰는 모듈 |
| `packages/server/src/server/` | 중계 · CLI |
| `packages/server/src/auth/` | 인증 방식(`proof`, `process`), 레지스트리, 전송 가드 |
| `packages/server/src/config/` | 설정 타입 · 로딩 · 승인 |
| `packages/server/src/extras/` | 선택 도구 (`attach_file`) |
| `plugins/claude` `plugins/codex` | 두 플러그인 |
| `.claude-plugin/` `.agents/plugins/` | 에이전트별 마켓플레이스 파일 |
| `examples/demo-app/` | 시험해 볼 페이지와 설정 |
| `test/` | 빌드된 번들을 대상으로 한 끝에서 끝까지 시험 (독립 프로토콜 클라이언트 포함) |

MIT 라이선스입니다.

이 프로젝트가 도움이 되었다면 저장소에 스타를 눌러 주세요. 다른 분들이 찾는 데 도움이 됩니다.
