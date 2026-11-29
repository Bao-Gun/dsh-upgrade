# 批量升级会话保持 + 忙态箭头图标 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 升级进行中侧栏入口图标换成顺时针旋转的圆箭头；插件批量升级在面板关掉后继续跑，重新打开面板时把上一轮每一行的状态、汇总和「继续升级」原样还原。

**Architecture:** 新建一个按 `Document` 记账的批量会话模块 `src/client/batchstate.ts`：它拥有 `runBatch` 的调用与全部 `BatchItem` 状态，面板只是订阅者。面板关闭只退订、不再 `cancelled()`，因此轮询继续；重开时按快照重画。入口图标由 `inject.ts` 在忙态切换到第二个字形（顺时针圆箭头），`index.ts` 订阅会话把 busy 传给底栏。

**Tech Stack:** TypeScript + tsup 构建，vitest（jsdom / node 双环境），无运行期第三方依赖。

**Spec:** 本仓库没有独立 spec，需求即用户原话（消息 m03693）：「1、升级过程中图标换成功顺时针尖头旋转 2、升级过程中，点右上角x退出，之前的状态应该存在，而不是只显示没有升级的部分」。本计划把第 2 条限定为**插件批量升级**——「只显示没有升级的部分」正是重开后已升级的包从可更新表消失、只剩没升的那几行的现象。本体（dsh 自身）升级仍是随面板关闭丢绘图的既有行为，不在本次范围内（见 Review Focus 第 5 条与 gotchas）。

## Global Constraints

- 运行期零第三方依赖：客户端只用浏览器 API 与 dshmarket v1 协议。
- 文案归数据层、样式归视图层（R30）：`batch.ts` 与 `batchstate.ts` 不碰 DOM；`panel.ts` 只画。
- 批量只串行，同一时刻只允许一个活动的批量会话（dshmarket 无批量端点）。
- 面板不改请求协议：仍打 `/dsh-market/api/v1/updates`、`/dsh-market/api/v1/operations`。
- `check.sh` 只准加严：删断言、加 `|| true`、改 `exit 0` 都算作弊。当前用例下限 308。
- 所有新增文案用中文，量词与现有汇总行一致（「n 个已升级，m 个失败，k 个跳过」）。

## Review Focus

- **市场摘要查不到时重开面板**：`/dsh-market/api/v1/updates/summary` 失败时重开，用户应仍能看到上一轮「已升级 / 失败」的行与汇总，而不是只剩一句「插件更新不可用」。Task 4 的用例「市场不可用时重开仍显示上一轮结果」钉住。
- **连点入口 / 重复开面板**：批量在跑时不能在同一个文档里起第二条会话或重复 POST。Task 2 的 `startPluginBatch` 在已有 running 会话时直接返回同一条 promise；Task 3 的用例「批量跑着重新打开面板…」钉住重开后按钮是 disabled、`startBatch` 的 `isBatchRunning` 守卫也拦住重入。
- **批量结束那一刻关面板**：结束通知发生时面板已关，重开后「重启 DSH」入口必须还在（否则升完了没法重启）。Task 4 的用例「跑完后关掉再打开仍能重启」钉住。
- **批量在跑时重开面板**：本体升级、重新检查、预发布开关必须都是禁用的，不能让人在中途插进另一条安装。Task 3 的用例「重开时其它入口仍被按住」钉住。
- **整页刷新**：JS 会话随页面销毁，刷新后必须降级成「没有进行中的升级」而不是永远忙。Task 2 的用例「两个文档各记各的：新文档没有会话」钉住会话不跨文档；「新文档打开面板和改前一样」由既有的 308 条用例整体回归（它们都在没有会话的文档上跑）。

---

### Task 1: 入口忙态换成顺时针圆箭头

**Files:**
- Modify: `src/client/inject.ts:69-93`（`createGlyph`）、`:27-38`（`STYLE_TEXT`）、`:216-231`（导出 `EntryState`）
- Test: `test/inject.test.ts`（新增 1 条）

**Interfaces:**
- Consumes: 无。
- Produces: `export type EntryState = { hasUpdate: boolean; busy: boolean; known?: boolean }`（供 `index.ts` 复用）；`createGlyph(doc)` 返回的 `<svg>` 内含 `g.dshu-glyph-idle` 与 `g.dshu-glyph-busy` 两组。

- [ ] **Step 1: 写失败用例**

在 `test/inject.test.ts` 的 `describe('交互与状态')` 内加：

