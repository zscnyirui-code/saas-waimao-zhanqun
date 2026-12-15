// @vitest-environment node
// A3-02/11 × B6-07: the stored completion is a fixture. The wizard's six local
// screens are navigated explicitly; the progress receipt does not route the user.
// Resolve rendered hrefs to page bodies in-process; no router, uploads or publish.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement, type ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { POST as createDefinition } from '@/app/api/catalog/custom-attributes/route'
import { GET as preview } from '@/app/api/merchant/industry-pack/upgrade-preview/route'
import { POST as readProgress } from '@/app/api/onboarding/session/route'
import attribute from '@/app/products/custom-attributes/new/zh-CN.json'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { getDb, session } = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: session, requireSession: session }))
vi.mock('@/server/db', () => ({ getDb }))
let locale: 'zh-CN' | 'en' = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getRequestConfig: (cfg: unknown) => cfg,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['en']) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const origin = 'https://merchant.example.test'
const progress = '/api/onboarding/session'
const pack = '/api/merchant/industry-pack/upgrade-preview'
const create = '/api/catalog/custom-attributes'
const steps = ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP', 'FACTS', 'STYLE', 'PREVIEW', 'NOTIFICATIONS', 'PUBLISH', 'FOLLOW_UP']
const definition = {
  key: 'x_beam_angle',
  names: { 'zh-CN': '光束角', en: 'Beam angle' },
  unit: '°',
  valueType: 'number',
  subjectTypes: ['VARIANT'],
  riskLevel: 'MEDIUM',
}

