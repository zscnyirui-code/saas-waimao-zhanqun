// @vitest-environment happy-dom
// ADM-ONBOARDING-PREFLIGHT-DONE（UI-AU-17b / P1）独立验收测试（J2-03 TDD 先红后锁再绿）：
// 1. /onboarding/preflight 会话守卫（未登录重定向 /login 零 fetch）、AppShell 壳层、loading.tsx 与 'use client' error.tsx；
// 2. w9 询盘接收渠道选择（站内收件箱基线常驻、邮件即时/摘要、Web Push）+ 外部通道沙箱/未配置诚实告知（B-008）+ POST /api/notifications/inquiry-escalation 确认与失败诚实告警；
// 3. w10 发布前四项必检清单（qa_report、legal_agreement、domain、contact_info）直连 /api/releases、/api/releases/[id]/qa-report、/api/site/domains、/api/merchant/site/inquiry-settings（含加载/失败重试且严禁假通过）；
// 4. qahold 阻断态：任一必检柱存在阻断项时进入 data-preflight-state="qahold"，严格禁用发布按钮，逐条列出阻断发现（严重度/位置）并渲染直达修复链接（/facts、/editor、/site/domains、/settings/ai/consent、/settings）；
// 5. 受控发布与 done（L11）发布后待办：仅在 POST /api/releases 返回 HTTP 2xx 权威回执时切入 done（422/503/网络异常保持 w10/qahold + role="alert"），并根据真实接口派生发布后待办（接口 403/503 诚实标为 unknown，绝不伪造已完成）；
// 6. 双语 zh-CN/en 100% 键集对齐（en 零中文字符与全角标点）、全交互控件 min-h-11（>=44px）、Tokens v2 零硬编码色值、DOM 零原始 36 位 UUID 泄漏。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LEGAL_RECONSENT_COOKIE } from '@/app/legal-hold/legal-hold-model'
import { AppShell } from '@/components/app-shell'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '@/server/auth'

const jar = vi.hoisted(() => new Map<string, string>())
const routerPush = vi.hoisted(() => vi.fn())

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: routerPush, replace: vi.fn(), prefetch: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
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
const adminAppDir = join(here, '../src/app')
const routeDir = join(adminAppDir, 'onboarding/preflight')
const fetcher = vi.fn<typeof fetch>()

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_OR_FULLWIDTH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/

const SITE_UUID = '11223344-5566-4777-8899-aabbccddeeff'
const TENANT_UUID = '22334455-6677-4888-99aa-bbccddeeff00'
const CANDIDATE_RELEASE_UUID = '33445566-7788-4999-8aaa-ccddeeff0011'
const PUBLISHED_RELEASE_UUID = '44556677-8899-4aaa-9bbb-ddeeff001122'
const QA_REPORT_UUID = '55667788-99aa-4bbb-8ccc-eeff00112233'
const FINDING_FACT_UUID = '66778899-aabb-4ccc-9ddd-ff0011223344'
const FINDING_PAGE_UUID = '778899aa-bbcc-4ddd-8eee-001122334455'
const FINDING_SEO_WARN_UUID = '8899aabb-ccdd-4eee-9fff-112233445566'
const DOMAIN_UUID = '99aabbcc-ddee-4fff-8000-223344556677'
const PUSH_DEVICE_UUID = 'aabbccdd-eeff-4000-9111-334455667788'

const SIGNED_LEGAL_COOKIE = 'TERMS:v2.0,DPA:v2.0,PRIVACY:v2.0'

let sessionToken = ''
let container: HTMLDivElement
let root: Root

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', '')
  const challenge = await startEmailLogin('onboarding-preflight-done@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create local test session')
  sessionToken = signed.token
})

