// The one reading of an inquiry's fields, for form posts, JSON posts, the database and the in-memory path. It runs before the
// rate limit and the human check, and it fails closed: an unknown field or a value that does not fit is answered with a 400
// that names the field, so nothing a buyer typed is dropped or moved somewhere it was not asked for.
import { AppError } from '@platform/core'

export type InquiryTransport = 'form' | 'json'

/** The attribution names a link or a script may send; they are kept as attribution, never as the buyer's words. */
const UTM_FIELDS = ['source', 'medium', 'campaign', 'term', 'content'].flatMap((name) => [`utm${name[0]?.toUpperCase()}${name.slice(1)}`, `utm_${name}`])

// tenantId, siteId, targetUrl, turnstileVerified and syntheticProbe are accepted and never trusted: the host and the human
// check decide those.
const SHARED_FIELDS = [
  'idempotencyKey',
  'name',
  'email',
  'phone',
  'company',
  'country',
  'quantity',
  'subject',
  'message',
  'consent',
  'address',
  'shippingAddress',
  'slot',
  'callTime',
  'preferredCallTime',
  'cf-turnstile-response',
  'turnstileToken',
  'honeypot',
  'honeypotValue',
  // the basket page's trap field: a person leaves it empty
  'website',
  'landingPath',
  'locale',
  ...UTM_FIELDS,
  'tenantId',
  'siteId',
  'targetUrl',
  'turnstileVerified',
  'syntheticProbe',
]

const KNOWN_FIELDS: Readonly<Record<InquiryTransport, ReadonlySet<string>>> = {
  // `attachment(s)`: the file picker of a form, allowed only while empty (files travel with the page script).
  // `productId(s)`: a form post never chooses the product; a forged one is left unread, the published page decides.
  form: new Set([...SHARED_FIELDS, 'attachment', 'attachments', 'productId', 'productIds']),
  json: new Set([
    ...SHARED_FIELDS,
    'entryKind',
    'buyerName',
    'buyerEmail',
    'buyerPhone',
    'companyName',
    'buyerCompany',
    'buyerCountry',
    'productIds',
    'requestedQuantity',
    'hasValidMxRecord',
    'utm',
    'sourceSocialPostId',
    'leadHandoffToken',
    'sessionId',
  ]),
}

export const MAX_MESSAGE_CHARS = 10_000
export const MAX_TOKEN_CHARS = 4096

interface TextRule {
  readonly max: number
  /** control characters that are refused; none when left out */
  readonly ctrl?: 'single-line' | 'multi-line'
}

const TEXT_RULES: Readonly<Record<string, TextRule>> = {
  idempotencyKey: { max: 128 },
  name: { max: 200 },
  buyerName: { max: 200 },
  email: { max: 320 },
  buyerEmail: { max: 320 },
  phone: { max: 50 },
  buyerPhone: { max: 50 },
  company: { max: 300 },
  buyerCompany: { max: 300 },
  companyName: { max: 300 },
  country: { max: 100 },
  buyerCountry: { max: 100 },
  subject: { max: 300 },
  message: { max: MAX_MESSAGE_CHARS },
  address: { max: 512, ctrl: 'multi-line' },
  shippingAddress: { max: 512, ctrl: 'multi-line' },
  slot: { max: 200, ctrl: 'single-line' },
  callTime: { max: 200, ctrl: 'single-line' },
  preferredCallTime: { max: 200, ctrl: 'single-line' },
  'cf-turnstile-response': { max: MAX_TOKEN_CHARS },
  turnstileToken: { max: MAX_TOKEN_CHARS },
  leadHandoffToken: { max: MAX_TOKEN_CHARS },
  honeypot: { max: 512 },
  honeypotValue: { max: 512 },
  website: { max: 512 },
  landingPath: { max: 2048 },
  locale: { max: 64 },
  sessionId: { max: 512 },
  sourceSocialPostId: { max: 64 },
  ...Object.fromEntries(UTM_FIELDS.map((name) => [name, { max: 512 }])),
}

/** The fields a column or an own record field holds; a blank one that was sent is a mistake, not a missing value. */
const NOT_BLANK = new Set(['address', 'shippingAddress', 'slot', 'callTime', 'preferredCallTime'])

