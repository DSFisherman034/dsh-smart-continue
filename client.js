/**
 * Client half of Smart continue.
 *
 * Renders one chip immediately right of the permission chip in the composer
 * tool row, and one decision block at the tail of every Turn the Host checked.
 * Both read the Host's process-local state through authenticated same-origin
 * routes; the Host performs the classification and the automatic reply.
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
      'block.needsAction': '未自动继续：需要你操作或决定',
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
      'recheck.action': '全文复核',
      'recheck.busy': '复核中…',
      'recheck.title': '用全文重新判断这条回复；之后 5 次检查也用全文',
      'recheck.continue': '应继续',
      'recheck.done': '任务已完成',
      'recheck.wait': '需要你',
      'recheck.waiting': '等待后台',
      'recheck.error': '复核失败',
    }
    const en = {
      'chip.label': 'Smart continue',
      'chip.on': 'Smart continue is on for this session: the agent is answered automatically when it asks to continue (works with tabs closed)',
      'chip.off': 'Smart continue for this session: answer “continue” automatically when the agent asks whether to proceed',
      'chip.turningOn': 'Turning keep running on…',
      'chip.turningOff': 'Turning keep running off…',
      'chip.failed': 'Could not update keep running',
      'block.title': 'Smart continue',
      'block.replied': 'Answered “{reply}” automatically',
      'block.done': 'Not continued: the task is complete',
      'block.needsAction': 'Not continued: your action or decision is needed',
      'block.waiting': 'Not continued: waiting for a background task to wake it (no action needed)',
      'block.error': 'Not continued: the check request failed',
      'block.timeout': 'Not continued: the check timed out',
      'block.cap': 'Not continued: the consecutive reply limit was reached',
      'block.turn': 'Not continued: the turn ended abnormally',
      'block.question': 'Not continued: waiting for your answer',
      'block.noRoute': 'Not continued: no model route is available',
      'block.off': 'Not continued: keep running was turned off',
      'block.superseded': 'Not continued: you sent a new message first',
      'block.unknown': 'Not continued: unknown reason',
      'recheck.action': 'Recheck',
      'recheck.busy': 'Checking…',
      'recheck.title': 'Recheck this reply with its whole text; the next 5 checks also use full text',
      'recheck.continue': 'should continue',
      'recheck.done': 'task complete',
      'recheck.wait': 'needs you',
      'recheck.waiting': 'waiting on background',
      'recheck.error': 'recheck failed',
    }

    /** Decision reason to locale key. Unknown codes fall back to the generic text. */
    const REASON_KEYS = {
      replied: 'block.replied',
      done: 'block.done',
      needs_action: 'block.needsAction',
      waiting: 'block.waiting',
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

    const css = [
      '.dsh-kr-chip{display:inline-flex;align-items:center;gap:5px;height:28px;min-width:0;max-width:220px;',
      'padding:0 8px;border:none;border-radius:var(--dsw-radius-sm);outline:none;background:transparent;',
      'color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;font-weight:500;cursor:pointer;',
      'font-family:inherit}',
      '.dsh-kr-chip:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.dsh-kr-chip:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}',
      '.dsh-kr-chip:disabled{cursor:default;color:var(--dsw-alias-label-dimmed)}',
      '.dsh-kr-dot{flex:0 0 auto;width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.35;',
      'transition:opacity 120ms ease,box-shadow 120ms ease}',
      '.dsh-kr-on{color:var(--dsw-alias-state-business-primary)}',
      '.dsh-kr-on .dsh-kr-dot{opacity:1;box-shadow:0 0 0 3px color-mix(in srgb,currentColor 22%,transparent)}',
      '.dsh-kr-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '@container (max-width:460px){.dsh-kr-label{display:none}}',
      '.dsh-kr-block{display:flex;align-items:center;gap:6px;margin:6px 0;padding:5px 9px;border-radius:8px;',
      'background:color-mix(in srgb,currentColor 6%,transparent);color:var(--dsw-alias-label-secondary);',
      'font-size:12px;line-height:18px;min-width:0}',
      '.dsh-kr-block-icon{display:inline-flex;flex:0 0 auto;opacity:.75}',
      '.dsh-kr-block-title{flex:0 0 auto;font-weight:600}',
      '.dsh-kr-block-sep{flex:0 0 auto;opacity:.4}',
      '.dsh-kr-block-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-kr-block-ok{color:var(--dsw-alias-state-business-primary)}',
      '.dsh-kr-block-recheck{flex:0 0 auto;opacity:.75}',
      '.dsh-kr-recheck{margin-left:auto;flex:0 0 auto;border:1px solid color-mix(in srgb,currentColor 25%,transparent);',
      'background:transparent;color:inherit;border-radius:6px;padding:1px 6px;font:inherit;font-size:11px;cursor:pointer;opacity:.8}',
      '.dsh-kr-recheck:hover:not(:disabled){opacity:1;background:color-mix(in srgb,currentColor 8%,transparent)}',
      '.dsh-kr-recheck:disabled{opacity:.5;cursor:default}',
      '.dsh-kr-block-done{color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 58%,#0a2a18 42%);',
      'background:color-mix(in srgb,currentColor 9%,transparent)}',
    ].join('')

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

    const LOOP_GLYPH = React.createElement('svg', {
      viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
      'aria-hidden': true,
    },
      React.createElement('path', { d: 'M3 8a5 5 0 1 1 1.6 3.7' }),
      React.createElement('path', { d: 'M2.6 12.2V8.8H6' }),
    )

    /** One composer chip toggling keep running for the current Session. */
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
          React.createElement('span', { className: 'dsh-kr-dot', 'aria-hidden': true }),
          React.createElement('span', { className: 'dsh-kr-label' }, t('chip.label')),
        ),
      )
    }

    /**
     * One block under a Turn the Host checked: whether `继续` was sent and, when
     * it was not, the fixed reason. Turns without a retained decision render nothing.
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
          React.createElement('span', { className: 'dsh-kr-block-icon' }, LOOP_GLYPH),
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
          }, rechecking ? t('recheck.busy') : t('recheck.action')),
        ),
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
      },
    }
  },
})
