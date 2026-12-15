/**
 * Sound and speech for Smart continue.
 *
 * A stop can play a system sound, a user-selected audio file, or a sentence
 * synthesized by a local TTS engine. Playback and synthesis happen in the Host
 * process, so closing browser tabs does not silence the notification.
 *
 * The only built-in TTS engine is llama.cpp's `llama-tts`; the user supplies a
 * GGUF TTS model (and, for models that need one, a multimodal projector).
 * Every other engine is configured as a shell command, which keeps the plugin
 * engine-agnostic. The command receives `{text}`, `{model}`, `{mmproj}`,
 * `{output}` and `{llama}` placeholders (quoted automatically) plus
 * `SMART_CONTINUE_*` environment variables, and must write the audio file to
 * `SMART_CONTINUE_OUTPUT`.
 * @module dsh-smart-continue/sound
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  accessSync, chmodSync, closeSync, constants as fsConstants, createWriteStream, existsSync,
  mkdirSync, openSync, readFileSync, readdirSync, readSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

/** Harness home. */
const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')

/** Root for this plugin's audio state. */
const AUDIO_ROOT = join(DSH_HOME, 'smart-continue')

/** Synthesized and downloaded audio. */
const TTS_DIR = join(AUDIO_ROOT, 'audio')

/** Cached models downloaded from a URL. */
const MODEL_DIR = join(AUDIO_ROOT, 'models')

/** llama.cpp installation. */
const LLAMA_DIR = join(AUDIO_ROOT, 'llama')

/** Current-install pointer. */
const LLAMA_CURRENT = join(LLAMA_DIR, 'current.json')

/** GitHub releases endpoint. */
const LLAMA_RELEASES = 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=30'

/** Longest synthesis command run. */
const TTS_TIMEOUT_MS = 180000

/** Longest playback run. */
const PLAY_TIMEOUT_MS = 30000

/** Longest audio file accepted for playback. */
const MAX_AUDIO_BYTES = 200 * 1024 * 1024

/** Last error and progress of a llama.cpp download. */
let llamaJob = { state: 'idle', downloaded: 0, total: 0, error: '', tag: '' }

/** In-flight download, so a second request joins instead of starting again. */
let llamaDownload

/** Last error and progress of a model download. */
let modelJob = { state: 'idle', downloaded: 0, total: 0, error: '', url: '' }

/** Cached release lookup. */
let releaseCache

/** Expand a leading `~` in a user path. */
export function expandHome(path) {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/** Run one process and collect bounded output. */
function runProcess(command, args, options = {}) {
  const timeoutMs = options.timeoutMs ?? PLAY_TIMEOUT_MS
  return new Promise((resolvePromise) => {
    let child
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      resolvePromise({ code: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error), timedOut: false })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.on('data', (chunk) => { if (stdout.length < 20000) stdout += String(chunk) })
    child.stderr?.on('data', (chunk) => { if (stderr.length < 20000) stderr += String(chunk) })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolvePromise({ code: -1, stdout, stderr: `${stderr}${error.message}`, timedOut })
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolvePromise({ code: code ?? -1, signal: signal ?? undefined, stdout, stderr, timedOut })
    })
  })
}

/** One-line error from a process result. */
function processError(result) {
  const detail = result.stderr.trim().split('\n').filter(Boolean).slice(-3).join(' ')
  if (result.timedOut) return 'The command timed out.'
  if (detail !== '') return detail
  return `The command exited with code ${result.code}.`
}

/**
 * Built-in sounds available on this operating system.
 * @returns {{id: string, label: string, file: string}[]} options, possibly empty.
 */
