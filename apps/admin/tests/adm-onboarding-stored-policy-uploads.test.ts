// @vitest-environment happy-dom
// The wizard shows the stored publishing policy (not the defaults), locks it for a role the API refuses, and the
// material panel says why a macro workbook is refused and when the same bytes are already listed.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Db } from '@platform/db'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ db: null as Db | null, session: null as AdminSession | null, locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: async () => ctx.db }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }) }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/app/onboarding/onboarding-progress', () => ({ OnboardingProgress: () => null }))
vi.mock('@/app/onboarding/industry-directory', () => ({ IndustryDirectory: () => null }))
vi.mock('@/app/onboarding/industry-pack-choice', () => ({ IndustryPackChoice: () => null }))

import { GET, POST } from '@/app/api/onboarding/sources/route'
import OnboardingPage from '@/app/onboarding/page'
import { OnboardingResumeImportWorkbench } from '@/app/onboarding/resume-import/resume-import-workbench'

const ORIGIN = 'https://admin.neutral-host.test'

describe('onboarding shows what is stored', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root
  let posted = 0
  const files = mkdtempSync(join(tmpdir(), 'intake-'))
  const tenantId = randomUUID()
  const owner = { tenantId, userId: randomUUID() }
  const viewer = { tenantId, userId: randomUUID() }

  beforeAll(async () => {
    vi.stubEnv('STOREFRONT_STATIC_ROOT', files)
    tdb = await createTestDb()
    ctx.db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'stored-onb', 'x', 'x', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId],
      )
      for (const [s, role] of [
        [owner, 'OWNER'],
        [viewer, 'VIEWER'],
      ] as const) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [s.userId, `${role}@stored.test`, role])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, s.userId, role])
      }
    })
  }, 120_000)

  beforeEach(() => {
    ctx.session = owner
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input === '/api/onboarding/session') return Response.json({}, { status: 503 })
      if (input !== '/api/onboarding/sources') throw new Error(`unexpected ${input}`)
      if (init?.method !== 'POST') return GET()
      const headers = { origin: ORIGIN, 'content-type': 'application/json' }
      const request = new Request(`${ORIGIN}${input}`, { method: 'POST', headers, body: String(init.body) })
      // the DOM environment drops the forbidden Origin header from a Request
      Object.defineProperty(request, 'headers', { value: new Headers(headers) })
      const res = await POST(request)
      posted += 1
      return res
    })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(files, { recursive: true, force: true })
  })

  const q = <T extends Element = HTMLInputElement>(sel: string) => host.querySelector(sel) as T | null
  const launch = async () => {
    const page = await OnboardingPage({ searchParams: Promise.resolve({ step: 'launch' }) })
    await act(async () => root.render(page))
  }
  const mode = (m: string) => q(`[data-onboarding-policy-mode="${m}"]`)
  const cap = () => q('[data-onboarding-policy-field="monthly-cap"]')

  it('shows the defaults while nothing is stored, then the stored policy', async () => {
    await launch()
    expect(mode('ONE_CLICK_CONFIRM')?.checked).toBe(true)
    expect(cap()?.value).toBe('4')

    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO content_hub_policy (tenant_id, publish_mode, monthly_cap, standing_grant_active, updated_by)
         VALUES ($1, 'FULL_AUTO', 7, true, $2)`,
        [tenantId, owner.userId],
      )
    })
    await act(async () => root.unmount())
    root = createRoot(host)
    await launch()
    expect(mode('FULL_AUTO')?.checked).toBe(true)
    expect(cap()?.value).toBe('7')
    expect(q('[data-onboarding-policy-field="standing-grant"]')?.checked).toBe(true)
    expect(q('[data-onboarding-action="save-content-policy"]')).not.toBeNull()
  })

  it('locks the policy for a viewer', async () => {
    ctx.session = viewer
    await launch()
    expect(mode('FULL_AUTO')?.matches(':disabled')).toBe(true)
    expect(mode('ONE_CLICK_CONFIRM')?.matches(':disabled')).toBe(true)
    expect(cap()?.matches(':disabled')).toBe(true)
    expect(q('[data-onboarding-action="save-content-policy"]')).toBeNull()
  })

  async function pick(name: string, bytes: string) {
    const input = q('[data-source-file-input="file"]') as HTMLInputElement
    const before = posted
    await act(async () => {
      Object.defineProperty(input, 'files', { value: [new File([bytes], name)], configurable: true })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      await vi.waitFor(() => expect(posted).toBeGreaterThan(before), { timeout: 20_000 })
    })
  }

  it.each([
    ['en', /macro.*\.xlsx/i, /retry|try again/i],
    ['zh-CN', /宏.*\.xlsx/, /重试/],
  ] as const)('names macro workbooks as the reason (%s)', async (locale, reason, retry) => {
    await act(async () => root.render(h(OnboardingResumeImportWorkbench, { locale })))
    await act(async () => {
      await vi.waitFor(() => expect(q('[data-source-queue-empty]')).not.toBeNull())
    })
    await pick('price.XLSM', 'PK macro')
    await act(async () => {
      await vi.waitFor(() => expect(q('[data-source-submit-alert]')?.textContent).toMatch(reason))
    })
    expect(q('[data-source-submit-alert]')?.textContent).not.toMatch(retry)
    expect(q('[data-source-item]')).toBeNull()
  })

  it('says the same bytes under a new name are already listed', async () => {
    await act(async () => root.render(h(OnboardingResumeImportWorkbench, { locale: 'en' })))
    await act(async () => {
      await vi.waitFor(() => expect(q('[data-source-queue-empty]')).not.toBeNull())
    })
    await pick('first.csv', 'model,power\nA-1,10W\n')
    await act(async () => {
      await vi.waitFor(() => expect(host.querySelectorAll('[data-source-item]')).toHaveLength(1))
    })
    await pick('second.csv', 'model,power\nA-1,10W\n')
    await act(async () => {
      await vi.waitFor(() => expect(q('[data-dedupe-notice]')?.textContent).toMatch(/same file as SRC-01/i))
    })
    expect(host.querySelectorAll('[data-source-item]')).toHaveLength(1)
    expect(host.textContent).not.toContain('Registered import source: SRC-02')
  })
})
