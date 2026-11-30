/**
 * 侧边栏底部的升级入口。
 *
 * 那一行不是宿主给插件留的座位：手机图标是别的插件自己插进 DOM 的普通节点，
 * 宿主重渲染时会整棵丢掉。所以这里按三级退路找缝，挂上后盯着 DOM，掉线就补回来：
 *
 *   ① 手机/电脑那颗图标组（[data-dshm-footer-group]）的后面——用户要的位置；
 *   ② 没有组就放进 sidebar.footer.action 那一行末尾；
 *   ③ 连动作位都没有，就追加到头像出口（settings.launcher）所在那一行末尾。
 *
 * 三处都认不出来时什么都不画——外壳可能正渲染到一半，下一帧会再试。
 * 这一颗是纯 DOM：不取数据、不渲染面板、不知道升级怎么做，点一下只转交 onOpen。
 */

export const MARK = 'data-dshu-entry'

const GROUP_SELECTOR = '[data-dshm-footer-group]'
const ACTION_SLOT_SELECTOR = '[data-slot="sidebar.footer.action"]'
const LAUNCHER_SELECTOR = '[data-slot="settings.launcher"]'
const STYLE_ID = 'dshu-entry-style'
const SVG_NS = 'http://www.w3.org/2000/svg'

/** 每个文档只允许一份挂载：重复 mount 先卸旧的，避免两个观察器互相抢位置。 */
const mountedEntries = new WeakMap<Document, () => void>()

/** 与那一行同重量：28 的方钮、20 的图标，颜色全走宿主的 --dsw-* 变量。 */
const STYLE_TEXT = [
  '.dshu-entry{position:relative;flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;margin:0 2px;padding:0;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,inherit);cursor:pointer}',
  '.dshu-entry:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,inherit)}',
  '.dshu-entry:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4d6bfe));outline-offset:-2px}',
  '.dshu-entry[data-busy]{opacity:.6;cursor:default}',
  '.dshu-entry[data-busy] .dshu-glyph{animation:dshu-spin 1s linear infinite}',
  // 红点钉在按钮右上角，不要压在圆环上：往角外挪一点，用背景色描边把它和环分开。
  '.dshu-entry .dshu-dot{display:none;position:absolute;top:-2px;right:-2px;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-error-primary,#e5484d);box-shadow:0 0 0 1.5px var(--dsw-alias-bg-base,#14161a)}',
  '.dshu-entry[data-has-update] .dshu-dot{display:block}',
  // 升级/完成有进度环时不再显示红点，免得压在环上。
  '.dshu-entry .dshu-dot[hidden]{display:none}',
  // 没更新时整颗收起来；这条必须写在 .dshu-entry{display:inline-flex} 之后才压得住它。
  '.dshu-entry[hidden]{display:none}',
  '@keyframes dshu-spin{to{transform:rotate(360deg)}}',
  '.dshu-glyph[hidden],.dshu-ring[hidden],.dshu-ring-check[hidden],.dshu-ring-bang[hidden],.dshu-ring-bang-dot[hidden]{display:none}',
  '.dshu-ring-check{stroke:#2f9e44;stroke-width:2.4;fill:none;stroke-linecap:round;stroke-linejoin:round}',
  '.dshu-ring-bang{stroke:#e5484d;stroke-width:2.4;fill:none;stroke-linecap:round}',
  '.dshu-ring-bang-dot{fill:#e5484d;stroke:none}',
  '.dshu-entry[data-progress-state] .dshu-ring-track{stroke-width:2.6}',
  // 环叠在箭头上、居中：入口是个 28px 方钮，不能把两个 20px 的 svg 并排撑开。
  '.dshu-entry .dshu-ring{position:absolute;inset:0;margin:auto;pointer-events:none}',
  '.dshu-ring-track{stroke:var(--dsw-alias-border-l2,rgba(0,0,0,.15));fill:none}',
  '.dshu-ring-fill{stroke:var(--dsw-alias-state-business-primary,#4d6bfe);fill:none;stroke-linecap:round;transition:stroke-dashoffset .2s linear}',
  '.dshu-entry[data-progress-state="done"] .dshu-ring-fill{stroke:#2f9e44}',
  '.dshu-entry[data-progress-state="failed"] .dshu-ring-fill{stroke:var(--dsw-alias-state-error-primary,#e5484d)}',
  '.dshu-ring-fill[hidden]{display:none}',
  '.dshu-entry[data-progress-state="partial"] .dshu-ring-fill{stroke:#f5a623}',
  '.dshu-entry[data-progress-state="partial"] .dshu-ring-bang{stroke:#f5a623}',
  '.dshu-entry[data-progress-state="partial"] .dshu-ring-bang-dot{fill:#f5a623}',
  '.dshu-ring-label{fill:currentColor;font-size:9px;font-weight:700;dominant-baseline:central;text-anchor:middle}',
].join('\n')

