import type { MarketingReport } from '~/server/services/marketing/reports/content'

/** Escape user-controlled strings before embedding them in HTML email bodies. */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;')
}

interface CsatSurveyTemplateOptions {
  question: string
  followUpQuestion?: string | null
  contactName?: string | null
  ratingLinks: Array<{ label: string; url: string }>
}

export function getCsatSurveyTemplate({
  question,
  followUpQuestion,
  contactName,
  ratingLinks,
}: CsatSurveyTemplateOptions) {
  const greeting = contactName ? `Hi ${contactName},` : 'Hi,'
  const safeGreeting = escapeHtml(greeting)
  const safeQuestion = escapeHtml(question)
  const safeFollowUpQuestion = followUpQuestion ? escapeHtml(followUpQuestion) : ''
  const htmlLinks = ratingLinks
    .map(
      ({ label, url }) =>
        `<a href="${escapeHtml(url)}" style="display:inline-block;margin:4px;padding:10px 14px;border:1px solid #d0d7de;border-radius:6px;color:#17202a;text-decoration:none">${escapeHtml(label)}</a>`
    )
    .join('')
  const textLinks = ratingLinks.map(({ label, url }) => `${label}: ${url}`).join('\n')

  return {
    subject: 'How did we do?',
    html: `<p>${safeGreeting}</p><p>${safeQuestion}</p><p>${htmlLinks}</p>${
      safeFollowUpQuestion ? `<p>${safeFollowUpQuestion}</p>` : ''
    }<p>Thanks for helping us improve.</p>`,
    text: `${greeting}\n\n${question}\n\n${textLinks}\n\n${followUpQuestion ?? ''}\nThanks for helping us improve.`,
  }
}

interface FeedbackConfirmationOptions {
  authorName: string
  feedbackTitle: string
  projectName: string
  editUrl: string
}

export function getFeedbackConfirmationTemplate({
  authorName,
  feedbackTitle,
  projectName,
  editUrl,
}: FeedbackConfirmationOptions) {
  const subject = `Your feedback for ${projectName} has been received`

  const safeAuthorName = escapeHtml(authorName)
  const safeFeedbackTitle = escapeHtml(feedbackTitle)
  const safeProjectName = escapeHtml(projectName)
  const safeEditUrl = escapeHtml(editUrl)

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h1 style="color: #333;">Feedback Received</h1>
      <p>Hi ${safeAuthorName},</p>
      <p>Thank you for submitting feedback to <strong>${safeProjectName}</strong>. We've received your submission:</p>
      <div style="background: #f5f5f5; border-left: 4px solid #007bff; padding: 12px 16px; margin: 20px 0; border-radius: 0 4px 4px 0;">
        <p style="margin: 0; font-weight: bold; color: #333;">${safeFeedbackTitle}</p>
      </div>
      <p>If you need to make changes to your submission, you can edit it using the link below:</p>
      <div style="text-align: center; margin: 30px 0;">
        <a href="${safeEditUrl}"
           style="background-color: #007bff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; display: inline-block;">
          Edit Your Feedback
        </a>
      </div>
      <p>If the button doesn't work, you can also copy and paste this link in your browser:</p>
      <p style="word-break: break-all; color: #666;">${safeEditUrl}</p>
      <p>This edit link will expire in 7 days.</p>
      <hr style="margin: 30px 0; border: none; border-top: 1px solid #eee;">
      <p style="color: #666; font-size: 12px;">
        If you didn't submit this feedback, please ignore this email.
      </p>
    </div>
  `

  const text = `
Feedback Received

Hi ${authorName},

Thank you for submitting feedback to ${projectName}. We've received your submission:

"${feedbackTitle}"

If you need to make changes, edit your feedback at:
${editUrl}

This edit link will expire in 7 days.

If you didn't submit this feedback, please ignore this email.
  `

  return { subject, html, text }
}

interface MagicLinkOptions {
  magicLinkUrl: string
}

interface EmailVerificationOptions {
  name: string
  verificationUrl: string
}

interface PasswordResetOptions {
  name: string
  resetUrl: string
}

interface OrganizationInvitationOptions {
  organizationName: string
  inviterName: string
  inviteUrl: string
  role: string
}

interface CustomDomainNotificationOptions {
  name: string
  projectName: string
  domain: string
}

interface DeviceKeyIssuedOptions {
  name: string
  keyName: string
  issuedAt: Date
  settingsUrl: string
}

export function getDeviceKeyIssuedTemplate({ name, keyName, issuedAt, settingsUrl }: DeviceKeyIssuedOptions) {
  const subject = 'New API key created via device login'
  const when = issuedAt.toUTCString()

  const safeName = escapeHtml(name)
  const safeKeyName = escapeHtml(keyName)
  const safeUrl = escapeHtml(settingsUrl)

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h1 style="color: #333;">New API key created</h1>
      <p>Hi ${safeName},</p>
      <p>An agent was approved through device login and a new API key was created for your account.</p>
      <p>Key name: <strong>${safeKeyName}</strong><br />Created: ${escapeHtml(when)}</p>
      <p><strong>If this wasn't you, revoke it now in Settings → API keys.</strong></p>
      <p><a href="${safeUrl}" style="color: #2563eb;">Open API keys</a></p>
    </div>
  `

  const text = `New API key created

Hi ${name},

An agent was approved through device login and a new API key was created for your account.

Key name: ${keyName}
Created: ${when}

If this wasn't you, revoke it now in Settings → API keys:
${settingsUrl}
`

  return { subject, html, text }
}

interface GithubSignInMovedOptions {
  name: string
  githubLogin: string | null
  movedAt: Date
  signInUrl: string
}

