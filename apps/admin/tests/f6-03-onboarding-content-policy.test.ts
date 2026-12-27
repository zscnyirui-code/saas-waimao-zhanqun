// @vitest-environment happy-dom
// F6-03（决策 53）独立真库 + 向导 UI 验收测试：
// 1. 开通向导第 6 步（launch）提供“一键确认”与“全自动”两种文章发布方式，预先选中“一键确认（ONE_CLICK_CONFIRM）”，每月上限默认 4 篇；
// 2. 挂载及 1..6 步切换保持 0 次自动 fetch，保留 6 个 Stepper 节点、6 项 data-onboarding-task、h2 步骤主标题、英文零中文字符及全控件 min-h-11；
// 3. 点击保存按钮调用 POST /api/onboarding/content-policy 写入真库 content_hub_policy + audit_log，与 /marketing/content-hub 同步生效，并严格执行 site.publish 权限与跨租户隔离。

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Db } from '@platform/db'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({
  db: null as Db | null,
  session: null as AdminSession | null,
}))

vi.mock('@/server/db', () => ({
  getDb: async () => {
    if (!ctx.db) throw new Error('Test DB not initialized')
    return ctx.db
  },
}))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => {
    if (!ctx.session) throw new Error('unauthenticated')
    return ctx.session
  },
}))

import { GET as getContentPolicy, POST as postContentPolicy, PUT as putContentPolicy } from '@/app/api/onboarding/content-policy/route'
import en from '@/app/onboarding/messages/en.json'
import zhCN from '@/app/onboarding/messages/zh-CN.json'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'
import { loadF6ContentHubWorkspace } from '@/server/r3-marketing-store'

const ORIGIN = 'https://admin.neutral-host.test'
const CJK_RE = /[\u4e00-\u9fff]/
const HERE = dirname(fileURLToPath(import.meta.url))

function flattenKeys(obj: unknown, prefix = ''): string[] {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return []
  const keys: string[] = []
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...flattenKeys(v, path))
    } else {
      keys.push(path)
    }
  }
  return keys
}

