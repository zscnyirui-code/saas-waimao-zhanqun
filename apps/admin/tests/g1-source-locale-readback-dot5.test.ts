// @vitest-environment node
// G1-05. Delay delivery of the first completed GET. Sessions, Next request
// context, re-rendering and transport are local; no browser analytics collection.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { type EnabledAdminLocale, MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { setLocale } from '@/app/actions'
import { GET } from '@/app/api/analytics/traffic-sources/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { session, getDb, jar, revalidatePath } = vi.hoisted(() => ({
  session: vi.fn(),
  getDb: vi.fn(),
  jar: new Map<string, string>(),
  revalidatePath: vi.fn(),
}))
vi.mock('@/server/session', () => ({ currentSession: session, requireSession: session }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/cache', () => ({ revalidatePath }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => ({ value: jar.get(name) }),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}))
vi.mock('next-intl/server', () => ({
  getRequestConfig: (fn: unknown) => fn,
  getLocale: async () => negotiateAdminLocale(jar.get('locale'), null),
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => {
    const locale = negotiateAdminLocale(jar.get('locale'), null)
    return createTranslator({ locale, messages: MESSAGES[locale], namespace })
  },
}))

it('流量来源：切换英文后旧中文空回执迟到不清空已读来源，再切回中文保留数值', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected local DOM environment')
  const db = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: null }), cache: false })
  const tenantId = randomUUID(),
    userId = randomUUID()
  const origin = 'https://merchant.example.test'
  const path = '/api/analytics/traffic-sources'
  let deliver = () => {}
  const held = new Promise<void>((resolve) => {
    deliver = resolve
  })
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    session.mockResolvedValue({ tenantId, userId })
    getDb.mockResolvedValue(createEntryDb(db.appDriver, 'admin'))
    await db.admin.execInTransaction(`SET LOCAL ROLE app_platform;
 INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
 VALUES ('${tenantId}','lighting-traffic','Lamp Co','灯具示例','MY','lighting','1.0','ACTIVE');
 INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','owner@origin.example.test','Fixture Owner');
 INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');`)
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
      const { default: page } = await import('@/app/analytics/page')
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      const reads: Promise<Response>[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const req = new Request(input instanceof Request ? input : new URL(String(input), origin), init)
        if (req.url !== origin + path || req.method !== 'GET' || req.cache !== 'no-store') throw new Error('Unexpected request')
        const read = GET(req)
        const first = reads.push(read) === 1
        const result = await read
        if (first) await held
        return result
      })
      vi.stubGlobal('fetch', transport)
      const sourceRows = () =>
        Array.from(host.querySelectorAll('section[aria-labelledby="traffic-sources"] tbody tr'), (row) => [
          row.querySelector('th[scope="row"]')?.textContent,
          row.querySelector('td')?.textContent,
        ])
      const render = async (locale: EnabledAdminLocale) => {
        const fd = new FormData()
        fd.set('locale', locale)
        await setLocale(fd)
        expect(jar.get('locale')).toBe(locale)
        const element = await page()
        expect(element.props.current).toBe('/analytics')
        const children = element.props.children
        const index = reads.length
        await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
        expect(transport).toHaveBeenCalledTimes(index + 1)
        const read = reads[index]
        if (!read) throw new Error('Expected traffic source route')
        await act(async () => {
          await read
        })
        const response = await read
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('private, no-store')
        return response
      }
      try {
        const empty = await render('zh-CN')
        expect(await empty.clone().json()).toEqual({ sources: [] })
        expect(sourceRows()).toEqual([])
        expect(host.querySelector('[role=status]')?.textContent).toBe(MESSAGES['zh-CN'].common.loading)
        const originalSignal = transport.mock.calls[0]?.[1]?.signal
        expect(originalSignal?.aborted).toBe(false)
        // Add only stored synthetic history, never call a beacon or a tracking service.
        await db.admin.execInTransaction(`
 SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date-2);
 SET LOCAL ROLE app_platform;
 INSERT INTO analytics_event(tenant_id,occurred_at,event_type,channel,visitor_hash,page_path)
 SELECT '${tenantId}',(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')-interval '2 days'+i*interval '1 hour',
 kind,source,repeat('b',64),'/synthetic'
 FROM (VALUES (1,'PAGE_VIEW','ORGANIC_SEARCH'),(2,'PAGE_VIEW','SOCIAL'),(3,'PAGE_VIEW','SOCIAL'),(4,'FORM_START','DIRECT')) AS seed(i,kind,source);`)
        const english = [
          ['Social media', '2'],
          ['Organic search', '1'],
        ]
        await render('en')
        expect(originalSignal?.aborted).toBe(true)
        expect(sourceRows()).toEqual(english)
        await act(async () => {
          deliver()
          await transport.mock.results[0]?.value
        })
        // Transport delivered the old body after cancellation; a future client may
        // discard it even before decoding.
        expect(await transport.mock.results[0]?.value).toBe(empty)
        expect(sourceRows()).toEqual(english)
        expect(host.querySelector('section[aria-labelledby="traffic-sources"] [role=status]')).toBeNull()
        await render('zh-CN')
        expect(sourceRows()).toEqual([
          ['社交媒体', '2'],
          ['自然搜索', '1'],
        ])
        expect(revalidatePath).toHaveBeenCalledTimes(3)
        expect(transport).toHaveBeenCalledTimes(3)
      } finally {
        deliver()
        await act(async () => root.unmount())
        host.remove()
      }
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    jar.clear()
    vi.unstubAllEnvs()
    await db.close()
  }
}, 120_000)
