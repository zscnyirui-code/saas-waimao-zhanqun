import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'

const BASE64_TOKEN_RE = /^[A-Za-z0-9+/=_-]{8,512}$/
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface RegisteredPushDeviceView {
  readonly id: string
  readonly label: string | null
  readonly status: 'ACTIVE' | 'EXPIRED' | 'REVOKED'
}

export function resolveConfiguredVapidPublicKey(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const key = env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim() || env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || env.VAPID_PUBLIC_KEY?.trim() || ''
  return key.length > 0 ? key : null
}

function derivePushEncryptionKey(): Buffer {
  const material = process.env.PUSH_SUBSCRIPTION_SECRET?.trim() || process.env.SESSION_SECRET?.trim() || 'platform-local-push-subscription-key-v1'
  return createHash('sha256').update(`push-sub-aes256gcm:${material}`, 'utf8').digest()
}

function encryptPushSubscriptionPayload(payload: { endpoint: string; keys: { p256dh: string; auth: string } }): Buffer {
  const key = derivePushEncryptionKey()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8')
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const authTag = cipher.getAuthTag()
  return Buffer.concat([Buffer.from('ps1:', 'utf8'), iv, authTag, encrypted])
}

function deriveDefaultDeviceLabel(rawLabel: unknown, userAgent: string | null): string | null {
  const explicit = typeof rawLabel === 'string' ? rawLabel.trim() : ''
  const candidate = explicit || summarizeUserAgent(userAgent)
  if (!candidate) return null
  let withoutCtrl = ''
  for (const ch of candidate.replace(RAW_UUID_GLOBAL_RE, 'DEV')) {
    const code = ch.charCodeAt(0)
    withoutCtrl += code < 32 || code === 127 ? ' ' : ch
  }
  const scrubbed = withoutCtrl.replace(/\s+/g, ' ').trim().slice(0, 100)
  return scrubbed.length > 0 ? scrubbed : null
}

function summarizeUserAgent(ua: string | null): string {
  if (!ua) return ''
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS Web Push (Home Screen)'
  if (/Android/i.test(ua)) return 'Android Browser Web Push'
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macOS Desktop Web Push'
  if (/Windows/i.test(ua)) return 'Windows Desktop Web Push'
  if (/Linux/i.test(ua)) return 'Linux Desktop Web Push'
  return ''
}

export function validateWebPushSubscriptionInput(
  rawBody: unknown,
  userAgent: string | null,
):
  | {
      readonly ok: true
      readonly endpoint: string
      readonly p256dh: string
      readonly auth: string
      readonly deviceLabel: string | null
    }
  | { readonly ok: false } {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) return { ok: false }
  const record = rawBody as Record<string, unknown>
  const subObj =
    record.subscription && typeof record.subscription === 'object' && !Array.isArray(record.subscription)
      ? (record.subscription as Record<string, unknown>)
      : record

  const rawEndpoint = typeof subObj.endpoint === 'string' ? subObj.endpoint.trim() : ''
  if (!rawEndpoint || rawEndpoint.length > 2048) return { ok: false }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawEndpoint)
  } catch {
    return { ok: false }
  }
  if (parsedUrl.protocol !== 'https:' || !parsedUrl.hostname || parsedUrl.username || parsedUrl.password) {
    return { ok: false }
  }

  const keysObj = subObj.keys && typeof subObj.keys === 'object' && !Array.isArray(subObj.keys) ? (subObj.keys as Record<string, unknown>) : null
  const p256dh = typeof keysObj?.p256dh === 'string' ? keysObj.p256dh.trim() : ''
  const auth = typeof keysObj?.auth === 'string' ? keysObj.auth.trim() : ''
  if (p256dh.length < 16 || p256dh.length > 256 || !BASE64_TOKEN_RE.test(p256dh)) return { ok: false }
  if (auth.length < 8 || auth.length > 128 || !BASE64_TOKEN_RE.test(auth)) return { ok: false }

  const rawLabel = record.deviceLabel ?? record.label ?? subObj.deviceLabel
  const deviceLabel = deriveDefaultDeviceLabel(rawLabel, userAgent)

  return {
    ok: true,
    endpoint: parsedUrl.toString(),
    p256dh,
    auth,
    deviceLabel,
  }
}

export type RegisterPushDeviceResult =
  | { readonly ok: true; readonly item: RegisteredPushDeviceView }
  | { readonly ok: false; readonly code: 'invalid_input' | 'forbidden' | 'conflict' }

