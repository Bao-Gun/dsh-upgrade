# 升级结果三色与空闲空环 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让侧栏入口把升级结果分成绿（全成功）/ 黄（部分未成功）/ 红（一个都没成功）三态，黄色和绿色一样保留到重启；空闲环不再画出起始进度点；本体与插件升级严格互斥。

**Architecture:** 会话层（`src/client/session.ts`）在收尾时算出一个 `outcome: 'success' | 'partial' | 'failed'`，作为唯一事实；入口（`inject.ts`）只按 `outcome` 选颜色和符号，`index.ts` 只按 `outcome` + `acknowledged` / `restarted` 决定退不退环；面板（`panel.ts`）只读快照还原，不改写结果。

**Tech Stack:** TypeScript、tsup、Vitest（jsdom）、原生 DOM / SVG，无新依赖。

**Spec:** 用户需求：本次会话 m04516 + m04520（无独立设计稿；现有模块边界以 `docs/architecture.md` 为准）。

## Global Constraints

- 不新增任何运行时依赖；相对导入沿用现有写法（不写 `.ts` / `.js` 后缀）。
- 界面文案一律中文，沿用现有措辞风格（「已升级」「升级失败」「需重启生效」）。
- 颜色常量：成功 `#2f9e44`、失败 `#e5484d`、部分失败（新）`#f5a623`。
- 「部分失败」判定：**一个都没成功 → 红；有成功但也有 failed/skipped → 黄；全部成功 → 绿**。skipped 计入「未成功」。
- 绿环与黄环都只在 `markRestartDone`（POST restart 成功）后退回箭头；红环只在用户打开面板确认（`acknowledged`）后退回。
- 本体升级与插件批量升级同一时刻只允许一个；session 层必须挡住，不能只靠按钮 disabled。
- 每个任务结束都要跑 `npx tsc --noEmit` 与该任务相关测试；最后一个任务跑 `bash check.sh` 全绿。
- 改了模块行为必须同批更新 `docs/architecture.md`；踩坑写进 `docs/gotchas.md`（只追加）。
- 发布版本号不在本计划内改动，仍为 0.3.1；发版单独做。

## Review Focus

1. **批量里有 skipped 的成功**：`succeeded>0` 且 `failed+skipped>0` 必须是黄，不能因为 `failed.length===0` 判成绿。
2. **一个都没成功**：`succeeded.length===0`（哪怕 skipped 很多）必须是红，不能落成黄。
3. **空闲 / 0% 的圆环**：`stroke-linecap:round` 会把零长度弧画成一个点，空闲和 0% 时必须把进度圈整个隐藏，只剩底环 + 箭头。
4. **反复开关面板**：绿/黄在未点重启前，开、关、再开面板与入口都不能变化；只有重启请求成功后才退回箭头。
5. **并发起两轮升级**：本体会话在跑时点「全部升级」、或批量在跑时点本体升级，都必须被拒绝且不能覆盖正在跑的会话快照。

---

### Task 1: 会话层给出三态结果，并挡住跨类型并发

**Files:**
- Modify: `src/client/session.ts:35-57`（SessionSnapshot）、`:98-115`（emptySnapshot）、`:241-258`（插件收尾）、`:380-387` / `:459-461`（本体 finish）、`:203-208`（startPluginSession 守卫）
- Test: `test/session.test.ts`

**Interfaces:**
- Consumes: 现有 `runBatch` 的 `BatchSummary { succeeded, failed, skipped, restartRequired }`。
- Produces:
  - `export type SessionOutcome = 'success' | 'partial' | 'failed'`
  - `SessionSnapshot.outcome: SessionOutcome | null`（跑着 / 未收尾为 `null`）
  - 不变：`success: boolean`，语义收紧为「全部成功才 true」
  - `startPluginSession` 在本体会话在跑时返回 rejected promise（`Error('已有一轮升级在进行')`），不覆盖快照。

- [ ] **Step 1: 写失败测试（三态 + 并发守卫）**

在 `test/session.test.ts` 增加一个可编排每个包结果的 fake fetch：

```ts
function scriptedFetch(states: Record<string, 'succeeded' | 'failed'>): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    const json = (body: unknown, status = 200) =>
      ({ ok: status < 300, status, json: async () => body }) as unknown as Response
    if (init?.method === 'POST') {
      const name = (JSON.parse(String(init.body)) as { packageName: string }).packageName
      return json({ operation: { operationId: 'op-' + name } }, 202)
    }
    const url = String(input)
    const name = Object.keys(states).find((key) => url.includes('op-' + key)) ?? ''
    return json({ operation: { state: states[name] ?? 'succeeded', outcome: { restartRequired: false } } })
  }) as unknown as typeof fetch
}
```