export function builtinSounds() {
  const candidates = []
  if (process.platform === 'darwin') {
    const dir = '/System/Library/Sounds'
    const names = ['Basso', 'Blow', 'Bottle', 'Frog', 'Funk', 'Glass', 'Hero', 'Morse', 'Ping', 'Pop', 'Purr', 'Sosumi', 'Submarine', 'Tink']
    for (const name of names) {
      const file = join(dir, `${name}.aiff`)
      if (existsSync(file)) candidates.push({ id: name, label: name, file })
    }
  } else if (process.platform === 'linux') {
    const dirs = [
      '/usr/share/sounds/freedesktop/stereo',
      '/usr/share/sounds/gnome/default/alerts',
      '/usr/share/sounds/Yaru/stereo',
    ]
    const wanted = ['complete', 'bell', 'message', 'dialog-warning', 'dialog-information', 'alarm-clock-elapsed']
    for (const dir of dirs) {
      if (!existsSync(dir)) continue
      for (const name of wanted) {
        for (const extension of ['.oga', '.ogg', '.wav']) {
          const file = join(dir, `${name}${extension}`)
          if (existsSync(file) && !candidates.some(entry => entry.id === name)) {
            candidates.push({ id: name, label: name, file })
          }
        }
      }
    }
  } else if (process.platform === 'win32') {
    const dir = join(process.env.WINDIR ?? 'C:\\Windows', 'Media')
    const names = [
      ['notify', 'notify.wav'],
      ['chimes', 'chimes.wav'],
      ['ding', 'ding.wav'],
      ['tada', 'tada.wav'],
      ['Windows Notify System Generic', 'Windows Notify System Generic.wav'],
    ]
    for (const [id, name] of names) {
      const file = join(dir, name)
      if (existsSync(file)) candidates.push({ id, label: id, file })
    }
  }
  return candidates
}

/** Resolve one built-in id to its file. */
function builtinFile(id) {
  const list = builtinSounds()
  return list.find(entry => entry.id === id) ?? list[0]
}

/** Whether a path names a readable regular file within the size bound. */
export async function validateAudioFile(path) {
  const expanded = resolve(expandHome(path))
  let stats
  try {
    stats = statSync(expanded)
  } catch (error) {
    throw new Error(`Cannot read ${expanded}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!stats.isFile()) throw new Error(`${expanded} is not a file.`)
  if (stats.size === 0) throw new Error(`${expanded} is empty.`)
  if (stats.size > MAX_AUDIO_BYTES) throw new Error(`${expanded} is larger than 200 MB.`)
  let descriptor
  try {
    accessSync(expanded, fsConstants.R_OK)
    descriptor = openSync(expanded, 'r')
    const probe = Buffer.alloc(1)
    readSync(descriptor, probe, 0, 1, 0)
  } catch (error) {
    throw new Error(`Cannot read ${expanded}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
  return expanded
}

/**
 * Play one audio file with the platform's native player.
 * @param path - absolute audio file.
 * @returns process result.
 */
export async function playAudioFile(path) {
  if (process.platform === 'darwin') {
    return runProcess('/usr/bin/afplay', [path])
  }
  if (process.platform === 'win32') {
    const escaped = path.replace(/'/g, "''")
    return runProcess('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(New-Object System.Media.SoundPlayer '${escaped}').PlaySync()`,
    ])
  }
  const players = [
    ['paplay', [path]],
    ['pw-play', [path]],
    ['canberra-gtk-play', ['-f', path]],
    ['aplay', ['-q', path]],
    ['ffplay', ['-nodisp', '-autoexit', '-loglevel', 'quiet', path]],
  ]
  for (const [command, args] of players) {
    const result = await runProcess(command, args)
    if (result.code === 0) return result
    // A missing player reports code -1 with an ENOENT diagnostic; try the next.
    if (!/ENOENT|not found/i.test(result.stderr)) return result
  }
  return { code: -1, stdout: '', stderr: 'No audio player was found (paplay, aplay, or ffplay).', timedOut: false }
}

/** Run one playback and turn a non-zero result into an error. */
async function playOrThrow(path) {
  const result = await playAudioFile(path)
  if (result.code !== 0) throw new Error(processError(result))
  return result
}

/** Shell-quote a placeholder value. */
function shellQuote(value) {
  if (process.platform === 'win32') return `"${String(value).replace(/"/g, '""')}"`
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

/**
 * Replace `{text}`, `{model}`, `{output}` and `{llama}` in a command with
 * quoted values. `{{name}}` is accepted too.
 * @param command - user command.
 * @param values - replacement values.
 * @returns expanded command.
 */
export function expandCommand(command, values) {
  return String(command).replace(/\{\{\s*(llama|model|mmproj|text|output)\s*\}\}|\{\s*(llama|model|mmproj|text|output)\s*\}/g,
    (_match, double, single) => shellQuote(values[double ?? single] ?? ''))
}

/** Download one URL to a file, reporting progress. */
async function downloadFile(url, destination, onProgress) {
  const response = await fetch(url, {
    headers: { 'user-agent': 'dsh-smart-continue', accept: '*/*' },
    redirect: 'follow',
  })
  if (!response.ok) throw new Error(`Download failed with HTTP ${response.status}.`)
  if (response.body === null) throw new Error('The download returned no body.')
  const total = Number(response.headers.get('content-length') ?? 0)
  mkdirSync(dirname(destination), { recursive: true })
  const output = createWriteStream(destination)
  let downloaded = 0
  try {
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!output.write(Buffer.from(value))) await once(output, 'drain')
      downloaded += value.byteLength
      onProgress?.(downloaded, total)
    }
    await new Promise((resolvePromise, rejectPromise) => {
      output.once('error', rejectPromise)
      output.end(resolvePromise)
    })
  } catch (error) {
    output.destroy()
    rmSync(destination, { force: true })
    throw error
  }
}

/** Pick the release asset that matches this machine. */
function wantsAsset(name) {
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? /macos-arm64/i.test(name) : /macos-x64/i.test(name)
  }
  if (process.platform === 'win32') {
    return process.arch === 'arm64' ? /(win|windows).*arm64/i.test(name) : /(win|windows).*(x64|x86_64)/i.test(name)
  }
  return process.arch === 'arm64' ? /(ubuntu|linux).*arm64/i.test(name) : /(ubuntu|linux).*(x64|x86_64)/i.test(name)
}

