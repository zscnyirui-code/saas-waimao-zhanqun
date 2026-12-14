// @vitest-environment node
// A3-01/02/14. Drive the merchant's actual progress control against the local
// session handler. The industry choice is a separate API call, NOT a UI save.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { POST as confirmIndustry } from '@/app/api/onboarding/industry/route'
import { POST as startOrResume } from '@/app/api/onboarding/session/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { getDb, getLocale, readSession } = vi.hoisted(() => ({ getDb: vi.fn(), getLocale: vi.fn(), readSession: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'synthetic-owner' }) }) }))
vi.mock('next-intl/server', () => ({ getLocale }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

const origin = 'https://merchant.example.test'
const endpoint = '/api/onboarding/session'

it('首次建档已提交却丢失回执：显式重试读回原步骤，行业经接口确认后在英文向导续读目标市场', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected the built-in DOM fixture')
  const tenantId = randomUUID()
  const userId = randomUUID()
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
         VALUES ($1,'resume-receipt','Fixture','示例','MY',NULL,NULL,'ONBOARDING')`,
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'owner@example.test','Fixture owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
    })
    readSession.mockResolvedValue({ tenantId, userId })

    const checkpoint = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const sessions = await tx.query<{ id: string }>(
          `SELECT id, started_by, current_step, completed_steps, step_data, industry_pack, industry_pack_version, xmin::text AS stamp
         FROM onboarding_session WHERE tenant_id=$1`,
          [tenantId],
        )
        const events = await tx.query(
          `SELECT id, session_id, actor_id, event, step, xmin::text AS stamp
         FROM onboarding_event WHERE tenant_id=$1 ORDER BY id`,
          [tenantId],
        )
        return { sessions: sessions.rows, events: events.rows }
      })
    expect(await checkpoint()).toEqual({ sessions: [], events: [] })
    const env = await setup({ happyDOM: { url: origin + '/onboarding' } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('self', dom)
      vi.stubGlobal('location', dom.location)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { createRoot } = await import('react-dom/client')
      const { default: OnboardingPage } = await import('@/app/onboarding/page')

      // The transport supplies the same-origin browser header and loses only the first returned response.
      const replies: unknown[] = []
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const request = new Request(input instanceof Request ? input : new URL(String(input), origin), init)
        if (request.url !== origin + endpoint || request.method !== 'POST' || request.body !== null) throw new Error('Unexpected progress request')
        request.headers.set('origin', origin)
        const result = await startOrResume(request)
        if (result.status !== 200 || result.headers.get('cache-control') !== 'private, no-store') throw new Error('Expected a private progress receipt')
        replies.push(await result.clone().json())
        if (replies.length === 1) throw new TypeError('Fixture lost the committed receipt')
        return result
      })
      vi.stubGlobal('fetch', transport)
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)

      async function open(locale: 'zh-CN' | 'en') {
        const before = transport.mock.calls.length
        getLocale.mockResolvedValue(locale)
        getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
        const page = await OnboardingPage()
        expect(page.props.current).toBe('/onboarding')
        await act(async () => root.render(page.props.children))
        expect(transport).toHaveBeenCalledTimes(before)
        const label = locale === 'en' ? 'Start or resume setup' : '开始或继续开通'
        const button = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-onboarding-step=industry] button')).find((b) => b.textContent === label)
        if (!button?.parentElement) throw new Error('Missing progress action')
        const control = button.parentElement
        const alert = () => control.querySelector('[role=alert]')?.textContent
        const status = () => control.querySelector('[role=status]')?.textContent
        expect(alert()).toBeUndefined()
        expect(status()).toBeUndefined()
        const click = async (count: number) => {
          await act(async () => {
            button.click()
            await vi.waitFor(() => expect(replies).toHaveLength(count), { timeout: 5000, interval: 10 })
          })
          expect(transport).toHaveBeenCalledTimes(count)
        }
        return { click, alert, status }
      }

      try {
        const zh = await open('zh-CN')
        await zh.click(1)
        expect(zh.alert()).toMatch(/无法确认进度.*再次点击/)
        expect(zh.status()).toBeUndefined()
        const created = await checkpoint()
        const sessionId = created.sessions[0]?.id
        expect(sessionId).toEqual(expect.any(String))
        expect(created.sessions).toMatchObject([{ id: sessionId, started_by: userId, current_step: 'INDUSTRY', completed_steps: [], industry_pack: null }])
        const actor = { session_id: sessionId, actor_id: userId }
        expect(created.events).toMatchObject([{ ...actor, event: 'STEP_ENTERED', step: 'INDUSTRY' }])
        const initial = { session: { id: sessionId, status: 'IN_PROGRESS', currentStep: 'INDUSTRY', completedSteps: [] } }
        expect(replies[0]).toStrictEqual(initial)
        await zh.click(2)
        expect(zh.alert()).toBeUndefined()
        expect(zh.status()).toMatch(/进行中.*行业与业务类型/)
        expect(replies[1]).toStrictEqual(initial)
        expect(await checkpoint()).toStrictEqual(created)

        const saved = await confirmIndustry(
          new Request(origin + '/api/onboarding/industry', {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, industryCode: 'lighting', businessType: 'manufacturer' }),
          }),
        )
        expect(saved.status).toBe(200)
        expect(await saved.json()).toStrictEqual({ changed: true })
        const next = await checkpoint()
        expect(next.sessions).toMatchObject([
          {
            id: sessionId,
            started_by: userId,
            current_step: 'MARKETS',
            completed_steps: ['INDUSTRY'],
            industry_pack: 'lighting',
            industry_pack_version: '1.0',
            step_data: { INDUSTRY: { businessType: 'manufacturer' } },
          },
        ])
        expect(next.events).toHaveLength(3)
        expect(next.events).toEqual(
          expect.arrayContaining([
            ...created.events,
            expect.objectContaining({ ...actor, event: 'STEP_COMPLETED', step: 'INDUSTRY' }),
            expect.objectContaining({ ...actor, event: 'STEP_ENTERED', step: 'MARKETS' }),
          ]),
        )
        await act(async () => root.render(null))
        const en = await open('en')
        await en.click(3)
        expect(en.alert()).toBeUndefined()
        expect(en.status()).toMatch(/In progress.*Target markets and languages/)
        expect(replies[2]).toStrictEqual({ session: { id: sessionId, status: 'IN_PROGRESS', currentStep: 'MARKETS', completedSteps: ['INDUSTRY'] } })
        expect(await checkpoint()).toStrictEqual(next)
      } finally {
        await act(async () => root.unmount())
        host.remove()
      }
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    await fixture.close()
  }
}, 120_000)
