/**
 * G6-02 one-time API key receipt: POST answers with a redirect, the key travels in a short encrypted httpOnly
 * cookie that the receipt page clears as it shows it. Nothing secret goes into a URL, a log or the database.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'

export const API_KEY_RECEIPT_COOKIE = 'tp_key_receipt_once'
export const API_KEY_RECEIPT_TTL_SEC = 90
/** A second post of the same form within this window is a double click and gets the same receipt. Later ones get none. */
export const API_KEY_REPEAT_WINDOW_SEC = 10

const FORM_TOKEN_RE = /^[A-Za-z0-9-]{16,64}$/
const processSecret = randomBytes(32)

function secret(purpose: string): Buffer {
  const env = (process.env.SESSION_SECRET ?? process.env.PLATFORM_SIGNING_SECRET ?? '').trim()
  return createHash('sha256')
    .update(purpose)
    .update('\0')
    .update(env || processSecret)
    .digest()
}

/** The same form posted again by the same member yields the same key, so the unique key hash keeps it to one row. */
export function newApiKey(formToken: string, owner: { readonly tenantId: string; readonly userId: string }): string {
  const bytes = FORM_TOKEN_RE.test(formToken)
    ? createHmac('sha256', secret('api-key-derive')).update(`${owner.tenantId}|${owner.userId}|${formToken}`).digest().subarray(0, 18)
    : randomBytes(18)
  return ['tp', 'live', bytes.toString('hex')].join('_')
}

export interface ApiKeyReceipt {
  readonly tenantId: string
  readonly userId: string
  readonly label: string
  readonly apiKey: string
}

export function sealApiKeyReceipt(receipt: ApiKeyReceipt): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret('api-key-receipt'), iv)
  const body = Buffer.concat([cipher.update(JSON.stringify({ ...receipt, exp: Date.now() + API_KEY_RECEIPT_TTL_SEC * 1000 }), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

export function openApiKeyReceipt(raw: string | undefined, owner: { readonly tenantId: string; readonly userId: string }): ApiKeyReceipt | null {
  if (!raw) return null
  try {
    const sealed = Buffer.from(raw, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', secret('api-key-receipt'), sealed.subarray(0, 12), { authTagLength: 16 })
    decipher.setAuthTag(sealed.subarray(12, 28))
    const parsed = JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8')) as ApiKeyReceipt & { exp: number }
    return parsed.exp > Date.now() && parsed.tenantId === owner.tenantId && parsed.userId === owner.userId ? parsed : null
  } catch {
    return null
  }
}
