// @vitest-environment happy-dom
// A4-05 / A4-11 / A4-12: Ops asks for more information, the owner reads why and resubmits (same licence file, then a new
// one), and Ops opens exactly the right file. Real migrations, merchant routes and Ops server functions.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { decideKybCaseInDb } from '../../../packages/db-repositories/src/ops-kyb-case-version-repo.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn(), locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

import { GET as status } from '@/app/api/merchant/kyb/status/route'
import { POST as submit } from '@/app/api/merchant/kyb/submissions/route'
import SettingsVerificationPage from '@/app/settings/verification/page'
import { VerificationWorkbench } from '@/app/settings/verification/verification-workbench'
import { openKybDocumentInDb } from '../../ops/src/server/ops-kyb-document'
import { changeKybViewAccessInDb, readKybScreeningInDb, recordManualScreeningInDb } from '../../ops/src/server/ops-kyb-manual-screening'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a4120000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, ADMIN, OUTSIDER, FIRST_STAFF, SECOND_STAFF] = [uid(1), uid(2), uid(11), uid(12), uid(13), uid(21), uid(22)]
const licence = (label: string) => Buffer.concat([Buffer.from(`%PDF-1.4 ${label} `), Buffer.from(Array.from({ length: 256 }, (_, i) => i))])
const [OLD, NEW] = [licence('first scan'), licence('clearer scan')]
const WHY = 'The registration number on the certificate is unreadable.'