function makePolicyRequest(method: 'GET' | 'POST' | 'PUT', body?: unknown, origin: string | null = ORIGIN): Request {
  const url = `${ORIGIN}/api/onboarding/content-policy`
  const req = new Request(url, {
    method,
    headers:
      method === 'GET'
        ? { accept: 'application/json' }
        : {
            ...(origin ? { origin } : {}),
            'content-type': 'application/json',
            accept: 'application/json',
          },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  if (method !== 'GET' && origin && req.headers.get('origin') !== origin) {
    const hdrs = new Headers({
      origin,
      'content-type': 'application/json',
      accept: 'application/json',
    })
    Object.defineProperty(req, 'headers', { value: hdrs })
  }
  return req
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('F6-03 · Onboarding Wizard content publishing mode pre-selection, monthly cap default 4, and PostgreSQL persistence', () => {
  let tdb: TestDb
  let db: Db
  let host: HTMLDivElement
  let root: Root

  const tenantA = randomUUID()
  const tenantB = randomUUID()
  const ownerA: AdminSession = { tenantId: tenantA, userId: randomUUID() }
  const viewerA: AdminSession = { tenantId: tenantA, userId: randomUUID() }
  const ownerB: AdminSession = { tenantId: tenantB, userId: randomUUID() }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.db = db

    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tid, slug] of [
        [tenantA, 'f603-onboard-a'],
        [tenantB, 'f603-onboard-b'],
      ] as const) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1::uuid, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [tid, slug],
        )
      }
      for (const [s, role, email] of [
        [ownerA, 'OWNER', 'owner-a@f603.test'],
        [viewerA, 'VIEWER', 'viewer-a@f603.test'],
        [ownerB, 'OWNER', 'owner-b@f603.test'],
      ] as const) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [s.userId, email, role])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [s.tenantId, s.userId, role])
      }
    })
  }, 120_000)

  beforeEach(() => {
    ctx.session = null
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    await tdb?.close()
  })

  it('maintains symmetric en/zh-CN onboarding keys, zero CJK in en, zero automatic fetch across Steps 1..6, pre-selects ONE_CLICK_CONFIRM, and defaults monthlyCap to 4', async () => {
    expect(flattenKeys(en).sort()).toEqual(flattenKeys(zhCN).sort())
    const enRaw = readFileSync(resolve(HERE, '../src/app/onboarding/messages/en.json'), 'utf8')
    expect(enRaw).not.toMatch(CJK_RE)

    const fetchSpy = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchSpy)

    await act(async () => {
      root.render(h(StrictMode, null, h(OnboardingWizard, { locale: 'en' })))
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(host.querySelectorAll('[data-slot="stepper-item"]')).toHaveLength(6)

    // Advance Steps 1 -> 6 without triggering any implicit network request
    for (let i = 0; i < 5; i += 1) {
      const nextBtn = host.querySelector<HTMLButtonElement>('[data-onboarding-action="next"]')
      expect(nextBtn).not.toBeNull()
      await act(async () => {
        nextBtn?.click()
      })
    }
    expect(fetchSpy).not.toHaveBeenCalled()

    const launchSection = host.querySelector<HTMLElement>('[data-onboarding-step="launch"]')
    expect(launchSection).not.toBeNull()
    expect(launchSection?.textContent ?? '').not.toMatch(CJK_RE)
    expect(launchSection?.querySelectorAll('[data-onboarding-task]')).toHaveLength(6)
    expect(launchSection?.querySelector('h2')?.textContent).toBe(en.l11.title)

    const policyCard = launchSection?.querySelector<HTMLElement>('[data-onboarding-content-policy]')
    expect(policyCard).not.toBeNull()
    expect(policyCard?.querySelector('h3')?.textContent).toBe(en.contentPolicy.heading)

    const oneClickRadio = policyCard?.querySelector<HTMLInputElement>('input[type="radio"][value="ONE_CLICK_CONFIRM"]')
    const fullAutoRadio = policyCard?.querySelector<HTMLInputElement>('input[type="radio"][value="FULL_AUTO"]')
    const capInput = policyCard?.querySelector<HTMLInputElement>('input[data-onboarding-policy-field="monthly-cap"]')
    const saveBtn = policyCard?.querySelector<HTMLButtonElement>('button[data-onboarding-action="save-content-policy"]')

    expect(oneClickRadio?.checked).toBe(true)
    expect(fullAutoRadio?.checked).toBe(false)
    expect(capInput?.value).toBe('4')
    expect(capInput?.className).toContain('min-h-11')
    expect(saveBtn?.className).toContain('min-h-11')

    // Invalid monthly cap (> 20) blocks network request, sets aria-invalid="true", shows role="alert", and focuses input
    await act(async () => {
      if (capInput) setInputValue(capInput, '25')
    })
    await act(async () => {
      saveBtn?.click()
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(capInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(capInput)
    expect(policyCard?.querySelector('[data-onboarding-policy-error="monthly-cap"][role="alert"]')).not.toBeNull()
  })

  it('persists pre-selected ONE_CLICK_CONFIRM + monthlyCap=4 and FULL_AUTO updates to PostgreSQL content_hub_policy, enforces RBAC, and syncs with Content Hub', async () => {
    // 1. Unauthenticated -> 401; Cross-origin -> 403; VIEWER -> 403 forbidden_policy_role
    ctx.session = null
    expect((await getContentPolicy(makePolicyRequest('GET'))).status).toBe(401)
    expect((await postContentPolicy(makePolicyRequest('POST', { publishMode: 'ONE_CLICK_CONFIRM', monthlyCap: 4 }))).status).toBe(401)

    ctx.session = ownerA
    expect((await postContentPolicy(makePolicyRequest('POST', { publishMode: 'ONE_CLICK_CONFIRM', monthlyCap: 4 }, 'https://evil.test'))).status).toBe(403)

    ctx.session = viewerA
    const viewerPost = await postContentPolicy(makePolicyRequest('POST', { publishMode: 'ONE_CLICK_CONFIRM', monthlyCap: 4 }))
    expect(viewerPost.status).toBe(403)
    expect((await viewerPost.json()).code).toBe('forbidden_policy_role')

    // 2. Default GET before any row exists returns pre-selected ONE_CLICK_CONFIRM + monthlyCap=4
    ctx.session = ownerA
    const initialGet = await getContentPolicy(makePolicyRequest('GET'))
    expect(initialGet.status).toBe(200)
    expect(await initialGet.json()).toEqual({
      publishMode: 'ONE_CLICK_CONFIRM',
      monthlyCap: 4,
      standingGrantActive: false,
      canWrite: true,
    })

    // 3. Drive real UI Save in Step 6 wired directly to POST /api/onboarding/content-policy
    const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      if (url.endsWith('/api/onboarding/content-policy')) {
        ctx.session = ownerA
        const bodyObj = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
        return postContentPolicy(makePolicyRequest('POST', bodyObj))
      }
      throw new Error(`Unexpected URL: ${url}`)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await act(async () => {
      root.render(h(OnboardingWizard, { locale: 'zh-CN', step: 'launch' }))
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-onboarding-action="save-content-policy"]')
    expect(saveBtn).not.toBeNull()

    // Save pre-selected default (ONE_CLICK_CONFIRM + 4)
    await act(async () => {
      saveBtn?.click()
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-onboarding-policy-status="saved"][role="status"]')).not.toBeNull()

    const hubDefault = await loadF6ContentHubWorkspace(ownerA)
    expect(hubDefault.policy).toMatchObject({
      publishMode: 'ONE_CLICK_CONFIRM',
      monthlyCap: 4,
      standingGrantActive: false,
    })

    // Switch to FULL_AUTO + standing grant + monthlyCap = 8 and save
    const fullAutoRadio = host.querySelector<HTMLInputElement>('input[type="radio"][value="FULL_AUTO"]')
    await act(async () => {
      fullAutoRadio?.click()
    })
    const grantCheckbox = host.querySelector<HTMLInputElement>('input[data-onboarding-policy-field="standing-grant"]')
    const capInput = host.querySelector<HTMLInputElement>('input[data-onboarding-policy-field="monthly-cap"]')
    await act(async () => {
      grantCheckbox?.click()
      if (capInput) setInputValue(capInput, '8')
    })
    await act(async () => {
      saveBtn?.click()
    })

    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const hubUpdated = await loadF6ContentHubWorkspace(ownerA)
    expect(hubUpdated.policy).toMatchObject({
      publishMode: 'FULL_AUTO',
      monthlyCap: 8,
      standingGrantActive: true,
    })

    // PUT also works and Tenant B remains strictly isolated at default ONE_CLICK_CONFIRM + 4
    ctx.session = ownerB
    expect(await (await getContentPolicy(makePolicyRequest('GET'))).json()).toMatchObject({
      publishMode: 'ONE_CLICK_CONFIRM',
      monthlyCap: 4,
      standingGrantActive: false,
    })
    const putB = await putContentPolicy(makePolicyRequest('PUT', { publishMode: 'ONE_CLICK_CONFIRM', monthlyCap: 6 }))
    expect(putB.status).toBe(200)
    expect((await loadF6ContentHubWorkspace(ownerB)).policy).toMatchObject({
      publishMode: 'ONE_CLICK_CONFIRM',
      monthlyCap: 6,
      standingGrantActive: false,
    })
  })
})
