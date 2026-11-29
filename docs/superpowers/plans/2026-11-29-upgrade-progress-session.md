# 升级进度会话 + 入口圆形进度条 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 本体升级与插件批量升级都搬进一个按 Document 记账的后台会话：关掉面板它们继续跑；此时侧栏入口图标按状态变形——空闲是上箭头，升级中是圆环 + 中间整数百分比，成功是绿环 + ✓，失败是红环 + !；重新打开面板能把两种升级的进度、结果与「继续升级 / 重启」入口原样接回来。

**Architecture:** 新建 src/client/session.ts——唯一的升级事实来源，持有 kind 为 host 或 plugin 的会话快照（running / percent / finished / success / acknowledged / lines / names / items / summary）。面板与底栏入口都只是订阅者。本体升级的 NDJSON 读取从 panel.ts 搬进会话（readNdjson 抽到 src/client/ndjson.ts 共用），cancelled 恒为 false。入口在 inject.ts 里按状态切换「上箭头字形」与「圆环 + 标签」，index.ts 订阅会话把 percent / done / success 交给入口。面板里本体那段「升级」文字按钮不动（用户选 A）。

**Tech Stack:** TypeScript + tsup，vitest（jsdom / node 双环境），无运行期第三方依赖。

**Spec:** 本仓库没有独立 spec，需求来自用户原话：m03693「1、升级过程中图标换成功顺时针尖头旋转 2、升级过程中，点右上角x退出，之前的状态应该存在，而不是只显示没有升级的部分」；m03816「一起修，关闭之后，进度在图标上显示，也不需要忙态的顺时针圆箭头，直接圆形进度条，中间显示进度，完成变成绿色」；m03841「A（只改侧栏入口图标），按开始没有任何动作的时候显示箭头 升级中显示进度 成功、失败显示对应图标」。执行口径（m03820「都按建议」）：完成态绿环留到用户打开面板为止；失败红环 + !；百分比本体按阶段、插件按包数折算取整；环内只显示整数，100 时显示 ✓。

**与建议值的偏差（已告知用户）：** 本体阶段百分比沿用现有已上线的 6 阶段顺序换算（backup 17% → precheck 33% → install 50% → verify 67% → restart 83% → done 100%），不是 10/30/60/90/100；原因：这套映射已被 3 条既有用例钉住（test/panel.test.ts:1534-1550 等），环里显示同一串数字。

## Global Constraints

- 运行期零第三方依赖：客户端只用浏览器 API 与 dshmarket v1 协议。
- 文案归数据层、样式归视图层（R30）：session.ts / batch.ts 不碰 DOM；panel.ts / inject.ts 只画。
- 升级同一时刻只允许一个：本体与插件批量互斥（沿用 upgradeBusy / batchBusy / restartRunning 守卫）。
- 面板不改任何请求协议与请求头。
- check.sh 只准加严（删断言 / || true / 改 exit 0 都算作弊），当前用例下限 308。
- 新增文案用中文，量词与现有汇总行一致（「n 个已升级，m 个失败，k 个跳过」）。

## Review Focus

- **关面板时升级还在写安装目录**：入口必须显示进度，点开面板能接上；不能出现「关掉后还在跑、谁都不知道」的黑箱。Task 2 + Task 6 用例钉住。
- **完成态绿环不自己消失**：成功后若一直不开面板，入口不能退回箭头或空白，只有 acknowledgeSession 之后才恢复。Task 1 用例 + Task 3 绘制用例钉住。
- **失败不能显示成绿色 100%**：本体 409 BUSY、流中断、没读到 done 都不是成功。Task 2 的三条失败用例 + Task 3 红环断言钉住。
- **重开面板时的互斥**：会话还在跑时重开，本体按钮、全部升级、重新检查、预发布必须都禁用。Task 4 用例「重开时其它入口仍被按住」钉住。
- **整页刷新**：JS 会话随页面销毁，刷新后必须回到「没有进行中的升级」，不能永远忙或挂绿环。Task 1 用例「新文档没有会话」钉住；无会话时的面板与入口行为由既有 308 条用例整体回归。

---

### Task 1: 会话骨架 + 插件批量会话

**Files:**
- Create: src/client/session.ts
- Test: test/session.test.ts

**Interfaces:**
- Consumes: runBatch、BatchItem、BatchEvent、BatchSummary（src/client/batch.ts）。
- Produces:
  - export type SessionSnapshot = { kind: 'host' | 'plugin'; running: boolean; percent: number | null; finished: boolean; success: boolean; acknowledged: boolean; target: string; lines: string[]; names: string[]; items: Map<string, BatchItem>; summary: BatchSummary | null }
  - export type PluginSessionOptions = { names: string[]; fetch: typeof fetch; base: string; pollIntervalMs?: number; stalledWaitMs?: number }
  - sessionSnapshot(doc: Document): SessionSnapshot | null
  - isSessionRunning(doc: Document): boolean
  - onSessionChange(doc: Document, listener: (snapshot: SessionSnapshot) => void): () => void（退订函数；订阅不立即回调）
  - acknowledgeSession(doc: Document): void（置 acknowledged = true 并通知一次）
  - resetSession(doc: Document): void
  - startPluginSession(doc: Document, options: PluginSessionOptions): Promise<BatchSummary>（已有 running 会话时返回同一条 promise）

- [ ] **Step 1: 写失败用例**

