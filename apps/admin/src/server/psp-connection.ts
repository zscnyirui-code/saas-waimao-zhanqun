// A workspace's own payment provider connection (E2-06, E2-10, R-125). Only Airwallex can be stored today: the
// credentials are encrypted and write-only for this process, and nothing here talks to a provider, so a stored
// connection is never reported as tested, connected or live.
import { createCipheriv, randomBytes } from 'node:crypto'
import type { Db, Tx } from '@platform/db'
import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { z } from 'zod'
import { validateWhitelistReturnUrl } from '@/app/settings/payments/psp-onboarding-model'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from './api-http'
import { totpEnv } from './auth'
import { getDb } from './db'
import type { AdminSession } from './session'
import { loadTwoFactorStatus } from './two-factor-pg'

interface ConnectionRow {
  id: string
  provider: string
  mode: string
  external_account_id: string | null
  credential_last4: string | null
  live_at: Date | string | null
}

const secretSchema = z.string().trim().max(1000).optional()
const credentialsSchema = z.object({
  publicClientId: z.string().trim().min(1).max(200),
  apiSecret: secretSchema,
  webhookSecret: secretSchema,
  returnUrl: z.string().max(2000).optional(),
})
const providerSchema = z.object({ provider: z.enum(['AIRWALLEX', 'STRIPE', 'PAYPAL', 'OFFLINE_WIRE']) })

const canManage = async (tx: Tx, { tenantId }: AdminSession) =>
  (await tx.query<{ ok: boolean }>(`SELECT app_member_can($1::uuid, 'psp.manage') AS ok`, [tenantId])).rows[0]?.ok === true

const findConnections = async (tx: Tx, lock = false) =>
  (
    await tx.query<ConnectionRow>(
      `SELECT id, provider, mode, external_account_id, credential_last4, live_at
         FROM psp_connection WHERE provider = 'AIRWALLEX' AND status <> 'DISCONNECTED'${lock ? ' FOR UPDATE' : ''}`,
    )
  ).rows

const toSnapshot = (row: ConnectionRow) => ({
  id: row.id,
  provider: row.provider,
  backendConnected: true,
  b007SandboxAvailable: false,
  environment: row.mode === 'LIVE' ? 'LIVE' : 'DRAFT',
  publicClientId: row.external_account_id ?? '',
  apiSecretMask: row.credential_last4 ? `•••• •••• •••• ${row.credential_last4}` : '•••• •••• ••••',
  webhookSecretMask: '•••• •••• ••••',
  returnUrl: '', // there is nowhere to keep it yet
  liveActivatedAtIso: row.live_at ? new Date(row.live_at).toISOString() : null,
})

/** FIELD_ENCRYPTION_KEY is 32 random bytes in base64 or base64url; anything else means nothing can be stored */
function fieldKey(): Buffer | null {
  const key = Buffer.from(process.env.FIELD_ENCRYPTION_KEY?.trim() ?? '', 'base64')
  return key.length === 32 ? key : null
}

/** version | iv | tag | ciphertext, bound to the workspace and the column it belongs to */
function encryptField(plain: string, key: Buffer, context: string): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(context))
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body])
}

const last4 = (secret: string) => {
  const tail = secret.replace(/[^A-Za-z0-9]/g, '')
  return secret.length >= 8 && tail.length >= 4 ? tail.slice(-4).toUpperCase() : null
}

export async function listPspConnections(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const db = await getDb()
    const read = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      if (!(await canManage(tx, session))) return null
      const tenant = await tx.query<{ trust_level: string }>('SELECT trust_level FROM tenant WHERE id = $1', [session.tenantId])
      return { rows: await findConnections(tx), kybTier: tenant.rows[0]?.trust_level }
    })
    if (!read) return jsonFailure('forbidden')
    const { kybTier } = read
    return jsonOk({ connections: read.rows.map((row) => ({ ...toSnapshot(row), kybTier })), kybTier, backendConnected: true, b007SandboxAvailable: false })
  } catch (error) {
    return mapRouteError(error)
  }
}

/** A fresh two-factor code for every change of credentials or bank account (R-125, E2-08); null when it is good */
export async function refuseStepUp(db: Db, session: AdminSession, header: string | null): Promise<Response | null> {
  const code = header?.trim() ?? ''
  const refuse = (reason: string, status?: number) => jsonFailure('forbidden', status, { reason })
  // Asked first: verifying without an authenticator records a failed sign-in step, and five lock the member out
  if (!(await loadTwoFactorStatus(db, session)).enabled) return refuse('two_factor_required')
  if (!code) return refuse('step_up_required')
  if (!/^\d{6}$/.test(code)) return refuse('step_up_failed')
  const result = await verifyMerchantTotpFactorInDb(db, { userId: session.userId, tenantId: session.tenantId, code, env: totpEnv() })
  if (result.verified) return null
  if (result.reason === 'locked') return refuse('step_up_locked', 429)
  return refuse('step_up_failed')
}

