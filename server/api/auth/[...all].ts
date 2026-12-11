import { handleAuthRequest } from '~/lib/auth'
import { getClientIp, withClientIpHeader } from '~/server/utils/client-ip'

export default defineEventHandler((event) => {
  // Better Auth keys its limiter and session IP on the first X-Forwarded-For entry, which a client
  // controls; hand it the trusted client IP instead.
  return handleAuthRequest(withClientIpHeader(toWebRequest(event), getClientIp(event)))
})