/** Whether an asset is a supported archive. */
function isArchive(name) {
  return /\.(tar\.gz|tgz|zip)$/i.test(name)
}

/**
 * Find the newest llama.cpp release with a binary for this machine.
 * @returns {{tag: string, name: string, url: string, size: number}} asset.
 */
export async function latestLlamaAsset() {
  if (releaseCache !== undefined && Date.now() - releaseCache.time < 30 * 60 * 1000) {
    return releaseCache.value
  }
  let response
  try {
    response = await fetch(LLAMA_RELEASES, {
      headers: {
        'user-agent': 'dsh-smart-continue',
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    })
  } catch (error) {
    throw new Error(`Cannot reach GitHub: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}.`)
  const releases = await response.json()
  if (!Array.isArray(releases)) throw new Error('GitHub returned an unexpected release list.')
  for (const release of releases) {
    if (release === null || typeof release !== 'object' || typeof release.tag_name !== 'string') continue
    if (!Array.isArray(release.assets)) continue
    const asset = release.assets.find(entry => typeof entry?.name === 'string'
      && wantsAsset(entry.name) && isArchive(entry.name))
    if (asset === undefined) continue
    const value = {
      tag: release.tag_name,
      name: asset.name,
      url: asset.browser_download_url,
      size: Number(asset.size ?? 0),
    }
    releaseCache = { time: Date.now(), value }
    return value
  }
  throw new Error('No llama.cpp release with a binary for this machine was found.')
}

/** Read the current llama.cpp installation. */
export function llamaStatus() {
  let current
  try {
    current = JSON.parse(readFileSync(LLAMA_CURRENT, 'utf8'))
  } catch (_error) {
    return { installed: false, job: { ...llamaJob } }
  }
  const binary = typeof current?.binary === 'string' ? current.binary : ''
  const installed = binary !== '' && existsSync(binary)
  return {
    installed,
    tag: typeof current?.tag === 'string' ? current.tag : undefined,
    binary: installed ? binary : undefined,
    installedAt: typeof current?.installedAt === 'number' ? current.installedAt : undefined,
    job: { ...llamaJob },
  }
}

/** Recursively find an executable by base name. */
function findExecutable(dir, names) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (_error) {
    return undefined
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isFile() && names.includes(entry.name)) return full
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = findExecutable(join(dir, entry.name), names)
    if (found !== undefined) return found
  }
  return undefined
}

