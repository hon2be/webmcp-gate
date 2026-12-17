# @webmcp-gate/hooks

Lifecycle hooks and a fail-closed secret masker for tool calls of [webmcp-gate](https://github.com/hon2be/webmcp-gate). No dependencies, no Node or DOM types: it runs in a page, a worker and a relay. Full guide: [docs/hooks.md](https://github.com/hon2be/webmcp-gate/blob/main/docs/hooks.md).

한국어: 도구 호출 전후에 끼우는 수명주기 훅과, 토큰·비밀값을 가리는 마스킹 함수 모음입니다. 의존성이 없고 브라우저와 Node 에서 같이 씁니다. 훅은 호출을 더 엄격하게만 만들 수 있습니다.

```
npm i @webmcp-gate/hooks
```

## Stages

| Stage | When | Can |
|---|---|---|
| `session-start` / `session-end` | a tab connects / leaves | observe |
| `tool-register` | a tool is listed | refuse = hide it |
| `pre-call` | a call arrives | refuse, ask a person (`approve`), change input |
| `pre-approval` / `post-approval` | before / after a person is asked | refuse, change the question |
| `pre-execute` | just before it is sent | refuse, change input |
| `post-execute` | the answer is back | refuse (withhold), replace the result |
| `on-refuse` / `on-error` / `on-handover` | something refused / failed / went to the person | observe |

## Use

```ts
import { createHookRuntime, createMasker, refuse } from "@webmcp-gate/hooks";

const masker = createMasker({ mask: "[masked]" });
const hooks = createHookRuntime({ mask: (value) => masker.maskValueSafe(value) });
hooks.register({ name: "no-writes", stage: "pre-call", match: { effect: ["write"] }, run: () => refuse("read only here") });
const before = await hooks.run("pre-call", { tool: { name: "app.save", kind: "tab", effect: "write" }, input: {} });
if (before.refused !== undefined) throw new Error(before.refused);
```

```ts
import { createMasker } from "@webmcp-gate/hooks/mask"; // the masker alone

const masker = createMasker({ maxText: 4000, maxTotal: 200_000 });
masker.maskTextSafe("GET /x?token=abc123&id=7");           // "GET /x?token=[masked]&id=7"
masker.maskValueSafe({ user: "a", accessToken: "eyJ…" });   // { user: "a", accessToken: "[masked]" }
```

## Safety rules

- A user hook that throws or times out is skipped and recorded. A core hook (`registerCore`) that fails refuses the call.
- A core hook cannot be switched off or removed, and a user hook cannot run behind it.
- Hooks can only make a call stricter; checks outside the hooks (origin, pairing code, a person's approval) stay as they are.
- Masking never throws outward: `*Safe` functions hide the whole value on any error.

## Masker limits

- It hides JWTs, `Bearer`/`Authorization`/`Cookie`, values of secret-looking keys (any nesting, escaping, percent-encoding), and **any run of 32+ letters/digits/`_`/`-`** (over-masking on purpose). Shown: UUIDs, file names with a known extension made of plain words, and the value of an `id` key in an object given to `maskValue` when it is one plain identifier (≤64 chars). In free text a 32+ run is always hidden, so show targets as separate fields.
- It edits the text in place and never parses and re-writes it.
- Text over `hardLimit` (50,000) is masked in windows and keeps its size. `maxText`, `maxItems`, `maxDepth` and `maxTotal` cut what you ask it to, after masking.
- It cannot know a secret that has no key and is shorter than 32 characters.
