// B3-01 identity fields in migration 0350. Addresses are internal company
// profile data, distinct from B3-03 contacts a merchant elects to publish.
import { AppError, isSiteLocale } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

type Member = { readonly tenantId: string; readonly userId: string }
export type CompanyIdentity = {
  readonly legalNames: Readonly<Record<string, string>>
  readonly shortNames: Readonly<Record<string, string>>
  readonly registeredAddress: string | null
  readonly factoryAddress: string | null
}

function memberContext(member: Member) {
  return { tenantId: assertUuidInput(member.tenantId, 'tenantId'), userId: assertUuidInput(member.userId, 'userId'), actor: 'MEMBER' as const }
}

async function authorize(tx: Tx, tenantId: string, mode: 'read' | 'write') {
  const { rows } = await tx.query<{ ok: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', $2) AS ok", [tenantId, mode])
  if (!rows[0]?.ok) throw new AppError('forbidden', 'Company identity access is not permitted')
}

function nameMap(input: Readonly<Record<string, string>>): string {
  if (input === null || typeof input !== 'object' || (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null))
    throw new AppError('invalid_input', 'Expected a localized company name map')
  const entries = Object.entries(input)
  for (const [locale, name] of entries) {
    if (!isSiteLocale(locale) || typeof name !== 'string' || !name.trim()) throw new AppError('invalid_input', 'Invalid localized company name')
  }
  return JSON.stringify(Object.fromEntries(entries))
}

function nullableAddress(value: string | null): string | null {
  if (value !== null && (typeof value !== 'string' || !value.trim())) throw new AppError('invalid_input', 'Company address must be nonblank or null')
  return value
}

/** Authenticated merchant profile editing only. No buyer access or publication is implied. */
export function createCompanyIdentityRepository(db: Db) {
  return {
    async get(member: Member): Promise<CompanyIdentity | null> {
      const ctx = memberContext(member)
      return db.asTenant({ ...ctx, readOnly: true }, async (tx) => {
        await authorize(tx, ctx.tenantId, 'read')
        const { rows } = await tx.query<CompanyIdentity>(
          `SELECT legal_names AS "legalNames", short_names AS "shortNames",
             registered_address AS "registeredAddress", factory_address AS "factoryAddress"
           FROM company_profile WHERE tenant_id = $1::uuid`,
          [ctx.tenantId],
        )
        return rows[0] ?? null
      })
    },

    /** Replace exactly the two name maps and two addresses. Unrelated profile and B2 facts remain untouched. */
    async replace(member: Member, identity: CompanyIdentity): Promise<void> {
      const ctx = memberContext(member)
      await db.asTenant(ctx, async (tx) => {
        await authorize(tx, ctx.tenantId, 'write')
        await tx.query(
          `INSERT INTO company_profile (tenant_id, legal_names, short_names, registered_address, factory_address)
           VALUES ($1::uuid, $2::jsonb, $3::jsonb, $4, $5)
           ON CONFLICT (tenant_id) DO UPDATE SET legal_names = EXCLUDED.legal_names, short_names = EXCLUDED.short_names,
             registered_address = EXCLUDED.registered_address, factory_address = EXCLUDED.factory_address`,
          [
            ctx.tenantId,
            nameMap(identity.legalNames),
            nameMap(identity.shortNames),
            nullableAddress(identity.registeredAddress),
            nullableAddress(identity.factoryAddress),
          ],
        )
        await insertAuditLog(tx, {
          tenantId: ctx.tenantId,
          actor: { type: 'USER', id: ctx.userId },
          action: 'brand.company_identity.set',
          targetType: 'company_profile',
          targetId: ctx.tenantId,
        })
      })
    },
  }
}
