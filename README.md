# dsh-smart-continue

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin that adds a **per-session «Smart continue» switch** to the composer. While it is on, every time the agent stops, a host-side check decides whether the agent is asking *"shall I continue?"* — if it is, DSH answers `继续` automatically; if the task is finished, it stops.

Most auto-continue plugins are driven by rounds, timers, or errors. This one is driven by **what the last message actually means**: it never keeps a finished task burning tokens.

## What it does

- A small **Smart continue** chip sits right of the permission chip in the composer, **per session**.
- When that session's agent reaches `idle`, the last assistant message is classified — together with your latest real instruction — into one of six outcomes:

  | Verdict | Meaning | Default action |
  |---|---|---|
  | `CONTINUE` | Asks for a go-ahead, hands the continue-or-stop decision back to you (`要不要继续由你说`, `whether to continue is up to you`), announces it will proceed but stops with nothing pending to wake it (`接下来我会继续…`), or ends with a go-ahead after a side question or its own implementation options | Sends the configured reply (`继续`) |
  | `DONE` | Reports completion, summarizes, nothing left to do | Stops. The chain ends |
  | `CHOICE` | Needs you to pick between named options that are yours to decide, supply missing data, confirm a risky step, or make a decision only you can make — a reply settles it (`现在有两条路得你拍板：1… 2（推荐）`, `说个「做」我就从 1 开始做`) | Stops and waits for your choice (auto reply is allowed, e.g. `你自己选`) |
  | `ACTION` | Needs you to do something yourself: restart DSH, run a command in your terminal, grant sudo/access, plug in hardware — a reply cannot unblock it (`坏消息，修坏了，得你重启`, `跑一下这个脚本`) | Always stops until a human acts (no auto reply) |
  | `PAUSE` | You arranged a pause: you said you were sleeping or stepping away, and the agent asks you to tell it when you're back (`你睡醒后说一声`) — no go-ahead is wanted while you're gone | Always stops until your next message (no auto reply) |
  | `WAITING` | Paused for a background job, monitor, timer, or notification that is still pending and will wake it — no action needed. A failed/finished launch or merely planning the next step is not WAITING | Stops; the agent wakes itself |

  `PAUSE` is decided from your instruction, not from the words “你睡醒后…” alone: after «我睡觉去了，不能挂着屏幕，能停的时候尽快停» a closing like «你睡醒后我会做xxx» is a pause, while after «我睡觉去了，一直做，明天早上我看结果» the same closing is `DONE` (the report is ready) or `CHOICE` (the agent wants your judgment), not a pause.

  `WAITING` needs something actually pending: a launch that failed or a background job that already finished does not wake anything, and an assistant that says «接下来我会继续…» but stops without a pending wake is `CONTINUE`.

  `CONTINUE` is judged by the closing ask: if a message asks you to confirm a side detail or lists the assistant's own implementation options («把 A 改成 ret，或者把 B 空转»), then ends with «要我直接做 v3 一轮吗？», it is `CONTINUE` — the alternatives are the assistant's to pick, and «继续» is the valid reply.

  The latest Turn's block also carries a **Recheck** action, shown only when that reply was long enough to be truncated: it re-judges the reply with its whole text and keeps the next 5 checks on full text.

- A small block at the tail of every checked Turn shows the outcome — «已自动输入「继续」» (blue), «任务已完成» (green), or the fixed reason it did not continue.

## Settings page

Open **Plugins** in the sidebar, choose **dsh-smart-continue**, and use the configuration section on the bundle page (below its description). The same settings are also written to `~/.dsh/smart-continue/settings.json`; the bundle row's `config` is only the initial default.

Everything on this page is Host-side, so it keeps working with every browser tab closed.

### Use another model for the check

Leave **Base URL** empty to keep using the session's own model. Fill in an OpenAI-compatible **Base URL**, **model**, and **API key** to send the exact same classification prompt to any other model. The policy, the six verdicts, the timeout, and the stopping behaviour do not change. The key is stored in the Host credential store as `SMART_CONTINUE_API_KEY` (masked, never read back by the page); on a profile without a credential store it falls back to the owner-only settings file. **Test connection** probes the endpoint before saving.

### Limit consecutive auto replies

The cap is now a switch plus a number:

- off — no limit;
- on — stop after N consecutive automatic replies, default **3**.

**When does the count reset?** The count is per session, kept in `sessions.json`, and resets to `0` in exactly these cases:

1. the last user-role message that matters is a **real message from you** rather than one written by this plugin or a harness notice (time context, background-job completion, injected instructions); your next message always clears the count;
2. the composer switch is toggled.

