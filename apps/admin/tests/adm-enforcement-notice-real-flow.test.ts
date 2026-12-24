// ADM-ENFORCEMENT-NOTICE-REAL: a workspace restricted by the platform is told what, why and since when, and appeals once.
// The restriction is made by the real ops operation; the merchant side runs real route handlers, the real home page and the
// `admin` database entry on the migrated schema. Only the session is supplied.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, locale: 'en' as 'en' | 'zh-CN', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: ctx.locale, messages: MESSAGES[ctx.locale], namespace }),
}))

import HomePage from '@/app/page'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `e9250000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B] = [uid(1), uid(2)]
const OWNER = { tenantId: A, userId: uid(11) }
const ADMIN = { tenantId: A, userId: uid(12) }
const SALES = { tenantId: A, userId: uid(13) }
const OUTSIDER = { tenantId: B, userId: uid(14) }
const [DECIDER, APPROVER] = [uid(21), uid(22)]

// Neither text names the kind of restriction, so the page has to say it itself.
const FREEZE_NOTICE = 'Products carry a brand you hold no licence for. Remove them or send us the licence.'
const WARNING_NOTICE = 'A product description claims a certificate that is not on file.'
const FREEZE_APPEAL = 'We own this brand; the registration certificate is attached to our profile.'
const WARNING_APPEAL = 'The certificate was renewed last week and has now been uploaded.'
const INTERNAL = 'INTERNAL-NOTE tip from a competitor'
const STAFF_ONLY = [INTERNAL, 'Dana Decider', 'Avery Approver', 'staff-decider@platform.test', 'staff-approver@platform.test', DECIDER, APPROVER]

interface Enforcement {
  id: string
  kind: string
  notice: string
  decidedAt: string
  appeal: { text: string; submittedAt: string } | null
}
interface OpsEnforcementModule {
  mutateOpsEnforcementInDb(db: Db, staffId: string, body: Record<string, unknown>): Promise<void>
  readOpsEnforcementFromDb(
    db: Db,
    input: { staffId: string; email: string },
  ): Promise<{ view: { actions: { id: string; appealText?: string | null; appealSubmittedAt?: string | null }[] } }>
}
type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>

/** Loaded at run time: a missing file fails the test that needs it, and apps/ops keeps its own type check. */
async function load<T>(path: string): Promise<T> {
  const file = fileURLToPath(new URL(path, import.meta.url))
  if (!existsSync(file)) throw new Error(`Missing ${path.replace('../src/app', '')}`)
  return (await import(/* @vite-ignore */ file)) as T
}

describe('enforcement notice and appeal', () => {
  let tdb: TestDb
  let opsDb: Db
  let ops: OpsEnforcementModule
  let freezeId: string
  let warningId: string

  const platform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const list = async (who: typeof OWNER | null) => {
    ctx.session = who
    const { GET } = await load<{ GET: Handler }>('../src/app/api/merchant/enforcements/route.ts')
    const res = await GET(new Request(`${ORIGIN}/api/merchant/enforcements`), { params: Promise.resolve({ id: '' }) })
    return { status: res.status, text: await res.text() }
  }
  const enforcements = async (who: typeof OWNER) => {
    const res = await list(who)
    expect(res.status).toBe(200)
    return (JSON.parse(res.text) as { enforcements: Enforcement[] }).enforcements
  }
  const appeal = async (who: typeof OWNER | null, id: string, appealText: string, origin = ORIGIN) => {
    ctx.session = who
    const { POST } = await load<{ POST: Handler }>('../src/app/api/merchant/enforcements/[id]/appeal/route.ts')
    const res = await POST(
      new Request(`${ORIGIN}/api/merchant/enforcements/${id}/appeal`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ appealText }),
      }),
      { params: Promise.resolve({ id }) },
    )
    return res.status
  }
  const home = async (who: typeof OWNER, locale: 'en' | 'zh-CN' = 'en') => {
    ctx.session = who
    ctx.locale = locale
    const page = (await HomePage()) as ReactElement
    return renderToStaticMarkup(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, page))
  }
  const stored = async (id: string) =>
    (
      await platform<{ status: string; appeal_text: string | null; appeal_submitted_by: string | null; stamped: boolean; appeal_outcome: string | null }>(
        `SELECT status, appeal_text, appeal_submitted_by, appeal_submitted_at IS NOT NULL AS stamped, appeal_outcome
           FROM enforcement_action WHERE id = $1`,
        [id],
      )
    )[0]
  const idOf = async (kind: string) =>
    (await platform<{ id: string }>('SELECT id FROM enforcement_action WHERE tenant_id = $1 AND kind = $2', [A, kind]))[0]?.id ?? ''

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    opsDb = createEntryDb(tdb.appDriver, 'ops')
    ops = await load<OpsEnforcementModule>('../../ops/src/server/ops-enforcement.ts')
    for (const [id, slug] of [
      [A, 'acme'],
      [B, 'other'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [who, role] of [
      [OWNER, 'OWNER'],
      [ADMIN, 'ADMIN'],
      [SALES, 'SALES'],
      [OUTSIDER, 'OWNER'],
    ] as const) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [who.userId, `${who.userId}@t.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [who.tenantId, who.userId, role])
    }
    for (const [id, email, name, role] of [
      [DECIDER, 'staff-decider@platform.test', 'Dana Decider', 'OPERATIONS'],
      [APPROVER, 'staff-approver@platform.test', 'Avery Approver', 'PLATFORM_ADMIN'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, $2, $3, now())', [id, email, name])
      await platform('INSERT INTO staff_account (user_id, role) VALUES ($1, $2)', [id, role])
    }

    const base = { tenantId: A, reason: INTERNAL }
    await ops.mutateOpsEnforcementInDb(opsDb, DECIDER, {
      ...base,
      operation: 'request_freeze',
      policyCode: 'TRADEMARK',
      merchantNotice: FREEZE_NOTICE,
      idempotencyKey: 'enfnote-freeze-000001',
    })
    const [request] = await platform<{ id: string }>("SELECT id FROM staff_action WHERE tenant_id = $1 AND action_type = 'SITE_FREEZE'", [A])
    await ops.mutateOpsEnforcementInDb(opsDb, APPROVER, { operation: 'approve', staffActionId: request?.id, reason: INTERNAL })
    await ops.mutateOpsEnforcementInDb(opsDb, DECIDER, {
      ...base,
      operation: 'warn',
      policyCode: 'OTHER',
      merchantNotice: WARNING_NOTICE,
      idempotencyKey: 'enfnote-warning-00001',
    })
    freezeId = await idOf('SITE_FREEZE')
    warningId = await idOf('WARNING')
    expect([freezeId, warningId]).not.toContain('')
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('tells the owner and the admin what was restricted, why and since when, and nothing about staff', async () => {
    for (const who of [OWNER, ADMIN]) {
      const res = await list(who)
      expect(res.status).toBe(200)
      const rows = (JSON.parse(res.text) as { enforcements: Enforcement[] }).enforcements
      expect(rows).toHaveLength(2)
      // Exact shape: any further column of the row (decided_by, staff_action_id, abuse_report_id ...) fails here
      expect(rows).toEqual(
        expect.arrayContaining([
          { id: freezeId, kind: 'SITE_FREEZE', notice: FREEZE_NOTICE, decidedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/), appeal: null },
          { id: warningId, kind: 'WARNING', notice: WARNING_NOTICE, decidedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/), appeal: null },
        ]),
      )
      for (const secret of STAFF_ONLY) expect(res.text).not.toContain(secret)
    }
  })

  it('shows the restriction with an appeal form on the home page of the owner and the admin', async () => {
    for (const who of [OWNER, ADMIN]) {
      const html = await home(who)
      expect(html).toContain(FREEZE_NOTICE)
      expect(html).toContain(WARNING_NOTICE)
      expect(html).toMatch(/site (is |was |has been )?frozen|site freeze/i)
      expect(html).toMatch(/<time[^>]+dateTime="\d{4}-\d\d-\d\dT/i)
      expect(html.match(/<textarea[^>]*name="appealText"/g)).toHaveLength(2)
      for (const secret of STAFF_ONLY) expect(html).not.toContain(secret)
    }
    expect(await home(OWNER, 'zh-CN')).toMatch(/冻结/)
  })

  it('shows a SALES member and another workspace nothing', async () => {
    const sales = await list(SALES)
    expect(sales.status).toBe(403)
    expect(sales.text).not.toContain(FREEZE_NOTICE)
    expect(await enforcements(OUTSIDER)).toEqual([])
    expect((await list(null)).status).toBe(401)
    for (const who of [SALES, OUTSIDER]) {
      const html = await home(who)
      expect(html).not.toContain(FREEZE_NOTICE)
      expect(html).not.toContain('name="appealText"')
    }
  })

  it('refuses an appeal from SALES, another workspace, another site or with too little text, and stores nothing', async () => {
    expect(await appeal(null, freezeId, FREEZE_APPEAL)).toBe(401)
    expect(await appeal(SALES, freezeId, FREEZE_APPEAL)).toBe(403)
    expect(await appeal(OUTSIDER, freezeId, FREEZE_APPEAL)).toBe(404)
    expect(await appeal(OWNER, freezeId, FREEZE_APPEAL, 'https://elsewhere.test')).toBe(403)
    expect(await appeal(OWNER, freezeId, '   short   ')).toBe(400)
    expect(await stored(freezeId)).toMatchObject({ appeal_text: null, appeal_submitted_by: null, stamped: false })
  })

  it('stores the appeal once: repeats answer 409 and the first text stays', async () => {
    expect(await appeal(OWNER, freezeId, FREEZE_APPEAL)).toBe(201)
    expect(await appeal(OWNER, freezeId, FREEZE_APPEAL)).toBe(409)
    expect(await appeal(ADMIN, freezeId, 'A different text sent by the admin afterwards.')).toBe(409)
    // Appealing does not lift anything by itself
    expect(await stored(freezeId)).toEqual({
      status: 'ACTIVE',
      appeal_text: FREEZE_APPEAL,
      appeal_submitted_by: OWNER.userId,
      stamped: true,
      appeal_outcome: null,
    })
    expect(await stored(warningId)).toMatchObject({ appeal_text: null })

    expect((await enforcements(ADMIN)).find((e) => e.id === freezeId)?.appeal).toEqual({
      text: FREEZE_APPEAL,
      submittedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
    })
    const html = await home(OWNER)
    expect(html).toContain(FREEZE_APPEAL)
    expect(html.match(/<textarea[^>]*name="appealText"/g)).toHaveLength(1)
  })

  it('lets the admin appeal, and ops sees each appeal on its own case', async () => {
    expect(await appeal(ADMIN, warningId, WARNING_APPEAL)).toBe(201)
    const { view } = await ops.readOpsEnforcementFromDb(opsDb, { staffId: APPROVER, email: 'staff-approver@platform.test' })
    const submitted = expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/)
    expect(view.actions.find((a) => a.id === freezeId)).toMatchObject({ appealText: FREEZE_APPEAL, appealSubmittedAt: submitted })
    expect(view.actions.find((a) => a.id === warningId)).toMatchObject({ appealText: WARNING_APPEAL, appealSubmittedAt: submitted })

    const { EnforcementLive } = await load<{ EnforcementLive: ComponentType<Record<string, unknown>> }>('../../ops/src/app/enforcement/enforcement-live.tsx')
    const html = renderToStaticMarkup(h(EnforcementLive, { locale: 'en', view, staffId: APPROVER, canWrite: true, canReview: true }))
    expect(html).toContain(FREEZE_APPEAL)
    expect(html).toContain(WARNING_APPEAL)
  })

  it('stops showing a restriction that ops lifted and takes no appeal for it', async () => {
    await ops.mutateOpsEnforcementInDb(opsDb, DECIDER, {
      operation: 'warn',
      tenantId: B,
      policyCode: 'OTHER',
      merchantNotice: WARNING_NOTICE,
      reason: INTERNAL,
      idempotencyKey: 'enfnote-warning-00002',
    })
    const [active] = await enforcements(OUTSIDER)
    expect(active).toMatchObject({ kind: 'WARNING', notice: WARNING_NOTICE })
    const id = active?.id ?? ''
    await ops.mutateOpsEnforcementInDb(opsDb, DECIDER, { operation: 'lift', actionId: id, reason: INTERNAL, idempotencyKey: 'enfnote-lift-0000001' })
    expect(await enforcements(OUTSIDER)).toEqual([])
    expect(await home(OUTSIDER)).not.toContain(WARNING_NOTICE)
    expect(await appeal(OUTSIDER, id, WARNING_APPEAL)).toBe(409)
    expect(await stored(id)).toMatchObject({ status: 'LIFTED', appeal_text: null })
  })
})
