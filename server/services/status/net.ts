import net, { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isPrivateWebhookAddress } from '~/server/utils/webhook-url'

/**
 * Outbound connections for monitors. A monitor target is user input, so every connection resolves the host
 * once, refuses private and local addresses (unless `STATUS_MONITOR_ALLOW_PRIVATE=true`, for self-hosters
 * watching their own network) and pins the socket to the checked address, so DNS rebinding cannot swap it.
 */

export class MonitorTargetError extends Error {
  /** A network failure (DNS, refused, timeout, reset) rather than a wrong answer or a refused target. */
  readonly network: boolean
  constructor(message: string, network: boolean) {
    super(message)
    this.name = 'MonitorTargetError'
    this.network = network
  }
}

export function privateTargetsAllowed(): boolean {
  return (process.env.STATUS_MONITOR_ALLOW_PRIVATE || '').trim().toLowerCase() === 'true'
}

export interface ResolvedTarget {
  hostname: string
  address: string
  family: 4 | 6
}

function stripBrackets(host: string): string {
  return host.replace(/^\[|\]$/g, '')
}

const DNS_TIMEOUT_MS = 5_000

/** Rejects when `promise` has not settled within `ms`. */
export function withTimeout<T>(promise: Promise<T>, ms: number, error?: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(error ? error() : new Error(`Timed out after ${ms} ms`)), ms)
  })
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer))
}

/** DNS lookup plus the private address check. Throws `MonitorTargetError`. */
export async function resolveTarget(host: string, allowPrivate = privateTargetsAllowed()): Promise<ResolvedTarget> {
  const hostname = stripBrackets(host.trim().toLowerCase())
  const literal = isIP(hostname)
  let address = hostname
  let family = literal as 0 | 4 | 6
  if (!literal) {
    let addresses: { address: string; family: number }[]
    try {
      addresses = await withTimeout(lookup(hostname, { all: true, verbatim: true }), DNS_TIMEOUT_MS)
    } catch {
      throw new MonitorTargetError(`Could not resolve ${hostname}`, true)
    }
    if (addresses.length === 0) throw new MonitorTargetError(`Could not resolve ${hostname}`, true)
    if (!allowPrivate && addresses.some((entry) => isPrivateWebhookAddress(entry.address))) {
      throw new MonitorTargetError(
        `${hostname} resolves to a private or local address, which monitors cannot reach`,
        false
      )
    }
    address = addresses[0].address
    family = addresses[0].family === 6 ? 6 : 4
  } else if (!allowPrivate && isPrivateWebhookAddress(hostname)) {
    throw new MonitorTargetError(`${hostname} is a private or local address, which monitors cannot reach`, false)
  }
  return { hostname, address, family: family === 6 ? 6 : 4 }
}

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
])

/** Turns a socket error into a short sentence and whether it is a network failure. */
export function describeSocketError(error: unknown, target: string): MonitorTargetError {
  if (error instanceof MonitorTargetError) return error
  const code = (error as { code?: string } | null)?.code
  switch (code) {
    case 'ECONNREFUSED':
      return new MonitorTargetError(`Connection refused by ${target}`, true)
    case 'ECONNRESET':
    case 'EPIPE':
      return new MonitorTargetError(`Connection to ${target} was reset`, true)
    case 'ETIMEDOUT':
      return new MonitorTargetError(`Timed out connecting to ${target}`, true)
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return new MonitorTargetError(`${target} is unreachable`, true)
  }
  const message = error instanceof Error ? error.message : String(error)
  return new MonitorTargetError(
    message || `Could not connect to ${target}`,
    Boolean(code && NETWORK_ERROR_CODES.has(code))
  )
}

export interface SafeHttpResponse {
  statusCode: number
  headers: http.IncomingHttpHeaders
  /** Body up to `maxBodyBytes` (empty when 0). */
  body: string
  /** Milliseconds until the response headers arrived. */
  latencyMs: number
  /** The URL that produced this response, after any redirects. */
  url: string
}

export interface SafeHttpOptions {
  method?: 'GET' | 'HEAD' | 'POST'
  /** Request body (POST only). */
  body?: string
  /** Overrides `STATUS_MONITOR_ALLOW_PRIVATE` for callers with their own switch (e.g. agent webhooks). */
  allowPrivate?: boolean
  /**
   * An address the caller already resolved and checked with `resolveTarget` (for the first hop): the request connects
   * to it without a new lookup, so the caller can authorize after DNS and start the request right away.
   */
  target?: ResolvedTarget
  timeoutMs?: number
  maxBodyBytes?: number
  maxRedirects?: number
  headers?: Record<string, string>
  /** Every request is added here, so a caller's deadline can destroy it. */
  sockets?: Set<{ destroy: () => void }>
}

/**
 * A `lookup` that always answers with the checked address. Node asks for a list (`all: true`) when it races
 * IPv4 and IPv6 (autoSelectFamily), and for a single address otherwise; both forms are answered.
 */
function pinnedLookup(target: ResolvedTarget) {
  return (_host: string, options: { all?: boolean } | number | undefined, callback: (...args: unknown[]) => void) => {
    if (typeof options === 'object' && options?.all) {
      callback(null, [{ address: target.address, family: target.family }])
    } else {
      callback(null, target.address, target.family)
    }
  }
}

