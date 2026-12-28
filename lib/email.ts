import {
  getCustomDomainConnectedTemplate,
  getCustomDomainVerifiedTemplate,
  getDeviceKeyIssuedTemplate,
  getEmailVerificationTemplate,
  getGithubSignInMovedTemplate,
  getFeedbackConfirmationTemplate,
  getMagicLinkTemplate,
  getOrganizationInvitationTemplate,
  getPasswordAddedTemplate,
  getPasswordResetTemplate,
  getSubscriptionConfirmationTemplate,
  getStatusChangeNotificationTemplate,
  getNewCommentNotificationTemplate,
  marketingMentionsDigestTemplate,
  marketingReportTemplate,
  marketingCredentialInvalidTemplate,
  statusMonitorAlertTemplate,
  marketingReviewRequestTemplate,
  getMailDomainMxNeededTemplate,
  getMailForwardingPausedTemplate,
  getMailForwardingResumedTemplate,
  newsletterConfirmationTemplate,
  notificationEmailCodeTemplate,
  notificationDigestTemplate,
  type NotificationDigestItem,
} from './email-templates'
import type { Readable } from 'node:stream'
import { createConsola } from 'consola'
import type { Transporter } from 'nodemailer'
import {
  parseSubmissionMessageId,
  resolveMailTransportConfig,
  type MailChannel,
  type SmtpTransportConfig,
} from './mail-transport'

const logger = createConsola().withTag('veerify').withTag('email')

/** An RFC-5322 mailbox. `name` is absent when the inbox has no `fromName`. */
export interface EmailAddress {
  address: string
  name?: string
}

/**
 * One attachment, already resolved to bytes.
 *
 * Deliberately NOT the storage-key shape the outbox row stores: resolving a
 * key is the delivery worker's job, and `lib/` must not reach into
 * `server/utils/storage`. The worker reads the key, then calls this.
 */
export interface EmailAttachment {
  filename: string
  content: Buffer | Readable
  contentType?: string
  /** Set for inline images so `cid:` references in the HTML resolve. */
  cid?: string
}

/**
 * Everything nodemailer needs to send one message. Every field beyond the
 * original four is optional, so the 10 existing call sites are unaffected.
 */
export interface SendEmailOptions {
  to: string | string[]
  subject: string
  html?: string
  text?: string
  cc?: string[]
  from?: EmailAddress
  replyTo?: string
  /** Message-ID, In-Reply-To and References are lifted out - see below. */
  headers?: Record<string, string>
  attachments?: EmailAttachment[]
  /**
   * Which transport to use - see `lib/mail-transport.ts`. Defaults to
   * `system`; only the support outbox sends as `support`.
   */
  channel?: MailChannel
}

export interface SendEmailResult {
  accepted: boolean
  /**
   * The Message-ID the submission gateway says it queued, when it reports
   * one (Frogmail does, in its 250 reply). Absent otherwise.
   */
  providerMessageId?: string
  response: string
}

/** The object handed to nodemailer. */
export interface MailPayload {
  to: string | string[]
  subject: string
  html: string
  text: string
  cc?: string[]
  /**
   * nodemailer's `Address` requires `name`; an empty string renders as a bare
   * `From: support@acme.com`, verified against MailComposer.
   */
  from?: { name: string; address: string }
  replyTo?: string
  messageId?: string
  inReplyTo?: string
  references?: string
  headers?: Record<string, string>
  attachments?: EmailAttachment[]
}

/**
 * Threading headers lifted onto nodemailer's first-class options.
 *
 * This is normalization, not bug-avoidance. Verified against MailComposer:
 * nodemailer emits exactly ONE `Message-ID` whichever route you use, and when
 * both the option and a raw header are set the option silently wins. So the
 * point is to have a single canonical path rather than two that disagree
 * quietly, and to make the three values structural fields on `MailPayload` -
 * the delivery worker has to store the Message-ID on
 * `conversationMessage.channelMessageId` for Stage 03 to thread the reply
 * back, and reading that off a typed field beats grepping a header bag.
 *
 * Note nodemailer generates a Message-ID of its own when neither is supplied,
 * so an outgoing support reply must always set one explicitly - otherwise we
 * cannot know what to store.
 */
const THREADING_HEADER_OPTIONS: Record<string, 'messageId' | 'inReplyTo' | 'references'> = {
  'message-id': 'messageId',
  'in-reply-to': 'inReplyTo',
  references: 'references',
}

/**
 * Build the nodemailer payload from an options bag.
 *
 * Separate from `sendEmail` so it is unit-testable: `sendEmail` reaches for
 * `useNodeMailer()`, a Nuxt auto-import that does not exist under plain
 * vitest, which is why `lib/email.ts` had no tests before Stage 04.
 *
 * Optional keys are omitted rather than set to undefined. `from` in
 * particular: nuxt-nodemailer injects MAIL_FROM when the key is missing, and
 * an explicit undefined is not the same thing to every transport.
 */
