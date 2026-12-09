/**
 * Client IP resolution behind trusted reverse proxies.
 *
 * The client IP is the socket peer address unless the peer is a trusted proxy. Only then are
 * forwarded headers read: `X-Forwarded-For` is walked right to left, skipping trusted hops, and the
 * first untrusted address is the client. Entries to the left of it are whatever the client sent and
 * are ignored, so a client cannot pick its own rate-limit bucket or exhaust someone else's.
 *
 * Trusted proxies come from `TRUSTED_PROXIES` (comma-separated IPs or CIDRs, IPv4 or IPv6).
 * Unset or empty uses `DEFAULT_TRUSTED_PROXIES` (loopback and private ranges, where Coolify's
 * Traefik and the self-hosted Caddy connect from); `none` trusts no proxy. See
 * `docs/deployment-client-ip.md`.
 */

import { BlockList, isIP } from 'node:net'
import type { H3Event } from 'h3'
import { createLogger } from './logger'

const logger = createLogger('client-ip')

/** Loopback, RFC 1918, IPv6 unique-local and link-local ranges. */
export const DEFAULT_TRUSTED_PROXIES = [
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
] as const

export type TrustedProxyMatcher = (ip: string) => boolean

/**
 * Canonicalizes a bare IP so equivalent spellings share one rate-limit key: IPv6 is compressed and
 * lower-cased, and IPv4-mapped IPv6 (`::ffff:1.2.3.4`, `::ffff:102:304`) becomes dotted IPv4.
 *
 * @returns The canonical IP, or null when the value is not a bare IP address
 */
export function canonicalIp(value: string): string | null {
  const family = isIP(value)
  if (family === 4) return value
  if (family !== 6 || value.includes('%')) return null

  let ip: string
  try {
    ip = new URL(`http://[${value}]/`).hostname.slice(1, -1)
  } catch {
    return null
  }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip)
  if (!mapped) return ip
  const high = Number.parseInt(mapped[1]!, 16)
  const low = Number.parseInt(mapped[2]!, 16)
  return [high >> 8, high & 255, low >> 8, low & 255].join('.')
}

function isPort(value: string | undefined): boolean {
  return value === undefined || (/^\d{1,5}$/.test(value) && Number(value) <= 65535)
}

/**
 * Normalizes an address as it appears in a socket or `X-Forwarded-For` entry: trims, drops
 * brackets, a `:port` and an IPv6 zone id, then canonicalizes (see `canonicalIp`).
 *
 * @returns The canonical IP, or null when the value is not an IP address
 */
export function normalizeIp(value: string): string | null {
  let ip = value.trim()
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(ip)
  const ipv4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d+)$/.exec(ip)
  if (bracketed) {
    if (!isPort(bracketed[2])) return null
    ip = bracketed[1]!
  } else if (ipv4WithPort) {
    if (!isPort(ipv4WithPort[2])) return null
    ip = ipv4WithPort[1]!
  }

  // Zone ids only exist on IPv6 (`fe80::1%eth0`).
  const zone = ip.indexOf('%')
  if (zone !== -1) {
    ip = ip.slice(0, zone)
    if (isIP(ip) !== 6) return null
  }
  return canonicalIp(ip)
}

/**
 * Builds a matcher for a comma-separated list of IPs and CIDRs. `none` yields a matcher that
 * trusts nothing. Entries must be bare addresses with an optional prefix (no ports, brackets or
 * zone ids); invalid ones are logged and skipped, since trusting less never trusts a spoofer.
 */
