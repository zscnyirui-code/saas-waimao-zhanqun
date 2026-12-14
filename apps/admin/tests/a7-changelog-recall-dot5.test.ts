// @vitest-environment node
// A7-06. The platform's changes are explicit local fixtures, not an ops flow.
// Exercise the merchant page body, locale action and GET in-process; no router or real sign-in.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextRequest } from 'next/server'
import { createTranslator } from 'next-intl'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { setLocale } from '@/app/actions'
import { GET } from '@/app/api/changelog/route'
import requestConfig, { LOCALE_COOKIE } from '@/i18n/request'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { getDb, session, cookies } = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn(), cookies: new Map<string, { value: string }>() }))
vi.mock('@/server/session', () => ({ currentSession: session, requireSession: session }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'accept-language': 'en' }),
  cookies: async () => ({ get: (key: string) => cookies.get(key), set: (key: string, value: string) => cookies.set(key, { value }) }),
}))
async function readLocale() {
  const { locale } = await requestConfig({ requestLocale: Promise.resolve(undefined) })
  if (locale !== 'zh-CN' && locale !== 'en') throw new Error('Unsupported locale')
  return locale
}
vi.mock('next-intl/server', () => ({
  getRequestConfig: (cfg: unknown) => cfg,
  getLocale: readLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => {
    const locale = await readLocale()
    return createTranslator({ locale, messages: MESSAGES[locale], namespace })
  },
}))

const origin = 'https://merchant.example.test'
const original = { slug: 'catalogue', title: '导入清单', bodyMd: '旧说明：每次导入 30 行。', publishedAt: '2025-02-01T09:00:00.000Z' }
const corrected = { ...original, title: '导入清单（更正）', bodyMd: '更正：每次导入 50 行。', publishedAt: '2025-02-03T09:00:00.000Z' }
const english = { ...original, title: 'Catalogue import', bodyMd: 'Import 50 rows at a time.' }
const sibling = { slug: 'drafts', title: '查找草稿', bodyMd: '从商品列表打开草稿。', publishedAt: '2025-02-02T09:00:00.000Z' }

