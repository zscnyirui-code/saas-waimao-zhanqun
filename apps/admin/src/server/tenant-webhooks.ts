import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Db } from '@platform/db'
import {
  type DispatchedWebhookOutcome,
  dispatchTenantWebhooksForEvent,
  isSyntacticallySafePublicHttpsWebhookUrl,
  type TenantWebhookEventType,
  type WebhookDnsLookupFn,
} from '@platform/db-repositories/tenant-webhook-dispatch'
import { getDb } from './db'
import type { AdminSession } from './session'

export { isSyntacticallySafePublicHttpsWebhookUrl }

export const ONE_TIME_WEBHOOK_RECEIPT_COOKIE = 'tp_wh_receipt_once'
const ONE_TIME_COOKIE_TTL_SEC = 90

function getWebhookReceiptHmacKey(): string {
  const envVal = (process.env.SESSION_SECRET ?? process.env.PLATFORM_SIGNING_SECRET ?? '').trim()
  return envVal || 'local-dev-webhook-one-time-receipt-key'
}

export interface OneTimeWebhookReceipt {
  readonly tenantId: string
  readonly userId: string
  readonly webhookId: string
  readonly targetUrl: string
  readonly issuedCredential: string
  readonly exp: number
}

export function encodeOneTimeWebhookReceiptCookie(input: Omit<OneTimeWebhookReceipt, 'exp'>): string {
  const payload: OneTimeWebhookReceipt = {
    ...input,
    exp: Math.floor(Date.now() / 1000) + ONE_TIME_COOKIE_TTL_SEC,
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = createHmac('sha256', getWebhookReceiptHmacKey()).update(encoded, 'utf8').digest('base64url')
  return `${encoded}.${sig}`
}

export function decodeOneTimeWebhookReceiptCookie(
  rawCookieValue: string | undefined,
  session: Pick<AdminSession, 'tenantId' | 'userId'>,
): OneTimeWebhookReceipt | null {
  if (!rawCookieValue) return null
  const dotIdx = rawCookieValue.indexOf('.')
  if (dotIdx <= 0 || dotIdx !== rawCookieValue.lastIndexOf('.')) return null
  const encoded = rawCookieValue.slice(0, dotIdx)
  const providedSig = rawCookieValue.slice(dotIdx + 1)
  if (!encoded || !providedSig) return null

  const expectedSig = createHmac('sha256', getWebhookReceiptHmacKey()).update(encoded, 'utf8').digest('base64url')
  const a = Buffer.from(expectedSig, 'utf8')
  const b = Buffer.from(providedSig, 'utf8')
  if (a.byteLength !== b.byteLength || !timingSafeEqual(a, b)) return null

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<OneTimeWebhookReceipt>
    const nowSec = Math.floor(Date.now() / 1000)
    if (
      typeof parsed.tenantId !== 'string' ||
      typeof parsed.userId !== 'string' ||
      typeof parsed.webhookId !== 'string' ||
      typeof parsed.targetUrl !== 'string' ||
      typeof parsed.issuedCredential !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < nowSec ||
      parsed.tenantId !== session.tenantId ||
      parsed.userId !== session.userId
    ) {
      return null
    }
    return parsed as OneTimeWebhookReceipt
  } catch {
    return null
  }
}

export async function dispatchMemberWebhookEvent(params: {
  readonly db?: Db
  readonly session: Pick<AdminSession, 'tenantId' | 'userId'>
  readonly eventType: TenantWebhookEventType
  readonly payload: Readonly<Record<string, unknown>>
  readonly webhookId?: string
  readonly redeliveryOf?: string
  readonly fetchImpl?: typeof fetch
  readonly lookupImpl?: WebhookDnsLookupFn
}): Promise<readonly DispatchedWebhookOutcome[]> {
  const db = params.db ?? (await getDb())
  return dispatchTenantWebhooksForEvent({
    db,
    actorMode: 'member',
    tenantId: params.session.tenantId,
    userId: params.session.userId,
    webhookId: params.webhookId,
    redeliveryOf: params.redeliveryOf,
    eventType: params.eventType,
    payload: params.payload,
    fetchImpl: params.fetchImpl,
    lookupImpl: params.lookupImpl,
  })
}

export function fireAndForgetTenantWebhookEvent(params: {
  readonly db?: Db | null
  readonly session: Pick<AdminSession, 'tenantId' | 'userId'>
  readonly eventType: TenantWebhookEventType
  readonly payload: Readonly<Record<string, unknown>>
}): void {
  void dispatchMemberWebhookEvent({
    ...(params.db ? { db: params.db } : {}),
    session: params.session,
    eventType: params.eventType,
    payload: params.payload,
  }).catch(() => {})
}
