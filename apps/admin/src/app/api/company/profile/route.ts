// B3-01 / ADM-SETTINGS-PROFILE-SAVE: read and persist real PostgreSQL company_profile + B2 COMPANY numeric facts.
import { randomUUID } from 'node:crypto'
import { type FactValue, factValueSchema } from '@platform/core'
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { soleLatinName } from '@/server/buyer-seller-name'
import { loadCompanyNames, refreshCompanyNameInDrafts } from '@/server/company-names'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const putCompanyProfileSchema = z.strictObject({
  companyName: z.string().trim().min(1).max(160),
  // left out: the stored English name stays; empty: only the one name is kept
  companyNameEn: z.string().trim().max(160).optional(),
  registeredAddress: z.string().trim().min(1).max(300),
  // a number left empty records nothing; it never removes a fact confirmed before
  employeeCount: z.number().int().min(1).max(2_000_000).nullish(),
  foundedYear: z
    .number()
    .int()
    .min(1800)
    .refine((year) => year <= new Date().getUTCFullYear() + 1)
    .nullish(),
})

function pickLocalizedCompanyName(legalNames: unknown, shortNames: unknown, tenantDisplayZh: string | null, tenantLegal: string | null): string {
  const fromMap = (candidate: unknown): string => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return ''
    const rec = candidate as Record<string, unknown>
    for (const key of ['zh-CN', 'en', 'vi']) {
      const val = rec[key]
      if (typeof val === 'string' && val.trim().length > 0) return val.trim()
    }
    for (const val of Object.values(rec)) {
      if (typeof val === 'string' && val.trim().length > 0) return val.trim()
    }
    return ''
  }
  return fromMap(legalNames) || fromMap(shortNames) || (tenantDisplayZh?.trim() ?? '') || (tenantLegal?.trim() ?? '')
}