export function buildMailPayload(options: SendEmailOptions): MailPayload {
  const payload: MailPayload = {
    to: options.to,
    subject: options.subject,
    html: options.html || `<p>${options.text || 'Hello from Veerify!'}</p>`,
    text: options.text || 'Hello from Veerify!',
  }

  if (options.from) payload.from = { name: options.from.name ?? '', address: options.from.address }
  if (options.replyTo) payload.replyTo = options.replyTo
  if (options.cc?.length) payload.cc = options.cc
  if (options.attachments?.length) payload.attachments = options.attachments

  if (options.headers) {
    const passthrough: Record<string, string> = {}

    for (const [name, value] of Object.entries(options.headers)) {
      // Case-insensitive: providers and our own code disagree on Message-ID
      // vs Message-Id, and a miss reintroduces the duplicate-header bug.
      const option = THREADING_HEADER_OPTIONS[name.trim().toLowerCase()]
      if (option) payload[option] = value
      else passthrough[name] = value
    }

    if (Object.keys(passthrough).length > 0) payload.headers = passthrough
  }

  return payload
}

interface EmailVerificationOptions {
  to: string
  name: string
  verificationUrl: string
}

interface MagicLinkEmailOptions {
  to: string
  magicLinkUrl: string
}

interface PasswordResetOptions {
  to: string
  name: string
  resetUrl: string
}

interface OrganizationInvitationEmailOptions {
  to: string
  organizationName: string
  inviterName: string
  inviteUrl: string
  role: string
}

interface FeedbackConfirmationEmailOptions {
  to: string
  authorName: string
  feedbackTitle: string
  projectName: string
  editUrl: string
}

interface CustomDomainEmailOptions {
  to: string
  name: string
  projectName: string
  domain: string
}

interface DeviceKeyIssuedEmailOptions {
  to: string
  name: string
  keyName: string
  issuedAt: Date
  settingsUrl: string
}

interface GithubSignInMovedEmailOptions {
  to: string
  name: string
  githubLogin: string | null
  movedAt: Date
  signInUrl: string
}

interface PasswordAddedEmailOptions {
  to: string
  name: string
  email: string
  addedAt: Date
  resetUrl: string
}

const dedicatedTransports = new Map<string, Transporter>()

/** One pooled transporter per distinct dedicated config, built on first use. */
async function dedicatedTransport(config: SmtpTransportConfig): Promise<Transporter> {
  const key = JSON.stringify(config)
  const cached = dedicatedTransports.get(key)
  if (cached) return cached

  // Imported lazily: this module also has a browser branch, and the dedicated
  // transport is opt-in.
  const nodemailer = await import('nodemailer')
  const { from, ...smtp } = config
  const transport = nodemailer.createTransport(smtp, from ? { from } : {})
  dedicatedTransports.set(key, transport)
  return transport
}

export async function sendEmail(options: SendEmailOptions): Promise<SendEmailResult | Response> {
  // Check if we're on the server side
  if (import.meta.server) {
    const dedicated = resolveMailTransportConfig(options.channel ?? 'system')

    try {
      const payload = buildMailPayload(options)
      // No dedicated transport configured: the primary nuxt-nodemailer one,
      // exactly as before the channel split.
      const result = dedicated
        ? await (await dedicatedTransport(dedicated)).sendMail(payload)
        : await useNodeMailer().sendMail(payload)
      const response = typeof result.response === 'string' ? result.response : 'Email accepted by transport'
      const providerMessageId = parseSubmissionMessageId(response)

      return {
        accepted: true,
        ...(providerMessageId ? { providerMessageId } : {}),
        response,
      }
    } catch (error) {
      logger.error('Email sending failed', { error: error instanceof Error ? error.message : error })
      return {
        accepted: false,
        response: error instanceof Error ? error.message : 'Failed to send email',
      }
    }
  } else {
    // Mail is only ever sent server-side. There is deliberately no HTTP
    // endpoint for browsers to send mail through: an unauthenticated one would
    // let anyone send arbitrary mail from MAIL_FROM.
    throw new Error('sendEmail can only be called on the server')
  }
}

export async function sendEmailVerificationEmail(options: EmailVerificationOptions) {
  const template = getEmailVerificationTemplate(options)

  const result = await sendEmail({
    to: options.to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  })
  return result
}

export async function sendMagicLinkEmail(options: MagicLinkEmailOptions) {
  const template = getMagicLinkTemplate(options)

  const result = await sendEmail({
    to: options.to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  })
  return result
}

