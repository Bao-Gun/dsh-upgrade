/**
 * 逐行读 NDJSON。
 *
 * 从 panel.ts 搬出来共用：本体升级的 POST /dsh-upgrade/api/upgrade 与
 * dsh-restart 的预检都吃同一种流。真浏览器里 response.body 一定有 getReader；
 * jsdom 的假响应没有 body，退回 text() 再按换行拆——否则进度一条都读不到。
 */

type StreamReader = {
  read(): Promise<{ done: boolean, value?: Uint8Array }>
}

type StreamBody = {
  getReader(): StreamReader
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function drainLines(buffer: string, onLine: (line: string) => void): string {
  let rest = buffer
  for (;;) {
    const index = rest.indexOf('\n')
    if (index < 0) return rest
    const line = rest.slice(0, index).trim()
    rest = rest.slice(index + 1)
    if (line !== '') onLine(line)
  }
}

function emitLine(line: string, sink: (event: Record<string, unknown>) => void): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return
  }
  if (isRecord(parsed)) sink(parsed)
}

/**
 * 逐行读 NDJSON。真浏览器里 response.body 一定有 getReader；jsdom 的假响应
 * 没有 body，退回 text() 再按换行拆——否则进度一条都读不到。
 */
export async function readNdjson(response: Response, sink: (event: Record<string, unknown>) => void): Promise<void> {
  const stream: unknown = response.body
  const readerHost =
    stream !== null && typeof stream === 'object' && 'getReader' in stream
      ? (stream as StreamBody)
      : null
  if (readerHost !== null && typeof readerHost.getReader === 'function') {
    const reader = readerHost.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const chunk = await reader.read()
      if (chunk.value !== undefined) buffer += decoder.decode(chunk.value, { stream: true })
      buffer = drainLines(buffer, (line) => {
        emitLine(line, sink)
      })
      if (chunk.done === true) break
    }
    buffer += decoder.decode()
    const tail = buffer.trim()
    if (tail !== '') emitLine(tail, sink)
    return
  }

  const text = await response.text()
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed !== '') emitLine(trimmed, sink)
  }
}
