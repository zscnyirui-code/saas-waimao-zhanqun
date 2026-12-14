// @vitest-environment node
// C3-12 / D1-12：真实 FormInventory 请求在进程内交给 #197 的 GET。
// 只有 React 使用 DOM 夹具，数据库和 Request/Response 使用 Node；不提交任何表单。
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { act, createElement as h } from 'react'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { GET } from '@/app/api/merchant/sites/[siteId]/inquiry-form-fields/route'
import en from '@/app/editor/form-inventory/en.json'
import zh from '@/app/editor/form-inventory/zh-CN.json'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (n: number) => 'c3120908-0000-4000-8000-' + String(n).padStart(12, '0')
const member = { tenantId: id(1), userId: id(2) }
const siteId = id(3)
const origin = 'https://editor.example.test'
const path = '/api/merchant/sites/' + siteId + '/inquiry-form-fields'
const pageId = (n: number) => id(100 + n)
const version = (n: number) => (n === 21 ? 7 : 100 + n)
type Locale = 'en' | 'zh-CN'
const form = (blockId: string, extraFields: string[]) => ({
  type: 'InquiryForm',
  props: { id: blockId, extraFields, title: 'FIXTURE_FORM', consentText: 'FIXTURE_CONSENT', submitLabel: 'FIXTURE_BUTTON', successMessage: 'FIXTURE_NOTE' },
})
const draft = (...content: unknown[]) => ({ root: { props: { title: 'FIXTURE_PAGE' } }, content })
function locales(n: number) {
  if (n === 19) return { en: draft(form('other-form', ['company'])) }
  if (n === 20) return { en: draft(form('common-form', ['country'])), 'zh-CN': draft(form('common-form', ['quantity', 'attachment'])) }
  if (n === 21) {
    const target = (fields: string[]) =>
      draft(
        {
          type: 'Section',
          props: { id: 'field-section', background: 'default', width: 'container', padding: 'normal', children: [form('common-form', fields)] },
        },
        form('empty-form', []),
      )
    return { en: target(['attachment', 'quantity', 'phone']), 'zh-CN': target(['company', 'country', 'phone']) }
  }
  return { en: draft(), 'zh-CN': draft() }
}
let fixture: TestDb
let db: Db
beforeAll(async () => {
  fixture = await createTestDb({ engine: process.env.TEST_DB === 'bridge' ? 'bridge' : 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'inventory-qa','Fixture','样例','CN','lighting','1.0','ACTIVE')",
      [member.tenantId],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'editor@example.test','Fixture')", [member.userId])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'EDITOR')", [member.tenantId, member.userId])
    await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES($1,$2,'en',ARRAY['en','zh-CN'])", [siteId, member.tenantId])
    for (let n = 21; n >= 1; n--) {
      await tx.query("INSERT INTO page(id,tenant_id,site_id,route,page_type,draft_version,draft_data) VALUES($1,$2,$3,$4,'CUSTOM',$5,$6::jsonb)", [
        pageId(n),
        member.tenantId,
        siteId,
        '/inventory-' + n,
        version(n),
        JSON.stringify({ schemaVersion: 1, locales: locales(n) }),
      ])
    }
  })
}, 120000)
afterAll(async () => {
  await fixture?.close()
})