export async function savePspConnection(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const { session, body } = gated
    const db = await getDb()

    const current = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) =>
      (await canManage(tx, session)) ? { row: (await findConnections(tx))[0] } : null,
    )
    if (!current) return jsonFailure('forbidden')

    const chosen = providerSchema.safeParse(body)
    if (!chosen.success) return jsonFailure('invalid_input')
    if (chosen.data.provider !== 'AIRWALLEX') return jsonFailure('precondition_failed', undefined, { reason: 'provider_not_available' })
    const parsed = credentialsSchema.safeParse(body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const { publicClientId, apiSecret, webhookSecret, returnUrl } = parsed.data
    if (returnUrl && !validateWhitelistReturnUrl(returnUrl).ok) return jsonFailure('invalid_input')
    // Secrets belong to one provider account: a first save or another client ID needs both of them
    const lacksSecrets = (row: ConnectionRow | undefined) => row?.external_account_id !== publicClientId && !(apiSecret && webhookSecret)
    if (lacksSecrets(current.row)) return jsonFailure('invalid_input')
    const key = fieldKey()
    if (!key) return jsonFailure('external_unavailable', 503)

    const refused = await refuseStepUp(db, session, request.headers.get('x-step-up-code'))
    if (refused) return refused

    const context = (field: string) => `${session.tenantId}:AIRWALLEX:${field}`
    const credentials = apiSecret ? encryptField(apiSecret, key, context('api_secret')) : null
    const hook = webhookSecret ? encryptField(webhookSecret, key, context('webhook_secret')) : null

    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      if (!(await canManage(tx, session))) return jsonFailure('forbidden')
      const stored = (await findConnections(tx, true))[0]
      if (lacksSecrets(stored)) return jsonFailure('invalid_input')
      let id = stored?.id
      const created = !id
      if (!id) {
        const inserted = await tx.query<{ id: string }>(
          `INSERT INTO psp_connection (tenant_id, provider, adapter, external_account_id, credentials_enc, webhook_secret_enc, credential_last4, connected_by)
           VALUES ($1::uuid, 'AIRWALLEX', 'DIRECT', $2, $3, $4, $5, $6::uuid) RETURNING id`,
          [session.tenantId, publicClientId, credentials, hook, last4(apiSecret ?? ''), session.userId],
        )
        id = inserted.rows[0]?.id
      } else {
        // The ciphertext columns are write-only for this role, so a kept secret is simply not mentioned
        await tx.query('UPDATE psp_connection SET external_account_id = $2 WHERE id = $1::uuid', [id, publicClientId])
        if (credentials) {
          await tx.query('UPDATE psp_connection SET credentials_enc = $2, credential_last4 = $3 WHERE id = $1::uuid', [id, credentials, last4(apiSecret ?? '')])
        }
        if (hook) await tx.query('UPDATE psp_connection SET webhook_secret_enc = $2 WHERE id = $1::uuid', [id, hook])
      }
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, 'psp.connection_saved', 'psp_connection', $3::uuid, $4::jsonb)`,
        [
          session.tenantId,
          session.userId,
          id,
          JSON.stringify({ provider: 'AIRWALLEX', created, apiSecretChanged: !!apiSecret, webhookSecretChanged: !!webhookSecret }),
        ],
      )
      const row = (await findConnections(tx))[0]
      const tenant = await tx.query<{ trust_level: string }>('SELECT trust_level FROM tenant WHERE id = $1', [session.tenantId])
      return row ? jsonOk({ connection: { ...toSnapshot(row), kybTier: tenant.rows[0]?.trust_level } }) : jsonFailure('external_unavailable', 503)
    })
  } catch (error) {
    return mapRouteError(error)
  }
}

/** Sandbox test and go-live both need the provider to have confirmed the credentials, which cannot happen yet */
export async function refuseUnconfirmedPspAction(request: Request, id: string, action: 'sandbox-test' | 'go-live'): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const { session } = gated
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      if (!(await canManage(tx, session))) return jsonFailure('forbidden')
      if (!isValidUuid(id) || !(await findConnections(tx)).some((row) => row.id === id)) return jsonFailure('not_found')
      return action === 'go-live'
        ? jsonFailure('precondition_failed', undefined, { reason: 'provider_not_connected' })
        : jsonFailure('external_unavailable', 503, { reason: 'provider_not_connected', b007SandboxAvailable: false })
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