// biome-ignore lint/suspicious/noControlCharactersInRegex: reject ASCII control characters except tab/newline where multiline is allowed
const MULTILINE_CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u
// biome-ignore lint/suspicious/noControlCharactersInRegex: reject all ASCII control characters on single-line fields
const SINGLELINE_CTRL_RE = /[\u0000-\u001F\u007F]/u
const POSITIVE_NUMBER_RE = /^\d+(?:\.\d+)?$/
const MAX_QUANTITY_CHARS = 32

export interface InquiryFields {
  /** Trimmed text of one field; undefined when it was not sent or is blank. */
  readonly text: (name: string) => string | undefined
  readonly shippingAddress: string | undefined
  readonly preferredCallTime: string | undefined
  readonly requestedQuantity: number | undefined
  /** what a bot typed into a trap field */
  readonly honeypotValue: string | undefined
}

const refuse = (message: string) => new AppError('invalid_input', message)

/** At most one of the names that mean the same thing. */
function oneOf(body: Readonly<Record<string, unknown>>, names: readonly string[]): string | undefined {
  const sent = names.filter((name) => body[name] !== undefined)
  if (sent.length > 1) throw refuse(`Duplicate field: ${sent.join(' and ')}`)
  return sent[0]
}

function quantityOf(body: Readonly<Record<string, unknown>>): number | undefined {
  const fits = (value: number) => Number.isFinite(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER
  let requested: number | undefined
  if (body.requestedQuantity !== undefined) {
    const value = body.requestedQuantity
    if (typeof value !== 'number' || !fits(value)) throw refuse('requestedQuantity must be a positive finite number')
    requested = value
  }
  const raw = body.quantity
  if (raw === undefined || raw === null || raw === '') return requested
  const written = typeof raw === 'number' ? raw : typeof raw === 'string' ? raw.trim() : ''
  const value = typeof written === 'number' ? written : written.length <= MAX_QUANTITY_CHARS && POSITIVE_NUMBER_RE.test(written) ? Number(written) : Number.NaN
  if (!fits(value)) throw refuse('quantity must be a positive finite number')
  if (requested !== undefined && requested !== value) throw refuse('Conflicting quantity and requestedQuantity values')
  return value
}

export function readInquiryFields(body: Readonly<Record<string, unknown>>, transport: InquiryTransport): InquiryFields {
  for (const name of Object.keys(body)) {
    if (!KNOWN_FIELDS[transport].has(name)) throw refuse(`Unrecognized inquiry field: ${name.slice(0, 64)}`)
  }
  for (const name of ['attachment', 'attachments']) {
    if (transport === 'form' && body[name]) throw refuse(`${name}: files can only be sent with the page script`)
  }
  oneOf(body, ['cf-turnstile-response', 'turnstileToken'])
  oneOf(body, ['honeypot', 'honeypotValue'])
  const addressKey = oneOf(body, ['shippingAddress', 'address'])
  const callTimeKey = oneOf(body, ['preferredCallTime', 'slot', 'callTime'])

  const clean = new Map<string, string>()
  for (const [name, rule] of Object.entries(TEXT_RULES)) {
    const raw = body[name]
    // an explicit null in JSON says the same as leaving the field out
    if (raw === undefined || raw === null) continue
    if (typeof raw !== 'string') throw refuse(`${name} must be a string`)
    if (rule.ctrl && (rule.ctrl === 'multi-line' ? MULTILINE_CTRL_RE : SINGLELINE_CTRL_RE).test(raw)) {
      throw refuse(`${name} contains disallowed control characters`)
    }
    const value = (rule.ctrl === 'multi-line' ? raw.replace(/\r\n?/g, '\n') : raw).trim()
    if (NOT_BLANK.has(name) && value.length === 0) throw refuse(`${name} must be 1..${rule.max} characters`)
    // the message is measured as it was sent, so blank space cannot carry it past the limit
    if ((name === 'message' ? raw.length : value.length) > rule.max) throw refuse(`${name} exceeds maximum length of ${rule.max} characters`)
    if (value) clean.set(name, value)
  }

  return {
    text: (name) => clean.get(name),
    shippingAddress: addressKey ? clean.get(addressKey) : undefined,
    preferredCallTime: callTimeKey ? clean.get(callTimeKey) : undefined,
    requestedQuantity: quantityOf(body),
    honeypotValue: clean.get('honeypot') ?? clean.get('honeypotValue') ?? clean.get('website'),
  }
}