/** To the Veerify account that just lost its GitHub sign-in to another Veerify account (`github-move.ts`). */
export function getGithubSignInMovedTemplate({ name, githubLogin, movedAt, signInUrl }: GithubSignInMovedOptions) {
  const subject = 'GitHub sign-in moved to another Veerify account'
  const when = movedAt.toUTCString()
  const which = githubLogin ? `The GitHub account ${githubLogin}` : 'Your GitHub account'

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h1 style="color: #333;">GitHub sign-in moved</h1>
      <p>Hi ${escapeHtml(name)},</p>
      <p>${escapeHtml(which)} was moved to another Veerify account (${escapeHtml(when)}). Someone signed in to GitHub
      as that account confirmed the move. Signing in with GitHub no longer opens this account.</p>
      <p>You can still sign in to this account with an email link to this address, or set a password with Forgot
      password.</p>
      <p><strong>If this wasn't you, secure your GitHub account first, then contact your workspace admin.</strong></p>
      <p><a href="${escapeHtml(signInUrl)}" style="color: #2563eb;">Sign in to Veerify</a></p>
    </div>
  `

  const text = `GitHub sign-in moved

Hi ${name},

${which} was moved to another Veerify account (${when}). Someone signed in to GitHub as that account confirmed the move. Signing in with GitHub no longer opens this account.

You can still sign in to this account with an email link to this address, or set a password with Forgot password.

If this wasn't you, secure your GitHub account first, then contact your workspace admin.

Sign in: ${signInUrl}
`

  return { subject, html, text }
}

interface PasswordAddedOptions {
  name: string
  email: string
  addedAt: Date
  resetUrl: string
}

/** After someone who signed in only with GitHub sets their first password in Settings (`/api/user/password`). */
export function getPasswordAddedTemplate({ name, email, addedAt, resetUrl }: PasswordAddedOptions) {
  const subject = 'A password was added to your Veerify account'
  const when = addedAt.toUTCString()

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h1 style="color: #333;">Password added</h1>
      <p>Hi ${escapeHtml(name)},</p>
      <p>A password was added to your Veerify account (${escapeHtml(when)}). You can now sign in with
      ${escapeHtml(email)} and that password.</p>
      <p><strong>If this wasn't you, reset the password now and sign out your other sessions.</strong></p>
      <p><a href="${escapeHtml(resetUrl)}" style="color: #2563eb;">Reset password</a></p>
    </div>
  `

  const text = `Password added

Hi ${name},

A password was added to your Veerify account (${when}). You can now sign in with ${email} and that password.

If this wasn't you, reset the password now and sign out your other sessions:
${resetUrl}
`

  return { subject, html, text }
}

export function getEmailVerificationTemplate({ name, verificationUrl }: EmailVerificationOptions) {
  const subject = 'Verify your email address'

  const safeName = escapeHtml(name)
  const safeVerificationUrl = escapeHtml(verificationUrl)

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h1 style="color: #333;">Welcome to Veerify!</h1>
      <p>Hi ${safeName},</p>
      <p>Thank you for signing up. Please verify your email address by clicking the button below:</p>
      <div style="text-align: center; margin: 30px 0;">
        <a href="${safeVerificationUrl}"
           style="background-color: #007bff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; display: inline-block;">
          Verify Email Address
        </a>
      </div>
      <p>If the button doesn't work, you can also copy and paste this link in your browser:</p>
      <p style="word-break: break-all; color: #666;">${safeVerificationUrl}</p>
      <p>This link will expire in 24 hours.</p>
      <hr style="margin: 30px 0; border: none; border-top: 1px solid #eee;">
      <p style="color: #666; font-size: 12px;">
        If you didn't create an account with Veerify, please ignore this email.
      </p>
    </div>
  `

  const text = `
Welcome to Veerify!

Hi ${name},

Thank you for signing up. Please verify your email address by visiting this link:
${verificationUrl}

This link will expire in 24 hours.

If you didn't create an account with Veerify, please ignore this email.
  `

  return { subject, html, text }
}

export function getPasswordResetTemplate({ name, resetUrl }: PasswordResetOptions) {
  const subject = 'Reset your password'

  const safeName = escapeHtml(name)
  const safeResetUrl = escapeHtml(resetUrl)

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h1 style="color: #333;">Reset Your Password</h1>
      <p>Hi ${safeName},</p>
      <p>We received a request to reset your password for your Veerify account.</p>
      <div style="text-align: center; margin: 30px 0;">
        <a href="${safeResetUrl}"
           style="background-color: #dc3545; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; display: inline-block;">
          Reset Password
        </a>
      </div>
      <p>If the button doesn't work, you can also copy and paste this link in your browser:</p>
      <p style="word-break: break-all; color: #666;">${safeResetUrl}</p>
      <p>This link will expire in 1 hour.</p>
      <hr style="margin: 30px 0; border: none; border-top: 1px solid #eee;">
      <p style="color: #666; font-size: 12px;">
        If you didn't request a password reset, please ignore this email.
      </p>
    </div>
  `

  const text = `
Reset Your Password

Hi ${name},

We received a request to reset your password for your Veerify account.

Please reset your password by visiting this link:
${resetUrl}

This link will expire in 1 hour.

If you didn't request a password reset, please ignore this email.
  `

  return { subject, html, text }
}

export function getMagicLinkTemplate({ magicLinkUrl }: MagicLinkOptions) {
  const subject = 'Your sign-in link for Veerify'

  const safeMagicLinkUrl = escapeHtml(magicLinkUrl)

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h1 style="color: #333;">Sign in to Veerify</h1>
      <p>You requested a magic link to sign in to your Veerify account. Click the button below to continue:</p>
      <div style="text-align: center; margin: 30px 0;">
        <a href="${safeMagicLinkUrl}"
           style="background-color: #007bff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; display: inline-block;">
          Sign In
        </a>
      </div>
      <p>If the button doesn't work, you can also copy and paste this link in your browser:</p>
      <p style="word-break: break-all; color: #666;">${safeMagicLinkUrl}</p>
      <p>This link will expire in 5 minutes.</p>
      <hr style="margin: 30px 0; border: none; border-top: 1px solid #eee;">
      <p style="color: #666; font-size: 12px;">
        If you didn't request this link, please ignore this email.
      </p>
    </div>
  `

  const text = `
Sign in to Veerify

You requested a magic link to sign in to your Veerify account.

Sign in by visiting this link:
${magicLinkUrl}

This link will expire in 5 minutes.

If you didn't request this link, please ignore this email.
  `

  return { subject, html, text }
}

export function getOrganizationInvitationTemplate({
  organizationName,
  inviterName,
  inviteUrl,
  role,
}: OrganizationInvitationOptions) {
  const subject = `You're invited to join ${organizationName} on Veerify`

  const safeOrganizationName = escapeHtml(organizationName)
  const safeInviterName = escapeHtml(inviterName)
  const safeInviteUrl = escapeHtml(inviteUrl)
  const safeRole = escapeHtml(role)

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h1 style="color: #333;">Join ${safeOrganizationName} on Veerify</h1>
      <p>${safeInviterName} invited you to collaborate in <strong>${safeOrganizationName}</strong>.</p>
      <p>Your access will be set up with the <strong>${safeRole}</strong> role once you accept the invitation.</p>
      <div style="text-align: center; margin: 30px 0;">
        <a href="${safeInviteUrl}"
           style="background-color: #007bff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; display: inline-block;">
          Accept Invitation
        </a>
      </div>
      <p>If the button doesn't work, you can also copy and paste this link in your browser:</p>
      <p style="word-break: break-all; color: #666;">${safeInviteUrl}</p>
      <p>This invitation link will expire automatically if it is not accepted in time.</p>
      <hr style="margin: 30px 0; border: none; border-top: 1px solid #eee;">
      <p style="color: #666; font-size: 12px;">
        If you were not expecting this invitation, you can safely ignore this email.
      </p>
    </div>
  `

  const text = `Join ${organizationName} on Veerify

${inviterName} invited you to collaborate in ${organizationName}.

Your access will be set up with the ${role} role once you accept the invitation.

Accept your invitation:
${inviteUrl}

If you were not expecting this invitation, you can safely ignore this email.
`

  return { subject, html, text }
}

export function getCustomDomainConnectedTemplate({ name, projectName, domain }: CustomDomainNotificationOptions) {
  const subject = `Custom domain connected for ${projectName}`

  const safeName = escapeHtml(name)
  const safeProjectName = escapeHtml(projectName)
  const safeDomain = escapeHtml(domain)

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h1 style="color: #333;">Custom domain connected</h1>
      <p>Hi ${safeName},</p>
      <p>Your custom domain has been connected to <strong>${safeProjectName}</strong>.</p>
      <p>
        Domain:
        <span style="font-family: monospace; background: #f5f5f5; padding: 2px 6px; border-radius: 4px;">${safeDomain}</span>
      </p>
      <p>Next step: verify DNS to confirm the CNAME is resolving correctly.</p>
    </div>
  `

  const text = `
Custom domain connected

Hi ${name},

Your custom domain has been connected to ${projectName}.
Domain: ${domain}

Next step: verify DNS to confirm the CNAME is resolving correctly.
  `

  return { subject, html, text }
}