it('已完成向导的店主经后续任务创建双语变体属性，返回后保留原行业包和完成记录', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected a DOM fixture')
  const tenantId = randomUUID(),
    userId = randomUUID(),
    sessionId = randomUUID()
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'followup-products','Example','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'owner@example.test','Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
      await tx.query(
        `INSERT INTO onboarding_session(tenant_id,id,started_by,status,current_step,completed_steps,industry_pack,industry_pack_version,step_data,completed_at)
         VALUES($1,$2,$3,'COMPLETED','FOLLOW_UP',$4::text[],'lighting','1.0','{"STYLE":{"choice":"minimal"}}',now())`,
        [tenantId, sessionId, userId, steps],
      )
      await tx.query(
        `INSERT INTO onboarding_event(tenant_id,session_id,actor_id,event,step)
         VALUES($1,$2,$3,'STEP_COMPLETED','FOLLOW_UP'),($1,$2,$3,'WIZARD_COMPLETED',NULL)`,
        [tenantId, sessionId, userId],
      )
    })
    session.mockResolvedValue({ tenantId, userId })
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const sessions = await tx.query(
          `SELECT id,status,current_step,completed_steps,step_data,industry_pack,industry_pack_version,completed_at,xmin::text AS stamp
        FROM onboarding_session WHERE tenant_id=$1`,
          [tenantId],
        )
        const events = await tx.query('SELECT id,session_id,event,step,xmin::text AS stamp FROM onboarding_event WHERE tenant_id=$1 ORDER BY id', [tenantId])
        const defs = await tx.query(
          `SELECT id,created_by,key,names,value_type,unit,subject_types,risk_level,adopted_key,xmin::text AS stamp
        FROM custom_attribute_def WHERE tenant_id=$1`,
          [tenantId],
        )
        const audits = await tx.query(
          `SELECT id,actor_type,actor_id,target_type,target_id FROM audit_log
        WHERE tenant_id=$1 AND action='custom_attribute.create'`,
          [tenantId],
        )
        const effects = await tx.query(
          `SELECT (SELECT count(*)::int FROM fact WHERE tenant_id=$1) AS facts,
        (SELECT count(*)::int FROM site_release WHERE tenant_id=$1) AS releases`,
          [tenantId],
        )
        return { sessions: sessions.rows, events: events.rows, defs: defs.rows, audits: audits.rows, effects: effects.rows[0] }
      })
    const before = await snapshot()
    expect(before.sessions).toMatchObject([
      { id: sessionId, status: 'COMPLETED', current_step: 'FOLLOW_UP', completed_steps: steps, step_data: { STYLE: { choice: 'minimal' } } },
    ])
    expect(before.events).toHaveLength(2)
    expect(before).toMatchObject({ defs: [], audits: [], effects: { facts: 0, releases: 0 } })
    const env = await setup({ happyDOM: { url: origin + '/onboarding' } })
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
      const { default: Wizard } = await import('@/app/onboarding/page')
      const { default: Products } = await import('@/app/products/page')
      const { default: NewAttribute } = await import('@/app/products/custom-attributes/new/page')
      const calls: string[] = []
      const replies: unknown[] = []
      const submitted: unknown[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const req = new Request(input instanceof Request ? input : new URL(String(input), origin), init)
        const path = new URL(req.url).pathname
        if (req.url !== origin + path || req.method !== (path === pack ? 'GET' : 'POST') || ![progress, pack, create].includes(path))
          throw Error('Unexpected request')
        if (req.method === 'POST') req.headers.set('origin', origin)
        if (path === create) submitted.push(await req.clone().json())
        else if (req.body !== null) throw Error('Unexpected body')
        calls.push(path)
        const response = await (path === progress ? readProgress(req) : path === pack ? preview(req) : createDefinition(req))
        if (response.status !== (path === create ? 201 : 200) || response.headers.get('cache-control') !== 'private, no-store')
          throw Error('Unexpected local response')
        replies.push(await response.clone().json())
        return response
      })
      vi.stubGlobal('fetch', transport)
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      const render = (children: ReactNode) =>
        act(async () => root.render(createElement(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
      const wait = (count: number) => vi.waitFor(() => expect(replies).toHaveLength(count), { interval: 10, timeout: 5000 })
      function button(label: string) {
        const action = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label)
        if (!action) throw Error('Missing action: ' + label)
        return action
      }
      function href(selector: string) {
        const link = host.querySelector<HTMLAnchorElement>(selector)
        if (!link) throw Error('Missing link: ' + selector)
        const url = new URL(link.href)
        expect(url.origin).toBe(origin)
        return url
      }
      async function reopen(lang: 'zh-CN' | 'en') {
        locale = lang
        const offset = replies.length
        const page = await Wizard()
        expect(page.props.current).toBe('/onboarding')
        await render(page.props.children)
        expect(transport).toHaveBeenCalledTimes(offset)
        const trigger = button(lang === 'en' ? 'Start or resume setup' : '开始或继续开通')
        await act(async () => {
          trigger.click()
          await wait(offset + 1)
        })
        expect(trigger.parentElement?.querySelector('[role=status]')?.textContent).toMatch(lang === 'en' ? /Completed.*Follow-up tasks/ : /已完成.*后续任务/)
        expect(replies[offset]).toStrictEqual({ session: { id: sessionId, status: 'COMPLETED', currentStep: 'FOLLOW_UP', completedSteps: steps } })
        expect(host.querySelector('[data-onboarding-step=industry]')).not.toBeNull()
      }
      async function products(link: URL) {
        const offset = replies.length
        const page = await Products()
        expect(link.href).toBe(origin + '/products')
        expect(page.props.current).toBe(link.pathname)
        await render(page.props.children)
        await act(async () => {
          await wait(offset + 1)
        })
        expect(replies[offset]).toMatchObject({ pinned: { packCode: 'lighting', version: '1.0', status: 'PUBLISHED' } })
        const pin = host.querySelector('[data-pack-preview-section] dl')
        expect(pin?.textContent).toContain('lighting')
        expect(pin?.textContent).toContain('1.0')
        return href('[data-catalog-page=products-workbench] header a[href^="/products/custom-attributes/new"]')
      }
      try {
        await reopen('zh-CN')
        for (const step of ['upload', 'capture', 'theme', 'generate', 'launch']) {
          const next = host.querySelector<HTMLButtonElement>('[data-onboarding-action=next]')
          if (!next) throw Error('Missing local wizard step')
          await act(async () => next.click())
          expect(host.querySelector('[data-onboarding-step=' + step + ']')).not.toBeNull()
        }
        expect(calls).toEqual([progress])
        const entry = await products(href('[data-onboarding-task=products] a'))
        expect(entry.search).toBe('?from=products')
        const page = await NewAttribute({ searchParams: Promise.resolve(Object.fromEntries(entry.searchParams)) })
        expect(page.props.current).toBe(entry.pathname)
        await render(page.props.children)
        expect(button(attribute.confirm).disabled).toBe(true)
        const type = async (id: string, value: string) => {
          const field = host.querySelector<HTMLInputElement>('#' + id)
          const setter = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set
          if (!field || !setter) throw Error('Missing input: ' + id)
          await act(async () => {
            setter.call(field, value)
            field.dispatchEvent(new dom.Event('input', { bubbles: true }))
          })
        }
        await type('key', definition.key)
        await type('zh-CN', definition.names['zh-CN'])
        await type('en', definition.names.en)
        const menu = host.querySelector<HTMLSelectElement>('#valueType')
        const product = host.querySelector<HTMLInputElement>('#PRODUCT')
        if (!menu || !product) throw Error('Missing attribute controls')
        await act(async () => {
          menu.value = 'number'
          menu.dispatchEvent(new dom.Event('change', { bubbles: true }))
        })
        await type('unit', definition.unit)
        await act(async () => product.click())
        expect(product.checked).toBe(false)
        expect(host.querySelector<HTMLInputElement>('#VARIANT')?.checked).toBe(true)
        expect(await snapshot()).toStrictEqual(before)
        const submit = button(attribute.confirm)
        expect(submit.disabled).toBe(false)
        await act(async () => {
          submit.click()
          await wait(3)
        })
        expect(submitted).toStrictEqual([definition])
        expect(host.querySelector('[role=status]')?.textContent).toBe(attribute.created)
        expect(host.querySelector('#key')).toBeNull()
        const saved = await snapshot()
        expect(saved.defs).toMatchObject([
          {
            id: expect.any(String),
            created_by: userId,
            key: definition.key,
            names: definition.names,
            value_type: 'number',
            unit: '°',
            subject_types: ['VARIANT'],
            risk_level: 'MEDIUM',
            adopted_key: null,
          },
        ])
        const id = saved.defs[0]?.id
        expect(replies[2]).toStrictEqual({ id })
        expect(saved.audits).toMatchObject([{ actor_type: 'USER', actor_id: userId, target_type: 'custom_attribute_def', target_id: id }])
        expect(saved).toStrictEqual({ ...before, defs: saved.defs, audits: saved.audits })
        getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
        expect((await products(href('a[href="/products"]'))).href).toBe(entry.href)
        expect(replies[3]).toStrictEqual(replies[1])
        await reopen('en')
        expect(await snapshot()).toStrictEqual(saved)
        expect(calls).toEqual([progress, pack, create, pack, progress])
        expect(transport).toHaveBeenCalledTimes(5)
      } finally {
        await act(async () => root.unmount())
        host.remove()
      }
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    vi.unstubAllEnvs()
    await fixture.close()
  }
}, 120_000)
