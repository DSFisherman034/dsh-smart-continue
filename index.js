/**
 * Host half of Smart continue.
 *
 * Owns one process-local toggle and, while it is on, watches agents reach
 * `idle`. For each stop it asks the configured model route whether the last
 * assistant message is asking the user to approve continuing the work; the
 * reaction to each verdict is configurable, and a stop can play a sound or a
 * synthesized sentence. The toggle, settings, and decision log are served to
 * the composer chip and the Plugins page through authenticated HTTP routes.
 * @module dsh-smart-continue
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { classifyRemote, classifyWithRoute, probeRemote } from './lib/classifier.js'
import {
  defaultSettings, loadSettings, sanitizeSettings, saveSettings, SETTINGS_PATH, STOP_REASONS, VERDICTS,
} from './lib/settings.js'
import {
  builtinSounds, deleteLlama, downloadLlama, llamaJobStatus, llamaStatus, maybeAutoUpdateLlama,
  modelJobStatus, paths, playConfigured, pruneAudio, synthesize, testSound,
} from './lib/sound.js'

/** Authenticated route the composer button reads and writes. */
const ROUTE_PATH = '/plugins/smart-continue/state'

/** Authenticated route the Turn tail reads recent decisions from. */
const DECISIONS_PATH = '/plugins/smart-continue/decisions'

/** Authenticated route that rechecks the latest reply with its whole text. */
const RECHECK_PATH = '/plugins/smart-continue/recheck'

/** Authenticated route the Plugins page reads and writes settings through. */
const SETTINGS_ROUTE = '/plugins/smart-continue/settings'

/** Authenticated route that plays a draft sound. */
const SOUND_TEST_ROUTE = '/plugins/smart-continue/sound/test'

/** Authenticated route that reports llama.cpp and model state. */
const TTS_ROUTE = '/plugins/smart-continue/tts'

/** Authenticated routes that manage llama.cpp. */
const TTS_DOWNLOAD_ROUTE = '/plugins/smart-continue/tts/download'
const TTS_DELETE_ROUTE = '/plugins/smart-continue/tts/delete'

/** Authenticated route that synthesizes and plays draft TTS settings. */
const TTS_TEST_ROUTE = '/plugins/smart-continue/tts/test'

/** Authenticated route that probes the configured classifier endpoint. */
const CLASSIFIER_TEST_ROUTE = '/plugins/smart-continue/classifier/test'

/** Credential reference holding the custom classifier's API key. */
const API_KEY_REF = 'SMART_CONTINUE_API_KEY'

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
const DEFAULT_MAX_AUTO_CONTINUES = 3

/** End-to-end bound for one classification call. */
const CLASSIFY_TIMEOUT_MS = 25000

/** End-to-end bound for one connectivity probe. */
const PROBE_TIMEOUT_MS = 20000

/** Longest assistant text sent to the classifier. */
const MAX_CLASSIFY_CHARS = 8000

/** Longest user instruction kept as classifier context. */
const MAX_USER_CONTEXT_CHARS = 4000

/** Longest whole message sent by one full-text recheck. */
const MAX_FULL_CLASSIFY_CHARS = 24000

/** Checks that keep using the whole message after a full-text recheck. */
const FULL_TEXT_TURNS = 5

/** Largest accepted toggle request body. */
const MAX_BODY_BYTES = 4096

/** Largest accepted settings request body. */
const MAX_SETTINGS_BODY_BYTES = 512 * 1024

/** Services this plugin cannot work without. */
export const inject = ['agents', 'llm', 'webServer', 'connection']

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
async function readJsonBody(req, max = MAX_BODY_BYTES) {
  let text = ''
  for await (const chunk of req) {
    text += chunk
    if (text.length > max) throw new Error('body too large')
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

/**
 * Whether a message source belongs to the human user. Harness notices also
 * arrive with the user role but carry their own source kind (time-context,
 * tool-jobs, runtime-context, …); a missing source marks an older session and
 * is treated as human.
 */
function isHumanSource(source) {
  return source === null || typeof source !== 'object' || source.kind === 'user'
}

/** Whether a user-role message was typed by the human. */
function isHumanMessage(message) {
  return message.role === 'user' && isHumanSource(message.source)
}

/** Whether a user-role message was written by this plugin. */
function isOwnReply(message) {
  return message.source !== null && typeof message.source === 'object'
    && message.source.kind === 'smart-continue'
}

/**
 * Last user-role message written by the human or by this plugin. Harness
 * notices also carry the user role; they must not reset the reply chain.
 */
function lastUser(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role !== 'user') continue
    if (!isHumanMessage(message) && !isOwnReply(message)) continue
    return message
  }
  return undefined
}

