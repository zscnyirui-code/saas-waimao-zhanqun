// E2-08: the account number and bank address of a payout account are stored as ciphertext (payout_account.details_enc),
// encrypted with FIELD_ENCRYPTION_KEY and bound to the workspace. The admin writes it; the storefront reads it back only
// for a buyer with a bank transfer request into that account.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'

export interface PayoutDetails {
  readonly accountNumber: string
  readonly bankAddress: string | null
}

/** FIELD_ENCRYPTION_KEY is 32 random bytes in base64 or base64url; anything else means nothing can be stored or read */
export function fieldKey(): Buffer | null {
  const key = Buffer.from(process.env.FIELD_ENCRYPTION_KEY?.trim() ?? '', 'base64')
  return key.length === 32 ? key : null
}

const context = (tenantId: string) => Buffer.from(`${tenantId}:payout_account:details`)

/** version | iv | tag | ciphertext */
export function encryptPayoutDetails(details: PayoutDetails, key: Buffer, tenantId: string): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(context(tenantId))
  const body = Buffer.concat([cipher.update(JSON.stringify(details), 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body])
}

export function decryptPayoutDetails(sealed: Uint8Array, key: Buffer, tenantId: string): PayoutDetails {
  const data = Buffer.from(sealed)
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(1, 13), { authTagLength: 16 })
  decipher.setAAD(context(tenantId))
  decipher.setAuthTag(data.subarray(13, 29))
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(29)), decipher.final()]).toString('utf8')) as PayoutDetails
}

/** Same account number at the same bank in the same currency gives the same 32 bytes, without being a plain hash of the number.
 * The currency is part of it because one multi-currency account number is saved once per currency. */
export function payoutFingerprint(accountNumber: string, bank: string, currency: string, key: Buffer): Buffer {
  return createHmac('sha256', key).update(`${accountNumber}|${bank}|${currency}`).digest()
}
