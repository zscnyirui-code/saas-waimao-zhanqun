// @vitest-environment happy-dom
// ADM-MOBILE-LISTS-WIRE（UI-MB-03 / P1）独立锁定验收测试（J2-03 TDD 先红后锁再绿）：
// 1. /mobile/lists 路由会话守卫（未登录重定向 /login 零 fetch）、AppShell 挂载、URL ?tab=&throughOn= 初始化、loading.tsx 与 error.tsx；
// 2. 三 Tab 移动端列表真实接线：M10 联系人（GET /api/crm/contacts）、M11 商品（GET /api/merchant/products）、M12 素材库 3 列网格（GET /api/merchant/assets）+ 分页 + 键盘 Tab 导航；
// 3. 四种状态严格区分（绝不伪装为空数据 0）：loading（骨架 + progress）、empty（HTTP 200 空数组 -> 真实 0）、error（HTTP 500 -> role="alert" + 单模块重试）、unconnected（HTTP 404/501 -> 诚实未接入态，严禁静默降级为 0）；
// 4. RM08 原生 <dialog> 客户交接弹窗：showModal() 顶层模态（无冗余 role="dialog"/aria-modal）、表单必填校验、防重复提交、Escape(cancel) 关闭与 200/500/501 清晰状态反馈；
// 5. RM09 到期跟进列表接线（GET /api/crm/deals/due-followups?throughOn=YYYY-MM-DD）：单查询参数契约、截止日切换与 loading/empty/500+retry/404-501 unconnected 四态诚实区分；
// 6. 前端统一红线：Tokens v2 零硬编码色值、全交互控件 min-h-11（>=44px）、390x844 视口防横向溢出、36 位 UUID 全量脱敏（textContent 与 innerHTML 零原始 UUID）、zh-CN/en 双语 100% 递归对称。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '@/server/auth'

const jar = vi.hoisted(() => new Map<string, string>())
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => negotiateAdminLocale(jar.get('locale'), null),
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => {
    const locale = negotiateAdminLocale(jar.get('locale'), null)
    return createTranslator({ locale, messages: MESSAGES[locale], namespace })
  },
}))

const here = dirname(fileURLToPath(import.meta.url))
const listsDir = join(here, '../src/app/mobile/lists')
const fetcher = vi.fn<typeof fetch>()

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_OR_FULLWIDTH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/

const UUID_CONTACT_1 = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
const UUID_CONTACT_2 = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e'
const UUID_MEMBER_1 = 'c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f'
const UUID_MEMBER_2 = 'd4e5f6a7-b8c9-4d0e-9f2a-3b4c5d6e7f80'
const UUID_PRODUCT_1 = 'e5f6a7b8-c9d0-4e1f-8a3b-4c5d6e7f8091'
const UUID_ASSET_1 = 'f6a7b8c9-d0e1-4f2a-9b4c-5d6e7f8091a2'
const UUID_ASSET_2 = '17b8c9d0-e1f2-4a3b-8c5d-6e7f8091a2b3'
const UUID_ASSET_3 = '28c9d0e1-f2a3-4b4c-9d6e-7f8091a2b3c4'
const UUID_DEAL_1 = '39d0e1f2-a3b4-4c5d-8e7f-8091a2b3c4d5'
const UUID_DEAL_2 = '4ae1f2a3-b4c5-4d6e-9f80-91a2b3c4d5e6'

let sessionToken = ''
let container: HTMLDivElement
let root: Root

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', '')
  const challenge = await startEmailLogin('mobile-lists-wire@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create local test session')
  sessionToken = signed.token
})

beforeEach(() => {
  const view = window as unknown as { happyDOM?: { setViewport(size: { width: number; height: number }): void } }
  view.happyDOM?.setViewport({ width: 390, height: 844 })
  jar.set(SESSION_COOKIE, sessionToken)
  jar.set('locale', 'zh-CN')
  window.history.replaceState(null, '', '/mobile/lists')
  fetcher.mockReset().mockRejectedValue(new Error('unexpected fetch'))
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  jar.clear()
  vi.unstubAllGlobals()
})

afterAll(async () => {
  await endSession(sessionToken)
  vi.unstubAllEnvs()
})

async function renderWithIntl(children: ReactNode, locale: EnabledAdminLocale = 'zh-CN') {
  jar.set('locale', locale)
  await act(async () => {
    root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))
  })
}

function get<T extends HTMLElement>(selector: string, scope: ParentNode = container): T {
  const el = scope.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
}

function setFormFieldValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing native form control value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function collectFiles(dir: string, ext: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectFiles(abs, ext))
    else if (entry.isFile() && entry.name.endsWith(ext)) results.push(abs)
  }
  return results
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object') Object.assign(out, flattenStrings(v, key))
  }
  return out
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('ADM-MOBILE-LISTS-WIRE · 1. 路由级会话守卫、AppShell 挂载、URL 参数初始化与加载/错误边界', () => {
  it('未登录访问 /mobile/lists 由真实会话守卫重定向至 /login，不触发任何 fetch', async () => {
    jar.delete(SESSION_COOKIE)
    const { default: MobileListsPage } = await import('@/app/mobile/lists/page')
    await expect(MobileListsPage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('已登录访问 /mobile/lists 挂载 AppShell、支持 ?tab=products&throughOn=2026-12-20 初始化及 loading.tsx / error.tsx 边界', async () => {
    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      expect(init?.cache ?? req?.cache).toBe('no-store')
      if (url.pathname === '/api/merchant/products') {
        return Response.json({
          products: [
            {
              id: UUID_PRODUCT_1,
              categoryId: null,
              categoryNameZh: '工业阀门',
              sku: 'VLV-900',
              modelNo: 'DN50-PN16',
              nameZh: '不锈钢法兰球阀',
              slug: 'stainless-flange-ball-valve',
              status: 'ACTIVE',
              priceDisplay: 'INQUIRY',
              confirmedFactCount: 6,
              expiredFactCount: 0,
              mainAssetId: null,
              localesWithCopy: ['zh-CN', 'en'],
              revisionCount: 2,
              updatedAtIso: '2026-12-16T08:00:00.000Z',
            },
          ],
        })
      }
      if (url.pathname === '/api/crm/deals/due-followups') {
        expect(url.searchParams.get('throughOn')).toBe('2026-12-20')
        expect(url.searchParams.size).toBe(1)
        return Response.json({ items: [] })
      }
      throw new Error(`Unexpected path on initial products load: ${url.pathname}`)
    })

    const { default: MobileListsPage } = await import('@/app/mobile/lists/page')
    const element = (await MobileListsPage({
      searchParams: Promise.resolve({ tab: 'products', throughOn: '2026-12-20' }),
    })) as ReactElement<Parameters<typeof AppShell>[0]>

    expect(element.props.current).toBe('/mobile/lists')
    await renderWithIntl(element)

    expect(get('[data-lists-tab="products"]').getAttribute('aria-selected')).toBe('true')
    expect(get('[data-products-list]').textContent).toContain('不锈钢法兰球阀')
    expect(get('[data-products-list]').textContent).toContain('VLV-900')
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)

    // loading.tsx 骨架屏校验
    const { default: MobileListsLoading } = await import('@/app/mobile/lists/loading')
    const loadingNode = await MobileListsLoading()
    await renderWithIntl(loadingNode)
    const loadingSection = get('[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(loadingSection.querySelector('progress')).not.toBeNull()
    expect(container.querySelector('main')).toBeNull()
    expect(container.innerHTML).toContain('motion-reduce:animate-none')

    // error.tsx 错误边界校验（绝不泄露内部异常原文或敏感堆栈）
    const resetSpy = vi.fn()
    const { default: MobileListsError } = await import('@/app/mobile/lists/error')
    const boom = Object.assign(new Error('INTERNAL_PG_CONNECTION_SECRET_LEAK'), { digest: 'ERR_MB_LISTS_03' })
    await renderWithIntl(h(MobileListsError, { error: boom, reset: resetSpy }))
    expect(get('[data-route-state="error"] [role="alert"]')).toBeTruthy()
    expect(container.textContent).not.toContain('INTERNAL_PG_CONNECTION_SECRET_LEAK')
    expect(container.textContent).toContain('ERR_MB_LISTS_03')
    const retryBtn = get<HTMLButtonElement>('[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => {
      retryBtn.click()
    })
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })
})