用例：

```ts
test('全部成功 → outcome success，success 为真', async () => {
  const doc = newDoc()
  await startPluginSession(doc, { names: ['a', 'b'], fetch: scriptedFetch({ a: 'succeeded', b: 'succeeded' }), base: '', pollIntervalMs: 1 })
  expect(sessionSnapshot(doc)?.outcome).toBe('success')
  expect(sessionSnapshot(doc)?.success).toBe(true)
  resetSession(doc)
})

test('一成一败 → outcome partial，success 为假', async () => {
  const doc = newDoc()
  await startPluginSession(doc, { names: ['a', 'b'], fetch: scriptedFetch({ a: 'succeeded', b: 'failed' }), base: '', pollIntervalMs: 1 })
  expect(sessionSnapshot(doc)?.outcome).toBe('partial')
  expect(sessionSnapshot(doc)?.success).toBe(false)
  resetSession(doc)
})

test('全失败 → outcome failed', async () => {
  const doc = newDoc()
  await startPluginSession(doc, { names: ['a', 'b'], fetch: scriptedFetch({ a: 'failed', b: 'failed' }), base: '', pollIntervalMs: 1 })
  expect(sessionSnapshot(doc)?.outcome).toBe('failed')
  resetSession(doc)
})

test('成功 + 跳过 → partial（skipped 算未成功）', async () => {
  const doc = newDoc()
  // 顺序 a、b、c：a 正常成功；b 在 POST 时 409 OPERATION_BUSY 记 failed；
  // 按 R40 该批立即收尾，排在后面的 c 进 skipped。
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const json = (body: unknown, status = 200) =>
      ({ ok: status < 300, status, json: async () => body }) as unknown as Response
    if (init?.method === 'POST') {
      const name = (JSON.parse(String(init.body)) as { packageName: string }).packageName
      if (name === 'b') return json({ code: 'OPERATION_BUSY', message: '忙' }, 409)
      return json({ operation: { operationId: 'op-' + name } }, 202)
    }
    return json({ operation: { state: 'succeeded', outcome: { restartRequired: false } } })
  }) as unknown as typeof fetch
  await startPluginSession(doc, { names: ['a', 'b', 'c'], fetch: fetchImpl, base: '', pollIntervalMs: 1 })
  const snap = sessionSnapshot(doc)
  expect(snap?.summary?.succeeded).toEqual(['a'])
  expect(snap?.summary?.failed).toEqual(['b'])
  expect(snap?.summary?.skipped).toEqual(['c'])
  expect(snap?.outcome).toBe('partial')
  resetSession(doc)
})

test('本体会话在跑时起批量：拒绝且不覆盖本体快照', async () => {
  const doc = newDoc()
  const host = startHostSession(doc, {
    target: '1.2.3',
    fetch: (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' })) as unknown as typeof fetch,
    base: '',
  })
  await expect(
    startPluginSession(doc, { names: ['a'], fetch: scriptedFetch({ a: 'succeeded' }), base: '', pollIntervalMs: 1 }),
  ).rejects.toThrow('已有一轮升级在进行')
  expect(sessionSnapshot(doc)?.kind).toBe('host')
  // 收尾，避免悬挂的 host 流
  resetSession(doc)
  await host.catch(() => {})
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run test/session.test.ts`
Expected: 新用例 FAIL（`outcome` 不存在、并发未被拒绝）。

- [ ] **Step 3: 实现**

`session.ts`：

1. 在 `HostFailureReason` 后加：
```ts
export type SessionOutcome = 'success' | 'partial' | 'failed'
```
2. `SessionSnapshot` 增加字段（放在 `success` 后）：
```ts
/** 收尾结果：全部成功 / 部分未成功 / 一个都没成功；跑着或未收尾为 null。 */
outcome: SessionOutcome | null
```
3. `emptySnapshot` 加 `outcome: null`。
4. 插件收尾分支：
```ts
const notSucceeded = summary.failed.length + summary.skipped.length
snapshot.outcome =
  notSucceeded === 0 ? 'success' : summary.succeeded.length > 0 ? 'partial' : 'failed'
snapshot.success = snapshot.outcome === 'success'
```
插件 catch 分支加 `snapshot.outcome = 'failed'`（`success` 已是 false）。
5. 本体 `finish` 内 `Object.assign(snapshot, patch)` 之后加：
```ts
snapshot.outcome = snapshot.success ? 'success' : 'failed'
```
6. `startPluginSession` 守卫改成：
```ts
if (existing !== null && existing.running) {
  if (entry.promise !== null) return entry.promise as Promise<BatchSummary>
  return Promise.reject(new Error('已有一轮升级在进行'))
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run test/session.test.ts`，再 `npx tsc --noEmit`
Expected: 全 PASS，无类型错误。