/** Extract an archive with the platform tools. */
async function extractArchive(archive, destination) {
  mkdirSync(destination, { recursive: true })
  if (/\.zip$/i.test(archive)) {
    if (process.platform === 'win32') {
      const result = await runProcess('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${destination.replace(/'/g, "''")}' -Force`,
      ], { timeoutMs: 300000 })
      if (result.code !== 0) throw new Error(processError(result))
      return
    }
    const result = await runProcess('unzip', ['-q', '-o', archive, '-d', destination], { timeoutMs: 300000 })
    if (result.code !== 0) throw new Error(processError(result))
    return
  }
  const result = await runProcess('tar', ['-xzf', archive, '-C', destination], { timeoutMs: 300000 })
  if (result.code !== 0) throw new Error(processError(result))
}

/** Install one downloaded llama.cpp release. */
async function installLlama(asset) {
  const versionDir = join(LLAMA_DIR, 'versions', asset.tag.replace(/[^a-zA-Z0-9._-]/g, '_'))
  rmSync(versionDir, { recursive: true, force: true })
  mkdirSync(versionDir, { recursive: true })
  const archive = join(LLAMA_DIR, 'download', asset.name)
  try {
    await extractArchive(archive, versionDir)
    const names = process.platform === 'win32' ? ['llama-tts.exe'] : ['llama-tts']
    const binary = findExecutable(versionDir, names)
    if (binary === undefined) {
      throw new Error('The release does not contain a llama-tts binary.')
    }
    if (process.platform !== 'win32') chmodSync(binary, 0o755)
    mkdirSync(LLAMA_DIR, { recursive: true })
    const current = {
      tag: asset.tag,
      binary,
      asset: asset.name,
      installedAt: Date.now(),
    }
    writeFileSync(LLAMA_CURRENT, JSON.stringify(current, null, 2))
    // Keep only the version just installed; old builds are not rollback targets.
    for (const entry of readdirSync(join(LLAMA_DIR, 'versions'), { withFileTypes: true })) {
      const full = join(LLAMA_DIR, 'versions', entry.name)
      if (entry.isDirectory() && full !== versionDir) rmSync(full, { recursive: true, force: true })
    }
    return current
  } finally {
    rmSync(archive, { force: true })
  }
}

/** The llama.cpp download progress, safe to serialize. */
export function llamaJobStatus() {
  return { ...llamaJob }
}

/**
 * Download and install the newest llama.cpp binary in the background.
 * A running download is joined rather than restarted.
 * @returns {Promise<object>} current installation when it finishes.
 */
export function downloadLlama() {
  if (llamaDownload !== undefined) return llamaDownload
  llamaJob = { state: 'checking', downloaded: 0, total: 0, error: '', tag: '' }
  llamaDownload = (async () => {
    try {
      const asset = await latestLlamaAsset()
      llamaJob.tag = asset.tag
      llamaJob.state = 'downloading'
      llamaJob.total = asset.size
      const archive = join(LLAMA_DIR, 'download', asset.name)
      await downloadFile(asset.url, archive, (downloaded, total) => {
        llamaJob.downloaded = downloaded
        if (total > 0) llamaJob.total = total
      })
      llamaJob.state = 'installing'
      const current = await installLlama(asset)
      llamaJob = {
        state: 'done',
        downloaded: llamaJob.downloaded,
        total: llamaJob.total,
        error: '',
        tag: current.tag,
      }
      return current
    } catch (error) {
      llamaJob = {
        ...llamaJob,
        state: 'error',
        error: error instanceof Error ? error.message : String(error),
      }
      throw error
    } finally {
      llamaDownload = undefined
    }
  })()
  return llamaDownload
}

