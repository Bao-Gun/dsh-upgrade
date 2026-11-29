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
