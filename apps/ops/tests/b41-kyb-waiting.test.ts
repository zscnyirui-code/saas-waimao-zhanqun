// @vitest-environment happy-dom
// Batch 41: a decision waiting for the second person is visible wherever staff look, with the merchant's note beside it.

import { randomBytes, randomUUID } from 'node:crypto'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as decide } from '../src/app/api/ops/kyb/cases/[caseId]/decision/route'
import { GET as list } from '../src/app/api/ops/kyb/cases/route'
import { KybManualScreening } from '../src/app/kyb/[caseId]/manual-screening'
import Page from '../src/app/kyb/[caseId]/page'
import { withItemLabels } from '../src/app/kyb/item-labels'
import { OpsConsoleWorkbench } from '../src/components/ops-workbench'
import { FiveQueuesPanel } from '../src/components/queues/five-queues-panel'
import { readOpsKybNoteTickets } from '../src/server/ops-kyb-processing-api'
import { readOpsSectionFigures } from '../src/server/ops-section-figures'
import { queryOpsOverviewMetricsFromDb } from '../src/server/ops-workbench-loader'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const staff = 'e1000000-0000-4000-8000-000000000301'
const caseA = 'a1110000-0000-4000-8000-000000000301'
const caseB = 'b1110000-0000-4000-8000-000000000302'
const origin = 'https://ops.example.test'
const { dbMock, token, refresh } = vi.hoisted(() => ({ dbMock: vi.fn(), token: { value: '' }, refresh: vi.fn() }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE ? { value: token.value } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new Error(target)
  },
  useRouter: () => ({ refresh }),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let fx: TestDb
let priorSecret: string | undefined
let priorProfile: string | undefined
beforeAll(async () => {
  priorSecret = process.env.OPS_SESSION_SECRET
  priorProfile = process.env.APP_PROFILE
  const key = randomBytes(32).toString('hex')
  process.env.OPS_SESSION_SECRET = key
  process.env.APP_PROFILE = 'local'
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(createEntryDb(fx.appDriver, 'ops'))
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SELECT set_config('app.staff_id','00000000-0000-4000-8000-000000000000',true)")
    await tx.query("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,'qa-kyb@example.test','QA Operator',now())", [staff])
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'PLATFORM_ADMIN')", [staff])
    for (const [caseId, name, slug] of [
      [caseA, '北门灯饰有限公司', 'qa-real-alpha'],
      [caseB, 'QA Real Beta', 'qa-real-beta'],
    ]) {
      const tenantId = randomUUID(),
        uboId = randomUUID()
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,$3,$3,'MY','lighting','1.0','ACTIVE')",
        [tenantId, slug, name],
      )
      await tx.query("INSERT INTO kyb_case(id,tenant_id,status) VALUES ($1,$2,'NOT_SUBMITTED')", [caseId, tenantId])
      await tx.query(
        "INSERT INTO beneficial_owner(id,tenant_id,case_id,full_name,is_ubo,ownership_pct,nationality,residence_country) VALUES ($1,$2,$3,'QA Owner',true,100,'MY','MY')",
        [uboId, tenantId, caseId],
      )
      await tx.query(
        "INSERT INTO kyb_document(tenant_id,case_id,doc_type,storage_key,file_name,mime_type,size_bytes,sha256) VALUES ($1,$2,'REGISTRATION_CERT',$3,'reg.pdf','application/pdf',16384,repeat('b',64))",
        [tenantId, caseId, 'qa/' + slug + '/reg.pdf'],
      )
      await tx.query(
        "INSERT INTO sanction_screening(tenant_id,case_id,review_round,subject_type,screened_name,provider,scope_version,idempotency_key,status,completed_at) VALUES ($1,$2,1,'COMPANY',$3,'SYNTH_SCREEN','2026.1',$4,'CLEAR',now())",
        [tenantId, caseId, name, slug + '-company'],
      )
      await tx.query(
        "INSERT INTO sanction_screening(tenant_id,case_id,review_round,subject_type,beneficial_owner_id,screened_name,provider,scope_version,idempotency_key,status,completed_at) VALUES ($1,$2,1,'PERSON',$3,'QA Owner','SYNTH_SCREEN','2026.1',$4,'CLEAR',now())",
        [tenantId, caseId, uboId, slug + '-owner'],
      )
      await tx.query(
        `INSERT INTO ticket (tenant_id, category, priority, subject, source, opened_by, context, created_at)
         VALUES ($1, 'KYB', 'NORMAL', 'KYB submission note', 'ADMIN', $2, $3::jsonb, '2026-12-20T03:00:00Z')`,
        [tenantId, staff, JSON.stringify({ kybCaseId: caseId })],
      )
      await tx.query(
        "UPDATE kyb_case SET status='IN_REVIEW',registration_country='MY',registration_no=$2,legal_name=$3,legal_representative='QA Owner',registered_address='QA Test Address',risk_level='HIGH' WHERE id=$1",
        [caseId, 'TEST-REG-' + slug, name],
      )
    }
  })
  const now = Math.floor(Date.now() / 1000)
  token.value = await signOpsSession(
    { staffId: staff, email: 'qa-kyb@example.test', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now, exp: now + 3600 },
    key,
  )
}, 180000)
afterAll(async () => {
  await fx?.close()
  if (priorSecret === undefined) delete process.env.OPS_SESSION_SECRET
  else process.env.OPS_SESSION_SECRET = priorSecret
  if (priorProfile === undefined) delete process.env.APP_PROFILE
  else process.env.APP_PROFILE = priorProfile
})
async function mount(caseId: string, forceWriteFailure = false) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      if (forceWriteFailure) return new Response('{}', { status: 501 })
      const id = decodeURIComponent(url.split('/').at(-2) ?? '')
      const headers = new Headers(init.headers)
      headers.set('origin', origin)
      // Happy DOM drops the browser-controlled Origin when constructing a
      // client Request; the server receives it from the network. Model the
      // incoming server headers, retaining the actual CSRF check.
      const incoming = new Request(origin + url, { ...init, headers })
      Object.defineProperty(incoming, 'headers', { value: headers })
      expect(incoming.headers.get('origin')).toBe(origin)
      return decide(incoming, { params: Promise.resolve({ caseId: id }) })
    }
    return list(new Request(origin + url, { ...init }))
  })
  vi.stubGlobal('fetch', fetcher)
  const page = await Page({ params: Promise.resolve({ caseId }) })
  await act(async () => root.render(page))
  // what Next does on refresh: the server part of the page is read again, client state stays
  refresh.mockImplementation(async () => {
    const next = await Page({ params: Promise.resolve({ caseId }) })
    await act(async () => root.render(next))
  })
  return {
    host,
    fetcher,
    dispose: async () => {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    },
  }
}
async function reject(host: HTMLElement) {
  const radio = host.querySelector<HTMLInputElement>('input[name="decision"][value="REJECT"]')
  const reason = host.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
  const form = host.querySelector('form[data-kyb-decision-form]')
  if (!radio || !reason || !form) throw new Error('Missing actual decision controls')
  await act(async () => {
    radio.click()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(reason, 'QA rejection reason')
    reason.dispatchEvent(new Event('input', { bubbles: true }))
    reason.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

describe('b41 a waiting verification decision and its context', () => {
  it('is said on the case page, in both queues and on the home list; the case offers no second decision', async () => {
    const db = createEntryDb(fx.appDriver, 'ops')
    const a = await mount(caseA)
    await vi.waitFor(() => expect(a.host.querySelector('form[data-kyb-decision-form]')).not.toBeNull(), { timeout: 10000 })
    await reject(a.host)
    // leave only once the server has stored the decision and the page shows it
    await vi.waitFor(() => expect(a.host.querySelector('[data-kyb-pending-review]')).not.toBeNull(), { timeout: 10000 })
    await a.dispose()

    const b = await mount(caseA)
    try {
      await vi.waitFor(() => expect(b.host.querySelector('[data-kyb-queue-item]')).not.toBeNull(), { timeout: 10000 })
      expect(b.host.querySelector('[data-kyb-pending-review]')).not.toBeNull()
      expect(b.host.querySelector('form[data-kyb-decision-form]')).toBeNull()
      expect(b.host.querySelector('[data-kyb-awaiting-second]')).not.toBeNull()
      expect(b.host.querySelectorAll('[data-kyb-queue-waiting]')).toHaveLength(1)
      const note = b.host.querySelector('[data-kyb-note-ticket] a')
      expect(note?.textContent).toContain('2026-12-20')
      expect(note?.getAttribute('href')).toMatch(/^\/tickets\/[0-9a-f-]{36}\?tenantId=/)
    } finally {
      await b.dispose()
    }
    expect(await readOpsKybNoteTickets(db, { staffId: staff, caseId: caseB })).toHaveLength(1)

    const home = await queryOpsOverviewMetricsFromDb(db, staff)
    expect(home.queueRows.kyb.map((r) => [r.id, r.awaitingSecond === true]).sort()).toEqual([
      [caseA, true],
      [caseB, false],
    ])
    const figures = await readOpsSectionFigures(db, staff, 'kyb')
    const rows = figures?.kyb?.rows ?? []
    expect(rows.find((r) => r.id === `kyb:${caseA}`)?.triggerLabelEn).toContain('Decision waiting for a second staff member')
    expect(rows.find((r) => r.id === `kyb:${caseB}`)?.triggerLabelEn).not.toContain('waiting')
    // the queue names the company as registered, in either interface language
    const table = renderToStaticMarkup(createElement(OpsConsoleWorkbench, { section: 'kyb', locale: 'en', liveData: { connected: true, figures } } as never))
    expect(table).toContain('北门灯饰有限公司')
    const panel = renderToStaticMarkup(createElement(FiveQueuesPanel, { locale: 'en', isLiveConnected: true, liveOverviewMetrics: home } as never))
    expect(panel).toContain('北门灯饰有限公司 · IN_REVIEW · Waiting for a second staff member')
    // the stored reason lists ticked items by code: staff read their labels
    expect(withItemLabels('Please send\nBUSINESS_REGISTRATION_PROOF', 'en')).toBe('Please send\nCertified business registration extract')
    // two uploads of one type are told apart by their dates
    const view = {
      caseId: caseA,
      status: 'IN_REVIEW',
      access: { state: 'granted' },
      documents: ['2026-12-01T01:00:00.000Z', '2026-12-20T01:00:00.000Z'].map((createdAtIso, i) => ({
        id: String(i),
        docType: 'REGISTRATION_CERT',
        createdAtIso,
      })),
      subjects: [],
      hasOwner: true,
      complete: false,
      manual: true,
    }
    const files = renderToStaticMarkup(
      createElement(KybManualScreening as never, { locale: 'en', view, version: 2, lists: {}, required: [], awaitingSecond: false } as never),
    )
    expect(files).toContain('Certified business registration extract · 2026-12-01')
    expect(files).toContain('Certified business registration extract · 2026-12-20')
  }, 120000)
})
