import { setEntryState, mountFooterEntry, type EntryProgress, type EntryState } from './inject'
import { openPanel, probeEntryState } from './panel'
import { sessionSnapshot, onSessionChange } from './session'

/** 入口平时是藏着的，所以隔一会儿静默查一次：出新版本时它自己冒出来。 */
const ENTRY_REFRESH_MS = 5 * 60 * 1000

type ClientContext = {
  effect?(fn: () => void): unknown
}

/**
 * 客户端入口。
 *
 * 挂载顺序是硬约束：先 mount（找座位、插按钮）→ 再拉状态 → 最后 setEntryState。
 * inject.ts 的 setEntryState 只改已经存在的节点，座位没着落时设状态会被静默丢掉。
 *
 * 另外订阅升级会话：关掉面板后升级仍在跑，入口据此显示进度环（不依赖面板还开着）。
 */
export function apply(ctx?: ClientContext): void {
  if (typeof document === 'undefined') return
  const doc = document
  let disposed = false

  /** 入口最近一次的完整状态：会话状态交给 progressOf 现算，其它字段沿用最近一次查询。 */
  let last: EntryState = { hasUpdate: false, busy: false, known: false, progress: null }

  /**
   * 会话 → 入口进度：跑着显示百分比（可能还不知道 → null 画空环）；跑完后按收尾三态
   * 选环——成功 ✓ / 部分黄 ! 要等重启才退，失败红 ! 打开面板确认后退回上箭头。
   */
  const progressOf = (): EntryProgress | null => {
    const snapshot = sessionSnapshot(doc)
    if (snapshot === null) return null
    // 409「已有一轮升级在进行」不是失败：面板当蓝色提示，入口也不该画成失败红环。
    if (snapshot.failure?.reason === 'busy') return null
    if (snapshot.running) return { percent: snapshot.percent, done: false, success: false }
    if (snapshot.finished) {
      // 旧快照没有 outcome：回退到单一 success 布尔，行为与改造前一致。
      const outcome = snapshot.outcome ?? (snapshot.success ? 'success' : 'failed')
      // 成功或部分成功但还没点重启：升级动作没算完，完成环一直留着（打开面板也不退）。
      if ((outcome === 'success' || outcome === 'partial') && !snapshot.restarted) {
        return { percent: 100, done: true, success: outcome === 'success', partial: outcome === 'partial' }
      }
      // 全部失败：看过结果（打开过面板）就退回箭头。
      if (outcome === 'failed' && !snapshot.acknowledged) {
        return { percent: 100, done: true, success: false }
      }
    }
    return null
  }

  /** 合并一份补丁状态，进度始终以会话为准；卸载后不再碰 DOM。 */
  const paint = (patch: Partial<EntryState>): void => {
    last = { ...last, ...patch, progress: progressOf() }
    if (!disposed) setEntryState(doc, last)
  }

  const teardownEntry = mountFooterEntry(doc, {
    onOpen: () => {
      void openPanel(doc, {
        onState: (state) => {
          paint(state)
        },
      })
    },
  })

  const view = doc.defaultView
  let timer: number | null = null

  const refreshEntry = (): void => {
    void probeEntryState(doc)
      .then((state) => {
        paint({ ...state, busy: last.busy })
      })
      .catch(() => {
        // 查不到就当作「不知道」：入口保持可见，别把面板锁死。
        paint({ hasUpdate: false, busy: false, known: false })
      })
  }

  // 升级会话变了就重绘入口；一跑完立刻补一次静默查询（等下次 5 分钟太久）。
  const untrack = onSessionChange(doc, () => {
    paint({})
    if (!sessionSnapshot(doc)?.running) refreshEntry()
  })

  const stop = (): void => {
    if (disposed) return
    disposed = true
    if (timer !== null && view !== null) view.clearInterval(timer)
    timer = null
    untrack()
    teardownEntry()
  }

  if (ctx !== undefined && typeof ctx.effect === 'function') {
    // 宿主是 cordis：effect 会立刻执行传入函数，并把它的返回值当 disposer。
    // 所以这里必须传「返回 stop 的函数」，不能直接传 stop——否则 apply 刚挂上入口就被拆掉。
    ctx.effect(() => stop)
  } else if (view !== null) {
    view.addEventListener('pagehide', stop, { once: true })
  }

  refreshEntry()
  if (view !== null) timer = view.setInterval(refreshEntry, ENTRY_REFRESH_MS)
}
