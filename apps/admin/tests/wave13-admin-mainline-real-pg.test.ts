// Wave 13 real PostgreSQL / PGlite end-to-end verification + two-tenant A/B isolation:
// Covers:
//   1) Track 2 #108 (/api/company/profile GET & PUT + /api/company/numeric-facts readback + VIEWER 403 + A/B tenant isolation)
//   2) Track 2 #103 (/api/notifications/preferences GET & PUT + user_account.time_zone + effective readback + A/B isolation)
//   3) Track 2 #095 & #110 (/api/auth/sessions GET, DELETE /api/auth/sessions/[id], DELETE /api/auth/sessions?scope=others, /api/auth/passkeys GET rpId & Base64URL userId)
//   4) Track 2 #017 (/api/crm/contacts GET with teamMembers/handoffFrom, /api/crm/contacts/[id] detail timeline, /api/crm/contacts/[id]/handoff POST + A/B isolation)
//   5) Track 2 #040 (/api/merchant/inquiry-rules GET & PUT, /api/merchant/suppressions GET + A/B isolation)

import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createMerchantSessionInDb } from '@platform/db-repositories/merchant-auth-pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({
  db: null as Db | null,
  session: null as { tenantId: string; userId: string } | null,
  cookieToken: '',
}))

vi.mock('@/server/db', () => ({ getDb: async () => state.db }))
vi.mock('@/server/session', () => ({
  currentSession: async () => state.session,
  requireSession: async () => {
    if (!state.session) throw new Error('unauthenticated')
    return state.session
  },
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => (state.cookieToken ? { value: state.cookieToken } : undefined),
    delete: () => {
      state.cookieToken = ''
    },
  }),
}))

import { GET as getPasskeys } from '@/app/api/auth/passkeys/route'
import { DELETE as revokeOneSession } from '@/app/api/auth/sessions/[sessionId]/route'
import { GET as getAuthSessions, DELETE as revokeOtherSessions } from '@/app/api/auth/sessions/route'
import { GET as getNumericFacts } from '@/app/api/company/numeric-facts/route'
import { GET as getCompanyProfile, PUT as putCompanyProfile } from '@/app/api/company/profile/route'
import { POST as postContactHandoff } from '@/app/api/crm/contacts/[contactId]/handoff/route'
import { GET as getContactDetail } from '@/app/api/crm/contacts/[contactId]/route'
import { GET as listContacts } from '@/app/api/crm/contacts/route'
import { GET as getInquiryRules, PUT as putInquiryRules } from '@/app/api/merchant/inquiry-rules/route'
import { GET as getSuppressions } from '@/app/api/merchant/suppressions/route'
import { GET as getEffectiveNotifyPref } from '@/app/api/notifications/preferences/effective/route'
import { GET as getBatchNotifyPrefs, PUT as putBatchNotifyPrefs } from '@/app/api/notifications/preferences/route'

const ORIGIN = 'https://admin.residential-agent.com'
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const jsonReq = (path: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'admin.residential-agent.com',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })

const getReq = (path: string) =>
  new Request(`${ORIGIN}${path}`, {
    method: 'GET',
    headers: {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'admin.residential-agent.com',
    },
  })

