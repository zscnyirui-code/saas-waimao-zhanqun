// @vitest-environment node
// A2-01/02 × B3-04. A local owner uses the brand repository while a signed-in
// VIEWER reopens the actual settings panel. Only inert image metadata is seeded.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories/extended-sql-repos'
import { MESSAGES } from '@platform/i18n'
import { NextRequest } from 'next/server'
import { createTranslator } from 'next-intl'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as changelog } from '../src/app/api/changelog/route'
import { GET as preflight } from '../src/app/api/company/logo-preflight/route'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'
import { requireSession } from '../src/server/session'

const { jar, getDb } = vi.hoisted(() => ({ jar: new Map<string, { value: string }>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'accept-language': 'zh-CN' }),
  cookies: async () => ({ get: (key: string) => jar.get(key) }),
}))
vi.mock('next-intl/server', () => ({
  getRequestConfig: (fn: unknown) => fn,
  getLocale: async () => 'zh-CN',
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['zh-CN']) => createTranslator({ locale: 'zh-CN', messages: MESSAGES['zh-CN'], namespace }),
}))

const origin = 'https://merchant.example.test'
const endpoint = '/api/company/logo-preflight'
const localSessions: string[] = []
async function enter(email: string) {
  const challenge = await startEmailLogin(email)
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Missing local membership fixture')
  localSessions.push(signed.token)
  jar.set(SESSION_COOKIE, { value: signed.token })
  return requireSession()
}

