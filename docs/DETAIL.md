![A composer tool row with the Smart continue chip lit beside the permission chip](preview.svg)

## What this plugin adds

- A **Smart continue** chip in the composer, per session.
- A result block at the end of each checked Turn.
- A settings page on the bundle's entry under **Plugins**.

## Settings page

Open **Plugins → dsh-smart-continue**. The page stores its values in `~/.dsh/smart-continue/settings.json` and applies them without restarting the Host.

- **Classifier model** — leave the base URL empty to keep the session model, or enter an OpenAI-compatible base URL, model, and API key. The policy and the six verdicts stay the same; the check also receives your latest real instruction, so “你睡醒后…” is a pause only when you asked it to stop rather than to keep working. **Test connection** checks the endpoint. The key goes to the Host credential store (`SMART_CONTINUE_API_KEY`) and is never shown again.
- **Cap** — a switch plus a number, default 3. Off means unlimited. The count clears when you send a real message or toggle the switch; harness notices (time context, background-job completion, injected instructions) and the plugin's own replies do not count. The count is persisted across DSH restarts, and a DONE, CHOICE, ACTION, PAUSE, or WAITING stop does not clear it by itself.
- **Outcome reactions** — `CONTINUE`, `DONE`, `CHOICE`, and `WAITING` can each stop or auto reply with text you type; `ACTION` always stops so a human does the restart, command, or permission grant, and `PAUSE` always stops until you come back and send your next message. The defaults are: reply to CONTINUE, stop on the rest. `CONTINUE` also covers a reply that announces more work but stops with nothing pending to wake it, and a go-ahead ending after a side question or the assistant's own implementation options; `WAITING` requires a background job, timer, or similar that is still running, not a failed launch or a finished job. Structured questions, interrupted or failed turns, classifier errors, and a missing route always stop.
- **Sound** — play a system sound, an audio file, or synthesized speech for selected stop reasons. **Play once** validates a file before saving. TTS defaults to llama.cpp: download it from GitHub, delete it, keep it up to date, point at a GGUF model/URL (plus an optional MMPROJ), and edit the launch command with `{llama}`, `{model}`, `{mmproj}`, `{text}`, and `{output}` placeholders. A custom engine is never auto-updated by the plugin.

## Safety

The switch, the classifier, and the reply run in the Host process. Subagent sessions and structured `ask_user_question` calls are never auto-answered; aborted, failed, or non-completed turns are never continued; classification errors and timeouts stop instead of guessing; an `ACTION` stop waits for a human and never auto replies, and a `PAUSE` stop waits for you to return.
