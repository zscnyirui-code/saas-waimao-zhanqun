// @vitest-environment node
// A1 × B3-01. Render both real page bodies; resolve the homepage href locally
// instead of starting a browser/router. The only transport is the actual GET.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/company/pending-sync-pages/route'
import { saveDraftAction } from '../src/app/editor/actions'
import { requestCode, signOut, verifyCode } from '../src/app/login/actions'
import { INITIAL_LOGIN_STATE } from '../src/app/login/state'
import { endSession, SESSION_COOKIE } from '../src/server/auth'
import { createHomeDraft } from '../src/server/pages'
import { currentSession, requireSession } from '../src/server/session'

const { jar, getDb } = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (key: string) => (jar.has(key) ? { value: jar.get(key) } : undefined),
    set: (key: string, value: string) => jar.set(key, value),
    delete: (key: string) => jar.delete(key),
  }),
}))
const locale = 'zh-CN'
const messages = MESSAGES[locale]
vi.mock('next-intl/server', () => ({
  getRequestConfig: (fn: unknown) => fn,
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof typeof messages) => createTranslator({ locale, messages, namespace }),
}))

const email = 'facts-return@example.test'
const origin = 'https://merchant.example.test'
const endpoint = '/api/company/pending-sync-pages'
const cursor = '00000000-0000-0000-0000-000000000050'

async function signIn() {
  const form = new FormData()
  form.set('email', email)
  const challenge = await requestCode(INITIAL_LOGIN_STATE, form)
  if (challenge.step !== 'code' || !challenge.devCode) throw new Error('Expected local login')
  const code = new FormData()
  code.set('code', challenge.devCode)
  await expect(verifyCode(challenge, code)).rejects.toMatchObject({ digest: expect.stringContaining(';/;') })
  return requireSession()
}