it('店主换标并取消选择时，只读成员按需重开公司和品牌分区，尺寸与派生记录始终来自当前图', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('DOM fixture unavailable')
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    const owner = await enter('brand-owner@example.test')
    const viewer = await enter('brand-reader@example.test')
    const { tenantId } = owner
    expect(viewer.tenantId).toBe(tenantId)
    expect(viewer.userId).not.toBe(owner.userId)
    const oldId = randomUUID()
    const newId = randomUUID()
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'brand-refresh','Fixture','示例','VN','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query(
        "INSERT INTO user_account(id,email,display_name) VALUES($1,'brand-owner@example.test','Owner'),($2,'brand-reader@example.test','Reader')",
        [owner.userId, viewer.userId],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'OWNER','ACTIVE'),($1,$3,'VIEWER','ACTIVE')", [
        tenantId,
        owner.userId,
        viewer.userId,
      ])
      // The old image retains its light version and favicon after replacement.
      await tx.query(
        `INSERT INTO asset(tenant_id,id,kind,origin,storage_key,mime_type,size_bytes,sha256,width,height) VALUES
        ($1,$2,'IMAGE','UPLOADED','fixture/old','image/png',512,repeat('a',64),299,400),
        ($1,$3,'IMAGE','UPLOADED','fixture/new','image/png',512,repeat('b',64),300,200)`,
        [tenantId, oldId, newId],
      )
      await tx.query(
        `INSERT INTO asset_rendition(tenant_id,asset_id,purpose,format,storage_key,mime_type,size_bytes) VALUES
        ($1,$2,'LOGO_LIGHT','PNG','fixture/light','image/png',64),
        ($1,$2,'FAVICON','ICO','fixture/icon','image/x-icon',32),
        ($1,$3,'LOGO_DARK','PNG','fixture/dark','image/png',64)`,
        [tenantId, oldId, newId],
      )
    })
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    const repo = createExtendedPgRepositories(db)
    const snapshot = () =>
      db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const brand = await tx.query('SELECT logo_asset_id,xmin::text AS stamp FROM brand WHERE tenant_id=$1', [tenantId])
        const assets = await tx.query('SELECT id,xmin::text AS stamp FROM asset WHERE tenant_id=$1 ORDER BY id', [tenantId])
        const records = await tx.query('SELECT id,asset_id,purpose,xmin::text AS stamp FROM asset_rendition WHERE tenant_id=$1 ORDER BY id', [tenantId])
        return { brand: brand.rows, assets: assets.rows, records: records.rows }
      })
    const baseline = await snapshot()
    expect(baseline.brand).toStrictEqual([])
    expect(baseline.assets).toHaveLength(2)
    expect(baseline.records).toHaveLength(3)
    async function select(logoAssetId: string | null) {
      const row = await repo.upsertBrandInDb({ ...owner, logoAssetId, designTokens: {}, tone: 'INDUSTRIAL' })
      expect(row).toMatchObject({ tenantId, logoAssetId })
      const state = await snapshot()
      expect(state.brand).toMatchObject([{ logo_asset_id: logoAssetId }])
      expect(state.assets).toStrictEqual(baseline.assets)
      expect(state.records).toStrictEqual(baseline.records)
      return state
    }

    const old = await select(oldId)
    const env = await setup({ happyDOM: { url: origin + '/settings' } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('self', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('location', dom.location)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { createRoot } = await import('react-dom/client')
      const { default: SettingsPage } = await import('@/app/settings/page')
      const replies: unknown[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const req = new NextRequest(new Request(input instanceof Request ? input : new URL(String(input), origin), init))
        const { pathname: path, origin: host, search } = req.nextUrl
        if (req.method !== 'GET' || host !== origin || search || (path !== endpoint && path !== '/api/changelog'))
          throw new Error('Unexpected settings request')
        req.headers.set('accept-language', 'zh-CN')
        const member = await requireSession()
        const response = await (path === endpoint ? preflight() : changelog(req))
        replies.push({ path, member, status: response.status, cache: response.headers.get('cache-control'), body: await response.clone().json() })
        return response
      })
      vi.stubGlobal('fetch', transport)
      const page = await SettingsPage()
      expect(page.props.current).toBe('/settings')
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      const ok = { status: 200, cache: 'private, no-store', member: viewer }
      const wait = (n: number) =>
        act(async () => {
          await vi.waitFor(() => expect(replies).toHaveLength(n), { timeout: 5000, interval: 10 })
        })
      const nav = 'nav[aria-label="设置分区导航"] button'
      const active = () => host.querySelector(nav + '[aria-current=page]')?.textContent
      const toggle = () => {
        const button = host.querySelector<HTMLButtonElement>('button[aria-controls=logo-preflight]')
        if (!button) throw new Error('Missing logo preflight')
        return button
      }
      async function open(index: number, logo: unknown, details: string[]) {
        expect(transport).toHaveBeenCalledTimes(index)
        const button = toggle()
        expect(button.getAttribute('aria-expanded')).toBe('false')
        expect(host.querySelector('#logo-preflight')?.textContent).toBe('')
        await act(async () => button.click())
        await wait(index + 1)
        expect(button.getAttribute('aria-expanded')).toBe('true')
        expect(replies[index]).toStrictEqual({ ...ok, path: endpoint, body: { logo } })
        const panel = host.querySelector('#logo-preflight')
        if (!panel) throw new Error('Missing logo results')
        expect(panel.querySelector('[role=alert]')).toBeNull()
        expect(panel.querySelector('[role=status]')?.textContent).toBe(
          logo === null ? '未选择品牌标志。' : '这里只展示已有记录，不能据此判断图像是否清晰或能否发布。',
        )
        expect(Array.from(panel.querySelectorAll('dl > div'), (el) => el.textContent)).toStrictEqual(details)
        expect(panel.textContent).not.toContain(oldId)
        expect(panel.textContent).not.toContain(newId)
      }
      try {
        await act(async () => root.render(page.props.children))
        await wait(1)
        expect(replies[0]).toMatchObject({ ...ok, path: '/api/changelog', body: { locale: 'zh-CN' } })
        expect(active()).toBe('公司资料')
        await open(1, { assetId: oldId, width: 299, height: 400, resolution: 'BELOW_MINIMUM', recordedVariants: { light: true, dark: false, favicon: true } }, [
          '宽度299 px',
          '高度400 px',
          '像素判定低于最低要求',
          '浅色版有记录',
          '深色版无记录',
          '网站图标有记录',
        ])
        expect(await snapshot()).toStrictEqual(old)

        const selected = await select(newId)
        const brand = Array.from(host.querySelectorAll<HTMLButtonElement>(nav)).find((b) => b.textContent === '品牌')
        if (!brand) throw new Error('Missing brand navigation')
        await act(async () => brand.click())
        expect(active()).toBe('品牌')
        await open(
          2,
          { assetId: newId, width: 300, height: 200, resolution: 'MEETS_MINIMUM', recordedVariants: { light: false, dark: true, favicon: false } },
          ['宽度300 px', '高度200 px', '像素判定达到最低要求', '浅色版无记录', '深色版有记录', '网站图标无记录'],
        )
        expect(await snapshot()).toStrictEqual(selected)

        await act(async () => toggle().click())
        const cleared = await select(null)
        await open(3, null, [])
        expect(await snapshot()).toStrictEqual(cleared)
        expect(transport).toHaveBeenCalledTimes(4)
      } finally {
        await act(async () => root.unmount())
        host.remove()
      }
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    await Promise.all(localSessions.splice(0).map((token) => endSession(token)))
    jar.clear()
    vi.unstubAllEnvs()
    await fixture.close()
  }
}, 120_000)
