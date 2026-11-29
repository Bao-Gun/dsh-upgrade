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

export type SessionSnapshot = {
  kind: 'host' | 'plugin'
  running: boolean
  /** 0–100 的整数；插件按包数折算，本体按阶段换算。没有可表示的进度时为 null。 */
  percent: number | null
  finished: boolean
  success: boolean
  /** 用户打开面板确认过结果；入口图标据此从完成环退回箭头。 */
  acknowledged: boolean
  target: string
  /** 本体升级的输出行。 */
  lines: string[]
  /** 本批要升的包名。 */
  names: string[]
  items: Map<string, BatchItem>
  summary: BatchSummary | null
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
    acknowledged: false,
    target: '',
    lines: [],
    names: [],
    items: new Map<string, BatchItem>(),
    summary: null,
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
  if (existing !== null && existing.running && entry.promise !== null) {
    return entry.promise as Promise<BatchSummary>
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
        snapshot.running = false
        snapshot.finished = true
        snapshot.success = summary.failed.length === 0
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
        notify(entry)
      }
      throw error
    }
  })()
  entry.promise = promise
  return promise
}
