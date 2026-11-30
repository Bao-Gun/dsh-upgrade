/**
 * 升级会话：一次升级的唯一事实来源。
 *
 * 会话按 Document 记账（一个页面一份），面板和侧栏入口都只是订阅者：关掉面板
 * 升级仍继续跑，重新打开时按快照把进度、结果接回来。这个文件不碰 DOM，也不读
 * 全局状态——文案归数据层，样式归视图层。
 *
 * cancelled 恒为 false：面板开关不再决定升级生死。整页刷新会让 JS 会话随页面
 * 销毁，回到「没有进行中的升级」是接受的边界。
 */

import { runBatch, type BatchItem, type BatchSummary } from './batch'
import { readNdjson } from './ndjson'

/** 本体升级失败的原因分类；与 HostOutcome 共用，面板据此把 reason 映射成红条文案。 */
export type HostFailureReason = 'busy' | 'http' | 'stream' | 'no-done' | 'network'

/** 收尾结果三态：全部成功 / 部分未成功 / 一个都没成功；入口据此选绿 / 黄 / 红。 */
export type SessionOutcome = 'success' | 'partial' | 'failed'

/**
 * 重启链（status → precheck → restart）的进行状态。
 *
 * 重启链在升级收尾后跑，但用户可能中途关掉面板。把它记进升级会话（和升级同一个
 * Document 记账），关掉再打开就能按它还原「正在预检 / 正在重启 / 上次为什么没重启」，
 * 而不是又把可点的「重启 DSH」按钮画出来。
 */
export type RestartState = {
  running: boolean
  /** 当前阶段人话（预检 / 重启 …）。 */
  stage: string
  /** 展示给人看的一句进度（如「正在预检…」「重启预检：配置检查（通过）」）。 */
  detail: string
  /** 重启链没走通的人话原因；进行中或成功时为 null。 */
  error: string | null
}

export type SessionSnapshot = {
  kind: 'host' | 'plugin'
  running: boolean
  /** 0–100 的整数；插件按包数折算，本体按阶段换算。没有可表示的进度时为 null。 */
  percent: number | null
  finished: boolean
  success: boolean
  /** 收尾结果：全部成功 / 部分未成功 / 一个都没成功；跑着或未收尾为 null。 */
  outcome: SessionOutcome | null
  /** 用户打开面板确认过结果。失败态据此退回箭头；成功态要先重启过才退。 */
  acknowledged: boolean
  /** 重启已经点过（POST restart 成功）。升级成功但没重启前，入口一直保留完成环。 */
  restarted: boolean
  target: string
  /** 本体升级的输出行。 */
  lines: string[]
  /** 本批要升的包名。 */
  names: string[]
  items: Map<string, BatchItem>
  summary: BatchSummary | null
  /** 本体升级失败的原因（reason + 人话 message）；成功或插件会话为 null。重开面板据此还原红条。 */
  failure: { reason: HostFailureReason; message: string } | null
  /** 重启链的进行状态；还没走过重启或已重置为 null。 */
  restart: RestartState | null
}

export type PluginSessionOptions = {
  names: string[]
  fetch: typeof fetch
  base: string
  pollIntervalMs?: number
  stalledWaitMs?: number
}

type Listener = (snapshot: SessionSnapshot) => void

type Entry = {
  snapshot: SessionSnapshot | null
  listeners: Set<Listener>
  promise: Promise<unknown> | null
}

const sessions = new WeakMap<Document, Entry>()

function entryOf(doc: Document): Entry {
  const existing = sessions.get(doc)
  if (existing !== undefined) return existing
  const entry: Entry = { snapshot: null, listeners: new Set(), promise: null }
  sessions.set(doc, entry)
  return entry
}

/** 逐个通知订阅者：面板或入口画错了不能把升级本身打断。 */
function notify(entry: Entry): void {
  const snapshot = entry.snapshot
  if (snapshot === null) return
  for (const listener of [...entry.listeners]) {
    try {
      listener(snapshot)
    } catch {
      // 订阅者只是通知，出错不往上抛。
    }
  }
}