describe('ADM-MOBILE-LISTS-WIRE · 2. M10 联系人 / M11 商品 / M12 素材三列网格真实接线、分页、键盘切换与 36 位 UUID 全量脱敏', () => {
  it('切换三 Tab 分别请求 /api/crm/contacts、/api/merchant/products、/api/merchant/assets，渲染 M12 三列网格与分页且 DOM 零原始 UUID', async () => {
    const fourteenProducts = Array.from({ length: 14 }, (_, idx) => ({
      id: `11111111-2222-4333-8444-${String(idx + 1).padStart(12, '0')}`,
      categoryId: null,
      categoryNameZh: '精密泵阀',
      sku: `SKU-${String(idx + 1).padStart(3, '0')}`,
      modelNo: `MDL-${idx + 1}`,
      nameZh: `精密控制阀 ${idx + 1}（关联 ${UUID_PRODUCT_1}）`,
      slug: `precision-valve-${idx + 1}`,
      status: idx % 2 === 0 ? 'ACTIVE' : 'DRAFT',
      priceDisplay: idx % 2 === 0 ? 'AUTO' : 'INQUIRY',
      confirmedFactCount: 4,
      expiredFactCount: idx === 1 ? 1 : 0,
      mainAssetId: null,
      localesWithCopy: ['zh-CN', 'en'],
      revisionCount: 1,
      updatedAtIso: '2026-12-16T10:00:00.000Z',
    }))

    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/crm/contacts') {
        return Response.json({
          contacts: [
            {
              id: UUID_CONTACT_1,
              name: ' Clara Meyer ',
              company: `Nordic Flow GmbH ${UUID_CONTACT_2}`,
              email: 'clara.meyer@nordic-flow-longdomain.example',
              phone: '+49 40 8899 1122',
              country: 'Germany',
              stage: 'ACTIVE',
              assigneeId: UUID_MEMBER_1,
              updatedAtIso: '2026-12-16T09:30:00.000Z',
            },
          ],
          members: [
            { id: UUID_MEMBER_1, name: 'Lin Wei', role: 'Sales' },
            { id: UUID_MEMBER_2, name: ' Sarah Chen ', role: 'Senior Sales' },
          ],
        })
      }
      if (url.pathname === '/api/merchant/products') {
        return Response.json({ products: fourteenProducts })
      }
      if (url.pathname === '/api/merchant/assets') {
        return Response.json({
          assets: [
            {
              id: UUID_ASSET_1,
              storageKey: `tenants/${UUID_CONTACT_1}/assets/factory-cleanroom.jpg`,
              mediaType: 'IMAGE',
              sourceTag: 'REAL_SHOOT',
              sizeBytes: 409_600,
              updatedAtIso: '2026-12-15T12:00:00.000Z',
            },
            {
              id: UUID_ASSET_2,
              fileName: 'iso9001-certificate-2026.pdf',
              mediaType: 'PDF',
              sourceTag: 'CATALOG',
              sizeBytes: 1_048_576,
              updatedAtIso: '2026-12-14T12:00:00.000Z',
            },
            {
              id: UUID_ASSET_3,
              title: 'Valve Assembly Exploded 3D',
              mediaType: 'VIDEO',
              sourceTag: 'RENDER_3D',
              sizeBytes: 5_242_880,
              updatedAtIso: '2026-12-13T12:00:00.000Z',
            },
          ],
        })
      }
      if (url.pathname === '/api/crm/deals/due-followups') {
        return Response.json({
          items: [{ id: UUID_DEAL_1, expectedNextFollowUpOn: '2026-12-16' }],
        })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { MobileListsWorkbench } = await import('@/app/mobile/lists/mobile-lists-workbench')
    await renderWithIntl(h(MobileListsWorkbench, { locale: 'zh-CN', initialThroughOn: '2026-12-16' }))

    // M10 联系人列表已加载且脱敏
    expect(get('[data-lists-panel="contacts"] [data-list-state="ready"]')).toBeTruthy()
    expect(get('[data-contacts-list]').textContent).toContain('Clara Meyer')
    expect(get('[data-contacts-list]').textContent).toContain('Nordic Flow GmbH')
    expect(get('[data-tab-badge="contacts"]').textContent).toBe('1')
    expect(container.textContent).not.toMatch(RAW_UUID_RE)
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)

    // 键盘 ArrowRight 切换到 M11 商品列表并验证分页（每页 12 条，共 14 条）
    const contactsTab = get<HTMLButtonElement>('[data-lists-tab="contacts"]')
    await act(async () => {
      contactsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(get('[data-lists-tab="products"]').getAttribute('aria-selected')).toBe('true')
    expect(get('[data-lists-panel="products"] [data-list-state="ready"]')).toBeTruthy()
    expect(get('[data-tab-badge="products"]').textContent).toBe('14')
    expect(container.querySelectorAll('[data-product-card]').length).toBe(12)

    const nextPageBtn = get<HTMLButtonElement>('[data-page-next="products"]')
    expect(nextPageBtn.className).toContain('min-h-11')
    await act(async () => {
      nextPageBtn.click()
    })
    expect(container.querySelectorAll('[data-product-card]').length).toBe(2)
    expect(get('[data-products-list]').textContent).toContain('SKU-014')
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)

    // 点击切换到 M12 素材库并验证 3 列网格（grid-cols-3）与路径内嵌 UUID 脱敏
    await act(async () => {
      get<HTMLButtonElement>('[data-lists-tab="assets"]').click()
    })
    expect(get('[data-lists-tab="assets"]').getAttribute('aria-selected')).toBe('true')
    const assetsGrid = get('[data-assets-grid]')
    expect(assetsGrid.className).toContain('grid-cols-3')
    expect(assetsGrid.querySelectorAll('[data-asset-card]').length).toBe(3)
    expect(assetsGrid.textContent).toContain('factory-cleanroom.jpg')
    expect(assetsGrid.textContent).toContain('iso9001-certificate-2026.pdf')
    expect(container.textContent).not.toMatch(RAW_UUID_RE)
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)
  })
})

