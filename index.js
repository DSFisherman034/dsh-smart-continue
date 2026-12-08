/**
 * Host half of Keep running.
 *
 * Owns one process-local toggle and, while it is on, watches agents reach
 * `idle`. For each stop it asks the configured LLM route whether the last
 * assistant message is asking the user to approve continuing the work; when it
 * is, a user-role `继续` turns the agent back on. The toggle is served to the
 * composer button through a small authenticated HTTP route.
 * @module dsh-smart-continue
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Authenticated route the composer button reads and writes. */
const ROUTE_PATH = '/plugins/smart-continue/state'

/** Authenticated route the Turn tail reads recent decisions from. */
const DECISIONS_PATH = '/plugins/smart-continue/decisions'

/** Recent decisions retained per Session for the Turn tail. */
const MAX_DECISIONS = 200

/** Durable decision log, so Turn blocks survive reloads and Host restarts. */
const STATE_FILE = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'smart-continue', 'decisions.json')

/** Durable per-Session switches, so closing tabs or reloading keeps them. */
const SESSIONS_FILE = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'smart-continue', 'sessions.json')

/** Debounce for writing the decision log. */
const SAVE_DEBOUNCE_MS = 400

/** Sessions with retained decisions kept in memory. */
const MAX_DECISION_SESSIONS = 50

/** Wording sent back to the agent when it asks to continue. */
const DEFAULT_REPLY = '继续'

/** Upper bound on consecutive automatic replies before the chain stops. */
const DEFAULT_MAX_AUTO_CONTINUES = 6

/** End-to-end bound for one classification call. */
const CLASSIFY_TIMEOUT_MS = 25000

/** Longest assistant text sent to the classifier. */
const MAX_CLASSIFY_CHARS = 8000

/** Longest whole message sent by one full-text recheck. */
const MAX_FULL_CLASSIFY_CHARS = 24000

/** Checks that keep using the whole message after a full-text recheck. */
const FULL_TEXT_TURNS = 5

/** Authenticated route that rechecks the latest reply with its whole text. */
const RECHECK_PATH = '/plugins/smart-continue/recheck'

/** Largest accepted toggle request body. */
const MAX_BODY_BYTES = 4096

/** Services this plugin cannot work without. */
export const inject = ['agents', 'llm', 'webServer', 'connection']

/** Fixed classifier policy: three outcomes, ending the chain on completion. */
const POLICY = [
  'You classify one assistant message from a coding-agent conversation.',
  '',
  'Answer with exactly one word: CONTINUE, DONE, WAIT, or WAITING.',
  '',
  'CONTINUE — the assistant pauses and leaves the next move to the user, and the',
  'only real alternatives are "keep going" or "stop". This includes explicit go-ahead',
  'requests ("I have an idea…, shall I continue?", "要我继续吗？") and messages that end',
  'by handing the continue-or-stop decision back to the user ("要不要继续由你说",',
  '"whether to continue is up to you", "I have stopped everything; say the word").',
  'Judge the ending: when the last sentence offers only "keep going or stop", answer',
  'CONTINUE even if earlier sentences describe open problems, open-ended research',
  'questions, analysis, or unfinished work — those are not requests for user input.',
  'A plain "continue" is a sufficient answer.',
  '',
  'DONE — the work is finished: the assistant reports completion, summarizes the',
  'result, or states that nothing remains to do, with no offer to continue.',
  '',
  'WAIT — the user must supply something a plain "continue" cannot: choose between',
  'named options, provide data or a decision only they have, confirm a destructive or',
  'irreversible action, or resolve a blocker that needs their fix decision.',
  '',
  'WAITING — the assistant paused because something outside the conversation will',
  'bring it back, and no user action or reply is needed: a background job, monitor,',
  'timer, scheduled task, or completion notification that will wake it ("我这边会收到',
  '完成通知，不用你再手工来叫我", "等它自己挂，我这次会被叫醒", "过一会儿我再检查",',
  '"the monitor will wake me"). Prefer WAITING over WAIT when the message says it will',
  'resume itself or be woken automatically.',
].join('\n')

/**
 * Validate the bundle row's config without importing a schema package.
 * @param {unknown} config - untrusted row config.
 * @returns validated options with defaults applied.
 */