const USER_AGENT = 'VeerifyStatus/1.0 (+https://veerify.com)'

async function requestOnce(
  url: URL,
  options: Required<Omit<SafeHttpOptions, 'maxRedirects' | 'sockets' | 'body' | 'allowPrivate' | 'target'>> &
    Pick<SafeHttpOptions, 'sockets' | 'body' | 'allowPrivate' | 'target'>
): Promise<SafeHttpResponse> {
  const target =
    options.target && options.target.hostname === url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
      ? options.target
      : await resolveTarget(url.hostname, options.allowPrivate ?? privateTargetsAllowed())
  const transport = url.protocol === 'https:' ? https : http
  const started = performance.now()
  return await new Promise<SafeHttpResponse>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      fn()
    }
    const fail = (error: unknown) => finish(() => reject(describeSocketError(error, url.host)))
    const request = transport.request(
      {
        protocol: url.protocol,
        hostname: target.hostname,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: options.method,
        headers: { 'user-agent': USER_AGENT, accept: '*/*', ...options.headers },
        servername: isIP(target.hostname) ? undefined : target.hostname,
        lookup: pinnedLookup(target) as unknown as http.RequestOptions['lookup'],
        agent: false,
      },
      (response) => {
        const latencyMs = Math.round(performance.now() - started)
        const chunks: Buffer[] = []
        let size = 0
        const done = () =>
          finish(() =>
            resolve({
              statusCode: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(chunks).toString('utf8'),
              latencyMs,
              url: url.toString(),
            })
          )
        if (options.maxBodyBytes <= 0 || options.method === 'HEAD') {
          response.resume()
          done()
          request.destroy()
          return
        }
        response.on('data', (chunk: Buffer) => {
          if (size >= options.maxBodyBytes) return
          const room = options.maxBodyBytes - size
          chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk)
          size += Math.min(chunk.length, room)
          if (size >= options.maxBodyBytes) {
            done()
            request.destroy()
          }
        })
        response.on('end', done)
        response.on('error', fail)
        response.on('close', () => fail(new MonitorTargetError(`${url.host} closed the connection`, true)))
      }
    )
    options.sockets?.add(request)
    // One deadline for connect, headers and body: a server that trickles bytes cannot hold the check open.
    const deadline = setTimeout(
      () =>
        request.destroy(
          new MonitorTargetError(
            `No complete response from ${url.host} within ${Math.round(options.timeoutMs / 1000)} s`,
            true
          )
        ),
      options.timeoutMs
    )
    request.on('error', fail)
    request.on('close', () => fail(new MonitorTargetError(`${url.host} closed the connection`, true)))
    request.end(options.body)
  })
}

/** An HTTP(S) request to a monitor target. Throws `MonitorTargetError`. */
export async function safeHttpRequest(rawUrl: string, options: SafeHttpOptions = {}): Promise<SafeHttpResponse> {
  const settings = {
    method: options.method ?? 'GET',
    timeoutMs: options.timeoutMs ?? 10_000,
    maxBodyBytes: options.maxBodyBytes ?? 0,
    headers: options.headers ?? {},
    sockets: options.sockets,
    body: options.method === 'POST' ? options.body : undefined,
    allowPrivate: options.allowPrivate,
    target: options.target,
  }
  let url = new URL(rawUrl)
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new MonitorTargetError('Only http:// and https:// addresses can be checked', false)
    }
    const response = await requestOnce(url, settings)
    const location = response.headers.location
    if (hop >= (options.maxRedirects ?? 0) || response.statusCode < 300 || response.statusCode >= 400 || !location) {
      return response
    }
    url = new URL(location, url)
  }
}

/** Well-known anycast addresses: when none of them answers either, the problem is this server's own network. */
const DEFAULT_CANARIES = '1.1.1.1:443,8.8.8.8:443'

/**
 * `STATUS_NETWORK_CANARIES`: comma-separated `host:port` targets, or `off` to never discard failures. An install
 * whose egress blocks the defaults sets reachable targets (or `off`), else real outages could be discarded.
 */
export function canaryTargets(raw = process.env.STATUS_NETWORK_CANARIES): Array<{ host: string; port: number }> {
  const value = (raw ?? '').trim() || DEFAULT_CANARIES
  if (value.toLowerCase() === 'off') return []
  return value
    .split(',')
    .map((entry) => entry.trim())
    .map((entry) => {
      const at = entry.lastIndexOf(':')
      const host = at > 0 ? entry.slice(0, at).replace(/^\[|\]$/g, '') : ''
      const port = Number(entry.slice(at + 1))
      return { host, port }
    })
    .filter((t) => t.host && Number.isInteger(t.port) && t.port > 0 && t.port <= 65535)
}

function tcpReachable(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    const done = (ok: boolean) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/**
 * Independent evidence for the runner's network guard: many targets failing together can also be one shared
 * upstream outage, which must still alert. Only when the canaries are unreachable too is the network blamed.
 */
export async function localNetworkLooksDown(timeoutMs = 5_000): Promise<boolean> {
  const targets = canaryTargets()
  // No canaries: never blame the local network (failures always count).
  if (targets.length === 0) return false
  const results = await Promise.all(targets.map((t) => tcpReachable(t.host, t.port, timeoutMs)))
  return results.every((ok) => !ok)
}
