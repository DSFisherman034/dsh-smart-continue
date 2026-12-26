/**
 * The small classification request behind Smart continue.
 *
 * The default route is the Session's own model through `ctx.llm.stream()`.
 * When the user configures an OpenAI-compatible endpoint in the settings page,
 * the exact same policy and parsing are sent there instead — the verdict
 * vocabulary and the stopping behaviour do not change.
 * @module dsh-smart-continue/classifier
 */

/** Fixed classifier policy: six outcomes, including a user-arranged pause. */
export const POLICY = [
  'You classify the assistant\'s last message in a coding-agent conversation.',
  'You are shown the user\'s latest real instruction, when there is one, followed',
  'by the assistant message. The user\'s instruction decides whether the assistant',
  'is pausing at the user\'s request or continuing work the user asked for. Judge',
  'the assistant\'s ending: an instruction from earlier in the conversation, or a',
  'background job that has finished, is not by itself a request for the user to act.',
  '',
  'Answer with exactly one word: CONTINUE, DONE, CHOICE, ACTION, PAUSE, or WAITING.',
  '',
  'CONTINUE — the assistant pauses and leaves the next move to the user, and the',
  'only real alternatives are "keep going" or "stop". This includes explicit go-ahead',
  'requests ("I have an idea…, shall I continue?", "要我继续吗？") and messages that end',
  'by handing the continue-or-stop decision back to the user ("要不要继续由你说",',
  '"whether to continue is up to you", "I have stopped everything; say the word").',
  'Judge the ending: when the last sentence offers only "keep going or stop", answer',
  'CONTINUE even if earlier sentences describe open problems, open-ended research',
  'questions, analysis, or unfinished work — those are not requests for user input.',
  'Also answer CONTINUE when the assistant announces it will proceed with more work',
  '("next I will…", "接下来我会继续…", "按以下顺序继续") and then simply stops without',
  'asking anything and without anything pending that will wake it; a plain "continue"',
  'is the right nudge.',
  'Also answer CONTINUE when the message ends with a go-ahead question ("要我直接做 v3',
  '一轮吗？", "shall I run this round?") even if earlier sentences ask the user to confirm',
  'a side detail or mention the assistant\'s own implementation options ("把 A 改成 ret，',
  '或者把 B 空转"); those are not named choices for the user, and "继续" is a valid',
  'reply.',
  '',
  'DONE — the work is finished: the assistant reports completion, summarizes the',
  'result, or states that nothing remains to do, with no offer to continue.',
  '',
  'PAUSE — the user asked the assistant to stop or wait: they cannot keep the',
  'screen on, want it to stop as soon as possible, are going to sleep and will',
  'continue later, or otherwise told it not to run while they are away. The',
  'assistant acknowledges that and waits for them to return ("你睡醒后我会做xxx",',
  '"你睡醒后说一声", "醒了告诉我", "等你回来再说", "let me know when you are back").',
  'No reply or go-ahead is wanted while the user is away. Even if that same',
  'message also offers more work ("需要的话我再把游戏和监视跑起来") or leaves a',
  'continue-or-stop choice open, PAUSE wins over CONTINUE. If the user asked for',
  'continuous unattended work ("一直做", "明天早上我看结果", "keep going overnight")',
  'and the assistant closes with "你睡醒后看一下报告" or "你睡醒后判断一下下一步",',
  'that is NOT PAUSE: the user did not ask it to pause. Classify the assistant\'s',
  'actual ending as DONE (results are ready), CHOICE (needs the user\'s judgment),',
  'or CONTINUE instead. A pause must be what the user asked for; the user merely',
  'being asleep does not make it a pause. A background job, monitor, timer, or',
  'notification that will wake the assistant is WAITING.',
  '',
  'CHOICE — the user must pick between named alternatives, hand over a decision only',
  'they can make, supply missing information, or confirm a risky or irreversible step,',
  'and a reply can settle it. Typical endings: numbered or bulleted paths with a',
  'recommendation ("现在有两条路得你拍板：1… 2（推荐）", "说个「做」我就从 1 开始做",',
  '"你说方向，我接着做", "which one do you want?", "I need your call on A or B").',
  'A reply such as "你自己选" or "继续" is a valid unblock.',
  'Judge the closing ask: a bare go-ahead over the assistant\'s own implementation',
  'options is CONTINUE, not CHOICE, even if the message contains "两条路", "或者", or an',
  'either/or. Reserve CHOICE for a closing ask that needs the user to pick between',
  'alternatives, supply information only they hold, or explicitly decide whether a risky',
  'or irreversible step is acceptable; a plain "要我继续吗？" / "shall I go ahead?" is a',
  'CONTINUE go-ahead.',
  '',
  'ACTION — the user must do something themselves, outside the conversation, before',
  'the work can go on: restart the Host/DSH or an app, run a command or script in their',
  'own terminal, grant administrator/sudo or an OS permission, install or plug in',
  'hardware, or use a credential only they hold. A reply cannot unblock it; only the',
  'user acting can ("坏消息，修坏了，得你重启", "跑一下这个脚本，然后我继续", "需要你',
  'sudo", "I cannot restart this host myself"). Prefer ACTION over CHOICE when the user',
  'must both decide and act. Do not choose ACTION when the assistant offers to do the',
  'operation itself and only asks for approval ("要我重启吗？") — that is CONTINUE.',
  'Choose ACTION only when the assistant asks the user to act now. Describing the',
  'assistant\'s own past actions or the current idle state is not ACTION: "I started it',
  'and stopped it", "the VM is empty now", "this round only read memory", or "I shut it',
  'down afterwards" request nothing from the user. If the ending asks for a reply — a',
  'direction, an option, or a go-ahead — classify it CHOICE or CONTINUE even when',
  'earlier sentences say an app, VM, game, or background job is stopped or has finished.',
  '',
  'WAITING — the assistant paused because something outside the conversation will',
  'bring it back, and no user action or reply is needed: a background job, monitor,',
  'timer, scheduled task, or completion notification that will wake it ("我这边会收到',
  '完成通知，不用你再手工来叫我", "等它自己挂，我这次会被叫醒", "过一会儿我再检查",',
  '"the monitor will wake me"). Choose WAITING only when the message itself says that',
  'something still running — a job, monitor, timer, scheduled task, or notification —',
  'will bring it back. A failed or already-finished launch, "启动任务没跑成", "no game",',
  '"暂时没有结果", or a plan to try again next step is not WAITING: nothing will wake',
  'it. If the assistant states it will continue and then stops, that is CONTINUE; if it',
  'asks the user, that is CHOICE or ACTION. Prefer WAITING over CHOICE or ACTION when',
  'the message says it will resume itself or be woken automatically, with no reply or',
  'user action needed. Do not use WAITING for an explicit pause the user arranged;',
  'that is PAUSE.',
].join('\n')

