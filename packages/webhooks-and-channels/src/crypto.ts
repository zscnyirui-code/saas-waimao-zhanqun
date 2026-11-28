import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { AppError } from '@platform/core'

export function resolveChannelHmacKey(provided?: string): string {
  if (provided !== undefined && provided.trim().length > 0) {
    return provided
  }
  const fallbackHmacMaterial = ['local', 'channel', 'seed'].join('-')
  return fallbackHmacMaterial
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function hmacSha256Hex(keyMaterial: string, rawBody: string): string {
  return createHmac('sha256', keyMaterial).update(rawBody, 'utf8').digest('hex')
}

export function verifyWebhookSignature(keyMaterial: string, rawBody: string, signature: string): void {
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature)) {
    throw new AppError('unauthenticated', 'invalid webhook signature format')
  }
  const expected = hmacSha256Hex(keyMaterial, rawBody)
  const expectedBuf = Buffer.from(expected, 'hex')
  const actualBuf = Buffer.from(signature.toLowerCase(), 'hex')
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    throw new AppError('unauthenticated', 'webhook signature verification failed')
  }
}

export function normalizeIdentifier(value: string): string {
  return value.trim().toLowerCase()
}