export async function sendOrganizationInvitationEmail(options: OrganizationInvitationEmailOptions) {
  const template = getOrganizationInvitationTemplate(options)

  const result = await sendEmail({
    to: options.to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  })
  return result
}

export async function sendDeviceKeyIssuedEmail(options: DeviceKeyIssuedEmailOptions) {
  const template = getDeviceKeyIssuedTemplate(options)

  const result = await sendEmail({
    to: options.to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  })
  return result
}

export async function sendGithubSignInMovedEmail(options: GithubSignInMovedEmailOptions) {
  const template = getGithubSignInMovedTemplate(options)

  return sendEmail({
    to: options.to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  })
}

export async function sendPasswordAddedEmail(options: PasswordAddedEmailOptions) {
  const template = getPasswordAddedTemplate(options)

  return sendEmail({
    to: options.to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  })
}

export async function sendPasswordResetEmail(options: PasswordResetOptions) {
  const template = getPasswordResetTemplate(options)

  const result = await sendEmail({
    to: options.to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  })
  return result
}

export async function sendFeedbackConfirmationEmail(options: FeedbackConfirmationEmailOptions) {
  const template = getFeedbackConfirmationTemplate(options)

  const result = await sendEmail({
    to: options.to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  })
  return result
}

export async function sendCustomDomainConnectedEmail(options: CustomDomainEmailOptions) {
  const template = getCustomDomainConnectedTemplate(options)

  const result = await sendEmail({
    to: options.to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  })
  return result
}

export async function sendCustomDomainVerifiedEmail(options: CustomDomainEmailOptions) {
  const template = getCustomDomainVerifiedTemplate(options)

  const result = await sendEmail({
    to: options.to,
    subject: template.subject,
    html: template.html,
    text: template.text,
  })
  return result
}

interface SubscriptionConfirmationEmailOptions {
  to: string
  feedbackTitle: string
  unsubscribeUrl: string
}

export async function sendFeedbackSubscriptionConfirmationEmail(options: SubscriptionConfirmationEmailOptions) {
  const template = getSubscriptionConfirmationTemplate(options)
  return sendEmail({ to: options.to, subject: template.subject, html: template.html, text: template.text })
}

interface StatusChangeNotificationEmailOptions {
  to: string
  feedbackTitle: string
  newStatus: string
  boardUrl: string
  unsubscribeUrl: string | null
}

export async function sendStatusChangeNotificationEmail(options: StatusChangeNotificationEmailOptions) {
  const template = getStatusChangeNotificationTemplate(options)
  return sendEmail({ to: options.to, subject: template.subject, html: template.html, text: template.text })
}

interface NewCommentNotificationEmailOptions {
  to: string
  feedbackTitle: string
  commenterName: string
  commentBody: string
  boardUrl: string
  unsubscribeUrl: string
}

export async function sendNewCommentNotificationEmail(options: NewCommentNotificationEmailOptions) {
  const template = getNewCommentNotificationTemplate(options)
  return sendEmail({ to: options.to, subject: template.subject, html: template.html, text: template.text })
}

interface MarketingMentionsDigestEmailOptions {
  to: string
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
  actions?: Array<{ title: string; evidence: string; url: string }>
  actionsUrl?: string
}

export async function sendMarketingMentionsDigestEmail(options: MarketingMentionsDigestEmailOptions) {
  const template = marketingMentionsDigestTemplate(options)
  return sendEmail({ to: options.to, subject: template.subject, html: template.html, text: template.text })
}

type MarketingReportEmailOptions = { to: string } & Parameters<typeof marketingReportTemplate>[0]