async function inspect(locale: Locale, position: 20 | 21, labels: string[]) {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw Error('Missing offline DOM fixture')
  const env = await setup({ happyDOM: { url: origin } })
  const copy = locale === 'en' ? en : zh
  const scopes: TenantCtx[] = []
  const entry: Db = {
    ...db,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return db.asTenant(ctx, fn)
    },
  }
  currentSession.mockReset().mockResolvedValue(member)
  getDb.mockReset().mockResolvedValue(entry)
  const reads: Promise<Response>[] = []
  const transport = vi.fn<typeof fetch>((input, init) => {
    const request = new Request(input instanceof Request ? input : new URL(String(input), origin), init)
    const url = new URL(request.url)
    if (url.origin !== origin || url.pathname !== path || request.method !== 'GET' || request.body !== null) throw Error('Unexpected route')
    const result = GET(request, { params: Promise.resolve({ siteId }) })
    reads.push(result)
    return result.then((response) => response.clone())
  })
  try {
    const dom = env.getVmContext() as unknown as Window & typeof globalThis
    vi.stubGlobal('window', dom)
    vi.stubGlobal('document', dom.document)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', transport)
    const { createRoot } = await import('react-dom/client')
    const { FormInventory } = await import('@/app/editor/form-inventory')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const guard = () => {
      expect(host.innerHTML).not.toMatch(/FIXTURE_|common-form|other-form|empty-form|field-section|c3120908-/)
      expect(host.querySelector('form,input,textarea,select,[role=alert]')).toBeNull()
    }
    async function click(label: string, after?: string) {
      const button = Array.from(host.querySelectorAll('button')).find((btn) => btn.textContent?.trim() === label)
      if (!button || button.disabled) throw Error('Missing enabled inventory action')
      const index = reads.length
      await act(async () => button.click())
      expect(transport).toHaveBeenCalledTimes(index + 1)
      const address = path + '?locale=' + locale + (after ? '&after=' + after : '')
      expect(transport.mock.calls[index]).toMatchObject([address, { method: 'GET', mode: 'same-origin', cache: 'no-store', redirect: 'error' }])
      const body = await act(async () => {
        const response = await reads[index]
        if (!response) throw Error('Missing inventory response')
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
        expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
        return await response.json()
      })
      expect(JSON.stringify(body)).not.toContain('FIXTURE_')
      expect(transport).toHaveBeenCalledTimes(index + 1)
      expect(currentSession).toHaveBeenCalledTimes(index + 1)
      expect(scopes).toHaveLength(index + 1)
      expect(scopes[index]).toStrictEqual({ ...member, actor: 'MEMBER', readOnly: true })
      guard()
      return body
    }
    try {
      await act(async () => root.render(h(FormInventory, { siteId, pageId: pageId(position), locale })))
      expect(transport).not.toHaveBeenCalled()
      expect(currentSession).not.toHaveBeenCalled()
      expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false')
      const first = await click(copy.title)
      expect(first.pages).toHaveLength(20)
      expect(first.pages.map((row: { pageId: string }) => row.pageId)).toEqual(Array.from({ length: 20 }, (_, i) => pageId(i + 1)))
      expect(first.nextCursor).toBe(pageId(20))
      if (locale === 'zh-CN') expect(first.pages[18]).toStrictEqual({ pageId: pageId(19), draftVersion: 119, scanState: 'NO_DRAFT', forms: [] })
      expect(first.pages[19]).toStrictEqual({
        pageId: pageId(20),
        draftVersion: 120,
        scanState: 'CHECKED',
        forms: [{ blockId: 'common-form', extraFields: locale === 'en' ? ['country'] : ['quantity', 'attachment'] }],
      })
      if (position === 21) {
        expect(host.querySelector('[role=status]')?.textContent).toBe(copy.pending)
        expect(host.querySelector('dl')).toBeNull()
        expect(host.textContent).not.toContain(copy.noForms)
        expect(host.textContent).not.toContain(copy.NO_DRAFT)
        const second = await click(copy.continue, first.nextCursor)
        expect(second).toStrictEqual({
          pages: [
            {
              pageId: pageId(21),
              draftVersion: 7,
              scanState: 'CHECKED',
              forms: [
                { blockId: 'common-form', extraFields: locale === 'en' ? ['attachment', 'quantity', 'phone'] : ['company', 'country', 'phone'] },
                { blockId: 'empty-form', extraFields: [] },
              ],
            },
          ],
          nextCursor: null,
        })
      }
      expect(host.querySelector('[role=status]')?.textContent).toBe(copy.draft + ' ' + version(position))
      expect(Array.from(host.querySelectorAll('dt'), (node) => node.textContent)).toStrictEqual(labels.map((_, i) => copy.form + ' ' + (i + 1)))
      expect(Array.from(host.querySelectorAll('dd'), (node) => node.textContent)).toStrictEqual(labels)
      expect(host.textContent).not.toContain(copy.continue)
      expect(transport).toHaveBeenCalledTimes(position === 20 ? 1 : 2)
    } finally {
      await act(async () => root.unmount())
      host.remove()
    }
  } finally {
    vi.unstubAllGlobals()
    await env.teardown()
  }
}

it('第 20 页英文：存在后续批次也只读取当前页所在批次', () => inspect('en', 20, ['Country']))
it('第 20 页简体：上一页仅有英文，不回退、不串用同名区块', () => inspect('zh-CN', 20, ['数量、附件']))
it('第 21 页英文：明确续读真实游标，依次展示嵌套表单和无附加项表单', () => inspect('en', 21, ['Attachment, Quantity, Phone', 'No optional fields']))
it('第 21 页简体：同页同标识，不沿用英文或上一页的字段和版本', () => inspect('zh-CN', 21, ['公司、国家、电话', '无可选字段']))