export function getCustomDomainVerifiedTemplate({ name, projectName, domain }: CustomDomainNotificationOptions) {
  const subject = `Custom domain verified for ${projectName}`

  const safeName = escapeHtml(name)
  const safeProjectName = escapeHtml(projectName)
  const safeDomain = escapeHtml(domain)

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h1 style="color: #333;">Custom domain verified</h1>
      <p>Hi ${safeName},</p>
      <p>Your DNS check passed and your custom domain is now verified for <strong>${safeProjectName}</strong>.</p>
      <p>
        Domain:
        <span style="font-family: monospace; background: #f5f5f5; padding: 2px 6px; border-radius: 4px;">${safeDomain}</span>
      </p>
      <p>Visitors can now open it.</p>
    </div>
  `

  const text = `
Custom domain verified

Hi ${name},

Your DNS check passed and your custom domain is now verified for ${projectName}.
Domain: ${domain}

Visitors can now open it.
  `

  return { subject, html, text }
}

// ---------------------------------------------------------------------------
// Feedback subscription emails
// ---------------------------------------------------------------------------

interface SubscriptionConfirmationOptions {
  feedbackTitle: string
  unsubscribeUrl: string
}

export function getSubscriptionConfirmationTemplate({
  feedbackTitle,
  unsubscribeUrl,
}: SubscriptionConfirmationOptions) {
  const subject = `You're subscribed to updates for "${feedbackTitle}"`
  const safeTitle = escapeHtml(feedbackTitle)
  const safeUnsubUrl = escapeHtml(unsubscribeUrl)

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">Subscribed to feedback updates</h2>
      <p style="color:#444">You'll receive an email whenever the status changes or a new public comment is posted on:</p>
      <div style="background:#f5f5f5;border-radius:8px;padding:16px;margin:16px 0">
        <strong style="color:#1a1a1a">${safeTitle}</strong>
      </div>
      <p style="color:#444">To unsubscribe at any time, click the link below:</p>
      <p><a href="${safeUnsubUrl}" style="color:#6366f1">Unsubscribe from this feedback</a></p>
      <hr style="border:none;border-top:1px solid #eee;margin:24px 0"/>
      <p style="color:#999;font-size:12px">Powered by Veerify</p>
    </div>
  `

  const text = `You're subscribed to updates for "${feedbackTitle}".

You'll receive an email whenever the status changes or a new public comment is posted.

To unsubscribe: ${unsubscribeUrl}
`

  return { subject, html, text }
}

interface StatusChangeNotificationOptions {
  feedbackTitle: string
  newStatus: string
  boardUrl: string
  unsubscribeUrl: string | null
}

export function getStatusChangeNotificationTemplate({
  feedbackTitle,
  newStatus,
  boardUrl,
  unsubscribeUrl,
}: StatusChangeNotificationOptions) {
  const subject = `Status update: "${feedbackTitle}" is now ${newStatus}`
  const safeTitle = escapeHtml(feedbackTitle)
  const safeStatus = escapeHtml(newStatus)
  const safeBoardUrl = escapeHtml(boardUrl)
  const safeUnsubUrl = unsubscribeUrl ? escapeHtml(unsubscribeUrl) : null

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">Feedback status updated</h2>
      <p style="color:#444">The status of the following feedback item has changed:</p>
      <div style="background:#f5f5f5;border-radius:8px;padding:16px;margin:16px 0">
        <strong style="color:#1a1a1a">${safeTitle}</strong><br/>
        <span style="color:#6366f1;font-weight:600">New status: ${safeStatus}</span>
      </div>
      <p><a href="${safeBoardUrl}" style="color:#6366f1">View on the feedback board</a></p>
      <hr style="border:none;border-top:1px solid #eee;margin:24px 0"/>
      <p style="color:#999;font-size:12px">
        ${safeUnsubUrl ? `<a href="${safeUnsubUrl}" style="color:#999">Unsubscribe from this feedback</a> &middot; ` : ''}Powered by Veerify
      </p>
    </div>
  `

  const text = `Feedback status updated: "${feedbackTitle}" is now ${newStatus}.

View on the board: ${boardUrl}${unsubscribeUrl ? `\n\nTo unsubscribe: ${unsubscribeUrl}` : ''}
`

  return { subject, html, text }
}

interface NewCommentNotificationOptions {
  feedbackTitle: string
  commenterName: string
  commentBody: string
  boardUrl: string
  unsubscribeUrl: string
}

