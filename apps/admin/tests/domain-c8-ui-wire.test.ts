// @vitest-environment happy-dom
// DOMAIN-C8-UI-WIRE（UI-DK-08 / P0 · J2-03 测试先行与一次锁定）：
// 1. 挂载与刷新后从真实 GET /api/site/domains 恢复已绑定自定义域名列表/检查日志，并读取 GET /api/merchant/kyb/status；
// 2. KYB T0/T1 门禁：未达 T1（如 T0 各状态）时禁用绑定提交按钮并呈现双语升级说明与 /settings 企业验证入口；达 T1 时放行 POST /api/site/domains；
// 3. DNS 校验与状态矩阵：POST /api/site/domains/[domainId]/verify 准确呈现 PENDING_DNS / PENDING_PROBE（绝不伪造 HTTPS 已生效）、
//    ACTIVE（主域健康与 SSL 状态）、FAILED / 409 conflict（role="alert" 原因告警）；
// 4. OX14 解绑二次确认与 detached 回执态：原生 <dialog> 输入完整匹配域名后才发送 DELETE /api/site/domains/[domainId]（含 confirmHostname），
//    成功后移除列表项并展示清晰 detached 解绑回执态；
// 5. Tokens v2 零硬编码色值、全部按钮/文本输入框 min-h-11（>=44px）、中英双语零混排、loading/error 路由边界与 401/500 诚实告警及重试恢复。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SiteDomainsWorkbench } from '@/app/site/domains/domains-workbench'
import SiteDomainsPage from '@/app/site/domains/page'
import { AppShell } from '@/components/app-shell'

const { requireSessionMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let activeLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const DOMAINS_DIR = resolve(HERE, '../src/app/site/domains')

const DOMAIN_ID_PRIMARY = '88c80000-0000-4000-8000-000000000001'
const DOMAIN_ID_PENDING = '88c80000-0000-4000-8000-000000000002'
const DOMAIN_ID_CREATED = '88c80000-0000-4000-8000-000000000003'
const SITE_ID = '88c80000-0000-4000-8000-000000000010'

async function loadDomainModule<T>(fileName: string): Promise<T> {
  const abs = join(DOMAINS_DIR, fileName)
  return (await import(/* @vite-ignore */ abs)) as T
}

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function toggleCheckbox(el: HTMLInputElement, checked: boolean): void {
  if (el.checked !== checked) {
    el.click()
  }
}

function pathnameOf(input: Parameters<typeof fetch>[0]): string {
  const raw = input instanceof Request ? input.url : String(input)
  return new URL(raw, 'https://admin.neutral-host.test').pathname
}

function methodOf(input: Parameters<typeof fetch>[0], init?: RequestInit): string {
  return (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
}

function parseJsonBody(init?: RequestInit): Record<string, unknown> {
  if (typeof init?.body !== 'string') return {}
  return JSON.parse(init.body) as Record<string, unknown>
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenStrings(v, key))
    }
  }
  return out
}

function makeDomainRecord(
  overrides: Partial<{
    id: string
    hostname: string
    isPrimary: boolean
    status: 'PENDING_DNS' | 'VERIFYING' | 'ACTIVE' | 'FAILED' | 'REMOVED'
    sslStatus: 'PENDING' | 'ISSUING' | 'ACTIVE' | 'FAILED' | 'EXPIRED' | null
    failureReason: 'DNS_RECORD_MISMATCH' | 'CAA_RESTRICTED' | 'HOSTNAME_IN_USE' | 'CERTIFICATE_FAILED' | 'SAFE_BROWSING_FLAGGED' | 'OTHER' | null
    ownershipVerifiedAt: string | null
    activatedAt: string | null
    removedAt: string | null
  }> = {},
) {
  const hostname = overrides.hostname ?? 'trade.alpha-lighting.com'
  return {
    id: overrides.id ?? DOMAIN_ID_PENDING,
    siteId: SITE_ID,
    hostname,
    isPrimary: overrides.isPrimary ?? false,
    status: overrides.status ?? 'PENDING_DNS',
    sslStatus: overrides.sslStatus === undefined ? 'PENDING' : overrides.sslStatus,
    failureReason: overrides.failureReason ?? null,
    verification: {
      txtRecordName: `_platform-verify.${hostname}`,
      txtRecordValue: 'platform-domain-verify=abcd1234ef567890',
      cnameTarget: 'edge.trade-platform.example',
    },
    ownershipVerifiedAt: overrides.ownershipVerifiedAt ?? null,
    activatedAt: overrides.activatedAt ?? null,
    removedAt: overrides.removedAt ?? null,
    createdAt: '2026-12-15T06:00:00.000Z',
    updatedAt: '2026-12-15T06:00:00.000Z',
    latestTxtCheck: null,
    latestCnameCheck: null,
  }
}