describe('A4 resubmission after a request for more information', () => {
  let tdb: TestDb
  let root: string
  let caseId = ''
  const platform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const ops = () => createEntryDb(tdb.appDriver, 'ops')
  const send = async (userId: string, file: Buffer, name: string, tenantId = A) => {
    ctx.session = { tenantId, userId }
    const request = new Request(`${ORIGIN}/api/merchant/kyb/submissions`, {
      method: 'POST',
      body: JSON.stringify({
        legalName: 'Acme Lighting Sdn Bhd',
        countryRegion: 'MY',
        registrationNumber: '202601000001',
        legalRepresentative: 'Lee',
        registeredAddress: 'Street 1',
        licenseFile: { name, type: 'application/pdf', contentBase64: file.toString('base64') },
        ubos: [{ fullName: 'Lee', nationality: 'MY', residenceCountry: 'MY', ownershipBasisPoints: 10_000, isController: true }],
        uboDeclaration: true,
        supplementRemark: '',
      }),
    })
    // the DOM environment drops the Origin header a browser would add
    Object.defineProperty(request, 'headers', { value: new Map([['origin', ORIGIN]]) })
    const res = await submit(request)
    return res.status
  }
  // what the verification page shows this member
  const pageText = async (userId: string, tenantId = A, locale = 'en') => {
    ctx.session = { tenantId, userId }
    ctx.locale = locale
    const page = (await SettingsVerificationPage()) as ReactElement<{ children: ReactElement<{ children: ReactElement[] }> }>
    const workbench = [page.props.children.props.children].flat().find((el) => el.type === VerificationWorkbench) as ReactElement
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async () => status(new Request(`${ORIGIN}/api/merchant/kyb/status`)))
    const host = document.createElement('div')
    const view = createRoot(host)
    await act(async () => {
      view.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale as 'en'] }, workbench))
    })
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector('[aria-busy="true"]')).toBeNull()
    })
    const text = host.textContent ?? ''
    await act(async () => view.unmount())
    vi.unstubAllGlobals()
    return text
  }
  // Ops asks for the documents, a second staff member approves, then records the company check by hand
  const review = async () => {
    await changeKybViewAccessInDb(ops(), { staffId: FIRST_STAFF, caseId, body: { op: 'request', reason: 'check this submission' } })
    await changeKybViewAccessInDb(ops(), { staffId: SECOND_STAFF, caseId, body: { op: 'approve', reason: 'approved to look' } })
    const view = await readKybScreeningInDb(ops(), { staffId: FIRST_STAFF, caseId, open: true })
    for (const subject of view?.subjects ?? []) {
      expect(subject.record).toBeNull()
      await recordManualScreeningInDb(ops(), {
        staffId: FIRST_STAFF,
        caseId,
        body: { subject: subject.key, lists: ['OFAC_SDN', 'OFAC_CONSOLIDATED'], checkedOn: '2026-12-20', note: 'compared name', result: 'CLEAR' },
      })
    }
    const opened: Buffer[] = []
    for (const document of view?.documents ?? []) {
      opened.push((await openKybDocumentInDb(ops(), { staffId: FIRST_STAFF, caseId, documentId: document.id })).bytes)
    }
    return opened
  }
  let decisions = 0
  const askForMore = async () => {
    const [row] = await platform<{ version: number }>('SELECT version FROM kyb_case WHERE id = $1', [caseId])
    decisions += 1
    const done = await decideKybCaseInDb(ops(), {
      staffId: FIRST_STAFF,
      caseId,
      expectedVersion: Number(row?.version),
      decision: 'NEEDS_INFO',
      reason: WHY,
      idempotencyKey: `kyb-resubmit-test-${decisions}-000000`,
    })
    expect(done.ok).toBe(true)
  }

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'kyb-re-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('FIELD_ENCRYPTION_KEY', Buffer.alloc(32, 9).toString('base64'))
    vi.stubEnv('DATABASE_URL', 'postgres://configured.invalid/platform')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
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
    for (const id of [OWNER, ADMIN, OUTSIDER, FIRST_STAFF, SECOND_STAFF]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${id}@t.test`])
    }
    for (const [user, tenant, role] of [
      [OWNER, A, 'OWNER'],
      [ADMIN, A, 'ADMIN'],
      [OUTSIDER, B, 'OWNER'],
    ]) {
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, user, role])
    }
    await platform("INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS'), ($2, 'PLATFORM_ADMIN')", [FIRST_STAFF, SECOND_STAFF])
    await platform("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [A, OWNER])
    await platform(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id)
       VALUES ($1, 'USD', 'ONLINE', 9999, 'stripe', 'pi_1')`,
      [A],
    )
    await platform("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1", [A])
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('shows the owner the reason, takes the same or a new file, and Ops opens the right one', async () => {
    expect(await send(OWNER, OLD, 'first.pdf')).toBe(201)
    caseId = (await platform<{ id: string }>('SELECT id FROM kyb_case'))[0]?.id ?? ''
    expect(await review()).toEqual([OLD])
    await askForMore()

    expect(await pageText(OWNER)).toContain(WHY)
    expect(await pageText(OWNER, A, 'zh-CN')).toContain(WHY)
    expect(await pageText(ADMIN)).not.toContain(WHY)
    expect(await pageText(OUTSIDER, B)).not.toContain(WHY)
    expect(await send(ADMIN, NEW, 'new.pdf')).toBe(403)
    expect(await send(OUTSIDER, NEW, 'new.pdf')).toBe(403)

    // the same file again
    expect(await send(OWNER, OLD, 'first.pdf')).toBe(201)
    expect(await pageText(OWNER)).not.toContain(WHY)
    expect(await review()).toEqual([OLD])
    await askForMore()

    // a new file: both stay, oldest first
    expect(await send(OWNER, NEW, 'new.pdf')).toBe(201)
    expect(await review()).toEqual([OLD, NEW])

    expect(await platform("SELECT count(*)::int AS n FROM audit_log WHERE action = 'kyb.submit'")).toEqual([{ n: 3 }])
    expect(await platform("SELECT count(*)::int AS n FROM staff_action WHERE action_type = 'KYB_DECISION'")).toEqual([{ n: 2 }])
    expect(await platform('SELECT DISTINCT tenant_id FROM kyb_case')).toEqual([{ tenant_id: A }])
  }, 120_000)
})
