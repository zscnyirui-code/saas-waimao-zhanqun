// B3-03 · company_profile.contacts is private draft data. Access below is for
// authenticated merchant workflows, never for a buyer-supplied tenant ID.
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

export type CompanyContactKind = 'email' | 'phone' | 'whatsapp' | 'wechat' | 'address'
export type CompanyContacts = Readonly<Partial<Record<CompanyContactKind, { readonly value: string; readonly public: boolean }>>>
type PublishableContacts = Readonly<Partial<Record<CompanyContactKind, string>>>
type Member = { readonly tenantId: string; readonly userId: string }

function context(member: Member) {
  return { tenantId: assertUuidInput(member.tenantId, 'tenantId'), userId: assertUuidInput(member.userId, 'userId'), actor: 'MEMBER' as const }
}

async function authorize(tx: Tx, tenantId: string, mode: 'read' | 'write') {
  const permissions = await tx.query<{ ok: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', $2) AS ok", [tenantId, mode])
  if (!permissions.rows[0]?.ok) throw new AppError('forbidden', 'Company contacts access is not permitted')
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)

function encodeContacts(contacts: CompanyContacts): string {
  if (!isObject(contacts)) throw new AppError('invalid_input', 'Expected a company contact map')
  // Rebuild from allowlisted fields instead of relying on JSON.stringify's
  // handling of undefined/non-JSON values or a caller's truthy public flag.
  const clean: Record<string, { value: string; public: boolean }> = {}
  for (const [kind, entry] of Object.entries(contacts)) {
    if (
      !['email', 'phone', 'whatsapp', 'wechat', 'address'].includes(kind) ||
      !isObject(entry) ||
      Object.keys(entry).some((key) => key !== 'value' && key !== 'public') ||
      typeof entry.value !== 'string' ||
      !entry.value.trim() ||
      typeof entry.public !== 'boolean'
    ) {
      throw new AppError('invalid_input', 'Invalid company contact entry')
    }
    clean[kind] = { value: entry.value, public: entry.public }
  }
  return JSON.stringify(clean)
}

export function createCompanyContactsRepository(db: Db) {
  return {
    async get(member: Member): Promise<CompanyContacts> {
      const ctx = context(member)
      return db.asTenant({ ...ctx, readOnly: true }, async (tx) => {
        await authorize(tx, ctx.tenantId, 'read')
        const { rows } = await tx.query<{ contacts: CompanyContacts }>('SELECT contacts FROM company_profile WHERE tenant_id = $1::uuid', [ctx.tenantId])
        return rows[0]?.contacts ?? {}
      })
    },

    /** Replace contacts as a set ({} clears them); leave all other draft fields unchanged. */
    async replace(member: Member, contacts: CompanyContacts): Promise<void> {
      const ctx = context(member)
      await db.asTenant(ctx, async (tx) => {
        await authorize(tx, ctx.tenantId, 'write')
        const document = encodeContacts(contacts)
        // Consult the same migrated validator as the table CHECK (E.164, normalized email, etc.)
        // before writing so a constraint error containing the whole row isn't used for validation.
        const { rows } = await tx.query<{ ok: boolean }>('SELECT b_contacts_ok($1::jsonb) AS ok', [document])
        if (!rows[0]?.ok) throw new AppError('invalid_input', 'Invalid company contact details')
        await tx.query(
          `INSERT INTO company_profile (tenant_id,contacts) VALUES ($1::uuid,$2::jsonb)
           ON CONFLICT (tenant_id) DO UPDATE SET contacts = EXCLUDED.contacts`,
          [ctx.tenantId, document],
        )
        await insertAuditLog(tx, {
          tenantId: ctx.tenantId,
          actor: { type: 'USER', id: ctx.userId },
          action: 'brand.contacts.set',
          targetType: 'company_profile',
          targetId: ctx.tenantId,
        })
      })
    },

    /** Projection for the merchant's publication workflow, not a live storefront read of drafts. */
    async forPublication(member: Member): Promise<PublishableContacts> {
      const ctx = context(member)
      return db.asTenant({ ...ctx, readOnly: true }, async (tx) => {
        await authorize(tx, ctx.tenantId, 'read')
        const { rows } = await tx.query<{ visible: PublishableContacts }>(
          `SELECT coalesce(jsonb_object_agg(item.key, item.value->'value'), '{}'::jsonb) AS visible
           FROM company_profile AS p CROSS JOIN LATERAL jsonb_each(p.contacts) AS item
           WHERE p.tenant_id = $1::uuid AND item.value->'public' = 'true'::jsonb`,
          [ctx.tenantId],
        )
        return rows[0]?.visible ?? {}
      })
    },
  }
}