describe('DOMAIN-C8-UI-WIRE · 域名工作台接真实 C8 接口、KYB T0/T1 门禁与 OX14 解绑回执闭环', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({ tenantId: 'fixture-tenant', userId: 'fixture-owner' })
    fetchMock.mockReset().mockRejectedValue(new Error('Unexpected unmocked fetch request'))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(locale: EnabledAdminLocale) {
    activeLocale = locale
    await act(async () => {
      root.render(withIntl(locale, h(SiteDomainsWorkbench, { locale })))
    })
    await flushUi()
  }

  async function mountFullPage(locale: EnabledAdminLocale) {
    activeLocale = locale
    const page = await SiteDomainsPage()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(page.type).toBe(AppShell)
    expect(page.props.current).toBe('/site/domains')
    const shell = await AppShell(page.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    const main = host.querySelector<HTMLElement>('main#main')
    if (!main) throw new Error('Expected main#main landmark in /site/domains')
    return main
  }

  it('① 挂载与刷新后从真实 GET /api/site/domains 恢复持久化域名列表及检查日志，并同步读取 GET /api/merchant/kyb/status', async () => {
    let refreshRound = 0
    fetchMock.mockImplementation(async (input, init) => {
      const pathname = pathnameOf(input)
      const method = methodOf(input, init)
      expect(init?.cache).toBe('no-store')
      if (method === 'GET' && pathname === '/api/merchant/kyb/status') {
        return jsonResponse({ case: { status: 'APPROVED', reviewRound: 1, appealUsed: false, nextReviewAt: null } })
      }
      if (method === 'GET' && pathname === '/api/site/domains') {
        refreshRound += 1
        const domains =
          refreshRound === 1
            ? [
                makeDomainRecord({
                  id: DOMAIN_ID_PRIMARY,
                  hostname: 'www.alpha-lighting.com',
                  isPrimary: true,
                  status: 'ACTIVE',
                  sslStatus: 'ACTIVE',
                  activatedAt: '2026-12-14T10:00:00.000Z',
                }),
                makeDomainRecord({
                  id: DOMAIN_ID_PENDING,
                  hostname: 'trade.alpha-lighting.com',
                  isPrimary: false,
                  status: 'PENDING_DNS',
                  sslStatus: 'PENDING',
                }),
              ]
            : [
                makeDomainRecord({
                  id: DOMAIN_ID_PRIMARY,
                  hostname: 'www.alpha-lighting.com',
                  isPrimary: true,
                  status: 'ACTIVE',
                  sslStatus: 'ACTIVE',
                  activatedAt: '2026-12-14T10:00:00.000Z',
                }),
                makeDomainRecord({
                  id: DOMAIN_ID_PENDING,
                  hostname: 'trade.alpha-lighting.com',
                  isPrimary: false,
                  status: 'ACTIVE',
                  sslStatus: 'ACTIVE',
                  activatedAt: '2026-12-15T07:30:00.000Z',
                }),
              ]
        return jsonResponse({
          siteId: SITE_ID,
          domains,
          recentChecks: [
            {
              id: 'chk-1',
              domainId: DOMAIN_ID_PRIMARY,
              kind: 'CERTIFICATE',
              result: 'PASS',
              failureReason: null,
              observed: { certificateStatus: 'ACTIVE' },
              checkedAt: '2026-12-14T10:00:00.000Z',
            },
          ],
        })
      }
      throw new Error(`Unexpected request: ${method} ${pathname}`)
    })

    const main = await mountFullPage('zh-CN')

    expect(main.querySelector('[data-kyb-tier="T1"]')).not.toBeNull()
    const primaryRow = main.querySelector<HTMLElement>('[data-domain-row="www.alpha-lighting.com"]')
    const pendingRow = main.querySelector<HTMLElement>('[data-domain-row="trade.alpha-lighting.com"]')
    expect(primaryRow).not.toBeNull()
    expect(primaryRow?.getAttribute('data-domain-status')).toBe('ACTIVE')
    expect(primaryRow?.getAttribute('data-ssl-status')).toBe('ACTIVE')
    expect(primaryRow?.querySelector('[data-domain-primary="true"]')).not.toBeNull()

    expect(pendingRow).not.toBeNull()
    expect(pendingRow?.getAttribute('data-domain-status')).toBe('PENDING_DNS')
    expect(pendingRow?.getAttribute('data-ssl-status')).toBe('PENDING')
    expect(pendingRow?.textContent).toContain('_platform-verify.trade.alpha-lighting.com')
    expect(pendingRow?.textContent).toContain('edge.trade-platform.example')

    // 点击手动刷新按钮：再次请求真实 GET /api/site/domains 并同步远端最新状态
    const refreshBtn = main.querySelector<HTMLButtonElement>('[data-action="refresh-domains"]')
    expect(refreshBtn).not.toBeNull()
    await act(async () => refreshBtn?.click())
    await flushUi()

    expect(refreshRound).toBe(2)
    expect(main.querySelector('[data-domain-row="trade.alpha-lighting.com"]')?.getAttribute('data-domain-status')).toBe('ACTIVE')
  })

  it.each(['zh-CN', 'en'] as const)(
    '② KYB T0/T1 门禁（%s）：T0 时禁用绑定提交并展示双语 Tier 升级说明与 /settings 验证入口；达 T1 时允许 POST /api/site/domains',
    async (locale) => {
      let kybCase: { status: string } | null = { status: 'IN_REVIEW' }
      const postCalls: Array<Record<string, unknown>> = []

      fetchMock.mockImplementation(async (input, init) => {
        const pathname = pathnameOf(input)
        const method = methodOf(input, init)
        if (method === 'GET' && pathname === '/api/merchant/kyb/status') {
          return jsonResponse({ case: kybCase })
        }
        if (method === 'GET' && pathname === '/api/site/domains') {
          return jsonResponse({ siteId: SITE_ID, domains: [], recentChecks: [] })
        }
        if (method === 'POST' && pathname === '/api/site/domains') {
          const payload = parseJsonBody(init)
          postCalls.push(payload)
          return jsonResponse(
            {
              ok: true,
              created: true,
              domain: makeDomainRecord({
                id: DOMAIN_ID_CREATED,
                hostname: String(payload.hostname),
                isPrimary: Boolean(payload.isPrimary),
                status: 'PENDING_DNS',
                sslStatus: 'PENDING',
              }),
            },
            201,
          )
        }
        throw new Error(`Unexpected request: ${method} ${pathname}`)
      })

      // 阶段 A：商户尚处 T0（企业验证审核中 IN_REVIEW，未达 T1）
      await mountWorkbench(locale)

      const t0Banner = host.querySelector<HTMLElement>('[data-kyb-gate="t0"]')
      expect(host.querySelector('[data-kyb-tier="T0"]')).not.toBeNull()
      expect(t0Banner).not.toBeNull()
      expect(t0Banner?.textContent).toContain('T0')
      expect(t0Banner?.textContent).toContain('T1')

      const verifyLink = t0Banner?.querySelector<HTMLAnchorElement>('a[href="/settings"]')
      expect(verifyLink).not.toBeNull()
      expect(verifyLink?.className).toContain('min-h-11')

      const submitBtn = host.querySelector<HTMLButtonElement>('button[data-action="bind-domain"]')
      expect(submitBtn).not.toBeNull()
      expect(submitBtn?.disabled).toBe(true)

      // 即使尝试触发表单 submit，T0 门禁下也绝不向后端发 POST /api/site/domains
      const bindForm = submitBtn?.closest('form')
      await act(async () => {
        bindForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await flushUi()
      expect(postCalls).toHaveLength(0)

      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 阶段 B：企业验证通过升至 T1（APPROVED），刷新状态后解除门禁并允许绑定提交
      kybCase = { status: 'APPROVED' }
      const refreshBtn = host.querySelector<HTMLButtonElement>('[data-action="refresh-domains"]')
      await act(async () => refreshBtn?.click())
      await flushUi()

      expect(host.querySelector('[data-kyb-tier="T1"]')).not.toBeNull()
      expect(host.querySelector('[data-kyb-gate="t0"]')).toBeNull()
      expect(submitBtn?.disabled).toBe(false)

      const hostInput = host.querySelector<HTMLInputElement>('input[name="hostname"]')
      const identityCheckbox = host.querySelector<HTMLInputElement>('input[name="identityConfirmed"]')
      const primaryCheckbox = host.querySelector<HTMLInputElement>('input[name="isPrimary"]')
      expect(hostInput).not.toBeNull()
      expect(identityCheckbox).not.toBeNull()
      expect(primaryCheckbox).not.toBeNull()

      await act(async () => {
        if (hostInput) setInputValue(hostInput, 'https://Quote.Alpha-Lighting.COM/rfq')
        if (identityCheckbox) toggleCheckbox(identityCheckbox, true)
        if (primaryCheckbox) toggleCheckbox(primaryCheckbox, true)
      })
      await act(async () => {
        bindForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await flushUi()

      // 严格符合后端 z.strictObject({ hostname, isPrimary }) 白名单，不夹带未知字段
      expect(postCalls).toEqual([{ hostname: 'quote.alpha-lighting.com', isPrimary: true }])
      const createdRow = host.querySelector<HTMLElement>('[data-domain-row="quote.alpha-lighting.com"]')
      expect(createdRow).not.toBeNull()
      expect(createdRow?.getAttribute('data-domain-id')).toBe(DOMAIN_ID_CREATED)
      expect(createdRow?.getAttribute('data-domain-status')).toBe('PENDING_DNS')

      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    },
  )

  it('③ DNS 校验与状态矩阵：覆盖 PENDING_PROBE 诚实待探测、FAILED（DNS_RECORD_MISMATCH / CAA_RESTRICTED）告警、ACTIVE 主域 SSL 健康与 409 conflict 域名占用拦截', async () => {
    let verifyAttempt = 0
    const verifyBodies: string[] = []

    fetchMock.mockImplementation(async (input, init) => {
      const pathname = pathnameOf(input)
      const method = methodOf(input, init)
      if (method === 'GET' && pathname === '/api/merchant/kyb/status') {
        return jsonResponse({ case: { status: 'APPROVED' } })
      }
      if (method === 'GET' && pathname === '/api/site/domains') {
        return jsonResponse({
          siteId: SITE_ID,
          domains: [
            makeDomainRecord({
              id: DOMAIN_ID_PENDING,
              hostname: 'trade.alpha-lighting.com',
              isPrimary: true,
              status: 'PENDING_DNS',
              sslStatus: 'PENDING',
            }),
          ],
          recentChecks: [],
        })
      }
      if (method === 'POST' && pathname === '/api/site/domains') {
        // 模拟 409 conflict：该域名已被其他租户站点绑定占用
        return jsonResponse({ code: 'conflict', error: 'conflict' }, 409)
      }
      if (method === 'POST' && pathname === `/api/site/domains/${DOMAIN_ID_PENDING}/verify`) {
        verifyBodies.push(String(init?.body ?? ''))
        verifyAttempt += 1
        if (verifyAttempt === 1) {
          return jsonResponse({
            ok: true,
            probeExecuted: false,
            verificationState: 'PENDING_PROBE',
            staticRouteSynced: false,
            checksRecorded: [],
            domain: makeDomainRecord({
              id: DOMAIN_ID_PENDING,
              hostname: 'trade.alpha-lighting.com',
              isPrimary: true,
              status: 'PENDING_DNS',
              sslStatus: 'PENDING',
              activatedAt: null,
            }),
          })
        }
        if (verifyAttempt === 2) {
          return jsonResponse({
            ok: true,
            probeExecuted: true,
            verificationState: 'FAILED',
            staticRouteSynced: false,
            checksRecorded: [],
            domain: makeDomainRecord({
              id: DOMAIN_ID_PENDING,
              hostname: 'trade.alpha-lighting.com',
              isPrimary: true,
              status: 'FAILED',
              sslStatus: 'FAILED',
              failureReason: 'CAA_RESTRICTED',
            }),
          })
        }
        return jsonResponse({
          ok: true,
          probeExecuted: true,
          verificationState: 'ACTIVE',
          staticRouteSynced: true,
          checksRecorded: [],
          domain: makeDomainRecord({
            id: DOMAIN_ID_PENDING,
            hostname: 'trade.alpha-lighting.com',
            isPrimary: true,
            status: 'ACTIVE',
            sslStatus: 'ACTIVE',
            failureReason: null,
            activatedAt: '2026-12-15T08:15:00.000Z',
          }),
        })
      }
      throw new Error(`Unexpected request: ${method} ${pathname}`)
    })

    await mountWorkbench('zh-CN')

    const row = () => host.querySelector<HTMLElement>('[data-domain-row="trade.alpha-lighting.com"]')
    const verifyBtn = () => row()?.querySelector<HTMLButtonElement>('[data-action="verify-domain"]')

    // 第 1 次校验：未接实时探测器 -> PENDING_PROBE，绝不伪造 HTTPS 已生效
    await act(async () => verifyBtn()?.click())
    await flushUi()

    expect(verifyBodies[0]).toBe('{}')
    expect(row()?.getAttribute('data-verification-state')).toBe('PENDING_PROBE')
    expect(row()?.getAttribute('data-domain-status')).toBe('PENDING_DNS')
    expect(row()?.getAttribute('data-ssl-status')).toBe('PENDING')
    const politeNotice = host.querySelector<HTMLElement>('[data-verify-notice="PENDING_PROBE"]')
    expect(politeNotice).not.toBeNull()
    expect(politeNotice?.getAttribute('role')).toBe('status')

    // 第 2 次校验：探测返回 FAILED（CAA_RESTRICTED）-> 呈现 FAILED 状态与 role="alert" 原因告警
    await act(async () => verifyBtn()?.click())
    await flushUi()

    expect(row()?.getAttribute('data-domain-status')).toBe('FAILED')
    expect(row()?.getAttribute('data-verification-state')).toBe('FAILED')
    const failAlert = row()?.querySelector<HTMLElement>('[role="alert"]')
    expect(failAlert).not.toBeNull()
    expect(failAlert?.textContent).toContain('CAA')

    // 第 3 次校验：TXT + CNAME 探测通过 -> ACTIVE 主域健康与 SSL ACTIVE
    await act(async () => verifyBtn()?.click())
    await flushUi()

    expect(row()?.getAttribute('data-domain-status')).toBe('ACTIVE')
    expect(row()?.getAttribute('data-verification-state')).toBe('ACTIVE')
    expect(row()?.getAttribute('data-ssl-status')).toBe('ACTIVE')
    expect(row()?.querySelector('[data-domain-primary="true"]')).not.toBeNull()

    // 提交已被其他站点占用的域名 -> 409 conflict role="alert"，且列表不插入脏记录
    const hostInput = host.querySelector<HTMLInputElement>('input[name="hostname"]')
    const identityCheckbox = host.querySelector<HTMLInputElement>('input[name="identityConfirmed"]')
    const bindForm = host.querySelector<HTMLButtonElement>('button[data-action="bind-domain"]')?.closest('form')
    await act(async () => {
      if (hostInput) setInputValue(hostInput, 'occupied.competitor.com')
      if (identityCheckbox) toggleCheckbox(identityCheckbox, true)
    })
    await act(async () => {
      bindForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    const conflictAlert = host.querySelector<HTMLElement>('[role="alert"][data-error-code="conflict"]')
    expect(conflictAlert).not.toBeNull()
    expect(host.querySelector('[data-domain-row="occupied.competitor.com"]')).toBeNull()
  })

  it.each(['zh-CN', 'en'] as const)(
    '④ OX14 解绑二次确认与 detached 回执态（%s）：输入不匹配时拦截 DELETE 请求，完整匹配后携带 confirmHostname 解绑并呈现 detached 回执',
    async (locale) => {
      const deleteCalls: Array<{ pathname: string; body: Record<string, unknown> }> = []

      fetchMock.mockImplementation(async (input, init) => {
        const pathname = pathnameOf(input)
        const method = methodOf(input, init)
        if (method === 'GET' && pathname === '/api/merchant/kyb/status') {
          return jsonResponse({ case: { status: 'APPROVED' } })
        }
        if (method === 'GET' && pathname === '/api/site/domains') {
          return jsonResponse({
            siteId: SITE_ID,
            domains: [
              makeDomainRecord({
                id: DOMAIN_ID_PENDING,
                hostname: 'trade.alpha-lighting.com',
                isPrimary: false,
                status: 'ACTIVE',
                sslStatus: 'ACTIVE',
              }),
            ],
            recentChecks: [],
          })
        }
        if (method === 'DELETE' && pathname === `/api/site/domains/${DOMAIN_ID_PENDING}`) {
          const body = parseJsonBody(init)
          deleteCalls.push({ pathname, body })
          return jsonResponse({
            ok: true,
            staticRouteRemoved: true,
            domain: makeDomainRecord({
              id: DOMAIN_ID_PENDING,
              hostname: 'trade.alpha-lighting.com',
              status: 'REMOVED',
              removedAt: '2026-12-15T09:45:00.000Z',
            }),
          })
        }
        throw new Error(`Unexpected request: ${method} ${pathname}`)
      })

      await mountWorkbench(locale)

      const unbindTrigger = host.querySelector<HTMLButtonElement>('[data-domain-row="trade.alpha-lighting.com"] [data-action="open-unbind"]')
      expect(unbindTrigger).not.toBeNull()
      await act(async () => unbindTrigger?.click())
      await flushUi()

      const dialog = host.querySelector<HTMLDialogElement>('dialog[data-unbind-dialog]')
      expect(dialog).not.toBeNull()
      expect(dialog?.open).toBe(true)
      // 遵循 mwg: dialog，原生 <dialog> 不挂载冗余 role="dialog" 或 aria-modal
      expect(dialog?.getAttribute('role')).toBeNull()
      expect(dialog?.getAttribute('aria-modal')).toBeNull()

      const confirmInput = dialog?.querySelector<HTMLInputElement>('input[name="confirmHostname"]')
      const dialogForm = dialog?.querySelector('form')
      expect(confirmInput).not.toBeNull()
      expect(confirmInput?.className).toContain('min-h-11')

      // 1) 输入错误主机名提交 -> 严禁发出 DELETE 请求，并设置 aria-invalid="true" + role="alert"
      await act(async () => {
        if (confirmInput) setInputValue(confirmInput, 'wrong.alpha-lighting.com')
      })
      await act(async () => {
        dialogForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await flushUi()

      expect(deleteCalls).toHaveLength(0)
      expect(confirmInput?.getAttribute('aria-invalid')).toBe('true')
      expect(dialog?.querySelector('[role="alert"]')).not.toBeNull()

      // 2) 输入完整匹配域名后提交 -> 发送 DELETE /api/site/domains/[domainId]（携带 confirmHostname）
      await act(async () => {
        if (confirmInput) setInputValue(confirmInput, 'trade.alpha-lighting.com')
      })
      await act(async () => {
        dialogForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await flushUi()

      expect(deleteCalls).toEqual([
        {
          pathname: `/api/site/domains/${DOMAIN_ID_PENDING}`,
          body: { confirmHostname: 'trade.alpha-lighting.com' },
        },
      ])

      // 列表移除已解绑项，并进入清晰 detached 解绑回执态
      expect(host.querySelector('[data-domain-row="trade.alpha-lighting.com"]')).toBeNull()
      const receipt = host.querySelector<HTMLElement>('[data-domain-unbind-receipt="detached"]')
      expect(receipt).not.toBeNull()
      expect(receipt?.getAttribute('role')).toBe('status')
      expect(receipt?.textContent).toContain('trade.alpha-lighting.com')

      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    },
  )

  it('⑤ Tokens v2 零硬编码色值、全控件 min-h-11（>=44px）、双语消息对称、loading/error 边界与 401/500 诚实告警及重试闭环', async () => {
    // 5-a: 静态源码与双语 JSON / 路由边界守卫
    for (const reqFile of ['page.tsx', 'domains-workbench.tsx', 'domain-rules.ts', 'loading.tsx', 'error.tsx', 'messages.zh-CN.json', 'messages.en.json']) {
      expect(existsSync(join(DOMAINS_DIR, reqFile)), `缺少 ${reqFile}`).toBe(true)
    }

    const dirEntries = readdirSync(DOMAINS_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of dirEntries) {
      const content = readFileSync(join(DOMAINS_DIR, fileName), 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.tsx') || fileName.endsWith('.ts')) {
        expect(content, `${fileName} 禁止硬编码 rgb/hsl 或非语义色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\b(?:bg-black|text-white|slate-\d+|gray-\d+|red-\d+|amber-\d+|emerald-\d+|blue-\d+|indigo-\d+)\b/,
        )
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(DOMAINS_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(DOMAINS_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 英文不得混入中文`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    // 校验 loading.tsx 与 error.tsx 行为与防泄密
    const loadingMod = await loadDomainModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadDomainModule<{
      default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }>
    }>('error.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const resetSpy = vi.fn()
    const secretErr = Object.assign(new Error('postgres://secret_user:top_secret_pw@127.0.0.1:5432/prod'), { digest: 'DOM_ERR_08' })
    await act(async () => {
      root.render(withIntl('en', h(errorMod.default, { error: secretErr, reset: resetSpy })))
    })
    expect(host.querySelector('[data-route-state="error"] [role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('top_secret_pw')
    const routeRetryBtn = host.querySelector<HTMLButtonElement>('[data-route-action="retry"]')
    expect(routeRetryBtn?.className).toContain('min-h-11')
    await act(async () => routeRetryBtn?.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)

    // 5-b: 401 -> 500 -> 200 错误诚实告警与点击重试恢复 + 全控件 >=44px（min-h-11）核验
    let loadAttempt = 0
    fetchMock.mockImplementation(async (input, init) => {
      const pathname = pathnameOf(input)
      const method = methodOf(input, init)
      if (method === 'GET' && pathname === '/api/site/domains') {
        loadAttempt += 1
        if (loadAttempt === 1) return jsonResponse({ code: 'unauthenticated', error: 'unauthenticated' }, 401)
        if (loadAttempt === 2) return jsonResponse({ code: 'external_unavailable', error: 'external_unavailable' }, 500)
        return jsonResponse({
          siteId: SITE_ID,
          domains: [makeDomainRecord({ id: DOMAIN_ID_PENDING, hostname: 'www.recovered-factory.com', status: 'PENDING_DNS' })],
          recentChecks: [],
        })
      }
      if (method === 'GET' && pathname === '/api/merchant/kyb/status') {
        return jsonResponse({ case: { status: 'APPROVED' } })
      }
      throw new Error(`Unexpected request: ${method} ${pathname}`)
    })

    await mountWorkbench('en')
    const alert401 = host.querySelector<HTMLElement>('[role="alert"][data-error-code="unauthenticated"]')
    expect(alert401).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn1 = host.querySelector<HTMLButtonElement>('[data-action="retry-load"]')
    expect(retryBtn1).not.toBeNull()
    expect(retryBtn1?.className).toContain('min-h-11')
    await act(async () => retryBtn1?.click())
    await flushUi()

    const alert500 = host.querySelector<HTMLElement>('[role="alert"][data-error-code="external_unavailable"]')
    expect(alert500).not.toBeNull()

    const retryBtn2 = host.querySelector<HTMLButtonElement>('[data-action="retry-load"]')
    await act(async () => retryBtn2?.click())
    await flushUi()

    expect(host.querySelector('[role="alert"][data-error-code]')).toBeNull()
    expect(host.querySelector('[data-domain-row="www.recovered-factory.com"]')).not.toBeNull()

    // 打开解绑弹窗一并核验页面与弹窗内全部按钮与文本输入框均为 min-h-11（>=44px）
    const openUnbind = host.querySelector<HTMLButtonElement>('[data-action="open-unbind"]')
    await act(async () => openUnbind?.click())
    await flushUi()

    const allButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
    expect(allButtons.length).toBeGreaterThanOrEqual(5)
    for (const btn of allButtons) {
      expect(btn.className, `按钮 "${btn.textContent?.trim()}" 必须包含 min-h-11`).toContain('min-h-11')
    }
    const allTextInputs = Array.from(host.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"]):not([type="radio"])'))
    expect(allTextInputs.length).toBeGreaterThanOrEqual(2)
    for (const inp of allTextInputs) {
      expect(inp.className, `输入框 "${inp.name}" 必须包含 min-h-11`).toContain('min-h-11')
    }
  })
})