/** Remove the llama.cpp installation. */
export function deleteLlama() {
  const root = resolve(AUDIO_ROOT)
  const target = resolve(LLAMA_DIR)
  if (!target.startsWith(`${root}${sep}`) && target !== root) {
    throw new Error('Refusing to remove a directory outside the plugin state root.')
  }
  if (llamaDownload !== undefined) throw new Error('A download is running; wait for it to finish.')
  rmSync(target, { recursive: true, force: true })
  llamaJob = { state: 'idle', downloaded: 0, total: 0, error: '', tag: '' }
}

/**
 * Check for and install a newer llama.cpp when the user asked for automatic
 * updates. Custom TTS engines are never touched.
 * @param settings - effective settings.
 * @returns the installation when an update ran, otherwise undefined.
 */
export async function maybeAutoUpdateLlama(settings) {
  if (settings.sound.tts.engine !== 'llama' || settings.sound.tts.autoUpdate !== true) return undefined
  const status = llamaStatus()
  if (!status.installed || llamaDownload !== undefined) return undefined
  try {
    const latest = await latestLlamaAsset()
    if (latest.tag === status.tag) return undefined
    return await downloadLlama()
  } catch (error) {
    llamaJob = {
      ...llamaJob,
      state: 'error',
      error: error instanceof Error ? error.message : String(error),
    }
    return undefined
  }
}

/** Download a model URL into the plugin cache. */
async function cachedModel(url) {
  const hash = createHash('sha1').update(url).digest('hex').slice(0, 16)
  const name = basename(new URL(url).pathname) || 'model.gguf'
  const safe = name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100)
  const destination = join(MODEL_DIR, `${hash}-${safe}`)
  if (existsSync(destination) && statSync(destination).size > 0) return destination
  modelJob = { state: 'downloading', downloaded: 0, total: 0, error: '', url }
  try {
    await downloadFile(url, destination, (downloaded, total) => {
      modelJob.downloaded = downloaded
      if (total > 0) modelJob.total = total
    })
    modelJob = { state: 'done', downloaded: modelJob.downloaded, total: modelJob.total, error: '', url }
    return destination
  } catch (error) {
    modelJob = { state: 'error', downloaded: 0, total: 0, error: error instanceof Error ? error.message : String(error), url }
    throw error
  }
}

/** Current model download progress. */
export function modelJobStatus() {
  return { ...modelJob }
}

/**
 * Resolve a configured model path or URL to a local file.
 * @param model - path, URL, or empty.
 * @returns absolute path, or empty when no model was configured.
 */
