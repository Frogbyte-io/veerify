import net, { isIP } from 'node:net'
import tls from 'node:tls'
import { and, eq, gte, inArray, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { conversation, conversationMessage } from '~/server/database/schema/support'
import type { StatusMonitorRow } from '~/server/database/schema/status'
import { isMonitorType, readMonitorConfig, type MonitorConfig } from './config'
import {
  down,
  evaluateCertificate,
  evaluateDomainRdap,
  evaluateHeartbeat,
  evaluateHttpResponse,
  heartbeatResumedAt,
  evaluateMailDelivery,
  evaluateStatuspage,
  statuspageJsonUrl,
  type CheckResult,
} from './evaluate'
import { appBaseUrl } from '~/server/services/discord/dispatch'
import { describeSocketError, MonitorTargetError, resolveTarget, safeHttpRequest, withTimeout } from './net'

/**
 * The longest any one check may take, DNS and redirects included. The runner waits for all checks of a tick
 * before recording them, so this bounds a tick well inside the monitor lease.
 */
export const CHECK_DEADLINE_MS = 45_000

/** Sockets a check opened; all are destroyed when the check ends or its deadline passes. */
type SocketSet = Set<{ destroy: () => void }>

async function withDeadline<T>(
  label: string,
  run: (sockets: SocketSet) => Promise<T>,
  { network = true }: { network?: boolean } = {}
): Promise<T> {
  const sockets: SocketSet = new Set()
  try {
    return await withTimeout(
      run(sockets),
      CHECK_DEADLINE_MS,
      () => new MonitorTargetError(`${label} did not finish within ${CHECK_DEADLINE_MS / 1000} s`, network)
    )
  } finally {
    for (const socket of sockets) socket.destroy()
    sockets.clear()
    // Work still running past the deadline (a DNS answer arriving late) must not open anything new.
    sockets.add = (socket) => {
      socket.destroy()
      return sockets
    }
  }
}

/** When this process started: a heartbeat last checked before it was checked by a process that has since stopped. */
const PROCESS_STARTED_AT = new Date()

function heartbeatTiming(monitor: StatusMonitorRow) {
  return {
    lastHeartbeatAt: monitor.lastHeartbeatAt,
    createdAt: monitor.createdAt,
    intervalSeconds: monitor.intervalSeconds,
    graceSeconds: readMonitorConfig('heartbeat', monitor.config).graceSeconds,
  }
}

/** The heartbeat's `heartbeat_resumed_at` after a check at `now` (see `heartbeatResumedAt`). */
export function heartbeatResumeTime(monitor: StatusMonitorRow, now: Date): Date | null {
  return heartbeatResumedAt({ ...monitor, ...heartbeatTiming(monitor) }, now, PROCESS_STARTED_AT)
}

/**
 * Runs one check for a monitor. Never throws: every failure becomes a `CheckResult` with `ok: false`.
 */
export async function runMonitorCheck(monitor: StatusMonitorRow, now = new Date()): Promise<CheckResult> {
  try {
    if (!isMonitorType(monitor.type)) return down(`Unknown monitor type "${monitor.type}"`, null)
    const label = 'The check'
    switch (monitor.type) {
      case 'http':
        return await withDeadline(label, (sockets) => checkHttp(readMonitorConfig('http', monitor.config), sockets))
      case 'provider_status':
        return await withDeadline(label, (sockets) =>
          checkProviderStatus(readMonitorConfig('provider_status', monitor.config), sockets)
        )
      case 'ssl':
        return await withDeadline(label, (sockets) =>
          checkCertificate(readMonitorConfig('ssl', monitor.config), now, sockets)
        )
      case 'smtp':
        return await withDeadline(label, (sockets) => checkSmtp(readMonitorConfig('smtp', monitor.config), sockets))
      case 'imap':
        return await withDeadline(label, (sockets) => checkImap(readMonitorConfig('imap', monitor.config), sockets))
      case 'domain':
        return await withDeadline(label, (sockets) =>
          checkDomain(readMonitorConfig('domain', monitor.config), now, sockets)
        )
      case 'heartbeat':
        return evaluateHeartbeat({ ...heartbeatTiming(monitor), resumedAt: heartbeatResumeTime(monitor, now) }, now)
      case 'mail_delivery':
        // A database timeout, not a network failure: the network guard must not discard it.
        return await withDeadline(
          label,
          () => checkMailDelivery(monitor.projectId, readMonitorConfig('mail_delivery', monitor.config), now),
          { network: false }
        )
    }
  } catch (error) {
    if (error instanceof MonitorTargetError) return down(error.message, null, { networkError: error.network })
    return down(error instanceof Error ? error.message : 'The check failed', null)
  }
}

async function checkHttp(config: MonitorConfig<'http'>, sockets: SocketSet): Promise<CheckResult> {
  const response = await safeHttpRequest(config.url, {
    sockets,
    method: config.method,
    timeoutMs: config.timeoutMs,
    maxBodyBytes: config.keyword && config.method === 'GET' ? 1024 * 1024 : 0,
  })
  return evaluateHttpResponse(response, config)
}

async function checkProviderStatus(config: MonitorConfig<'provider_status'>, sockets: SocketSet): Promise<CheckResult> {
  const response = await safeHttpRequest(statuspageJsonUrl(config.url), {
    sockets,
    timeoutMs: 10_000,
    maxBodyBytes: 256 * 1024,
    maxRedirects: 3,
    headers: { accept: 'application/json' },
  })
  if (response.statusCode !== 200) {
    return down(`The status page answered HTTP ${response.statusCode}`, response.latencyMs, {
      statusCode: response.statusCode,
    })
  }
  return evaluateStatuspage(response.body, config.failOn, response.latencyMs)
}

async function checkDomain(config: MonitorConfig<'domain'>, now: Date, sockets: SocketSet): Promise<CheckResult> {
  // rdap.org redirects to the registry's own RDAP server.
  const response = await safeHttpRequest(`https://rdap.org/domain/${encodeURIComponent(config.domain)}`, {
    sockets,
    timeoutMs: 15_000,
    maxBodyBytes: 512 * 1024,
    maxRedirects: 3,
    headers: { accept: 'application/rdap+json, application/json' },
  })
  if (response.statusCode === 404) {
    return down('The registry has no RDAP record for this domain', response.latencyMs, { statusCode: 404 })
  }
  if (response.statusCode !== 200) {
    return down(`The registry answered HTTP ${response.statusCode}`, response.latencyMs, {
      statusCode: response.statusCode,
      networkError: response.statusCode >= 500,
    })
  }
  return evaluateDomainRdap(response.body, config.warnDays, response.latencyMs, now)
}

/** A connected socket, plain or TLS, pinned to a checked address. */
async function connect(
  host: string,
  port: number,
  options: { tls: boolean; timeoutMs: number },
  sockets: SocketSet
): Promise<{ socket: net.Socket | tls.TLSSocket; latencyMs: number; started: number }> {
  const target = await resolveTarget(host)
  const label = `${target.hostname}:${port}`
  const started = performance.now()
  return await new Promise((resolve, reject) => {
    const onError = (error: unknown) => {
      socket.destroy()
      reject(describeSocketError(error, label))
    }
    const socket: net.Socket | tls.TLSSocket = options.tls
      ? tls.connect({
          host: target.address,
          port,
          servername: net.isIP(target.hostname) ? undefined : target.hostname,
          rejectUnauthorized: false,
        })
      : net.connect({ host: target.address, port })
    sockets.add(socket)
    const onTimeout = () => onError(new MonitorTargetError(`Timed out connecting to ${label}`, true))
    socket.setTimeout(options.timeoutMs)
    socket.once('timeout', onTimeout)
    socket.once('error', onError)
    socket.once(options.tls ? 'secureConnect' : 'connect', () => {
      socket.off('error', onError)
      socket.off('timeout', onTimeout)
      socket.setTimeout(0)
      resolve({ socket, latencyMs: Math.round(performance.now() - started), started })
    })
  })
}

async function checkCertificate(config: MonitorConfig<'ssl'>, now: Date, sockets: SocketSet): Promise<CheckResult> {
  const { socket, latencyMs } = await connect(config.host, config.port, { tls: true, timeoutMs: 10_000 }, sockets)
  try {
    const tlsSocket = socket as tls.TLSSocket
    const peer = tlsSocket.getPeerCertificate()
    const validTo = peer?.valid_to ? new Date(peer.valid_to) : null
    return evaluateCertificate(
      {
        validTo,
        authorized: tlsSocket.authorized,
        authorizationError: tlsSocket.authorizationError ? String(tlsSocket.authorizationError) : null,
      },
      config.warnDays,
      latencyMs,
      now
    )
  } finally {
    socket.destroy()
  }
}

/** Reads protocol lines from a socket; `next()` resolves with the next complete line. */
function lineReader(socket: net.Socket, timeoutMs: number, label: string) {
  let buffer = ''
  const lines: string[] = []
  let waiting: { resolve: (line: string) => void; reject: (error: Error) => void } | null = null
  let failure: Error | null = null

  const flush = () => {
    if (waiting && lines.length) {
      const w = waiting
      waiting = null
      w.resolve(lines.shift() as string)
    } else if (waiting && failure) {
      const w = waiting
      waiting = null
      w.reject(failure)
    }
  }
  const onData = (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    if (buffer.length > 64 * 1024) {
      failure = new MonitorTargetError(`${label} sent an oversized reply`, false)
      flush()
      return
    }
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      lines.push(buffer.slice(0, index).replace(/\r$/, ''))
      buffer = buffer.slice(index + 1)
    }
    flush()
  }
  const onEnd = () => {
    failure = failure ?? new MonitorTargetError(`${label} closed the connection`, true)
    flush()
  }
  const onError = (error: unknown) => {
    failure = describeSocketError(error, label)
    flush()
  }
  socket.on('data', onData)
  socket.on('end', onEnd)
  socket.on('close', onEnd)
  socket.on('error', onError)
  socket.setTimeout(timeoutMs, () => {
    failure = new MonitorTargetError(`${label} did not answer within ${Math.round(timeoutMs / 1000)} s`, true)
    flush()
  })

  return {
    next(): Promise<string> {
      return new Promise((resolve, reject) => {
        waiting = { resolve, reject }
        flush()
      })
    },
    /** SMTP multi-line reply: lines until one with a space after the code. */
    async reply(): Promise<{ code: number; lines: string[] }> {
      const collected: string[] = []
      for (;;) {
        const line = await this.next()
        collected.push(line)
        if (!/^\d{3}-/.test(line)) return { code: Number.parseInt(line.slice(0, 3), 10) || 0, lines: collected }
        if (collected.length > 100) throw new MonitorTargetError(`${label} sent too many reply lines`, false)
      }
    },
    detach() {
      socket.off('data', onData)
      socket.off('end', onEnd)
      socket.off('close', onEnd)
      socket.off('error', onError)
      socket.setTimeout(0)
    },
  }
}

function firstLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 120)
}

/**
 * The EHLO name: the app's own host when it is a real domain, else this connection's address literal
 * (RFC 5321 4.1.3), so servers that check the client identity accept it.
 */
function ehloIdentity(socket: net.Socket): string {
  try {
    const host = new URL(appBaseUrl()).hostname
    if (host.includes('.') && isIP(host) === 0 && !host.endsWith('.local') && host !== 'localhost') return host
  } catch {
    // Fall through to the address literal.
  }
  const address = socket.localAddress?.replace(/^::ffff:/, '') ?? ''
  if (isIP(address) === 4) return `[${address}]`
  if (isIP(address) === 6) return `[IPv6:${address}]`
  return 'localhost'
}

async function checkSmtp(config: MonitorConfig<'smtp'>, sockets: SocketSet): Promise<CheckResult> {
  const label = `${config.host}:${config.port}`
  const { socket, latencyMs } = await connect(
    config.host,
    config.port,
    { tls: config.security === 'tls', timeoutMs: config.timeoutMs },
    sockets
  )
  const reader = lineReader(socket, config.timeoutMs, label)
  try {
    const banner = await reader.reply()
    if (banner.code !== 220) {
      return down(`Unexpected greeting: ${firstLine(banner.lines.join(' '))}`, latencyMs)
    }
    if (config.security === 'starttls') {
      socket.write(`EHLO ${ehloIdentity(socket)}\r\n`)
      const ehlo = await reader.reply()
      if (ehlo.code !== 250) return down(`EHLO refused: ${firstLine(ehlo.lines.join(' '))}`, latencyMs)
      if (!ehlo.lines.some((line) => /^250[ -]STARTTLS\b/i.test(line))) {
        return down('The server does not offer STARTTLS', latencyMs)
      }
      socket.write('STARTTLS\r\n')
      const ready = await reader.reply()
      if (ready.code !== 220) return down(`STARTTLS refused: ${firstLine(ready.lines.join(' '))}`, latencyMs)
      reader.detach()
      const secured = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const upgraded = tls.connect({
          socket,
          servername: net.isIP(config.host) ? undefined : config.host,
          rejectUnauthorized: false,
        })
        sockets.add(upgraded)
        upgraded.once('close', () => reject(new MonitorTargetError(`${label} closed the connection`, true)))
        upgraded.setTimeout(config.timeoutMs, () =>
          upgraded.destroy(new MonitorTargetError(`TLS handshake with ${label} timed out`, true))
        )
        upgraded.once('secureConnect', () => resolve(upgraded))
        upgraded.on('error', (error) => reject(describeSocketError(error, label)))
      })
      try {
        if (!secured.authorized) {
          return down(
            `STARTTLS works, but the certificate is not trusted (${String(secured.authorizationError)})`,
            latencyMs
          )
        }
        secured.write('QUIT\r\n')
      } finally {
        secured.destroy()
      }
      return { ok: true, message: `Greeting and STARTTLS OK in ${latencyMs} ms`, latencyMs }
    }
    if (config.security === 'tls') {
      const tlsSocket = socket as tls.TLSSocket
      if (!tlsSocket.authorized) {
        return down(
          `Connected, but the certificate is not trusted (${String(tlsSocket.authorizationError)})`,
          latencyMs
        )
      }
    }
    socket.write('QUIT\r\n')
    return { ok: true, message: `Greeting OK in ${latencyMs} ms`, latencyMs }
  } finally {
    reader.detach()
    socket.destroy()
  }
}

