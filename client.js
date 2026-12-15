/**
 * Client half of Smart continue.
 *
 * Renders the composer chip, the Turn-tail decision block, and the plugin's
 * settings page on the Plugins page. Everything is served by the Host through
 * authenticated same-origin routes; settings are not kept in browser storage.
 */
window.__ModuleLoader__.load({
  id: 'dsh-smart-continue',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useState } = React

    const NS = 'keepRunning'
    const ROUTE = '/plugins/smart-continue/state'
    const DECISIONS_ROUTE = '/plugins/smart-continue/decisions'
    const RECHECK_ROUTE = '/plugins/smart-continue/recheck'
    const SETTINGS_ROUTE = '/plugins/smart-continue/settings'
    const SOUND_TEST_ROUTE = '/plugins/smart-continue/sound/test'
    const TTS_ROUTE = '/plugins/smart-continue/tts'
    const TTS_DOWNLOAD_ROUTE = '/plugins/smart-continue/tts/download'
    const TTS_DELETE_ROUTE = '/plugins/smart-continue/tts/delete'
    const TTS_TEST_ROUTE = '/plugins/smart-continue/tts/test'
    const CLASSIFIER_TEST_ROUTE = '/plugins/smart-continue/classifier/test'
    const POLL_MS = 2500

    const zh = {
      'chip.label': '智能继续',
      'chip.on': '本会话已开启智能继续：agent 停下来询问是否继续时自动回复（关掉标签页也生效）',
      'chip.off': '本会话智能继续：agent 停下来询问是否继续时自动回复“继续”',
      'chip.turningOn': '正在开启智能继续…',
      'chip.turningOff': '正在关闭智能继续…',
      'chip.failed': '无法更新智能继续状态',
      'block.title': '智能继续',
      'block.replied': '已自动输入「{reply}」',
      'block.done': '未自动继续：任务已完成',
      'block.needsChoice': '未自动继续：需要你选一个（回复选项即可）',
      'block.needsAction': '未自动继续：需要你手动操作（重启、运行命令或提权）',
      'block.userPause': '未自动继续：你安排了暂停（回来后再继续）',
      'block.waiting': '未自动继续：等待后台任务自己唤醒（无需你操作）',
      'block.error': '未自动继续：检查请求出错',
      'block.timeout': '未自动继续：检查超时',
      'block.cap': '未自动继续：已达到连续自动回复上限',
      'block.turn': '未自动继续：本回合异常结束',
      'block.question': '未自动继续：等待你回答提问',
      'block.noRoute': '未自动继续：没有可用的模型路由',
      'block.off': '未自动继续：智能继续已关闭',
      'block.superseded': '未自动继续：你已发来新的消息',
      'block.unknown': '未自动继续：未知原因',
      'block.configuredStop': '未自动继续：按你的场景设置停止',
      'recheck.button': '全文复核',
      'recheck.busy': '复核中…',
      'recheck.title': '用全文重新判断这条回复；之后 5 次检查也用全文',
      'recheck.continue': '应继续',
      'recheck.done': '任务已完成',
      'recheck.choice': '需要你选择',
      'recheck.action': '需要你操作',
      'recheck.pause': '已预约暂停',
      'recheck.waiting': '等待后台',
      'recheck.error': '复核失败',
      'settings.title': '智能继续设置',
      'settings.intro': '这些设置保存在宿主进程和磁盘上，对每个开启了智能继续的会话生效。关掉浏览器标签页也会继续工作。',
      'settings.loading': '正在读取设置…',
      'settings.loadFailed': '读取设置失败',
      'settings.retry': '重试',
      'settings.save': '保存',
      'settings.saving': '保存中…',
      'settings.discard': '放弃修改',
      'settings.saved': '已保存',
      'settings.unsaved': '有未保存的修改',
      'settings.resetDefaults': '恢复默认',
      'settings.defaultsReset': '已填入默认值，点击保存后生效。',
      'settings.saveFailed': '保存失败',
      'settings.error.modelRequired': '填写 Base URL 后还需要填写模型名。',
      'settings.error.replyRequired': '自动回复的分支必须填写回复内容。',
      'settings.error.capRange': '上限必须是 1 到 999 之间的整数。',
      'settings.error.fileRequired': '选择音频文件时必须填写文件路径。',
      'settings.error.ttsTextRequired': '选择语音合成时必须填写朗读文本。',
      'settings.storage': '设置文件：{path}',
      'settings.classifier.title': '判断模型',
      'settings.classifier.hint': '默认使用当前会话的模型。填写 OpenAI 兼容的 Base URL、模型名和 API Key 后，改用任意其他模型判断；判断问题和停下来的行为不变。',
      'settings.classifier.baseUrl': 'Base URL',
      'settings.classifier.baseUrlHint': '例如 https://api.openai.com/v1；留空表示使用会话模型。',
      'settings.classifier.model': '模型',
      'settings.classifier.modelHint': '模型名，例如 gpt-4o-mini。',
      'settings.classifier.apiKey': 'API Key',
      'settings.classifier.apiKeyHint': '保存在宿主凭据库（没有凭据库时用仅本人可读的设置文件），页面不会读回明文。留空表示不修改。',
      'settings.classifier.apiKeyConfigured': '已保存：{masked}',
      'settings.classifier.apiKeyClear': '删除已保存的 Key',
      'settings.classifier.apiKeyClearPending': '保存后删除已保存的 Key',
      'settings.classifier.test': '测试连接',
      'settings.classifier.testing': '连接中…',
      'settings.classifier.testOk': '连接成功：{reply}（{ms} ms）',
      'settings.classifier.testFailed': '连接失败',
      'settings.cap.title': '连续自动回复上限',
      'settings.cap.enabled': '限制连续自动回复次数',
      'settings.cap.hint': '计数只统计连续的自动回复。你发送任意真实消息或切换开关时清零；计数会持久化，重启 DSH 不会清零。关闭后不限制。',
      'settings.cap.max': '上限次数',
      'settings.cap.maxHint': '默认 3。达到上限后停止，并在回合末尾记录“已达到连续自动回复上限”。',
      'settings.decisions.title': '不同场景的反应',
      'settings.decisions.hint': '除「需要你操作」和「预约暂停」外，每个判断结果都可以选择停止或自动回复。默认保持现在的行为：征求继续时回复，其余停止。需要你手动操作时必须由人来做；你安排的暂停要等你回来。这两条分支永远停止，不会自动回复。',
      'settings.decisions.continue': '征求继续',
      'settings.decisions.continueHint': '只给你「继续或停止」两个选择时。',
      'settings.decisions.done': '任务完成',
      'settings.decisions.doneHint': '报告完成、总结结果、没有后续动作。',
      'settings.decisions.choice': '需要你选择',
      'settings.decisions.choiceHint': '在几个具体方案之间拍板、补充只有你知道的信息，或确认危险操作；回一个选项或「你自己选」就能解除，自动回复可填「你自己选，给我结果就行」。',
      'settings.decisions.action': '需要你操作',
      'settings.decisions.actionHint': '重启 DSH、在终端里跑命令、提权、插设备这类消息替代不了的事；这类只能等你操作完，永远停止。',
      'settings.decisions.pause': '预约暂停',
      'settings.decisions.pauseHint': '你说了要去睡或离开一会儿，agent 在等你回来；回来发消息就会继续，插件不会替你叫醒它。',
      'settings.decisions.waiting': '等待后台唤醒',
      'settings.decisions.waitingHint': '后台任务、定时器或通知会自己把它叫醒。',
      'settings.decisions.reaction': '反应',
      'settings.decisions.reply': '自动回复',
      'settings.decisions.alwaysStop': '永远停止（等你操作）',
      'settings.decisions.alwaysStopPause': '永远停止（等你回来）',
      'settings.decisions.stop': '停止等我',
      'settings.decisions.replyText': '回复内容',
      'settings.decisions.replyPlaceholder': '输入要发给 agent 的文字',
      'settings.decisions.note': '结构化提问、你主动中断的回合、失败的回合、检查出错和没有模型路由时永远停止，不会自动回复；「需要你操作」和「预约暂停」同样永远停止。',
      'settings.sound.title': '停下来的声音',
      'settings.sound.enabled': '停下来时播放声音',
      'settings.sound.enabledHint': '声音在宿主进程播放，关掉浏览器标签页也会响。',
      'settings.sound.reasons': '哪些原因播放',
      'settings.sound.reasonsHint': '只在这些停止原因出现时播放；自动回复成功时不会播放。',
      'settings.sound.source': '声音来源',
      'settings.sound.source.builtin': '系统音效',
      'settings.sound.source.file': '音频文件',
      'settings.sound.source.tts': '语音合成',
      'settings.sound.builtin': '系统音效',
      'settings.sound.builtinDefault': '默认（第一个可用）',
      'settings.sound.builtinEmpty': '这台机器没有找到可用的系统音效，请改用音频文件或语音合成。',
      'settings.sound.file': '音频文件路径',
      'settings.sound.fileHint': '填绝对路径。保存前先点“试听”，确认文件存在、有读取权限并且能播放。',
      'settings.sound.test': '试听',
      'settings.sound.testing': '播放中…',
      'settings.sound.testOk': '已播放。',
      'settings.sound.testFailed': '播放失败',
      'settings.sound.tts.text': '朗读文本',
      'settings.sound.tts.textHint': '任意文字；每次停下来时合成并播放。',
      'settings.sound.tts.textPlaceholder': '输入任意要朗读的文字',
      'settings.sound.tts.engine': '推理引擎',
      'settings.sound.tts.engine.llama': 'llama.cpp（默认）',
      'settings.sound.tts.engine.custom': '自定义命令',
      'settings.sound.tts.llamaInstalled': '已安装 llama.cpp {tag}',
      'settings.sound.tts.llamaMissing': '未安装 llama.cpp',
      'settings.sound.tts.download': '下载 llama.cpp',
      'settings.sound.tts.downloading': '下载中…',
      'settings.sound.tts.installing': '安装中…',
      'settings.sound.tts.delete': '删除 llama.cpp',
      'settings.sound.tts.deleteConfirm': '再点一次确认删除',
      'settings.sound.tts.autoUpdate': '自动更新 llama.cpp',
      'settings.sound.tts.autoUpdateHint': '定期检查 GitHub 上的最新构建；自定义引擎不处理更新。',
      'settings.sound.tts.customNote': '自定义引擎不会自动下载或更新，请自行维护。',
      'settings.sound.tts.model': 'GGUF 模型路径或 URL',
      'settings.sound.tts.modelHint': '支持 TTS 的主模型。填 URL 时会下载到插件缓存；留空则用默认 -hf 模型让 llama.cpp 自己下载。',
      'settings.sound.tts.mmproj': 'MMPROJ / 声码器路径（可选）',
      'settings.sound.tts.mmprojHint': '有些 TTS 模型需要第二个 mmproj 或声码器文件；不需要时留空。',
      'settings.sound.tts.command': '启动命令',
      'settings.sound.tts.commandHint': '支持 {llama}、{model}、{mmproj}、{text}、{output} 占位符（自动转义），也可读取 SMART_CONTINUE_* 环境变量。命令必须把音频写到 {output}。留空使用默认命令。',
      'settings.sound.tts.commandDefault': '使用默认命令',
      'settings.sound.tts.test': '合成并试听',
      'settings.sound.tts.testing': '合成中，可能需要一会儿…',
      'settings.sound.tts.testOk': '合成并播放成功。',
      'settings.sound.tts.testFailed': '合成失败',
      'settings.sound.reason.done': '任务完成',
      'settings.sound.reason.needs_choice': '需要你选择',
      'settings.sound.reason.needs_action': '需要你操作',
      'settings.sound.reason.user_pause': '预约暂停',
      'settings.sound.reason.waiting': '等待后台',
      'settings.sound.reason.configured_stop': '按设置停止',
      'settings.sound.reason.cap': '达到上限',
      'settings.sound.reason.error': '检查出错',
      'settings.sound.reason.timeout': '超时',
      'settings.sound.reason.question': '等待回答',
      'settings.sound.reason.no_route': '无模型路由',
      'settings.sound.reason.turn': '回合异常',
      'settings.sound.reason.unknown': '未知',
    }
    const en = {
      'chip.label': 'Smart continue',
      'chip.on': 'Smart continue is on for this session: the agent is answered automatically when it asks to continue (works with tabs closed)',
      'chip.off': 'Smart continue for this session: answer “continue” automatically when the agent asks whether to proceed',
      'chip.turningOn': 'Turning smart continue on…',
      'chip.turningOff': 'Turning smart continue off…',
      'chip.failed': 'Could not update smart continue',
      'block.title': 'Smart continue',
      'block.replied': 'Answered “{reply}” automatically',
      'block.done': 'Not continued: the task is complete',
      'block.needsChoice': 'Not continued: your choice is needed (reply with an option)',
      'block.needsAction': 'Not continued: hands-on action needed (restart, run a command, or grant access)',
      'block.userPause': 'Not continued: you arranged a pause (resumes when you are back)',
      'block.waiting': 'Not continued: waiting for a background task to wake it (no action needed)',
      'block.error': 'Not continued: the check request failed',
      'block.timeout': 'Not continued: the check timed out',
      'block.cap': 'Not continued: the consecutive reply limit was reached',
      'block.turn': 'Not continued: the turn ended abnormally',
      'block.question': 'Not continued: waiting for your answer',
      'block.noRoute': 'Not continued: no model route is available',
      'block.off': 'Not continued: smart continue was turned off',
      'block.superseded': 'Not continued: you sent a new message first',
      'block.unknown': 'Not continued: unknown reason',
      'block.configuredStop': 'Not continued: stopped by your scenario settings',
      'recheck.button': 'Recheck',
      'recheck.busy': 'Checking…',
      'recheck.title': 'Recheck this reply with its whole text; the next 5 checks also use full text',
      'recheck.continue': 'should continue',
      'recheck.done': 'task complete',
      'recheck.choice': 'needs your choice',
      'recheck.action': 'needs your action',
      'recheck.pause': 'paused until you return',
      'recheck.waiting': 'waiting on background',
      'recheck.error': 'recheck failed',
      'settings.title': 'Smart continue settings',
      'settings.intro': 'These settings live in the Host process and on disk, and apply to every session with smart continue on. They keep working with the browser tabs closed.',
      'settings.loading': 'Reading settings…',
      'settings.loadFailed': 'Could not read settings',
      'settings.retry': 'Retry',
      'settings.save': 'Save',
      'settings.saving': 'Saving…',
      'settings.discard': 'Discard changes',
      'settings.saved': 'Saved',
      'settings.unsaved': 'Unsaved changes',
      'settings.resetDefaults': 'Restore defaults',
      'settings.defaultsReset': 'Defaults filled in; save to apply them.',
      'settings.saveFailed': 'Could not save',
      'settings.error.modelRequired': 'A model name is required once a base URL is set.',
      'settings.error.replyRequired': 'Every branch set to auto reply needs reply text.',
      'settings.error.capRange': 'The cap must be a whole number from 1 to 999.',
      'settings.error.fileRequired': 'Enter the audio file path when the file source is selected.',
      'settings.error.ttsTextRequired': 'Enter the text to speak when TTS is selected.',
      'settings.storage': 'Settings file: {path}',
      'settings.classifier.title': 'Classifier model',
      'settings.classifier.hint': 'The session model is used by default. Enter an OpenAI-compatible base URL, model, and API key to use any other model; the question and the stopping behaviour stay the same.',
      'settings.classifier.baseUrl': 'Base URL',
      'settings.classifier.baseUrlHint': 'For example https://api.openai.com/v1. Leave empty to use the session model.',
      'settings.classifier.model': 'Model',
      'settings.classifier.modelHint': 'Model name, for example gpt-4o-mini.',
      'settings.classifier.apiKey': 'API key',
      'settings.classifier.apiKeyHint': 'Stored in the Host credential store (or an owner-only settings file when no store exists); the page never reads it back. Leave empty to keep the current key.',
      'settings.classifier.apiKeyConfigured': 'Saved: {masked}',
      'settings.classifier.apiKeyClear': 'Remove the saved key',
      'settings.classifier.apiKeyClearPending': 'The saved key will be removed when you save.',
      'settings.classifier.test': 'Test connection',
      'settings.classifier.testing': 'Connecting…',
      'settings.classifier.testOk': 'Connected: {reply} ({ms} ms)',
      'settings.classifier.testFailed': 'Connection failed',
      'settings.cap.title': 'Consecutive auto-reply cap',
      'settings.cap.enabled': 'Limit consecutive auto replies',
      'settings.cap.hint': 'The count only covers consecutive automatic replies. It resets when you send any real message or toggle the switch; it is persisted, so restarting DSH does not clear it. Turning the limit off removes it.',
      'settings.cap.max': 'Maximum replies',
      'settings.cap.maxHint': 'Default 3. At the cap it stops and the Turn tail records “consecutive reply limit reached”.',
      'settings.decisions.title': 'What each outcome does',
      'settings.decisions.hint': 'Every classified outcome except “Needs your action” and “You scheduled a pause” can stop or auto reply. The defaults keep today’s behaviour: reply when it asks to continue, stop on the rest. A hands-on action needs a human, and a pause you arranged lasts until you return, so both branches always stop and never auto reply.',
      'settings.decisions.continue': 'Asks to continue',
      'settings.decisions.continueHint': 'The only real choices are keep going or stop.',
      'settings.decisions.done': 'Task complete',
      'settings.decisions.doneHint': 'Reports completion, summarizes, or has nothing left to do.',
      'settings.decisions.choice': 'Needs your choice',
      'settings.decisions.choiceHint': 'Pick between named options, supply information only you have, or confirm a risky step; an option or “you pick” unblocks it. A typical auto reply is “you pick — just give me the result”.',
      'settings.decisions.action': 'Needs your action',
      'settings.decisions.actionHint': 'Restarting DSH, running a command in your terminal, granting access, or plugging in hardware — a message cannot do it. This branch always stops until you act.',
      'settings.decisions.pause': 'You scheduled a pause',
      'settings.decisions.pauseHint': 'You said you were going to sleep or step away, and the agent is waiting for you to come back; your next message resumes it. The plugin will not wake it for you.',
      'settings.decisions.waiting': 'Waiting on the background',
      'settings.decisions.waitingHint': 'A background job, timer, or notification will wake it.',
      'settings.decisions.reaction': 'Reaction',
      'settings.decisions.reply': 'Auto reply',
      'settings.decisions.alwaysStop': 'Always stops (waits for you)',
      'settings.decisions.alwaysStopPause': 'Always stops (until you return)',
      'settings.decisions.stop': 'Stop and wait',
      'settings.decisions.replyText': 'Reply text',
      'settings.decisions.replyPlaceholder': 'Enter the message to send to the agent',
      'settings.decisions.note': 'Structured questions, turns you interrupted, failed turns, classifier errors, and a missing model route always stop without a reply; so do “Needs your action” and “You scheduled a pause”.',
      'settings.sound.title': 'Sound when it stops',
      'settings.sound.enabled': 'Play a sound when it stops',
      'settings.sound.enabledHint': 'Played by the Host process, so it still rings with every browser tab closed.',
      'settings.sound.reasons': 'Play for these reasons',
      'settings.sound.reasonsHint': 'Only these stop reasons play a sound; a successful auto reply is silent.',
      'settings.sound.source': 'Sound source',
      'settings.sound.source.builtin': 'System sound',
      'settings.sound.source.file': 'Audio file',
      'settings.sound.source.tts': 'Text to speech',
      'settings.sound.builtin': 'System sound',
      'settings.sound.builtinDefault': 'Default (first available)',
      'settings.sound.builtinEmpty': 'No system sound was found on this machine; use an audio file or text to speech instead.',
      'settings.sound.file': 'Audio file path',
      'settings.sound.fileHint': 'Use an absolute path. Play it once before saving to confirm it exists, is readable, and can be played.',
      'settings.sound.test': 'Play once',
      'settings.sound.testing': 'Playing…',
      'settings.sound.testOk': 'Played.',
      'settings.sound.testFailed': 'Could not play',
      'settings.sound.tts.text': 'Text to speak',
      'settings.sound.tts.textHint': 'Any text; it is synthesized and played each time it stops.',
      'settings.sound.tts.textPlaceholder': 'Enter any text to speak',
      'settings.sound.tts.engine': 'Inference engine',
      'settings.sound.tts.engine.llama': 'llama.cpp (default)',
      'settings.sound.tts.engine.custom': 'Custom command',
      'settings.sound.tts.llamaInstalled': 'llama.cpp {tag} is installed',
      'settings.sound.tts.llamaMissing': 'llama.cpp is not installed',
      'settings.sound.tts.download': 'Download llama.cpp',
      'settings.sound.tts.downloading': 'Downloading…',
      'settings.sound.tts.installing': 'Installing…',
      'settings.sound.tts.delete': 'Delete llama.cpp',
      'settings.sound.tts.deleteConfirm': 'Click again to delete',
      'settings.sound.tts.autoUpdate': 'Keep llama.cpp up to date',
      'settings.sound.tts.autoUpdateHint': 'Checks GitHub for newer builds periodically; custom engines are never updated.',
      'settings.sound.tts.customNote': 'A custom engine is not downloaded or updated by the plugin; maintain it yourself.',
      'settings.sound.tts.model': 'GGUF model path or URL',
      'settings.sound.tts.modelHint': 'The main TTS model. A URL is downloaded into the plugin cache; leaving it empty uses a default -hf model that llama.cpp downloads itself.',
      'settings.sound.tts.mmproj': 'MMPROJ / vocoder path (optional)',
      'settings.sound.tts.mmprojHint': 'Some TTS models need a second mmproj or vocoder file; leave empty when yours does not.',
      'settings.sound.tts.command': 'Launch command',
      'settings.sound.tts.commandHint': 'Supports {llama}, {model}, {mmproj}, {text}, and {output} placeholders (quoted automatically), or the SMART_CONTINUE_* environment variables. The command must write audio to {output}. Leave empty for the default command.',
      'settings.sound.tts.commandDefault': 'Use the default command',
      'settings.sound.tts.test': 'Synthesize and play',
      'settings.sound.tts.testing': 'Synthesizing; this can take a while…',
      'settings.sound.tts.testOk': 'Synthesized and played.',
      'settings.sound.tts.testFailed': 'Synthesis failed',
      'settings.sound.reason.done': 'Task complete',
      'settings.sound.reason.needs_choice': 'Needs your choice',
      'settings.sound.reason.needs_action': 'Needs your action',
      'settings.sound.reason.user_pause': 'Paused by you',
      'settings.sound.reason.waiting': 'Waiting on background',
      'settings.sound.reason.configured_stop': 'Stopped by settings',
      'settings.sound.reason.cap': 'Cap reached',
      'settings.sound.reason.error': 'Check failed',
      'settings.sound.reason.timeout': 'Timed out',
      'settings.sound.reason.question': 'Awaiting your answer',
      'settings.sound.reason.no_route': 'No model route',
      'settings.sound.reason.turn': 'Turn ended abnormally',
      'settings.sound.reason.unknown': 'Unknown',
    }

    /** Decision reason to locale key. Unknown codes fall back to the generic text. */
    const REASON_KEYS = {
      replied: 'block.replied',
      done: 'block.done',
      needs_choice: 'block.needsChoice',
      needs_action: 'block.needsAction',
      user_pause: 'block.userPause',
      waiting: 'block.waiting',
      configured_stop: 'block.configuredStop',
      error: 'block.error',
      timeout: 'block.timeout',
      cap: 'block.cap',
      turn: 'block.turn',
      question: 'block.question',
      no_route: 'block.noRoute',
      off: 'block.off',
      superseded: 'block.superseded',
      unknown: 'block.unknown',
    }

    const VERDICTS = ['continue', 'done', 'choice', 'action', 'pause', 'waiting']
    const STOP_REASONS = [
      'done', 'needs_choice', 'needs_action', 'user_pause', 'waiting', 'configured_stop', 'cap', 'error',
      'timeout', 'question', 'no_route', 'turn', 'unknown',
    ]

    const css = [
      '.dsh-kr-chip{display:inline-flex;align-items:center;gap:5px;height:28px;min-width:0;max-width:220px;',
      'padding:0 8px;border:none;border-radius:var(--dsw-radius-sm);outline:none;background:transparent;',
      'color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;font-weight:500;cursor:pointer;',
      'font-family:inherit}',
      '@media (hover:hover){.dsh-kr-chip:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}',
      '.dsh-kr-chip:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}',
      '.dsh-kr-chip:disabled{cursor:default;color:var(--dsw-alias-label-dimmed)}',
      '.dsh-kr-chip-glyph{display:inline-flex;flex:0 0 auto;opacity:.9}',
      '.dsh-kr-on{color:var(--dsw-alias-state-business-primary)}',
      '.dsh-kr-on .dsh-kr-chip-glyph{opacity:1}',
      '.dsh-kr-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '@container (max-width:460px){.dsh-kr-label{display:none}}',
      '.dsh-kr-block{display:flex;align-items:center;gap:6px;margin:6px 0;padding:5px 9px;border-radius:8px;',
      'background:color-mix(in srgb,currentColor 6%,transparent);color:var(--dsw-alias-label-secondary);',
      'font-size:12px;line-height:18px;min-width:0}',
      '.dsh-kr-block-icon{display:inline-flex;flex:0 0 auto;opacity:.85}',
      '.dsh-kr-block-title{flex:0 0 auto;font-weight:600}',
      '.dsh-kr-block-sep{flex:0 0 auto;opacity:.4}',
      '.dsh-kr-block-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-kr-block-ok{color:var(--dsw-alias-state-business-primary)}',
      '.dsh-kr-block-recheck{flex:0 0 auto;opacity:.75}',
      '.dsh-kr-recheck{margin-left:auto;flex:0 0 auto;border:1px solid color-mix(in srgb,currentColor 25%,transparent);',
      'background:transparent;color:inherit;border-radius:6px;padding:1px 6px;font:inherit;font-size:11px;cursor:pointer;opacity:.8}',
      '.dsh-kr-recheck:hover:not(:disabled){opacity:1;background:color-mix(in srgb,currentColor 8%,transparent)}',
      '.dsh-kr-recheck:disabled{opacity:.5;cursor:default}',
      '.dsh-kr-block-done{color:var(--dsw-alias-state-success-primary);',
      'background:color-mix(in srgb,currentColor 9%,transparent)}',
      '.dsh-kr-settings{display:flex;flex-direction:column;gap:18px;width:100%;max-width:760px;',
      'color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}',
      '.dsh-kr-settings-head{display:flex;flex-direction:column;gap:5px}',
      '.dsh-kr-settings-title{margin:0;font-size:16px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.dsh-kr-settings-intro{margin:0;color:var(--dsw-alias-label-secondary)}',
      '.dsh-kr-card{display:flex;flex-direction:column;gap:14px;padding:16px;border:1px solid var(--dsw-alias-border-l2);',
      'border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1))}',
      '.dsh-kr-card-head{display:flex;flex-direction:column;gap:4px}',
      '.dsh-kr-card-title{margin:0;font-size:14px;line-height:22px;font-weight:600}',
      '.dsh-kr-card-hint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      '.dsh-kr-card-body{display:flex;flex-direction:column;gap:14px}',
      '.dsh-kr-row{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;flex-wrap:wrap}',
      '.dsh-kr-row-text{display:flex;flex-direction:column;gap:2px;min-width:180px;flex:1 1 220px}',
      '.dsh-kr-row-label{font-weight:500;color:var(--dsw-alias-label-primary)}',
      '.dsh-kr-row-hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
      '.dsh-kr-row-control{display:flex;flex-direction:column;align-items:stretch;gap:6px;flex:1 1 280px;max-width:100%}',
      '.dsh-kr-input,.dsh-kr-textarea,.dsh-kr-select{box-sizing:border-box;width:100%;min-width:0;border:1px solid var(--dsw-alias-border-l2);',
      'border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);',
      'font:inherit;font-size:13px;line-height:20px;padding:6px 8px;outline:none}',
      '.dsh-kr-input::placeholder,.dsh-kr-textarea::placeholder{color:var(--dsw-alias-label-dimmed)}',
      '.dsh-kr-input:focus-visible,.dsh-kr-textarea:focus-visible,.dsh-kr-select:focus-visible{',
      'border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 2px var(--dsw-focus-ring-color,color-mix(in srgb,var(--dsw-alias-state-business-primary) 25%,transparent))}',
      '.dsh-kr-input:disabled,.dsh-kr-textarea:disabled,.dsh-kr-select:disabled{opacity:.6;cursor:not-allowed}',
      '.dsh-kr-textarea{resize:vertical;min-height:66px}',
      '.dsh-kr-mono{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;line-height:18px}',
      '.dsh-kr-switch{position:relative;flex:0 0 auto;width:36px;height:20px;padding:0;border:none;border-radius:999px;',
      'background:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-border-l3));cursor:pointer;transition:background 120ms ease}',
      '.dsh-kr-switch:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}',
      '.dsh-kr-switch:disabled{opacity:.5;cursor:not-allowed}',
      '.dsh-kr-switch-knob{position:absolute;top:3px;left:3px;width:14px;height:14px;border-radius:50%;background:#fff;',
      'box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform 120ms ease}',
      '.dsh-kr-switch-on{background:var(--dsw-alias-state-business-primary)}',
      '.dsh-kr-switch-on .dsh-kr-switch-knob{transform:translateX(16px)}',
      '.dsh-kr-seg{display:inline-flex;flex-wrap:wrap;gap:2px;padding:2px;border-radius:var(--dsw-radius-sm);',
      'background:var(--dsw-alias-bg-layer-2,#f2f3f5);align-self:flex-start}',
      '.dsh-kr-seg-btn{border:none;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:calc(var(--dsw-radius-sm) - 1px);',
      'padding:3px 9px;font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.dsh-kr-seg-btn:hover{color:var(--dsw-alias-label-primary)}',
      '.dsh-kr-seg-btn[aria-pressed="true"]{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);',
      'box-shadow:0 1px 2px rgba(0,0,0,.08)}',
      '.dsh-kr-reasons{display:flex;flex-wrap:wrap;gap:6px}',
      '.dsh-kr-reason{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:999px;',
      'border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;cursor:pointer;',
      'user-select:none}',
      '.dsh-kr-reason input{accent-color:var(--dsw-alias-state-business-primary);margin:0}',
      '.dsh-kr-reason-on{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-primary);',
      'background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent)}',
      '.dsh-kr-btns{display:flex;align-items:center;flex-wrap:wrap;gap:8px}',
      '.dsh-kr-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;border:1px solid var(--dsw-alias-border-l2);',
      'background:transparent;color:var(--dsw-alias-label-primary);border-radius:var(--dsw-radius-sm);padding:4px 10px;',
      'font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.dsh-kr-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.dsh-kr-btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}',
      '.dsh-kr-btn:disabled{opacity:.5;cursor:not-allowed}',
      '.dsh-kr-btn-primary{border-color:transparent;background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-state-business-primary));',
      'color:var(--dsw-alias-label-primary-foreground,#fff)}',
      '.dsh-kr-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-state-business-primary))}',
      '.dsh-kr-btn-danger{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);',
      'color:var(--dsw-alias-state-error-primary)}',
      '.dsh-kr-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}',
      '.dsh-kr-actions{position:sticky;bottom:0;display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:10px 0 2px;',
      'background:linear-gradient(to top,var(--dsw-alias-bg-base) 70%,transparent);z-index:1}',
      '.dsh-kr-actions-spacer{flex:1 1 auto}',
      '.dsh-kr-status{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.dsh-kr-ok{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-success-primary)}',
      '.dsh-kr-error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}',
      '.dsh-kr-note{margin:0;padding:8px 10px;border-radius:var(--dsw-radius-sm);font-size:12px;line-height:18px;',
      'color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2,color-mix(in srgb,currentColor 5%,transparent))}',
      '.dsh-kr-progress{width:100%;height:6px;accent-color:var(--dsw-alias-state-business-primary)}',
      '.dsh-kr-stack{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.dsh-kr-inline{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.dsh-kr-verdict{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--dsw-alias-border-l2);',
      'border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}',
      '.dsh-kr-verdict-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}',
      '.dsh-kr-verdict-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}',
      '.dsh-kr-verdict-head>.dsh-kr-seg,.dsh-kr-verdict-head>.dsh-kr-small{flex:0 0 auto}',
      '.dsh-kr-verdict-name{font-weight:600;font-size:13px}',
      '.dsh-kr-verdict-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:17px}',
      '.dsh-kr-verdict-body{display:flex;flex-direction:column;gap:6px}',
      '.dsh-kr-small{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.dsh-kr-path{overflow-wrap:anywhere}',
      '@media (max-width:520px){.dsh-kr-row{flex-direction:column;gap:8px}.dsh-kr-row-control{flex-basis:auto;width:100%}.dsh-kr-verdict-head{flex-wrap:wrap}}',
    ].join('')

    /** A small loop-with-play glyph used by the chip and the Turn tail. */
    function ContinueGlyph({ size = 14 }) {
      return React.createElement('svg', {
        viewBox: '0 0 16 16', width: size, height: size, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        React.createElement('path', { d: 'M12.9 5.2A5.45 5.45 0 1 0 13.2 9.8' }),
        React.createElement('path', { d: 'M13.2 2.4v3.3H9.9' }),
        React.createElement('path', { d: 'M6.4 5.5 10.3 8l-3.9 2.5V5.5Z', fill: 'currentColor', stroke: 'none' }),
      )
    }

    /** Read one Session's Host switch; a failed read leaves the chip off. */
    async function readState(sessionId) {
      const url = `${ROUTE}?sessionId=${encodeURIComponent(String(sessionId))}`
      const response = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`smart-continue: state read failed (${response.status})`)
      const body = await response.json()
      return body.enabled === true
    }

    /** Write one Session's Host switch and return its acknowledged value. */
    async function writeState(sessionId, enabled) {
      const response = await fetch(ROUTE, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sessionId: String(sessionId), enabled }),
      })
      if (!response.ok) throw new Error(`smart-continue: state write failed (${response.status})`)
      const body = await response.json()
      return body.enabled === true
    }

    /** Read the retained decisions of one Session. */
    async function readDecisions(sessionId) {
      const url = `${DECISIONS_ROUTE}?sessionId=${encodeURIComponent(String(sessionId))}`
      const response = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`smart-continue: decisions read failed (${response.status})`)
      const body = await response.json()
      return Array.isArray(body.decisions) ? body.decisions : []
    }

    /** Recheck the latest reply with its whole text. */
    async function recheckFullText(sessionId) {
      const response = await fetch(RECHECK_ROUTE, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sessionId: String(sessionId) }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error ?? `recheck failed (${response.status})`)
      return body.verdict
    }

    /** One JSON request with the Host's error text preserved. */
    async function requestJson(url, options = {}) {
      const response = await fetch(url, {
        method: options.method ?? 'GET',
        credentials: 'same-origin',
        headers: {
          accept: 'application/json',
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        const error = new Error(body.error ?? `HTTP ${response.status}`)
        error.fields = body.fields
        throw error
      }
      return body
    }

    /** First field error, when the Host supplied one. */
    function errorText(error) {
      if (error !== null && typeof error === 'object' && error.fields !== undefined) {
        const first = Object.values(error.fields)[0]
        if (typeof first === 'string') return first
      }
      return error instanceof Error ? error.message : String(error)
    }

    /* One process-local poll shared by every Turn tail of the open Session. */
    const decisionListeners = new Map()
    let decisionTimer
    let decisionInflight = false

    function pollDecisions() {
      if (decisionInflight) return
      decisionInflight = true
      const reads = []
      for (const [sessionId, listeners] of decisionListeners) {
        reads.push(readDecisions(sessionId).then((list) => {
          for (const listener of listeners) listener(list)
        }, () => undefined))
      }
      Promise.all(reads).finally(() => { decisionInflight = false })
    }

    /** Subscribe one tail component to its Session's decisions. */
    function subscribeDecisions(sessionId, listener) {
      const key = String(sessionId)
      let listeners = decisionListeners.get(key)
      if (listeners === undefined) {
        listeners = new Set()
        decisionListeners.set(key, listeners)
      }
      listeners.add(listener)
      if (decisionTimer === undefined) {
        decisionTimer = setInterval(pollDecisions, POLL_MS)
        pollDecisions()
      }
      return () => {
        const live = decisionListeners.get(key)
        if (live !== undefined) {
          live.delete(listener)
          if (live.size === 0) decisionListeners.delete(key)
        }
        if (decisionListeners.size === 0 && decisionTimer !== undefined) {
          clearInterval(decisionTimer)
          decisionTimer = undefined
        }
      }
    }

    /** One composer chip toggling smart continue for the current Session. */
    function KeepRunningChip({ sessionId, t }) {
      const [enabled, setEnabled] = useState(false)
      const [busy, setBusy] = useState(false)
      const [failed, setFailed] = useState(false)

      useEffect(() => {
        let live = true
        setEnabled(false)
        readState(sessionId).then((value) => {
          if (live) setEnabled(value)
        }, () => undefined)
        return () => { live = false }
      }, [sessionId])

      const toggle = useCallback(() => {
        setBusy(true)
        setFailed(false)
        setEnabled(current => !current)
        writeState(sessionId, !enabled).then((value) => {
          setEnabled(value)
          setBusy(false)
        }, () => {
          setEnabled(enabled)
          setFailed(true)
          setBusy(false)
        })
        // `enabled` is captured for the rollback above; the optimistic flip is the intent.
      }, [enabled])

      const title = failed
        ? t('chip.failed')
        : busy
          ? t(enabled ? 'chip.turningOff' : 'chip.turningOn')
          : t(enabled ? 'chip.on' : 'chip.off')

      return React.createElement(React.Fragment, null,
        React.createElement('style', null, css),
        React.createElement('button', {
          type: 'button',
          className: enabled ? 'dsh-kr-chip dsh-kr-on' : 'dsh-kr-chip',
          'aria-pressed': enabled,
          'aria-label': t('chip.label'),
          title,
          disabled: busy,
          onMouseDown: event => event.preventDefault(),
          onClick: toggle,
        },
          React.createElement('span', { className: 'dsh-kr-chip-glyph' }, React.createElement(ContinueGlyph, { size: 14 })),
          React.createElement('span', { className: 'dsh-kr-label' }, t('chip.label')),
        ),
      )
    }

    /**
     * One block under a Turn the Host checked: what it did and, when it did
     * nothing, the fixed reason. Turns without a retained decision render nothing.
     */
    function KeepRunningTail({ turn, sessionId, t }) {
      const [decisions, setDecisions] = useState([])
      const [recheck, setRecheck] = useState(undefined)
      const [rechecking, setRechecking] = useState(false)
      useEffect(() => subscribeDecisions(sessionId, setDecisions), [sessionId])
      useEffect(() => { setRecheck(undefined) }, [sessionId])
      const decision = decisions.find(entry => entry.turn === turn.turn)
      if (decision === undefined) return null
      const latestTurn = decisions.reduce((highest, entry) => Math.max(highest, entry.turn), 0)
      const key = REASON_KEYS[decision.reason] ?? 'block.unknown'
      const text = decision.reason === 'replied'
        ? t(key, { reply: decision.reply ?? '继续' })
        : t(key)
      const recheckLabel = recheck === 'error'
        ? t('recheck.error')
        : recheck === undefined ? undefined : t(`recheck.${recheck}`)
      const runRecheck = () => {
        setRechecking(true)
        recheckFullText(sessionId).then((verdict) => {
          setRecheck(verdict ?? 'error')
          setRechecking(false)
        }, () => {
          setRecheck('error')
          setRechecking(false)
        })
      }
      return React.createElement(React.Fragment, null,
        React.createElement('style', null, css),
        React.createElement('div', {
          className: decision.reason === 'replied'
            ? 'dsh-kr-block dsh-kr-block-ok'
            : decision.reason === 'done' ? 'dsh-kr-block dsh-kr-block-done' : 'dsh-kr-block',
          'data-smart-continue': decision.reason,
        },
          React.createElement('span', { className: 'dsh-kr-block-icon' }, React.createElement(ContinueGlyph, { size: 13 })),
          React.createElement('span', { className: 'dsh-kr-block-title' }, t('block.title')),
          React.createElement('span', { className: 'dsh-kr-block-sep', 'aria-hidden': true }, '·'),
          React.createElement('span', { className: 'dsh-kr-block-text' }, text),
          recheckLabel === undefined ? null : React.createElement('span', { className: 'dsh-kr-block-recheck' }, `· ${recheckLabel}`),
          turn.turn !== latestTurn || decision.truncated !== true ? null : React.createElement('button', {
            type: 'button',
            className: 'dsh-kr-recheck',
            title: t('recheck.title'),
            disabled: rechecking || recheck !== undefined,
            onMouseDown: event => event.preventDefault(),
            onClick: runRecheck,
          }, rechecking ? t('recheck.busy') : t('recheck.button')),
        ),
      )
    }

    /* ---- Settings page controls ---------------------------------------- */

    const h = React.createElement

    /** A card with a title and an optional hint. */
    function SettingsCard({ title, hint, children }) {
      return h('section', { className: 'dsh-kr-card' },
        h('div', { className: 'dsh-kr-card-head' },
          h('h3', { className: 'dsh-kr-card-title' }, title),
          hint === undefined ? null : h('p', { className: 'dsh-kr-card-hint' }, hint),
        ),
        h('div', { className: 'dsh-kr-card-body' }, children),
      )
    }

    /** A label/hint column with a control column. */
    function SettingsRow({ id, label, hint, children }) {
      return h('div', { className: 'dsh-kr-row' },
        h('div', { className: 'dsh-kr-row-text' },
          h('label', { className: 'dsh-kr-row-label', htmlFor: id }, label),
          hint === undefined ? null : h('p', { className: 'dsh-kr-row-hint' }, hint),
        ),
        h('div', { className: 'dsh-kr-row-control' }, children),
      )
    }

    /** A role="switch" button. */
    function Switch({ id, checked, onChange, label, disabled = false }) {
      return h('button', {
        id,
        type: 'button',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': label,
        className: checked ? 'dsh-kr-switch dsh-kr-switch-on' : 'dsh-kr-switch',
        disabled,
        onClick: () => onChange(!checked),
      }, h('span', { className: 'dsh-kr-switch-knob', 'aria-hidden': true }))
    }

    /** A small segmented control. */
    function Segmented({ id, value, options, onChange, label }) {
      return h('div', { id, className: 'dsh-kr-seg', role: 'group', 'aria-label': label },
        options.map(option => h('button', {
          key: option.value,
          type: 'button',
          className: 'dsh-kr-seg-btn',
          'aria-pressed': value === option.value,
          onClick: () => onChange(option.value),
        }, option.label)))
    }

    /** One inline test result. */
    function TestResult({ result }) {
      if (result === undefined || result === null) return null
      if (result.busy === true) return h('p', { className: 'dsh-kr-status', role: 'status' }, result.text)
      return h('p', { className: result.ok === true ? 'dsh-kr-ok' : 'dsh-kr-error', role: 'status' }, result.text)
    }

    /** Format a byte count for a progress line. */
    function megabytes(bytes) {
      return `${(Number(bytes) / 1e6).toFixed(1)} MB`
    }

    /** A progress line for the llama.cpp download. */
    function LlamaProgress({ job, t }) {
      const total = Number(job.total ?? 0)
      const downloaded = Number(job.downloaded ?? 0)
      const percent = total > 0 ? Math.min(100, Math.floor(downloaded / total * 100)) : undefined
      const label = job.state === 'installing'
        ? t('settings.sound.tts.installing')
        : `${t('settings.sound.tts.downloading')} ${megabytes(downloaded)}${total > 0 ? ` / ${megabytes(total)} (${percent}%)` : ''}`
      return h('div', { className: 'dsh-kr-stack' },
        h('p', { className: 'dsh-kr-status', role: 'status' }, label),
        percent === undefined ? null : h('progress', { className: 'dsh-kr-progress', value: downloaded, max: total, 'aria-label': label }),
      )
    }

    /** Fill branches a stale Host response omitted, so the page cannot crash. */
    function completeDecisions(settings) {
      const next = structuredClone(settings)
      next.decisions ??= {}
      for (const verdict of VERDICTS) {
        if (next.decisions[verdict] === undefined) next.decisions[verdict] = { action: 'stop', reply: '' }
      }
      return next
    }

    /** The plugin's settings page, registered on the bundle's Plugins page. */
    function SettingsPage({ t }) {
      const [saved, setSaved] = useState(undefined)
      const [draft, setDraft] = useState(undefined)
      const [meta, setMeta] = useState(undefined)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [saving, setSaving] = useState(false)
      const [apiKey, setApiKey] = useState('')
      const [clearApiKey, setClearApiKey] = useState(false)
      const [classifierTest, setClassifierTest] = useState(undefined)
      const [soundTest, setSoundTest] = useState(undefined)
      const [ttsTest, setTtsTest] = useState(undefined)
      const [deleteArmed, setDeleteArmed] = useState(false)
      const [llamaBusy, setLlamaBusy] = useState(false)

      const load = useCallback(async () => {
        const body = await requestJson(SETTINGS_ROUTE)
        const settings = completeDecisions(body.settings)
        setSaved(settings)
        setDraft(structuredClone(settings))
        setMeta(body.meta)
        setError('')
      }, [])

      useEffect(() => {
        let live = true
        load().catch((failure) => { if (live) setError(`${t('settings.loadFailed')}: ${errorText(failure)}`) })
        return () => { live = false }
      }, [load])

      const refreshTts = useCallback(async () => {
        const body = await requestJson(TTS_ROUTE)
        setMeta(current => current === undefined ? current : {
          ...current,
          llama: body.llama,
          model: body.model,
          sounds: body.sounds,
        })
      }, [])

      const jobState = meta?.llama?.job?.state
      useEffect(() => {
        if (!['checking', 'downloading', 'installing'].includes(jobState)) return undefined
        const timer = setInterval(() => {
          refreshTts().catch(() => undefined)
        }, 1500)
        return () => clearInterval(timer)
      }, [jobState, refreshTts])

      useEffect(() => {
        if (!deleteArmed) return undefined
        const timer = setTimeout(() => setDeleteArmed(false), 3200)
        return () => clearTimeout(timer)
      }, [deleteArmed])

      if (saved === undefined || draft === undefined || meta === undefined) {
        return h('div', { className: 'dsh-kr-settings' },
          h('style', null, css),
          h('p', { className: 'dsh-kr-status', role: 'status' }, error === '' ? t('settings.loading') : error),
          error === '' ? null : h('button', {
            type: 'button',
            className: 'dsh-kr-btn',
            onClick: () => { setError(''); load().catch(failure => setError(errorText(failure))) },
          }, t('settings.retry')),
        )
      }

      const dirty = JSON.stringify(draft) !== JSON.stringify(saved) || apiKey.trim() !== '' || clearApiKey
      const bundled = meta.sounds ?? []
      const llama = meta.llama ?? {}
      const job = llama.job ?? { state: 'idle' }
      const running = ['checking', 'downloading', 'installing'].includes(job.state)
      const installing = job.state === 'checking' || job.state === 'downloading' || job.state === 'installing'

      const update = (mutator) => {
        setNotice('')
        setDraft(current => {
          const next = structuredClone(current)
          mutator(next)
          return next
        })
      }

      const validate = () => {
        if (draft.classifier.baseUrl.trim() !== '' && draft.classifier.model.trim() === '') {
          return t('settings.error.modelRequired')
        }
        if (draft.cap.enabled && (!Number.isInteger(draft.cap.max) || draft.cap.max < 1 || draft.cap.max > 999)) {
          return t('settings.error.capRange')
        }
        for (const verdict of VERDICTS) {
          const branch = draft.decisions[verdict]
          if (branch.action === 'reply' && branch.reply.trim() === '') return t('settings.error.replyRequired')
        }
        if (draft.sound.enabled && draft.sound.source === 'file' && draft.sound.file.trim() === '') {
          return t('settings.error.fileRequired')
        }
        if (draft.sound.enabled && draft.sound.source === 'tts' && draft.sound.tts.text.trim() === '') {
          return t('settings.error.ttsTextRequired')
        }
        return ''
      }

      const save = async () => {
        const invalid = validate()
        if (invalid !== '') {
          setError(invalid)
          setNotice('')
          return
        }
        setSaving(true)
        setError('')
        setNotice('')
        try {
          const body = { settings: draft }
          if (clearApiKey) body.clearApiKey = true
          else if (apiKey.trim() !== '') body.apiKey = apiKey.trim()
          const answer = await requestJson(SETTINGS_ROUTE, { method: 'POST', body })
          const settings = completeDecisions(answer.settings)
          setSaved(settings)
          setDraft(structuredClone(settings))
          setMeta(answer.meta)
          setApiKey('')
          setClearApiKey(false)
          setNotice(t('settings.saved'))
        } catch (failure) {
          setError(`${t('settings.saveFailed')}: ${errorText(failure)}`)
        } finally {
          setSaving(false)
        }
      }

      const discard = () => {
        setDraft(structuredClone(saved))
        setApiKey('')
        setClearApiKey(false)
        setError('')
        setNotice('')
      }

      const resetDefaults = () => {
        setDraft(completeDecisions(meta.defaults))
        setApiKey('')
        setClearApiKey(false)
        setError('')
        setNotice(t('settings.defaultsReset'))
      }

      const testClassifier = async () => {
        setClassifierTest({ busy: true, text: t('settings.classifier.testing') })
        try {
          const body = await requestJson(CLASSIFIER_TEST_ROUTE, {
            method: 'POST',
            body: {
              baseUrl: draft.classifier.baseUrl,
              model: draft.classifier.model,
              ...(apiKey.trim() === '' ? {} : { apiKey: apiKey.trim() }),
            },
          })
          setClassifierTest({
            ok: true,
            text: t('settings.classifier.testOk', { reply: body.reply === '' ? 'OK' : body.reply, ms: String(body.ms) }),
          })
        } catch (failure) {
          setClassifierTest({ ok: false, text: `${t('settings.classifier.testFailed')}: ${errorText(failure)}` })
        }
      }

      const testSound = async () => {
        setSoundTest({ busy: true, text: t('settings.sound.testing') })
        try {
          await requestJson(SOUND_TEST_ROUTE, { method: 'POST', body: { sound: draft.sound } })
          setSoundTest({ ok: true, text: t('settings.sound.testOk') })
        } catch (failure) {
          setSoundTest({ ok: false, text: `${t('settings.sound.testFailed')}: ${errorText(failure)}` })
        }
      }

      const testTts = async () => {
        setTtsTest({ busy: true, text: t('settings.sound.tts.testing') })
        try {
          await requestJson(TTS_TEST_ROUTE, { method: 'POST', body: { tts: draft.sound.tts } })
          setTtsTest({ ok: true, text: t('settings.sound.tts.testOk') })
        } catch (failure) {
          setTtsTest({ ok: false, text: `${t('settings.sound.tts.testFailed')}: ${errorText(failure)}` })
        }
      }

      const startDownload = async () => {
        setLlamaBusy(true)
        setError('')
        try {
          const body = await requestJson(TTS_DOWNLOAD_ROUTE, { method: 'POST' })
          setMeta(current => ({ ...current, llama: { ...current.llama, job: body.job } }))
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          setLlamaBusy(false)
        }
      }

      const removeLlama = async () => {
        if (!deleteArmed) {
          setDeleteArmed(true)
          return
        }
        setDeleteArmed(false)
        setLlamaBusy(true)
        try {
          const body = await requestJson(TTS_DELETE_ROUTE, { method: 'POST' })
          setMeta(current => ({ ...current, llama: body.llama }))
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          setLlamaBusy(false)
        }
      }

      const apiKeyState = meta.apiKey ?? {}
      const defaultCommand = draft.sound.tts.model.trim() === ''
        ? '{llama} -hf ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF -p {text} -o {output}'
        : draft.sound.tts.mmproj.trim() === ''
          ? '{llama} -m {model} -p {text} -o {output}'
          : '{llama} -m {model} -mm {mmproj} -p {text} -o {output}'
      const verdictLabels = {
        continue: t('settings.decisions.continue'),
        done: t('settings.decisions.done'),
        choice: t('settings.decisions.choice'),
        action: t('settings.decisions.action'),
        pause: t('settings.decisions.pause'),
        waiting: t('settings.decisions.waiting'),
      }
      const verdictHints = {
        continue: t('settings.decisions.continueHint'),
        done: t('settings.decisions.doneHint'),
        choice: t('settings.decisions.choiceHint'),
        action: t('settings.decisions.actionHint'),
        pause: t('settings.decisions.pauseHint'),
        waiting: t('settings.decisions.waitingHint'),
      }

      return h('div', { className: 'dsh-kr-settings' },
        h('style', null, css),
        h('header', { className: 'dsh-kr-settings-head' },
          h('h3', { className: 'dsh-kr-settings-title' }, t('settings.title')),
          h('p', { className: 'dsh-kr-settings-intro' }, t('settings.intro')),
        ),
        error === '' ? null : h('p', { className: 'dsh-kr-error', role: 'alert' }, error),
        notice === '' ? null : h('p', { className: 'dsh-kr-ok', role: 'status' }, notice),

        h(SettingsCard, {
          title: t('settings.classifier.title'),
          hint: t('settings.classifier.hint'),
        },
          h(SettingsRow, {
            id: 'dsh-kr-base-url',
            label: t('settings.classifier.baseUrl'),
            hint: t('settings.classifier.baseUrlHint'),
          }, h('input', {
            id: 'dsh-kr-base-url',
            className: 'dsh-kr-input dsh-kr-mono',
            type: 'url',
            inputMode: 'url',
            spellCheck: false,
            autoComplete: 'off',
            placeholder: 'https://api.openai.com/v1',
            value: draft.classifier.baseUrl,
            onChange: event => update(next => { next.classifier.baseUrl = event.target.value }),
          })),
          h(SettingsRow, {
            id: 'dsh-kr-model',
            label: t('settings.classifier.model'),
            hint: t('settings.classifier.modelHint'),
          }, h('input', {
            id: 'dsh-kr-model',
            className: 'dsh-kr-input dsh-kr-mono',
            type: 'text',
            spellCheck: false,
            autoComplete: 'off',
            placeholder: 'gpt-4o-mini',
            value: draft.classifier.model,
            onChange: event => update(next => { next.classifier.model = event.target.value }),
          })),
          h(SettingsRow, {
            id: 'dsh-kr-api-key',
            label: t('settings.classifier.apiKey'),
            hint: t('settings.classifier.apiKeyHint'),
          },
            h('input', {
              id: 'dsh-kr-api-key',
              className: 'dsh-kr-input dsh-kr-mono',
              type: 'password',
              spellCheck: false,
              autoComplete: 'new-password',
              placeholder: apiKeyState.configured ? String(apiKeyState.masked ?? '••••') : 'sk-…',
              value: apiKey,
              disabled: clearApiKey,
              onChange: event => setApiKey(event.target.value),
            }),
            apiKeyState.configured
              ? h('div', { className: 'dsh-kr-inline' },
                h('span', { className: 'dsh-kr-small' },
                  t('settings.classifier.apiKeyConfigured', { masked: String(apiKeyState.masked ?? '••••') })),
                h('button', {
                  type: 'button',
                  className: 'dsh-kr-btn',
                  onClick: () => { setClearApiKey(value => !value); setApiKey('') },
                }, clearApiKey ? t('settings.classifier.apiKeyClearPending') : t('settings.classifier.apiKeyClear')),
              )
              : null,
          ),
          h('div', { className: 'dsh-kr-inline' },
            h('button', {
              type: 'button',
              className: 'dsh-kr-btn',
              disabled: draft.classifier.baseUrl.trim() === '' || draft.classifier.model.trim() === '' || classifierTest?.busy === true,
              onClick: testClassifier,
            }, classifierTest?.busy === true ? t('settings.classifier.testing') : t('settings.classifier.test')),
            h(TestResult, { result: classifierTest }),
          ),
        ),

        h(SettingsCard, {
          title: t('settings.cap.title'),
          hint: t('settings.cap.hint'),
        },
          h(SettingsRow, {
            id: 'dsh-kr-cap-enabled',
            label: t('settings.cap.enabled'),
            hint: t('settings.cap.maxHint'),
          },
            h('div', { className: 'dsh-kr-inline' },
              h(Switch, {
                id: 'dsh-kr-cap-enabled',
                checked: draft.cap.enabled,
                onChange: value => update(next => { next.cap.enabled = value }),
                label: t('settings.cap.enabled'),
              }),
              draft.cap.enabled
                ? h('input', {
                  className: 'dsh-kr-input',
                  type: 'number',
                  min: 1,
                  max: 999,
                  step: 1,
                  style: { width: '88px', flex: '0 0 auto' },
                  'aria-label': t('settings.cap.max'),
                  value: String(draft.cap.max),
                  onChange: event => update(next => {
                    const value = Number(event.target.value)
                    next.cap.max = Number.isFinite(value) ? Math.trunc(value) : 0
                  }),
                })
                : h('span', { className: 'dsh-kr-small' }, t('settings.cap.max')),
            ),
          ),
        ),

        h(SettingsCard, {
          title: t('settings.decisions.title'),
          hint: t('settings.decisions.hint'),
        },
          VERDICTS.map(verdict => {
            const branch = draft.decisions[verdict]
            const alwaysStop = verdict === 'action' || verdict === 'pause'
            return h('div', { key: verdict, className: 'dsh-kr-verdict' },
              h('div', { className: 'dsh-kr-verdict-head' },
                h('div', { className: 'dsh-kr-verdict-text' },
                  h('span', { className: 'dsh-kr-verdict-name' }, verdictLabels[verdict]),
                  h('span', { className: 'dsh-kr-verdict-hint' }, verdictHints[verdict]),
                ),
                alwaysStop
                  ? h('span', { className: 'dsh-kr-small' }, t(verdict === 'pause' ? 'settings.decisions.alwaysStopPause' : 'settings.decisions.alwaysStop'))
                  : h(Segmented, {
                    id: `dsh-kr-decision-${verdict}`,
                    value: branch.action,
                    label: `${verdictLabels[verdict]} · ${t('settings.decisions.reaction')}`,
                    options: [
                      { value: 'reply', label: t('settings.decisions.reply') },
                      { value: 'stop', label: t('settings.decisions.stop') },
                    ],
                    onChange: action => update(next => { next.decisions[verdict].action = action }),
                  }),
              ),
              alwaysStop
                ? null
                : branch.action === 'reply'
                  ? h('div', { className: 'dsh-kr-verdict-body' },
                    h('label', { className: 'dsh-kr-small', htmlFor: `dsh-kr-reply-${verdict}` }, t('settings.decisions.replyText')),
                    h('input', {
                      id: `dsh-kr-reply-${verdict}`,
                      className: 'dsh-kr-input',
                      type: 'text',
                      spellCheck: false,
                      placeholder: t('settings.decisions.replyPlaceholder'),
                      value: branch.reply,
                      onChange: event => update(next => { next.decisions[verdict].reply = event.target.value }),
                    }),
                  )
                  : null,
            )
          }),
          h('p', { className: 'dsh-kr-note' }, t('settings.decisions.note')),
        ),

        h(SettingsCard, {
          title: t('settings.sound.title'),
          hint: t('settings.sound.enabledHint'),
        },
          h(SettingsRow, {
            id: 'dsh-kr-sound-enabled',
            label: t('settings.sound.enabled'),
            hint: t('settings.sound.reasonsHint'),
          }, h(Switch, {
            id: 'dsh-kr-sound-enabled',
            checked: draft.sound.enabled,
            onChange: value => update(next => { next.sound.enabled = value }),
            label: t('settings.sound.enabled'),
          })),
          h(SettingsRow, {
            id: 'dsh-kr-sound-reasons',
            label: t('settings.sound.reasons'),
            hint: undefined,
          }, h('div', { className: 'dsh-kr-reasons' },
            STOP_REASONS.map(reason => {
              const checked = draft.sound.reasons.includes(reason)
              return h('label', {
                key: reason,
                className: checked ? 'dsh-kr-reason dsh-kr-reason-on' : 'dsh-kr-reason',
              },
                h('input', {
                  type: 'checkbox',
                  checked,
                  disabled: !draft.sound.enabled,
                  onChange: event => update(next => {
                    const set = new Set(next.sound.reasons)
                    if (event.target.checked) set.add(reason)
                    else set.delete(reason)
                    next.sound.reasons = [...set]
                  }),
                }),
                h('span', null, t(`settings.sound.reason.${reason}`)),
              )
            }),
          )),
          h(SettingsRow, {
            id: 'dsh-kr-sound-source',
            label: t('settings.sound.source'),
            hint: undefined,
          }, h(Segmented, {
            id: 'dsh-kr-sound-source',
            value: draft.sound.source,
            label: t('settings.sound.source'),
            options: [
              { value: 'builtin', label: t('settings.sound.source.builtin') },
              { value: 'file', label: t('settings.sound.source.file') },
              { value: 'tts', label: t('settings.sound.source.tts') },
            ],
            onChange: source => update(next => { next.sound.source = source }),
          })),

          draft.sound.source === 'builtin'
            ? h(SettingsRow, {
              id: 'dsh-kr-sound-builtin',
              label: t('settings.sound.builtin'),
              hint: bundled.length === 0 ? t('settings.sound.builtinEmpty') : undefined,
            }, h('select', {
              id: 'dsh-kr-sound-builtin',
              className: 'dsh-kr-select',
              disabled: bundled.length === 0,
              value: draft.sound.builtin,
              onChange: event => update(next => { next.sound.builtin = event.target.value }),
            },
              h('option', { value: '' }, t('settings.sound.builtinDefault')),
              bundled.map(sound => h('option', { key: sound.id, value: sound.id }, sound.label)),
            ))
            : null,

          draft.sound.source === 'file'
            ? h(SettingsRow, {
              id: 'dsh-kr-sound-file',
              label: t('settings.sound.file'),
              hint: t('settings.sound.fileHint'),
            }, h('input', {
              id: 'dsh-kr-sound-file',
              className: 'dsh-kr-input dsh-kr-mono',
              type: 'text',
              spellCheck: false,
              autoComplete: 'off',
              placeholder: '/Users/you/Music/notify.wav',
              value: draft.sound.file,
              onChange: event => update(next => { next.sound.file = event.target.value }),
            }))
            : null,

          draft.sound.source === 'tts'
            ? h('div', { className: 'dsh-kr-stack' },
              h(SettingsRow, {
                id: 'dsh-kr-tts-text',
                label: t('settings.sound.tts.text'),
                hint: t('settings.sound.tts.textHint'),
              }, h('textarea', {
                id: 'dsh-kr-tts-text',
                className: 'dsh-kr-textarea',
                rows: 3,
                placeholder: t('settings.sound.tts.textPlaceholder'),
                value: draft.sound.tts.text,
                onChange: event => update(next => { next.sound.tts.text = event.target.value }),
              })),
              h(SettingsRow, {
                id: 'dsh-kr-tts-engine',
                label: t('settings.sound.tts.engine'),
                hint: draft.sound.tts.engine === 'custom' ? t('settings.sound.tts.customNote') : t('settings.sound.tts.autoUpdateHint'),
              }, h(Segmented, {
                id: 'dsh-kr-tts-engine',
                value: draft.sound.tts.engine,
                label: t('settings.sound.tts.engine'),
                options: [
                  { value: 'llama', label: t('settings.sound.tts.engine.llama') },
                  { value: 'custom', label: t('settings.sound.tts.engine.custom') },
                ],
                onChange: engine => update(next => { next.sound.tts.engine = engine }),
              })),
              draft.sound.tts.engine === 'llama'
                ? h('div', { className: 'dsh-kr-stack' },
                  h('div', { className: 'dsh-kr-inline' },
                    h('span', { className: 'dsh-kr-small' },
                      llama.installed
                        ? t('settings.sound.tts.llamaInstalled', { tag: String(llama.tag ?? '') })
                        : t('settings.sound.tts.llamaMissing')),
                    llama.installed
                      ? h('button', {
                        type: 'button',
                        className: deleteArmed ? 'dsh-kr-btn dsh-kr-btn-danger' : 'dsh-kr-btn',
                        disabled: llamaBusy || running,
                        onClick: removeLlama,
                      }, deleteArmed ? t('settings.sound.tts.deleteConfirm') : t('settings.sound.tts.delete'))
                      : h('button', {
                        type: 'button',
                        className: 'dsh-kr-btn',
                        disabled: llamaBusy || running,
                        onClick: startDownload,
                      }, running ? t('settings.sound.tts.downloading') : t('settings.sound.tts.download')),
                  ),
                  installing ? h(LlamaProgress, { job, t }) : null,
                  job.state === 'error'
                    ? h('p', { className: 'dsh-kr-error', role: 'alert' }, job.error ?? '')
                    : null,
                  llama.installed
                    ? h('label', { className: 'dsh-kr-inline', style: { cursor: 'pointer' } },
                      h('input', {
                        type: 'checkbox',
                        checked: draft.sound.tts.autoUpdate,
                        onChange: event => update(next => { next.sound.tts.autoUpdate = event.target.checked }),
                      }),
                      h('span', { className: 'dsh-kr-small' }, t('settings.sound.tts.autoUpdate')),
                    )
                    : null,
                )
                : null,
              h(SettingsRow, {
                id: 'dsh-kr-tts-model',
                label: t('settings.sound.tts.model'),
                hint: t('settings.sound.tts.modelHint'),
              }, h('input', {
                id: 'dsh-kr-tts-model',
                className: 'dsh-kr-input dsh-kr-mono',
                type: 'text',
                spellCheck: false,
                autoComplete: 'off',
                placeholder: '/Users/you/models/tts.gguf',
                value: draft.sound.tts.model,
                onChange: event => update(next => { next.sound.tts.model = event.target.value }),
              })),
              h(SettingsRow, {
                id: 'dsh-kr-tts-mmproj',
                label: t('settings.sound.tts.mmproj'),
                hint: t('settings.sound.tts.mmprojHint'),
              }, h('input', {
                id: 'dsh-kr-tts-mmproj',
                className: 'dsh-kr-input dsh-kr-mono',
                type: 'text',
                spellCheck: false,
                autoComplete: 'off',
                placeholder: '/Users/you/models/mmproj.gguf',
                value: draft.sound.tts.mmproj,
                onChange: event => update(next => { next.sound.tts.mmproj = event.target.value }),
              })),
              h(SettingsRow, {
                id: 'dsh-kr-tts-command',
                label: t('settings.sound.tts.command'),
                hint: t('settings.sound.tts.commandHint'),
              },
                h('textarea', {
                  id: 'dsh-kr-tts-command',
                  className: 'dsh-kr-textarea dsh-kr-mono',
                  rows: 3,
                  placeholder: defaultCommand,
                  value: draft.sound.tts.command,
                  onChange: event => update(next => { next.sound.tts.command = event.target.value }),
                }),
                h('div', { className: 'dsh-kr-inline' },
                  h('button', {
                    type: 'button',
                    className: 'dsh-kr-btn',
                    onClick: () => update(next => { next.sound.tts.command = '' }),
                  }, t('settings.sound.tts.commandDefault')),
                ),
              ),
              h('div', { className: 'dsh-kr-inline' },
                h('button', {
                  type: 'button',
                  className: 'dsh-kr-btn',
                  disabled: ttsTest?.busy === true,
                  onClick: testTts,
                }, ttsTest?.busy === true ? t('settings.sound.tts.testing') : t('settings.sound.tts.test')),
                h(TestResult, { result: ttsTest }),
              ),
            )
            : null,

          draft.sound.source !== 'tts'
            ? h('div', { className: 'dsh-kr-inline' },
              h('button', {
                type: 'button',
                className: 'dsh-kr-btn',
                disabled: soundTest?.busy === true,
                onClick: testSound,
              }, soundTest?.busy === true ? t('settings.sound.testing') : t('settings.sound.test')),
              h(TestResult, { result: soundTest }),
            )
            : null,
        ),

        h('footer', { className: 'dsh-kr-actions' },
          h('button', {
            type: 'button',
            className: 'dsh-kr-btn dsh-kr-btn-primary',
            disabled: !dirty || saving,
            onClick: save,
          }, saving ? t('settings.saving') : t('settings.save')),
          h('button', {
            type: 'button',
            className: 'dsh-kr-btn',
            disabled: !dirty || saving,
            onClick: discard,
          }, t('settings.discard')),
          h('button', {
            type: 'button',
            className: 'dsh-kr-btn',
            disabled: saving,
            onClick: resetDefaults,
          }, t('settings.resetDefaults')),
          h('span', { className: 'dsh-kr-actions-spacer' }),
          h('span', { className: 'dsh-kr-status' }, dirty ? t('settings.unsaved') : notice),
        ),
        meta.settingsFile === undefined
          ? null
          : h('p', { className: 'dsh-kr-status dsh-kr-path' }, t('settings.storage', { path: meta.settingsFile })),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'smart-continue: dictionaries')
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'smart-continue',
          order: 20,
          locale: NS,
        }, KeepRunningChip))
        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: 'smart-continue',
          order: 40,
          locale: NS,
        }, KeepRunningTail))
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: 'dsh-smart-continue',
          locale: NS,
        }, SettingsPage))
      },
    }
  },
})
