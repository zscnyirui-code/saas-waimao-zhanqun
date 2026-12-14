// @vitest-environment happy-dom
// ADM-ONBOARDING-CONFIRM-INDUSTRY（A3-01/02/14 + B6-15）：
// 独立验收向导首步显式读取已发布行业目录（#905）、读取开通会话（#950）、显式调用 /api/onboarding/industry（#931）
// 并核验回执属于当前会话且服务端已推进到 MARKETS 后才显示已保存与可继续；覆盖跨会话续读、错误/超时/失效回执与并发防重。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as listIndustryPacks } from '@/app/api/merchant/industry-packs/route'
import { POST as confirmIndustryRoute } from '@/app/api/onboarding/industry/route'
import { POST as openSessionRoute } from '@/app/api/onboarding/session/route'
import OnboardingPage from '@/app/onboarding/page'
import { AppShell } from '@/components/app-shell'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { cookieLookup, getDb } = vi.hoisted(() => ({
  cookieLookup: vi.fn<(name: string) => { value: string } | undefined>(),
  getDb: vi.fn(),
}))

const auth = createBuiltinAuthAdapter('local')
let activeLocale: EnabledAdminLocale = 'zh-CN'

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: cookieLookup }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw Object.assign(new Error('Redirected'), { digest: `NEXT_REDIRECT;replace;${target};307;` })
  },
}))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: async (value?: string) => {
    if (!value) return null
    const verified = await auth.verifySession(value)
    return verified ? { tenantId: verified.tenantId, userId: verified.userId } : null
  },
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const PACKS = {
  publishedA: 'a3_ui_pack_alpha',
  publishedB: 'a3_ui_pack_beta',
  disabled: 'a3_ui_pack_disabled',
  draftOnly: 'a3_ui_pack_draft',
  retiredOnly: 'a3_ui_pack_retired',
} as const