/** What the English name field shows: the name kept beside the other, or the only one when it is in Latin letters */
function englishName(legalNames: Readonly<Record<string, unknown>> | null | undefined): string {
  const { 'zh-CN': zh, en } = legalNames ?? {}
  return typeof zh === 'string' && typeof en === 'string' && en !== zh ? en : soleLatinName(legalNames)
}

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const db = await getDb()
    const profile = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const perm = await tx.query<{ ok: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', 'read') AS ok", [session.tenantId])
      if (!perm.rows[0]?.ok) return 'forbidden' as const

      const identityRes = await tx.query<{
        legal_name: string | null
        display_name_zh: string | null
        legal_names: unknown
        short_names: unknown
        registered_address: string | null
        factory_address: string | null
        updated_at: Date | string | null
      }>(
        `SELECT t.legal_name,
                t.display_name_zh,
                p.legal_names,
                p.short_names,
                p.registered_address,
                p.factory_address,
                coalesce(p.updated_at, t.updated_at) AS updated_at
           FROM tenant t
           LEFT JOIN company_profile p ON p.tenant_id = t.id
          WHERE t.id = $1::uuid`,
        [session.tenantId],
      )
      const row = identityRes.rows[0]
      if (!row) return 'forbidden' as const

      const factsRes = await tx.query<{ attribute_key: 'founded_year' | 'employee_count'; value: unknown }>(
        `SELECT attribute_key, value
           FROM fact
          WHERE tenant_id = $1::uuid
            AND subject_type = 'COMPANY'
            AND subject_id IS NULL
            AND attribute_key IN ('founded_year', 'employee_count')
            AND status = 'CONFIRMED'
            AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)
            AND value->>'t' = 'number'`,
        [session.tenantId],
      )

      let employeeCount: number | null = null
      let foundedYear: number | null = null
      for (const f of factsRes.rows) {
        const parsed = factValueSchema.safeParse(f.value)
        if (parsed.success && parsed.data.t === 'number') {
          const n = Math.trunc((parsed.data as Extract<FactValue, { t: 'number' }>).n)
          if (f.attribute_key === 'employee_count') employeeCount = n
          if (f.attribute_key === 'founded_year') foundedYear = n
        }
      }

      return {
        companyName: pickLocalizedCompanyName(row.legal_names, row.short_names, row.display_name_zh, row.legal_name),
        companyNameEn: englishName(row.legal_names as Record<string, unknown> | null),
        registeredAddress: row.registered_address ?? '',
        // offered as a starting value on the screen only; the public one, kept apart from the registered one
        factoryAddress: row.factory_address ?? '',
        employeeCount,
        foundedYear,
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      }
    })

    if (profile === 'forbidden') return jsonFailure('forbidden')
    return jsonOk({ profile })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const parsed = putCompanyProfileSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const { companyName, companyNameEn, registeredAddress, employeeCount, foundedYear } = parsed.data
    const db = await getDb()

    const saved = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const perm = await tx.query<{ ok: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', 'write') AS ok", [session.tenantId])
      if (!perm.rows[0]?.ok) return 'forbidden' as const

      const existingProfile = await tx.query<{ legal_names: Record<string, string> | null }>(
        'SELECT legal_names FROM company_profile WHERE tenant_id = $1::uuid FOR UPDATE',
        [session.tenantId],
      )
      const currentNames =
        existingProfile.rows[0]?.legal_names && typeof existingProfile.rows[0].legal_names === 'object' ? existingProfile.rows[0].legal_names : {}
      // the field still holding the company's one name follows a rename in Latin letters
      const sole = soleLatinName(currentNames)
      let english = companyNameEn ?? englishName(currentNames)
      if (english === sole && !/\p{Script=Han}/u.test(companyName)) english = ''
      const nextLegalNames = {
        ...currentNames,
        'zh-CN': companyName,
        en: english || companyName,
      }

      const namesBefore = await loadCompanyNames(tx)
      const upserted = await tx.query<{ updated_at: Date | string }>(
        `INSERT INTO company_profile (tenant_id, legal_names, registered_address)
         VALUES ($1::uuid, $2::jsonb, $3)
         ON CONFLICT (tenant_id) DO UPDATE
           SET legal_names = EXCLUDED.legal_names,
               registered_address = EXCLUDED.registered_address
         RETURNING updated_at`,
        [session.tenantId, JSON.stringify(nextLegalNames), registeredAddress],
      )

      // generated headings and titles of the draft follow, as on a save of /content/brand
      const namesAfter = await loadCompanyNames(tx)
      const drafts = namesBefore && namesAfter ? await refreshCompanyNameInDrafts(tx, session, namesBefore, namesAfter) : undefined

      const upsertConfirmedNumericFact = async (attributeKey: 'employee_count' | 'founded_year', numericValue: number) => {
        const currentConfirmed = await tx.query<{ id: string; value: unknown }>(
          `SELECT id::text AS id, value
             FROM fact
            WHERE tenant_id = $1::uuid
              AND subject_type = 'COMPANY'
              AND subject_id IS NULL
              AND attribute_key = $2
              AND status = 'CONFIRMED'
            FOR UPDATE`,
          [session.tenantId, attributeKey],
        )
        const existing = currentConfirmed.rows[0]
        if (existing) {
          const parsedVal = factValueSchema.safeParse(existing.value)
          if (parsedVal.success && parsedVal.data.t === 'number' && Math.trunc(parsedVal.data.n) === numericValue) {
            return existing.id
          }
          await tx.query("UPDATE fact SET status = 'SUPERSEDED', updated_at = now() WHERE id = $1::uuid", [existing.id])
        }
        const factId = randomUUID()
        await tx.query(
          `INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, unit, origin, status, confirmed_by, confirmed_at, supersedes_id)
           VALUES ($1::uuid, $2::uuid, 'COMPANY', NULL, $3, $4::jsonb, NULL, 'OWNER_INPUT', 'CONFIRMED', $5::uuid, now(), $6::uuid)`,
          [factId, session.tenantId, attributeKey, JSON.stringify({ t: 'number', n: numericValue }), session.userId, existing?.id ?? null],
        )
        return factId
      }

      if (employeeCount != null) await upsertConfirmedNumericFact('employee_count', employeeCount)
      if (foundedYear != null) await upsertConfirmedNumericFact('founded_year', foundedYear)
      // what is on record after this save, so an emptied field shows the value that stayed
      const onRecord = await tx.query<{ attribute_key: string; n: string }>(
        `SELECT attribute_key, value->>'n' AS n
           FROM fact
          WHERE tenant_id = $1::uuid AND subject_type = 'COMPANY' AND subject_id IS NULL
            AND attribute_key IN ('founded_year', 'employee_count') AND status = 'CONFIRMED'
            AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)
            AND value->>'t' = 'number'`,
        [session.tenantId],
      )
      const recorded = (key: string) => {
        const row = onRecord.rows.find((r) => r.attribute_key === key)
        return row ? Math.trunc(Number(row.n)) : null
      }

      const auditRes = await tx.query<{ id: string }>(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, 'brand.company_identity.set', 'company_profile', $1::uuid, $3::jsonb)
         RETURNING id::text AS id`,
        [
          session.tenantId,
          session.userId,
          JSON.stringify({
            fields: [
              'companyName',
              ...(companyNameEn !== undefined ? ['companyNameEn'] : []),
              'registeredAddress',
              ...(employeeCount != null ? ['employeeCount'] : []),
              ...(foundedYear != null ? ['foundedYear'] : []),
            ],
          }),
        ],
      )

      const shownEnglish = englishName(nextLegalNames)
      return {
        profile: {
          companyName,
          // what the field holds now, so that the next save does not bring an old name back
          ...(companyNameEn !== undefined || shownEnglish ? { companyNameEn: shownEnglish } : {}),
          registeredAddress,
          employeeCount: recorded('employee_count'),
          foundedYear: recorded('founded_year'),
        },
        receiptId: auditRes.rows[0]?.id ?? session.tenantId,
        ...(drafts?.lockedPages.length ? { lockedPages: drafts.lockedPages } : {}),
        updatedAt: new Date(upserted.rows[0]?.updated_at ?? Date.now()).toISOString(),
      }
    })

    if (saved === 'forbidden') return jsonFailure('forbidden')
    return jsonOk(saved)
  } catch (error) {
    return mapRouteError(error)
  }
}

export { PATCH } from '../brand-profile/route'