export function getNewCommentNotificationTemplate({
  feedbackTitle,
  commenterName,
  commentBody,
  boardUrl,
  unsubscribeUrl,
}: NewCommentNotificationOptions) {
  const subject = `New comment on "${feedbackTitle}"`
  const safeTitle = escapeHtml(feedbackTitle)
  const safeName = escapeHtml(commenterName)
  const safeComment = escapeHtml(commentBody.length > 300 ? commentBody.slice(0, 300) + '…' : commentBody)
  const safeBoardUrl = escapeHtml(boardUrl)
  const safeUnsubUrl = escapeHtml(unsubscribeUrl)

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">New comment on your subscribed feedback</h2>
      <p style="color:#444"><strong>${safeName}</strong> commented on <strong>${safeTitle}</strong>:</p>
      <div style="background:#f5f5f5;border-radius:8px;padding:16px;margin:16px 0;color:#444;white-space:pre-line">${safeComment}</div>
      <p><a href="${safeBoardUrl}" style="color:#6366f1">View full discussion</a></p>
      <hr style="border:none;border-top:1px solid #eee;margin:24px 0"/>
      <p style="color:#999;font-size:12px">
        <a href="${safeUnsubUrl}" style="color:#999">Unsubscribe from this feedback</a> &middot; Powered by Veerify
      </p>
    </div>
  `

  const text = `${commenterName} commented on "${feedbackTitle}":

${commentBody.length > 300 ? commentBody.slice(0, 300) + '…' : commentBody}

View full discussion: ${boardUrl}

To unsubscribe: ${unsubscribeUrl}
`

  return { subject, html, text }
}

interface MarketingMentionsDigestOptions {
  productName: string
  counts: { mention: number; competitor: number; opportunity: number }
  items: Array<{
    sourceLabel: string
    kind: 'mention' | 'competitor' | 'opportunity'
    title: string | null
    excerpt: string
    url: string
  }>
  mentionsUrl: string
  /** The week's recommended actions, on Mondays (#61) */
  actions?: Array<{ title: string; evidence: string; url: string }>
  actionsUrl?: string
}

const MENTION_KIND_LABELS = {
  mention: 'Brand mentions',
  competitor: 'Competitor mentions',
  opportunity: 'Opportunities',
}

/** Only http(s) links from third-party posts are rendered as hrefs. */
function safeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

export function marketingMentionsDigestTemplate({
  productName,
  counts,
  items,
  mentionsUrl,
  actions = [],
  actionsUrl = mentionsUrl,
}: MarketingMentionsDigestOptions) {
  const total = counts.mention + counts.competitor + counts.opportunity
  const actionsLabel = `${actions.length} ${actions.length === 1 ? 'thing' : 'things'} to do this week`
  const mentionsLabel = `${total} new ${total === 1 ? 'mention' : 'mentions'}`
  const subject = `${[...(total > 0 ? [mentionsLabel] : []), ...(actions.length ? [actionsLabel] : [])].join(', ')} for ${productName}`

  const countKinds = (Object.keys(MENTION_KIND_LABELS) as Array<keyof typeof MENTION_KIND_LABELS>).filter(
    (kind) => counts[kind] > 0
  )

  const itemsHtml = items
    .map((item) => {
      const heading = item.title || item.excerpt
      const href = safeHttpUrl(item.url)
      const headingHtml = href
        ? `<a href="${escapeHtml(href)}" style="color:#6366f1;text-decoration:none">${escapeHtml(heading)}</a>`
        : escapeHtml(heading)
      const detail = item.title && item.excerpt ? escapeHtml(item.excerpt) : ''
      return `<li style="margin:0 0 14px 0">
        <div style="font-size:12px;color:#888">${escapeHtml(item.sourceLabel)} &middot; ${escapeHtml(MENTION_KIND_LABELS[item.kind])}</div>
        <div style="font-weight:600;color:#1a1a1a">${headingHtml}</div>
        ${detail ? `<div style="color:#555;font-size:14px">${detail}</div>` : ''}
      </li>`
    })
    .join('')

  const actionsHtml = actions
    .map((action) => {
      const href = safeHttpUrl(action.url)
      const title = escapeHtml(action.title)
      return `<li style="margin:0 0 14px 0">
        <div style="font-weight:600;color:#1a1a1a">${href ? `<a href="${escapeHtml(href)}" style="color:#6366f1;text-decoration:none">${title}</a>` : title}</div>
        <div style="color:#555;font-size:14px">${escapeHtml(action.evidence)}</div>
      </li>`
    })
    .join('')

  const mentionsPart = `<h2 style="color:#1a1a1a">New mentions for ${escapeHtml(productName)}</h2>
      <p style="color:#444">${countKinds.map((kind) => `${counts[kind]} ${MENTION_KIND_LABELS[kind].toLowerCase()}`).join(' &middot; ')}</p>
      <ul style="padding-left:18px;margin:16px 0">${itemsHtml}</ul>
      <p><a href="${escapeHtml(mentionsUrl)}" style="color:#6366f1">Open the mentions inbox</a></p>`
  const actionsPart = `<h2 style="color:#1a1a1a">To do this week for ${escapeHtml(productName)}</h2>
      <ol style="padding-left:18px;margin:16px 0">${actionsHtml}</ol>
      <p><a href="${escapeHtml(actionsUrl)}" style="color:#6366f1">See all recommendations</a></p>`

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      ${actions.length ? actionsPart : ''}
      ${total > 0 ? mentionsPart : ''}
      <hr style="border:none;border-top:1px solid #eee;margin:24px 0"/>
      <p style="color:#999;font-size:12px">Powered by Veerify</p>
    </div>
  `

  const mentionsText = `New mentions for ${productName}

${countKinds.map((kind) => `${counts[kind]} ${MENTION_KIND_LABELS[kind].toLowerCase()}`).join(', ')}

${items
  .map(
    (item) =>
      `- [${item.sourceLabel}] ${item.title || item.excerpt}${item.title && item.excerpt ? `\n  ${item.excerpt}` : ''}\n  ${item.url}`
  )
  .join('\n')}

Open the mentions inbox: ${mentionsUrl}`
  const actionsText = `To do this week for ${productName}

${actions.map((action, index) => `${index + 1}. ${action.title}\n   ${action.evidence}\n   ${action.url}`).join('\n')}

See all recommendations: ${actionsUrl}`

  const text = `${[...(actions.length ? [actionsText] : []), ...(total > 0 ? [mentionsText] : [])].join('\n\n')}
`

  return { subject, html, text }
}

