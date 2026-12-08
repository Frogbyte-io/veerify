# Client IP and trusted proxies

Veerify keys rate limits, anonymous sessions and some abuse checks on the client IP. The helper is
`getClientIp` in `server/utils/client-ip.ts`; nothing else reads `X-Forwarded-For` directly.

## How the client IP is chosen

1. If the socket peer (the address that opened the TCP connection) is not a trusted proxy, the peer
   is the client IP. Forwarded headers are ignored.
2. If the peer is a trusted proxy, `X-Forwarded-For` is read right to left. Trusted hops are
   skipped and the first untrusted address is the client IP. Entries to the left of it came from
   the client and are ignored, so a client can't choose its own rate-limit bucket or fill someone
   else's.
3. If every hop is trusted, the leftmost one is used. A malformed entry ends the walk at the last
   address a trusted hop reported.

`X-Real-IP` and `Forwarded` aren't read. Coolify's Traefik and the bundled Caddy both set
`X-Forwarded-For`.

In-process requests (`$fetch('/api/...')` inside Nitro, such as the `/mcp` bridge) have no network
peer. They're treated as a trusted hop, so the caller IP that `/mcp` forwards is kept.

## Configuration

`TRUSTED_PROXIES` takes a comma-separated list of IPs and CIDRs, IPv4 or IPv6. IPv4-mapped IPv6
(`::ffff:10.0.0.1`) is matched as IPv4. Invalid entries are logged and skipped.

| Value          | Meaning                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------- |
| unset or empty | The default below                                                                            |
| a list         | Trust exactly these addresses, for example `10.0.1.5,10.0.1.7` for Traefik and `cloudflared` |
| `none`         | Trust no network proxy; always use the socket peer (in-process requests still keep theirs)   |

The default is loopback and the private ranges: `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`,
`192.168.0.0/16`, `::1/128`, `fc00::/7` and `fe80::/10`.

## Why that default

- **Coolify:** Traefik runs as a container on the same Docker network as the app, so it connects
  from a private address (usually `10.0.x.x` on the `coolify` network). The default trusts it
  without per-server setup.
- **Self-hosted `docker-compose.yml`:** Caddy reaches `app:3000` over the compose network
  (`172.16.0.0/12`). The app port isn't published to the host.
- **Local dev and Playwright:** requests come from `127.0.0.1`/`::1` without a proxy, so limits are
  keyed on the loopback address. Tests that set `X-Forwarded-For` from loopback still get separate
  buckets.

**Risk:** anything that can reach the app port directly from a private address can set
`X-Forwarded-For` to any value. That covers other containers on the same Docker network, hosts on
the same LAN or VPC, and Docker's userland proxy when the app port is published with `-p` (the
connection then appears to come from the bridge gateway, for example `172.17.0.1`). Public clients
connect from public addresses, which are never trusted, so they can't spoof.

## Production on Coolify

Coolify's default destination is one Docker network (`coolify`) shared by every resource on the
server. With the default, any other container on it can choose its own rate-limit bucket or fill
someone else's. Do one of these:

- **Pin the proxies:** set `TRUSTED_PROXIES` to the addresses of Traefik (`coolify-proxy`) and, if
  it runs as a container, `cloudflared` on that network. Find them with
  `docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' coolify-proxy`.
  Docker assigns these addresses dynamically, so they change when the containers are recreated
  and a released address can go to another container. If Traefik moves, every visitor is keyed on
  its new address and shares one bucket (429s). If another container then gets the old address, it
  is trusted and can spoof `X-Forwarded-For` again. Re-check, and update `TRUSTED_PROXIES`, after
  every proxy restart or upgrade, or give the proxies fixed addresses (`ipv4_address`) on a network
  with a reserved range.
- **Give Veerify its own destination network (recommended)**, shared only with the proxy, and keep
  the default. This doesn't depend on addresses staying put.

The default is fine on a server that runs only Veerify and its own services.

## Cloudflare and other proxies in front of Traefik

Customer domains reach Traefik through the Cloudflare Tunnel (`cloudflared`). Cloudflare appends
the visitor IP to `X-Forwarded-For`, and `cloudflared` connects from a private or loopback address,
so the default ranges cover it. Traefik must keep that header: it drops incoming `X-Forwarded-*`
from sources outside its `entryPoints.<name>.forwardedHeaders.trustedIPs`. If it drops them, every
customer-domain request is keyed on the `cloudflared` address and shares one bucket. In that case,
add `cloudflared`'s address to Traefik's `forwardedHeaders.trustedIPs` in Coolify's proxy
configuration.

If a public proxy connects to the app or to Traefik directly (Cloudflare's orange cloud pointing at
a public origin, or a CDN), add its published ranges to `TRUSTED_PROXIES` and to Traefik's
`trustedIPs`. Otherwise every visitor is keyed on the proxy's edge IP.

## Checking a deployment

Vote on a public board post while signed out, from a fresh browser profile (or after deleting the
`veerify_anon_session` cookie) with an extension that adds a forged
`X-Forwarded-For: 203.0.113.250` header, or from `curl` without a cookie. An existing anonymous
session is reused and creates no row. Then look at the newest row in `anonymous_session`:

```sql
select ip_address, created_at from anonymous_session order by created_at desc limit 1;
```

`ip_address` should be your real public IP. If it's `203.0.113.250`, something untrusted is being
trusted. If it's a `10.x`/`172.x` address, a proxy hop is missing from `TRUSTED_PROXIES` or Traefik
is dropping the header.
