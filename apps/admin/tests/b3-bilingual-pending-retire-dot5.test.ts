// @vitest-environment node
// B3-01 / C3-05,06,08. One page, two languages: retiring an optional section
// in one draft must not hide another language's outdated company figure.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { GET as numericFacts } from '@/app/api/company/numeric-facts/route'
import { GET as pending } from '@/app/api/company/pending-sync-pages/route'
import { saveDraftAction } from '@/app/editor/actions'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { validateCanvasTransition } from '@/editor/dnd-guards'
import { createHomeDraft, loadHomeDraft } from '@/server/pages'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { getDb, session } = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({ currentSession: session, requireSession: session }))
let locale: EnabledAdminLocale = 'en'
vi.mock('next-intl/server', () => ({
  getRequestConfig: (config: unknown) => config,
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['en']) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const origin = 'https://merchant.example.test'
const endpoint = '/api/company/pending-sync-pages'

function home(lang: EnabledAdminLocale, factId: string): PageData {
  const en = lang === 'en'
  return {
    root: { props: { title: en ? 'Factory' : '工厂' } },
    content: [
      {
        type: 'FactoryStats',
        props: { id: 'scale', title: en ? 'Scale' : '规模', items: [{ label: en ? 'Team' : '员工人数', value: { $fact: factId } }] },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'inquiry',
          title: en ? 'Contact' : '联系工厂',
          extraFields: ['phone'],
          submitLabel: en ? 'Send inquiry' : '发送询盘',
          consentText: en ? 'We will reply shortly.' : '我们会尽快回复。',
          successMessage: en ? 'Received.' : '已收到。',
        },
      },
    ],
  }
}

it('中英首页逐语种撤下旧规模区块：事实页只列当前草稿，最后一个旧引用移除后才清零', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Missing DOM fixture')
  const owner = { tenantId: randomUUID(), userId: randomUUID() }
  const { tenantId, userId } = owner
  const siteId = randomUUID()
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'bilingual-retire','Fixture','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'owner@example.test','Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
      await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES($1,$2,'en',ARRAY['en','zh-CN'])", [siteId, tenantId])
    })
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    session.mockResolvedValue(owner)
    const repo = createPgDatabaseRepositories(db)
    const draft = (n: number) =>
      repo.createDraftFactInDb({
        ...owner,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'employee_count',
        origin: 'OWNER_INPUT',
        value: { t: 'number', n },
      })
    const confirm = (factId: string) => repo.confirmFactInDb({ tenantId, actor: { type: 'USER', id: userId }, factId })
    const original = await draft(60)
    await confirm(original.id)
    const { pageId } = await createHomeDraft(db, owner, siteId, 'en', home('en', original.id))
    expect(await saveDraftAction(pageId, 'zh-CN', 1, home('zh-CN', original.id))).toStrictEqual({ ok: true, draftVersion: 2 })

    const history = () =>
      db.asTenant(
        { ...owner, actor: 'MEMBER', readOnly: true },
        async (tx) =>
          (
            await tx.query<{
              version: number
              id: string
              data: unknown
              fact_id: string | null
              path: string | null
            }>(
              `SELECT v.version,v.id,v.data,u.fact_id,u.json_pointer AS path
        FROM page_version v LEFT JOIN fact_usage u ON u.tenant_id=v.tenant_id AND u.page_version_id=v.id
        WHERE v.tenant_id=$1 AND v.page_id=$2 ORDER BY v.version,u.json_pointer`,
              [tenantId, pageId],
            )
          ).rows,
      )
    const reference = (version: number, lang: EnabledAdminLocale) => ({
      version,
      fact_id: original.id,
      path: '/locales/' + lang + '/content/0/props/items/0/value',
    })
    const baseline = await history()
    expect(baseline).toMatchObject([reference(1, 'en'), reference(2, 'en'), reference(2, 'zh-CN')])

    async function read(lang: EnabledAdminLocale, version: number) {
      const result = await loadHomeDraft(db, owner, lang)
      if (result.status !== 'ok' || !result.page) throw new Error('Missing homepage draft')
      expect(result).toMatchObject({ pageId, draftVersion: version, route: '/' })
      return result.page
    }
    async function retire(lang: EnabledAdminLocale, version: number) {
      // Normal optional-block deletion. Never rewrite a bound value or the required inquiry.
      const before = await read(lang, version)
      const requiredBlockIds = requiredBlockIdsOf(before)
      expect(requiredBlockIds).toEqual(['inquiry'])
      const next = { ...before, content: before.content.filter((block) => block.type !== 'FactoryStats') }
      expect(next.content.map((block) => block.type)).toEqual(['InquiryForm'])
      expect(validateCanvasTransition(before, next, coreRegistry, { requiredBlockIds }).ok).toBe(true)
      expect(await saveDraftAction(pageId, lang, version, next)).toStrictEqual({ ok: true, draftVersion: version + 1 })
      expect(await read(lang, version + 1)).toStrictEqual(next)
      return next
    }

    const env = await setup({ happyDOM: { url: origin + '/facts' } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('self', dom)
      for (const key of ['document', 'location', 'HTMLElement', 'Node', 'MutationObserver', 'ResizeObserver', 'CustomEvent'] as const)
        vi.stubGlobal(key, dom[key])
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      vi.stubGlobal('getComputedStyle', dom.getComputedStyle.bind(dom))
      vi.stubGlobal('requestAnimationFrame', dom.requestAnimationFrame.bind(dom))
      vi.stubGlobal('cancelAnimationFrame', dom.cancelAnimationFrame.bind(dom))
      const { createRoot } = await import('react-dom/client')
      const { default: FactsPage } = await import('@/app/facts/page')

      // Mount the actual workbench without the surrounding Next shell. No HTTP server:
      // only forward its one read to the real route handler for the same owner.
      async function inspect(lang: EnabledAdminLocale, employees: number, listed: number | null) {
        locale = lang
        const profile = await numericFacts()
        expect(profile.status).toBe(200)
        expect(await profile.json()).toStrictEqual({ numericFacts: { employee_count: { t: 'number', n: employees } } })
        const replies: unknown[] = []
        const transport = vi.fn<typeof fetch>(async (input, init) => {
          const req = new Request(input instanceof Request ? input : new URL(String(input), origin), init)
          if (req.method !== 'GET' || req.url !== origin + endpoint) throw new Error('Unexpected request')
          const res = await pending(req)
          replies.push({ status: res.status, body: await res.clone().json() })
          return res
        })
        vi.stubGlobal('fetch', transport)
        const page = await FactsPage()
        expect(page.props.current).toBe('/facts')
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        try {
          const children = page.props.children
          await act(async () => root.render(createElement(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
          await act(async () => {
            await vi.waitFor(() => expect(replies).toHaveLength(1), { timeout: 5000, interval: 10 })
          })
          expect(transport).toHaveBeenCalledTimes(1)
          const pages = listed === null ? [] : [{ siteId, pageId, route: '/', draftVersion: listed }]
          expect(replies).toStrictEqual([{ status: 200, body: { pages, nextCursor: null } }])
          const section = host.querySelector('#pending-sync-title')?.closest('section')
          if (!section) throw new Error('Missing facts worklist')
          const rows = Array.from(section.querySelectorAll('li'))
          expect(rows).toHaveLength(pages.length)
          if (listed === null)
            expect(section.querySelector('[role=status]')?.textContent).toContain(lang === 'en' ? 'No pages pending sync' : '暂无待同步的页面')
          else {
            expect(rows[0]?.querySelector('bdi')?.textContent).toBe('/')
            expect(rows[0]?.querySelector('span')?.textContent).toBe((lang === 'en' ? 'Draft version ' : '草稿版本 ') + listed)
          }
        } finally {
          await act(async () => root.unmount())
          host.remove()
        }
      }
      const updated = await draft(85)
      await inspect('zh-CN', 60, null)
      expect((await confirm(updated.id)).supersededFactId).toBe(original.id)
      await inspect('en', 85, 2)
      const chinese = await read('zh-CN', 2)
      const english = await retire('en', 2)
      expect(await read('zh-CN', 3)).toStrictEqual(chinese)
      await inspect('zh-CN', 85, 3)
      const partial = await history()
      expect(partial.slice(0, 3)).toStrictEqual(baseline)
      expect(partial.slice(3)).toMatchObject([reference(3, 'zh-CN')])
      await retire('zh-CN', 3)
      expect(await read('en', 4)).toStrictEqual(english)
      await inspect('en', 85, null)
      const final = await history()
      expect(final.slice(0, 4)).toStrictEqual(partial)
      expect(final.slice(4)).toMatchObject([{ version: 4, fact_id: null, path: null }])
    } finally {
      await env.teardown()
    }
  } finally {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await fixture.close()
  }
}, 90000)