describe('ADM-MOBILE-LISTS-WIRE · 3. 四种状态严格区分（loading / empty 0 / 500 error+retry / 404-501 unconnected 绝不伪装为空数据 0）', () => {
  it('严格区分加载中、404/501 接口未接入、500 服务端错误单模块重试与 HTTP 200 真实空数据 0', async () => {
    let resolveContacts!: (res: Response) => void
    let productsAttempt = 0
    let contactsCalls = 0
    let followUpsCalls = 0

    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/crm/contacts') {
        contactsCalls += 1
        return new Promise<Response>((resolve) => {
          resolveContacts = resolve
        })
      }
      if (url.pathname === '/api/merchant/products') {
        productsAttempt += 1
        if (productsAttempt === 1) {
          return Response.json({ code: 'external_unavailable' }, { status: 500 })
        }
        return Response.json({ products: [] })
      }
      if (url.pathname === '/api/merchant/assets') {
        return Response.json({ code: 'not_implemented' }, { status: 501 })
      }
      if (url.pathname === '/api/crm/deals/due-followups') {
        followUpsCalls += 1
        return Response.json({ items: [] })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { MobileListsWorkbench } = await import('@/app/mobile/lists/mobile-lists-workbench')
    await renderWithIntl(h(MobileListsWorkbench, { locale: 'zh-CN', initialThroughOn: '2026-12-16' }))

    // 1) 加载中：contacts 显示 loading skeleton + progress，绝不渲染 empty 0
    const loadingBlock = get('[data-lists-panel="contacts"] [data-list-state="loading"]')
    expect(loadingBlock.getAttribute('aria-busy')).toBe('true')
    expect(loadingBlock.querySelector('progress')).not.toBeNull()
    expect(container.querySelector('[data-lists-panel="contacts"] [data-list-state="empty"]')).toBeNull()
    expect(container.querySelector('[data-tab-badge="contacts"]')).toBeNull()

    // 2) HTTP 404 接口未接入：contacts 返回 404 时诚实展示 unconnected，严禁静默降级为 empty 0
    await act(async () => {
      resolveContacts(Response.json({ code: 'not_found' }, { status: 404 }))
    })
    const contactsUnconnected = get('[data-lists-panel="contacts"] [data-list-state="unconnected"]')
    expect(contactsUnconnected.getAttribute('data-http-status')).toBe('404')
    expect(container.querySelector('[data-lists-panel="contacts"] [data-list-state="empty"]')).toBeNull()
    expect(container.querySelector('[data-lists-panel="contacts"] [data-empty-count="0"]')).toBeNull()
    expect(get('[data-tab-badge="contacts"]').textContent).not.toBe('0')

    // 3) HTTP 501 接口未接入：切换到 assets 返回 501 时同样诚实展示 unconnected，绝不显示为 0
    await act(async () => {
      get<HTMLButtonElement>('[data-lists-tab="assets"]').click()
    })
    const assetsUnconnected = get('[data-lists-panel="assets"] [data-list-state="unconnected"]')
    expect(assetsUnconnected.getAttribute('data-http-status')).toBe('501')
    expect(container.querySelector('[data-lists-panel="assets"] [data-list-state="empty"]')).toBeNull()
    expect(get('[data-tab-badge="assets"]').textContent).not.toBe('0')

    // 4) HTTP 500 服务端错误：切换到 products 返回 500 时展示 role="alert" + 可点击重试按钮，绝不伪装为 0
    await act(async () => {
      get<HTMLButtonElement>('[data-lists-tab="products"]').click()
    })
    const productsError = get('[data-lists-panel="products"] [data-list-state="error"]')
    expect(productsError.querySelector('[role="alert"]')).not.toBeNull()
    expect(container.querySelector('[data-lists-panel="products"] [data-list-state="empty"]')).toBeNull()
    expect(get('[data-tab-badge="products"]').textContent).toBe('—')

    // 5) 点击单模块重试：仅重发 /api/merchant/products（不重发 contacts 与 due-followups），HTTP 200 空列表才进入真实 empty 0
    const contactsBeforeRetry = contactsCalls
    const followUpsBeforeRetry = followUpsCalls
    const retryProductsBtn = get<HTMLButtonElement>('[data-list-retry="products"]')
    expect(retryProductsBtn.className).toContain('min-h-11')
    await act(async () => {
      retryProductsBtn.click()
    })
    expect(productsAttempt).toBe(2)
    expect(contactsCalls).toBe(contactsBeforeRetry)
    expect(followUpsCalls).toBe(followUpsBeforeRetry)
    expect(get('[data-lists-panel="products"] [data-list-state="empty"]')).toBeTruthy()
    expect(get('[data-lists-panel="products"] [data-empty-count="0"]').textContent).toBe('0')
    expect(get('[data-tab-badge="products"]').textContent).toBe('0')
  })
})