describe('ADM-ONBOARDING-CONFIRM-INDUSTRY 向导首步显式确认行业与业务类型并跨会话读回进度', () => {
  let t: TestDb
  let host: HTMLDivElement
  let root: Root

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO industry_pack (code, names, enabled) VALUES
         ($1, '{"en":"Industrial Robotics Pack","zh-CN":"工业机器人行业包"}'::jsonb, true),
         ($2, '{"en":"Smart Cold-Chain Pack","zh-CN":"智能冷链设备包"}'::jsonb, true),
         ($3, '{"en":"Disabled Pack","zh-CN":"已停用行业包"}'::jsonb, false),
         ($4, '{"en":"Draft Only Pack","zh-CN":"仅草稿行业包"}'::jsonb, true),
         ($5, '{"en":"Retired Only Pack","zh-CN":"已退役行业包"}'::jsonb, true)`,
        [PACKS.publishedA, PACKS.publishedB, PACKS.disabled, PACKS.draftOnly, PACKS.retiredOnly],
      )
      await tx.query(
        `INSERT INTO pack_version (pack_id, version)
         SELECT id, '2.1' FROM industry_pack WHERE code = ANY($1::text[])`,
        [[PACKS.publishedA, PACKS.publishedB, PACKS.disabled, PACKS.draftOnly, PACKS.retiredOnly]],
      )
      await tx.query(
        `UPDATE pack_version
            SET status = 'PUBLISHED', changelog = '{"en":"Published"}'::jsonb, published_at = now() - interval '1 day'
          WHERE pack_code = ANY($1::text[])`,
        [[PACKS.publishedA, PACKS.publishedB, PACKS.disabled, PACKS.retiredOnly]],
      )
      await tx.query(`UPDATE pack_version SET status = 'RETIRED' WHERE pack_code = $1`, [PACKS.retiredOnly])
    })
  }, 180_000)

  afterAll(async () => {
    await t?.close()
  }, 30_000)

  beforeEach(() => {
    activeLocale = 'zh-CN'
    cookieLookup.mockReset().mockReturnValue(undefined)
    getDb.mockReset().mockImplementation(async () => createEntryDb(t.appDriver, 'admin'))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function signIn(tenantId: string, userId: string): Promise<string> {
    const created = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
    cookieLookup.mockImplementation((name: string) => (name === 'admin_session' ? { value: created.tokenHash } : undefined))
    return created.sessionId
  }

  async function seedMerchant() {
    const tenantId = randomUUID()
    const ownerId = randomUUID()
    const editorId = randomUUID()
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Merchant Ltd', '合成开通商户', 'MY', NULL, NULL, 'ONBOARDING')`,
        [tenantId, `a3-ui-${tenantId.slice(0, 12)}`],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name) VALUES
         ($1, $3, 'Merchant Owner'),
         ($2, $4, 'Merchant Editor')`,
        [ownerId, editorId, `owner-${ownerId}@example.test`, `editor-${editorId}@example.test`],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status) VALUES
         ($1, $2, 'OWNER', 'ACTIVE'),
         ($1, $3, 'EDITOR', 'ACTIVE')`,
        [tenantId, ownerId, editorId],
      )
    })

    const readDbState = () =>
      t.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const tenant = (
          await tx.query<{ industry_pack: string | null; industry_pack_version: string | null }>(
            `SELECT industry_pack, industry_pack_version FROM tenant WHERE id = $1`,
            [tenantId],
          )
        ).rows[0]
        const sessions = (
          await tx.query<{
            id: string
            current_step: string
            completed_steps: string[]
            industry_pack: string | null
            industry_pack_version: string | null
            step_data: Record<string, unknown>
          }>(
            `SELECT id, current_step, completed_steps, industry_pack, industry_pack_version, step_data
               FROM onboarding_session WHERE tenant_id = $1`,
            [tenantId],
          )
        ).rows
        const events = (
          await tx.query<{ session_id: string; actor_id: string; event: string; step: string }>(
            `SELECT session_id, actor_id, event, step FROM onboarding_event WHERE tenant_id = $1 ORDER BY created_at ASC, event DESC`,
            [tenantId],
          )
        ).rows
        return { tenant, sessions, events }
      })

    return { tenantId, ownerId, editorId, readDbState }
  }

  function installInProcessFetch(interceptor?: (url: URL, req: Request) => Promise<Response | null> | Response | null) {
    const log: { method: string; pathname: string; search: string; bodyText: string | null }[] = []
    const transport = vi.fn<typeof fetch>(async (input, init) => {
      const baseOrigin = new URL(location.href).origin
      const rawUrl = input instanceof Request ? input.url : String(input)
      const resolved = new URL(rawUrl, baseOrigin)
      const req = new Request(resolved.href, input instanceof Request ? input : init)
      req.headers.set('origin', baseOrigin)
      const cloneText = req.method === 'POST' ? await req.clone().text() : null
      log.push({
        method: req.method,
        pathname: resolved.pathname,
        search: resolved.search,
        bodyText: cloneText === '' ? null : cloneText,
      })

      if (interceptor) {
        const custom = await interceptor(resolved, req)
        if (custom) return custom
      }
      if (resolved.pathname === '/api/onboarding/session' && req.method === 'POST') {
        return openSessionRoute(req)
      }
      if (resolved.pathname === '/api/merchant/industry-packs' && req.method === 'GET') {
        return listIndustryPacks(req)
      }
      if (resolved.pathname === '/api/onboarding/industry' && req.method === 'POST') {
        return confirmIndustryRoute(req)
      }
      throw new Error(`Unexpected fetch to ${req.method} ${resolved.pathname}`)
    })
    vi.stubGlobal('fetch', transport)
    return { transport, log }
  }

  async function renderOnboarding(lang: EnabledAdminLocale = 'zh-CN') {
    activeLocale = lang
    const element: ReactElement<Parameters<typeof AppShell>[0]> = await OnboardingPage()
    const children = await AppShell(element.props)
    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(NextIntlClientProvider, {
            locale: lang,
            messages: MESSAGES[lang],
            timeZone: 'Asia/Singapore',
            children,
          }),
        ),
      )
    })
  }

  function getEl<T extends HTMLElement>(selector: string, scope: ParentNode = host): T {
    const found = scope.querySelector<T>(selector)
    if (!found) throw new Error(`Missing element: ${selector}`)
    return found
  }

  function findResumeButton(lang: EnabledAdminLocale): HTMLButtonElement {
    const label = lang === 'en' ? 'Start or resume setup' : '开始或继续开通'
    const btn = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-onboarding-step="industry"] button')).find((b) => b.textContent?.trim() === label)
    if (!btn) throw new Error(`Missing resume button: ${label}`)
    return btn
  }

  it('1. 缺少有效会话或未选真实目录行业/业务类型时不提交确认请求；本地样例按钮不充当服务端进度', async () => {
    const merchant = await seedMerchant()
    await signIn(merchant.tenantId, merchant.ownerId)
    const { log } = installInProcessFetch()

    await renderOnboarding('zh-CN')
    expect(log).toHaveLength(0)

    const panel = getEl('[data-onboarding-industry-confirm]')
    const submitBtn = getEl<HTMLButtonElement>('[data-onboarding-confirm-action="submit"]', panel)
    expect(panel.querySelector('[data-onboarding-confirm-action="continue"]')).toBeNull()

    // 未点“开始或继续开通”时点击保存 -> 零网络请求，提示需先获取开通会话
    await act(async () => submitBtn.click())
    expect(log).toHaveLength(0)
    expect(getEl('[role="alert"]', panel).getAttribute('data-onboarding-confirm-alert')).toBe('missing-session')

    // 开启真实会话（currentStep = INDUSTRY），但仍未加载与选择真实目录行业 -> 仍不请求 /api/onboarding/industry
    await act(async () => findResumeButton('zh-CN').click())
    expect(log.map((c) => `${c.method} ${c.pathname}`)).toEqual(['POST /api/onboarding/session'])

    await act(async () => submitBtn.click())
    expect(log.filter((c) => c.pathname === '/api/onboarding/industry')).toHaveLength(0)
    expect(getEl('[role="alert"]', panel).getAttribute('data-onboarding-confirm-alert')).toBe('missing-selection')

    // 加载真实目录并选好行业，但未选业务类型 -> 仍不请求 /api/onboarding/industry
    const loadPacksBtn = getEl<HTMLButtonElement>('[data-onboarding-confirm-action="load-packs"]', panel)
    await act(async () => loadPacksBtn.click())
    const packRadio = getEl<HTMLInputElement>(`input[type="radio"][name="onboarding-published-industry"][value="${PACKS.publishedA}"]`, panel)
    await act(async () => packRadio.click())

    await act(async () => submitBtn.click())
    expect(log.filter((c) => c.pathname === '/api/onboarding/industry')).toHaveLength(0)
    expect(getEl('[role="alert"]', panel).getAttribute('data-onboarding-confirm-alert')).toBe('missing-selection')
    expect((await merchant.readDbState()).tenant?.industry_pack).toBeNull()
  })

  it('2. 真实会话 + 已发布行业目录选项 + 显式确认：仅提交三字段并在读回同会话 MARKETS 后才显示已保存，重开新登录会话跨会话一致，另一租户隔离', async () => {
    const merchant = await seedMerchant()
    const peer = await seedMerchant()

    await signIn(peer.tenantId, peer.ownerId)
    await openSessionRoute(new Request('http://localhost/api/onboarding/session', { method: 'POST', headers: { origin: 'http://localhost' } }))
    const peerBefore = await peer.readDbState()

    const firstAuthId = await signIn(merchant.tenantId, merchant.ownerId)
    const { log } = installInProcessFetch()

    await renderOnboarding('zh-CN')
    const panel = getEl('[data-onboarding-industry-confirm]')

    // 1) 开启开通会话（#950）
    await act(async () => findResumeButton('zh-CN').click())
    const dbAfterStart = await merchant.readDbState()
    const sessionId = dbAfterStart.sessions[0]?.id ?? ''
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/i)
    expect(host.innerHTML).not.toContain(sessionId)

    // 2) 加载已发布行业目录（#905）：只出现启用且带 PUBLISHED 版本的行业包，不含停用/草稿/退役包
    await act(async () => getEl<HTMLButtonElement>('[data-onboarding-confirm-action="load-packs"]', panel).click())
    const radioValues = Array.from(panel.querySelectorAll<HTMLInputElement>('input[type="radio"][name="onboarding-published-industry"]')).map((el) => el.value)
    expect(radioValues).toContain(PACKS.publishedA)
    expect(radioValues).toContain(PACKS.publishedB)
    expect(radioValues).not.toContain(PACKS.disabled)
    expect(radioValues).not.toContain(PACKS.draftOnly)
    expect(radioValues).not.toContain(PACKS.retiredOnly)

    // 3) 显式选择真实已发布行业与合法业务类型并提交（#931 -> #950 复核）
    await act(async () => {
      getEl<HTMLInputElement>(`input[name="onboarding-published-industry"][value="${PACKS.publishedB}"]`, panel).click()
    })
    await act(async () => {
      getEl<HTMLInputElement>('input[name="onboarding-business-type"][value="hybrid"]', panel).click()
    })
    await act(async () => {
      getEl<HTMLButtonElement>('[data-onboarding-confirm-action="submit"]', panel).click()
    })

    const confirmCalls = log.filter((c) => c.pathname === '/api/onboarding/industry')
    expect(confirmCalls).toHaveLength(1)
    const sentPayload = JSON.parse(confirmCalls[0]?.bodyText ?? '{}') as Record<string, unknown>
    expect(Object.keys(sentPayload).sort()).toEqual(['businessType', 'industryCode', 'sessionId'])
    expect(sentPayload).toEqual({
      sessionId,
      industryCode: PACKS.publishedB,
      businessType: 'hybrid',
    })

    // 确认后紧跟一次无参 POST /api/onboarding/session 核验该 sessionId 已推进到 MARKETS
    expect(log.at(-1)).toMatchObject({ method: 'POST', pathname: '/api/onboarding/session', bodyText: null })
    expect(getEl('[data-onboarding-confirm-status="saved"]', panel).textContent).toMatch(/已保存/)
    expect(host.innerHTML).not.toContain(sessionId)

    const dbAfterConfirm = await merchant.readDbState()
    expect(dbAfterConfirm.tenant).toEqual({ industry_pack: PACKS.publishedB, industry_pack_version: '2.1' })
    expect(dbAfterConfirm.sessions[0]).toMatchObject({
      id: sessionId,
      current_step: 'MARKETS',
      completed_steps: ['INDUSTRY'],
      industry_pack: PACKS.publishedB,
      industry_pack_version: '2.1',
      step_data: { INDUSTRY: { businessType: 'hybrid' } },
    })

    // 4) 更改本地选项后，不再把未保存的新选项宣称为已保存
    await act(async () => {
      getEl<HTMLInputElement>('input[name="onboarding-business-type"][value="brand"]', panel).click()
    })
    expect(panel.querySelector('[data-onboarding-confirm-status="saved"]')).toBeNull()
    expect(panel.querySelector('[data-onboarding-confirm-action="continue"]')).toBeNull()

    // 5) 卸载并以同一商户的新登录会话（EDITOR 英文界面）重开页面，跨会话读回同一 MARKETS 服务端进度并可继续
    await act(async () => root.unmount())
    root = createRoot(host)
    const secondAuthId = await signIn(merchant.tenantId, merchant.editorId)
    expect(secondAuthId).not.toBe(firstAuthId)

    await renderOnboarding('en')
    await act(async () => findResumeButton('en').click())

    const resumedPanel = getEl('[data-onboarding-industry-confirm]')
    expect(host.textContent).toContain('Target markets and languages')
    const continueBtn = getEl<HTMLButtonElement>('[data-onboarding-confirm-action="continue"]', resumedPanel)
    await act(async () => continueBtn.click())
    expect(host.querySelector('[data-onboarding-step="upload"]')).not.toBeNull()

    // 跨会话续读零重复写事件，且对照租户数据零变化
    expect((await merchant.readDbState()).events).toHaveLength(dbAfterConfirm.events.length)
    expect(await peer.readDbState()).toStrictEqual(peerBefore)
  })

  it('3. 并行重复点击防重：提交在途时再次点击不发出第二笔 /api/onboarding/industry 请求', async () => {
    const merchant = await seedMerchant()
    await signIn(merchant.tenantId, merchant.ownerId)

    let releaseConfirm: (() => void) | null = null
    const { log } = installInProcessFetch(async (url, req) => {
      if (url.pathname === '/api/onboarding/industry') {
        await new Promise<void>((resolve) => {
          releaseConfirm = resolve
        })
        return confirmIndustryRoute(req)
      }
      return null
    })

    await renderOnboarding('en')
    const panel = getEl('[data-onboarding-industry-confirm]')
    await act(async () => findResumeButton('en').click())
    await act(async () => getEl<HTMLButtonElement>('[data-onboarding-confirm-action="load-packs"]', panel).click())
    await act(async () => getEl<HTMLInputElement>(`input[name="onboarding-published-industry"][value="${PACKS.publishedA}"]`, panel).click())
    await act(async () => getEl<HTMLInputElement>('input[name="onboarding-business-type"][value="oem"]', panel).click())

    const submitBtn = getEl<HTMLButtonElement>('[data-onboarding-confirm-action="submit"]', panel)
    await act(async () => {
      submitBtn.click()
      submitBtn.click()
    })

    expect(log.filter((c) => c.pathname === '/api/onboarding/industry')).toHaveLength(1)
    expect(submitBtn.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      releaseConfirm?.()
    })
    expect(log.filter((c) => c.pathname === '/api/onboarding/industry')).toHaveLength(1)
    expect(getEl('[data-onboarding-confirm-status="saved"]', panel).textContent).toMatch(/saved/i)
  })

  it.each([
    {
      name: '任意 2xx 空对象（缺 changed 布尔回执）',
      intercept: (url: URL) => (url.pathname === '/api/onboarding/industry' ? Response.json({ ok: true }, { status: 200 }) : null),
      expectedAlert: 'invalid-receipt',
    },
    {
      name: '复核会话回执属于其他 sessionId（串会话失效回执）',
      intercept: (() => {
        let sessionReads = 0
        return (url: URL) => {
          if (url.pathname === '/api/onboarding/industry') return Response.json({ changed: true }, { status: 200 })
          if (url.pathname === '/api/onboarding/session') {
            sessionReads += 1
            if (sessionReads >= 2) {
              return Response.json({
                session: {
                  id: '99999999-9999-4999-8999-999999999999',
                  status: 'IN_PROGRESS',
                  currentStep: 'MARKETS',
                  completedSteps: ['INDUSTRY'],
                },
              })
            }
          }
          return null
        }
      })(),
      expectedAlert: 'invalid-receipt',
    },
    {
      name: '复核会话回执仍停在 INDUSTRY（服务端未到 MARKETS）',
      intercept: (() => {
        let sessionReads = 0
        let capturedId = ''
        return async (url: URL, req: Request) => {
          if (url.pathname === '/api/onboarding/session') {
            sessionReads += 1
            if (sessionReads === 1) {
              const res = await openSessionRoute(req)
              const body = (await res.clone().json()) as { session: { id: string } }
              capturedId = body.session.id
              return res
            }
            return Response.json({
              session: {
                id: capturedId,
                status: 'IN_PROGRESS',
                currentStep: 'INDUSTRY',
                completedSteps: [],
              },
            })
          }
          if (url.pathname === '/api/onboarding/industry') return Response.json({ changed: true }, { status: 200 })
          return null
        }
      })(),
      expectedAlert: 'invalid-receipt',
    },
    {
      name: '服务端 409 conflict 冲突',
      intercept: (url: URL) => (url.pathname === '/api/onboarding/industry' ? Response.json({ code: 'conflict' }, { status: 409 }) : null),
      expectedAlert: 'conflict',
    },
    {
      name: '服务端 503 不可用',
      intercept: (url: URL) => (url.pathname === '/api/onboarding/industry' ? Response.json({ code: 'external_unavailable' }, { status: 503 }) : null),
      expectedAlert: 'failed',
    },
  ])('4. 失败或失效回执（$name）：保留已选行业与业务类型、不宣称已保存、不暴露可继续按钮', async ({ intercept, expectedAlert }) => {
    const merchant = await seedMerchant()
    await signIn(merchant.tenantId, merchant.ownerId)
    installInProcessFetch(intercept)

    await renderOnboarding('zh-CN')
    const panel = getEl('[data-onboarding-industry-confirm]')
    await act(async () => findResumeButton('zh-CN').click())
    await act(async () => getEl<HTMLButtonElement>('[data-onboarding-confirm-action="load-packs"]', panel).click())

    const packRadio = getEl<HTMLInputElement>(`input[name="onboarding-published-industry"][value="${PACKS.publishedA}"]`, panel)
    const modelRadio = getEl<HTMLInputElement>('input[name="onboarding-business-type"][value="oem"]', panel)
    await act(async () => packRadio.click())
    await act(async () => modelRadio.click())

    await act(async () => getEl<HTMLButtonElement>('[data-onboarding-confirm-action="submit"]', panel).click())

    expect(panel.querySelector('[data-onboarding-confirm-status="saved"]')).toBeNull()
    expect(panel.querySelector('[data-onboarding-confirm-action="continue"]')).toBeNull()
    expect(getEl('[role="alert"]', panel).getAttribute('data-onboarding-confirm-alert')).toBe(expectedAlert)
    expect(packRadio.checked).toBe(true)
    expect(modelRadio.checked).toBe(true)
  })

  it('5. 请求超时自动中止：保留原输入、提示未能确认且不自动重发', async () => {
    const merchant = await seedMerchant()
    await signIn(merchant.tenantId, merchant.ownerId)

    const { log } = installInProcessFetch((url, req) => {
      if (url.pathname === '/api/onboarding/industry') {
        return new Promise<Response>((_resolve, reject) => {
          req.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
        })
      }
      return null
    })

    await renderOnboarding('en')
    const panel = getEl('[data-onboarding-industry-confirm]')
    await act(async () => findResumeButton('en').click())
    await act(async () => getEl<HTMLButtonElement>('[data-onboarding-confirm-action="load-packs"]', panel).click())

    const packRadio = getEl<HTMLInputElement>(`input[name="onboarding-published-industry"][value="${PACKS.publishedA}"]`, panel)
    const modelRadio = getEl<HTMLInputElement>('input[name="onboarding-business-type"][value="brand"]', panel)
    await act(async () => packRadio.click())
    await act(async () => modelRadio.click())

    vi.useFakeTimers()
    await act(async () => {
      getEl<HTMLButtonElement>('[data-onboarding-confirm-action="submit"]', panel).click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000)
    })

    expect(log.filter((c) => c.pathname === '/api/onboarding/industry')).toHaveLength(1)
    expect(panel.querySelector('[data-onboarding-confirm-status="saved"]')).toBeNull()
    expect(panel.querySelector('[data-onboarding-confirm-action="continue"]')).toBeNull()
    expect(getEl('[role="alert"]', panel).getAttribute('data-onboarding-confirm-alert')).toBe('timeout')
    expect(packRadio.checked).toBe(true)
    expect(modelRadio.checked).toBe(true)
  })
})
