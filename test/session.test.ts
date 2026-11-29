// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import {
  acknowledgeSession, isSessionRunning, onSessionChange, resetSession, sessionSnapshot, startHostSession,
  startPluginSession,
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

  test('阶段推进：backup 40%、未知阶段 null、done 100% 且行里有「已升级到」', async () => {
    const doc = newDoc()
    const stream = controlled()
    const run = start(doc, stream.response)
    stream.push('{"phase":"fetching"}')
    await new Promise((r) => setTimeout(r, 0))
    expect(sessionSnapshot(doc)?.percent).toBeNull()
    stream.push('{"phase":"backup","message":"正在备份"}')
    await new Promise((r) => setTimeout(r, 0))
    expect(sessionSnapshot(doc)?.percent).toBe(40)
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