describe('Wave 13 admin mainline PostgreSQL routes & two-tenant A/B isolation', () => {
  let tdb: TestDb
  const tenantA = randomUUID()
  const tenantB = randomUUID()
  const ownerA = randomUUID()
  const salesA = randomUUID()
  const viewerA = randomUUID()
  const ownerB = randomUUID()
  let salesMembershipA = ''
  let ownerMembershipA = ''
  let contactA = ''
  let tokenA1 = ''
  let sessionIdA2 = ''

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://fixture.invalid/wave13')
    tdb = await createTestDb()
    const adminDb = createEntryDb(tdb.appDriver, 'admin')
    state.db = adminDb

    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tid, slug, name] of [
        [tenantA, 'wave13-a', 'Alpha Precision Ltd'],
        [tenantB, 'wave13-b', 'Bravo Industrial Ltd'],
      ] as const) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           SELECT $1, $2, $3, $3, 'SG', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
          [tid, slug, name],
        )
      }
      for (const [uid, email, name] of [
        [ownerA, 'owner-a@wave13.test', 'Owner Alpha'],
        [salesA, 'sales-a@wave13.test', 'Sales Alpha'],
        [viewerA, 'viewer-a@wave13.test', 'Viewer Alpha'],
        [ownerB, 'owner-b@wave13.test', 'Owner Bravo'],
      ] as const) {
        await tx.query("INSERT INTO user_account (id, email, display_name, time_zone) VALUES ($1, $2, $3, 'UTC')", [uid, email, name])
      }
      const mOwnerRes = await tx.query<{ id: string }>(
        "INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE') RETURNING id::text AS id",
        [tenantA, ownerA],
      )
      ownerMembershipA = mOwnerRes.rows[0]?.id ?? ''
      const mSalesRes = await tx.query<{ id: string }>(
        "INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE') RETURNING id::text AS id",
        [tenantA, salesA],
      )
      salesMembershipA = mSalesRes.rows[0]?.id ?? ''
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'VIEWER', 'ACTIVE')", [tenantA, viewerA])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantB, ownerB])

      const coRes = await tx.query<{ id: string }>(
        "INSERT INTO company (tenant_id, name, country, source, created_by) VALUES ($1, 'Hansa Solar GmbH', 'DE', 'MANUAL', $2) RETURNING id::text AS id",
        [tenantA, ownerA],
      )
      const companyId = coRes.rows[0]?.id ?? ''
      const cRes = await tx.query<{ id: string }>(
        `INSERT INTO contact (tenant_id, company_id, name, email, country, source, created_by)
         VALUES ($1, $2::uuid, 'Lukas Weber', 'lukas@hansasolar.de', 'DE', 'MANUAL', $3)
         RETURNING id::text AS id`,
        [tenantA, companyId, ownerA],
      )
      contactA = cRes.rows[0]?.id ?? ''

      await tx.query(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_company, buyer_country, subject, message, status, assignee_id, contact_id)
         VALUES ($1, 'MANUAL', 'Lukas Weber', 'lukas@hansasolar.de', 'Hansa Solar GmbH', 'DE', '500W Panel RFQ', 'Need CIF Hamburg pricing for 2000 units.', 'NEW', $2, $3::uuid)`,
        [tenantA, ownerA, contactA],
      )

      await tx.query("INSERT INTO suppression_list (tenant_id, email, reason, created_by) VALUES ($1, 'bounce@legacy.de', 'MANUAL', $2)", [tenantA, ownerA])
    })

    const s1 = await createMerchantSessionInDb(adminDb, {
      userId: ownerA,
      preferredTenantId: tenantA,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Chrome/126',
    })
    tokenA1 = s1.token
    const s2 = await createMerchantSessionInDb(adminDb, {
      userId: ownerA,
      preferredTenantId: tenantA,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Version/17.5 Safari/605',
    })
    sessionIdA2 = s2.sessionId
    await createMerchantSessionInDb(adminDb, {
      userId: ownerA,
      preferredTenantId: tenantA,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/127',
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('persists company profile + B2 numeric facts, notification preferences + timeZone, sessions/passkeys, CRM handoff, and inquiry rules with strict A/B tenant isolation', async () => {
    // 1) #108 Company Profile save + readback + numericFacts + VIEWER forbidden + Tenant B isolation
    state.session = { tenantId: tenantA, userId: ownerA }
    const putProfRes = await putCompanyProfile(
      jsonReq('/api/company/profile', 'PUT', {
        companyName: 'Alpha Optoelectronics Pte Ltd',
        registeredAddress: '88 Science Park Drive, Singapore',
        employeeCount: 240,
        foundedYear: 2012,
      }),
    )
    expect(putProfRes.status).toBe(200)
    const getProfRes = await getCompanyProfile()
    expect(getProfRes.status).toBe(200)
    expect((await getProfRes.json()).profile).toMatchObject({
      companyName: 'Alpha Optoelectronics Pte Ltd',
      registeredAddress: '88 Science Park Drive, Singapore',
      employeeCount: 240,
      foundedYear: 2012,
    })
    const factsJson = await (await getNumericFacts()).json()
    expect(factsJson.numericFacts).toMatchObject({
      employee_count: { t: 'number', n: 240 },
      founded_year: { t: 'number', n: 2012 },
    })

    state.session = { tenantId: tenantA, userId: viewerA }
    expect(
      (
        await putCompanyProfile(
          jsonReq('/api/company/profile', 'PUT', {
            companyName: 'Blocked',
            registeredAddress: 'Blocked',
            employeeCount: 10,
            foundedYear: 2020,
          }),
        )
      ).status,
    ).toBe(403)

    state.session = { tenantId: tenantB, userId: ownerB }
    const profB = (await (await getCompanyProfile()).json()).profile
    expect(profB.companyName).toBe('Bravo Industrial Ltd')
    expect(profB.registeredAddress).toBe('')
    expect(profB.employeeCount).toBeNull()

    // 2) #103 Batch Notification Preferences + timeZone + effective readback + A/B isolation
    state.session = { tenantId: tenantA, userId: ownerA }
    const putPrefRes = await putBatchNotifyPrefs(
      jsonReq('/api/notifications/preferences', 'PUT', {
        timeZone: 'Asia/Singapore',
        preferences: [
          { eventType: 'inquiry.received', channels: ['IN_APP', 'EMAIL', 'WEB_PUSH'], digest: false },
          { eventType: 'wallet.low_balance', channels: ['IN_APP'], digest: true },
        ],
      }),
    )
    expect(putPrefRes.status).toBe(200)
    const eff1 = await (await getEffectiveNotifyPref(getReq('/api/notifications/preferences/effective?eventType=inquiry.received'))).json()
    expect(eff1.preference).toMatchObject({
      channels: ['EMAIL', 'WEB_PUSH'],
      digest: false,
      timeZone: 'Asia/Singapore',
    })
    const eff2 = await (await getEffectiveNotifyPref(getReq('/api/notifications/preferences/effective?eventType=wallet.low_balance'))).json()
    expect(eff2.preference).toMatchObject({
      channels: [],
      digest: true,
      timeZone: 'Asia/Singapore',
    })
    expect((await getBatchNotifyPrefs()).status).toBe(200)

    state.session = { tenantId: tenantB, userId: ownerB }
    const effB = await (await getEffectiveNotifyPref(getReq('/api/notifications/preferences/effective?eventType=inquiry.received'))).json()
    expect(effB.preference.channels).toBeNull()
    expect(effB.preference.timeZone).toBe('UTC')

    // 3) #095 & #110 Auth Sessions & Passkeys real DB listing + single & bulk revocation
    state.session = { tenantId: tenantA, userId: ownerA }
    state.cookieToken = tokenA1
    const pkRes = await getPasskeys(getReq('/api/auth/passkeys'))
    expect(pkRes.status).toBe(200)
    const pkBody = await pkRes.json()
    expect(pkBody.rpId).toBe('admin.residential-agent.com')
    expect(pkBody.userId).not.toMatch(UUID_RE)
    expect(pkBody.passkeys).toEqual([])

    const sesBefore = (await (await getAuthSessions()).json()).sessions as Array<{ id: string; isCurrent: boolean }>
    expect(sesBefore.length).toBe(3)
    const currentRow = sesBefore.find((s) => s.isCurrent)
    expect(currentRow).toBeDefined()
    const currentId = currentRow?.id ?? ''
    expect((await revokeOneSession(jsonReq(`/api/auth/sessions/${currentId}`, 'DELETE'), { params: Promise.resolve({ sessionId: currentId }) })).status).toBe(
      409,
    )
    expect(
      (await revokeOneSession(jsonReq(`/api/auth/sessions/${sessionIdA2}`, 'DELETE'), { params: Promise.resolve({ sessionId: sessionIdA2 }) })).status,
    ).toBe(200)
    const sesMid = (await (await getAuthSessions()).json()).sessions
    expect(sesMid.length).toBe(2)

    const revOthers = await revokeOtherSessions(jsonReq('/api/auth/sessions?scope=others', 'DELETE'))
    expect(revOthers.status).toBe(200)
    const sesAfter = (await (await getAuthSessions()).json()).sessions
    expect(sesAfter.length).toBe(1)
    expect(sesAfter[0].isCurrent).toBe(true)

    // 4) #017 CRM Contacts Directory, Contact Detail Timeline, Handoff & Cross-Tenant Isolation
    const listBefore = await (await listContacts(getReq('/api/crm/contacts?page=1&pageSize=20'))).json()
    expect(listBefore.total).toBe(1)
    expect(listBefore.teamMembers.length).toBe(2)
    const detailRes = await getContactDetail(getReq(`/api/crm/contacts/${contactA}`), { params: Promise.resolve({ contactId: contactA }) })
    expect(detailRes.status).toBe(200)
    const detailJson = await detailRes.json()
    expect(detailJson.contact.company).toBe('Hansa Solar GmbH')
    expect(detailJson.inquiries).toHaveLength(1)

    const handoffRes = await postContactHandoff(
      jsonReq(`/api/crm/contacts/${contactA}/handoff`, 'POST', {
        toMemberId: salesA,
        note: 'Handing off German solar RFQ to Sales Alpha.',
      }),
      { params: Promise.resolve({ contactId: contactA }) },
    )
    expect(handoffRes.status).toBe(200)
    const handoffFiltered = await (await listContacts(getReq(`/api/crm/contacts?page=1&handoffFrom=${ownerA}`))).json()
    expect(handoffFiltered.total).toBe(1)
    expect(handoffFiltered.items[0].ownerId).toBe(salesA)

    state.session = { tenantId: tenantB, userId: ownerB }
    expect((await getContactDetail(getReq(`/api/crm/contacts/${contactA}`), { params: Promise.resolve({ contactId: contactA }) })).status).toBe(404)

    // 5) #040 Inquiry Assignment Rules & Suppressions + Cross-Tenant Isolation
    state.session = { tenantId: tenantA, userId: ownerA }
    const putRulesRes = await putInquiryRules(
      jsonReq('/api/merchant/inquiry-rules', 'PUT', {
        assignmentMode: 'RULES',
        fallbackAssigneeId: ownerMembershipA,
        rules: [
          {
            priority: 1,
            regionCode: 'DE',
            categoryCode: 'SOLAR_STORAGE',
            assigneeId: salesMembershipA,
            enabled: true,
          },
        ],
      }),
    )
    expect(putRulesRes.status).toBe(200)
    const rulesSnap = await (await getInquiryRules(getReq('/api/merchant/inquiry-rules'))).json()
    expect(rulesSnap.assignmentMode).toBe('RULES')
    expect(rulesSnap.fallbackAssigneeId).toBe(ownerMembershipA)
    expect(rulesSnap.rules).toHaveLength(1)
    expect(rulesSnap.rules[0]).toMatchObject({
      regionCode: 'DE',
      categoryCode: 'SOLAR_STORAGE',
      assigneeId: salesMembershipA,
    })

    const supA = await (await getSuppressions(getReq('/api/merchant/suppressions'))).json()
    expect(supA.items).toHaveLength(1)
    expect(JSON.stringify(supA)).not.toContain('bounce@legacy.de')
    expect(supA.items[0].maskedHint).toBe('bo***@legacy.de')

    state.session = { tenantId: tenantB, userId: ownerB }
    const rulesB = await (await getInquiryRules(getReq('/api/merchant/inquiry-rules'))).json()
    expect(rulesB.rules).toEqual([])
    const supB = await (await getSuppressions(getReq('/api/merchant/suppressions'))).json()
    expect(supB.items).toEqual([])
  })
})
