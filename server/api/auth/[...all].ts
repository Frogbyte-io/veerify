import { auth } from '~/lib/auth' // import your auth config
import { getClientIp, withClientIpHeader } from '~/server/utils/client-ip'

export default defineEventHandler((event) => {
  // Better Auth keys its limiter and session IP on the first X-Forwarded-For entry, which a client
  // controls; hand it the trusted client IP instead.
  return auth.handler(withClientIpHeader(toWebRequest(event), getClientIp(event)))
})