function readOptions(config) {
  const value = config !== null && typeof config === 'object' ? config : {}
  const reply = typeof value.reply === 'string' && value.reply.trim() !== ''
    ? value.reply
    : DEFAULT_REPLY
  const maxAutoContinues = Number.isInteger(value.maxAutoContinues) && value.maxAutoContinues >= 0
    ? value.maxAutoContinues
    : DEFAULT_MAX_AUTO_CONTINUES
  const provider = typeof value.provider === 'string' && value.provider !== '' ? value.provider : undefined
  const model = typeof value.model === 'string' && value.model !== '' ? value.model : undefined
  return { reply, maxAutoContinues, provider, model }
}

/** Write one JSON response. */
function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

/** Read one bounded JSON request body. */
async function readJsonBody(req) {
  let text = ''
  for await (const chunk of req) {
    text += chunk
    if (text.length > MAX_BODY_BYTES) throw new Error('body too large')
  }
  if (text === '') return undefined
  return JSON.parse(text)
}

/** Render one thrown value for a log line. */
function renderThrown(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Concatenate one message's text blocks. */
function textOf(message) {
  const parts = []
  for (const block of message.content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }
  return parts.join('\n')
}

/** Opening and closing characters retained for the classifier. */
const HEAD_CLASSIFY_CHARS = 2000
const TAIL_CLASSIFY_CHARS = 6000

/**
 * Bound one assistant message to the region that carries its decision.
 * A short message passes through whole. A long one keeps its opening and its
 * closing, and always ends on the final non-empty line, so conclusion-first
 * and conclusion-last styles both reach the classifier.
 * @param text - complete assistant text.
 * @returns the bounded region.
 */
function regionOf(text) {
  const trimmed = text.trim()
  if (trimmed.length <= MAX_CLASSIFY_CHARS) return trimmed
  const lines = trimmed.split('\n')
  let lastLine = ''
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (lines[index].trim() !== '') {
      lastLine = lines[index].trim()
      break
    }
  }
  const head = trimmed.slice(0, HEAD_CLASSIFY_CHARS)
  let tail = trimmed.slice(-TAIL_CLASSIFY_CHARS)
  // A single final line longer than the tail starts inside the omitted middle;
  // repeat it so the closing judgement is always present.
  if (lastLine !== '' && !tail.includes(lastLine)) tail = `${lastLine}\n\n${tail}`
  return `${head}\n\n[… middle omitted …]\n\n${tail}`
}

/** Whether the message requested a structured user question. */
function asksStructuredQuestion(message) {
  for (const block of message.content) {
    if (block !== null && typeof block === 'object' && block.type === 'tool-call'
      && (block.name === 'ask_user_question' || block.name === 'ask_user')) return true
  }
  return false
}

/** Last assistant message in derived history. */
function lastAssistant(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'assistant') return messages[index]
  }
  return undefined
}

/** Last assistant message that actually carries text, with that text. */
function lastAssistantText(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role !== 'assistant') continue
    const text = textOf(message).trim()
    if (text !== '') return { text }
  }
  return undefined
}

/** Last user-role message in derived history. */
function lastUser(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') return messages[index]
  }
  return undefined
}

/** Sequence of the most recent user message, or 0 when the session has none. */
function lastUserSeq(session) {
  const events = session.snapshotEvents()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index].type === 'user/message') return events[index].seq
  }
  return 0
}

/**
 * Read the Sessions whose switch is on.
 * A missing or unreadable file starts with none.
 * @returns enabled Session ids.
 */
function loadEnabledSessions() {
  try {
    const parsed = JSON.parse(readFileSync(SESSIONS_FILE, 'utf8'))
    const list = parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.sessions)
      ? parsed.sessions
      : []
    return new Set(list.filter(id => typeof id === 'string' && id !== ''))
  } catch (_error) {
    return new Set()
  }
}

/**
 * Read retained decisions from disk.
 * A missing or unreadable file starts empty; malformed entries are dropped.
 * @returns decisions per Session id.
 */
function loadDecisions() {
  let parsed
  try {
    parsed = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  } catch (_error) {
    return new Map()
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map()
  const map = new Map()
  for (const [id, list] of Object.entries(parsed)) {
    if (!Array.isArray(list)) continue
    const entries = list.filter(entry => entry !== null && typeof entry === 'object'
      && Number.isInteger(entry.turn)
      && Number.isInteger(entry.time)
      && typeof entry.reason === 'string').slice(-MAX_DECISIONS)
    if (entries.length > 0) map.set(id, entries)
  }
  return map
}

/** Number of the most recently closed Turn, or 0 before the first one. */
function lastTurnNumber(session) {
  const events = session.snapshotEvents()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event.type !== 'turn/end') continue
    const data = event.data
    return data !== null && typeof data === 'object' && Number.isInteger(data.turn) ? data.turn : 0
  }
  return 0
}