function emptySnapshot(kind: 'host' | 'plugin'): SessionSnapshot {
  return {
    kind,
    running: false,
    percent: null,
    finished: false,
    success: true,
    outcome: null,
    acknowledged: false,
    restarted: false,
    target: '',
    lines: [],
    names: [],
    items: new Map<string, BatchItem>(),
    summary: null,
    failure: null,
    restart: null,
  }
}

/** 已结算的包算 1 个，正在跑的包按它自己的百分比折算；没有包时为 null。 */
function pluginPercent(snapshot: SessionSnapshot): number | null {
  const total = snapshot.names.length
  if (total === 0) return null
  let done = 0
  for (const item of snapshot.items.values()) {
    if (item.state === 'succeeded' || item.state === 'failed') {
      done += 1
    } else if (item.state === 'running' && item.percent !== null) {
      done += item.percent / 100
    }
  }
  return Math.min(100, Math.round((done / total) * 100))
}

export function sessionSnapshot(doc: Document): SessionSnapshot | null {
  return sessions.get(doc)?.snapshot ?? null
}

export function isSessionRunning(doc: Document): boolean {
  return sessions.get(doc)?.snapshot?.running === true
}

/** 订阅会话变化；订阅本身不立即回调。返回退订函数。 */
export function onSessionChange(doc: Document, listener: Listener): () => void {
  const entry = entryOf(doc)
  entry.listeners.add(listener)
  return () => {
    entry.listeners.delete(listener)
  }
}

/** 用户已经看到结果：只翻标记，入口据此退回箭头。 */
export function acknowledgeSession(doc: Document): void {
  const entry = sessions.get(doc)
  if (entry === undefined) return
  const snapshot = entry.snapshot
  if (snapshot === null || snapshot.acknowledged) return
  snapshot.acknowledged = true
  notify(entry)
}

/** 重启已点过：成功升级的完成环可以退了（服务随后会重启）。 */
export function markRestartDone(doc: Document): void {
  const entry = sessions.get(doc)
  if (entry === undefined) return
  const snapshot = entry.snapshot
  if (snapshot === null || snapshot.restarted) return
  snapshot.restarted = true
  notify(entry)
}

/** 读重启链状态；没跑过重启返回 null。 */
export function restartState(doc: Document): RestartState | null {
  return sessions.get(doc)?.snapshot?.restart ?? null
}

/**
 * 合并一段重启链状态进当前会话并通知订阅者。
 *
 * 没有会话快照时（理论上重启总是跟在一次升级之后）静默丢弃——重启状态必须有归属，
 * 不能凭空造一个空快照冒到面板上。
 */
export function setRestartState(doc: Document, patch: Partial<RestartState>): void {
  const entry = entryOf(doc)
  const snapshot = entry.snapshot
  if (snapshot === null) return
  const base: RestartState = snapshot.restart ?? { running: false, stage: '', detail: '', error: null }
  snapshot.restart = { ...base, ...patch }
  notify(entry)
}

/**
 * 丢掉这个文档的会话。
 *
 * 在跑的 promise 写的是一份已经被丢弃的对象，不会污染之后新建的会话。
 */
export function resetSession(doc: Document): void {
  sessions.delete(doc)
}

/**
 * 起一次插件批量升级，把它记进会话；已有在跑的会话时返回同一条 promise。
 *
 * 守卫不算失败：已经在跑就直接接上，不重复发起请求。
 */