export function createTrustedProxyMatcher(list: string): TrustedProxyMatcher {
  const blockList = new BlockList()
  const entries = list
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)

  if (entries.length === 1 && entries[0]!.toLowerCase() === 'none') return () => false

  for (const entry of entries) {
    const [rawAddress, rawPrefix, ...rest] = entry.split('/')
    const address = rawAddress ? canonicalIp(rawAddress) : null
    const family = address ? isIP(address) : 0
    // An IPv4-mapped CIDR (`::ffff:10.0.0.0/104`) becomes its IPv4 equivalent.
    const mappedOffset = family === 4 && isIP(rawAddress!) === 6 ? 96 : 0
    const maxPrefix = family === 4 ? 32 : 128
    const prefix = rawPrefix === undefined ? maxPrefix : Number(rawPrefix) - mappedOffset

    if (
      !address ||
      rest.length > 0 ||
      (rawPrefix !== undefined && !/^\d{1,3}$/.test(rawPrefix)) ||
      !(prefix >= 0 && prefix <= maxPrefix)
    ) {
      logger.warn(`Ignoring invalid TRUSTED_PROXIES entry: ${entry}`)
      continue
    }
    blockList.addSubnet(address, prefix, family === 4 ? 'ipv4' : 'ipv6')
  }

  return (ip) => {
    const family = isIP(ip)
    return family !== 0 && blockList.check(ip, family === 4 ? 'ipv4' : 'ipv6')
  }
}

export interface ClientIpInput {
  /**
   * The socket peer address. `''` marks an in-process request (Nitro's `$fetch` and h3's web
   * handler use a mock socket with an empty address); it has no network peer and is treated as a
   * trusted hop. `undefined` means the address is unknown (for example a closed socket).
   */
  peer: string | undefined
  /** The raw `X-Forwarded-For` header value(s). */
  forwardedFor: string | string[] | undefined
  isTrusted: TrustedProxyMatcher
}

/**
 * Resolves the client IP from the socket peer and `X-Forwarded-For` (see the module comment).
 *
 * @returns The client IP, or undefined when none is known
 */
export function resolveClientIp({ peer, forwardedFor, isTrusted }: ClientIpInput): string | undefined {
  if (peer === undefined) return undefined

  const inProcess = peer === ''
  const peerIp = inProcess ? null : normalizeIp(peer)
  if (!inProcess && (!peerIp || !isTrusted(peerIp))) return peerIp ?? undefined

  // An absent or blank header is no chain; an empty slot inside one is a malformed hop.
  const header = Array.isArray(forwardedFor) ? forwardedFor.join(',') : (forwardedFor ?? '')
  const hops = header.trim() === '' ? [] : header.split(',')

  // The closest address so far that a trusted party vouched for.
  let candidate = peerIp ?? undefined
  for (let index = hops.length - 1; index >= 0; index--) {
    const hop = normalizeIp(hops[index]!)
    // A malformed entry ends the trusted chain; keep the last address that was reported reliably.
    if (!hop) return candidate
    candidate = hop
    if (!isTrusted(hop)) return hop
  }
  // Every hop was a trusted proxy: the leftmost one is as far as the chain goes.
  return candidate
}

let cachedMatcher: { list: string; matcher: TrustedProxyMatcher } | null = null

function trustedProxyMatcher(): TrustedProxyMatcher {
  const configured = (process.env.TRUSTED_PROXIES ?? '').trim()
  const list = configured || DEFAULT_TRUSTED_PROXIES.join(',')
  if (cachedMatcher?.list !== list) cachedMatcher = { list, matcher: createTrustedProxyMatcher(list) }
  return cachedMatcher.matcher
}

/**
 * The original client IP for this request, honouring `TRUSTED_PROXIES`. Used for rate limiting,
 * anonymous sessions and abuse checks, and by `/mcp` to forward the caller's IP on in-process API
 * calls.
 *
 * @param event - H3 event
 * @returns The client IP, or undefined when none is known
 */
export function getClientIp(event: H3Event): string | undefined {
  const req = event.node.req
  return resolveClientIp({
    peer: req.socket?.remoteAddress,
    forwardedFor: req.headers['x-forwarded-for'],
    isTrusted: trustedProxyMatcher(),
  })
}

/**
 * Returns `request` with `X-Forwarded-For` replaced by the resolved client IP (or removed when it
 * is unknown). For libraries that read the first `X-Forwarded-For` entry themselves, such as
 * Better Auth's rate limiter and session IP, so they key on the same trusted address.
 */
export function withClientIpHeader(request: Request, ip: string | undefined): Request {
  const headers = new Headers(request.headers)
  if (ip) headers.set('x-forwarded-for', ip)
  else headers.delete('x-forwarded-for')
  return new Request(request, { headers, duplex: 'half' } as RequestInit)
}