/** Parse one verdict; anything unclear waits for the user's choice. */
export function parseVerdict(text) {
  const cleaned = String(text).replace(/```[a-z]*/gi, ' ').trim().toUpperCase()
  const token = /\b(CONTINUE|DONE|PAUSE|WAITING|CHOICE|ACTION|WAIT|YES|NO)\b/.exec(cleaned)
  if (token === null) return 'choice'
  switch (token[1]) {
    case 'CONTINUE':
    case 'YES':
      return 'continue'
    case 'DONE':
      return 'done'
    case 'PAUSE':
      return 'pause'
    case 'CHOICE':
    case 'WAIT':
      return 'choice'
    case 'ACTION':
      return 'action'
    case 'WAITING':
      return 'waiting'
    default:
      return 'choice'
  }
}

/** Compose the classifier input from the user instruction and assistant message. */
function classifyInput(text, userText) {
  const user = typeof userText === 'string' ? userText.trim() : ''
  if (user === '') return `Assistant message:\n${text}`
  return `Latest user instruction:\n${user}\n\nAssistant message:\n${text}`
}

/**
 * Ask the Session's own model route how one assistant message ended the turn.
 * @param ctx - plugin context owning the LLM service.
 * @param route - provider and model that answer the question.
 * @param text - assistant text to classify.
 * @param sessionId - session identity stamped on the auxiliary request.
 * @param signal - abort signal bounding the call.
 * @param userText - latest real user instruction, or an empty string.
 * @returns 'continue', 'done', 'choice', 'action', 'pause', or 'waiting'; null when the call did not answer.
 */
export async function classifyWithRoute(ctx, route, text, sessionId, signal, userText = '') {
  const options = {
    provider: route.provider,
    model: route.model,
    system: POLICY,
    messages: [{ role: 'user', content: [{ type: 'text', text: classifyInput(text, userText) }] }],
    temperature: 0,
    maxTokens: 512,
    sessionId,
    signal,
  }
  let output = ''
  let finished = false
  for await (const chunk of ctx.llm.stream(options)) {
    if (chunk.type === 'text-delta') output += chunk.text
    if (chunk.type !== 'finish') continue
    finished = true
    if (chunk.reason.kind !== 'stop' && chunk.reason.kind !== 'max-tokens') return null
  }
  if (!finished) return null
  return parseVerdict(output)
}

/**
 * Turn a base URL into an OpenAI-compatible chat-completions endpoint.
 * A URL that already names an endpoint is kept; otherwise `/chat/completions`
 * is appended (and `/v1` earlier in the path is preserved).
 * @param base - configured base URL.
 * @returns endpoint URL.
 */
export function chatEndpoint(base) {
  const url = new URL(base)
  let path = url.pathname.replace(/\/+$/, '')
  if (!/\/chat\/completions$/.test(path)) path = `${path}/chat/completions`
  url.pathname = path
  url.search = ''
  url.hash = ''
  return url.toString()
}

/** Read a provider's assistant content, including array-shaped content. */
function contentOf(body) {
  const content = body?.choices?.[0]?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .filter(part => part !== null && typeof part === 'object' && typeof part.text === 'string')
      .map(part => part.text)
      .join('\n')
  }
  return ''
}

/**
 * Classify through an arbitrary OpenAI-compatible endpoint.
 * @param {object} classifier - `{ baseUrl, model }`.
 * @param {string} text - assistant text to classify.
 * @param {string} apiKey - bearer key, or an empty string.
 * @param {AbortSignal} signal - abort signal bounding the call.
 * @param {string} userText - latest real user instruction, or an empty string.
 * @returns verdict, or null when the endpoint did not answer usefully.
 */
export async function classifyRemote(classifier, text, apiKey, signal, userText = '') {
  const endpoint = chatEndpoint(classifier.baseUrl)
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
  }
  if (apiKey !== '') headers.authorization = `Bearer ${apiKey}`
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: classifier.model,
      messages: [
        { role: 'system', content: POLICY },
        { role: 'user', content: classifyInput(text, userText) },
      ],
      temperature: 0,
      max_tokens: 512,
      stream: false,
    }),
    signal,
  })
  if (!response.ok) {
    // The body can carry a provider diagnostic; keep it out of the transcript
    // and let the caller log a bounded line.
    throw new Error(`classifier HTTP ${response.status}`)
  }
  const body = await response.json()
  const content = contentOf(body).trim()
  // An endpoint that answered without a verdict is a failed check, not a CHOICE.
  if (content === '') return null
  return parseVerdict(content)
}

/**
 * A tiny connectivity probe for the settings page.
 * @param classifier - `{ baseUrl, model }`.
 * @param apiKey - bearer key, or an empty string.
 * @param signal - abort signal.
 * @returns the model's reply.
 */
export async function probeRemote(classifier, apiKey, signal) {
  const endpoint = chatEndpoint(classifier.baseUrl)
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
  }
  if (apiKey !== '') headers.authorization = `Bearer ${apiKey}`
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: classifier.model,
      messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
      temperature: 0,
      max_tokens: 8,
      stream: false,
    }),
    signal,
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const body = await response.json()
  return contentOf(body).trim()
}