新建 test/session.test.ts（jsdom：Document 当 WeakMap 键）：

```ts
// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import {
  acknowledgeSession, isSessionRunning, onSessionChange, resetSession, sessionSnapshot, startPluginSession,
} from '../src/client/session'

function fakeFetch(): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    const json = (body: unknown, status = 200) =>
      ({ ok: status < 300, status, json: async () => body }) as unknown as Response
    if (init?.method === 'POST') {
      const name = (JSON.parse(String(init.body)) as { packageName: string }).packageName
      return json({ operation: { operationId: 'op-' + name } }, 202)
    }
    return json({ operation: { state: 'succeeded', outcome: { restartRequired: false } } })
  }) as unknown as typeof fetch
}
const newDoc = (): Document => document.implementation.createHTMLDocument('t')

describe('插件会话', () => {
  test('开跑即有快照：kind=plugin、running、每包 pending、percent 0', async () => {
    const doc = newDoc()
    const run = startPluginSession(doc, { names: ['a', 'b'], fetch: fakeFetch(), base: '', pollIntervalMs: 1 })
    const snap = sessionSnapshot(doc)
    expect(snap?.kind).toBe('plugin')
    expect(snap?.running).toBe(true)
    expect(snap?.percent).toBe(0)
    expect(snap?.items.get('a')?.state).toBe('pending')
    await run
    resetSession(doc)
  })

  test('收尾：percent 100、finished/success 为真、summary 齐全', async () => {
    const doc = newDoc()
    await startPluginSession(doc, { names: ['a', 'b'], fetch: fakeFetch(), base: '', pollIntervalMs: 1 })
    const snap = sessionSnapshot(doc)
    expect(snap?.percent).toBe(100)
    expect(snap?.finished).toBe(true)
    expect(snap?.success).toBe(true)
    expect(snap?.summary?.succeeded).toEqual(['a', 'b'])
    resetSession(doc)
  })

  test('订阅能读到百分比从 0 涨到 100', async () => {
    const doc = newDoc()
    const seen: Array<number | null> = []
    const off = onSessionChange(doc, (snap) => seen.push(snap.percent))
    await startPluginSession(doc, { names: ['a', 'b'], fetch: fakeFetch(), base: '', pollIntervalMs: 1 })
    expect(seen[0]).toBe(0)
    expect(seen[seen.length - 1]).toBe(100)
    off()
    resetSession(doc)
  })

  test('acknowledgeSession 只翻标记并通知一次', async () => {
    const doc = newDoc()
    await startPluginSession(doc, { names: ['a'], fetch: fakeFetch(), base: '', pollIntervalMs: 1 })
    let hits = 0
    const off = onSessionChange(doc, () => { hits += 1 })
    acknowledgeSession(doc)
    expect(hits).toBe(1)
    expect(sessionSnapshot(doc)?.acknowledged).toBe(true)
    off()
    resetSession(doc)
  })

  test('退订后不再回调', async () => {
    const doc = newDoc()
    let hits = 0
    const off = onSessionChange(doc, () => { hits += 1 })
    off()
    await startPluginSession(doc, { names: ['a'], fetch: fakeFetch(), base: '', pollIntervalMs: 1 })
    expect(hits).toBe(0)
    resetSession(doc)
  })

  test('两个文档各记各的；新文档没有会话', async () => {
    const one = newDoc()
    const two = newDoc()
    await startPluginSession(one, { names: ['a'], fetch: fakeFetch(), base: '', pollIntervalMs: 1 })
    expect(sessionSnapshot(one)).not.toBeNull()
    expect(sessionSnapshot(two)).toBeNull()
    expect(isSessionRunning(two)).toBe(false)
    resetSession(one)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: npx vitest run test/session.test.ts
Expected: FAIL —— 模块不存在。

- [ ] **Step 3: 实现 src/client/session.ts**

- type Entry = { snapshot: SessionSnapshot | null; listeners: Set<(s: SessionSnapshot) => void>; promise: Promise<unknown> | null }；const sessions = new WeakMap<Document, Entry>()；entryOf(doc)。
- notify(entry)：snapshot 为 null 直接返回，否则逐个 listener(snapshot)。
- emptySnapshot(kind)：字段齐全（lines: []、items: new Map()、names: []、summary: null、acknowledged: false、finished: false、success: true、percent: null、target: ''）。
- pluginPercent(snapshot)：total = names.length（0 返回 null）；done = items 里 succeeded|failed 的个数；正在跑的包 percent 非 null 时 done += percent/100；返回 min(100, round(done/total*100))。
- startPluginSession：已有 running 会话（snapshot?.running 且 promise）→ 返回 entry.promise as Promise<BatchSummary>。否则建快照（kind 'plugin'、running true、names 复制、items 每包 pending），写入 store、notify，然后：
```ts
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
```
- resetSession(doc)：sessions.delete(doc)（在跑的 promise 写的是被丢弃的对象，不会污染新会话）。
- acknowledgeSession：无快照或已 acknowledged 直接返回；否则置 true 并 notify。
- cancelled 恒为 false：面板开关不再决定升级生死。

- [ ] **Step 4: 跑测试确认通过**

Run: npx vitest run test/session.test.ts
Expected: 6 passed。

- [ ] **Step 5: 提交**

```bash
git add src/client/session.ts test/session.test.ts
git commit -m "feat(client): 升级会话（插件批量）按文档记账"
```

---

### Task 2: 本体会话（NDJSON 搬出面板）

**Files:**
- Create: src/client/ndjson.ts、test/ndjson.test.ts
- Modify: src/client/session.ts（加本体会话）、src/client/panel.ts（改 import，删本地重复定义）

**Interfaces:**
- Produces:
  - ndjson.ts: export async function readNdjson(response: Response, sink: (event: Record<string, unknown>) => void): Promise<void>（把 src/client/panel.ts:441 的实现原样搬走，含 body.getReader() 与 text() 两条路径）
  - session.ts: export type HostSessionOptions = { target: string; fetch: typeof fetch; base: string }；export type HostOutcome = { ok: true } | { ok: false; reason: 'busy' | 'http' | 'stream' | 'no-done' | 'network'; message: string }；export function startHostSession(doc: Document, options: HostSessionOptions): Promise<HostOutcome>；export const PHASE_LABELS: Record<string, string>；export function phaseLabel(phase: string): string

- [ ] **Step 1: 写失败用例**

test/ndjson.test.ts（jsdom，ReadableStream 造两块）：

```ts
// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import { readNdjson } from '../src/client/ndjson'