beforeEach(() => {
  jar.set(SESSION_COOKIE, sessionToken)
  jar.set('locale', 'zh-CN')
  jar.set(LEGAL_RECONSENT_COOKIE, SIGNED_LEGAL_COOKIE)
  routerPush.mockReset()
  window.history.replaceState(null, '', '/onboarding/preflight')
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

async function mountPreflightPage(locale: EnabledAdminLocale = 'zh-CN') {
  jar.set('locale', locale)
  const { default: OnboardingPreflightPage } = await import('@/app/onboarding/preflight/page')
  const element = (await OnboardingPreflightPage()) as ReactElement<Parameters<typeof AppShell>[0]>
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe('/onboarding')
  const shellTree = await AppShell(element.props)
  await renderWithIntl(shellTree, locale)
  const main = container.querySelector<HTMLElement>('main#main')
  if (!main) throw new Error('Expected main#main inside AppShell')
  return main
}

function get<T extends HTMLElement>(selector: string, scope: ParentNode = container): T {
  const el = scope.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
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

function buildConfiguredInquirySettings() {
  return {
    siteId: SITE_UUID,
    tenantId: TENANT_UUID,
    configured: true,
    updatedAt: '2026-12-16T07:00:00.000Z',
    canEdit: true,
    inquiryForm: {
      fields: [
        { key: 'name', labelEn: 'Your Name', labelZh: '姓名', required: true },
        { key: 'email', labelEn: 'Business Email', labelZh: '商务邮箱', required: true },
        { key: 'message', labelEn: 'Inquiry Details', labelZh: '询盘需求', required: true },
        { key: 'consent', labelEn: 'Privacy Consent', labelZh: '隐私同意', required: true },
      ],
      postSubmitMessageEn: 'Thank you, our export specialist will reply shortly.',
      postSubmitMessageZh: '感谢询盘，外贸顾问将尽快回复。',
    },
  }
}

function buildReadyReleasesSnapshot() {
  return {
    site: {
      id: SITE_UUID,
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
      currentReleaseId: null,
      draftPageCount: 6,
    },
    releases: [
      {
        id: CANDIDATE_RELEASE_UUID,
        version: 3,
        status: 'BUILDING',
        qaStatus: 'PASSED',
        blockingCount: 0,
        warningCount: 1,
        rollbackOfId: null,
        rollbackOfVersion: null,
        publishedAt: null,
        createdAt: '2026-12-16T07:15:00.000Z',
      },
    ],
  }
}

function buildPassedQaReportWithSeoWarning() {
  return {
    releaseId: CANDIDATE_RELEASE_UUID,
    report: {
      id: QA_REPORT_UUID,
      source: 'BOUND' as const,
      status: 'PASSED' as const,
      blockingCount: 0,
      warningCount: 1,
      hasMore: false,
      findings: [
        {
          id: FINDING_SEO_WARN_UUID,
          severity: 'WARNING' as const,
          code: 'SEO_META_DESCRIPTION_SHORT',
          locale: 'en',
          pointer: `/pages/products/${SITE_UUID}/metaDescription`,
          message: `Meta description on product listing (${SITE_UUID}) is shorter than 90 characters.`,
        },
      ],
    },
  }
}

describe('ADM-ONBOARDING-PREFLIGHT-DONE · 1. 路由会话守卫、AppShell 挂载、loading.tsx 与 error.tsx', () => {
  it('未登录访问 /onboarding/preflight 由会话守卫重定向至 /login，不触发任何 fetch', async () => {
    jar.delete(SESSION_COOKIE)
    const { default: OnboardingPreflightPage } = await import('@/app/onboarding/preflight/page')
    await expect(OnboardingPreflightPage()).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each(['zh-CN', 'en'] as const)('%s · loading.tsx 渲染 aria-busy 骨架屏、motion-reduce:animate-none 且不重复渲染 <main>', async (locale) => {
    jar.set('locale', locale)
    const { default: OnboardingPreflightLoading } = await import('@/app/onboarding/preflight/loading')
    const loadingNode = await OnboardingPreflightLoading()
    await renderWithIntl(loadingNode, locale)

    const region = get<HTMLElement>('[data-route-state="loading"]')
    expect(region.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector('main')).toBeNull()
    expect(container.innerHTML).toContain('motion-reduce:animate-none')
    if (locale === 'en') {
      expect(container.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
    }
  })

  it.each(['zh-CN', 'en'] as const)('%s · error.tsx 声明 use client、渲染 role="alert"、>=44px 重试调用 reset() 且绝不泄漏错误堆栈或凭据', async (locale) => {
    const errorSrc = readFileSync(join(routeDir, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const { default: OnboardingPreflightError } = await import('@/app/onboarding/preflight/error')
    const reset = vi.fn()
    const leakyError = Object.assign(new Error('FATAL postgres://db_admin:top_secret_pw@pg.internal:5432/waimao'), {
      digest: 'ONB_PREFLIGHT_503',
      stack: 'Error: internal-stack\n    at /srv/admin/onboarding/preflight.ts:44:7',
    })

    await renderWithIntl(h(OnboardingPreflightError, { error: leakyError, reset }), locale)

    expect(get<HTMLElement>('[data-route-state="error"]')).toBeTruthy()
    expect(get<HTMLElement>('[role="alert"]')).toBeTruthy()
    expect(container.querySelector('main')).toBeNull()

    const text = container.textContent ?? ''
    expect(text).not.toContain('postgres://')
    expect(text).not.toContain('top_secret_pw')
    expect(text).not.toContain('internal-stack')
    expect(text).toContain('ONB_PREFLIGHT_503')
    if (locale === 'en') {
      expect(text).not.toMatch(CJK_OR_FULLWIDTH_RE)
    }

    const retryBtn = get<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(reset).toHaveBeenCalledTimes(1)

    const backOnboarding = get<HTMLAnchorElement>('a[data-route-action="back-onboarding"]')
    expect(backOnboarding.getAttribute('href')).toBe('/onboarding')
    expect(backOnboarding.className).toContain('min-h-11')
  })
})

describe('ADM-ONBOARDING-PREFLIGHT-DONE · 2. w9 询盘接收渠道选择、外部网关未接通诚实告知与确认写入', () => {
  it.each(['zh-CN', 'en'] as const)(
    '%s · 渲染站内收件箱常驻基线、邮件即时/摘要与 Web Push 切换、沙箱/未接通诚实告知，且确认接口 503 时显示未确认告警、重试 200 后显示已确认回执',
    async (locale) => {
      let allowEscalationSave = false
      const escalationPosts: Array<{ bodyText: string; contentType: string | null }> = []
      const seenCaches: Array<RequestCache | undefined> = []

      fetcher.mockImplementation(async (input, init) => {
        const req = input instanceof Request ? input : null
        const url = new URL(req?.url ?? String(input), location.href)
        const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
        seenCaches.push(init?.cache ?? req?.cache)

        if (url.pathname === '/api/notifications/preferences/effective') {
          expect(method).toBe('GET')
          expect(url.searchParams.get('eventType')).toBe('inquiry.received')
          return Response.json({
            preference: {
              channels: ['EMAIL'],
              digest: false,
              quietStartMinute: null,
              quietEndMinute: null,
              timeZone: 'UTC',
            },
          })
        }
        if (url.pathname === '/api/notifications/push-devices') {
          expect(method).toBe('GET')
          return Response.json({
            items: [{ id: PUSH_DEVICE_UUID, label: 'Chrome macOS', status: 'EXPIRED' }],
            nextCursor: null,
          })
        }
        if (url.pathname === '/api/notifications/inquiry-escalation' && method === 'GET') {
          expect(url.search).toBe('')
          return Response.json({ remindMinutes: 15, escalateMinutes: 60 })
        }
        if (url.pathname === '/api/notifications/inquiry-escalation' && method === 'POST') {
          expect(url.search).toBe('')
          const headers = new Headers(init?.headers ?? req?.headers)
          escalationPosts.push({
            bodyText: typeof init?.body === 'string' ? init.body : '',
            contentType: headers.get('content-type'),
          })
          if (!allowEscalationSave) {
            return Response.json({ code: 'external_unavailable' }, { status: 503 })
          }
          return Response.json({ changed: true })
        }
        if (url.pathname === '/api/releases' && method === 'GET') {
          return Response.json(buildReadyReleasesSnapshot())
        }
        if (url.pathname === `/api/releases/${CANDIDATE_RELEASE_UUID}/qa-report` && method === 'GET') {
          return Response.json(buildPassedQaReportWithSeoWarning())
        }
        if (url.pathname === '/api/site/domains' && method === 'GET') {
          return Response.json({ siteId: SITE_UUID, domains: [], recentChecks: [] })
        }
        if (url.pathname === '/api/merchant/site/inquiry-settings' && method === 'GET') {
          return Response.json(buildConfiguredInquirySettings())
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}${url.search}`)
      })

      const main = await mountPreflightPage(locale)

      for (const c of seenCaches) {
        expect(c).toBe('no-store')
      }

      const w9Card = get<HTMLElement>('[data-preflight-card="w9"]', main)
      expect(w9Card.getAttribute('data-channel-phase')).toBe('ready')

      // 1. 站内收件箱常驻开启且不可关闭
      const inAppToggle = get<HTMLInputElement>('input[data-channel-toggle="in_app"]', w9Card)
      expect(inAppToggle.checked).toBe(true)
      expect(inAppToggle.disabled).toBe(true)

      // 2. 邮件与推送可切换，邮件可切摘要模式，且明确展示外部网关沙箱/未接通诚实告知（不伪装外部邮件/推送已实时送达）
      const emailToggle = get<HTMLInputElement>('input[data-channel-toggle="email"]', w9Card)
      const digestRadio = get<HTMLInputElement>('input[data-channel-email-mode="digest"]', w9Card)
      const pushToggle = get<HTMLInputElement>('input[data-channel-toggle="web_push"]', w9Card)
      expect(emailToggle.checked).toBe(true)
      expect(pushToggle.checked).toBe(false)

      await act(async () => {
        digestRadio.click()
        pushToggle.click()
      })
      expect(digestRadio.checked).toBe(true)
      expect(pushToggle.checked).toBe(true)

      const gatewayNotice = get<HTMLElement>('[data-channel-gateway-notice="sandbox-unconfigured"]', w9Card)
      expect((gatewayNotice.textContent ?? '').trim().length).toBeGreaterThan(15)

      // 3. 首次提交渠道确认返回 503：进入 unconfirmed 态并渲染 role="alert"，绝不伪装保存成功
      const confirmBtn = get<HTMLButtonElement>('button[data-channel-action="confirm"]', w9Card)
      expect(confirmBtn.className).toContain('min-h-11')
      await act(async () => confirmBtn.click())

      expect(escalationPosts.length).toBe(1)
      expect(escalationPosts[0]?.contentType).toBe('application/json')
      expect(JSON.parse(escalationPosts[0]?.bodyText ?? '{}')).toEqual({ remindMinutes: 15, escalateMinutes: 60 })
      expect(w9Card.getAttribute('data-channel-confirm-state')).toBe('unconfirmed')
      expect(get<HTMLElement>('[data-channel-confirm-error]', w9Card).getAttribute('role')).toBe('alert')

      // 4. 重试返回 200：切换至 confirmed 态并渲染 role="status" 确认回执
      allowEscalationSave = true
      await act(async () => confirmBtn.click())
      expect(w9Card.getAttribute('data-channel-confirm-state')).toBe('confirmed')
      expect(get<HTMLElement>('[data-channel-confirm-receipt]', w9Card).getAttribute('role')).toBe('status')

      expect(main.textContent ?? '').not.toMatch(RAW_UUID_RE)
      expect(main.innerHTML).not.toMatch(RAW_UUID_RE)
      if (locale === 'en') {
        expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
      }
      for (const interactive of Array.from(main.querySelectorAll<HTMLElement>('button, a, select'))) {
        expect(interactive.className, `缺少 min-h-11: ${interactive.outerHTML}`).toContain('min-h-11')
      }
    },
  )
})

describe('ADM-ONBOARDING-PREFLIGHT-DONE · 3. w10 四项必检清单、qahold 阻断态修复直达链接与失败关闭守卫', () => {
  it('任一必检柱存在阻断项时进入 data-preflight-state="qahold"，禁用发布按钮，列出严重度/位置并提供 /facts、/editor、/site/domains、/settings/ai/consent、/settings 直达修复入口', async () => {
    jar.delete(LEGAL_RECONSENT_COOKIE)

    fetcher.mockImplementation(async (input) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)

      if (url.pathname === '/api/notifications/preferences/effective') {
        return Response.json({
          preference: { channels: ['EMAIL'], digest: false, quietStartMinute: null, quietEndMinute: null, timeZone: 'UTC' },
        })
      }
      if (url.pathname === '/api/notifications/push-devices') {
        return Response.json({ items: [], nextCursor: null })
      }
      if (url.pathname === '/api/notifications/inquiry-escalation') {
        return Response.json({ remindMinutes: 5, escalateMinutes: 30 })
      }
      if (url.pathname === '/api/releases') {
        return Response.json({
          site: {
            id: SITE_UUID,
            defaultLocale: 'en',
            locales: ['en', 'zh-CN'],
            currentReleaseId: null,
            draftPageCount: 4,
          },
          releases: [
            {
              id: CANDIDATE_RELEASE_UUID,
              version: 2,
              status: 'FAILED',
              qaStatus: 'FAILED',
              blockingCount: 2,
              warningCount: 0,
              rollbackOfId: null,
              rollbackOfVersion: null,
              publishedAt: null,
              createdAt: '2026-12-16T06:00:00.000Z',
            },
          ],
        })
      }
      if (url.pathname === `/api/releases/${CANDIDATE_RELEASE_UUID}/qa-report`) {
        return Response.json({
          releaseId: CANDIDATE_RELEASE_UUID,
          report: {
            id: QA_REPORT_UUID,
            source: 'BOUND',
            status: 'FAILED',
            blockingCount: 2,
            warningCount: 0,
            hasMore: false,
            findings: [
              {
                id: FINDING_FACT_UUID,
                severity: 'BLOCKER',
                code: 'FACT_CERTIFICATE_EXPIRED',
                locale: 'en',
                pointer: `/facts/${FINDING_FACT_UUID}/ce_certificate`,
                message: `CE certificate ${FINDING_FACT_UUID} expired before publish date.`,
              },
              {
                id: FINDING_PAGE_UUID,
                severity: 'BLOCKER',
                code: 'PAGE_HERO_HEADLINE_EMPTY',
                locale: 'en',
                pointer: '/pages/home/blocks/0',
                message: 'Home hero block is missing required primary headline.',
              },
            ],
          },
        })
      }
      if (url.pathname === '/api/site/domains') {
        return Response.json({
          siteId: SITE_UUID,
          domains: [
            {
              id: DOMAIN_UUID,
              tenantId: TENANT_UUID,
              siteId: SITE_UUID,
              hostname: 'lighting.example.com',
              isPrimary: true,
              status: 'FAILED',
              sslStatus: 'FAILED',
              failureReason: 'CAA_RESTRICTED',
              verification: {
                txtRecordName: '_verify.lighting.example.com',
                txtRecordValue: 'verify-token',
                cnameTarget: 'sites.platform.example',
              },
              ownershipVerifiedAt: null,
              activatedAt: null,
              removedAt: null,
              createdAt: '2026-12-16T05:00:00.000Z',
              updatedAt: '2026-12-16T05:10:00.000Z',
              latestTxtCheck: null,
              latestCnameCheck: null,
            },
          ],
          recentChecks: [],
        })
      }
      if (url.pathname === '/api/merchant/site/inquiry-settings') {
        return Response.json({
          siteId: SITE_UUID,
          tenantId: TENANT_UUID,
          configured: false,
          inquiryForm: null,
          updatedAt: '2026-12-16T05:00:00.000Z',
          canEdit: true,
        })
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const main = await mountPreflightPage('zh-CN')
    const rootWorkbench = get<HTMLElement>('[data-onboarding-preflight-root]', main)
    expect(rootWorkbench.getAttribute('data-preflight-state')).toBe('qahold')

    for (const pillar of ['qa_report', 'legal_agreement', 'domain', 'contact_info'] as const) {
      expect(get<HTMLElement>(`[data-preflight-pillar="${pillar}"]`, main).getAttribute('data-pillar-status')).toBe('blocked')
    }

    const publishBtn = get<HTMLButtonElement>('button[data-preflight-action="publish"]', main)
    expect(publishBtn.disabled).toBe(true)

    const blockersPanel = get<HTMLElement>('[data-qahold-panel="blockers"]', main)
    expect(blockersPanel.textContent ?? '').toContain('/pages/home/blocks/0')
    expect(blockersPanel.textContent ?? '').toContain('lighting.example.com')

    for (const expectedHref of ['/facts', '/editor', '/site/domains', '/settings/ai/consent', '/settings'] as const) {
      const link = blockersPanel.querySelector<HTMLAnchorElement>(`a[href="${expectedHref}"]`)
      expect(link, `缺少修复直达链接 ${expectedHref}`).toBeTruthy()
      expect(link?.className).toContain('min-h-11')
    }

    expect(main.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('GET /api/releases 或 qa-report 503 失败时严格失败关闭（绝不假通过），点击重试恢复后解锁发布按钮', async () => {
    let releasesHealthy = false

    fetcher.mockImplementation(async (input) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)

      if (url.pathname === '/api/notifications/preferences/effective') {
        return Response.json({
          preference: { channels: ['EMAIL'], digest: false, quietStartMinute: null, quietEndMinute: null, timeZone: 'UTC' },
        })
      }
      if (url.pathname === '/api/notifications/push-devices') {
        return Response.json({ items: [], nextCursor: null })
      }
      if (url.pathname === '/api/notifications/inquiry-escalation') {
        return Response.json({ remindMinutes: 5, escalateMinutes: 30 })
      }
      if (url.pathname === '/api/releases') {
        if (!releasesHealthy) {
          return Response.json({ code: 'external_unavailable' }, { status: 503 })
        }
        return Response.json(buildReadyReleasesSnapshot())
      }
      if (url.pathname === `/api/releases/${CANDIDATE_RELEASE_UUID}/qa-report`) {
        return Response.json(buildPassedQaReportWithSeoWarning())
      }
      if (url.pathname === '/api/site/domains') {
        return Response.json({ siteId: SITE_UUID, domains: [], recentChecks: [] })
      }
      if (url.pathname === '/api/merchant/site/inquiry-settings') {
        return Response.json(buildConfiguredInquirySettings())
      }
      throw new Error(`Unexpected path: ${url.pathname}`)
    })

    const main = await mountPreflightPage('en')
    const rootWorkbench = get<HTMLElement>('[data-onboarding-preflight-root]', main)
    const publishBtn = get<HTMLButtonElement>('button[data-preflight-action="publish"]', main)

    expect(rootWorkbench.getAttribute('data-preflight-state')).toBe('error')
    expect(get<HTMLElement>('[data-preflight-pillar="qa_report"]', main).getAttribute('data-pillar-status')).toBe('error')
    expect(publishBtn.disabled).toBe(true)
    expect(main.querySelector('[data-preflight-card="w10"] [role="alert"]')).toBeTruthy()

    releasesHealthy = true
    const retryBtn = get<HTMLButtonElement>('button[data-preflight-action="retry-checklist"]', main)
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())

    expect(rootWorkbench.getAttribute('data-preflight-state')).toBe('ready')
    expect(publishBtn.disabled).toBe(false)
    expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
  })
})

describe('ADM-ONBOARDING-PREFLIGHT-DONE · 4. 受控发布权威切入 done（L11）与发布后真实待办派生', () => {
  it('POST /api/releases 遇到 503 或 422 阻断时保持在 w10/qahold 并显示 role="alert"；仅在 HTTP 200 回执后进入 done 并诚实展示待办状态', async () => {
    let publishAttempt = 0
    let kybApproved = false

    fetcher.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), location.href)
      const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()

      if (url.pathname === '/api/notifications/preferences/effective') {
        return Response.json({
          preference: { channels: ['EMAIL'], digest: false, quietStartMinute: null, quietEndMinute: null, timeZone: 'UTC' },
        })
      }
      if (url.pathname === '/api/notifications/push-devices') {
        return Response.json({ items: [], nextCursor: null })
      }
      if (url.pathname === '/api/notifications/inquiry-escalation') {
        return Response.json({ remindMinutes: 10, escalateMinutes: 45 })
      }
      if (url.pathname === '/api/releases' && method === 'GET') {
        return Response.json(buildReadyReleasesSnapshot())
      }
      if (url.pathname === `/api/releases/${CANDIDATE_RELEASE_UUID}/qa-report` && method === 'GET') {
        return Response.json(buildPassedQaReportWithSeoWarning())
      }
      if (url.pathname === '/api/site/domains' && method === 'GET') {
        return Response.json({ siteId: SITE_UUID, domains: [], recentChecks: [] })
      }
      if (url.pathname === '/api/merchant/site/inquiry-settings' && method === 'GET') {
        return Response.json(buildConfiguredInquirySettings())
      }
      if (url.pathname === '/api/merchant/kyb/status' && method === 'GET') {
        if (!kybApproved) {
          return Response.json({ error: 'forbidden' }, { status: 403 })
        }
        return Response.json({
          case: { status: 'APPROVED', reviewRound: 1, appealUsed: false, nextReviewAt: null },
        })
      }
      if (url.pathname === '/api/releases' && method === 'POST') {
        publishAttempt += 1
        expect(init?.cache ?? req?.cache).toBe('no-store')
        const parsedBody = JSON.parse(typeof init?.body === 'string' ? init.body : '{}')
        expect(parsedBody).toEqual({ locale: 'en' })

        if (publishAttempt === 1) {
          return Response.json({ code: 'external_unavailable' }, { status: 503 })
        }
        if (publishAttempt === 2) {
          return Response.json(
            {
              ok: false,
              code: 'validation_failed',
              releaseId: CANDIDATE_RELEASE_UUID,
              qaReportId: QA_REPORT_UUID,
              findings: [
                {
                  id: FINDING_FACT_UUID,
                  severity: 'BLOCKER',
                  code: 'FACT_UNCONFIRMED_HIGH_RISK',
                  message: `High-risk claim ${FINDING_FACT_UUID} was edited before publish.`,
                  fixUrl: '/facts',
                },
              ],
            },
            { status: 422 },
          )
        }
        return Response.json({
          ok: true,
          release: {
            id: PUBLISHED_RELEASE_UUID,
            version: 4,
            status: 'LIVE',
            qaStatus: 'PASSED',
            blockingCount: 0,
            warningCount: 1,
            rollbackOfId: null,
            rollbackOfVersion: null,
            publishedAt: '2026-12-16T08:30:00.000Z',
            createdAt: '2026-12-16T08:29:55.000Z',
          },
        })
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`)
    })

    const main = await mountPreflightPage('en')
    const rootWorkbench = get<HTMLElement>('[data-onboarding-preflight-root]', main)
    expect(rootWorkbench.getAttribute('data-preflight-state')).toBe('ready')
    expect(main.querySelector('[data-preflight-card="done"]')).toBeNull()

    // 第 1 次发布：503 服务端失败 -> 绝不进入 done，保留在 ready/w10 并渲染 role="alert"
    const publishBtn = get<HTMLButtonElement>('button[data-preflight-action="publish"]', main)
    await act(async () => publishBtn.click())
    expect(rootWorkbench.getAttribute('data-preflight-state')).toBe('ready')
    expect(main.querySelector('[data-preflight-card="done"]')).toBeNull()
    expect(get<HTMLElement>('[data-publish-error="server_failed"]', main).getAttribute('role')).toBe('alert')

    // 第 2 次发布：422 validation_failed -> 切入 qahold，禁用发布按钮，展示阻断项与 /facts 修复链接
    await act(async () => publishBtn.click())
    expect(rootWorkbench.getAttribute('data-preflight-state')).toBe('qahold')
    expect(publishBtn.disabled).toBe(true)
    expect(main.querySelector('[data-preflight-card="done"]')).toBeNull()
    expect(get<HTMLElement>('[data-publish-error="validation_failed"]', main).getAttribute('role')).toBe('alert')
    expect(get<HTMLElement>('[data-qahold-panel="blockers"]', main).querySelector('a[href="/facts"]')).toBeTruthy()
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)

    // 商户修复事实后点击重新核验清单 -> 恢复 ready，再次点击发布获 200 权威回执 -> 进入 done！
    const recheckBtn = get<HTMLButtonElement>('button[data-preflight-action="retry-checklist"]', main)
    await act(async () => recheckBtn.click())
    expect(rootWorkbench.getAttribute('data-preflight-state')).toBe('ready')
    expect(publishBtn.disabled).toBe(false)

    await act(async () => publishBtn.click())
    expect(rootWorkbench.getAttribute('data-preflight-state')).toBe('done')

    const doneCard = get<HTMLElement>('[data-preflight-card="done"]', main)
    expect(doneCard.getAttribute('data-done-release-version')).toBe('4')
    expect(get<HTMLElement>('[data-done-receipt="version"]', doneCard).textContent ?? '').toContain('v4')
    expect((get<HTMLElement>('[data-done-receipt="ref"]', doneCard).textContent ?? '').trim().length).toBeGreaterThan(4)
    expect(get<HTMLElement>('[data-done-receipt="published-at"]', doneCard).textContent ?? '').toContain('2026-12-16')

    // 核对真实派生的 4 项发布后待办：KYB 403 时诚实标为 unknown（绝不伪造 completed！）
    const domainTodo = get<HTMLElement>('[data-done-todo="custom_domain"]', doneCard)
    const kybTodo = get<HTMLElement>('[data-done-todo="kyb_verification"]', doneCard)
    const escalationTodo = get<HTMLElement>('[data-done-todo="inquiry_escalation"]', doneCard)
    const seoTodo = get<HTMLElement>('[data-done-todo="seo_review"]', doneCard)

    expect(domainTodo.getAttribute('data-todo-status')).toBe('pending')
    expect(domainTodo.querySelector('a[href="/site/domains"]')).toBeTruthy()
    expect(kybTodo.getAttribute('data-todo-status')).toBe('unknown')
    expect(kybTodo.querySelector('a[href="/settings/kyb"]')).toBeTruthy()
    expect(escalationTodo.querySelector('a[href="/settings/notifications"]')).toBeTruthy()
    expect(seoTodo.getAttribute('data-todo-status')).toBe('pending')
    expect(seoTodo.querySelector('a[href="/seo"]')).toBeTruthy()

    // 刷新待办后 KYB 返回 APPROVED -> 真实更新为 completed
    kybApproved = true
    const refreshTodosBtn = get<HTMLButtonElement>('button[data-done-action="refresh-todos"]', doneCard)
    await act(async () => refreshTodosBtn.click())
    expect(get<HTMLElement>('[data-done-todo="kyb_verification"]', doneCard).getAttribute('data-todo-status')).toBe('completed')

    expect(main.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(main.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(main.textContent ?? '').not.toMatch(CJK_OR_FULLWIDTH_RE)
    for (const interactive of Array.from(main.querySelectorAll<HTMLElement>('button, a, select'))) {
      expect(interactive.className, `缺少 min-h-11: ${interactive.outerHTML}`).toContain('min-h-11')
    }
  })
})

describe('ADM-ONBOARDING-PREFLIGHT-DONE · 5. 纯领域模型、双语键集对称与 Tokens v2 零硬编码色值护栏', () => {
  it('preflight-done-model.ts 为无 use client 的纯 RSC 模型，准确脱敏 UUID、判定四柱状态与派生待办', async () => {
    const modelPath = join(routeDir, 'preflight-done-model.ts')
    expect(existsSync(modelPath)).toBe(true)
    const modelSrc = readFileSync(modelPath, 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const model = await import('@/app/onboarding/preflight/preflight-done-model')
    expect(model.redactUuidText(`Release ${PUBLISHED_RELEASE_UUID} ok`)).not.toMatch(RAW_UUID_RE)
    expect(model.toShortRef(PUBLISHED_RELEASE_UUID, 'REL')).not.toMatch(RAW_UUID_RE)
    expect(model.hasValidLegalConsentStamp(SIGNED_LEGAL_COOKIE)).toBe(true)
    expect(model.hasValidLegalConsentStamp('TERMS:v1.0,DPA:v2.0')).toBe(false)
    expect(model.hasValidLegalConsentStamp(null)).toBe(false)
  })

  it('messages.zh-CN.json 与 messages.en.json 100% 键集对齐、en 零中文与全角标点、源码零硬编码 hex/rgb/hsl', () => {
    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(routeDir, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(routeDir, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 残留中文或全角字符: ${k}`).not.toMatch(CJK_OR_FULLWIDTH_RE)
    }
    for (const [k, v] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(v, `禁止泄露内部代号: ${k}`).not.toMatch(/\b(?:UI-AU-17b|UI-AU-17|B-008|B-005|L09|L10|L11|L12|w9|w10|qahold|R3)\b|模拟|原型演示/i)
    }

    const codeFiles = readdirSync(routeDir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(8)
    for (const file of codeFiles) {
      const code = stripComments(readFileSync(join(routeDir, file), 'utf8'))
      expect(code, `${file} 含硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${file} 含硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${file} 含任意字号类`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }
  })
})
