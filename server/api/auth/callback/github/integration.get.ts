/**
 * The old per-project GitHub integration's OAuth return, retired in Stage 07C2: the old integration is read-only until
 * 07D removes it, so a return (from a flow started before the change) saves nothing and goes back to Feedback settings
 * → GitHub, where the GitHub App is set up instead.
 */
export default defineEventHandler((event) => {
  deleteCookie(event, 'veerify_github_oauth_state', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  })
  return sendRedirect(event, '/feedback/settings?tab=github')
})