function streamOf(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) { for (const c of chunks) controller.enqueue(encoder.encode(c)); controller.close() },
  })
  return { body, text: async () => chunks.join('') } as unknown as Response
}

describe('readNdjson', () => {
  test('按行解析流式 body（跨块的行也能拼起来）', async () => {
    const seen: unknown[] = []
    await readNdjson(streamOf(['{"a":1}\n{"a"', ':2}\n']), (event) => seen.push(event))
    expect(seen).toEqual([{ a: 1 }, { a: 2 }])
  })
  test('没有 body 时退回 text()', async () => {
    const seen: unknown[] = []
    const response = { body: null, text: async () => '{"a":1}\n{"a":2}\n' } as unknown as Response
    await readNdjson(response, (event) => seen.push(event))
    expect(seen).toEqual([{ a: 1 }, { a: 2 }])
  })
})
```

test/session.test.ts 追加本体会话段（用 controlled 流读中间态）：

```ts
describe('本体会话', () => {
  function controlled(): { response: Response, push: (line: string) => void, close: () => void } {
    const encoder = new TextEncoder()
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null
    const body = new ReadableStream<Uint8Array>({ start(inner) { controller = inner } })
    return {
      response: { ok: true, status: 200, body } as unknown as Response,
      push(line: string) { controller?.enqueue(encoder.encode(line + '\n')) },
      close() { controller?.close() },
    }
  }
  const start = (doc: Document, response: Response) =>
    startHostSession(doc, { target: '2.0.0', fetch: (async () => response) as unknown as typeof fetch, base: '' })

  test('阶段推进：backup 17%、未知阶段 null、done 100% 且行里有「已升级到」', async () => {
    const doc = newDoc()
    const stream = controlled()
    const run = start(doc, stream.response)
    stream.push('{"phase":"fetching"}')
    await new Promise((r) => setTimeout(r, 0))
    expect(sessionSnapshot(doc)?.percent).toBeNull()
    stream.push('{"phase":"backup","message":"正在备份"}')
    await new Promise((r) => setTimeout(r, 0))
    expect(sessionSnapshot(doc)?.percent).toBe(17)
    stream.push('{"phase":"done","done":true}')
    stream.close()
    expect(await run).toEqual({ ok: true })
    const snap = sessionSnapshot(doc)
    expect(snap?.percent).toBe(100)
    expect(snap?.success).toBe(true)
    expect(snap?.lines.join('|')).toContain('备份：正在备份')
    expect(snap?.lines.join('|')).toContain('已升级到 2.0.0')
    resetSession(doc)
  })

  test('没读到 done 算失败，理由 no-done', async () => {
    const doc = newDoc()
    const stream = controlled()
    const run = start(doc, stream.response)
    stream.push('{"phase":"install"}')
    await new Promise((r) => setTimeout(r, 0))
    stream.close()
    const outcome = await run
    expect(outcome).toMatchObject({ ok: false, reason: 'no-done' })
    expect(sessionSnapshot(doc)?.success).toBe(false)
    resetSession(doc)
  })

  test('409 BUSY 归到 busy，message 原样带回', async () => {
    const doc = newDoc()
    const response = { ok: false, status: 409, json: async () => ({ code: 'BUSY', message: '已有一轮升级在进行' }) } as unknown as Response
    const outcome = await start(doc, response)
    expect(outcome).toEqual({ ok: false, reason: 'busy', message: '已有一轮升级在进行' })
    expect(sessionSnapshot(doc)?.success).toBe(false)
    resetSession(doc)
  })

  test('网络异常归到 network', async () => {
    const doc = newDoc()
    const fetchImpl = (async () => { throw new Error('boom') }) as unknown as typeof fetch
    const outcome = await startHostSession(doc, { target: '2.0.0', fetch: fetchImpl, base: '' })
    expect(outcome).toMatchObject({ ok: false, reason: 'network' })
    resetSession(doc)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: npx vitest run test/ndjson.test.ts test/session.test.ts
Expected: FAIL（模块/导出不存在）。

- [ ] **Step 3: 实现**

ndjson.ts：readNdjson 原样搬出并 export；panel.ts 改成 import { readNdjson } from './ndjson'。
session.ts 追加：
- PHASE_LABELS（backup 备份 / precheck 预检 / install 安装 / verify 校验 / restart 重启 / done 完成 / fail 失败 / rollback 回滚）、HOST_PHASES = ['backup','precheck','install','verify','restart','done']、phaseLabel()（原样）。panel.ts 改 import 并删除本地重复定义（phaseLabel 若已无引用也一并删）。
- hostPercent(phase)：不在 HOST_PHASES → null；否则 round((index+1)/6*100)。
- startHostSession：建快照（kind 'host'、running true、percent 0、target）→ notify → POST joinUrl(base,'/dsh-upgrade/api/upgrade')（头 x-dsh-upgrade:1 + content-type: application/json，body { target }，credentials same-origin）：
  - !response.ok：读 json() 取 code/message；409 或 BUSY → { ok:false, reason:'busy', message: message || '已有一轮升级在进行' }；否则 { ok:false, reason:'http', message: message || '升级请求失败（HTTP ' + status + '）' }。
  - 正常：readNdjson 逐事件——phase === 'done' 时 push phaseLabel('done')；fail 或带 error 记 failure（用 failureTextOf 语义：error.message ?? error ?? message ?? '升级失败'）；其它 phase 非空时 percent = hostPercent(phase)（未知则 null），push message !== '' ? phaseLabel(phase) + '：' + message : phaseLabel(phase)。readNdjson 抛错 → reason 'stream'。
  - 收尾：failure 非空 → reason 'no-done' message=failure；sawDone 为假 → reason 'no-done' message '升级没有正常结束，请刷新后确认结果'；成功则 push '已升级到 ' + target、percent 100、success true。
  - 每条路径都 running=false、finished=true、notify。
- 失败文案仍由面板决定（Task 5 映射），会话只回 reason + message。

- [ ] **Step 4: 跑测试确认通过**

Run: npx vitest run test/ndjson.test.ts test/session.test.ts test/panel.test.ts
Expected: ndjson 2 + session 10 passed；panel 仍全绿。

- [ ] **Step 5: 提交**

```bash
git add src/client/ndjson.ts src/client/session.ts src/client/panel.ts test/ndjson.test.ts test/session.test.ts
git commit -m "feat(client): 本体升级进度搬进会话，NDJSON 读取抽成模块"
```

---

### Task 3: 入口图标三态（箭头 / 进度环 / 结果）

**Files:**
- Modify: src/client/inject.ts（STYLE_TEXT、createEntry、paintEntry、EntryState）
- Test: test/inject.test.ts（新增 3 条）

**Interfaces:**
- Produces: export type EntryProgress = { percent: number | null; done: boolean; success: boolean }；EntryState = { hasUpdate: boolean; busy: boolean; known?: boolean; progress?: EntryProgress | null }

- [ ] **Step 1: 写失败用例**

```ts
  test('空闲只露上箭头，环收起', () => {
    document.body.innerHTML = '<div data-slot="sidebar.settings"><div class="footer-row"><div data-slot="settings.launcher"></div><span data-dshm-footer-group></span></div></div>'
    const unmount = mountEntry(document, { onOpen: () => {} })
    const entry = entryNodes()[0] as HTMLElement
    expect(entry.querySelector<SVGElement>('.dshu-ring')?.hasAttribute('hidden')).toBe(true)
    expect(entry.querySelector<SVGElement>('.dshu-glyph')?.hasAttribute('hidden')).toBe(false)
    unmount()
  })

  test('升级中：藏箭头、露环，环里写整数，状态 running', () => {
    document.body.innerHTML = '<div data-slot="sidebar.settings"><div class="footer-row"><div data-slot="settings.launcher"></div><span data-dshm-footer-group></span></div></div>'
    const unmount = mountEntry(document, { onOpen: () => {} })
    const entry = entryNodes()[0] as HTMLElement
    setEntryState(document, { hasUpdate: true, busy: true, progress: { percent: 42, done: false, success: false } })
    expect(entry.querySelector<SVGElement>('.dshu-ring')?.hasAttribute('hidden')).toBe(false)
    expect(entry.querySelector<SVGElement>('.dshu-glyph')?.hasAttribute('hidden')).toBe(true)
    expect(entry.querySelector('.dshu-ring-label')?.textContent).toBe('42')
    expect(entry.getAttribute('data-progress-state')).toBe('running')
    unmount()
  })

  test('成功绿环 ✓ / 失败红环 !，且完成后退回箭头', () => {
    document.body.innerHTML = '<div data-slot="sidebar.settings"><div class="footer-row"><div data-slot="settings.launcher"></div><span data-dshm-footer-group></span></div></div>'
    const unmount = mountEntry(document, { onOpen: () => {} })
    const entry = entryNodes()[0] as HTMLElement
    setEntryState(document, { hasUpdate: false, busy: false, progress: { percent: 100, done: true, success: true } })
    expect(entry.querySelector('.dshu-ring-label')?.textContent).toBe('✓')
    expect(entry.getAttribute('data-progress-state')).toBe('done')
    expect(entry.hidden).toBe(false)
    setEntryState(document, { hasUpdate: false, busy: false, progress: { percent: 100, done: true, success: false } })
    expect(entry.querySelector('.dshu-ring-label')?.textContent).toBe('!')
    expect(entry.getAttribute('data-progress-state')).toBe('failed')
    setEntryState(document, { hasUpdate: true, busy: false })
    expect(entry.querySelector<SVGElement>('.dshu-ring')?.hasAttribute('hidden')).toBe(true)
    expect(entry.hasAttribute('data-progress-state')).toBe(false)
    unmount()
  })
```

- [ ] **Step 2: 跑测试确认失败**

Run: npx vitest run test/inject.test.ts
Expected: FAIL —— 没有 .dshu-ring / .dshu-ring-label / data-progress-state。

- [ ] **Step 3: 实现**

- STYLE_TEXT 追加：
```ts
  '.dshu-glyph[hidden],.dshu-ring[hidden]{display:none}',
  '.dshu-ring{transform:rotate(-90deg)}',
  '.dshu-ring-track{stroke:var(--dsw-alias-border-l2,rgba(0,0,0,.15));fill:none}',
  '.dshu-ring-fill{stroke:var(--dsw-alias-state-business-primary,#4d6bfe);fill:none;stroke-linecap:round;transition:stroke-dashoffset .2s linear}',
  '.dshu-entry[data-progress-state="done"] .dshu-ring-fill{stroke:#2f9e44}',
  '.dshu-entry[data-progress-state="failed"] .dshu-ring-fill{stroke:var(--dsw-alias-state-error-primary,#e5484d)}',
  '.dshu-ring-label{fill:currentColor;font-size:8px;font-weight:600;dominant-baseline:central;text-anchor:middle}',
```
- createEntry：现有 glyph 的 svg 加 class="dshu-glyph"；再建环 svg（class="dshu-ring"、hidden、viewBox 0 0 24 24、20×20），内含 circle.dshu-ring-track（cx 12 cy 12 r 9.5 stroke-width 2.5）、circle.dshu-ring-fill（同参数，stroke-dasharray 与 stroke-dashoffset 初始都写 59.69）、text.dshu-ring-label（x 12 y 12），插到 dot 之前。
- paintEntry：可见性 = hasUpdate || busy || known === false || progress !== null；progress 为 null 时环 hidden、glyph 显示、清 data-progress / data-progress-state；否则环显示、glyph hidden，data-progress=1，data-progress-state = done ? (success ? 'done' : 'failed') : 'running'，label = done ? (success ? '✓' : '!') : (percent === null ? '' : String(percent))，fill 的 dashoffset = C * (1 - p/100)（C = 2π*9.5，percent null 时 offset = C）。

- [ ] **Step 4: 跑测试确认通过**

Run: npx vitest run test/inject.test.ts
Expected: 原 15 条 + 新 3 条全 PASS。

- [ ] **Step 5: 提交**

```bash
git add src/client/inject.ts test/inject.test.ts
git commit -m "feat(client): 入口图标三态（箭头 / 进度环 / 成功失败）"
```

---

### Task 4: 面板插件段接会话

**Files:**
- Modify: src/client/panel.ts（View、buildView、close、startBatch、新增 syncPluginSession / addEchoRow / restoreSession）
- Test: test/panel.test.ts（afterEach 加 resetSession(document)；新增 5 条）

**Interfaces:**
- Consumes: Task 1 的 sessionSnapshot / isSessionRunning / onSessionChange / startPluginSession / acknowledgeSession。
- Produces: View.subscription: (() => void) | null；function syncPluginSession(view: View): void；function addEchoRow(view: View, name: string): PluginRowView；function restoreSession(view: View): void

- [ ] **Step 1: 改脚手架 + 写失败用例**

afterEach 改成 closePanel(); resetSession(document); 然后才是原来的 vi.useRealTimers / unstubAllGlobals / 清 DOM（顺序固定：先关面板再清会话）。

新增 5 条（沿用既有 batchRoutes / serve / waitFor / textOf）：
1. 升级中点 × 关掉面板，剩下的包继续升 —— 两包，a 一直 running；点「全部升级」，等第一个 POST，closePanel()，再 push { state: 'succeeded' }，等第二个 POST 出现（callsTo(calls,'POST','/dsh-market/api/v1/updates').length === 2）。
2. 批量跑着重新打开面板：还在「升级中…」，本体入口也按住 —— 关掉后重开，button.textContent === '升级中…'、button.disabled 与 upgradeButton()?.disabled 都为 true、[data-name="a"] .dshu-bar 不 hidden。
3. 跑完后重开：已升级行、汇总、继续升级、重启入口都在 —— a 成功 b 失败；收尾后关掉重开；断言 a 行「已升级」、b 行含「磁盘写满」、.dshu-plugin-summary 含「1 个已升级」、按钮「继续升级」、.dshu-restart 不 hidden（routes['GET /dsh-restart/api/status'] 返回 200）。
4. 重开时市场列表已不含刚升好的包，仍留一行「已升级」 —— 收尾后把 summary 路由改成只列 b，重开后 [data-name="a"] 存在且「已升级」。
5. 市场摘要挂了，重开仍显示上一轮结果 —— summary 路由改 503，重开后 a 行「已升级」、汇总仍在。

- [ ] **Step 2: 跑测试确认失败**

Run: npx vitest run test/panel.test.ts -t 继续升
Expected: 第 1 条 FAIL —— 面板关闭后 cancelled: () => view.closed 让剩余包记 skipped，第二个 POST 不出现。

- [ ] **Step 3: 实现**

1. View 加 subscription: (() => void) | null，buildView 里初始化 null，返回前注册：
```ts
  view.subscription = onSessionChange(doc, () => {
    if (view.closed) return
    const wasBusy = view.batchBusy
    restoreSession(view)
    const snapshot = sessionSnapshot(doc)
    if (wasBusy && snapshot !== null && snapshot.kind === 'plugin' && !snapshot.running &&
        snapshot.summary !== null && snapshot.summary.succeeded.length > 0 && live(view, view.token)) {
      void offerRestart(view, view.token)
    }
  })
```
2. close(view) 加 view.subscription?.(); view.subscription = null。
3. createPluginRow 允许空版本（from 与 to 都为空串时版本文字留空、不挂 title）。
4. 新增：
```ts
function addEchoRow(view: View, name: string): PluginRowView {
  const row = createPluginRow(view, { name, from: '', to: '' })
  view.rows.set(name, row)
  view.pluginList.appendChild(row.root)
  return row
}

/** 插件会话快照 → 面板：跑着画进度，跑完还原结果、汇总与「继续升级」。 */
function syncPluginSession(view: View): void {
  const snapshot = sessionSnapshot(view.doc)
  if (snapshot === null || snapshot.kind !== 'plugin') return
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
5. startBatch 只负责发起：删掉逐行 pending 绘制、cancelled: () => view.closed、以及 await 之后的摘表/汇总/skipped/offerRestart；保留守卫与清场，然后 await startPluginSession({ names, fetch: fetchOf(view.doc), base: view.options.apiBase ?? '', pollIntervalMs, stalledWaitMs })；catch 里（面板还活着时）setBatchBusy(false) + paintSummary('升级中断：…')。
6. openPanel 的 Promise.all 之后调 restoreSession(view)，紧接着 acknowledgeSession(view.doc)：
```ts
function restoreSession(view: View): void {
  const snapshot = sessionSnapshot(view.doc)
  if (snapshot === null) return
  if (snapshot.kind === 'plugin') {
    syncPluginSession(view)
    if (!snapshot.running && snapshot.summary !== null && snapshot.summary.succeeded.length > 0 &&
        view.restartButton.hidden) {
      void offerRestart(view, view.token)
    }
    return
  }
  paintHostSession(view) // Task 5 提供：本任务先放空函数体 + TODO
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: npx vitest run test/panel.test.ts
Expected: 新增 5 条 PASS；既有「点继续升级的瞬间先清掉上一轮残留」等同步断言仍绿（pending 绘制发生在 startPluginSession 第一个 await 之前）。

- [ ] **Step 5: 提交**

```bash
git add src/client/panel.ts test/panel.test.ts
git commit -m "feat(client): 面板插件段改为订阅升级会话"
```

---

### Task 5: 面板本体段接会话

**Files:**
- Modify: src/client/panel.ts（runHostUpgrade、删除 consumeUpgrade、新增 paintHostSession、restoreSession 本体分支、offerRestart 加可选文案参数）
- Test: test/panel.test.ts（新增 3 条；既有本体用例保持不动）

**Interfaces:**
- Consumes: Task 2 的 startHostSession / HostOutcome。
- Produces: function paintHostSession(view: View): void；offerRestart(view, token, message?: string)

- [ ] **Step 1: 写失败用例**

```ts
describe('本体升级：关掉面板再打开', () => {
  test('升级中关掉面板，重开能看到已有的进度行、进度条接着走', async () => {
    let stream: ReturnType<typeof controlledStream> | null = null
    serve({
      ...fullRoutes(),
      'POST /dsh-upgrade/api/upgrade': () => { stream = controlledStream(); return stream.response },
      'GET /dsh-restart/api/status': () => jsonResponse({ code: 'NOT_FOUND' }, 404),
    })
    const live = (): ReturnType<typeof controlledStream> => {
      if (stream === null) throw new Error('还没发升级请求')
      return stream
    }
    await openPanel(document)
    upgradeButton()?.click()
    await waitFor(() => stream !== null)
    live().push('{"phase":"backup","message":"正在备份"}\n')
    await waitFor(() => textOf('.dshu-progress').includes('正在备份'))

    closePanel()
    live().push('{"phase":"install"}\n')
    await openPanel(document)
    await waitFor(() => textOf('.dshu-progress').includes('安装'))
    expect(textOf('.dshu-progress')).toContain('正在备份')

    live().push('{"phase":"done","done":true}\n')
    live().close()
    await waitFor(() => noticeText().includes('需手动重启'))
    expect(textOf('.dshu-progress')).toContain('已升级到 0.2.3-alpha.2')
    closePanel()
  })

  test('升级已成功但当时面板关着：重开提示已升级 + 可重启按钮', async () => {
    serve({
      ...fullRoutes(),
      'POST /dsh-upgrade/api/upgrade': () => streamResponse(['{"phase":"done","done":true}\n']),
      'GET /dsh-restart/api/status': () => jsonResponse({ ok: true, health: true, port: 3080 }),
    })
    await openPanel(document)
    upgradeButton()?.click()
    await waitFor(() => noticeText().includes('需手动重启') || document.querySelector('.dshu-restart')?.hasAttribute('hidden') === false)
    closePanel()

    await openPanel(document)
    await waitFor(() => document.querySelector<HTMLButtonElement>('.dshu-restart')?.hidden === false)
    expect(noticeText()).toContain('已升级到 0.2.3-alpha.2')
    expect(textOf('.dshu-progress')).toContain('已升级到 0.2.3-alpha.2')
    closePanel()
  })

  test('升级失败（流断）重开仍能看到红条原因', async () => {
    const stream = controlledStream()
    serve({
      ...fullRoutes(),
      'POST /dsh-upgrade/api/upgrade': () => stream.response,
      'GET /dsh-restart/api/status': () => jsonResponse({}, 404),
    })
    await openPanel(document)
    upgradeButton()?.click()
    await waitFor(() => stream !== null)
    stream.push('{"phase":"install"}\n')
    await waitFor(() => textOf('.dshu-progress').includes('安装'))
    stream.close()
    await waitFor(() => errorBar() !== null)
    closePanel()

    await openPanel(document)
    await waitFor(() => errorBar() !== null)
    expect(errorBar()?.textContent ?? '').toContain('没有正常结束')
    closePanel()
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: npx vitest run test/panel.test.ts -t 关掉面板再打开
Expected: FAIL（关掉后没人读流，重开看不到进度；失败态也不保存）。

- [ ] **Step 3: 实现**

1. 新增 paintHostSession(view)：读 sessionSnapshot；kind !== 'host' 直接返回。用 snapshot.lines 重建 .dshu-progress（textContent = '' 后逐行 appendChild(element(doc,'div','dshu-progress-line',line))，hidden = lines.length === 0）。阶段条：snapshot.running && percent !== null → hostBar.hidden=false、hostFill.style.width = percent + '%'；percent === null → data-indeterminate；否则 hideHostProgress(view)。若 snapshot.finished && !snapshot.success 且面板还没有红条，用 Task 2 的 reason 对应文案 showError（message 优先）。
2. runHostUpgrade：守卫/置忙/清场/disarmRestart/emitState 原样；把「await f(...) + consumeUpgrade」整段换成：
```ts
  const outcome = await startHostSession(view.doc, { target, fetch: f, base })
  finishHostBusy(view)
  if (!live(view, token)) return
  if (!outcome.ok) {
    if (outcome.reason === 'busy') setNotice(view, outcome.message)
    else if (outcome.reason === 'network') showError(view, '升级请求失败，请检查网络后重试')
    else if (outcome.reason === 'stream') showError(view, '升级进度读到一半断了，请刷新后确认结果')
    else if (outcome.reason === 'no-done') showError(view, outcome.message || '升级没有正常结束，请刷新后确认结果')
    else showError(view, outcome.message)
    return
  }
  await continueToRestart(view, token, target)
```
  删除 consumeUpgrade 与不再被引用的 readJsonBody（仅当无其它引用）。
3. restoreSession 的本体分支：
```ts
  paintHostSession(view)
  if (snapshot.finished && snapshot.success && snapshot.target !== '') {
    const message = '已升级到 ' + snapshot.target + '，可点「重启 DSH」让新版本生效'
    setNotice(view, message)
    void offerRestart(view, view.token, message)
  }
```
4. offerRestart 加可选第三参 message?: string：200 分支用 setNotice(view, message ?? '插件已升级，可点「重启 DSH」让改动生效')，其余分支不动。

- [ ] **Step 4: 跑测试确认通过**

Run: npx vitest run test/panel.test.ts
Expected: 新增 3 条 PASS；既有本体用例必须全绿（.dshu-progress 文本、17%/50%/100%、未知阶段 indeterminate、409 文案、重启链）。某条失败时先判断 DOM 输出是否与改前一致：一致则修实现；确属文案变化才改用例并在报告说明。

- [ ] **Step 5: 提交**

```bash
git add src/client/panel.ts test/panel.test.ts
git commit -m "feat(client): 本体升级进度接会话，重开可续"
```

---

### Task 6: 入口订阅会话（关掉面板也显示进度）

**Files:**
- Modify: src/client/index.ts
- Test: test/panel.test.ts（describe('apply 入口') 新增 2 条）

**Interfaces:**
- Consumes: Task 1/2 的 sessionSnapshot / onSessionChange，Task 3 的 EntryProgress。

- [ ] **Step 1: 写失败用例**

```ts
  test('升级中关掉面板，入口显示百分比；成功后变绿 ✓', async () => {
    document.body.innerHTML = '<div data-slot="sidebar.footer.action"></div>'
    const steps: Record<string, OperationStep[]> = { a: [{ state: 'running', percent: 10 }] }
    const routes = batchRoutes({ packages: ['a'], steps })
    routes['GET /dsh-upgrade/api/status'] = () => jsonResponse(SURVEY_UPDATE)
    serve(routes)

    const cleanups: Array<() => void> = []
    apply({ effect: (fn) => { const d = fn() as unknown; if (typeof d === 'function') cleanups.push(d as () => void) } })
    await waitFor(() => document.querySelector('[data-dshu-entry]') !== null)

    await openPanel(document, { pollIntervalMs: 10 })
    document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.click()
    await waitFor(() => document.querySelector('.dshu-entry')?.getAttribute('data-progress') === '1')
    closePanel()

    const entry = (): HTMLElement => document.querySelector<HTMLElement>('.dshu-entry') as HTMLElement
    expect(entry().getAttribute('data-progress-state')).toBe('running')
    expect(entry().querySelector('.dshu-ring-label')?.textContent).not.toBe('')

    steps['a']?.push({ state: 'succeeded' })
    await waitFor(() => entry().getAttribute('data-progress-state') === 'done')
    expect(entry().querySelector('.dshu-ring-label')?.textContent).toBe('✓')
    while (cleanups.length > 0) cleanups.pop()?.()
    resetSession(document)
  })

  test('打开面板确认后入口回到上箭头', async () => {
    document.body.innerHTML = '<div data-slot="sidebar.footer.action"></div>'
    const routes = batchRoutes({ packages: ['a'], steps: { a: [{ state: 'succeeded' }] } })
    routes['GET /dsh-upgrade/api/status'] = () => jsonResponse(SURVEY_UPDATE)
    serve(routes)
    const cleanups: Array<() => void> = []
    apply({ effect: (fn) => { const d = fn() as unknown; if (typeof d === 'function') cleanups.push(d as () => void) } })

    await openPanel(document, { pollIntervalMs: 10 })
    document.querySelector<HTMLButtonElement>('.dshu-upgrade-all')?.click()
    await waitFor(() => document.querySelector('.dshu-entry')?.getAttribute('data-progress-state') === 'done')
    closePanel()
    await openPanel(document, { pollIntervalMs: 10 })
    await waitFor(() => document.querySelector('.dshu-entry')?.getAttribute('data-progress') === null)
    closePanel()
    while (cleanups.length > 0) cleanups.pop()?.()
    resetSession(document)
  })
```

- [ ] **Step 2: 跑测试确认失败**

Run: npx vitest run test/panel.test.ts -t 入口显示百分比
Expected: FAIL —— index.ts 没订阅会话，入口永远没有 data-progress。

- [ ] **Step 3: 接线**

index.ts：
- import { setEntryState, mountFooterEntry, type EntryProgress, type EntryState } from './inject'、{ sessionSnapshot, onSessionChange } from './session'。
- apply 内维护 last: EntryState = { hasUpdate: false, busy: false, known: false, progress: null }，并加：
```ts
  const progressOf = (): EntryProgress | null => {
    const snapshot = sessionSnapshot(doc)
    if (snapshot === null) return null
    if (snapshot.running) return { percent: snapshot.percent, done: false, success: false }
    if (snapshot.finished && !snapshot.acknowledged) return { percent: 100, done: true, success: snapshot.success }
    return null
  }
  const paint = (patch: Partial<EntryState>): void => {
    last = { ...last, ...patch, progress: progressOf() }
    if (!disposed) setEntryState(doc, last)
  }
```
- onOpen 的 onState 改 paint(state)；refreshEntry 两处 setEntryState 改 paint({ ...state, busy: last.busy }) 与 paint({ hasUpdate: false, busy: false, known: false })。
- 加 const untrack = onSessionChange(doc, () => { paint({}); if (!sessionSnapshot(doc)?.running) refreshEntry() })，stop() 里 untrack()。

- [ ] **Step 4: 跑测试确认通过**

Run: npx vitest run test/panel.test.ts
Expected: 新增 2 条 PASS，全绿。

- [ ] **Step 5: 提交**

```bash
git add src/client/index.ts test/panel.test.ts
git commit -m "feat(client): 入口图标跟随升级会话显示进度环"
```

---

### Task 7: 文档与验收

**Files:**
- Modify: docs/architecture.md、docs/gotchas.md、check.sh

- [ ] **Step 1: 跑全量拿真实用例数**

Run: bash check.sh
Expected: 记下 Tests N passed（预计 330：308 + session 10 + ndjson 2 + inject 3 + panel 10）。同时确认 lib/index.js 与 lib/client.js 存在。

- [ ] **Step 2: 改文档**

docs/architecture.md：
- 模块表加 src/client/session.ts（唯一事实：本体 + 插件会话的 running/percent/finished/success/acknowledged/lines/items/summary；面板与入口只订阅；cancelled 恒 false）与 src/client/ndjson.ts（按行解析 NDJSON，本体升级与重启预检共用）。
- 数据流加「### 关掉面板之后」：两种升级都跑在会话里，入口订阅会话三态显示（空闲上箭头 / 升级中圆环 + 整数 / 成功绿环 ✓ / 失败红环 !，打开面板确认后回到箭头）；重开面板 restoreSession 按快照还原本体进度行/阶段条与插件逐行结果、汇总、「继续升级」、「重启 DSH」。
- 关键约束：替换旧「关闭面板只叫停队列」那条为 R59（会话按 Document 记账、cancelled 恒 false、整页刷新丢会话是接受的边界）；新增 R60（入口三态取自会话：running 显示 percent、finished 且未 acknowledged 显示绿/红完成环、acknowledged 后回箭头；data-progress-state 是唯一状态钩子）。
- panel.ts 那一行补一句「本体 NDJSON 读取已搬进 session」。

docs/gotchas.md 追加：
- 面板用例之间会串味：会话按 Document 记账、jsdom 一个文件共用一个 document，test/panel.test.ts 的 afterEach 必须 closePanel() 后 resetSession(document)。
- jsdom 不跑 CSS：环的绿/红只能断言 data-progress-state 与样式表文本，断言不到真实颜色。
- 本体百分比沿用 6 阶段顺序（17/33/50/67/83/100），别照直觉改成 10/30/60/90，会打破既有断言。

- [ ] **Step 3: 改 check.sh**

注释与两处下限 308 → 实测 N，注释写清构成。

- [ ] **Step 4: 全绿**

Run: bash check.sh
Expected: ✓ 全部通过、EXIT 0。

- [ ] **Step 5: 提交**

```bash
git add docs/architecture.md docs/gotchas.md check.sh
git commit -m "docs+check: 升级进度会话与入口进度环"
```