describe('ADM-MOBILE-LISTS-WIRE · 4. RM08 原生 <dialog> 客户交接流程（表单校验、Escape 关闭、501/500 反馈与防重复提交）', () => {
  it('原生 <dialog> 支持必填校验、Escape(cancel) 关闭恢复焦点、501/500 保留输入反馈与防连点幂等提交', async () => {
    let handoverCalls = 0
    let handoverMode: '501' | '500' | 'pending-200' = '501'
    let resolvePendingHandover!: (res: Response) => void
    const capturedBodies: Array<{ url: string; body: unknown }> = []

    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      const method = init?.method ?? req?.method ?? 'GET'
      if (url.pathname === '/api/crm/contacts' && method === 'GET') {
        return Response.json({
          contacts: [
            {
              id: UUID_CONTACT_1,
              name: 'Henrik Lindqvist',
              company: 'Baltic Marine Systems AB',
              email: 'henrik@baltic-marine.example',
              country: 'Sweden',
              stage: 'ACTIVE',
              ownerName: 'Lin Wei',
              updatedAtIso: '2026-12-16T07:20:00.000Z',
            },
          ],
          members: [
            { id: UUID_MEMBER_1, name: 'Lin Wei', role: 'Sales' },
            { id: UUID_MEMBER_2, name: 'Sarah Chen', role: 'Key Account' },
          ],
        })
      }
      if (url.pathname === '/api/crm/deals/due-followups' && method === 'GET') {
        return Response.json({ items: [] })
      }
      if (url.pathname === `/api/crm/contacts/${UUID_CONTACT_1}/handover` && method === 'POST') {
        handoverCalls += 1
        capturedBodies.push({
          url: url.pathname,
          body: JSON.parse(String(init?.body ?? '{}')),
        })
        if (handoverMode === '501') {
          return Response.json({ code: 'not_implemented' }, { status: 501 })
        }
        if (handoverMode === '500') {
          return Response.json({ code: 'external_unavailable' }, { status: 500 })
        }
        return new Promise<Response>((resolve) => {
          resolvePendingHandover = resolve
        })
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`)
    })

    const { MobileListsWorkbench } = await import('@/app/mobile/lists/mobile-lists-workbench')
    await renderWithIntl(h(MobileListsWorkbench, { locale: 'zh-CN', initialThroughOn: '2026-12-16' }))

    const triggerBtn = get<HTMLButtonElement>('[data-handover-trigger]')
    triggerBtn.focus()
    await act(async () => {
      triggerBtn.click()
    })

    const dialog = get<HTMLDialogElement>('dialog[data-rm08-handover-dialog]')
    expect(dialog.open).toBe(true)
    // MWG dialog 铁律：原生 modal <dialog> 不加冗余 role="dialog" 或 aria-modal
    expect(dialog.getAttribute('role')).toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBeNull()
    // 弹窗打开后 DOM 内依然零原始 36 位 UUID（包括 select options）
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)

    // 1) 未选接手同事直接提交 -> 校验阻断且 0 请求
    const submitBtn = get<HTMLButtonElement>('[data-handover-action="submit"]', dialog)
    await act(async () => {
      submitBtn.click()
    })
    const assigneeSelect = get<HTMLSelectElement>('[data-handover-field="assignee"]', dialog)
    expect(assigneeSelect.getAttribute('aria-invalid')).toBe('true')
    expect(get('[data-handover-error="assignee"]', dialog).getAttribute('role')).toBe('alert')
    expect(handoverCalls).toBe(0)

    // 2) 选择接手同事但交接说明为空 -> 校验阻断且清除同事错误，仍为 0 请求
    const sarahOption = Array.from(assigneeSelect.options).find((opt) => opt.textContent?.includes('Sarah Chen'))
    if (!sarahOption) throw new Error('Expected Sarah Chen option in handover select')
    await act(async () => {
      setFormFieldValue(assigneeSelect, sarahOption.value)
    })
    expect(assigneeSelect.getAttribute('aria-invalid')).toBe('false')

    await act(async () => {
      submitBtn.click()
    })
    const noteTextarea = get<HTMLTextAreaElement>('[data-handover-field="note"]', dialog)
    expect(noteTextarea.getAttribute('aria-invalid')).toBe('true')
    expect(get('[data-handover-error="note"]', dialog).getAttribute('role')).toBe('alert')
    expect(handoverCalls).toBe(0)

    // 3) Escape 触发原生 cancel 事件关闭弹窗并将焦点归还触发按钮
    await act(async () => {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    })
    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)
    expect(handoverCalls).toBe(0)

    // 4) 重新打开，测试 501 未接入与 500 错误保留已填内容并给出清晰反馈
    await act(async () => {
      triggerBtn.click()
    })
    expect(dialog.open).toBe(true)
    await act(async () => {
      setFormFieldValue(get<HTMLSelectElement>('[data-handover-field="assignee"]', dialog), sarahOption.value)
      setFormFieldValue(get<HTMLTextAreaElement>('[data-handover-field="note"]', dialog), '买家下周二确认样品寄送地址，请优先跟进报价单。')
    })
    await act(async () => {
      get<HTMLButtonElement>('[data-handover-action="submit"]', dialog).click()
    })
    expect(handoverCalls).toBe(1)
    expect(dialog.open).toBe(true)
    expect(get('[data-handover-feedback="unconnected"]', dialog)).toBeTruthy()
    expect(get<HTMLTextAreaElement>('[data-handover-field="note"]', dialog).value).toContain('买家下周二确认样品寄送地址')

    handoverMode = '500'
    await act(async () => {
      get<HTMLButtonElement>('[data-handover-action="submit"]', dialog).click()
    })
    expect(handoverCalls).toBe(2)
    expect(dialog.open).toBe(true)
    expect(get('[data-handover-feedback="error"]', dialog).getAttribute('role')).toBe('alert')

    // 5) 切换为慢响应 200，快速双击提交按钮验证防重复提交锁，完成后关闭弹窗并展示成功交接回执
    handoverMode = 'pending-200'
    const activeSubmitBtn = get<HTMLButtonElement>('[data-handover-action="submit"]', dialog)
    await act(async () => {
      activeSubmitBtn.click()
      activeSubmitBtn.click()
    })
    expect(handoverCalls).toBe(3)
    expect(activeSubmitBtn.disabled).toBe(true)
    // 提交飞行中按 Escape 不会强行打断关闭
    await act(async () => {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    })
    expect(dialog.open).toBe(true)

    expect(capturedBodies[2]).toEqual({
      url: `/api/crm/contacts/${UUID_CONTACT_1}/handover`,
      body: {
        targetAssigneeId: UUID_MEMBER_2,
        note: '买家下周二确认样品寄送地址，请优先跟进报价单。',
      },
    })

    await act(async () => {
      resolvePendingHandover(Response.json({ ok: true, assignedTo: 'Sarah Chen' }, { status: 200 }))
    })
    expect(dialog.open).toBe(false)
    const receipt = get('[data-handover-receipt]')
    expect(receipt.getAttribute('role')).toBe('status')
    expect(receipt.textContent).toContain('Henrik Lindqvist')
    expect(receipt.textContent).toContain('Sarah Chen')
    expect(get('[data-contacts-list]').textContent).toContain('Sarah Chen')
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)
  })
})

describe('ADM-MOBILE-LISTS-WIRE · 5. RM09 到期跟进列表（/api/crm/deals/due-followups）四态区分、日期筛选与 UUID 脱敏', () => {
  it('严格遵循 ?throughOn= 单参数契约，完整区分 loading / 501 unconnected / 500 error+retry / 200 empty 0 / 200 数据列表与截止日更新', async () => {
    let resolveFollowUps!: (res: Response) => void
    let followUpPhase: 'pending' | '501' | '500' | 'empty' | 'ready' = 'pending'
    const seenThroughOn: string[] = []

    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/crm/contacts') {
        return Response.json({ contacts: [] })
      }
      if (url.pathname === '/api/crm/deals/due-followups') {
        expect(url.searchParams.size).toBe(1)
        seenThroughOn.push(url.searchParams.get('throughOn') ?? '')
        if (followUpPhase === 'pending') {
          return new Promise<Response>((resolve) => {
            resolveFollowUps = resolve
          })
        }
        if (followUpPhase === '501') {
          return Response.json({ code: 'not_implemented' }, { status: 501 })
        }
        if (followUpPhase === '500') {
          return Response.json({ code: 'external_unavailable' }, { status: 500 })
        }
        if (followUpPhase === 'empty') {
          return Response.json({ items: [] })
        }
        return Response.json({
          items: [
            { id: UUID_DEAL_1, expectedNextFollowUpOn: '2026-12-18' },
            { id: UUID_DEAL_2, expectedNextFollowUpOn: '2026-12-22' },
          ],
        })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { MobileListsWorkbench } = await import('@/app/mobile/lists/mobile-lists-workbench')
    await renderWithIntl(h(MobileListsWorkbench, { locale: 'zh-CN', initialThroughOn: '2026-12-16' }))

    const rm09 = get('[data-rm09-followups]')
    expect(seenThroughOn).toEqual(['2026-12-16'])

    // 1) loading 态
    expect(get('[data-followups-state="loading"]', rm09).getAttribute('aria-busy')).toBe('true')
    expect(rm09.querySelector('[data-followups-state="empty"]')).toBeNull()

    // 2) 501 unconnected 态（绝不伪装为空数据 0）
    await act(async () => {
      resolveFollowUps(Response.json({ code: 'not_implemented' }, { status: 501 }))
    })
    expect(get('[data-followups-state="unconnected"]', rm09)).toBeTruthy()
    expect(rm09.querySelector('[data-followups-state="empty"]')).toBeNull()
    expect(rm09.querySelector('[data-followups-empty-count="0"]')).toBeNull()

    // 3) 点击重新检测进入 500 error 态 + 可点击重试
    followUpPhase = '500'
    await act(async () => {
      get<HTMLButtonElement>('[data-followups-recheck]', rm09).click()
    })
    const errBlock = get('[data-followups-state="error"]', rm09)
    expect(errBlock.querySelector('[role="alert"]')).not.toBeNull()
    expect(rm09.querySelector('[data-followups-state="empty"]')).toBeNull()

    // 4) 点击重试进入 HTTP 200 empty 0 态
    followUpPhase = 'empty'
    await act(async () => {
      get<HTMLButtonElement>('[data-followups-retry]', rm09).click()
    })
    expect(get('[data-followups-state="empty"]', rm09)).toBeTruthy()
    expect(get('[data-followups-empty-count="0"]', rm09).textContent).toBe('0')

    // 5) 修改截止日期并提交，加载真实到期商机列表且 36 位商机 UUID 完全脱敏
    followUpPhase = 'ready'
    const dateInput = get<HTMLInputElement>('input[name="throughOn"]', rm09)
    await act(async () => {
      setFormFieldValue(dateInput, '2026-12-25')
    })
    await act(async () => {
      get<HTMLButtonElement>('[data-followups-apply]', rm09).click()
    })
    expect(seenThroughOn.at(-1)).toBe('2026-12-25')
    const list = get('[data-followups-list]', rm09)
    expect(list.querySelectorAll('[data-followup-item]').length).toBe(2)
    expect(list.textContent).toContain('2026-12-18')
    expect(list.textContent).toContain('2026-12-22')
    expect(container.textContent).not.toMatch(RAW_UUID_RE)
    expect(container.innerHTML).not.toMatch(RAW_UUID_RE)
  })
})

describe('ADM-MOBILE-LISTS-WIRE · 6. Tokens v2 零硬编码色值、min-h-11 触控目标、390px 防横向溢出与 zh-CN/en 双语对称', () => {
  it('独占目录源码零硬编码色值与零冗余 dialog ARIA，双语 JSON 100% 递归对称且英文渲染零中文残留，全控件 min-h-11', async () => {
    const codeFiles = [...collectFiles(listsDir, '.ts'), ...collectFiles(listsDir, '.tsx')]
    expect(codeFiles.length).toBeGreaterThanOrEqual(5)

    for (const file of codeFiles) {
      const code = stripComments(readFileSync(file, 'utf8'))
      expect(code, `${file} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${file} 严禁硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${file} 严禁任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(code, `${file} 原生 <dialog> 严禁冗余 role="dialog" 或 aria-modal`).not.toMatch(/<dialog[^>]*\b(?:role=|aria-modal=)/)
    }

    const zhPath = join(listsDir, 'messages.zh-CN.json')
    const enPath = join(listsDir, 'messages.en.json')
    expect(existsSync(zhPath)).toBe(true)
    expect(existsSync(enPath)).toBe(true)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(zhPath, 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(enPath, 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim().length, `zh-CN 空文案: ${k}`).toBeGreaterThan(0)
      expect(v, `zh-CN 严禁泄露内部代号: ${k}`).not.toMatch(/\b(?:UI-MB-03|M10|M11|M12|RM08|RM09|R3)\b|模拟|原型演示/i)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim().length, `en 空文案: ${k}`).toBeGreaterThan(0)
      expect(v, `en 文案严禁残留中文或全角标点: ${k}`).not.toMatch(CJK_OR_FULLWIDTH_RE)
      expect(v, `en 严禁泄露内部代号: ${k}`).not.toMatch(/\b(?:UI-MB-03|M10|M11|M12|RM08|RM09|R3)\b/i)
    }

    // 390x844 英文视口渲染校验：全量交互控件 min-h-11、容器 min-w-0 防溢出、零中文字符
    fetcher.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname === '/api/crm/contacts') {
        return Response.json({
          contacts: [
            {
              id: UUID_CONTACT_1,
              name: 'Olivia Bennett',
              company: 'Thames Precision Engineering Ltd',
              email: 'olivia.bennett@thames-precision-very-long-domain-example.co.uk',
              country: 'United Kingdom',
              stage: 'NEW_LEAD',
              updatedAtIso: '2026-12-16T11:00:00.000Z',
            },
          ],
        })
      }
      if (url.pathname === '/api/crm/deals/due-followups') {
        return Response.json({
          items: [{ id: UUID_DEAL_1, expectedNextFollowUpOn: '2026-12-16' }],
        })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const { MobileListsWorkbench } = await import('@/app/mobile/lists/mobile-lists-workbench')
    await renderWithIntl(h(MobileListsWorkbench, { locale: 'en', initialThroughOn: '2026-12-16' }), 'en')

    const workbench = get('[data-mobile-lists-workbench]')
    expect(workbench.className).toContain('min-w-0')
    expect(workbench.innerHTML).toContain('[overflow-wrap:anywhere]')
    expect(workbench.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
    expect(workbench.innerHTML).not.toMatch(RAW_UUID_RE)

    const controls = workbench.querySelectorAll<HTMLElement>('button, a, select, input, textarea')
    expect(controls.length).toBeGreaterThan(4)
    for (const ctrl of controls) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.outerHTML}`).toContain('min-h-11')
    }
  })
})

describe('ADM-MOBILE-LISTS-WIRE · 7. 纯 RSC 领域模型边界校验（畸形响应绝不降级为空 0、0000 年份拦截与 UUID 脱敏）', () => {
  it('畸形 JSON 载荷返回 null 触发错误态而非 0、404/501 分类为 unconnected、日期守卫拒绝 0000 年且 UUID 100% 脱敏', async () => {
    const model = await import('@/app/mobile/lists/mobile-lists-model')

    expect(model.normalizeMobileListTab('products')).toBe('products')
    expect(model.normalizeMobileListTab('assets')).toBe('assets')
    expect(model.normalizeMobileListTab('invalid-tab')).toBe('contacts')

    expect(model.normalizeThroughOnDate('2026-12-18', '2026-12-16')).toBe('2026-12-18')
    expect(model.normalizeThroughOnDate('0000-01-01', '2026-12-16')).toBe('2026-12-16')
    expect(model.normalizeThroughOnDate('not-a-date', '2026-12-16')).toBe('2026-12-16')

    expect(model.classifyNon200Status(404)).toEqual({ kind: 'unconnected', httpStatus: 404 })
    expect(model.classifyNon200Status(501)).toEqual({ kind: 'unconnected', httpStatus: 501 })
    expect(model.classifyNon200Status(401)).toEqual({ kind: 'error', reason: 'unauthenticated', httpStatus: 401 })
    expect(model.classifyNon200Status(403)).toEqual({ kind: 'error', reason: 'forbidden', httpStatus: 403 })
    expect(model.classifyNon200Status(500)).toEqual({ kind: 'error', reason: 'server_error', httpStatus: 500 })

    // 畸形对象绝不降级为空列表 []
    expect(model.parseContactsPayload({}, 'Contact')).toBeNull()
    expect(model.parseProductsPayload({ products: 'bad' }, 'Product')).toBeNull()
    expect(model.parseAssetsPayload(null, 'Asset')).toBeNull()
    expect(model.parseDueFollowUpsPayload({ items: [{ id: UUID_DEAL_1, expectedNextFollowUpOn: '2026-12-30' }] }, '2026-12-16')).toBeNull()

    const scrubbed = model.scrubUuidText(`客户 ${UUID_CONTACT_1} 关联素材 ${UUID_ASSET_1}`, 'Item')
    expect(scrubbed).not.toMatch(RAW_UUID_RE)
    expect(model.formatShortRefCode(UUID_CONTACT_1)).not.toMatch(RAW_UUID_RE)

    const paged = model.paginateSlice([1, 2, 3, 4, 5], 2, 2)
    expect(paged).toEqual({ pageItems: [3, 4], currentPage: 2, totalPages: 3, totalItems: 5 })
  })
})