async function checkImap(config: MonitorConfig<'imap'>, sockets: SocketSet): Promise<CheckResult> {
  const label = `${config.host}:${config.port}`
  const { socket, latencyMs } = await connect(
    config.host,
    config.port,
    { tls: config.security === 'tls', timeoutMs: config.timeoutMs },
    sockets
  )
  const reader = lineReader(socket, config.timeoutMs, label)
  try {
    const greeting = await reader.next()
    if (!/^\* (OK|PREAUTH)\b/i.test(greeting)) return down(`Unexpected greeting: ${firstLine(greeting)}`, latencyMs)
    if (config.security === 'tls' && !(socket as tls.TLSSocket).authorized) {
      return down(
        `Connected, but the certificate is not trusted (${String((socket as tls.TLSSocket).authorizationError)})`,
        latencyMs
      )
    }
    socket.write('a1 LOGOUT\r\n')
    return { ok: true, message: `Greeting OK in ${latencyMs} ms`, latencyMs }
  } finally {
    reader.detach()
    socket.destroy()
  }
}

async function checkMailDelivery(
  projectId: string,
  config: MonitorConfig<'mail_delivery'>,
  now: Date
): Promise<CheckResult> {
  const since = new Date(now.getTime() - config.windowMinutes * 60_000)
  // The database stops the query itself after 30 s. That does not cover waiting for a pool connection, so the
  // check's deadline may report a timeout while the transaction is still waiting.
  const [row] = await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '30s'`)
    return tx
      .select({
        finished: sql<number>`count(*) filter (where ${conversationMessage.deliveryStatus} in ('delivered', 'failed', 'bounced'))`,
        failed: sql<number>`count(*) filter (where ${conversationMessage.deliveryStatus} in ('failed', 'bounced'))`,
      })
      .from(conversationMessage)
      .innerJoin(conversation, eq(conversation.id, conversationMessage.conversationId))
      .where(
        and(
          eq(conversation.projectId, projectId),
          eq(conversationMessage.kind, 'outgoing'),
          inArray(conversationMessage.deliveryStatus, ['delivered', 'failed', 'bounced']),
          gte(conversationMessage.createdAt, since)
        )
      )
  })
  return evaluateMailDelivery({ finished: Number(row?.finished ?? 0), failed: Number(row?.failed ?? 0) }, config)
}
