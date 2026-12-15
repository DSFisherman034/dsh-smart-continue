/**
 * Durable settings for Smart continue.
 *
 * The bundle row's `config` is a set of defaults written by the profile; this
 * file is the user's own configuration edited from the Plugins page. Keeping it
 * separate lets the page save without rewriting the profile's patch layer and
 * without restarting the plugin. The API key is not stored here when the
 * Host's credential store is available.
 * @module dsh-smart-continue/settings
 */

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Harness home, matching the rest of this plugin's state. */
const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')

/** File holding the user's settings. */
export const SETTINGS_PATH = join(DSH_HOME, 'smart-continue', 'settings.json')

/** Verdicts whose reaction can be configured. */
export const VERDICTS = ['continue', 'done', 'choice', 'action', 'pause', 'waiting']

/** Stop reasons that can play a sound. */
export const STOP_REASONS = [
  'done',
  'needs_choice',
  'needs_action',
  'user_pause',
  'waiting',
  'configured_stop',
  'cap',
  'error',
  'timeout',
  'question',
  'no_route',
  'turn',
  'unknown',
]

/** Sound sources. */
export const SOUND_SOURCES = ['builtin', 'file', 'tts']

/** TTS inference engines. */
export const TTS_ENGINES = ['llama', 'custom']

/** Upper bound on one custom reply. */
const MAX_REPLY_CHARS = 4000

/** Upper bound on the TTS text. */
const MAX_TTS_TEXT_CHARS = 4000

/** Upper bound on a command. */
const MAX_COMMAND_CHARS = 8000

/** Upper bound on a model path or URL. */
const MAX_MODEL_CHARS = 4000

/** Default number of consecutive automatic replies when the cap is on. */
export const DEFAULT_CAP = 3

/**
 * Build the effective defaults for this deployment.
 * @param {{reply?: string, maxAutoContinues?: number}} options - validated row config.
 * @returns fresh default settings.
 */
export function defaultSettings(options = {}) {
  const reply = typeof options.reply === 'string' && options.reply.trim() !== ''
    ? options.reply
    : '继续'
  const configuredCap = Number.isInteger(options.maxAutoContinues) && options.maxAutoContinues >= 0
    ? options.maxAutoContinues
    : DEFAULT_CAP
  return {
    version: 2,
    classifier: {
      baseUrl: '',
      model: '',
    },
    cap: {
      enabled: configuredCap > 0,
      max: configuredCap > 0 ? configuredCap : DEFAULT_CAP,
    },
    decisions: {
      continue: { action: 'reply', reply },
      done: { action: 'stop', reply: '' },
      choice: { action: 'stop', reply: '' },
      action: { action: 'stop', reply: '' },
      pause: { action: 'stop', reply: '' },
      waiting: { action: 'stop', reply: '' },
    },
    sound: {
      enabled: false,
      reasons: ['done', 'needs_choice', 'needs_action', 'waiting'],
      source: 'builtin',
      builtin: '',
      file: '',
      tts: {
        text: '',
        engine: 'llama',
        model: '',
        mmproj: '',
        command: '',
        autoUpdate: true,
      },
    },
  }
}

/** Whether a value is a plain object. */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** One bounded trimmed string, or a fallback. */
function text(value, fallback, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : fallback
}

/** One number within bounds. */
function integer(value, fallback, min, max) {
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback
}

/** A boolean, or a fallback. */
function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

/** Validate an HTTP(S) base URL; an empty string disables the custom route. */
function baseUrl(value, fallback) {
  if (value === undefined) return { value: fallback }
  if (typeof value !== 'string') return { error: 'Base URL must be text.' }
  const trimmed = value.trim()
  if (trimmed === '') return { value: '' }
  if (trimmed.length > 1000) return { error: 'Base URL is too long.' }
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { error: 'Base URL must start with http:// or https://.' }
    }
    return { value: url.toString().replace(/\/+$/, '') }
  } catch (_error) {
    return { error: 'Base URL is not a valid URL.' }
  }
}

/**
 * Read and merge saved settings over the deployment defaults.
 * A missing or unreadable file yields the defaults.
 * @param {{reply?: string, maxAutoContinues?: number}} options - row config defaults.
 * @returns effective settings.
 */
export function loadSettings(options = {}) {
  const defaults = defaultSettings(options)
  let raw
  try {
    raw = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8'))
  } catch (_error) {
    return defaults
  }
  if (!isObject(raw)) return defaults
  const sanitized = sanitizeSettings(raw, options)
  return sanitized.settings
}

/**
 * Validate a complete settings object and apply defaults for absent fields.
 * @param {unknown} input - untrusted object.
 * @param {{reply?: string, maxAutoContinues?: number}} options - row config defaults.
 * @returns {{settings: object, errors: Record<string, string>}} the clean settings and per-field errors.
 */
