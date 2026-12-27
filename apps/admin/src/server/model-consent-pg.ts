import { AppError } from '@platform/core'
import { CONSENT_DATA_SCOPES, DEFAULT_COVERED_DOMESTIC_PROVIDERS, DEFAULT_REQUIRED_CONSENT_VERSION } from '@/app/settings/model/consent/model-consent-model'
import type { getDb } from './db'
import { labelOf, ROUTE_TASKS, readEndpoints } from './model-routing-pg'
import { callableKeys } from './platform-model-routing'
import type { AdminSession } from './session'

type Db = Awaited<ReturnType<typeof getDb>>
type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

interface ConsentRow {
  id: string | null
  doc_version: string | null
  data_levels: string[] | null
  providers: string[] | null
  signed_at: Date | string | null
  revoked_at: Date | string | null
  signed_by_name: string | null
  revoked_by_name: string | null
  role: string
  time_zone: string
}

const iso = (value: Date | string | null): string | null => (value === null ? null : new Date(value).toISOString())

async function readLatest(tx: Tx, session: AdminSession): Promise<ConsentRow> {
  const res = await tx.query<ConsentRow>(
    `SELECT c.id, c.doc_version, c.data_levels, c.providers, c.signed_at, c.revoked_at,
            s.display_name AS signed_by_name, r.display_name AS revoked_by_name, m.role, t.time_zone
       FROM membership m
       JOIN tenant t ON t.id = m.tenant_id
       LEFT JOIN LATERAL (
         SELECT * FROM cn_processing_consent x WHERE x.tenant_id = m.tenant_id
         ORDER BY (x.revoked_at IS NULL) DESC, x.signed_at DESC LIMIT 1
       ) c ON true
       LEFT JOIN user_account s ON s.id = c.signed_by
       LEFT JOIN user_account r ON r.id = c.revoked_by
      WHERE m.tenant_id = $1::uuid AND m.user_id = $2::uuid AND m.status = 'ACTIVE'`,
    [session.tenantId, session.userId],
  )
  const row = res.rows[0]
  if (!row) throw new AppError('forbidden', 'not an active member')
  return row
}

/** Per task, the registered and callable mainland China models the consent would cover */
async function domesticModels(tx: Tx, providers: readonly string[]): Promise<Record<string, string[]>> {
  const callable = await callableKeys(tx)
  const covered = (await readEndpoints(tx)).filter(
    (e) => e.enabled && e.restriction_class === 'CN_HOSTED' && callable.has(e.key) && providers.includes(e.provider),
  )
  return Object.fromEntries(Object.entries(ROUTE_TASKS).map(([task, t]) => [task, covered.filter((e) => e.modalities.includes(t.modality)).map(labelOf)]))
}

async function toPayload(tx: Tx, row: ConsentRow) {
  const role = row.role.toLowerCase()
  const providers = row.providers ?? DEFAULT_COVERED_DOMESTIC_PROVIDERS
  return {
    id: row.id,
    state: row.id === null ? 'unsigned' : row.revoked_at === null ? 'signed' : 'revoked',
    requiredVersion: DEFAULT_REQUIRED_CONSENT_VERSION,
    signedVersion: row.doc_version,
    dataLevels: row.data_levels ?? CONSENT_DATA_SCOPES,
    providers,
    domesticModels: await domesticModels(tx, providers),
    signedByName: row.signed_by_name,
    signedAt: iso(row.signed_at),
    revokedByName: row.revoked_by_name,
    revokedAt: iso(row.revoked_at),
    actorRole: role === 'owner' || role === 'admin' || role === 'viewer' ? role : 'member',
    tenantTimeZone: row.time_zone,
  }
}

async function audit(tx: Tx, action: string, consentId: string, version: string): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (app_tenant_id(), 'USER', app_user_id(), $1, 'cn_processing_consent', $2::uuid, jsonb_build_object('version', $3::text))`,
    [action, consentId, version],
  )
}

async function revoke(tx: Tx, consentId: string, version: string): Promise<void> {
  const res = await tx.query(
    'UPDATE cn_processing_consent SET revoked_at = now(), revoked_by = app_user_id() WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND revoked_at IS NULL RETURNING id',
    [consentId],
  )
  if (res.rows.length === 0) throw new AppError('conflict', 'consent already withdrawn')
  await audit(tx, 'model.consent.withdraw', consentId, version)
}

export async function readModelConsent(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => toPayload(tx, await readLatest(tx, session)))
}

/** Owner only. Always records the version, data and providers the page shows, never values taken from the request. */
export async function signModelConsent(db: Db, session: AdminSession, version: string) {
  if (version !== DEFAULT_REQUIRED_CONSENT_VERSION) throw new AppError('conflict', 'consent version is out of date')
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const current = await readLatest(tx, session)
    if (current.role !== 'OWNER') throw new AppError('forbidden', 'only the owner can sign')
    if (current.id !== null && current.doc_version !== null && current.revoked_at === null) {
      if (current.doc_version === version) return toPayload(tx, current)
      await revoke(tx, current.id, current.doc_version)
    }
    const res = await tx.query<{ id: string }>(
      `INSERT INTO cn_processing_consent (tenant_id, doc_version, data_levels, providers, signed_by)
       VALUES (app_tenant_id(), $1, $2::text[], $3::text[], app_user_id()) RETURNING id`,
      [version, [...CONSENT_DATA_SCOPES], [...DEFAULT_COVERED_DOMESTIC_PROVIDERS]],
    )
    await audit(tx, 'model.consent.sign', res.rows[0]?.id ?? '', version)
    return toPayload(tx, await readLatest(tx, session))
  })
}

/** Owner only. Withdrawing twice returns the withdrawn state. */
export async function withdrawModelConsent(db: Db, session: AdminSession, version: string) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const current = await readLatest(tx, session)
    if (current.role !== 'OWNER') throw new AppError('forbidden', 'only the owner can withdraw')
    if (current.id === null || current.doc_version === null) throw new AppError('conflict', 'nothing to withdraw')
    if (current.revoked_at !== null) return toPayload(tx, current)
    if (current.doc_version !== version) throw new AppError('conflict', 'consent changed')
    await revoke(tx, current.id, version)
    return toPayload(tx, await readLatest(tx, session))
  })
}