export async function resolveModel(model) {
  const trimmed = typeof model === 'string' ? model.trim() : ''
  if (trimmed === '') return ''
  if (/^https?:\/\//i.test(trimmed)) return cachedModel(trimmed)
  const expanded = expandHome(trimmed)
  // Relative paths are read from the user's home, which is stable for a Host
  // process launched from an app bundle.
  const absolute = isAbsolute(expanded) ? expanded : resolve(homedir(), expanded)
  let stats
  try {
    stats = statSync(absolute)
  } catch (_error) {
    throw new Error(`The TTS model was not found: ${absolute}`)
  }
  if (!stats.isFile() || stats.size === 0) throw new Error(`The TTS model is not a readable file: ${absolute}`)
  return absolute
}

/** The default llama.cpp TTS command. */
export function defaultTtsCommand(hasModel, hasMmproj) {
  if (hasModel && hasMmproj) return '{llama} -m {model} -mm {mmproj} -p {text} -o {output}'
  if (hasModel) return '{llama} -m {model} -p {text} -o {output}'
  // A modern llama.cpp TTS build downloads the reference model itself.
  return '{llama} -hf ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF -p {text} -o {output}'
}

/**
 * Synthesize the configured text into a WAV file.
 * @param tts - `{text, engine, model, command, autoUpdate}`.
 * @param options - optional signal and progress.
 * @returns the generated audio path.
 */
export async function synthesize(tts, options = {}) {
  const text = typeof tts.text === 'string' ? tts.text.trim() : ''
  if (text === '') throw new Error('The TTS text is empty.')
  const status = llamaStatus()
  const engine = tts.engine === 'custom' ? 'custom' : 'llama'
  if (engine === 'llama' && !status.installed) {
    throw new Error('llama.cpp is not installed. Download it here, or choose a custom engine.')
  }
  if (options.signal?.aborted) throw new Error('Synthesis was cancelled.')
  mkdirSync(TTS_DIR, { recursive: true })
  const stamp = `${Date.now()}-${process.pid}`
  const output = join(TTS_DIR, `speech-${stamp}.wav`)
  const textFile = join(TTS_DIR, `speech-${stamp}.txt`)
  writeFileSync(textFile, text)
  try {
    const model = await resolveModel(tts.model)
    const mmproj = await resolveModel(tts.mmproj)
    const llama = status.binary ?? ''
    const configuredCommand = typeof tts.command === 'string' ? tts.command : ''
    const command = configuredCommand.trim() !== ''
      ? configuredCommand
      : defaultTtsCommand(model !== '', mmproj !== '')
    if (engine === 'custom' && configuredCommand.trim() === '') {
      throw new Error('A custom TTS engine needs a launch command.')
    }
    const values = { llama, model, mmproj, text, output }
    const expanded = expandCommand(command, values)
    const env = {
      ...process.env,
      SMART_CONTINUE_TEXT: text,
      SMART_CONTINUE_TEXT_FILE: textFile,
      SMART_CONTINUE_OUTPUT: output,
      SMART_CONTINUE_MODEL: model,
      SMART_CONTINUE_MMPROJ: mmproj,
      SMART_CONTINUE_LLAMA: llama,
    }
    const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'
    const args = process.platform === 'win32' ? ['/d', '/s', '/c', expanded] : ['-c', expanded]
    const result = await runProcess(shell, args, {
      cwd: TTS_DIR,
      env,
      timeoutMs: TTS_TIMEOUT_MS,
    })
    if (result.code !== 0) throw new Error(`TTS failed: ${processError(result)}`)
  } finally {
    rmSync(textFile, { force: true })
  }
  if (!existsSync(output) || statSync(output).size === 0) {
    throw new Error('The TTS command finished but did not write an audio file to SMART_CONTINUE_OUTPUT.')
  }
  return output
}

/**
 * Play whatever the settings select. Built-in and file sources are cheap;
 * TTS synthesizes first.
 * @param sound - effective sound settings.
 * @returns `{kind, file}` describing what played.
 */
export async function playConfigured(sound) {
  if (sound === null || typeof sound !== 'object' || sound.enabled !== true) {
    return { kind: 'none' }
  }
  if (sound.source === 'file') {
    const file = await validateAudioFile(String(sound.file ?? ''))
    await playOrThrow(file)
    return { kind: 'file', file }
  }
  if (sound.source === 'tts') {
    const file = await synthesize(sound.tts ?? {})
    await playOrThrow(file)
    return { kind: 'tts', file }
  }
  const entry = builtinFile(String(sound.builtin ?? ''))
  if (entry === undefined) throw new Error('No built-in system sound is available on this machine.')
  await playOrThrow(entry.file)
  return { kind: 'builtin', file: entry.file, id: entry.id }
}

/**
 * A test entry point that uses a settings-shaped object and reports the exact
 * failure, so the page can show a permission or missing-file problem.
 * @param sound - draft sound settings.
 * @returns `{kind, file}`.
 */
export async function testSound(sound) {
  return playConfigured({ ...sound, enabled: true })
}

/** Remove old synthesized files, keeping the latest few. */
export function pruneAudio() {
  let entries
  try {
    entries = readdirSync(TTS_DIR, { withFileTypes: true })
  } catch (_error) {
    return
  }
  const files = entries.filter(entry => entry.isFile() && entry.name.startsWith('speech-'))
    .map(entry => join(TTS_DIR, entry.name))
    .sort()
  for (const file of files.slice(0, Math.max(0, files.length - 20))) rmSync(file, { force: true })
}

/** Paths used by this module, exposed for diagnostics in the settings page. */
export const paths = {
  root: AUDIO_ROOT,
  audio: TTS_DIR,
  models: MODEL_DIR,
  llama: LLAMA_DIR,
}