- [ ] **Step 5: 提交**

```bash
git add src/client/session.ts test/session.test.ts
git commit -m "feat(session): 收尾结果分成功/部分/全失败三态，并挡住跨类型并发"
```

---

### Task 2: 入口支持黄色部分失败，空闲环去掉起始圆点

**Files:**
- Modify: `src/client/inject.ts:27-53`（STYLE_TEXT）、`:57-58`（EntryProgress）、`:320-369`（paintEntry）
- Test: `test/inject.test.ts:382-426`

**Interfaces:**
- Consumes: Task 1 的 `SessionOutcome` 只用于上层映射，本任务只认 `EntryProgress.partial`。
- Produces:
  - `EntryProgress = { percent: number | null; done: boolean; success: boolean; partial?: boolean }`
  - 新增 `data-progress-state="partial"`；黄环 `#f5a623`，中间黄色感叹号。
  - 空闲（`progress === null`）与 `percent` 为 `null` / `0` 时，`.dshu-ring-fill` 带 `hidden`，只剩底环。

- [ ] **Step 1: 写失败测试**

在 `test/inject.test.ts` 的「入口图标三态」describe 里追加：

```ts
test('空闲和 0% 时进度圈隐藏，只剩底环（不出现起始圆点）', () => {
  document.body.innerHTML = '<div data-slot="sidebar.settings"><div class="footer-row"><div data-slot="settings.launcher"></div><span data-dshm-footer-group></span></div></div>'
  const unmount = mountEntry(document, { onOpen: () => {} })
  const entry = entryNodes()[0] as HTMLElement
  const fillOf = () => entry.querySelector<SVGElement>('.dshu-ring-fill')
  expect(fillOf()?.hasAttribute('hidden')).toBe(true)
  setEntryState(document, { hasUpdate: true, busy: true, progress: { percent: 0, done: false, success: false } })
  expect(fillOf()?.hasAttribute('hidden')).toBe(true)
  setEntryState(document, { hasUpdate: true, busy: true, progress: { percent: 42, done: false, success: false } })
  expect(fillOf()?.hasAttribute('hidden')).toBe(false)
  unmount()
})

test('部分失败：黄环 + 感叹号，状态 partial', () => {
  document.body.innerHTML = '<div data-slot="sidebar.settings"><div class="footer-row"><div data-slot="settings.launcher"></div><span data-dshm-footer-group></span></div></div>'
  const unmount = mountEntry(document, { onOpen: () => {} })
  const entry = entryNodes()[0] as HTMLElement
  setEntryState(document, { hasUpdate: false, busy: false, progress: { percent: 100, done: true, success: false, partial: true } })
  expect(entry.getAttribute('data-progress-state')).toBe('partial')
  expect(entry.querySelector<SVGElement>('.dshu-ring-bang')?.hasAttribute('hidden')).toBe(false)
  expect(entry.querySelector<SVGElement>('.dshu-ring-bang-dot')?.hasAttribute('hidden')).toBe(false)
  expect(entry.querySelector<SVGElement>('.dshu-ring-check')?.hasAttribute('hidden')).toBe(true)
  unmount()
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run test/inject.test.ts`
Expected: 两个新用例 FAIL。

- [ ] **Step 3: 实现**

`STYLE_TEXT` 增加：
```ts
'.dshu-ring-fill[hidden]{display:none}',
'.dshu-entry[data-progress-state="partial"] .dshu-ring-fill{stroke:#f5a623}',
'.dshu-entry[data-progress-state="partial"] .dshu-ring-bang{stroke:#f5a623}',
'.dshu-entry[data-progress-state="partial"] .dshu-ring-bang-dot{fill:#f5a623}',
```

`EntryProgress`：
```ts
export type EntryProgress = { percent: number | null; done: boolean; success: boolean; partial?: boolean }
```

`paintEntry`：
- 空闲分支去掉 `idleFill.setAttribute('stroke-dashoffset', ...)`，改成 `idleFill.setAttribute('hidden', '')`。
- 有进度分支：
```ts
entry.setAttribute(
  'data-progress-state',
  progress.done ? (progress.success ? 'done' : progress.partial ? 'partial' : 'failed') : 'running',
)
```
- fill 显隐：
```ts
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
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run test/inject.test.ts`，再 `npx tsc --noEmit`
Expected: 全 PASS；原有三态用例不回归。