type Hooks = { onOpen(): void }

/** 入口的进度：percent 为 null 表示还不知百分比（画空环）；done 后按 success 画 ✓ / !。 */
export type EntryProgress = { percent: number | null; done: boolean; success: boolean; partial?: boolean }

/** 入口的对外状态；known === false 表示「没查成」，此时保持可见。 */
export type EntryState = {
  hasUpdate: boolean
  busy: boolean
  known?: boolean
  progress?: EntryProgress | null
}

/** 每个文档最近一次状态：座位晚到（外壳还没画完底栏）时，挂上后要把它补回来。 */
const entryStates = new WeakMap<Document, EntryState>()

/** 一个可插入的位置：parent 里、before 之前（before 为 null 表示末尾）。 */
type Seat = { parent: Element; before: ChildNode | null }

/** 按 ①组后 → ②动作位尾 → ③头像行尾 逐级找缝；都没有返回 null。 */
function locateSeat(doc: Document): Seat | null {
  const group = doc.querySelector(GROUP_SELECTOR)
  if (group !== null && group.parentElement !== null) {
    return { parent: group.parentElement, before: group.nextSibling }
  }

  const actionSlot = doc.querySelector(ACTION_SLOT_SELECTOR)
  if (actionSlot !== null) return { parent: actionSlot, before: null }

  const launcher = doc.querySelector(LAUNCHER_SELECTOR)
  if (launcher !== null && launcher.parentElement !== null) {
    return { parent: launcher.parentElement, before: null }
  }

  return null
}

function createGlyph(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '24')
  svg.setAttribute('height', '24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.7')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', 'dshu-glyph')

  // 只有一条向上的箭头（不要方形托盘底座），画在圆环正中。
  const arrow = doc.createElementNS(SVG_NS, 'path')
  arrow.setAttribute('d', 'M12 18.4V6.2')
  svg.appendChild(arrow)
  const head = doc.createElementNS(SVG_NS, 'path')
  head.setAttribute('d', 'M7.2 11.2 12 6.2 16.8 11.2')
  svg.appendChild(head)

  return svg
}

/** 圆形进度环：底圈 + 进度圈 + 中间标签。进度圈靠 dashoffset 画弧，标签始终正着朝上。 */
function createRing(doc: Document): SVGSVGElement {
  const C = '65.35' // 2π × 10.4
  const ring = doc.createElementNS(SVG_NS, 'svg')
  ring.setAttribute('class', 'dshu-ring')
  ring.setAttribute('viewBox', '0 0 24 24')
  ring.setAttribute('width', '24')
  ring.setAttribute('height', '24')
  ring.setAttribute('aria-hidden', 'true')

  const track = doc.createElementNS(SVG_NS, 'circle')
  track.setAttribute('class', 'dshu-ring-track')
  track.setAttribute('cx', '12')
  track.setAttribute('cy', '12')
  track.setAttribute('r', '10.4')
  track.setAttribute('stroke-width', '1.5')
  // 只转两个圆，让弧从 12 点起画；标签不跟着转，数字才正着。
  track.setAttribute('transform', 'rotate(-90 12 12)')
  ring.appendChild(track)

  const fill = doc.createElementNS(SVG_NS, 'circle')
  fill.setAttribute('class', 'dshu-ring-fill')
  fill.setAttribute('cx', '12')
  fill.setAttribute('cy', '12')
  fill.setAttribute('r', '10.4')
  fill.setAttribute('stroke-width', '2.6')
  fill.setAttribute('stroke-dasharray', C)
  fill.setAttribute('stroke-dashoffset', C)
  // 初生就是空闲态：进度圈先藏起来，只剩底环；有进度时 paintEntry 再露出来。
  fill.setAttribute('hidden', '')
  fill.setAttribute('transform', 'rotate(-90 12 12)')
  ring.appendChild(fill)

  const label = doc.createElementNS(SVG_NS, 'text')
  label.setAttribute('class', 'dshu-ring-label')
  label.setAttribute('x', '12')
  label.setAttribute('y', '12')
  ring.appendChild(label)

  // 成功/失败的中心符号：勾 / 感叹号（画出来比文字 ! 好看，也和候选图一致）。
  const check = doc.createElementNS(SVG_NS, 'path')
  check.setAttribute('class', 'dshu-ring-check')
  check.setAttribute('d', 'M7.4 12.6 10.6 15.8 16.6 9.4')
  check.setAttribute('hidden', '')
  ring.appendChild(check)

  const bang = doc.createElementNS(SVG_NS, 'path')
  bang.setAttribute('class', 'dshu-ring-bang')
  bang.setAttribute('d', 'M12 6.8v6.2')
  bang.setAttribute('hidden', '')
  ring.appendChild(bang)

  const bangDot = doc.createElementNS(SVG_NS, 'circle')
  bangDot.setAttribute('class', 'dshu-ring-bang-dot')
  bangDot.setAttribute('cx', '12')
  bangDot.setAttribute('cy', '17.2')
  bangDot.setAttribute('r', '1.05')
  bangDot.setAttribute('hidden', '')
  ring.appendChild(bangDot)

  return ring
}