A `DONE`, `CHOICE`, `ACTION`, `PAUSE`, or `WAITING` stop does **not** clear the count by itself, and restarting DSH does **not** reset it: the count is persisted so a restart cannot be used to bypass the cap. If the agent later resumes on its own without a real message from you, the chain continues; the next human message clears it. On an upgrade from a version that did not persist the count, a last auto-reply counts as `1`. The Turn tail shows `cap` when the limit stops a check.

### What each outcome does

Every classified outcome except `ACTION` and `PAUSE` can **auto reply** or **stop and wait**. The defaults preserve the original behaviour:

| Outcome | Default |
|---|---|
| `CONTINUE` | Auto reply `继续` |
| `DONE` | Stop |
| `CHOICE` | Stop |
| `ACTION` | Stop (always — a reply cannot do the operation) |
| `PAUSE` | Stop (always — resumes when you send your next message) |
| `WAITING` | Stop |

Choosing auto reply for `DONE`, `CHOICE`, or `WAITING` reveals a free-text field; nothing is pre-filled. A typical `CHOICE` reply is «我看不懂，你自己选一个吧，给我结果就行了». `ACTION` and `PAUSE` have no reaction control: the work resumes after you restart, run the command, or grant the access it asked for, or — for a pause — after you send your next message. Structured `ask_user_question` calls, aborted/failed turns, classifier errors, timeouts, and a missing model route always stop without replying.

### Sound and text to speech

Turn on **Play a sound when it stops** and pick the reasons that should ring. The sound is played by the Host process, not the browser.

- **System sound** — the built-in sounds of the current OS (`/System/Library/Sounds` on macOS, freedesktop sounds on Linux, `%WINDIR%\Media` on Windows).
- **Audio file** — an absolute path. **Play once** validates readability and plays it before you save, so a missing file, permissions problem, or broken format is reported immediately.
- **Text to speech** — enter any text; it is synthesized when the agent stops.
  - Default engine: **llama.cpp**. **Download llama.cpp** fetches the latest build for this machine from GitHub into `~/.dsh/smart-continue/llama`; once installed, **Delete llama.cpp** and **Keep llama.cpp up to date** appear. Auto-update only applies to this built-in engine.
  - **GGUF model** — a local path or URL (downloaded into the plugin cache). An optional **MMPROJ / vocoder** file is supported for models that need a second file. With both empty, the default command uses `llama-tts -hf ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF`, which lets llama.cpp fetch its reference model.
  - **Custom command** — for any other inference engine. Write the launch command yourself; the plugin runs it. Placeholders `{llama}`, `{model}`, `{mmproj}`, `{text}`, `{output}` are shell-quoted automatically, and the environment carries `SMART_CONTINUE_TEXT`, `SMART_CONTINUE_TEXT_FILE`, `SMART_CONTINUE_MODEL`, `SMART_CONTINUE_MMPROJ`, `SMART_CONTINUE_OUTPUT`, and `SMART_CONTINUE_LLAMA`. The command must write the audio file to `SMART_CONTINUE_OUTPUT`/`{output}`. A custom engine is never downloaded or auto-updated by the plugin.
  - **Synthesize and play** tests the whole path with the current draft before saving and shows the command's error output if it fails.

### Fixed reasons

| Code | Shown as |
|---|---|
| `replied` | 已自动输入「…」 |
| `done` | 任务已完成 |
| `needs_choice` | 需要你选择（回复选项即可） |
| `needs_action` | 需要你手动操作（重启、运行命令或提权） |
| `user_pause` | 你安排了暂停（回来后再继续） |
| `waiting` | 等待后台任务自己唤醒（无需你操作） |
| `configured_stop` | 按你的场景设置停止 |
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
- A `needs_action` stop never auto replies: only a human can restart the Host, run a command, or grant access.
- A `user_pause` stop never auto replies: only your next message resumes it, even if the reply also offered more work.
- The cap can limit consecutive automatic replies per session.
- The check aborts if you send a real message while it is running.
- The answer is an ordinary user message (`agent.followup` with `source.kind = "smart-continue"`), so it appears in the transcript like any other prompt.
- Classifier context skips harness notices and the plugin's own replies, so an automatic «继续» and a background-job notice never hide your latest real instruction.

### Works with browser tabs closed

The switch, the classifier, the settings, and the reply all live in the **host process**. Closing every browser tab does not stop it: the switch is stored per session in `~/.dsh/smart-continue/sessions.json`, the history in `~/.dsh/smart-continue/decisions.json`, and the settings in `~/.dsh/smart-continue/settings.json`.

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

After installing, **refresh the page** so the composer chip, the Turn-tail block, and the settings page load.

## Usage

1. Open the session you want to run unattended.
2. Click **Smart continue** next to the permission chip. It only applies to that session.
3. Leave it. When the agent pauses to ask whether to continue, DSH answers with your configured reply; when it finishes, it stays finished.
4. Click the chip again to stop.
5. To change the model, cap, per-outcome reactions, or sound, open **Plugins → dsh-smart-continue**.