- [ ] **Step 5: 提交**

```bash
git add src/client/inject.ts test/inject.test.ts
git commit -m "feat(entry): 部分失败显示黄环感叹号，空闲/0% 不再画起始圆点"
```

---

### Task 3: 入口按 outcome 决定绿/黄/红与退环时机

**Files:**
- Modify: `src/client/index.ts:32-47`（progressOf）
- Test: `test/panel.test.ts`（入口相关 describe，沿用 `apply` + 假 fetch 的现有写法）

**Interfaces:**
- Consumes: Task 1 的 `SessionSnapshot.outcome`、现有 `restarted` / `acknowledged`；Task 2 的 `EntryProgress.partial`。
- Produces: `progressOf` 行为：
  - running → `{ percent, done:false, success:false }`
  - finished 且 outcome `success`/`partial` 且 `!restarted` → `{ percent:100, done:true, success: outcome==='success', partial: outcome==='partial' }`
  - finished 且 outcome `failed` 且 `!acknowledged` → `{ percent:100, done:true, success:false }`
  - 其它 → `null`

- [ ] **Step 1: 写失败测试**

在 `test/panel.test.ts` 入口 / 会话相关 describe 里追加（复用现有 `serve`、`batchRoutes` 帮助函数与 `apply()` 挂载）：

```ts
test('批量部分失败：入口画黄环，打开面板确认后仍不退回', async () => {
  // 1 包成功、1 包失败
  serve(batchRoutes({ packages: ['a', 'b'], steps: { a: [{ state: 'succeeded' }], b: [{ state: 'failed', failure: { message: '坏了' } }] } }))
  apply()
  // 通过 openPanel 触发「全部升级」的现有测试路径跑完这批，再取 entry
  // 断言：entry.getAttribute('data-progress-state') === 'partial'
  // 关闭并重开面板后仍然 === 'partial'
})

test('重启成功后黄环退回箭头', async () => {
  // 同上跑到 partial，再 markRestartDone(document)
  // 断言 entry 回到空闲：data-progress-state 属性消失，.dshu-glyph 可见
})

test('全部失败：红环，打开面板确认后退回箭头', async () => {
  // a、b 都 failed → data-progress-state === 'failed'
  // openPanel + close 后 → 属性消失
})
```