function createEntry(doc: Document, hooks: Hooks): HTMLButtonElement {
  const button = doc.createElement('button')
  button.type = 'button'
  button.className = 'dshu-entry'
  button.setAttribute(MARK, '')
  button.setAttribute('aria-label', '检查更新')
  button.title = '检查更新'
  button.appendChild(createGlyph(doc))
  button.appendChild(createRing(doc))

  // 角标常驻，显不显示交给 CSS 的 [data-has-update]：外壳重渲染时不用重新算状态。
  const dot = doc.createElement('span')
  dot.className = 'dshu-dot'
  dot.setAttribute('aria-hidden', 'true')
  button.appendChild(dot)

  button.addEventListener('click', () => hooks.onOpen())
  return button
}

/** 样式只注入一次，按 id 判重；卸载时连根摘掉。 */
function ensureStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID) !== null) return
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.textContent = STYLE_TEXT
  doc.head.appendChild(style)
}

/**
 * 把升级入口挂到底栏，返回卸载函数。
 *
 * 挂上之后观察 document.body：外壳整棵重建那一行时节点会掉线，下一帧补回去。
 * 观察器只在「按钮不在该在的位置」时写 DOM，写完不再自我触发（合并到一帧一次）。
 */
export function mountFooterEntry(doc: Document, hooks: Hooks): () => void {
  // 同一页面里重复挂载（插件重装、热更新）时，先把上一份彻底卸掉：
  // 否则两个观察器会各自把按钮往同一个缝里塞，来回打架、永远不收敛。
  const previous = mountedEntries.get(doc)
  if (previous !== undefined) previous()

  ensureStyle(doc)

  // 再摘掉别处遗留的节点（跨实现残留），保证页面上只有一颗。
  for (const stale of Array.from(doc.querySelectorAll(`[${MARK}]`))) stale.remove()

  const button = createEntry(doc, hooks)
  // 目标环境是浏览器，requestAnimationFrame 一定有；没有就只挂这一次，不盯 DOM。
  const frameHost =
    doc.defaultView !== null &&
    typeof doc.defaultView.requestAnimationFrame === 'function' &&
    typeof doc.defaultView.cancelAnimationFrame === 'function'
      ? doc.defaultView
      : null

  let observer: MutationObserver | null = null
  let frame: number | null = null
  let disposed = false
  let settling = false

  const settle = (): void => {
    if (disposed) return

    const seat = locateSeat(doc)
    if (seat === null) {
      // 外壳正把这一行整棵拆掉：此刻没有缝，先把自己摘下来，等它重建好再挂。
      if (button.parentElement !== null) button.remove()
      return
    }

    const placed =
      button.parentElement === seat.parent &&
      (seat.before === button || button.nextSibling === seat.before)
    if (placed) return

    seat.parent.insertBefore(button, seat.before)
    // 座位可能比状态晚到（外壳先返回、底栏后渲染）：挂上的这一瞬间把记着的状态补上，
    // 否则那一颗会以「默认可见」的样子留在底栏，直到下一次静默查询。
    const remembered = entryStates.get(doc)
    if (remembered !== undefined) paintEntry(button, remembered)
  }

  // 关键：补挂必须在 MutationObserver 的回调里同步完成，不能等下一帧。
  // 等 rAF 会先画出一帧「按钮没了」，用户点一下就看到图标消失又出现。
  const runSettle = (): void => {
    if (disposed || settling) return
    settling = true
    try {
      settle()
    } catch {
      // 外壳正拆了又建：这一轮认不出来就等下一次变更，不把异常抛进渲染路径。
    } finally {
      settling = false
    }
  }

  const Observer = typeof MutationObserver === 'function' ? MutationObserver : undefined
  if (Observer !== undefined && doc.body !== null) {
    observer = new Observer(runSettle)
    observer.observe(doc.body, { childList: true, subtree: true })
  }

  settle()

  const teardown = (): void => {
    disposed = true
    if (observer !== null) observer.disconnect()
    if (frame !== null && frameHost !== null) {
      frameHost.cancelAnimationFrame(frame)
      frame = null
    }
    button.remove()
    entryStates.delete(doc)
    const style = doc.getElementById(STYLE_ID)
    if (style !== null) style.remove()
    if (mountedEntries.get(doc) === teardown) mountedEntries.delete(doc)
  }
  mountedEntries.set(doc, teardown)
  return teardown
}

