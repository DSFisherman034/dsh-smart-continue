# dsh-smart-continue

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin that adds a **per-session «Smart continue» switch** to the composer. While it is on, every time the agent stops, a host-side DeepSeek check decides whether the agent is asking *"shall I continue?"* — if it is, DSH answers `继续` automatically; if the task is finished, it stops.

Most auto-continue plugins are driven by rounds, timers, or errors. This one is driven by **what the last message actually means**: it never keeps a finished task burning tokens.

## What it does

- A small **Smart continue** chip sits right of the permission chip in the composer, **per session**.
- When that session's agent reaches `idle`, the last assistant message is classified by the session's own model route into one of three outcomes:

  | Verdict | Meaning | Action |
  |---|---|---|
  | `CONTINUE` | Asks for a go-ahead, or hands the continue-or-stop decision back to you (`要不要继续由你说`, `whether to continue is up to you`) | Sends the user message «继续» |
  | `DONE` | Reports completion, summarizes, nothing left to do | Stops. The chain ends |
  | `WAIT` | Needs a choice, missing data, a risky confirmation, or reports a blocker | Stops and waits for you |
  | `WAITING` | Paused for a background job, monitor, timer, or notification to wake it — no action needed | Stops; the agent wakes itself |

  The latest Turn's block also carries a **Recheck** action, shown only when that reply was long enough to be truncated: it re-judges the reply with its whole text and keeps the next 5 checks on full text. Short replies pay nothing extra, the button is disabled after it answers, and a repeated check of the same reply reuses the stored verdict instead of calling the model again.

- A small block at the tail of every checked Turn shows the outcome — «已自动输入「继续」» (blue), «任务已完成» (green), or the fixed reason it did not continue.

### Fixed reasons

| Code | Shown as |
|---|---|
| `replied` | 已自动输入「继续」 |
| `done` | 任务已完成 |
| `needs_action` | 需要你操作或决定 |
| `waiting` | 等待后台任务自己唤醒（无需你操作） |
| `error` | 检查请求出错 |
| `timeout` | 检查超时 |
| `cap` | 已达到连续自动回复上限 |
| `turn` | 本回合异常结束 |
| `question` | 等待你回答提问 |
| `no_route` | 没有可用的模型路由 |
| `off` | 智能继续已关闭 |
| `superseded` | 你已发来新的消息 |
| `unknown` | 未知原因 |

### Safety guards

- Subagent sessions are never auto-answered.
- Structured `ask_user_question` calls are never auto-answered.
- A turn you stopped yourself shows no block at all: the plugin made no decision.
- Aborted, failed, or non-completed turns are never continued.
- A classification error or timeout always **stops** (never guesses).
- At most **3 consecutive automatic replies** per session (`maxAutoContinues`).
- The check aborts if you send a real message while it is running.
- The answer is an ordinary user message (`agent.followup` with `source.kind = "smart-continue"`), so it appears in the transcript like any other prompt.

### Works with browser tabs closed

The switch, the classifier, and the reply all live in the **host process**. Closing every browser tab does not stop it: the switch is stored per session in `~/.dsh/smart-continue/sessions.json`, and the decision history in `~/.dsh/smart-continue/decisions.json`.

## Install

Published on npm as [`dsh-smart-continue`](https://www.npmjs.com/package/dsh-smart-continue):

```sh
dsh plugin --profile <profile> add dsh-smart-continue
```

In the Web UI: **Plugins → Add plugin**, then enter one of:

```
dsh-smart-continue
github:DSFisherman034/dsh-smart-continue
/absolute/path/to/dsh-smart-continue
```

After installing, **refresh the page** so the composer chip and the Turn-tail block load.

## Usage

1. Open the session you want to run unattended.
2. Click **Smart continue** next to the permission chip. It only applies to that session.
3. Leave it. When the agent pauses to ask whether to continue, DSH answers `继续`; when it finishes, it stays finished.
4. Click the chip again to stop.

Each session has its own switch — turning it on in one conversation does not affect the others.

## Configuration

The bundle row in `cordis.patch.yml` accepts:

```yaml
- id: smart-continue
  name: 'dsh-smart-continue'
  config:
    reply: '继续'          # the message sent when continuation is approved
    maxAutoContinues: 3    # consecutive automatic replies per session; 0 = unlimited
    # provider: deepseek-account   # optional fixed classifier route
    # model: deepseek-flash        # defaults to the session's current route
```

## How it works

- Host plugin listens on `agent/status` for every live agent and acts only when that session's switch is on.
- On `idle`, it sends the last assistant message to `ctx.llm.stream()` with a fixed three-way policy, at temperature 0, capped at ~25 s.
- `CONTINUE` appends a user message via `agent.followup()`; `DONE` and `WAIT` record a decision and stop.
- Two authenticated same-origin routes connect the UI to the host:
  - `GET/POST /plugins/smart-continue/state` — the per-session switch
  - `GET /plugins/smart-continue/decisions?sessionId=…` — the decision history
- A `conversation.chat.turnTail` entry renders the outcome block; the chip is a `conversation.input.left` entry.

## Differences from other auto-continue plugins

| | Trigger | Stops on |
|---|---|---|
| This plugin | Semantic verdict on the last message | Completion, choices, blockers, errors |
| Goal rounds (`dsh-goal`) | An active goal | Goal completion / round cap |
| Ralph (`dsh-tool-ralph`) | A fresh-agent loop | Round cap / blocker |
| Round/timer plugins | Every N seconds or every turn | Round budget only |

## Limitations

- The host process must stay running. Closing the browser is fine; quitting DSH is not.
- Every stop costs one extra small model request.
- The classifier can misread genuinely ambiguous endings; the Turn-tail block always shows what it decided, and `WAIT` is the safe default.
- The UI ships English and Chinese copy only.

## License

MIT © 2026 DSFisherman034 — see [LICENSE](LICENSE).

## Credits

Designed, specified, and reviewed by [DSFisherman034](https://github.com/DSFisherman034).
The code was written with assistance from DeepSeek Harness (`dsh`) and the DeepSeek
models it runs; the copyright holder is the human maintainer, who is responsible for
what ships.

## 中文简介

给 DSH 加一个**按会话**的「智能继续」开关：agent 每次停下来，用该会话自己的模型判断最后一条消息是在征求继续（`CONTINUE`）、已经做完（`DONE`）还是要你操作（`WAIT`）。只有 `CONTINUE` 才会自动回「继续」，`DONE` 立即停手，不会出现“做完了还在烧 token”的循环。每个检查过的回合末尾会显示一块结果和固定原因。开关和记录都在宿主磁盘里，关掉浏览器标签页也照常按会话运行。
