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
const WHY = 'Internal: registry mismatch, possible forged seal. Possible OFAC match on director ... do not tell merchant'
const NOTE = 'Please upload page 2 with the company seal clearly visible.'
const ITEMS = ['BUSINESS_REGISTRATION_PROOF']
const STAFF_ONLY = 'Possible OFAC match on director ... do not tell merchant'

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
  // the owner resubmits through the form itself: the page must say "under review" at once, with no reload
  const submitInPage = async (file: Buffer, name: string) => {
    ctx.session = { tenantId: A, userId: OWNER }
    ctx.locale = 'en'
    const page = (await SettingsVerificationPage()) as ReactElement<{ children: ReactElement<{ children: ReactElement[] }> }>
    const workbench = [page.props.children.props.children].flat().find((el) => el.type === VerificationWorkbench) as ReactElement
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
      const request = new Request(`${ORIGIN}${url}`, init?.body ? { method: 'POST', body: init.body } : {})
      Object.defineProperty(request, 'headers', { value: new Map([['origin', ORIGIN]]) })
      return init?.body ? submit(request) : status(request)
    })
    const host = document.body.appendChild(document.createElement('div'))
    const view = createRoot(host)
    await act(async () => {
      view.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en }, workbench))
    })
    const until = (check: () => void) =>
      vi.waitFor(async () => {
        await act(async () => {})
        check()
      })
    const branch = () => host.querySelector('[data-slot="verification-branch-panel"]')?.getAttribute('data-branch')
    await until(() => expect(branch()).toBe('kybmore'))
    const field = <T extends Element = HTMLInputElement>(selector: string) => host.querySelector(selector) as unknown as T
    const type = async (selector: string, value: string) => {
      const el = field(selector)
      await act(async () => {
        const proto = Object.getPrototypeOf(el)
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
        if (setter) setter.call(el, value)
        else (el as unknown as HTMLInputElement).value = value
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect((el as unknown as HTMLInputElement).value).toBe(value)
    }
    await type(':is(input, select, textarea)[id$="-legalName"]', 'Acme Lighting Sdn Bhd')
    await type(':is(input, select, textarea)[id$="-countryRegion"]', 'MY')
    await type(':is(input, select, textarea)[id$="-registrationNumber"]', '202601000001')
    await type(':is(input, select, textarea)[id$="-legalRepresentative"]', 'Lee')
    await type(':is(input, select, textarea)[id$="-registeredAddress"]', 'Street 1')
    await type('[data-ubo-field="fullName"]', 'Lee')
    await type('[data-ubo-field="sharePct"]', '100')
    const licenceInput = field(':is(input, select, textarea)[id$="-licenseFile"]')
    Object.defineProperty(licenceInput, 'files', { value: [new File([new Uint8Array(file)], name, { type: 'application/pdf' })] })
    await act(async () => {
      licenceInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => field('input[name="uboDeclaration"]').click())
    // happy-dom's own `required` check does not see the file set above, so send the form's submit event
    await act(async () => {
      field('[data-slot="kyb-submit-btn"]')
        .closest('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await until(() =>
      expect(
        host.querySelector('[data-slot="kyb-manual-queue-receipt"]'),
        [...host.querySelectorAll('[aria-invalid="true"], [role="alert"]')].map((e) => `${e.id} ${e.textContent}`).join(' | '),
      ).not.toBeNull(),
    )
    expect(branch()).toBe('kybpending')
    await act(async () => view.unmount())
    host.remove()
    vi.unstubAllGlobals()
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
    await platform("UPDATE kyb_case SET risk_level = 'LOW' WHERE id = $1", [caseId])
    const [row] = await platform<{ version: number }>('SELECT version FROM kyb_case WHERE id = $1', [caseId])
    decisions += 1
    const done = await decideKybCaseInDb(ops(), {
      staffId: FIRST_STAFF,
      caseId,
      expectedVersion: Number(row?.version),
      decision: 'NEEDS_INFO',
      reason: WHY,
      merchantRequest: { items: ITEMS, note: NOTE },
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

    // nor does any answer the merchant's API gives
    ctx.session = { tenantId: A, userId: OWNER }
    const answer = await (await status(new Request(`${ORIGIN}/api/merchant/kyb/status`))).text()
    expect(answer).toContain('NEEDS_INFO')
    expect(answer).not.toContain('forged')
    for (const [locale, item] of [
      ['en', 'Certified business registration extract'],
      ['zh-CN', '最新企业注册登记证明核验件'],
    ]) {
      const seen = await pageText(OWNER, A, locale)
      expect(seen).toContain(item)
      expect(seen).toContain(NOTE)
      expect(seen).not.toContain(WHY)
      expect(seen).not.toContain('BUSINESS_REGISTRATION_PROOF')
    }
    expect(await pageText(ADMIN)).not.toContain(NOTE)
    expect(await pageText(OUTSIDER, B)).not.toContain(NOTE)
    expect(await send(ADMIN, NEW, 'new.pdf')).toBe(403)
    expect(await send(OUTSIDER, NEW, 'new.pdf')).toBe(403)

    // the same file again
    await submitInPage(OLD, 'first.pdf')
    expect(await pageText(OWNER)).not.toContain(NOTE)
    expect(await review()).toEqual([OLD])
    await askForMore()

    // a new file: both stay, oldest first
    expect(await send(OWNER, NEW, 'new.pdf')).toBe(201)
    expect(await review()).toEqual([OLD, NEW])

    expect(await platform("SELECT count(*)::int AS n FROM audit_log WHERE action = 'kyb.submit'")).toEqual([{ n: 3 }])
    expect(await platform("SELECT count(*)::int AS n FROM staff_action WHERE action_type = 'KYB_DECISION'")).toEqual([{ n: 2 }])
    expect(await platform('SELECT DISTINCT tenant_id FROM kyb_case')).toEqual([{ tenant_id: A }])
  }, 120_000)

  it('shows the owner only what was written for the merchant, and a neutral sentence when nothing was', async () => {
    const decide = async (decision: 'NEEDS_INFO' | 'REJECTED', merchantRequest?: { note: string }) => {
      await platform("UPDATE kyb_case SET risk_level = 'LOW' WHERE id = $1", [caseId])
      const [row] = await platform<{ version: number }>('SELECT version FROM kyb_case WHERE id = $1', [caseId])
      decisions += 1
      const done = await decideKybCaseInDb(ops(), {
        staffId: FIRST_STAFF,
        caseId,
        expectedVersion: Number(row?.version),
        decision,
        reason: STAFF_ONLY,
        merchantRequest,
        idempotencyKey: `kyb-resubmit-test-${decisions}-000000`,
      })
      expect(done.ok).toBe(true)
    }
    const staffOnlyNowhere = async () => {
      ctx.session = { tenantId: A, userId: OWNER }
      expect(await (await status(new Request(`${ORIGIN}/api/merchant/kyb/status`))).text()).not.toContain('OFAC match')
      const seen = await pageText(OWNER)
      expect(seen).not.toContain('OFAC match')
      return seen
    }
    const NEUTRAL = 'The reviewers have not written a message for you.'
    // a decision without a merchant text, as on rows from before this column
    await decide('NEEDS_INFO')
    expect(await staffOnlyNowhere()).toContain(NEUTRAL)
    expect(await send(OWNER, NEW, 'new.pdf')).toBe(201)
    await decide('REJECTED', { note: 'The registration has expired.' })
    expect(await staffOnlyNowhere()).toContain('The registration has expired.')
    await platform('UPDATE kyb_case SET merchant_request = NULL WHERE id = $1', [caseId])
    expect(await staffOnlyNowhere()).toContain(NEUTRAL)
  })
})