export function sanitizeSettings(input, options = {}) {
  const defaults = defaultSettings(options)
  const value = isObject(input) ? input : {}
  // Version 1 had one `wait` branch and one `needs_action` sound reason for
  // both a choice and a hands-on operation; version 2 splits them.
  const inputVersion = Number.isInteger(value.version) ? value.version : 1
  const errors = {}

  const classifierInput = isObject(value.classifier) ? value.classifier : {}
  const base = baseUrl(classifierInput.baseUrl, defaults.classifier.baseUrl)
  if (base.error !== undefined) errors['classifier.baseUrl'] = base.error
  const model = text(classifierInput.model, defaults.classifier.model, 300)
  if (base.value !== undefined && base.value !== '' && model === '') {
    errors['classifier.model'] = 'A model name is required when a base URL is set.'
  }
  // An API key is accepted only as a write-only field; it never round-trips.
  const apiKey = typeof classifierInput.apiKey === 'string' ? classifierInput.apiKey.trim() : undefined

  const capInput = isObject(value.cap) ? value.cap : {}
  const capEnabled = bool(capInput.enabled, defaults.cap.enabled)
  const capMax = integer(capInput.max, defaults.cap.max, 1, 999)
  if (capInput.max !== undefined && integer(capInput.max, -1, 1, 999) === -1) {
    errors['cap.max'] = 'The cap must be a whole number from 1 to 999.'
  }

  const decisionsInput = isObject(value.decisions) ? value.decisions : {}
  // Older settings had one `wait` branch covering both a choice and a hands-on
  // operation; it becomes the choice branch, and the action branch starts stopped.
  const legacyWait = isObject(decisionsInput.wait) ? decisionsInput.wait : {}
  const decisions = {}
  for (const verdict of VERDICTS) {
    const fallback = defaults.decisions[verdict]
    const saved = verdict === 'choice' && !isObject(decisionsInput.choice)
      ? legacyWait
      : decisionsInput[verdict]
    const branch = isObject(saved) ? saved : {}
    const requested = branch.action === 'reply' || branch.action === 'stop'
      ? branch.action
      : fallback.action
    // A hands-on action cannot be unblocked by a message, and a pause the user
    // arranged ends only when they come back themselves; both always stop.
    const action = verdict === 'action' || verdict === 'pause' ? 'stop' : requested
    const reply = text(branch.reply, fallback.reply, MAX_REPLY_CHARS)
    if (action === 'reply' && reply === '') {
      errors[`decisions.${verdict}.reply`] = 'Enter the message to send when this branch auto-replies.'
    }
    decisions[verdict] = { action, reply }
  }

  const soundInput = isObject(value.sound) ? value.sound : {}
  const soundEnabled = bool(soundInput.enabled, defaults.sound.enabled)
  const reasons = Array.isArray(soundInput.reasons)
    ? [...new Set(soundInput.reasons.filter(reason => typeof reason === 'string' && STOP_REASONS.includes(reason)))]
    : [...defaults.sound.reasons]
  if (inputVersion < 2 && reasons.includes('needs_action') && !reasons.includes('needs_choice')) {
    reasons.splice(reasons.indexOf('needs_action'), 0, 'needs_choice')
  }
  const source = SOUND_SOURCES.includes(soundInput.source) ? soundInput.source : defaults.sound.source
  const builtin = text(soundInput.builtin, defaults.sound.builtin, 200)
  const file = text(soundInput.file, defaults.sound.file, MAX_MODEL_CHARS)
  const ttsInput = isObject(soundInput.tts) ? soundInput.tts : {}
  const ttsText = text(ttsInput.text, defaults.sound.tts.text, MAX_TTS_TEXT_CHARS)
  const engine = TTS_ENGINES.includes(ttsInput.engine) ? ttsInput.engine : defaults.sound.tts.engine
  const ttsModel = text(ttsInput.model, defaults.sound.tts.model, MAX_MODEL_CHARS)
  const ttsMmproj = text(ttsInput.mmproj, defaults.sound.tts.mmproj, MAX_MODEL_CHARS)
  const command = typeof ttsInput.command === 'string'
    ? ttsInput.command.slice(0, MAX_COMMAND_CHARS)
    : defaults.sound.tts.command
  const autoUpdate = bool(ttsInput.autoUpdate, defaults.sound.tts.autoUpdate)

  if (soundEnabled && source === 'file' && file === '') {
    errors['sound.file'] = 'Enter the path of an audio file, or choose another source.'
  }
  if (soundEnabled && source === 'tts' && ttsText === '') {
    errors['sound.tts.text'] = 'Enter the text the TTS engine should speak.'
  }
  if (soundEnabled && source === 'tts' && engine === 'custom' && command.trim() === '') {
    errors['sound.tts.command'] = 'A custom TTS engine needs a launch command.'
  }

  const settings = {
    version: 2,
    classifier: {
      baseUrl: base.value ?? defaults.classifier.baseUrl,
      model,
    },
    cap: {
      enabled: capEnabled,
      max: capMax,
    },
    decisions,
    sound: {
      enabled: soundEnabled,
      reasons,
      source,
      builtin,
      file,
      tts: {
        text: ttsText,
        engine,
        model: ttsModel,
        mmproj: ttsMmproj,
        command,
        autoUpdate,
      },
    },
  }
  if (apiKey !== undefined && apiKey !== '') settings.classifier.apiKey = apiKey
  return { settings, errors }
}

/**
 * Persist settings atomically with owner-only permissions.
 * @param {object} settings - clean settings.
 */
export function saveSettings(settings) {
  mkdirSync(dirname(SETTINGS_PATH), { recursive: true })
  const temporary = `${SETTINGS_PATH}.tmp`
  writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 })
  try {
    chmodSync(temporary, 0o600)
  } catch (_error) {
    // Windows has no POSIX mode; writing still succeeded.
  }
  renameSync(temporary, SETTINGS_PATH)
}