it('商户确认档案替代后重登，从首页待办翻过无命中首批，仅找回一次当前版本的草稿', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('DOM fixture unavailable')
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    const reads: unknown[] = []
    const transport = vi.fn<typeof fetch>(async (input, init) => {
      const req = new Request(input instanceof Request ? input : new URL(String(input), origin), init)
      const url = new URL(req.url)
      if (url.origin !== origin || url.pathname !== endpoint || req.method !== 'GET') throw new Error('Unexpected request')
      const reply = await GET(req)
      reads.push({ path: url.pathname + url.search, status: reply.status, cache: reply.headers.get('cache-control'), body: await reply.clone().json() })
      return reply
    })
    vi.stubGlobal('fetch', transport)
    const owner = await signIn()
    const { tenantId, userId } = owner
    const siteId = randomUUID()
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'facts-return','Fixture','示例','VN','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Fixture Owner')", [userId, email])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
      await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES($1,$2,'en',ARRAY['en'])", [siteId, tenantId])
    })
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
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
    const original = await draft(32)
    await confirm(original.id)
    const page: PageData = {
      root: { props: { title: 'Workshop' } },
      content: [
        {
          type: 'FactoryStats',
          props: { id: 'stats', title: 'Numbers', items: ['Staff', 'Employees'].map((label) => ({ label, value: { $fact: original.id } })) },
        },
      ],
    }
    const { pageId } = await createHomeDraft(db, owner, siteId, 'en', page)
    expect(await saveDraftAction(pageId, 'en', 1, { ...page, root: { props: { title: 'Workshop overview' } } })).toStrictEqual({ ok: true, draftVersion: 2 })

    // Pad a complete scan window with unaffected drafts. These UUIDs always
    // sort ahead of the v4 ID issued by createHomeDraft, even for a zero prefix.
    const member = { ...owner, actor: 'MEMBER' as const }
    await db.asTenant(member, async (tx) => {
      const guide = { schemaVersion: 1, locales: { en: { root: { props: { title: 'Guide' } }, content: [] } } }
      await tx.query(
        `WITH added AS (
          INSERT INTO page(id,tenant_id,site_id,route,page_type,draft_data,draft_version)
          SELECT ('00000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,$1,$2,'/guide-'||n,'CUSTOM',$3::jsonb,1
          FROM generate_series(1,50) AS n RETURNING id,draft_data
        )
        INSERT INTO page_version(tenant_id,page_id,version,data,author_type,author_id)
        SELECT $1,id,1,draft_data,'USER',$4 FROM added`,
        [tenantId, siteId, JSON.stringify(guide), userId],
      )
    })
    const replacement = await draft(46)
    expect(replacement.status).toBe('DRAFT')
    const history = () =>
      db.asTenant({ ...member, readOnly: true }, async (tx) => {
        const pages = await tx.query('SELECT id,status,draft_version,xmin::text AS stamp FROM page WHERE tenant_id=$1 ORDER BY id', [tenantId])
        const versions = await tx.query('SELECT id,page_id,version,xmin::text AS stamp FROM page_version WHERE tenant_id=$1 ORDER BY page_id,version', [
          tenantId,
        ])
        const refs = await tx.query(
          `SELECT v.version,u.json_pointer,u.fact_id,u.xmin::text AS stamp FROM fact_usage u
        JOIN page_version v ON v.tenant_id=u.tenant_id AND v.id=u.page_version_id WHERE u.tenant_id=$1 AND v.page_id=$2 ORDER BY v.version,u.json_pointer`,
          [tenantId, pageId],
        )
        const releases = await tx.query('SELECT id FROM site_release WHERE tenant_id=$1', [tenantId])
        return { pages: pages.rows, versions: versions.rows, refs: refs.rows, releases: releases.rows }
      })
    const before = await history()
    expect(before.pages).toHaveLength(51)
    expect(before.pages[49]).toMatchObject({ id: cursor })
    expect(before.pages[50]).toMatchObject({ id: pageId, draft_version: 2, status: 'DRAFT' })
    expect(before.versions).toHaveLength(52)
    expect(before.refs).toMatchObject([1, 1, 2, 2].map((version) => ({ version, fact_id: original.id })))
    expect(before.releases).toStrictEqual([])

    const env = await setup({ happyDOM: { url: origin } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      for (const key of ['document', 'location', 'HTMLElement', 'Node', 'CustomEvent', 'MutationObserver', 'ResizeObserver'] as const)
        vi.stubGlobal(key, dom[key])
      vi.stubGlobal('window', dom)
      vi.stubGlobal('self', dom)
      vi.stubGlobal('getComputedStyle', dom.getComputedStyle.bind(dom))
      vi.stubGlobal('requestAnimationFrame', dom.requestAnimationFrame.bind(dom))
      vi.stubGlobal('cancelAnimationFrame', dom.cancelAnimationFrame.bind(dom))
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { createRoot } = await import('react-dom/client')
      const { default: HomePage } = await import('@/app/page')
      const { default: FactsPage } = await import('@/app/facts/page')

      async function scan(changed: boolean) {
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        const render = (children: ReactNode) => act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
        const offset = reads.length
        const wait = (count: number) =>
          act(async () => {
            await vi.waitFor(() => expect(reads).toHaveLength(offset + count), { timeout: 5000, interval: 10 })
          })
        try {
          const home = await HomePage()
          expect(home.props.current).toBe('/')
          await render(home.props.children)
          expect(host.querySelector('[data-testid=db-status]')?.textContent).toBe(messages.status.database + ' · ' + messages.status.ok)
          const link = host.querySelector('[aria-labelledby=todo-title] a[href="/facts"]')
          expect(link?.textContent).toBe(messages.home.factsToConfirm + messages.home.countPending)
          const facts = await FactsPage()
          expect(facts.props.current).toBe(link?.getAttribute('href'))
          await render(facts.props.children)
          await wait(1)
          const panel = host.querySelector('[aria-labelledby=pending-sync-title]')
          if (!panel) throw new Error('Missing pending draft panel')
          const status = () => panel.querySelector('[role=status]')?.textContent
          const ok = { status: 200, cache: 'private, no-store' }
          expect(reads[offset]).toStrictEqual({ ...ok, path: endpoint, body: { pages: [], nextCursor: cursor } })
          expect(status()).toBe('还有草稿尚未检查。')
          expect(panel.textContent).not.toContain('暂无待同步的页面')
          expect(panel.querySelectorAll('li')).toHaveLength(0)
          const next = panel.querySelector('button')
          if (!next) throw new Error('Missing continuation')
          expect(next.textContent).toBe('继续检查')
          await act(async () => next.click())
          await wait(2)
          const pages = changed ? [{ pageId, siteId, route: '/', draftVersion: 2 }] : []
          expect(reads[offset + 1]).toStrictEqual({ ...ok, path: endpoint + '?after=' + cursor, body: { pages, nextCursor: null } })
          expect(status()).toBe(changed ? '已检查全部草稿。' : '暂无待同步的页面')
          expect(panel.querySelector('button')).toBeNull()
          expect(panel.querySelectorAll('li')).toHaveLength(pages.length)
          if (changed) {
            expect(panel.querySelector('li bdi')?.textContent).toBe('/')
            expect(panel.querySelector('li span')?.textContent).toBe('草稿版本 2')
          }
        } finally {
          await act(async () => root.unmount())
          host.remove()
        }
      }

      await scan(false)
      expect(await history()).toStrictEqual(before)
      expect(await confirm(replacement.id)).toMatchObject({ supersededFactId: original.id, confirmed: { confirmedBy: userId, status: 'CONFIRMED' } })
      await expect(signOut()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
      expect(await currentSession()).toBeNull()
      jar.clear()
      expect(await signIn()).toStrictEqual(owner)
      getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
      await scan(true)
      expect(await history()).toStrictEqual(before)
      expect(transport).toHaveBeenCalledTimes(4)
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    await endSession(jar.get(SESSION_COOKIE))
    jar.clear()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await fixture.close()
  }
}, 120_000)