```ts
  test('忙态换成顺时针圆箭头字形，闲着时是向上箭头', () => {
    document.body.innerHTML = `
      <div data-slot="sidebar.settings">
        <div class="footer-row">
          <div data-slot="settings.launcher"></div>
          <span data-dshm-footer-group></span>
        </div>
      </div>
    `
    const unmount = mountEntry(document, { onOpen: () => {} })
    const entry = entryNodes()[0] as HTMLElement
    expect(entry.querySelector('.dshu-glyph-idle')).not.toBeNull()
    expect(entry.querySelector('.dshu-glyph-busy')).not.toBeNull()
    const style = document.getElementById('dshu-entry-style')?.textContent ?? ''
    // 闲置箭头与旋转箭头是互斥的两组，切换只靠 data-busy 这一个属性。
    expect(style).toContain('.dshu-entry[data-busy] .dshu-glyph-idle{display:none}')
    expect(style).toContain('.dshu-entry:not([data-busy]) .dshu-glyph-busy{display:none}')
    expect(style).toContain('.dshu-entry[data-busy] .dshu-glyph-busy{animation:dshu-spin 1s linear infinite}')
    unmount()
  })
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run test/inject.test.ts -t 顺时针圆箭头`
Expected: FAIL —— `querySelector('.dshu-glyph-idle')` 为 null（当前只有一个直接挂在 svg 上的三个 path）。

- [ ] **Step 3: 改 `createGlyph` 与样式**

`createGlyph` 里把现有三条 path 包进 `<g class="dshu-glyph-idle">`，再追加一组：

```ts
  const idle = doc.createElementNS(SVG_NS, 'g')
  idle.setAttribute('class', 'dshu-glyph-idle')
  idle.append(arrow, head, tray)
  svg.appendChild(idle)

  // 忙态：一圈 3/4 圆弧 + 箭头，顺时针转起来像「正在刷新」。
  const busy = doc.createElementNS(SVG_NS, 'g')
  busy.setAttribute('class', 'dshu-glyph-busy')
  const arc = doc.createElementNS(SVG_NS, 'path')
  arc.setAttribute('d', 'M21 12a9 9 0 1 1-9-9c2.5 0 4.9 1 6.7 2.7L21 8')
  const tip = doc.createElementNS(SVG_NS, 'path')
  tip.setAttribute('d', 'M21 3v5h-5')
  busy.append(arc, tip)
  svg.appendChild(busy)
```

把 `STYLE_TEXT` 里第 32 行那条 `.dshu-entry[data-busy] svg{animation:...}` 换成三行（保留 `@keyframes dshu-spin` 不动）：

```ts
  '.dshu-entry[data-busy] .dshu-glyph-idle{display:none}',
  '.dshu-entry:not([data-busy]) .dshu-glyph-busy{display:none}',
  '.dshu-entry[data-busy] .dshu-glyph-busy{animation:dshu-spin 1s linear infinite;transform-origin:50% 50%}',
```

同时把文件里 `type EntryState` 改成 `export type EntryState`。

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run test/inject.test.ts`
Expected: 全部 PASS（含原有 15 条）。

- [ ] **Step 5: 提交**

```bash
git add src/client/inject.ts test/inject.test.ts
git commit -m "feat(client): 入口忙态换成顺时针旋转箭头"
```

---

### Task 2: 批量会话模块（关面板也不停）

**Files:**
- Create: `src/client/batchstate.ts`
- Test: `test/batchstate.test.ts`

**Interfaces:**
- Consumes: `runBatch`、`BatchItem`、`BatchEvent`、`BatchSummary`（`src/client/batch.ts`）。
- Produces（后续任务按这些签名接线）：
  - `type BatchSnapshot = { running: boolean; names: string[]; items: Map<string, BatchItem>; summary: BatchSummary | null }`
  - `type PluginBatchOptions = { names: string[]; fetch: typeof fetch; base: string; pollIntervalMs?: number; stalledWaitMs?: number; onEvent?(event: BatchEvent): void }`
  - `batchSnapshot(doc: Document): BatchSnapshot | null`
  - `isBatchRunning(doc: Document): boolean`
  - `onBatchChange(doc: Document, listener: (snapshot: BatchSnapshot) => void): () => void`（返回退订函数；订阅本身不立即回调）
  - `startPluginBatch(doc: Document, options: PluginBatchOptions): Promise<BatchSummary>`（已在跑时返回同一条 promise）
  - `resetBatchState(doc: Document): void`（清空该文档的会话与订阅，测试与卸载用）

- [ ] **Step 1: 写失败用例**

新建 `test/batchstate.test.ts`（要 jsdom：`Document` 当 WeakMap 键，用 `document.implementation.createHTMLDocument` 造隔离文档）：

```ts
// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import {
  batchSnapshot, isBatchRunning, onBatchChange, resetBatchState, startPluginBatch,
} from '../src/client/batchstate'

