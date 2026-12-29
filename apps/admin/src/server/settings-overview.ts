// Read model for the /settings tabs: the values the linked detail pages already store. A part the member may not read stays null.
import type { Db } from '@platform/db'
import { legalNameRows } from './company-names'
import { loadCompanyProfileForms } from './company-profile-settings'
import type { AdminSession } from './session'
import { loadMembersDirectoryApiPayloadFromDb } from './team-members-pg'
import { loadTwoFactorStatus } from './two-factor-pg'

type Names = Record<string, string | undefined>

async function loadCompany(db: Db, session: AdminSession) {
  const forms = await loadCompanyProfileForms(db, session)
  if (!forms) return null
  const rest = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      legal_names: Names | null
      legal_name: string | null
      display_name_zh: string | null
      registered_address: string | null
      time_zone: string
      founded: string | null
      products: string | null
      markets: string[] | null
    }>(
      `SELECT p.legal_names, t.legal_name, t.display_name_zh, p.registered_address, t.time_zone,
              (SELECT f.value->>'n' FROM fact f
                WHERE f.tenant_id = t.id AND f.subject_type = 'COMPANY' AND f.subject_id IS NULL AND f.attribute_key = 'founded_year'
                  AND f.status = 'CONFIRMED' AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date) LIMIT 1) AS founded,
              (SELECT string_agg(x.name_zh, ' / ') FROM
                (SELECT name_zh FROM product WHERE tenant_id = t.id AND status <> 'DISCONTINUED' ORDER BY sort_order, created_at LIMIT 5) x) AS products,
              (SELECT target_markets FROM onboarding_session WHERE tenant_id = t.id) AS markets
         FROM tenant t LEFT JOIN company_profile p ON p.tenant_id = t.id
        WHERE t.id = $1::uuid`,
      [session.tenantId],
    )
    return res.rows[0]
  })
  if (!rest) return null
  return {
    ...legalNameRows({ legal_name: rest.legal_name ?? '', display_name_zh: rest.display_name_zh, legal_names: rest.legal_names }),
    address: forms.brand.factoryAddress || (rest.registered_address ?? ''),
    email: forms.brand.contactEmail,
    phone: forms.brand.contactPhone,
    founded: rest.founded ?? '',
    timeZone: rest.time_zone,
    products: rest.products ?? '',
    markets: rest.markets ?? [],
  }
}

async function loadMembers(db: Db, session: AdminSession) {
  const directory = await loadMembersDirectoryApiPayloadFromDb(db, session)
  if (!directory) return null
  return {
    seatLimit: directory.seatLimit,
    rows: directory.members
      .filter((m) => m.status === 'ACTIVE')
      .map((m) => ({
        name: String(m.name),
        email: String(m.email),
        role: String(m.role),
        lastLoginAt: m.lastLoginAt ? String(m.lastLoginAt) : null,
        lastLoginHidden: m.lastLoginHidden === true,
      })),
  }
}

async function loadAudit(db: Db, session: AdminSession) {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const can = await tx.query("SELECT 1 WHERE app_member_can($1::uuid, 'audit.view', 'read')", [session.tenantId])
    if (!can.rows.length) return null
    const res = await tx.query<{ action: string; target_type: string | null; actor: string | null; created_at: Date | string }>(
      `SELECT a.action, a.target_type, coalesce(u.display_name, u.email, a.actor_type) AS actor, a.created_at
         FROM audit_log a LEFT JOIN user_account u ON u.id = a.actor_id
        WHERE a.tenant_id = $1::uuid
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT 20`,
      [session.tenantId],
    )
    return res.rows.map((r) => ({ action: r.action, target: r.target_type ?? '', actor: r.actor ?? '', at: new Date(r.created_at).toISOString() }))
  })
}

/** What this workspace filed for verification. RLS shows these rows to the owner only; everyone else gets null. */
async function loadKyb(db: Db, session: AdminSession) {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      legal_name: string | null
      registration_no: string | null
      license_file_name: string | null
    }>(
      `SELECT k.legal_name, k.registration_no,
              (SELECT d.file_name FROM kyb_document d
                WHERE d.tenant_id = k.tenant_id AND d.case_id = k.id AND d.doc_type = 'REGISTRATION_CERT' AND d.purged_at IS NULL
                ORDER BY d.created_at DESC LIMIT 1) AS license_file_name
         FROM kyb_case k WHERE k.tenant_id = $1::uuid`,
      [session.tenantId],
    )
    const row = res.rows[0]
    return row
      ? {
          legalName: row.legal_name,
          registrationNumber: row.registration_no,
          licenseFileName: row.license_file_name,
        }
      : null
  })
}

export async function loadSettingsOverview(db: Db, session: AdminSession) {
  const part = <T>(read: Promise<T>): Promise<T | null> =>
    read.catch((error) => {
      console.error('settings overview part failed', error)
      return null
    })
  const [company, members, audit, twoFactor, timeZone, kyb, companyAccess] = await Promise.all([
    part(loadCompany(db, session)),
    part(loadMembers(db, session)),
    part(loadAudit(db, session)),
    part(loadTwoFactorStatus(db, session)),
    part(
      db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const res = await tx.query<{ time_zone: string }>('SELECT time_zone FROM tenant WHERE id = $1::uuid', [session.tenantId])
        return res.rows[0]?.time_zone ?? 'UTC'
      }),
    ),
    part(loadKyb(db, session)),
    part(
      db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const res = await tx.query<{ read: boolean; write: boolean }>(
          "SELECT app_member_can($1::uuid, 'fact.manage', 'read') AS read, app_member_can($1::uuid, 'fact.manage', 'write') AS write",
          [session.tenantId],
        )
        return res.rows[0]?.write ? ('write' as const) : res.rows[0]?.read ? ('read' as const) : ('none' as const)
      }),
    ),
  ])
  return {
    company,
    /** what this member may do with the company profile; null when that could not be asked */
    companyAccess,
    kyb,
    members,
    audit,
    timeZone: timeZone ?? 'UTC',
    twoFactor: twoFactor && { enabled: twoFactor.enabled, codesLeft: twoFactor.recoveryCodesRemaining },
  }
}

export type SettingsOverview = Awaited<ReturnType<typeof loadSettingsOverview>>
