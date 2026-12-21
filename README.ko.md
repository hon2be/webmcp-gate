# webmcp-gate

[![hon2be/webmcp-gate MCP server](https://glama.ai/mcp/servers/hon2be/webmcp-gate/badges/score.svg)](https://glama.ai/mcp/servers/hon2be/webmcp-gate)

로그인해 둔 웹앱의 도구를 에이전트가 안전하게 쓰게 합니다.

작은 로컬 중계가 페이지와 Claude Code · Codex 같은 MCP 에이전트를 잇습니다. 위험한 작업의 승인은 에이전트가 아니라 사람이 페이지에서 합니다. 브라우저 확장은 필요 없습니다. [English](README.md)

![webmcp-gate 시연: 에이전트가 페이지의 메모를 읽고 삭제를 요청하면 사람이 페이지에서 승인하고, 거절한 삭제는 막힙니다](docs/assets/demo.gif)

*[`examples/02-approval`](examples/02-approval)을 실제로 돌린 장면입니다. 에이전트 쪽은 스크립트로 만든 MCP 클라이언트입니다. 대화상자는 headless Chrome이 캡처하지 못해서 브라우저의 실제 대화상자 내용을 다시 그렸습니다.*

```
에이전트 ──(MCP · stdio)──▶ 중계 ◀──(WebSocket · 127.0.0.1)── 로그인한 탭
                                                            도구 실행 · 승인은 탭에서
```

> **버전 `0.1.0`**. macOS의 headless Chrome, 실제 Codex 세션, 실제 Claude Code 세션(읽기 전용 호출)에서 시험했습니다. 운영 앱과 다른 브라우저는 아직입니다. [확인한 것](docs/status.md) (영문)

## 특징

- 탭 연결에 한 번만 쓰는 5분 유효 연결 코드. 코드는 보내지 않고 양쪽이 아는지만 증명합니다.
- 접속을 허용할 주소를 하나씩 지정합니다. 와일드카드도, 끄는 스위치도 없습니다.
- 위험한 작업은 사람이 페이지에서 승인하고, 승인 뒤 중계가 호출을 다시 확인합니다.
- 도구가 수천 개여도 에이전트는 `search`, `describe`, `read`, `call`로 다룹니다.
- 설정 파일에서 `registerTool`로 나만의 MCP 도구를 추가합니다.

## 써 보기

```bash
git clone https://github.com/hon2be/webmcp-gate && cd webmcp-gate
npm install && npm run build
node examples/serve.mjs 01-hello        # 페이지: http://localhost:3000
```

다른 터미널에서:

```bash
cd examples/01-hello/server
node ../../../plugins/claude/dist/cli.mjs trust   # 예제 설정 승인
claude --plugin-dir ../../../plugins/claude
```

"webmcp-gate 상태 보여 줘"라고 한 뒤, 나온 `wgate1.…` 문자열을 페이지에 붙여넣고 **Connect**를 누르세요. 그다음 에이전트에게 `demo.echo`를 읽으라고 하면 됩니다. 승인 창은 [`examples/02-approval`](examples/02-approval)에서 볼 수 있습니다.

[Session Loop](examples/03-session-loop)에서는 두 마디를 연주하면 밴드가 합류하고, 완성된 합주를 WAV로 내려받을 수 있습니다.

## 플러그인 설치

```
# Claude Code
/plugin marketplace add hon2be/webmcp-gate
/plugin install webmcp-gate@webmcp-gate

# Codex
codex plugin marketplace add hon2be/webmcp-gate
codex plugin add webmcp-gate@webmcp-gate
```

또는 `npx -y @webmcp-gate/server install claude`(`codex`, `all`)를 실행하세요. Node 20 이상이면 됩니다.

## 내 앱에서 쓰기

```bash
npm i @webmcp-gate/client
```

```ts
import { connectBridge } from "@webmcp-gate/client";

const host = connectBridge({ connection });   // 에이전트의 `status` 도구가 보여 주는 문자열
await host.registerTool({
    name: "app.items.list",
    description: "항목 목록",
    annotations: { readOnlyHint: true },       // 읽기 전용 도구는 `read`로 실행됨
    execute: async () => ({ ok: true, result: [] }),
});
```

자세한 설명은 [docs/integrating.md](docs/integrating.md)(영문)에 있습니다. 통신 규약이 공개돼 있어서([docs/protocol.md](docs/protocol.md)) 직접 클라이언트를 만들어도 됩니다.

패키지: `@webmcp-gate/client`(페이지), `@webmcp-gate/server`(중계와 CLI), `@webmcp-gate/protocol`(공통 타입). `client` · `server` · `protocol` · `hooks` 는 `0.4.0`, `a2ui` 는 `0.2.2`입니다. 1.0 미만이라 마이너 버전 사이에 API가 바뀔 수 있습니다. MCP 설정에는 정확한 버전(`@webmcp-gate/server@0.4.0`)을 고정하세요. 버전 없이 `npx -y`를 쓰면 최신 버전을 받습니다.

## 설정

프로젝트에 `webmcp-gate.config.ts`를 둡니다(`vite.config.ts`처럼). `webmcp-gate init`이 만들어 줍니다.

```ts
import type { Config } from "@webmcp-gate/server";

export default {
    origins: ["http://localhost:3000"],
    tools(server, bridge, z) {              // 나만의 MCP 도구
        server.registerTool("list_menus", { description: "메뉴 목록", inputSchema: { keyword: z.string().optional() } },
            async ({ keyword }) => ({ content: [{ type: "text", text: JSON.stringify(await bridge.call("app.menu.list", { keyword })) }] }));
    },
} satisfies Config;
```

설정 파일은 코드라서 `webmcp-gate trust`로 승인해야만 실행됩니다. 에이전트는 승인할 수 없습니다. 모든 항목은 [docs/config.md](docs/config.md)(영문)에 있습니다.

브라우저 탭을 에이전트 화면에서 확인하고 승인하는 절차는 [탭 연결 승인 기술 문서](docs/tab-approval.ko.md)에 있습니다.

## 앱 하나를 명령 한 줄로

허용할 주소와 첨부 폴더만 정하면 되는 앱은, 명령 하나가 플러그인을 설치하고 그 값으로 `~/webmcp-gate.config.mjs`를 써서 승인까지 합니다.

```
npx -y @webmcp-gate/server@0.4.0 install codex --origin https://app.example.com --attach ~/app-uploads
```

`codex` 대신 `claude`나 `all`을 쓸 수 있습니다. 끝나면 에이전트를 다시 켜세요.

## 에이전트가 보는 도구

| 도구 | 하는 일 |
|---|---|
| `status` | 상태와 연결 문자열 |
| `copy_connection` | 연결 문자열을 클립보드에 복사. 에이전트가 화면에 안 보여 줄 때 |
| `search` | 페이지 도구 찾기 |
| `describe` | 도구 하나의 입력 모양 |
| `read` | 읽기 전용 페이지 도구 실행 |
| `call` | 그 밖의 페이지 도구 실행 |
| `ask` | 모든 탭에 같은 주제(`state.<주제>`)를 물어 답을 나란히 보여 줌 |
| `attach_file` | 선택 기능. 허용한 폴더 하나의 파일을 첨부 |

## 여러 창과 여러 탭

```
에이전트 창 A ──stdio──▶ 릴레이 A :41357 ─┬─ 탭 3f2a… "editor"   (탭마다 소켓 1개)
                                           └─ 탭 9c1d… "preview"  (탭마다 소켓 1개)
에이전트 창 B ──stdio──▶ 릴레이 B :41358 ──── 탭 77b0…           (탭마다 소켓 1개)
```

- 에이전트 세션마다 릴레이 프로세스 1개, 탭마다 소켓 1개입니다. 탭이 늘면 소켓이 늘 뿐 프로세스는 늘지 않습니다(릴레이당 최대 20개).
- 탭 id 는 릴레이가 만드는 UUID 입니다. 페이지는 `label` 과 `kind` 로 스스로 이름을 붙일 수 있고, `origin` 은 릴레이가 직접 기록합니다.
- `call` 은 앞선 호출을 기다립니다(`ordering` 으로 탭·origin·릴레이 단위 선택). `read` 는 기다리지 않습니다.

릴레이 내부와 메시지 흐름: [docs/architecture.md](docs/architecture.md#inside-the-relay)

## 안전 장치

- `127.0.0.1`에서만 대기하고, 지정한 주소의 페이지만 접속할 수 있습니다.
- 탭 연결마다 일회용 20자 연결 코드(약 100비트)를 쓰고, 틀린 시도는 횟수를 제한합니다.
- 승인은 페이지에서 하고, 승인 뒤 중계가 호출을 다시 확인합니다.
- 탭 여러 개와 에이전트 세션 여러 개를 동시에 연결할 수 있습니다. 연결마다 사람이 코드를 붙여넣어야 하고, 한 중계에 탭이 여럿이면 호출할 때 어느 탭인지(`tab`) 정해야 합니다.
- `attach_file`은 폴더를 지정해야 켜지고, 그 폴더 밖은 읽지 않습니다.
- 설정은 `trust` 뒤에만, 파일 하나로 실행됩니다.
- 결과 · 오류 · 로그 · 승인 문구에서 토큰과 비밀값은 언제나 가려집니다. 훅은 호출을 더 엄격하게만 만들 수 있습니다. [docs/hooks.md](docs/hooks.md)(영문)

자세한 내용과 한계는 [docs/security.md](docs/security.md)(영문)에 있습니다.

## 더 보기

[자주 묻는 질문](docs/faq.md)(영문) · [확인한 것](docs/status.md) · [비슷한 프로젝트](docs/related-work.md) · [로드맵](docs/roadmap.md) · [구조](docs/architecture.md) · [변경 내역](CHANGELOG.md) · [훅과 마스킹](docs/hooks.md) · [플러그인](docs/plugins.md) · [개인정보](docs/privacy.md) (모두 영문)

## 개발

```bash
npm install
npm test        # 타입 검사 · 빌드 · 끝에서 끝까지 시험
```

`plugins/*/dist/cli.mjs`는 **커밋합니다**(두 벌). 플러그인은 폴더째 복사되어 혼자 실행되기 때문입니다. 소스를 고친 뒤에는 `npm run build`를 하고 결과를 함께 커밋하세요.

MIT 라이선스입니다.

이 프로젝트가 도움이 되었다면 저장소에 스타를 눌러 주세요. 다른 분들이 찾는 데 도움이 됩니다.