Each session has its own switch — turning it on in one conversation does not affect the others. The settings themselves are global to the profile.

## Configuration

The bundle row in `cordis.patch.yml` only carries the initial defaults:

```yaml
- id: smart-continue
  name: 'dsh-smart-continue'
  config:
    reply: '继续'          # initial default for the CONTINUE branch
    maxAutoContinues: 3    # initial cap; 0 starts with the cap off
    # provider: deepseek-account   # optional fixed classifier route
    # model: deepseek-flash        # defaults to the session's current route
```

Changing those values fills defaults for a profile that has no saved settings yet. Once you save on the settings page, the page's values win. A custom Base URL configured there wins over `provider`/`model`.

## How it works

- Host plugin listens on `agent/status` for every live agent and acts only when that session's switch is on.
- On `idle`, it sends the last assistant message and your latest real instruction to the configured classifier (the session route by default, or the OpenAI-compatible endpoint) with a fixed six-way policy, at temperature 0, capped at ~25 s. Harness notices (time context, background-job completion, injected instructions) are not user instructions and are left out.
- The configured reaction appends a user message via `agent.followup()` or records a stop.
- Owner-authenticated same-origin routes connect the UI to the host:
  - `GET/POST /plugins/smart-continue/state` — the per-session switch
  - `GET /plugins/smart-continue/decisions?sessionId=…` — the decision history
  - `GET/POST /plugins/smart-continue/settings` — the settings page
  - `POST /plugins/smart-continue/sound/test` — validate and play a draft sound
  - `GET /plugins/smart-continue/tts`, `POST …/tts/download|delete|test` — llama.cpp and TTS state
  - `POST /plugins/smart-continue/classifier/test` — probe the custom endpoint
  - `POST /plugins/smart-continue/recheck` — full-text recheck
- A `conversation.chat.turnTail` entry renders the outcome block; the chip is a `conversation.input.left` entry. The settings page is a `plugins.bundle.config` entry on the bundle's Plugins page.

## Differences from other auto-continue plugins

| | Trigger | Stops on |
|---|---|---|
| This plugin | Semantic verdict on the last message | Your per-outcome setting (defaults: completion, choices, blockers, errors) |
| Goal rounds (`dsh-goal`) | An active goal | Goal completion / round cap |
| Ralph (`dsh-tool-ralph`) | A fresh-agent loop | Round cap / blocker |
| Round/timer plugins | Every N seconds or every turn | Round budget only |

## Limitations

- The host process must stay running. Closing the browser is fine; quitting DSH is not.
- Every stop costs one extra small model request.
- The classifier can misread genuinely ambiguous endings; the Turn-tail block always shows what it decided, and `CHOICE` is the safe default (an unparseable verdict is treated as a choice).
- TTS quality and speed depend on the model and machine; the plugin only runs the command and plays the resulting file.
- Auto-update and the download/delete buttons exist only for the built-in llama.cpp engine. A custom engine is the user's responsibility.
- Audio playback needs the platform player (`afplay` on macOS; `paplay`, `pw-play`, `canberra-gtk-play`, `aplay`, or `ffplay` on Linux; PowerShell on Windows); a missing player is reported by **Play once**.
- The UI ships English and Chinese copy only.

## License

MIT © 2026 DSFisherman034 — see [LICENSE](LICENSE).

## Credits

Designed, specified, and reviewed by [DSFisherman034](https://github.com/DSFisherman034).
The code was written with assistance from DeepSeek Harness (`dsh`) and the DeepSeek
models it runs; the copyright holder is the human maintainer, who is responsible for
what ships.

## 中文简介

给 DSH 加一个**按会话**的「智能继续」开关：agent 每次停下来，用该会话自己的模型（或你配置的任意 OpenAI 兼容模型）判断最后一条消息是在征求继续（`CONTINUE`）、已经做完（`DONE`）、需要你选择（`CHOICE`）、需要你手动操作（`ACTION`）、你安排了暂停（`PAUSE`）还是等后台叫醒（`WAITING`）。选择和等待可以配置成自动回复；需要你操作、或你已安排暂停时必须等你本人，永远停止；默认保持原来的行为：征求继续就回「继续」，其余停止。连续自动回复默认最多 3 次，可关闭或改数字；计数在你发真实消息或切换开关时清零，重启 DSH 不会清零。停下来时还可以播放系统音效、指定音频文件，或用 llama.cpp / 自定义命令做 TTS。所有设置都在 **插件页 → dsh-smart-continue** 的配置区，开关和记录在宿主磁盘里，关掉浏览器标签页也照常按会话运行。