interface MarketingReportTemplateOptions {
  productName: string
  frequency: 'weekly' | 'monthly'
  report: Pick<MarketingReport, 'from' | 'to' | 'figures' | 'actions' | 'mentions' | 'issues'>
  /** Only for people who can open the project */
  dashboardUrl: string | null
  unsubscribeUrl: string
}

const reportDay = (date: Date, withYear = false) =>
  date.toLocaleDateString('en', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
    ...(withYear ? { year: 'numeric' } : {}),
  })

/** The weekly or monthly marketing report (#64). Outsiders get it too. */
export function marketingReportTemplate({
  productName,
  frequency,
  report,
  dashboardUrl,
  unsubscribeUrl,
}: MarketingReportTemplateOptions) {
  const days = `${reportDay(report.from)} to ${reportDay(report.to, true)}`
  const subject = `${productName}: ${frequency} marketing report, ${days}`
  const before = frequency === 'weekly' ? 'the week before' : 'the month before'
  const pages = (count: number | null) => (count === null ? 'whole site' : `${count} ${count === 1 ? 'page' : 'pages'}`)
  const moreIssues = report.issues.total - report.issues.items.length
  const heading = (text: string) => `<h3 style="color:#1a1a1a;margin:28px 0 8px">${escapeHtml(text)}</h3>`
  const colors = { better: '#15803d', worse: '#b91c1c', same: '#666' }

  const figuresHtml = report.figures
    .map(
      ({ label, value, change }) => `<tr>
        <td style="padding:8px 0;border-bottom:1px solid #eee;color:#444">${escapeHtml(label)}</td>
        <td style="padding:8px 0;border-bottom:1px solid #eee;color:#1a1a1a;font-weight:600;text-align:right">${escapeHtml(value)}</td>
        <td style="padding:8px 0 8px 12px;border-bottom:1px solid #eee;font-size:13px;text-align:right;color:${change ? colors[change.direction] : colors.same}">${change ? escapeHtml(changeText(change)) : ''}</td>
      </tr>`
    )
    .join('')
  const actionsHtml = report.actions
    .map(
      ({ title, evidence }) => `<li style="margin:0 0 12px 0">
        <div style="font-weight:600;color:#1a1a1a">${escapeHtml(title)}</div>
        <div style="color:#555;font-size:14px">${escapeHtml(evidence)}</div>
      </li>`
    )
    .join('')
  const mentionsHtml = report.mentions.items
    .map((item) => {
      const href = safeHttpUrl(item.url)
      const name = escapeHtml(item.title || item.excerpt)
      return `<li style="margin:0 0 12px 0">
        <div style="font-size:12px;color:#666">${escapeHtml(item.sourceLabel)} &middot; ${escapeHtml(MENTION_KIND_LABELS[item.kind])}</div>
        <div style="font-weight:600;color:#1a1a1a">${href ? `<a href="${escapeHtml(href)}" style="color:#4f46e5;text-decoration:none">${name}</a>` : name}</div>
      </li>`
    })
    .join('')
  const issuesHtml = report.issues.items
    .map(
      ({ title, severity, pages: count }) =>
        `<li style="margin:0 0 6px 0;color:#444">${escapeHtml(title)} <span style="color:#666;font-size:13px">(${escapeHtml(severity)}, ${pages(count)})</span></li>`
    )
    .join('')

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a;margin-bottom:4px">Marketing report for ${escapeHtml(productName)}</h2>
      <p style="color:#666;margin-top:0">${escapeHtml(days)}, compared with ${before}</p>
      <table role="presentation" style="width:100%;border-collapse:collapse">${figuresHtml}</table>
      ${actionsHtml ? `${heading('What to do next')}<ol style="padding-left:18px;margin:0">${actionsHtml}</ol>` : ''}
      ${mentionsHtml ? `${heading('Top new mentions')}<ul style="padding-left:18px;margin:0">${mentionsHtml}</ul>` : ''}
      ${issuesHtml ? `${heading('New site issues')}<ul style="padding-left:18px;margin:0">${issuesHtml}</ul>${moreIssues > 0 ? `<p style="color:#666;font-size:13px">And ${moreIssues} more.</p>` : ''}` : ''}
      ${dashboardUrl ? `<p style="margin-top:28px"><a href="${escapeHtml(dashboardUrl)}" style="color:#4f46e5">Open Marketing</a></p>` : ''}
      <hr style="border:none;border-top:1px solid #eee;margin:24px 0"/>
      <p style="color:#666;font-size:12px">You get this ${frequency} report because the ${escapeHtml(productName)} team added you. <a href="${escapeHtml(unsubscribeUrl)}" style="color:#666">Unsubscribe</a> &middot; Powered by Veerify</p>
    </div>
  `

  const section = (title: string, lines: string[]) => (lines.length ? `\n${title}\n\n${lines.join('\n')}\n` : '')
  const text = `Marketing report for ${productName}
${days}, compared with ${before}

${report.figures.map(({ label, value, change }) => `${label}: ${value}${change ? ` (${changeText(change)})` : ''}`).join('\n')}
${section(
  'What to do next',
  report.actions.map(({ title, evidence }, index) => `${index + 1}. ${title}\n   ${evidence}`)
)}${section(
    'Top new mentions',
    report.mentions.items.map((item) => `- [${item.sourceLabel}] ${item.title || item.excerpt}\n  ${item.url}`)
  )}${section('New site issues', [
    ...report.issues.items.map(({ title, severity, pages: count }) => `- ${title} (${severity}, ${pages(count)})`),
    ...(moreIssues > 0 ? [`And ${moreIssues} more.`] : []),
  ])}${dashboardUrl ? `\nOpen Marketing: ${dashboardUrl}\n` : ''}
You get this ${frequency} report because the ${productName} team added you.
Unsubscribe: ${unsubscribeUrl}
`
  return { subject, html, text }
}

/** Colour alone does not say whether a change is good. */
function changeText({ text, direction }: MarketingReport['figures'][number]['change'] & object): string {
  return direction === 'same' ? text : `${text}, ${direction}`
}

interface MarketingCredentialInvalidTemplateOptions {
  providerLabel: string
  settingsUrl: string
}

export function marketingCredentialInvalidTemplate({
  providerLabel,
  settingsUrl,
}: MarketingCredentialInvalidTemplateOptions) {
  const subject = `Your ${providerLabel} API key was rejected`
  const safeProvider = escapeHtml(providerLabel)
  const safeUrl = escapeHtml(settingsUrl)

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">Your ${safeProvider} API key was rejected</h2>
      <p style="color:#444">${safeProvider} rejected the API key your workspace added for Marketing. AI visibility runs that use ${safeProvider} are paused until you replace the key.</p>
      <p><a href="${safeUrl}" style="color:#6366f1">Update the key in Marketing settings</a></p>
      <p style="color:#999;font-size:12px">You are receiving this because you are a workspace admin. Powered by Veerify</p>
    </div>
  `

  const text = `Your ${providerLabel} API key was rejected

${providerLabel} rejected the API key your workspace added for Marketing. AI visibility runs that use ${providerLabel} are paused until you replace the key.

Update the key in Marketing settings: ${settingsUrl}
`

  return { subject, html, text }
}

