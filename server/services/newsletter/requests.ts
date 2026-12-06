/**
 * Request bodies of the signup entry points: the server API, the browser endpoint and the public site box.
 */
import { createError, type H3Event } from 'h3'
import { z } from 'zod'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { readRawBodyWithLimit } from '~/server/utils/json-body-limit'
import { NEWSLETTER_HONEYPOT_FIELD, NEWSLETTER_LIMITS } from '~/lib/newsletter'

const emailField = z.string().trim().min(3).max(254)
/** A list slug, id or public id; blank refs are refused rather than silently dropped. */
const listRef = z.string().trim().min(1).max(64)
const consentVersionsSchema = z
  .record(z.string().max(64), z.number().int().min(1))
  .refine((value) => Object.keys(value).length <= NEWSLETTER_LIMITS.listsPerRequest + 1, {
    message: 'Too many consent versions',
  })
const optionalText = (max: number) => z.string().max(max).nullable().optional()
const fieldsSchema = z
  .record(
    z.string().max(NEWSLETTER_LIMITS.customFieldKeyLength),
    z.string().max(NEWSLETTER_LIMITS.customFieldValueLength)
  )
  .refine((value) => Object.keys(value).length <= NEWSLETTER_LIMITS.customFields, {
    message: `At most ${NEWSLETTER_LIMITS.customFields} fields`,
  })

export const apiSubscribeSchema = z
  .object({
    email: emailField,
    name: optionalText(NEWSLETTER_LIMITS.subscriberNameLength),
    locale: optionalText(NEWSLETTER_LIMITS.localeLength),
    timezone: optionalText(NEWSLETTER_LIMITS.timezoneLength),
    fields: fieldsSchema.optional(),
    /** List slugs (or ids) in the key's project. */
    lists: z.array(listRef).min(1).max(NEWSLETTER_LIMITS.listsPerRequest),
    consent: z
      .object({
        /** True: the website already collected consent; the subscription starts confirmed. */
        confirmed: z.literal(true),
        /** The wording the person agreed to on the website. Defaults to the list's consent text. */
        text: z.string().trim().min(1).max(NEWSLETTER_LIMITS.consentTextLength).optional(),
        /** When they agreed (ISO 8601). Defaults to now; may not be in the future. */
        at: z.string().datetime({ offset: true }).optional(),
        /** Where they agreed, e.g. the signup page URL. */
        source: z.string().max(2048).optional(),
      })
      .strict()
      .optional(),
    metadata: z
      .object({
        pageUrl: z.string().max(2048).optional(),
        clientIp: z.string().max(64).optional(),
        userAgent: z.string().max(2048).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

export type ApiSubscribeBody = z.infer<typeof apiSubscribeSchema>

/** One shape for the browser endpoint (JSON or form-encoded) and the public site box. */
export interface BrowserSignup {
  email: string
  name: string | null
  timezone: string | null
  locale: string | null
  pageUrl: string | null
  /** Extra list ids (browser endpoint: public ids; public site: list ids). */
  lists: string[]
  consent: boolean
  /** Consent text version shown per list ref (public id or list id), when the form sent it. */
  consentVersions: Record<string, number> | null
  /** Form-encoded `consent_version`: the version shown for the endpoint's own list. */
  consentVersion: number | null
  honeypot: string
}

const browserJsonSchema = z
  .object({
    email: emailField,
    name: optionalText(NEWSLETTER_LIMITS.subscriberNameLength),
    timezone: optionalText(NEWSLETTER_LIMITS.timezoneLength),
    locale: optionalText(NEWSLETTER_LIMITS.localeLength),
    pageUrl: optionalText(2048),
    lists: z.array(listRef).max(NEWSLETTER_LIMITS.listsPerRequest).optional(),
    /** The visitor ticked the consent checkbox. Required: consent is never implied. */
    consent: z.boolean().optional(),
    consentVersions: consentVersionsSchema.optional(),
    consentVersion: z.number().int().min(1).optional(),
    // Any value: a filled honeypot must look accepted, never a 400 a bot could learn from.
    [NEWSLETTER_HONEYPOT_FIELD]: z.unknown().optional(),
  })
  .strict()

const TRUTHY = new Set(['on', 'true', '1', 'yes'])

export function validationFailed(message: string, details?: unknown) {
  return createError({
    statusCode: 400,
    statusMessage: 'Validation failed',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message, details),
  })
}

export function consentTextChanged() {
  return createError({
    statusCode: 409,
    statusMessage: 'Conflict',
    data: createErrorResponse(
      'CONSENT_TEXT_CHANGED',
      'The newsletter wording changed while you were on the page. Reload the page, read it again and resubmit.'
    ),
  })
}

export function consentRequired() {
  return validationFailed('Tick the consent checkbox to subscribe', [{ path: ['consent'], message: 'Required' }])
}

function honeypotText(value: unknown): string {
  if (value === undefined || value === null) return ''
  return typeof value === 'string' ? value : 'filled'
}

export async function readBrowserSignup(event: H3Event): Promise<BrowserSignup> {
  const contentType = String(event.node.req.headers['content-type'] ?? '').toLowerCase()
  const raw = (await readRawBodyWithLimit(event, NEWSLETTER_LIMITS.bodyBytes)).toString('utf8')

  if (contentType.startsWith('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(raw)
    const parsed = browserJsonSchema.safeParse({
      email: params.get('email') ?? '',
      name: params.get('name'),
      timezone: params.get('timezone'),
      locale: params.get('locale'),
      pageUrl: params.get('_page_url'),
      lists: params.getAll('lists'),
      consent: TRUTHY.has((params.get('consent') ?? '').trim().toLowerCase()),
      consentVersion: params.has('consent_version') ? Number(params.get('consent_version')) : undefined,
      [NEWSLETTER_HONEYPOT_FIELD]: params.get(NEWSLETTER_HONEYPOT_FIELD) ?? undefined,
    })
    if (!parsed.success) throw validationFailed('Request validation failed', parsed.error.issues)
    return toSignup(parsed.data)
  }
  if (!contentType.startsWith('application/json') && !contentType.startsWith('text/plain')) {
    throw createError({
      statusCode: 415,
      statusMessage: 'Unsupported Media Type',
      data: createErrorResponse(
        ErrorCode.VALIDATION_ERROR,
        'Send application/json or application/x-www-form-urlencoded'
      ),
    })
  }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    throw validationFailed('Request body must be valid JSON')
  }
  const parsed = browserJsonSchema.safeParse(json)
  if (!parsed.success) throw validationFailed('Request validation failed', parsed.error.issues)
  return toSignup(parsed.data)
}

function toSignup(data: z.infer<typeof browserJsonSchema>): BrowserSignup {
  return {
    email: data.email,
    name: data.name ?? null,
    timezone: data.timezone ?? null,
    locale: data.locale ?? null,
    pageUrl: data.pageUrl ?? null,
    lists: data.lists ?? [],
    consent: data.consent === true,
    consentVersions: data.consentVersions ?? null,
    consentVersion: data.consentVersion ?? null,
    honeypot: honeypotText(data[NEWSLETTER_HONEYPOT_FIELD]),
  }
}