/** Latest real human instruction, bounded so it fits beside the assistant text. */
function lastUserContext(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!isHumanMessage(message)) continue
    const text = textOf(message).trim()
    if (text === '') continue
    if (text.length <= MAX_USER_CONTEXT_CHARS) return text
    const half = Math.floor(MAX_USER_CONTEXT_CHARS / 2)
    return `${text.slice(0, half)}\n\n[… middle omitted …]\n\n${text.slice(-half)}`
  }
  return ''
}

/** Sequence of the most recent human message, or 0 when the session has none. */
function lastUserSeq(session) {
  const events = session.snapshotEvents()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event.type !== 'user/message') continue
    if (!isHumanSource(event.data?.source)) continue
    return event.seq
  }
  return 0
}

/**
 * Read the Sessions whose switch is on and their consecutive-reply counts.
 * A missing or unreadable file starts with none. Older files without a
 * `chains` object remain valid.
 * @returns enabled Session ids and persisted chain counts.
 */
function loadSessionState() {
  try {
    const parsed = JSON.parse(readFileSync(SESSIONS_FILE, 'utf8'))
    const list = parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.sessions)
      ? parsed.sessions
      : []
    const sessions = new Set(list.filter(id => typeof id === 'string' && id !== ''))
    const chains = new Map()
    if (parsed !== null && typeof parsed === 'object' && parsed.chains !== null && typeof parsed.chains === 'object') {
      for (const [id, count] of Object.entries(parsed.chains)) {
        if (sessions.has(id) && Number.isInteger(count) && count >= 0) chains.set(id, count)
      }
    }
    return { sessions, chains }
  } catch (_error) {
    return { sessions: new Set(), chains: new Map() }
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

/** Mask a key for the settings page. */
function maskKey(key) {
  if (typeof key !== 'string' || key === '') return undefined
  if (key.length <= 8) return '••••'
  return `••••${key.slice(-4)}`
}

/**
 * Install the toggle route, settings page routes, sounds, and idle classifier.
 * @param ctx - Host plugin context.
 * @param config - bundle row config.
 */
export function apply(ctx, config) {
  const options = readOptions(config)
  /** Effective user settings; the settings page replaces this object live. */
  let settings = loadSettings(options)

  const sessionState = loadSessionState()
  /** Sessions whose smart-continue switch is on. */
  const enabledSessions = sessionState.sessions
  /** Consecutive automatic replies per session, persisted across restarts. */
  const chains = sessionState.chains

  /** Persist the per-Session switches and their consecutive-reply counts. */
  function saveSessionState() {
    try {
      mkdirSync(dirname(SESSIONS_FILE), { recursive: true })
      const persistedChains = {}
      for (const [id, count] of chains) persistedChains[id] = count
      writeFileSync(SESSIONS_FILE, JSON.stringify({ sessions: [...enabledSessions], chains: persistedChains }))
    } catch (error) {
      ctx.logger.warn(`smart-continue: could not persist switches: ${renderThrown(error)}`)
    }
  }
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
  /** Whether a notification sound is already playing. */
  let soundBusy = false

  /** Settings without the API key, for the page. */
  function publicSettings(value = settings) {
    const copy = structuredClone(value)
    if (copy.classifier !== null && typeof copy.classifier === 'object') delete copy.classifier.apiKey
    return copy
  }

  /** The Host credential service, when this profile has one. */
  function credentialService() {
    return ctx.get('credentials')
  }

  /** The API key to use for the next request. */
  async function apiKeyValue() {
    const credentials = credentialService()
    if (credentials !== undefined) {
      try {
        const hit = await credentials.resolve(API_KEY_REF)
        if (hit !== undefined && hit !== null && typeof hit.value === 'string' && hit.value !== '') return hit.value
      } catch (error) {
        ctx.logger.warn(`smart-continue: could not resolve the classifier key: ${renderThrown(error)}`)
      }
    }
    const fallback = settings.classifier.apiKey
    return typeof fallback === 'string' ? fallback : ''
  }

  /** Whether an API key is stored, and a non-reversible preview. */
  async function apiKeyInfo() {
    const credentials = credentialService()
    if (credentials !== undefined) {
      try {
        const info = await credentials.describe(API_KEY_REF)
        return {
          configured: info.configured === true,
          masked: info.masked,
          writable: info.writable === true,
          source: info.source,
          store: 'credentials',
        }
      } catch (error) {
        return { configured: false, writable: false, store: 'credentials', error: renderThrown(error) }
      }
    }
    const fallback = typeof settings.classifier.apiKey === 'string' ? settings.classifier.apiKey : ''
    return {
      configured: fallback !== '',
      masked: maskKey(fallback),
      writable: true,
      store: 'settings',
    }
  }

  /** State the Plugins page needs in addition to the settings themselves. */
  async function settingsMeta() {
    return {
      apiKey: await apiKeyInfo(),
      llama: llamaStatus(),
      model: modelJobStatus(),
      sounds: builtinSounds(),
      platform: process.platform,
      arch: process.arch,
      defaults: publicSettings(defaultSettings(options)),
      stopReasons: STOP_REASONS,
      verdicts: VERDICTS,
      settingsFile: SETTINGS_PATH,
      paths,
    }
  }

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

  /** Play a notification after a stop, without blocking the decision path. */
  function maybePlaySound(reason) {
    if (settings.sound.enabled !== true) return
    if (!settings.sound.reasons.includes(reason)) return
    if (soundBusy) return
    soundBusy = true
    void playConfigured(settings.sound)
      .catch(error => ctx.logger.warn(`smart-continue: could not play the notification: ${renderThrown(error)}`))
      .finally(() => { soundBusy = false })
  }

  const autoUpdateTimer = setInterval(() => {
    void maybeAutoUpdateLlama(settings)
  }, 24 * 60 * 60 * 1000)
  autoUpdateTimer.unref?.()
  const autoUpdateStartup = setTimeout(() => {
    void maybeAutoUpdateLlama(settings)
  }, 10000)
  autoUpdateStartup.unref?.()
  pruneAudio()

  ctx.effect(() => () => {
    for (const controller of controllers) controller.abort()
    controllers.clear()
    if (saveTimer !== undefined) clearTimeout(saveTimer)
    saveTimer = undefined
    clearInterval(autoUpdateTimer)
    clearTimeout(autoUpdateStartup)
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
        const changed = body.enabled !== enabledSessions.has(body.sessionId)
        if (body.enabled) enabledSessions.add(body.sessionId)
        else enabledSessions.delete(body.sessionId)
        // Toggling the switch starts a fresh chain and forgets cached copies
        // of the last reply; the cap is about consecutive automatic replies.
        if (changed) {
          chains.delete(body.sessionId)
          fullTextChecks.delete(body.sessionId)
          fullTextVerdicts.delete(body.sessionId)
        }
        saveSessionState()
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
    path: SETTINGS_ROUTE,
    handler: async (req, res) => {
      try {
        const rejection = ctx.connection.requestRejection({ headers: req.headers })
        if (rejection !== undefined) {
          res.writeHead(rejection)
          res.end()
          return
        }
        if (req.method === 'GET') {
          sendJson(res, 200, { settings: publicSettings(), meta: await settingsMeta() })
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'GET, POST' })
          res.end()
          return
        }
        const body = await readJsonBody(req, MAX_SETTINGS_BODY_BYTES)
        if (body === undefined || typeof body !== 'object' || body === null || typeof body.settings !== 'object') {
          sendJson(res, 400, { error: 'settings are required' })
          return
        }
        const sanitized = sanitizeSettings(body.settings, options)
        if (Object.keys(sanitized.errors).length > 0) {
          sendJson(res, 400, { error: 'Some settings are invalid.', fields: sanitized.errors })
          return
        }
        const next = sanitized.settings
        const credentials = credentialService()
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : undefined
        const clear = body.clearApiKey === true
        if (credentials !== undefined) {
          try {
            if (clear) await credentials.unset(API_KEY_REF)
            else if (apiKey !== undefined && apiKey !== '') await credentials.set(API_KEY_REF, apiKey)
          } catch (error) {
            sendJson(res, 500, { error: `Could not save the API key: ${renderThrown(error)}` })
            return
          }
          delete next.classifier.apiKey
        } else {
          const existing = typeof settings.classifier.apiKey === 'string' ? settings.classifier.apiKey : ''
          const stored = clear ? '' : (apiKey !== undefined && apiKey !== '' ? apiKey : existing)
          if (stored !== '') next.classifier.apiKey = stored
        }
        saveSettings(next)
        settings = next
        // A download can take minutes; the page polls its own progress route.
        void maybeAutoUpdateLlama(settings)
        sendJson(res, 200, { settings: publicSettings(), meta: await settingsMeta() })
      } catch (error) {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, 400, { error: renderThrown(error) })
      }
    },
  }), 'smart-continue: settings route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: SOUND_TEST_ROUTE,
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
        const body = await readJsonBody(req, MAX_SETTINGS_BODY_BYTES)
        const draft = { ...publicSettings(), sound: body?.sound }
        const sanitized = sanitizeSettings(draft, options)
        if (Object.keys(sanitized.errors).length > 0) {
          sendJson(res, 400, { error: 'Some sound settings are invalid.', fields: sanitized.errors })
          return
        }
        const result = await testSound(sanitized.settings.sound)
        sendJson(res, 200, { ok: true, kind: result.kind, file: result.file === undefined ? undefined : basename(result.file) })
      } catch (error) {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, 500, { ok: false, error: renderThrown(error) })
      }
    },
  }), 'smart-continue: sound test route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TTS_ROUTE,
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
        sendJson(res, 200, {
          llama: llamaStatus(),
          job: llamaJobStatus(),
          model: modelJobStatus(),
          sounds: builtinSounds(),
          paths,
        })
      } catch (error) {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, 400, { error: renderThrown(error) })
      }
    },
  }), 'smart-continue: tts status route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TTS_DOWNLOAD_ROUTE,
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
        // The download outlives this request; the page polls TTS_ROUTE.
        void downloadLlama().catch(error => ctx.logger.warn(`smart-continue: llama.cpp download failed: ${renderThrown(error)}`))
        sendJson(res, 202, { job: llamaJobStatus() })
      } catch (error) {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, 400, { error: renderThrown(error) })
      }
    },
  }), 'smart-continue: llama download route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TTS_DELETE_ROUTE,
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
        deleteLlama()
        sendJson(res, 200, { llama: llamaStatus() })
      } catch (error) {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, 400, { error: renderThrown(error) })
      }
    },
  }), 'smart-continue: llama delete route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TTS_TEST_ROUTE,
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
        const body = await readJsonBody(req, MAX_SETTINGS_BODY_BYTES)
        const draft = { ...publicSettings(), sound: { ...settings.sound, source: 'tts', tts: body?.tts } }
        const sanitized = sanitizeSettings(draft, options)
        if (Object.keys(sanitized.errors).length > 0) {
          sendJson(res, 400, { error: 'Some TTS settings are invalid.', fields: sanitized.errors })
          return
        }
        const path = await synthesize(sanitized.settings.sound.tts)
        const played = await playConfigured({ ...sanitized.settings.sound, enabled: true, source: 'file', file: path })
        pruneAudio()
        sendJson(res, 200, { ok: true, kind: played.kind, file: basename(path) })
      } catch (error) {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, 500, { ok: false, error: renderThrown(error) })
      }
    },
  }), 'smart-continue: tts test route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: CLASSIFIER_TEST_ROUTE,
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
        const body = await readJsonBody(req, MAX_SETTINGS_BODY_BYTES)
        if (body === undefined || typeof body !== 'object' || body === null) {
          sendJson(res, 400, { error: 'A classifier configuration is required.' })
          return
        }
        const draft = {
          ...publicSettings(),
          classifier: { baseUrl: body.baseUrl, model: body.model },
        }
        const sanitized = sanitizeSettings(draft, options)
        if (Object.keys(sanitized.errors).length > 0) {
          sendJson(res, 400, { error: 'Some classifier settings are invalid.', fields: sanitized.errors })
          return
        }
        if (sanitized.settings.classifier.baseUrl === '') {
          sendJson(res, 400, { error: 'Enter a base URL first.' })
          return
        }
        const key = typeof body.apiKey === 'string' && body.apiKey.trim() !== ''
          ? body.apiKey.trim()
          : await apiKeyValue()
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
        const started = Date.now()
        try {
          const reply = await probeRemote(sanitized.settings.classifier, key, controller.signal)
          sendJson(res, 200, { ok: true, reply, ms: Date.now() - started })
        } finally {
          clearTimeout(timer)
        }
      } catch (error) {
        if (res.headersSent) {
          res.end()
          return
        }
        sendJson(res, 502, { ok: false, error: renderThrown(error) })
      }
    },
  }), 'smart-continue: classifier test route')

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
        const messages = session.deriveMessages()
        const spoken = lastAssistantText(messages)
        const text = spoken === undefined ? '' : spoken.text.slice(0, MAX_FULL_CLASSIFY_CHARS)
        if (text === '') {
          sendJson(res, 400, { error: 'no assistant text to recheck' })
          return
        }
        const userContext = lastUserContext(messages)
        const key = String(session.id)
        const cached = fullTextVerdicts.get(key)
        if (cached !== undefined && cached.text === text && cached.userContext === userContext) {
          fullTextChecks.set(key, FULL_TEXT_TURNS)
          sendJson(res, 200, { verdict: cached.verdict, cached: true })
          return
        }
        const custom = settings.classifier.baseUrl !== '' && settings.classifier.model !== ''
        const route = custom
          ? undefined
          : (options.provider !== undefined && options.model !== undefined
            ? { provider: options.provider, model: options.model }
            : agent.model.current())
        if (!custom && route === undefined) {
          sendJson(res, 400, { error: 'no model route is available' })
          return
        }
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), CLASSIFY_TIMEOUT_MS)
        try {
          const verdict = custom
            ? await classifyRemote(
              settings.classifier, text, await apiKeyValue(), controller.signal, userContext,
            )
            : await classifyWithRoute(ctx, route, text, session.id, controller.signal, userContext)
          if (verdict === null) {
            sendJson(res, 502, { error: 'classification failed' })
            return
          }
          fullTextVerdicts.set(key, { text, userContext, verdict })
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
   * Classify one idle agent and react to the verdict according to the user's
   * per-branch settings. Every outcome is retained for the Turn tail.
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
      maybePlaySound(reason)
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
      const userContext = lastUserContext(messages)
      chain = user !== undefined && isOwnReply(user)
        ? Math.max(chains.get(id) ?? 0, 1)
        : 0
      if ((chains.get(id) ?? 0) !== chain) {
        chains.set(id, chain)
        saveSessionState()
      }
      const cap = settings.cap.enabled ? settings.cap.max : 0
      if (cap > 0 && chain >= cap) {
        finish('cap')
        return
      }
      const custom = settings.classifier.baseUrl !== '' && settings.classifier.model !== ''
      const route = custom
        ? undefined
        : (options.provider !== undefined && options.model !== undefined
          ? { provider: options.provider, model: options.model }
          : agent.model.current())
      if (!custom && route === undefined) {
        finish('no_route')
        return
      }
      const before = lastUserSeq(session)
      const verdict = custom
        ? await classifyRemote(
          settings.classifier, text, await apiKeyValue(), controller.signal, userContext,
        )
        : await classifyWithRoute(ctx, route, text, session.id, controller.signal, userContext)
      if (timedOut) {
        finish('timeout')
        return
      }
      if (verdict === null) {
        finish('error')
        return
      }
      const branch = settings.decisions[verdict] ?? { action: 'stop', reply: '' }
      // A hands-on action and a pause the user arranged must wait for the
      // human; neither may be answered by the plugin.
      const alwaysStop = verdict === 'action' || verdict === 'pause'
      const wantsReply = !alwaysStop && branch.action === 'reply'
        && typeof branch.reply === 'string' && branch.reply.trim() !== ''
      if (!wantsReply) {
        finish(verdict === 'continue' ? 'configured_stop'
          : verdict === 'done' ? 'done'
            : verdict === 'choice' ? 'needs_choice'
              : verdict === 'pause' ? 'user_pause'
                : verdict === 'waiting' ? 'waiting' : 'needs_action')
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
        content: [{ type: 'text', text: branch.reply }],
        source: { kind: 'smart-continue' },
      })
      chains.set(id, chain + 1)
      saveSessionState()
      finish('replied', { reply: branch.reply, verdict })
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

/** Where the settings file lives, for diagnostics and tests. */
export { SETTINGS_PATH }