/**
 * 更新入口的视觉状态；没有按钮时安静地什么都不做。
 *
 * 没更新时整颗收起来（用户要求：平时不占位置）；但只在「查明确实没有更新」时收，
 * known === false（查询失败）保持可见——否则一次网络抽风就会让面板永远打不开。
 */
export function setEntryState(doc: Document, state: EntryState): void {
  entryStates.set(doc, state)
  for (const entry of Array.from(doc.querySelectorAll<HTMLElement>(`[${MARK}]`))) {
    paintEntry(entry, state)
  }
}

/** 切一个环内符号的显隐（成功勾 / 失败感叹号）。 */
function setIcon(entry: HTMLElement, selector: string, visible: boolean): void {
  const node = entry.querySelector<SVGElement>(selector)
  if (node === null) return
  if (visible) node.removeAttribute('hidden')
  else node.setAttribute('hidden', '')
}

/** 把一份状态画到一颗按钮上：可见性 + 角标/忙态 + 进度环，别处不再重复这套判断。 */
function paintEntry(entry: HTMLElement, state: EntryState): void {
  const progress = state.progress ?? null
  const visible = state.hasUpdate || state.busy || state.known === false || progress !== null
  entry.hidden = !visible
  if (state.hasUpdate) entry.setAttribute('data-has-update', '1')
  else entry.removeAttribute('data-has-update')
  if (state.busy) entry.setAttribute('data-busy', '1')
  else entry.removeAttribute('data-busy')

  const glyph = entry.querySelector<SVGElement>('.dshu-glyph')
  const ring = entry.querySelector<SVGElement>('.dshu-ring')

  // 没有进度：留一个空环（常驻的圆形底座）+ 中间箭头，别的进度属性一并清掉。
  if (progress === null) {
    ring?.removeAttribute('hidden')
    glyph?.removeAttribute('hidden')
    entry.removeAttribute('data-progress')
    entry.removeAttribute('data-progress-state')
    const idleLabel = entry.querySelector('.dshu-ring-label')
    if (idleLabel !== null) idleLabel.textContent = ''
    entry.querySelector('.dshu-dot')?.removeAttribute('hidden')
    setIcon(entry, '.dshu-ring-check', false)
    setIcon(entry, '.dshu-ring-bang', false)
    setIcon(entry, '.dshu-ring-bang-dot', false)
    const idleFill = entry.querySelector<SVGElement>('.dshu-ring-fill')
    if (idleFill !== null) idleFill.setAttribute('hidden', '')
    return
  }

  // 有进度：藏箭头、露环，环内写整数（100 记 ✓，失败记 !）；红点也一起收起。
  entry.querySelector('.dshu-dot')?.setAttribute('hidden', '')
  ring?.removeAttribute('hidden')
  glyph?.setAttribute('hidden', '')
  entry.setAttribute('data-progress', '1')
  entry.setAttribute(
    'data-progress-state',
    progress.done ? (progress.success ? 'done' : progress.partial ? 'partial' : 'failed') : 'running',
  )

  const label = entry.querySelector('.dshu-ring-label')
  if (label !== null) {
    label.textContent = progress.done ? '' : (progress.percent === null ? '' : String(progress.percent))
  }
  setIcon(entry, '.dshu-ring-check', progress.done && progress.success)
  setIcon(entry, '.dshu-ring-bang', progress.done && !progress.success)
  setIcon(entry, '.dshu-ring-bang-dot', progress.done && !progress.success)

  const fill = entry.querySelector<SVGElement>('.dshu-ring-fill')
  if (fill !== null) {
    const percent = progress.percent ?? 0
    if (percent <= 0) {
      fill.setAttribute('hidden', '')
    } else {
      fill.removeAttribute('hidden')
      fill.setAttribute('stroke-dashoffset', String(2 * Math.PI * 10.4 * (1 - percent / 100)))
    }
  }
}
