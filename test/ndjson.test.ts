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