export function startPluginSession(doc: Document, options: PluginSessionOptions): Promise<BatchSummary> {
  const entry = entryOf(doc)
  const existing = entry.snapshot
  if (existing !== null && existing.running) {
    // 同一类型的插件批量在跑：接回原 promise，不重复发起。
    if (existing.kind === 'plugin' && entry.promise !== null) {
      return entry.promise as Promise<BatchSummary>
    }
    // 本体会话在跑（或跨类型）：不覆盖已有快照，直接拒绝。
    return Promise.reject(new Error('已有一轮升级在进行'))
  }

  const snapshot = emptySnapshot('plugin')
  snapshot.running = true
  snapshot.names = [...options.names]
  for (const name of snapshot.names) {
    snapshot.items.set(name, {
      name,
      state: 'pending',
      percent: null,
      detail: null,
      message: null,
      unavailable: false,
    })
  }
  snapshot.percent = pluginPercent(snapshot)
  entry.snapshot = snapshot
  entry.promise = null
  notify(entry)

  const promise = (async (): Promise<BatchSummary> => {
    try {
      const summary = await runBatch(snapshot.names, options.fetch, options.base, {
        pollIntervalMs: options.pollIntervalMs,
        stalledWaitMs: options.stalledWaitMs,
        cancelled: () => false,
        onEvent: (event) => {
          if (entry.snapshot !== snapshot) return
          snapshot.items.set(event.item.name, event.item)
          snapshot.percent = pluginPercent(snapshot)
          notify(entry)
        },
      })
      if (entry.snapshot === snapshot) {
        const notSucceeded = summary.failed.length + summary.skipped.length
        snapshot.outcome =
          notSucceeded === 0 ? 'success' : summary.succeeded.length > 0 ? 'partial' : 'failed'
        snapshot.running = false
        snapshot.finished = true
        snapshot.success = snapshot.outcome === 'success'
        snapshot.percent = 100
        snapshot.summary = summary
        notify(entry)
      }
      return summary
    } catch (error) {
      if (entry.snapshot === snapshot) {
        snapshot.running = false
        snapshot.finished = true
        snapshot.success = false
        snapshot.outcome = 'failed'
        notify(entry)
      }
      throw error
    }
  })()
  entry.promise = promise
  return promise
}

// ---------------------------------------------------------------------------
// 本体会话：POST /dsh-upgrade/api/upgrade 一条 NDJSON 流，按阶段折算百分比。
// ---------------------------------------------------------------------------

/** dsh-upgrade 本体升级的阶段名 → 人话；未知阶段原样显示，不吞信息。 */
export const PHASE_LABELS: Record<string, string> = {
  backup: '备份',
  precheck: '预检',
  install: '安装',
  verify: '校验',
  restart: '重启',
  done: '完成',
  fail: '失败',
  rollback: '回滚',
}

/**
 * 本体进度条按这个顺序折算百分比；与服务端 upgrade.ts 的 emit 顺序一致
 * （precheck → backup → install → verify → done，从不 emit restart），别照直觉补 restart：
 * 那会让进度从 33% 倒退到 17%，且 83% 永不出现（R61）。
 */
export const HOST_PHASES: readonly string[] = ['precheck', 'backup', 'install', 'verify', 'done']

export function phaseLabel(phase: string): string {
  const label = PHASE_LABELS[phase]
  return label === undefined ? (phase === '' ? '进行中' : phase) : label
}

/** 阶段 → 百分比；不在 HOST_PHASES 里（含未知阶段）返回 null。 */
export function hostPercent(phase: string): number | null {
  const index = HOST_PHASES.indexOf(phase)
  if (index < 0) return null
  return Math.round(((index + 1) / HOST_PHASES.length) * 100)
}

export type HostSessionOptions = {
  target: string
  fetch: typeof fetch
  base: string
}

export type HostOutcome =
  | { ok: true }
  | { ok: false; reason: HostFailureReason; message: string }

const HOST_UPGRADE_PATH = '/dsh-upgrade/api/upgrade'
const HOST_HEADERS: Record<string, string> = { 'x-dsh-upgrade': '1' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** base 是 origin 或部署前缀；路径常量自带 /dsh-xxx，不能再补一次。 */
function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path
}

/** 出错对象里能给人看的一句：优先 message，其次纯字符串；取不到返回空串。 */
function errorMessageOf(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  if (typeof error === 'string' && error !== '') return error
  if (isRecord(error)) {
    const message = asString(error.message)
    if (message !== '') return message
  }
  return ''
}

function messageOf(error: unknown, fallback: string): string {
  const message = errorMessageOf(error)
  return message !== '' ? message : fallback
}

function errorTextOf(value: unknown): string {
  if (typeof value === 'string' && value !== '') return value
  if (isRecord(value)) {
    const message = asString(value.message)
    if (message !== '') return message
    const code = asString(value.code)
    if (code !== '') return code
  }
  return '升级失败'
}

