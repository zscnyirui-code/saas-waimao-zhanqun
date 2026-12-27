// G6-03: a webhook signing secret is stored in tenant_webhook_endpoint.signing_secret_ref as ciphertext, encrypted with
// FIELD_ENCRYPTION_KEY and bound to the workspace and column. Rows written before this hold the secret itself and keep
// working; they are told apart by the prefix, which an issued secret (tphook_…) never has.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { fieldKey } from './payout-details.ts'

export const SEALED_WEBHOOK_SECRET_PREFIX = 'enc:v1:'

const context = (tenantId: string) => Buffer.from(`${tenantId}:tenant_webhook_endpoint:signing_secret_ref`)

/** prefix + base64url(iv | tag | ciphertext); null when there is no key, so nothing can be stored */
export function sealWebhookSecret(secret: string, tenantId: string): string | null {
  const key = fieldKey()
  if (!key) return null
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(context(tenantId))
  const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return SEALED_WEBHOOK_SECRET_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

/** The signing secret of a stored value; null when it is sealed and the key is missing or does not open it */
export function openWebhookSecret(stored: string, tenantId: string): string | null {
  if (!stored.startsWith(SEALED_WEBHOOK_SECRET_PREFIX)) return stored
  const key = fieldKey()
  if (!key) return null
  try {
    const data = Buffer.from(stored.slice(SEALED_WEBHOOK_SECRET_PREFIX.length), 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 })
    decipher.setAAD(context(tenantId))
    decipher.setAuthTag(data.subarray(12, 28))
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}