it('商户刷新撤下已展开的旧说明，同名英文保留，中文更正后重排且只显示新版', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Missing DOM fixture')
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const userId = randomUUID(),
    tenantId = randomUUID()
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'release-notes','Example','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'reader@example.test','Reader')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'VIEWER','ACTIVE')", [tenantId, userId])
      for (const [locale, item] of [
        ['zh-CN', original],
        ['zh-CN', sibling],
        ['en', english],
      ] as const) {
        await tx.query("INSERT INTO help_article(slug,locale,kind,title,body_md,published_at,status) VALUES($1,$2,'CHANGELOG',$3,$4,$5,'PUBLISHED')", [
          item.slug,
          locale,
          item.title,
          item.bodyMd,
          item.publishedAt,
        ])
      }
    })
    session.mockResolvedValue({ tenantId, userId })
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        return (
          await tx.query<{ id: string; locale: string; slug: string; status: string; stamp: string }>(
            "SELECT id,locale,slug,status,xmin::text AS stamp FROM help_article WHERE kind='CHANGELOG' ORDER BY locale,slug",
          )
        ).rows
      })
    const change = async (republish: boolean) =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const row = republish
          ? await tx.query(
              "UPDATE help_article SET status='PUBLISHED',title=$1,body_md=$2,published_at=$3 WHERE locale='zh-CN' AND slug='catalogue' AND status='ARCHIVED'",
              [corrected.title, corrected.bodyMd, corrected.publishedAt],
            )
          : await tx.query("UPDATE help_article SET status='ARCHIVED' WHERE locale='zh-CN' AND slug='catalogue' AND status='PUBLISHED'")
        expect(row.rowCount).toBe(1)
      })
    const env = await setup({ happyDOM: { url: origin + '/settings' } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      for (const key of ['document', 'location', 'HTMLElement', 'Node', 'CustomEvent', 'MutationObserver', 'ResizeObserver'] as const)
        vi.stubGlobal(key, dom[key])
      vi.stubGlobal('window', dom)
      vi.stubGlobal('self', dom)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      vi.stubGlobal('getComputedStyle', dom.getComputedStyle.bind(dom))
      vi.stubGlobal('requestAnimationFrame', dom.requestAnimationFrame.bind(dom))
      vi.stubGlobal('cancelAnimationFrame', dom.cancelAnimationFrame.bind(dom))
      const { createRoot } = await import('react-dom/client')
      const { default: SettingsPage } = await import('@/app/settings/page')
      const replies: unknown[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const req = new NextRequest(new Request(input instanceof Request ? input : new URL(String(input), origin), init))
        if (req.url !== origin + '/api/changelog' || req.method !== 'GET' || req.cache !== 'no-store') throw new Error('Unexpected settings request')
        const cookie = cookies.get(LOCALE_COOKIE)
        if (!cookie) throw new Error('Language not selected')
        req.cookies.set(LOCALE_COOKIE, cookie.value)
        const response = await GET(req)
        if (response.status !== 200 || response.headers.get('cache-control') !== 'private, no-store') throw new Error('Unexpected response')
        replies.push(await response.clone().json())
        return response
      })
      vi.stubGlobal('fetch', transport)
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      async function open(locale: EnabledAdminLocale) {
        const form = new FormData()
        form.set('locale', locale)
        await setLocale(form)
        expect(cookies.get(LOCALE_COOKIE)?.value).toBe(locale)
        const page = await SettingsPage()
        expect(page.props.current).toBe('/settings')
        await act(async () => root.render(page.props.children))
      }
      async function refresh() {
        const button = host.querySelector<HTMLButtonElement>('section[aria-labelledby=changelog-heading] button')
        if (!button) throw Error('Missing refresh action')
        expect(button.textContent).toBe('刷新')
        await act(async () => button.click())
      }
      async function check(n: number, locale: EnabledAdminLocale, items: (typeof original)[]) {
        await act(async () => {
          await vi.waitFor(() => expect(replies).toHaveLength(n), { timeout: 5000, interval: 10 })
        })
        expect(replies[n - 1]).toStrictEqual({ locale, items })
        const panel = host.querySelector('section[aria-labelledby=changelog-heading]')
        if (!panel) throw Error('Missing changelog panel')
        const triggers = Array.from(panel.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'))
        expect(triggers.map((el) => el.querySelector('bdi')?.textContent)).toEqual(items.map((item) => item.title))
        for (const [i, button] of triggers.entries()) {
          expect(button.querySelector('time')?.dateTime).toBe(items[i]?.publishedAt)
          expect(button.getAttribute('aria-expanded')).toBe('false')
          await act(async () => button.click())
          expect(button.getAttribute('aria-expanded')).toBe('true')
          const body = document.getElementById(button.getAttribute('aria-controls') ?? '')
          expect(body?.textContent).toBe(items[i]?.bodyMd)
        }
        if (n > 1) expect(panel.textContent).not.toContain(original.bodyMd)
        expect(transport).toHaveBeenCalledTimes(n)
      }
      try {
        const initial = await snapshot()
        expect(initial).toHaveLength(3)
        await open('zh-CN')
        await check(1, 'zh-CN', [sibling, original])
        expect(await snapshot()).toStrictEqual(initial)

        await change(false)
        const archived = await snapshot()
        expect(archived.map((r) => r.id)).toEqual(initial.map((r) => r.id))
        expect(archived.filter((r) => r.status === 'ARCHIVED')).toMatchObject([{ locale: 'zh-CN', slug: original.slug }])
        await refresh()
        await check(2, 'zh-CN', [sibling])
        await open('en')
        await check(3, 'en', [english])
        await open('zh-CN')
        await check(4, 'zh-CN', [sibling])
        expect(await snapshot()).toStrictEqual(archived)

        await change(true)
        const final = await snapshot()
        expect(final.map((r) => r.id)).toEqual(initial.map((r) => r.id))
        const others = (rows: typeof initial) => rows.filter((r) => r.locale === 'en' || r.slug === sibling.slug)
        expect(others(final)).toStrictEqual(others(initial))
        await refresh()
        await check(5, 'zh-CN', [corrected, sibling])
        await open('en')
        await check(6, 'en', [english])
        expect(await snapshot()).toStrictEqual(final)
      } finally {
        await act(async () => root.unmount())
        host.remove()
      }
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    cookies.clear()
    vi.unstubAllEnvs()
    await fixture.close()
  }
}, 120000)
