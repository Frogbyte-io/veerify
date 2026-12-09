import { createServer, type Server } from 'node:http'

/**
 * A local stand-in for the Anthropic API (`ANTHROPIC_API_BASE_URL`, set on the server Playwright starts), so specs
 * that need a workspace AI key never reach a real provider. It accepts any key, answers `GET /v1/models` (key check)
 * and `POST /v1/messages` with `{ title }` as structured output, after `delayMs`. Requests are kept for assertions.
 */
const playwrightPort = Number(process.env.PLAYWRIGHT_PORT || 4173)

export const FAKE_LLM = {
  port: playwrightPort + 7,
  url: `http://127.0.0.1:${playwrightPort + 7}`,
} as const

export type FakeLlm = {
  server: Server
  requests: { path: string; body: any }[]
  answer: { title: string; delayMs: number }
  close: () => Promise<void>
}

export async function startFakeLlm(): Promise<FakeLlm> {
  const fake: Omit<FakeLlm, 'server' | 'close'> = { requests: [], answer: { title: 'Fake title', delayMs: 0 } }
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      const path = (req.url || '').split('?')[0] || ''
      let body: any = null
      try {
        body = raw ? JSON.parse(raw) : null
      } catch {
        body = raw
      }
      fake.requests.push({ path, body })
      const send = (status: number, data: unknown) => {
        if (res.destroyed) return
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(data))
      }
      if (req.method === 'GET' && path === '/v1/models') return send(200, { data: [{ id: 'fake-model' }] })
      if (req.method === 'POST' && path === '/v1/messages') {
        const { title, delayMs } = fake.answer
        setTimeout(
          () =>
            send(200, {
              model: 'fake-model',
              stop_reason: 'end_turn',
              content: [{ type: 'text', text: JSON.stringify({ title }) }],
              usage: { input_tokens: 12, output_tokens: 4 },
            }),
          delayMs
        )
        return
      }
      send(404, { error: { type: 'not_found', message: 'Unknown fake route' } })
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(FAKE_LLM.port, '127.0.0.1', () => resolve())
  })
  // The same object the server reads: a spec changing `answer` changes what the fake sends.
  return Object.assign(fake, {
    server,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }) as FakeLlm
}