/** The recorded reason the last turn ended, or undefined when none is closed. */
function lastTurnReason(session) {
  const events = session.snapshotEvents()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event.type !== 'turn/end') continue
    const reason = event.data !== null && typeof event.data === 'object' ? event.data.reason : undefined
    return reason !== null && typeof reason === 'object' ? reason : undefined
  }
  return undefined
}

/** Parse one verdict; anything unclear waits for the user. */
function parseVerdict(text) {
  const cleaned = String(text).replace(/```[a-z]*/gi, ' ').trim().toUpperCase()
  const token = /\b(CONTINUE|DONE|WAITING|WAIT|YES|NO)\b/.exec(cleaned)
  if (token === null) return 'wait'
  switch (token[1]) {
    case 'CONTINUE':
    case 'YES':
      return 'continue'
    case 'DONE':
      return 'done'
    case 'WAITING':
      return 'waiting'
    default:
      return 'wait'
  }
}

/**
 * Ask the exact model route how one assistant message ended the turn.
 * @param ctx - plugin context owning the LLM service.
 * @param route - provider and model that answer the question.
 * @param text - assistant text to classify.
 * @param sessionId - session identity stamped on the auxiliary request.
 * @param signal - abort signal bounding the call.
 * @returns 'continue', 'done', or 'wait'; null when the call did not answer.
 */
async function classify(ctx, route, text, sessionId, signal) {
  const options = {
    provider: route.provider,
    model: route.model,
    system: POLICY,
    messages: [{ role: 'user', content: [{ type: 'text', text: `Assistant message:\n${text}` }] }],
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
 * Install the toggle route and the idle classifier.
 * @param ctx - Host plugin context.
 * @param config - bundle row config.
 */
export function apply(ctx, config) {
  const options = readOptions(config)

  /** Sessions whose smart-continue switch is on. */
  const enabledSessions = loadEnabledSessions()

  /** Persist the per-Session switches. */
  function saveEnabledSessions() {
    try {
      mkdirSync(dirname(SESSIONS_FILE), { recursive: true })
      writeFileSync(SESSIONS_FILE, JSON.stringify({ sessions: [...enabledSessions] }))
    } catch (error) {
      ctx.logger.warn(`smart-continue: could not persist switches: ${renderThrown(error)}`)
    }
  }
  /** Consecutive automatic replies per session. */
  const chains = new Map()
  /** Checks still using the whole message after a full-text recheck, per session. */
  const fullTextChecks = new Map()

  /** Last full-text verdict per Session, so repeating the same check costs nothing. */
  const fullTextVerdicts = new Map()
  /** Recent decisions per session, oldest first. */
  const decisions = loadDecisions()
  /** Sessions with one classification in flight. */
  const busy = new Set()
  /** In-flight classification aborts, cancelled on unload. */
  const controllers = new Set()

  /**
   * Retain one decision for the Turn tail.
   * @param session - session the decision belongs to.
   * @param turn - completed Turn the decision describes.
   * @param entry - reason and optional reply text.
   */
  function remember(session, turn, entry) {
    const id = String(session.id)
    const list = decisions.get(id) ?? []
    list.push({ turn, time: Date.now(), ...entry })
    if (list.length > MAX_DECISIONS) list.splice(0, list.length - MAX_DECISIONS)
    decisions.set(id, list)
    while (decisions.size > MAX_DECISION_SESSIONS) {
      const oldest = decisions.keys().next()
      if (oldest.done === true) break
      decisions.delete(oldest.value)
    }
    scheduleSave()
  }

  let saveTimer

  /** Write the decision log once the debounce settles. */
  function scheduleSave() {
    if (saveTimer !== undefined) return
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      flushDecisions()
    }, SAVE_DEBOUNCE_MS)
    saveTimer.unref?.()
  }

  /** Persist every retained decision; a write failure only costs the history. */
  /**
   * Persist every retained decision, merging with what is already on disk so a
   * reload never erases history another instance wrote. A write failure only
   * costs the history.
   */
  function flushDecisions() {
    try {
      mkdirSync(dirname(STATE_FILE), { recursive: true })
      const merged = loadDecisions()
      for (const [id, list] of decisions) {
        const byTurn = new Map()
        for (const entry of merged.get(id) ?? []) byTurn.set(entry.turn, entry)
        for (const entry of list) byTurn.set(entry.turn, entry)
        merged.set(id, [...byTurn.values()].sort((a, b) => a.turn - b.turn).slice(-MAX_DECISIONS))
      }
      while (merged.size > MAX_DECISION_SESSIONS) {
        const oldest = merged.keys().next()
        if (oldest.done === true) break
        merged.delete(oldest.value)
      }
      const out = {}
      for (const [id, list] of merged) out[id] = list
      writeFileSync(STATE_FILE, JSON.stringify(out))
    } catch (error) {
      ctx.logger.warn(`smart-continue: could not persist decisions: ${renderThrown(error)}`)
    }
  }

  ctx.effect(() => () => {
    for (const controller of controllers) controller.abort()
    controllers.clear()
    if (saveTimer !== undefined) clearTimeout(saveTimer)
    saveTimer = undefined
    flushDecisions()
  }, 'smart-continue: abort classification on unload')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_PATH,
    handler: async (req, res) => {
      try {
        const rejection = ctx.connection.requestRejection({ headers: req.headers })
        if (rejection !== undefined) {
          res.writeHead(rejection)
          res.end()
          return
        }
        const url = new URL(String(req.url), 'http://localhost')
        if (req.method === 'GET') {
          const sessionId = url.searchParams.get('sessionId') ?? ''
          sendJson(res, 200, { enabled: enabledSessions.has(sessionId) })
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'GET, POST' })
          res.end()
          return
        }
        const body = await readJsonBody(req)
        if (body === undefined || typeof body !== 'object' || body === null
          || typeof body.enabled !== 'boolean'
          || typeof body.sessionId !== 'string' || body.sessionId === '') {
          sendJson(res, 400, { error: 'sessionId and enabled are required' })
          return
        }
        if (body.enabled) enabledSessions.add(body.sessionId)
        else enabledSessions.delete(body.sessionId)
        saveEnabledSessions()
        sendJson(res, 200, { enabled: enabledSessions.has(body.sessionId) })
      } catch (error) {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, 400, { error: renderThrown(error) })
      }
    },
  }), 'smart-continue: toggle route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: DECISIONS_PATH,
    handler: (req, res) => {
      try {
        const rejection = ctx.connection.requestRejection({ headers: req.headers })
        if (rejection !== undefined) {
          res.writeHead(rejection)
          res.end()
          return
        }
        if (req.method !== 'GET') {
          res.writeHead(405, { allow: 'GET' })
          res.end()
          return
        }
        const url = new URL(String(req.url), 'http://localhost')
        const sessionId = url.searchParams.get('sessionId') ?? ''
        sendJson(res, 200, { decisions: decisions.get(sessionId) ?? [] })
      } catch (error) {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, 400, { error: renderThrown(error) })
      }
    },
  }), 'smart-continue: decisions route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: RECHECK_PATH,
    handler: async (req, res) => {
      try {
        const rejection = ctx.connection.requestRejection({ headers: req.headers })
        if (rejection !== undefined) {
          res.writeHead(rejection)
          res.end()
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'POST' })
          res.end()
          return
        }
        const body = await readJsonBody(req)
        if (body === undefined || typeof body !== 'object' || body === null
          || typeof body.sessionId !== 'string' || body.sessionId === '') {
          sendJson(res, 400, { error: 'sessionId is required' })
          return
        }
        const agent = ctx.agents.get(body.sessionId)
        if (agent === undefined) {
          sendJson(res, 404, { error: 'no live agent for this session' })
          return
        }
        const session = agent.session
        const spoken = lastAssistantText(session.deriveMessages())
        const text = spoken === undefined ? '' : spoken.text.slice(0, MAX_FULL_CLASSIFY_CHARS)
        if (text === '') {
          sendJson(res, 400, { error: 'no assistant text to recheck' })
          return
        }
        const key = String(session.id)
        const cached = fullTextVerdicts.get(key)
        if (cached !== undefined && cached.text === text) {
          fullTextChecks.set(key, FULL_TEXT_TURNS)
          sendJson(res, 200, { verdict: cached.verdict, cached: true })
          return
        }
        const route = options.provider !== undefined && options.model !== undefined
          ? { provider: options.provider, model: options.model }
          : agent.model.current()
        if (route === undefined) {
          sendJson(res, 400, { error: 'no model route is available' })
          return
        }
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), CLASSIFY_TIMEOUT_MS)
        try {
          const verdict = await classify(ctx, route, text, session.id, controller.signal)
          if (verdict === null) {
            sendJson(res, 502, { error: 'classification failed' })
            return
          }
          fullTextVerdicts.set(key, { text, verdict })
          fullTextChecks.set(key, FULL_TEXT_TURNS)
          sendJson(res, 200, { verdict })
        } finally {
          clearTimeout(timer)
        }
      } catch (error) {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, 400, { error: renderThrown(error) })
      }
    },
  }), 'smart-continue: full-text recheck route')

  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return
    if (!enabledSessions.has(String(agent.session.id))) return
    void consider(agent)
  })

  /**
   * Classify one idle agent and continue it only when it is asking to continue.
   * Every outcome is retained for the Turn tail so the decision is visible.
   * @param agent - the agent that just reached idle.
   */
  async function consider(agent) {
    const session = agent.session
    if (session.header.origin === 'subagent') return
    const id = String(session.id)
    if (busy.has(id)) return
    const turn = lastTurnNumber(session)
    let recorded = false
    /** Whether the region dropped text this check; only then is a recheck useful. */
    let truncated = false
    const finish = (reason, extra) => {
      if (recorded) return
      recorded = true
      remember(session, turn, { reason, truncated, ...extra })
    }
    busy.add(id)
    const controller = new AbortController()
    controllers.add(controller)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, CLASSIFY_TIMEOUT_MS)
    let chain = 0
    try {
      if (!enabledSessions.has(id) || agent.status !== 'idle') {
        finish('off')
        return
      }
      const end = lastTurnReason(session)
      if (end === undefined || end.kind !== 'completed') {
        // A stop the user pressed is their own decision; the plugin made none.
        if (end !== undefined && end.kind === 'aborted'
          && end.reason !== null && typeof end.reason === 'object' && end.reason.kind === 'user') return
        finish('turn')
        return
      }
      const messages = session.deriveMessages()
      const assistant = lastAssistant(messages)
      if (assistant === undefined) {
        finish('unknown')
        return
      }
      if (asksStructuredQuestion(assistant)) {
        finish('question')
        return
      }
      const spoken = lastAssistantText(messages)
      if (spoken === undefined) {
        finish('unknown')
        return
      }
      const raw = spoken.text
      truncated = raw.length > MAX_CLASSIFY_CHARS
      const fullTextRemaining = fullTextChecks.get(id) ?? 0
      const text = fullTextRemaining > 0
        ? raw.slice(0, MAX_FULL_CLASSIFY_CHARS)
        : regionOf(raw)
      if (fullTextRemaining > 0) fullTextChecks.set(id, fullTextRemaining - 1)
      const user = lastUser(messages)
      chain = user !== undefined && user.source !== null && typeof user.source === 'object'
        && user.source.kind === 'smart-continue'
        ? Math.max(chains.get(id) ?? 0, 1)
        : 0
      chains.set(id, chain)
      if (options.maxAutoContinues > 0 && chain >= options.maxAutoContinues) {
        finish('cap')
        return
      }
      const route = options.provider !== undefined && options.model !== undefined
        ? { provider: options.provider, model: options.model }
        : agent.model.current()
      if (route === undefined) {
        finish('no_route')
        return
      }
      const before = lastUserSeq(session)
      const verdict = await classify(ctx, route, text, session.id, controller.signal)
      if (timedOut) {
        finish('timeout')
        return
      }
      if (verdict === null) {
        finish('error')
        return
      }
      if (verdict !== 'continue') {
        finish(verdict === 'done' ? 'done' : verdict === 'waiting' ? 'waiting' : 'needs_action')
        return
      }
      if (agent.status !== 'idle' || !enabledSessions.has(id)) {
        finish('off')
        return
      }
      if (lastUserSeq(session) !== before) {
        finish('superseded')
        return
      }
      agent.followup({
        id: globalThis.crypto.randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: options.reply }],
        source: { kind: 'smart-continue' },
      })
      chains.set(id, chain + 1)
      finish('replied', { reply: options.reply })
    } catch (error) {
      ctx.logger.warn(`smart-continue: skipped an idle agent: ${renderThrown(error)}`)
      finish(timedOut ? 'timeout' : 'error')
    } finally {
      clearTimeout(timer)
      controllers.delete(controller)
      busy.delete(id)
    }
  }

}