（实现这些用例时按该文件已有的「点全部升级 → waitFor 汇总行」流程取 entry；不要新造一套 DOM。）

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run test/panel.test.ts`
Expected: 新用例 FAIL（partial 状态不存在、黄环被当成红环）。

- [ ] **Step 3: 实现**

`index.ts` 的 `progressOf` 改为：

```ts
const progressOf = (): EntryProgress | null => {
  const snapshot = sessionSnapshot(doc)
  if (snapshot === null) return null
  if (snapshot.failure?.reason === 'busy') return null
  if (snapshot.running) return { percent: snapshot.percent, done: false, success: false }
  if (snapshot.finished) {
    const outcome = snapshot.outcome ?? (snapshot.success ? 'success' : 'failed')
    if ((outcome === 'success' || outcome === 'partial') && !snapshot.restarted) {
      return { percent: 100, done: true, success: outcome === 'success', partial: outcome === 'partial' }
    }
    if (outcome === 'failed' && !snapshot.acknowledged) {
      return { percent: 100, done: true, success: false }
    }
  }
  return null
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run test/panel.test.ts`，再 `npx tsc --noEmit`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/client/index.ts test/panel.test.ts
git commit -m "feat(entry): 绿/黄保留到重启，红到打开面板确认为止"
```

---

### Task 4: 面板不再因打开而改结果，并补跨类型并发守卫

**Files:**
- Modify: `src/client/panel.ts:1735-1740`（openPanel 的 acknowledge 条件）、`:1301-1302`（startBatch 守卫）
- Test: `test/panel.test.ts`

**Interfaces:**
- Consumes: `sessionSnapshot`、`isSessionRunning`、`restartState` 现有导出。
- Produces:
  - `openPanel` 只在 `snapshot.outcome === 'failed'` 时调用 `acknowledgeSession`；成功 / 部分失败不翻标记。
  - `startBatch` 首行增加 `if (isSessionRunning(view.doc)) return`。

- [ ] **Step 1: 写失败测试**

```ts
test('打开面板不把部分失败结果标记为已确认（绿/黄不因打开而变）', async () => {
  // 1 成功 1 失败 的批量跑完，此时 outcome 为 partial
  // await openPanel(document)
  expect(sessionSnapshot(document)?.outcome).toBe('partial')
  expect(sessionSnapshot(document)?.acknowledged).toBe(false)
})

test('部分失败的结果：关掉再开面板，汇总与逐行状态一字不差', async () => {
  // 1 成功 1 失败 1 跳过 的批量跑完
  // 记下 panel 文本（pluginSummary.textContent + 每个 .dshu-plugin-row 的 textContent）
  // closePanel(); await openPanel(document)
  // 断言两段文本完全相同，且汇总含「需重启生效」、重启按钮可见
})

test('本体升级在跑时点「全部升级」不会起批量', async () => {
  // 先用一个不会结束的 NDJSON 流起本体会话（现有 controlledStream 帮助函数）
  // 再点「全部升级」，断言没有发出任何 POST /operations 请求
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run test/panel.test.ts`
Expected: 「不把部分失败标记为已确认」用例 FAIL（当前打开即 acknowledge）；「关掉再开一字不差」与并发用例可能已通过，作为回归锁。

- [ ] **Step 3: 实现**

`openPanel` 末尾：
```ts
if (live(view, token)) {
  restoreSession(view)
  const snapshot = sessionSnapshot(view.doc)
  if (!isSessionRunning(view.doc) && snapshot?.outcome === 'failed') acknowledgeSession(view.doc)
}
```

`startBatch` 首行：
```ts
if (isSessionRunning(view.doc)) return
if (view.batchBusy || view.upgradeBusy || view.restartRunning) return
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run test/panel.test.ts`，再 `npx tsc --noEmit`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/client/panel.ts test/panel.test.ts
git commit -m "fix(panel): 打开面板不改写绿/黄结果，并挡住本体在跑时起批量"
```

---

### Task 5: 文档与验收下限

**Files:**
- Modify: `docs/architecture.md`（模块表 session 行、数据流、约束）
- Modify: `docs/gotchas.md`（追加）
- Modify: `check.sh:50-57`（用例下限）

**Interfaces:**
- Consumes: Task 1-4 的行为。
- Produces: 文档描述与真实实现一致；`bash check.sh` 全绿。

- [ ] **Step 1: 更新文档**

`docs/architecture.md`：
- `session.ts` 那行补：收尾时算 `outcome: success | partial | failed`（skipped 计入未成功），跨类型升级互斥。
- 「数据流」补一句：入口颜色 = outcome → 绿/黄/红；绿黄保留到 POST restart 成功，红保留到打开面板确认。
- 约束区补：
  - 「空闲 / 0% 不画进度弧，`.dshu-ring-fill` 隐藏（linecap:round 会把零长度弧画成点）」
  - 「部分失败 = 有成功且有 failed/skipped；全失败 = succeeded 为 0」
  - 「openPanel 只对 failed 结果 acknowledge，绿/黄不因打开面板变化」

`docs/gotchas.md` 追加一条：
```
## stroke-linecap:round 让 0% 的圆环出现一个点
- 现象：没升级时圆环 12 点方向有个小圆点，看着像已有一点进度。
- 原因：进度圈是 circle + dasharray，0% 时 dashoffset=周长，零长度弧在 round 端帽下仍画出一个圆点。
- 做法：percent 为 null / 0 时给 .dshu-ring-fill 加 hidden（display:none），不要只把 dashoffset 设成周长。
```

- [ ] **Step 2: 跑全量测试，记下用例数**

Run: `npm test 2>&1 | tail -20`
Expected: 全绿；记下 `Tests N passed` 的 N。

- [ ] **Step 3: 把 check.sh 下限改成 N − 5**

把 `check.sh` 里两处 `336` 改成上一步的 `N - 5`（两处必须一致：比较条件和提示文案），注释更新为新的构成说明。

- [ ] **Step 4: 跑验收**

Run: `bash check.sh`
Expected: 输出 `✓ 全部通过`，EXIT 0。

- [ ] **Step 5: 提交**

```bash
git add docs/architecture.md docs/gotchas.md check.sh
git commit -m "docs: 三色结果与空环约束；check.sh 用例下限跟上"
```

---

## 自审记录

- 覆盖：需求①→Task 1（session 守卫）+ Task 4（面板守卫）；②③→Task 1 outcome + Task 3 入口映射；③后半→Task 4 重开稳定性；④→Task 2 空环。
- 类型一致性：三处都用 `SessionOutcome` / `EntryProgress.partial`，没有另起名字。
- 用例下限写「N − 5」而不是固定数字，避免计划与实现轻微偏差时误报；执行时必须实际跑一遍再填。