export async function registerPushDeviceInPg(db: Db, session: AdminSession, rawBody: unknown, userAgent: string | null): Promise<RegisterPushDeviceResult> {
  const validated = validateWebPushSubscriptionInput(rawBody, userAgent)
  if (!validated.ok) {
    return { ok: false, code: 'invalid_input' }
  }

  const endpointHash = createHash('sha256').update(validated.endpoint, 'utf8').digest()
  const subscriptionEnc = encryptPushSubscriptionPayload({
    endpoint: validated.endpoint,
    keys: {
      p256dh: validated.p256dh,
      auth: validated.auth,
    },
  })

  return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const memberRes = await tx.query<{ ok: boolean }>(
      `SELECT true AS ok
         FROM membership m
         JOIN tenant t ON t.id = m.tenant_id
        WHERE m.tenant_id = $1::uuid
          AND m.user_id = $2::uuid
          AND m.status = 'ACTIVE'
          AND t.status IN ('ONBOARDING', 'ACTIVE')
        LIMIT 1`,
      [session.tenantId, session.userId],
    )
    if (!memberRes.rows[0]?.ok) {
      return { ok: false, code: 'forbidden' }
    }

    const upsertRes = await tx.query<RegisteredPushDeviceView>(
      `INSERT INTO push_subscription (tenant_id, user_id, endpoint_hash, subscription_enc, device_label, status)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, 'ACTIVE')
       ON CONFLICT (tenant_id, endpoint_hash)
       DO UPDATE SET
         subscription_enc = EXCLUDED.subscription_enc,
         device_label = COALESCE(EXCLUDED.device_label, push_subscription.device_label),
         status = 'ACTIVE'
       WHERE push_subscription.user_id = $2::uuid
       RETURNING id::text AS id, device_label AS label, status`,
      [session.tenantId, session.userId, endpointHash, subscriptionEnc, validated.deviceLabel],
    )

    const saved = upsertRes.rows[0]
    if (!saved) {
      return { ok: false, code: 'conflict' }
    }

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1::uuid, 'USER', $2::uuid, 'push_subscription.register', 'push_subscription', $3::uuid)`,
      [session.tenantId, session.userId, saved.id],
    )

    return { ok: true, item: saved }
  })
}

export async function revokePushDeviceInPg(
  db: Db,
  session: AdminSession,
  input: { readonly deviceId?: string | null; readonly endpoint?: string | null },
): Promise<{ readonly ok: true; readonly revokedId: string } | { readonly ok: false; readonly code: 'invalid_input' | 'not_found' }> {
  const cleanId = input.deviceId?.trim() ?? ''
  const cleanEndpoint = input.endpoint?.trim() ?? ''
  const hasId = cleanId.length > 0
  const hasEndpoint = cleanEndpoint.length > 0

  if (!hasId && !hasEndpoint) return { ok: false, code: 'invalid_input' }
  if (hasId && !UUID_EXACT_RE.test(cleanId)) return { ok: false, code: 'invalid_input' }

  let endpointHash: Buffer | null = null
  if (!hasId && hasEndpoint) {
    try {
      const parsed = new URL(cleanEndpoint)
      if (parsed.protocol !== 'https:') return { ok: false, code: 'invalid_input' }
      endpointHash = createHash('sha256').update(parsed.toString(), 'utf8').digest()
    } catch {
      return { ok: false, code: 'invalid_input' }
    }
  }

  return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const res = hasId
      ? await tx.query<{ id: string }>(
          `UPDATE push_subscription
              SET status = 'REVOKED'
            WHERE tenant_id = $1::uuid
              AND user_id = $2::uuid
              AND id = $3::uuid
          RETURNING id::text AS id`,
          [session.tenantId, session.userId, cleanId],
        )
      : await tx.query<{ id: string }>(
          `UPDATE push_subscription
              SET status = 'REVOKED'
            WHERE tenant_id = $1::uuid
              AND user_id = $2::uuid
              AND endpoint_hash = $3
          RETURNING id::text AS id`,
          [session.tenantId, session.userId, endpointHash],
        )

    const revoked = res.rows[0]
    if (!revoked) {
      return { ok: false, code: 'not_found' }
    }

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1::uuid, 'USER', $2::uuid, 'push_subscription.revoke', 'push_subscription', $3::uuid)`,
      [session.tenantId, session.userId, revoked.id],
    )

    return { ok: true, revokedId: revoked.id }
  })
}