function failureTextOf(event: Record<string, unknown>): string {
  if (event.error !== undefined && event.error !== null) return errorTextOf(event.error)
  const message = asString(event.message)
  return message !== '' ? message : '升级失败'
}

/**
 * 起一次本体升级，把它记进会话；结果用 HostOutcome 回来。
 *
 * 失败原因（busy / http / stream / no-done / network）由这里判，具体文案留给
 * 面板决定。每条路径都保证 running=false、finished=true，并且通知一次。
 */
export function startHostSession(doc: Document, options: HostSessionOptions): Promise<HostOutcome> {
  const entry = entryOf(doc)
  // 已有一轮会话在跑（含重开面板接回的本体会话）：直接回 busy，且不覆盖正在跑的 snapshot。
  const existing = entry.snapshot
  if (existing !== null && existing.running) {
    return Promise.resolve({ ok: false, reason: 'busy', message: '已有一轮升级在进行' })
  }

  const snapshot = emptySnapshot('host')
  snapshot.running = true
  snapshot.percent = 0
  snapshot.target = options.target
  entry.snapshot = snapshot
  entry.promise = null
  notify(entry)

  const promise = (async (): Promise<HostOutcome> => {
    const finish = (patch: Partial<SessionSnapshot>): void => {
      if (entry.snapshot !== snapshot) return
      snapshot.running = false
      snapshot.finished = true
      Object.assign(snapshot, patch)
      snapshot.outcome = snapshot.success ? 'success' : 'failed'
      notify(entry)
    }

    let response: Response
    try {
      response = await options.fetch(joinUrl(options.base, HOST_UPGRADE_PATH), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { ...HOST_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({ target: options.target }),
      })
    } catch (error) {
      const message = messageOf(error, '升级请求失败，请检查网络后重试')
      finish({ success: false, failure: { reason: 'network', message } })
      return { ok: false, reason: 'network', message }
    }

    if (!response.ok) {
      let body: unknown = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      const code = isRecord(body) ? asString(body.code) : ''
      const message = isRecord(body) ? asString(body.message) : ''
      if (response.status === 409 || code === 'BUSY') {
        const busyMessage = message !== '' ? message : '已有一轮升级在进行'
        finish({ success: false, failure: { reason: 'busy', message: busyMessage } })
        return { ok: false, reason: 'busy', message: busyMessage }
      }
      const httpMessage = message !== '' ? message : '升级请求失败（HTTP ' + response.status + '）'
      finish({ success: false, failure: { reason: 'http', message: httpMessage } })
      return { ok: false, reason: 'http', message: httpMessage }
    }

    let sawDone = false
    let failure: string | null = null
    try {
      await readNdjson(response, (event) => {
        if (entry.snapshot !== snapshot) return
        const phase = asString(event.phase)
        const message = asString(event.message)
        if (phase === 'fail' || (event.error !== undefined && event.error !== null)) {
          failure = failureTextOf(event)
          return
        }
        if (event.done === true) sawDone = true
        if (phase === '') return
        snapshot.percent = hostPercent(phase)
        if (phase === 'done') {
          snapshot.lines.push(phaseLabel('done'))
        } else {
          snapshot.lines.push(message !== '' ? phaseLabel(phase) + '：' + message : phaseLabel(phase))
        }
        notify(entry)
      })
    } catch (error) {
      const message = messageOf(error, '升级进度读到一半断了，请刷新后确认结果')
      finish({ success: false, failure: { reason: 'stream', message } })
      return { ok: false, reason: 'stream', message }
    }

    if (failure !== null) {
      finish({ success: false, failure: { reason: 'no-done', message: failure } })
      return { ok: false, reason: 'no-done', message: failure }
    }
    if (!sawDone) {
      const message = '升级没有正常结束，请刷新后确认结果'
      finish({ success: false, failure: { reason: 'no-done', message } })
      return { ok: false, reason: 'no-done', message }
    }

    snapshot.lines.push('已升级到 ' + options.target)
    finish({ success: true, percent: 100 })
    return { ok: true }
  })()
  entry.promise = promise
  return promise
}