/** Sends a marketing report with RFC 8058 one-click unsubscribe headers. */
export async function sendMarketingReportEmail({ to, ...options }: MarketingReportEmailOptions) {
  const template = marketingReportTemplate(options)
  return sendEmail({
    to,
    subject: template.subject,
    html: template.html,
    text: template.text,
    headers: {
      'List-Unsubscribe': `<${options.unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  })
}

interface MarketingCredentialInvalidEmailOptions {
  to: string
  providerLabel: string
  settingsUrl: string
}

export async function sendMarketingCredentialInvalidEmail(options: MarketingCredentialInvalidEmailOptions) {
  const template = marketingCredentialInvalidTemplate(options)
  return sendEmail({ to: options.to, subject: template.subject, html: template.html, text: template.text })
}

interface MarketingReviewRequestEmailOptions {
  to: string
  productName: string
  name?: string | null
  trigger: 'csat' | 'shipped' | 'manual'
  feedbackTitle?: string | null
  platforms: Array<{ label: string; url: string }>
  testimonialUrl: string | null
  withdrawUrl?: string | null
  unsubscribeUrl: string
}

/** Sends the review/testimonial request with RFC 8058 one-click unsubscribe headers. */
export async function sendMarketingReviewRequestEmail(options: MarketingReviewRequestEmailOptions) {
  const { to, ...templateOptions } = options
  const template = marketingReviewRequestTemplate(templateOptions)
  return sendEmail({
    to,
    subject: template.subject,
    html: template.html,
    text: template.text,
    headers: {
      'List-Unsubscribe': `<${options.unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  })
}

interface MailDomainMxNeededEmailOptions {
  to: string
  projectName: string
  domain: string
  mx: { host: string; value: string; priority?: string | null } | null
  existingMxHosts?: string[] | null
  settingsUrl: string
}

/** "One more DNS record to add": the domain verified and only the receiving MX is missing. */
export async function sendMailDomainMxNeededEmail(options: MailDomainMxNeededEmailOptions) {
  const { to, ...templateOptions } = options
  const template = getMailDomainMxNeededTemplate(templateOptions)
  return sendEmail({ to, subject: template.subject, html: template.html, text: template.text })
}

interface MailForwardingPausedEmailOptions {
  to: string
  projectName: string
  forwardsPerMonth: number
  settingsUrl: string
}

export async function sendMailForwardingPausedEmail(options: MailForwardingPausedEmailOptions) {
  const { to, ...templateOptions } = options
  const template = getMailForwardingPausedTemplate(templateOptions)
  return sendEmail({ to, subject: template.subject, html: template.html, text: template.text })
}

interface MailForwardingResumedEmailOptions {
  to: string
  projectName: string
  settingsUrl: string
}

export async function sendMailForwardingResumedEmail(options: MailForwardingResumedEmailOptions) {
  const { to, ...templateOptions } = options
  const template = getMailForwardingResumedTemplate(templateOptions)
  return sendEmail({ to, subject: template.subject, html: template.html, text: template.text })
}

interface StatusMonitorAlertEmailOptions {
  to: string
  kind: 'down' | 'up'
  projectName: string
  monitorName: string
  target: string
  message: string
  startedAt: Date
  downFor?: string | null
  monitorUrl: string
  manageUrl: string
}

/** Status tool: a monitor went down or recovered (`server/services/status/alerts.ts`). */
export async function sendStatusMonitorAlertEmail(options: StatusMonitorAlertEmailOptions) {
  const template = statusMonitorAlertTemplate(options)
  return sendEmail({ to: options.to, subject: template.subject, html: template.html, text: template.text })
}

interface NewsletterConfirmationEmailOptions {
  to: string
  /** Display name for the platform sender; the address stays the system one. */
  fromName: string
  projectName: string
  lists: Array<{ name: string; consentText: string }>
  confirmUrl: string
  preferencesUrl: string
  expiresInDays: number
}

/**
 * The bare address of the platform sender (`SYSTEM_MAIL_FROM`, else the primary `MAIL_FROM`), so a message can
 * keep that address under a different display name. Null when none is configured.
 */
export function parseSystemFromAddress(env: Record<string, string | undefined> = process.env): string | null {
  const raw = [env.SYSTEM_MAIL_FROM, env.NUXT_NODEMAILER_FROM, env.MAIL_FROM]
    .map((value) => value?.trim())
    .find(Boolean)
  if (!raw) return null
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(raw)
  const address = angle ? angle[1]! : raw
  return /^[^\s@<>]+@[^\s@<>]+$/.test(address) ? address : null
}

/** Newsletter double opt-in email. Sent on the system channel until project broadcast sending ships (design §9.1). */
export async function sendNewsletterConfirmationEmail(options: NewsletterConfirmationEmailOptions) {
  const { to, fromName, ...templateOptions } = options
  const template = newsletterConfirmationTemplate(templateOptions)
  const systemFrom = parseSystemFromAddress()
  return sendEmail({
    to,
    subject: template.subject,
    html: template.html,
    text: template.text,
    ...(systemFrom ? { from: { address: systemFrom, name: fromName } } : {}),
  })
}

interface NotificationEmailCodeEmailOptions {
  to: string
  name: string
  code: string
}

/** The code that confirms a different address for notification emails (Settings → Notifications). */
export async function sendNotificationEmailCode(options: NotificationEmailCodeEmailOptions) {
  const template = notificationEmailCodeTemplate(options)
  return sendEmail({ to: options.to, subject: template.subject, html: template.html, text: template.text })
}

interface NotificationDigestEmailOptions {
  to: string
  name: string
  items: NotificationDigestItem[]
  settingsUrl: string
}

/** One email with every notification collected for a person over 10 minutes (`server/services/notification-email/`). */
export async function sendNotificationDigestEmail(options: NotificationDigestEmailOptions) {
  const template = notificationDigestTemplate(options)
  return sendEmail({ to: options.to, subject: template.subject, html: template.html, text: template.text })
}