interface MarketingReviewRequestTemplateOptions {
  productName: string
  /** Recipient's name, when known. Only the first name is used. */
  name?: string | null
  trigger: 'csat' | 'shipped' | 'manual'
  /** Title of the shipped feedback item (`shipped` trigger) */
  feedbackTitle?: string | null
  /** Tracking links, one button each. */
  platforms: Array<{ label: string; url: string }>
  /** Link to the testimonial form, or null when testimonials are not requested. */
  testimonialUrl: string | null
  /** Link to remove a submitted testimonial from the public page, or null when testimonials are not requested. */
  withdrawUrl?: string | null
  unsubscribeUrl: string
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

export function marketingReviewRequestTemplate({
  productName,
  name,
  trigger,
  feedbackTitle,
  platforms,
  testimonialUrl,
  withdrawUrl,
  unsubscribeUrl,
}: MarketingReviewRequestTemplateOptions) {
  const product = oneLine(productName)
  const title = feedbackTitle ? oneLine(feedbackTitle) : ''
  const firstName = name ? oneLine(name).split(' ')[0] : ''
  const greeting = firstName ? `Hi ${firstName},` : 'Hi,'

  let subject: string
  let intro: string
  if (trigger === 'shipped' && title) {
    subject = `"${title}" just shipped in ${product}`
    intro = `Your request "${title}" shipped in ${product}. Thank you for helping us build it.`
  } else if (trigger === 'csat') {
    subject = `Thanks for your feedback on ${product}`
    intro = `Thanks for your rating of our support for ${product}. It means a lot to the team.`
  } else {
    subject = `Would you share your experience with ${product}?`
    intro = `Thanks for using ${product}. It means a lot to the team.`
  }
  const ask =
    platforms.length > 0
      ? 'If you have a minute, a short public review would help others find us:'
      : 'If you have a minute, we would love a short quote from you:'

  const buttonsHtml = platforms
    .map(
      (platform) =>
        `<a href="${escapeHtml(platform.url)}" style="display:inline-block;margin:0 8px 8px 0;padding:10px 16px;background:#6366f1;color:#ffffff;border-radius:6px;text-decoration:none;font-weight:600">${escapeHtml(`Review us on ${platform.label}`)}</a>`
    )
    .join('')

  const testimonialHtml = testimonialUrl
    ? `<p style="color:#444">${platforms.length > 0 ? 'Prefer to write a few words directly?' : ''} <a href="${escapeHtml(testimonialUrl)}" style="color:#6366f1">Write a short testimonial</a></p>`
    : ''

  const withdrawHtml = withdrawUrl
    ? `<p style="color:#999;font-size:12px">Sent a testimonial already? <a href="${escapeHtml(withdrawUrl)}" style="color:#999">Remove my testimonial from the public page</a>.</p>`
    : ''

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <p style="color:#1a1a1a">${escapeHtml(greeting)}</p>
      <p style="color:#444">${escapeHtml(intro)}</p>
      <p style="color:#444">${escapeHtml(ask)}</p>
      <div style="margin:16px 0">${buttonsHtml}</div>
      ${testimonialHtml}
      <hr style="border:none;border-top:1px solid #eee;margin:24px 0"/>
      ${withdrawHtml}
      <p style="color:#999;font-size:12px">You are receiving this from ${escapeHtml(product)}. <a href="${escapeHtml(unsubscribeUrl)}" style="color:#999">Unsubscribe</a> from these requests. Powered by Veerify</p>
    </div>
  `

  const text = `${greeting}

${intro}

${ask}
${platforms.map((platform) => `- ${platform.label}: ${platform.url}`).join('\n')}
${testimonialUrl ? `\nWrite a short testimonial: ${testimonialUrl}\n` : ''}${withdrawUrl ? `\nRemove my testimonial from the public page: ${withdrawUrl}\n` : ''}
Unsubscribe from these requests: ${unsubscribeUrl}
`

  return { subject, html, text }
}

// ---------------------------------------------------------------------------
// Project email setup notices (Project settings → Email). Sent to project admins.
// ---------------------------------------------------------------------------

interface MailDomainMxNeededTemplateOptions {
  projectName: string
  domain: string
  /** The receiving MX record to publish. */
  mx: { host: string; value: string; priority?: string | null } | null
  /** Mail hosts the domain uses today (other than ours); non-empty adds the takeover warning. */
  existingMxHosts?: string[] | null
  settingsUrl: string
}

export function getMailDomainMxNeededTemplate({
  projectName,
  domain,
  mx,
  existingMxHosts,
  settingsUrl,
}: MailDomainMxNeededTemplateOptions) {
  const subject = `${domain} is verified: one more DNS record to add`
  const hosts = (existingMxHosts ?? []).filter(Boolean)
  const mxLine = mx ? `MX  ${mx.host}  ${mx.priority ? `${mx.priority} ` : ''}${mx.value}` : null
  const warning = hosts.length
    ? `${domain} currently receives mail at ${hosts.join(', ')}. Adding this MX moves all mail for @${domain} to Veerify. To keep your current mailbox, connect a subdomain like mail.${domain} instead.`
    : null

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">One more DNS record to add</h2>
      <p style="color:#444"><strong>${escapeHtml(domain)}</strong> is verified for ${escapeHtml(projectName)}. To start receiving mail on it, add the MX record shown in Project settings → Email.</p>
      ${mxLine ? `<p style="font-family:monospace;background:#f5f5f5;padding:8px 12px;border-radius:4px;word-break:break-all">${escapeHtml(mxLine)}</p>` : ''}
      ${warning ? `<p style="color:#92400e;background:#fffbeb;padding:8px 12px;border-radius:4px">${escapeHtml(warning)}</p>` : ''}
      <p><a href="${escapeHtml(settingsUrl)}" style="color:#6366f1">Open Project settings → Email</a></p>
      <p style="color:#999;font-size:12px">You are receiving this because you administer ${escapeHtml(projectName)} on Veerify.</p>
    </div>
  `

  const text = `One more DNS record to add

${domain} is verified for ${projectName}. To start receiving mail on it, add the MX record shown in Project settings → Email.
${mxLine ? `\n${mxLine}\n` : ''}${warning ? `\n${warning}\n` : ''}
Open Project settings → Email: ${settingsUrl}
`

  return { subject, html, text }
}

interface MailForwardingPausedTemplateOptions {
  projectName: string
  forwardsPerMonth: number
  settingsUrl: string
}

export function getMailForwardingPausedTemplate({
  projectName,
  forwardsPerMonth,
  settingsUrl,
}: MailForwardingPausedTemplateOptions) {
  const limit = forwardsPerMonth.toLocaleString('en-US')
  const subject = `Email forwarding is paused for ${projectName}`
  const body = `Your workspace reached its limit of ${limit} forwarded emails this month, so Veerify stopped forwarding mail to external mailboxes until the 1st of next month (UTC). Mail still reaches the Inbox in Veerify.`

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">Email forwarding is paused</h2>
      <p style="color:#444">${escapeHtml(body)}</p>
      <p><a href="${escapeHtml(settingsUrl)}" style="color:#6366f1">Open Project settings → Email</a></p>
      <p style="color:#999;font-size:12px">You are receiving this because you administer ${escapeHtml(projectName)} on Veerify.</p>
    </div>
  `

  const text = `Email forwarding is paused for ${projectName}

${body}

Open Project settings → Email: ${settingsUrl}
`

  return { subject, html, text }
}

interface MailForwardingResumedTemplateOptions {
  projectName: string
  settingsUrl: string
}

export function getMailForwardingResumedTemplate({ projectName, settingsUrl }: MailForwardingResumedTemplateOptions) {
  const subject = `Email forwarding is back on for ${projectName}`
  const body =
    'Veerify forwards mail to your external mailboxes again. Mail that arrived while forwarding was paused is in the Inbox in Veerify.'

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">Email forwarding is back on</h2>
      <p style="color:#444">${escapeHtml(body)}</p>
      <p><a href="${escapeHtml(settingsUrl)}" style="color:#6366f1">Open Project settings → Email</a></p>
      <p style="color:#999;font-size:12px">You are receiving this because you administer ${escapeHtml(projectName)} on Veerify.</p>
    </div>
  `

  const text = `Email forwarding is back on for ${projectName}

${body}

Open Project settings → Email: ${settingsUrl}
`

  return { subject, html, text }
}

interface StatusMonitorAlertTemplateOptions {
  kind: 'down' | 'up'
  projectName: string
  monitorName: string
  /** What the monitor watches, e.g. a URL or host:port. */
  target: string
  /** The failing check (down) or the passing one (up). */
  message: string
  startedAt: Date
  /** `up` only: how long it was down, e.g. "14 minutes". */
  downFor?: string | null
  monitorUrl: string
  /** Where the recipient turns these emails off. */
  manageUrl: string
}

export function statusMonitorAlertTemplate({
  kind,
  projectName,
  monitorName,
  target,
  message,
  startedAt,
  downFor,
  monitorUrl,
  manageUrl,
}: StatusMonitorAlertTemplateOptions) {
  const since = `${startedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`
  const subject = kind === 'down' ? `[Down] ${monitorName}` : `[Up] ${monitorName} is back up`
  const headline =
    kind === 'down'
      ? `${monitorName} has been down since ${since}`
      : `${monitorName} is back up after ${downFor || 'an outage'}`
  const detail =
    kind === 'down'
      ? `The last check failed: ${message}. We will email again when it recovers.`
      : `The latest check passed: ${message}.`
  const color = kind === 'down' ? '#b91c1c' : '#15803d'
  const background = kind === 'down' ? '#fef2f2' : '#f0fdf4'

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <p style="background:${background};color:${color};border-radius:6px;padding:10px 12px;font-weight:600;margin:0 0 16px">${escapeHtml(headline)}</p>
      <p style="color:#444">${escapeHtml(detail)}</p>
      <p style="color:#666;font-size:14px">Target: ${escapeHtml(target)}<br>Project: ${escapeHtml(projectName)}</p>
      <p><a href="${escapeHtml(monitorUrl)}" style="color:#6366f1">Open the monitor</a></p>
      <p style="color:#999;font-size:12px">You get these because you turned on status alert emails for ${escapeHtml(projectName)}. <a href="${escapeHtml(manageUrl)}" style="color:#999">Turn them off</a>. Powered by Veerify</p>
    </div>
  `

  const text = `${headline}

${detail}

Target: ${target}
Project: ${projectName}

Open the monitor: ${monitorUrl}

You get these because you turned on status alert emails for ${projectName}. Turn them off: ${manageUrl}
`

  return { subject, html, text }
}

// ---------------------------------------------------------------------------
// Newsletter (docs/plans/2026-12-05-newsletter/design.md)
// ---------------------------------------------------------------------------

interface NewsletterConfirmationTemplateOptions {
  projectName: string
  /** Lists this confirmation covers, each with the consent wording the person is agreeing to. */
  lists: Array<{ name: string; consentText: string }>
  confirmUrl: string
  /** Preference page, so the person can withdraw later without a login. */
  preferencesUrl: string
  expiresInDays: number
}

/** Double opt-in: asks the address owner to confirm before anything else is sent. */
export function newsletterConfirmationTemplate({
  projectName,
  lists,
  confirmUrl,
  preferencesUrl,
  expiresInDays,
}: NewsletterConfirmationTemplateOptions) {
  const project = oneLine(projectName)
  const subject = `Confirm your subscription to ${project}`
  const many = lists.length > 1
  const intro = many
    ? `Someone, hopefully you, asked to receive these newsletters from ${project}:`
    : `Someone, hopefully you, asked to receive the ${oneLine(lists[0]?.name ?? 'newsletter')} newsletter from ${project}.`

  const listHtml = many
    ? `<ul style="color:#444;padding-left:20px">${lists.map((list) => `<li><strong>${escapeHtml(oneLine(list.name))}</strong></li>`).join('')}</ul>`
    : ''
  const consentHtml = lists
    .map(
      (list) =>
        `<p style="color:#666;font-size:13px;margin:4px 0">${many ? `<strong>${escapeHtml(oneLine(list.name))}:</strong> ` : ''}${escapeHtml(oneLine(list.consentText))}</p>`
    )
    .join('')

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">Confirm your subscription</h2>
      <p style="color:#444">${escapeHtml(intro)}</p>
      ${listHtml}
      <p style="margin:24px 0"><a href="${escapeHtml(confirmUrl)}" style="display:inline-block;padding:12px 20px;background:#6366f1;color:#ffffff;border-radius:6px;text-decoration:none;font-weight:600">Confirm subscription</a></p>
      <div style="background:#f5f5f5;border-radius:8px;padding:12px 16px;margin:16px 0">
        <p style="color:#444;font-size:13px;margin:0 0 4px">By confirming, you agree to the following:</p>
        ${consentHtml}
      </div>
      <p style="color:#666;font-size:13px">The link works for ${expiresInDays} days. If you did not ask for this, ignore this email: you will not be subscribed and we will delete your address.</p>
      <hr style="border:none;border-top:1px solid #eee;margin:24px 0"/>
      <p style="color:#999;font-size:12px">Changed your mind later? <a href="${escapeHtml(preferencesUrl)}" style="color:#999">Manage your subscriptions</a>.</p>
      <p style="color:#999;font-size:12px">Sent on behalf of ${escapeHtml(project)}. Powered by Veerify</p>
    </div>
  `

  const text = `Confirm your subscription

${intro}
${many ? lists.map((list) => `- ${oneLine(list.name)}`).join('\n') + '\n' : ''}
Confirm: ${confirmUrl}

By confirming, you agree to the following:
${lists.map((list) => `${many ? `${oneLine(list.name)}: ` : ''}${oneLine(list.consentText)}`).join('\n')}

The link works for ${expiresInDays} days. If you did not ask for this, ignore this email: you will not be subscribed and we will delete your address.

Changed your mind later? Manage your subscriptions: ${preferencesUrl}

Sent on behalf of ${project}. Powered by Veerify
`

  return { subject, html, text }
}

// ---------------------------------------------------------------------------
// Notification emails (server/services/notification-email/)
// ---------------------------------------------------------------------------

interface NotificationEmailCodeTemplateOptions {
  name: string
  code: string
}

/** The code that proves someone reads the address they want notification emails sent to. */
export function notificationEmailCodeTemplate({ name, code }: NotificationEmailCodeTemplateOptions) {
  const subject = `${code} is your Veerify code`
  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">Confirm this address</h2>
      <p style="color:#444">Hi ${escapeHtml(oneLine(name))}, enter this code in Settings → Notifications to send your Veerify notification emails here:</p>
      <p style="font-size:28px;font-weight:700;letter-spacing:6px;color:#1a1a1a;margin:24px 0">${escapeHtml(code)}</p>
      <p style="color:#666;font-size:13px">The code works for 30 minutes. If you did not ask for this, ignore this email: nothing will be sent here.</p>
      <hr style="border:none;border-top:1px solid #eee;margin:24px 0"/>
      <p style="color:#999;font-size:12px">Powered by Veerify</p>
    </div>
  `
  const text = `Hi ${oneLine(name)}, enter this code in Settings → Notifications to send your Veerify notification emails here:

${code}

The code works for 30 minutes. If you did not ask for this, ignore this email: nothing will be sent here.
`
  return { subject, html, text }
}

export interface NotificationDigestItem {
  kind: 'due' | 'assigned'
  /** Task key, e.g. `WEB-12`. */
  key: string
  title: string
  projectName: string | null
  /** Who assigned it (`assigned` only). */
  actorName: string | null
  url: string
}

interface NotificationDigestTemplateOptions {
  name: string
  items: NotificationDigestItem[]
  settingsUrl: string
}

const DIGEST_SECTIONS: Array<{ kind: NotificationDigestItem['kind']; heading: string }> = [
  { kind: 'due', heading: 'Due today' },
  { kind: 'assigned', heading: 'Assigned to you' },
]

/** Every notification someone chose email for, collected over 10 minutes, in one message. */
export function notificationDigestTemplate({ name, items, settingsUrl }: NotificationDigestTemplateOptions) {
  const only = items.length === 1 ? items[0]! : null
  const subject = only
    ? only.kind === 'due'
      ? `${only.key} is due today: ${oneLine(only.title)}`
      : `${only.actorName ? `${oneLine(only.actorName)} assigned you` : 'Assigned to you:'} ${only.key}: ${oneLine(only.title)}`
    : `${items.length} task updates: ${DIGEST_SECTIONS.map(
        (section) => [section, items.filter((i) => i.kind === section.kind).length] as const
      )
        .filter(([, count]) => count > 0)
        .map(([section, count]) => `${count} ${section.heading.toLowerCase()}`)
        .join(', ')}`

  const detail = (item: NotificationDigestItem) =>
    [item.projectName, item.kind === 'assigned' && item.actorName ? `assigned by ${item.actorName}` : null]
      .filter(Boolean)
      .map((part) => oneLine(part!))
      .join(' · ')

  const sections = DIGEST_SECTIONS.map((section) => ({
    heading: section.heading,
    items: items.filter((item) => item.kind === section.kind),
  })).filter((section) => section.items.length > 0)

  const html = `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <p style="color:#444">Hi ${escapeHtml(oneLine(name))},</p>
      ${sections
        .map(
          (section) => `
      <h3 style="color:#1a1a1a;margin:24px 0 8px">${escapeHtml(section.heading)}</h3>
      <ul style="padding-left:18px;margin:0">${section.items
        .map((item) => {
          const info = detail(item)
          return `<li style="margin:0 0 12px 0">
          <a href="${escapeHtml(item.url)}" style="color:#6366f1;text-decoration:none;font-weight:600">${escapeHtml(item.key)}</a>
          <span style="color:#1a1a1a">${escapeHtml(oneLine(item.title))}</span>
          ${info ? `<div style="font-size:12px;color:#888">${escapeHtml(info)}</div>` : ''}
        </li>`
        })
        .join('')}</ul>`
        )
        .join('')}
      <hr style="border:none;border-top:1px solid #eee;margin:24px 0"/>
      <p style="color:#999;font-size:12px">You get this because you chose email for these notifications. <a href="${escapeHtml(settingsUrl)}" style="color:#999">Change your notification settings</a>.</p>
    </div>
  `

  const text = `Hi ${oneLine(name)},
${sections
  .map(
    (section) => `
${section.heading}
${section.items
  .map((item) => {
    const info = detail(item)
    return `- ${item.key} ${oneLine(item.title)}${info ? ` (${info})` : ''}\n  ${item.url}`
  })
  .join('\n')}`
  )
  .join('\n')}

Change your notification settings: ${settingsUrl}
`
  return { subject, html, text }
}