type Call = { url: string, method: string }
function fakeFetch(log: Call[]): typeof fetch {
  let n = 0
  return (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    log.push({ url, method: (init?.method ?? 'GET').toUpperCase() })
    const json = (body: unknown, status = 200) =>
      ({ ok: status < 300, status, json: async () => body }) as unknown as Response
    if (init?.method === 'POST') {
      n += 1
      const name = (JSON.parse(String(init.body)) as { packageName: string }).packageName
      return json({ operation: { operationId: 'op-' + name } }, 202)
    }
    const id = new URL(url, 'http://x').searchParams.get('operationId') ?? ''
    return json({ operation: { state: 'succeeded', outcome: { restartRequired: false } } }, 200)
  }) as unknown as typeof fetch
}

describe('startPluginBatch', () => {
  test('一开跑就有快照：running 为真，每个包先记 pending', async () => {
    const doc = document.implementation.createHTMLDocument('t')
    const run = startPluginBatch(doc, { names: ['a', 'b'], fetch: fakeFetch([]), base: '', pollIntervalMs: 1 })
    const snap = batchSnapshot(doc)
    expect(snap?.running).toBe(true)
    expect(snap?.items.get('a')?.state).toBe('pending')
    expect(isBatchRunning(doc)).toBe(true)
    await run
    expect(isBatchRunning(doc)).toBe(false)
    resetBatchState(doc)
  })

  test('事件逐条写进快照，订阅者每次都被叫到', async () => {
    const doc = document.implementation.createHTMLDocument('t')
    const seen: string[] = []
    const off = onBatchChange(doc, () => {
      const snap = batchSnapshot(doc)
      if (snap !== null) seen.push([...snap.items.values()].map((i) => i.state).join(','))
    })
    await startPluginBatch(doc, { names: ['a'], fetch: fakeFetch([]), base: '', pollIntervalMs: 1 })
    expect(seen.length).toBeGreaterThanOrEqual(2)
    expect(seen[seen.length - 1]).toBe('succeeded')
    off()
    resetBatchState(doc)
  })

  test('跑完后快照留着：汇总写进 summary，供重开时还原', async () => {
    const doc = document.implementation.createHTMLDocument('t')
    const summary = await startPluginBatch(doc, { names: ['a', 'b'], fetch: fakeFetch([]), base: '', pollIntervalMs: 1 })
    expect(summary.succeeded).toEqual(['a', 'b'])
    const snap = batchSnapshot(doc)
    expect(snap?.running).toBe(false)
    expect(snap?.summary?.succeeded).toEqual(['a', 'b'])
    resetBatchState(doc)
  })

  test('退订之后不再回调', async () => {
    const doc = document.implementation.createHTMLDocument('t')
    let hits = 0
    const off = onBatchChange(doc, () => { hits += 1 })
    off()
    await startPluginBatch(doc, { names: ['a'], fetch: fakeFetch([]), base: '', pollIntervalMs: 1 })
    expect(hits).toBe(0)
    resetBatchState(doc)
  })

  test('两个文档各记各的：新文档没有会话', async () => {
    const one = document.implementation.createHTMLDocument('one')
    const two = document.implementation.createHTMLDocument('two')
    await startPluginBatch(one, { names: ['a'], fetch: fakeFetch([]), base: '', pollIntervalMs: 1 })
    expect(batchSnapshot(one)?.summary).not.toBeNull()
    expect(batchSnapshot(two)).toBeNull()
    expect(isBatchRunning(two)).toBe(false)
    resetBatchState(one)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run test/batchstate.test.ts`
Expected: FAIL —— 找不到模块 `../src/client/batchstate`。

- [ ] **Step 3: 实现 `src/client/batchstate.ts`**

要点（实现者按此写，细节自定）：
- `const sessions = new WeakMap<Document, { snapshot: BatchSnapshot | null; listeners: Set<(s: BatchSnapshot) => void>; promise: Promise<BatchSummary> | null }>()`，`entryOf(doc)` 取或建。
- `notify(entry)`：`for (const listener of entry.listeners) listener(entry.snapshot!)`（snapshot 为 null 时不叫）。
- `startPluginBatch`：已在跑（`entry.snapshot?.running` 且 `entry.promise` 非空）→ 直接 `return entry.promise`；否则建快照（`items` 用 `names.map` 生成 `{ name, state: 'pending', percent: null, detail: null, message: null, unavailable: false }`），`entry.snapshot = snapshot`，`notify`，然后 `entry.promise = run()`：
  - `await runBatch(snapshot.names, options.fetch, options.base, { pollIntervalMs, stalledWaitMs, cancelled: () => false, onEvent: (event) => { if (entry.snapshot === snapshot) { snapshot.items.set(event.item.name, event.item); notify(entry) }; options.onEvent?.(event) } })`
  - 成功：`if (entry.snapshot === snapshot) { snapshot.running = false; snapshot.summary = summary; notify(entry) }`，返回 `summary`。
  - 失败：`if (entry.snapshot === snapshot) { snapshot.running = false; notify(entry) }`，再 `throw`。
  - **关键：`cancelled` 恒为 `false`**——面板开关不再决定批量生死。
- `resetBatchState(doc)`：`sessions.delete(doc)`（在跑的 promise 仍会跑完，但写的是被丢弃的那个 snapshot 对象，不会污染新会话）。

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run test/batchstate.test.ts`
Expected: 5 passed。

- [ ] **Step 5: 提交**

```bash
git add src/client/batchstate.ts test/batchstate.test.ts
git commit -m "feat(client): 批量升级改成按文档记账的会话"
```

---

### Task 3: 面板改用会话驱动（关掉不再叫停）

**Files:**
- Modify: `src/client/panel.ts`（`View` 加订阅字段、`buildView`、`close`、`startBatch`、新增 `syncBatch`/`addEchoRow`、`createPluginRow` 支持空版本）
- Test: `test/panel.test.ts`（改 `afterEach`，新增 2 条）

**Interfaces:**
- Consumes: Task 2 的 `batchSnapshot` / `isBatchRunning` / `onBatchChange` / `startPluginBatch`。
- Produces: `View.subscription: (() => void) | null`；`syncBatch(view: View): void`；`addEchoRow(view: View, name: string): PluginRowView`。

- [ ] **Step 1: 改测试脚手架并写失败用例**

`test/panel.test.ts` 顶部 import 增加 `import { resetBatchState } from '../src/client/batchstate'`；`afterEach` 里在 `closePanel()` 之前/之后加 `resetBatchState(document)`（顺序：先 `closePanel()`，再 `resetBatchState(document)`），否则上一个用例的汇总会漏进下一个用例的面板。

在 `describe('全部升级')` 末尾加：

```ts
  test('升级中点 × 关掉面板，剩下的包继续升', async () => {
    const steps: Record<string, OperationStep[]> = { a: [{ state: 'running', percent: 10 }] }
    const calls = serve(batchRoutes({ packages: ['a', 'b'], steps }))
    await openPanel(document, { pollIntervalMs: 10 })

    document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.click()
    await waitFor(() => callsTo(calls, 'POST', '/dsh-market/api/v1/updates').length === 1)

    closePanel()
    // 面板没了，队列不能跟着死：a 放行后 b 必须被 POST。
    steps['a']?.push({ state: 'succeeded' })
    await waitFor(() => callsTo(calls, 'POST', '/dsh-market/api/v1/updates').length === 2)
    expect(document.querySelector('.dshu-panel')).toBeNull()
  })

  test('批量跑着重新打开面板：还是「升级中…」，本体入口也按住', async () => {
    const steps: Record<string, OperationStep[]> = { a: [{ state: 'running', percent: 10 }] }
    serve(batchRoutes({ packages: ['a'], steps }))
    await openPanel(document, { pollIntervalMs: 10 })
    document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.click()
    await waitFor(() => document.querySelector<HTMLElement>('[data-name="a"] .dshu-bar')?.hidden === false)

    closePanel()
    await openPanel(document, { pollIntervalMs: 10 })
    const button = document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')
    await waitFor(() => button?.textContent === '升级中…')
    expect(button?.disabled).toBe(true)
    expect(upgradeButton()?.disabled).toBe(true)
    expect(document.querySelector<HTMLElement>('[data-name="a"] .dshu-bar')?.hidden).toBe(false)
    steps['a']?.push({ state: 'succeeded' })
    await waitFor(() => button?.textContent === '全部升级')
    closePanel()
  })
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run test/panel.test.ts -t 剩下的包继续升`
Expected: FAIL —— 关掉面板后 `cancelled: () => view.closed` 让剩余包记成 skipped，第二个 POST 永不发生。

- [ ] **Step 3: 接线**

1. `View` 增加 `subscription: (() => void) | null`，`buildView` 初始化 `null`。
2. `buildView` 返回前注册订阅：
```ts
  view.subscription = onBatchChange(doc, () => {
    if (view.closed) return
    const wasBusy = view.batchBusy
    syncBatch(view)
    const snapshot = batchSnapshot(doc)
    if (wasBusy && snapshot !== null && !snapshot.running && snapshot.summary !== null &&
        snapshot.summary.succeeded.length > 0 && live(view, view.token)) {
      void offerRestart(view, view.token)
    }
  })
```
3. `close(view)` 里加 `view.subscription?.(); view.subscription = null`。
4. `createPluginRow` 允许空版本：`from` 与 `to` 都为空串时 `version.textContent = ''`、不挂 title。
5. 新增：

```ts
/** 会话里有、这张列表里已经找不到的包：补一行只写名字与状态的「回声行」。 */
function addEchoRow(view: View, name: string): PluginRowView {
  const row = createPluginRow(view, { name, from: '', to: '' })
  view.rows.set(name, row)
  view.pluginList.appendChild(row.root)
  return row
}

/** 把当前会话快照画到这张面板上；面板只是订阅者，快照才是唯一事实。 */
function syncBatch(view: View): void {
  const snapshot = batchSnapshot(view.doc)
  if (snapshot === null) return
  for (const item of snapshot.items.values()) {
    const row = view.rows.get(item.name) ?? addEchoRow(view, item.name)
    paintBatchItem(row, item)
  }
  if (snapshot.running) {
    setBatchBusy(view, true)
    return
  }
  setBatchBusy(view, false)
  const summary = snapshot.summary
  if (summary === null) return
  const done = new Set(summary.succeeded)
  if (view.plugins !== null) {
    view.plugins.updatable = view.plugins.updatable.filter((update) => !done.has(update.name))
  }
  view.retryNames = [...summary.failed, ...summary.skipped]
  paintSummary(view, batchSummaryText(summary))
  for (const name of summary.skipped) {
    const row = view.rows.get(name)
    if (row !== undefined) paintSkipped(row)
  }
  paintPluginsHead(view)
}
```
6. 重写 `startBatch` 的跑批段：删掉逐行 `paintBatchItem(pending)` 循环、删掉 `cancelled: () => view.closed`、删掉 await 之后的摘表/汇总/skipped/offerRestart（这些已归 `syncBatch`），只留：

```ts
  if (view.batchBusy || view.upgradeBusy || view.restartRunning || isBatchRunning(view.doc)) return
  const plugins = view.plugins
  if (plugins === null || !plugins.available) return
  const names = view.retryNames.length > 0 ? view.retryNames.slice() : plugins.updatable.map((update) => update.name)
  if (names.length === 0) return
  const token = view.token
  view.pluginSummary.hidden = true
  view.pluginSummary.textContent = ''
  view.restartButton.hidden = true
  view.restartButton.disabled = false
  disarmRestart(view)
  try {
    await startPluginBatch(view.doc, {
      names,
      fetch: fetchOf(view.doc),
      base: view.options.apiBase ?? '',
      pollIntervalMs: view.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      stalledWaitMs: view.options.stalledWaitMs ?? DEFAULT_STALLED_WAIT_MS,
    })
  } catch (error) {
    if (!live(view, token)) return
    setBatchBusy(view, false)
    paintSummary(view, '升级中断：' + (error instanceof Error && error.message !== '' ? error.message : '未知原因'))
  }
```
7. `openPanel` 的 `Promise.all([...])` 之后加 `restoreBatch(view)`：

```ts
/** 重开面板时按快照还原：跑着的继续显示进度，跑完的恢复结果与重启入口。 */
function restoreBatch(view: View): void {
  const snapshot = batchSnapshot(view.doc)
  if (snapshot === null) return
  syncBatch(view)
  if (!snapshot.running && snapshot.summary !== null && snapshot.summary.succeeded.length > 0 &&
      view.restartButton.hidden) {
    void offerRestart(view, view.token)
  }
}
```
8. `loadPlugins` 的早退条件**保持** `if (view.batchBusy) return` 不变：重开时新 `View` 的 `batchBusy` 还是 false，列表能正常查；`syncBatch` 只在查询完成后的 `restoreBatch` 里才把它置忙。给这行加一条注释说明「忙态由会话恢复，不是初始化态」，不改逻辑。

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run test/panel.test.ts`
Expected: 新增 2 条 PASS，原有用例全绿（若「点继续升级的瞬间…」这类同步断言失败，说明 pending 的绘制没有发生在 `startPluginBatch` 的第一个 await 之前，回 Task 2 检查 notify 时机）。

- [ ] **Step 5: 提交**

```bash
git add src/client/panel.ts test/panel.test.ts
git commit -m "feat(client): 面板改成订阅批量会话，关掉不再叫停"
```

---

### Task 4: 关掉再打开，结果原样还原

**Files:**
- Modify: `src/client/panel.ts`（`restoreBatch` 已有；补「市场不可用时的回声行」）
- Test: `test/panel.test.ts`（新增 3 条）

**Interfaces:**
- Consumes: Task 2 的 `batchSnapshot`、Task 3 的 `syncBatch` / `addEchoRow` / `restoreBatch`。
- Produces: 无新签名。

- [ ] **Step 1: 写失败用例**

```ts
describe('关掉再打开', () => {
  test('跑完后重开：已升级行、汇总、继续升级都还在', async () => {
    const steps: Record<string, OperationStep[]> = {
      a: [{ state: 'succeeded' }],
      b: [{ state: 'failed', failure: { code: 'INSTALL_FAILED', message: '磁盘写满' } }],
    }
    const routes = batchRoutes({ packages: ['a', 'b'], steps })
    routes['GET /dsh-restart/api/status'] = () => jsonResponse({ ok: true, health: true, port: 3080 })
    serve(routes)
    await openPanel(document, { pollIntervalMs: 10 })
    document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.click()
    await waitFor(() => document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.textContent === '继续升级')

    closePanel()
    await openPanel(document, { pollIntervalMs: 10 })
    await waitFor(() => document.querySelector('[data-name="a"] .dshu-plugin-state')?.textContent === '已升级')
    expect(document.querySelector('[data-name="b"] .dshu-plugin-state')?.textContent).toContain('磁盘写满')
    expect(textOf('.dshu-plugin-summary')).toContain('1 个已升级')
    expect(document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.textContent).toBe('继续升级')
    // 升完了还得能重启：重开不能把「重启 DSH」入口弄丢。
    await waitFor(() => document.querySelector<HTMLButtonElement>('.dshu-restart')?.hidden === false)
    closePanel()
  })

  test('重开时市场列表已不含刚升好的包，仍留一行「已升级」', async () => {
    const steps: Record<string, OperationStep[]> = { a: [{ state: 'succeeded' }] }
    const routes = batchRoutes({ packages: ['a', 'b'], steps })
    serve(routes)
    await openPanel(document, { pollIntervalMs: 10 })
    document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.click()
    await waitFor(() => document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.hidden === true)

    closePanel()
    // 下次查询里 a 已经不在可更新表（真机上装完即如此）。
    routes['GET /dsh-market/api/v1/updates/summary'] = () =>
      jsonResponse({ schema: 1, checked: 1, packages: [{ name: 'b', source: 'npm', installedVersion: '1.0.0', latestVersion: '1.1.0' }] })
    await openPanel(document, { pollIntervalMs: 10 })
    await waitFor(() => document.querySelector('.dshu-plugin[data-name="a"]') !== null)
    expect(document.querySelector('[data-name="a"] .dshu-plugin-state')?.textContent).toBe('已升级')
    closePanel()
  })

  test('市场摘要挂了，重开仍显示上一轮结果', async () => {
    const steps: Record<string, OperationStep[]> = { a: [{ state: 'succeeded' }] }
    const routes = batchRoutes({ packages: ['a'], steps })
    serve(routes)
    await openPanel(document, { pollIntervalMs: 10 })
    document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.click()
    await waitFor(() => document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.hidden === true)
    closePanel()

    routes['GET /dsh-market/api/v1/updates/summary'] = () => jsonResponse({ code: 'MARKET_UNAVAILABLE' }, 503)
    await openPanel(document, { pollIntervalMs: 10 })
    await waitFor(() => document.querySelector('.dshu-plugin[data-name="a"]') !== null)
    expect(document.querySelector('[data-name="a"] .dshu-plugin-state')?.textContent).toBe('已升级')
    expect(textOf('.dshu-plugin-summary')).toContain('1 个已升级')
    closePanel()
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run test/panel.test.ts -t 关掉再打开`
Expected: 至少一条 FAIL（市场不可用那条：`renderPlugins` 先画「插件更新不可用」并清空 rows，`syncBatch` 若在 `view.plugins === null` 或不可用时提前返回就画不出回声行）。

- [ ] **Step 3: 补实现**

- `syncBatch` 里的回声行不受 `plugins` 状态影响：`addEchoRow` 一律追加到 `view.pluginList`（不可用时它会排在「插件更新不可用」那一行后面），只要 `snapshot !== null` 就执行。
- `restoreBatch` 必须在 `loadPlugins` 之后调用（`openPanel` 里 `Promise.all` 之后），保证 `renderPlugins` 已经清完列表，不会出现重复行。
- `renderPlugins` 目前无条件 `view.retryNames = []`、清空 `pluginSummary`；保持不动，由 `restoreBatch` 在其后覆盖。

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run test/panel.test.ts`
Expected: 新增 3 条 PASS，全量绿。

- [ ] **Step 5: 提交**

```bash
git add src/client/panel.ts test/panel.test.ts
git commit -m "feat(client): 重开面板按会话快照还原批量结果"
```

---

### Task 5: 底栏图标订阅会话（关掉面板也转）

**Files:**
- Modify: `src/client/index.ts:17-64`
- Test: `test/panel.test.ts`（`describe('apply 入口')` 新增 1 条）

**Interfaces:**
- Consumes: Task 1 的 `EntryState`（导出）、Task 2 的 `isBatchRunning` / `onBatchChange`。
- Produces: 无新签名。

- [ ] **Step 1: 写失败用例**

```ts
  test('批量升级中关掉面板，入口仍转；跑完自己停', async () => {
    document.body.innerHTML = '<div data-slot="sidebar.footer.action"></div>'
    const steps: Record<string, OperationStep[]> = { a: [{ state: 'running', percent: 10 }] }
    const routes = batchRoutes({ packages: ['a'], steps })
    // 入口的静默查询也要能答上。
    routes['GET /dsh-upgrade/api/status'] = () => jsonResponse(SURVEY_UPDATE)
    serve(routes)

    const cleanups: Array<() => void> = []
    apply({
      effect: (fn) => {
        const disposer = fn() as unknown
        if (typeof disposer === 'function') cleanups.push(disposer as unknown as () => void)
      },
    })
    await waitFor(() => document.querySelector('[data-dshu-entry]') !== null)

    await openPanel(document, { pollIntervalMs: 10 })
    document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.click()
    await waitFor(() => document.querySelector('[data-dshu-entry]')?.getAttribute('data-busy') === '1')

    closePanel()
    // 面板不在，入口还得转——这正是「升级中但用户关掉了窗口」的样子。
    expect(document.querySelector('[data-dshu-entry]')?.getAttribute('data-busy')).toBe('1')

    steps['a']?.push({ state: 'succeeded' })
    await waitFor(() => document.querySelector('[data-dshu-entry]')?.getAttribute('data-busy') === null)
    while (cleanups.length > 0) cleanups.pop()?.()
  })
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run test/panel.test.ts -t 入口仍转`
Expected: FAIL —— 关面板后没有任何人再调 `setEntryState`，`data-busy` 停在关闭那一刻（若关闭时 busy 为 1 也可能假过：先跑一遍，确认断言在「跑完自己停」处失败更稳）。

- [ ] **Step 3: 接线**

`index.ts`：
- import `{ setEntryState, mountFooterEntry, type EntryState } from './inject'`、`import { isBatchRunning, onBatchChange } from './batchstate'`。
- 在 `apply` 内维护 `let last: EntryState = { hasUpdate: false, busy: false, known: false }` 与 `const paint = (patch: Partial<EntryState>): void => { last = { ...last, ...patch }; if (!disposed) setEntryState(doc, last) }`。
- `onOpen` 的 `onState` 改成 `paint(state)`。
- `refreshEntry` 里两处 `setEntryState(doc, ...)` 改成 `paint({ ...state, busy: isBatchRunning(doc) })`（失败分支 `paint({ hasUpdate: false, busy: isBatchRunning(doc), known: false })`）。
- `apply` 里加：

```ts
  const untrack = onBatchChange(doc, (snapshot) => {
    paint({ busy: snapshot.running })
    // 批量收工后重新算一次角标：升完可能就没有更新了，入口该收起。
    if (!snapshot.running) refreshEntry()
  })
```
- `stop()` 里加 `untrack()`。
- 注意：`onOpen` 里 `openPanel` 的 `onState` 传递的 busy 已经是 `upgradeBusy || batchBusy`，与 `isBatchRunning` 一致，不冲突。

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run test/panel.test.ts`
Expected: 新增 1 条 PASS，全量绿。

- [ ] **Step 5: 提交**

```bash
git add src/client/index.ts test/panel.test.ts
git commit -m "feat(client): 入口图标跟随批量会话的忙态"
```

---

### Task 6: 文档与验收

**Files:**
- Modify: `docs/architecture.md`（模块表加 `src/client/batchstate.ts`；数据流加一段；关键约束替换旧第 67 行那条）
- Modify: `docs/gotchas.md`（追加 2 条）
- Modify: `check.sh`（用例下限 308 → 实际值，注释写清构成）

**Interfaces:**
- Consumes: Task 1–5 全部。
- Produces: 无。

- [ ] **Step 1: 跑一次全量拿真实用例数**

Run: `bash check.sh`
Expected: 先看到 `Tests N passed`，记下 N（预计 320：308 + 入口图标 1 + 会话模块 5 + 面板 5 + apply 1 = 320）。

- [ ] **Step 2: 改文档**

`docs/architecture.md` 模块表在「批量升级」行后加一行：

```markdown
| 批量会话 | `src/client/batchstate.ts` | 按 `Document` 记账的批量升级会话：拥有 `runBatch` 的调用与每个包的 `BatchItem`，面板只是订阅者；`cancelled` 恒为 `false`，面板关闭只退订、不叫停；跑完把 `summary` 留在快照里供重开还原；同一文档同时只允许一条会话 | `panel`、`src/client/index.ts` |
```

「数据流」在插件批量那段之后加：

```markdown
### 插件批量：关掉面板之后

点「全部升级」后批量在 `batchstate` 的会话里跑，面板只是订阅者；点右上角 × 只退订，`cancelled()` 恒为 false，队列照旧一个包接一个包。重新打开面板时 `openPanel` 先照常 `loadPlugins` 重画列表，再 `restoreBatch` 按快照逐行画回 `pending / running / 已升级 / 失败`，把成功的包从可更新表摘掉、恢复汇总行与「继续升级」名单；市场已经不再列出刚升好的包时，为它补一行只写名字与状态的「回声行」。批量仍在跑时重开，按钮写「升级中…」，本体升级 / 重新检查 / 预发布全部按住。
```

关键约束：删掉旧的「关闭面板只叫停队列（`cancelled: () => view.closed` …）」整条，换成：

```markdown
- 批量会话按 `Document` 记账（R59）：`src/client/batchstate.ts` 是唯一事实，`cancelled` 恒为 `false`——关面板只退订、不再把剩余包记成 skipped。重开面板由 `restoreBatch` 按快照还原（成功的包摘出可更新表、失败的进「继续升级」名单、汇总行与重启入口照旧）；市场列表里已经没有的包补「回声行」。整页刷新会丢掉会话，这是有意接受的边界（JS 随页面销毁），刷新后按「没有进行中的升级」处理。
- 入口忙态的图标在 `inject.ts` 内切换：`g.dshu-glyph-idle`（向上箭头）与 `g.dshu-glyph-busy`（顺时针圆箭头）靠 `data-busy` 互斥显示，`index.ts` 订阅 `onBatchChange` 把 `snapshot.running` 传给 `setEntryState`，所以面板关掉后图标照样转（R60）。
```

`docs/gotchas.md` 追加：

```markdown
- 面板用例之间会串味：批量会话按 `Document` 记账，jsdom 整个文件共用一个 `document`，上一个用例跑完的 `summary` 会被下一个用例重开的面板复原出来。`test/panel.test.ts` 的 `afterEach` 必须 `closePanel()` 后 `resetBatchState(document)`。
- jsdom 不跑 CSS：入口换字形（idle / busy 两组）和旋转动画只能断言样式表文本与两组 `g` 的存在，断言不到"看见它转了"。别为这个去装 `getComputedStyle` 花招。
```

- [ ] **Step 3: 改 `check.sh` 下限**

把第 50 行注释与第 55/56 行的 `308` 改成实测 N（预计 320），并在注释里写清 `320 = 308 + 批量会话保持与忙态图标 12（入口 1 + 会话 5 + 面板 5 + 入口订阅 1）`。

- [ ] **Step 4: 全绿**

Run: `bash check.sh`
Expected: `✓ 全部通过`，EXIT 0，`Tests N passed` 且 N ≥ 新下限。

- [ ] **Step 5: 提交**

```bash
git add docs/architecture.md docs/gotchas.md check.sh
git commit -m "docs+check: 批量会话保持与忙态图标"
```
