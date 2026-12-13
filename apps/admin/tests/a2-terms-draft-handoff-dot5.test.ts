// @vitest-environment node
// A2-01/09 × B3-02: two independent form trees and two authorized local sessions.
// Render the page content in a DOM fixture, retaining Node's native same-origin request streams.
import { createTestDb } from '@platform/db/testing'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as policies } from '../src/app/api/company/trade-terms/route'
import { GET, PUT } from '../src/app/api/merchant/company/trade-terms/incoterms/route'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getRequestConfig: (callback: unknown) => callback, getLocale: async () => 'zh-CN' }))

const origin = 'https://merchant.example.test'
const ordered = '/api/merchant/company/trade-terms/incoterms'
const details = '/api/company/trade-terms'
const initial = ['CIF', 'EXW']
const adjacent = { ports: ['Da Nang'], sample_policy: 'Sample on request', warranty: '12 months', after_sales: 'Remote support' }

async function login(role: 'OWNER' | 'EDITOR') {
  const email = role.toLowerCase() + '-terms@example.test'
  const challenge = await startEmailLogin(email)
  const member = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!member) throw new Error('Missing local merchant fixture')
  return { ...member, role }
}
type Member = Awaited<ReturnType<typeof login>>

it('业主先保存时编辑的旧草稿不会覆盖同事；主动重读再调整顺序，重开后条款与两次署名一致', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected a DOM fixture')
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const members: Member[] = []
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    const editor = await login('EDITOR')
    const owner = await login('OWNER')
    members.push(editor, owner)
    const { tenantId } = owner
    expect(editor.tenantId).toBe(tenantId)
    expect(editor.userId).not.toBe(owner.userId)
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'draft-terms','Fixture','示例','VN','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      for (const member of members) {
        await tx.query('INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,$3)', [member.userId, member.email, member.role])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,$3,'ACTIVE')", [tenantId, member.userId, member.role])
      }
      await tx.query('INSERT INTO company_profile(tenant_id,trade_terms) VALUES ($1,$2::jsonb)', [
        tenantId,
        JSON.stringify({ ...adjacent, incoterms: initial }),
      ])
    })
    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const profile = await tx.query('SELECT trade_terms AS terms, xmin::text AS version FROM company_profile WHERE tenant_id=$1', [tenantId])
        const audits = await tx.query('SELECT id,actor_type,actor_id,action,target_id FROM audit_log WHERE tenant_id=$1 ORDER BY created_at,id', [tenantId])
        return { profile: profile.rows[0], audits: audits.rows }
      })
    const audit = (member: Member) => ({
      id: expect.any(String),
      actor_type: 'USER',
      actor_id: member.userId,
      action: 'brand.trade_terms.set',
      target_id: tenantId,
    })
    const original = await snapshot()
    expect(original.audits).toEqual([])

    const env = await setup({ happyDOM: { url: origin + '/facts/incoterms' } })
    const roots: Root[] = []
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('self', dom)
      vi.stubGlobal('location', dom.location)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { createRoot } = await import('react-dom/client')
      const { default: IncotermsPage } = await import('@/app/facts/incoterms/page')
      const receipts: { method: string; status: number; revision?: string; request: unknown }[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const request = new Request(input instanceof Request ? input : new URL(String(input), origin), init)
        const { url, method } = request
        const isPolicy = url === origin + details && method === 'GET'
        if (!isPolicy && (url !== origin + ordered || !['GET', 'PUT'].includes(method))) throw new Error('Unexpected form request')
        if (method === 'PUT') request.headers.set('origin', origin)
        const body = method === 'PUT' ? await request.clone().json() : null
        const response = await (isPolicy ? policies() : method === 'PUT' ? PUT(request) : GET(request))
        const result = (await response.clone().json()) as { revision?: string }
        receipts.push({ method, status: response.status, revision: result.revision, request: body })
        return response
      })
      vi.stubGlobal('fetch', transport)
      async function settle(n: number) {
        await act(async () => {
          await vi.waitFor(() => expect(receipts).toHaveLength(n), { timeout: 5000, interval: 10 })
        })
        expect(transport).toHaveBeenCalledTimes(n)
      }

      // Deliver each click under that window's original session, including the stale editor's save.
      async function open(member: Member) {
        const select = () => cookie.mockImplementation((key: string) => (key === SESSION_COOKIE ? { value: member.token } : undefined))
        select()
        const page = await IncotermsPage()
        expect(page.props.current).toBe('/facts/incoterms')
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        roots.push(root)
        const next = receipts.length + 1
        await act(async () => root.render(page.props.children))
        await settle(next)
        async function click(label: string, withRequest = false) {
          const button = Array.from(host.querySelectorAll('button')).find((x) => x.textContent?.trim() === label)
          if (!button || button.disabled) throw new Error('Expected active button: ' + label)
          select()
          const n = receipts.length + (withRequest ? 1 : 0)
          await act(async () => button.click())
          await settle(n)
        }
        async function toggle(code: string) {
          const option = Array.from(host.querySelectorAll<HTMLInputElement>('fieldset input[type=checkbox]')).find(
            (x) => x.closest('label')?.textContent === code,
          )
          if (!option) throw new Error('Expected checkbox: ' + code)
          select()
          await act(async () => option.click())
        }
        const displayed = () => Array.from(host.querySelectorAll('ol > li'), (row) => row.textContent?.trim())
        return { host, click, toggle, displayed }
      }

      const draft = await open(editor)
      await draft.click('调整')
      await draft.toggle('FCA')
      const proposed = ['CIF', 'EXW', 'FCA']
      expect(draft.displayed()).toEqual(proposed)
      const other = await open(owner)
      expect(other.displayed()).toEqual(initial)
      const baseline = receipts[0]?.revision
      expect(baseline).toMatch(/^[0-9a-f]{64}$/)
      expect(receipts[1]?.revision).toBe(baseline)
      expect(await snapshot()).toStrictEqual(original)
      await other.click('调整')
      await other.toggle('EXW')
      await other.toggle('DAP')
      await other.click('保存', true)
      const first = ['CIF', 'DAP']
      expect(other.displayed()).toEqual(first)
      expect(other.host.querySelector('[role=status]')?.textContent).toBe('贸易术语已保存。')
      expect(receipts[2]?.request).toEqual({ expectedRevision: baseline, incoterms: first })
      const saved = await snapshot()
      expect(saved.profile).toMatchObject({ terms: { ...adjacent, incoterms: first } })
      expect(saved.audits).toEqual([audit(owner)])

      expect(draft.displayed()).toEqual(proposed)
      await draft.click('保存', true)
      expect(receipts[3]).toMatchObject({ status: 409, request: { expectedRevision: baseline, incoterms: proposed } })
      expect(draft.host.querySelector('[role=alert]')?.textContent).toBe('企业档案已变更。请重新读取后再调整。')
      expect(draft.host.querySelector('fieldset')).toBeNull()
      expect(await snapshot()).toStrictEqual(saved)
      await draft.click('重新读取', true)
      expect(draft.displayed()).toEqual(first)
      const refreshed = receipts[4]?.revision
      expect(refreshed).toBe(receipts[2]?.revision)
      expect(refreshed).not.toBe(baseline)
      await draft.click('调整')
      for (const code of ['CIF', 'FCA', 'CIF']) await draft.toggle(code)
      const final = ['DAP', 'FCA', 'CIF']
      expect(draft.displayed()).toEqual(final)
      expect(await snapshot()).toStrictEqual(saved)
      await draft.click('保存', true)
      expect(receipts[5]?.request).toEqual({ expectedRevision: refreshed, incoterms: final })
      expect(draft.host.querySelector('[role=status]')?.textContent).toBe('贸易术语已保存。')
      const revised = await snapshot()
      expect(revised.profile).toMatchObject({ terms: { ...adjacent, incoterms: final } })
      expect(revised.audits).toEqual([saved.audits[0], audit(editor)])

      getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
      const reopened = await open(owner)
      expect(reopened.displayed()).toEqual(final)
      expect(receipts[6]?.revision).toBe(receipts[5]?.revision)
      expect(receipts[6]?.revision).not.toBe(refreshed)
      await reopened.click('其他贸易条款', true)
      expect(Array.from(reopened.host.querySelectorAll('dd'), (row) => row.textContent)).toEqual([
        adjacent.sample_policy,
        adjacent.warranty,
        adjacent.after_sales,
      ])
      expect(receipts.map((r) => r.method + ':' + r.status)).toEqual(['GET:200', 'GET:200', 'PUT:200', 'PUT:409', 'GET:200', 'PUT:200', 'GET:200', 'GET:200'])
      expect(await snapshot()).toStrictEqual(revised)
      expect(transport).toHaveBeenCalledTimes(8)
    } finally {
      await act(async () => {
        for (const root of roots) root.unmount()
      })
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    for (const member of members) await endSession(member.token)
    vi.unstubAllEnvs()
    await fixture.close()
  }
}, 120_000)
