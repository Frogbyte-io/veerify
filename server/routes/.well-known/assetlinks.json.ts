// Android App Links: says which builds of the app may open this server's links (docs/plans/2026-12-25-android-app.md).
import { androidAssetLinks } from '~/server/utils/android-app-links'

export default defineEventHandler((event) => {
  const links = androidAssetLinks(process.env.ANDROID_APP_LINKS)
  if (!links.length) throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  setResponseHeader(event, 'Cache-Control', 'public, max-age=300')
  return links
})
