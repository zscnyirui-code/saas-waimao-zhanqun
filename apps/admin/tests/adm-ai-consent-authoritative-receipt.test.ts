// @vitest-environment happy-dom
// ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT 独立事前锁测（J2-03 TDD 先行 · P1）：
// 1. 权威签署确认：仅当 POST /api/merchant/consents/ai-processing 返回 HTTP 2xx 且 JSON 含匹配当前版本（v1.3）、非空服务端回执编号（原始 36 位 UUID 自动脱敏）及有效可解析签署时间时，才更新为 SIGNED 并展示服务端确认回执；
// 2. 未确认签署拦截：网络异常、HTTP 4xx/5xx（含 404）、非 JSON/损坏 JSON、缺失版本或版本不匹配、缺失/空白回执编号、缺失或非法签署时间时，一律保留原状态并显示 role="alert" 未确认提示，严禁客户端伪造回执编号或当前时间，严禁显示为已生效；
// 3. 权威撤回确认：仅当 POST /api/merchant/consents/ai-processing/withdraw 返回 HTTP 2xx 且 JSON 显式包含 status === 'REVOKED' 与有效可解析撤回时间时，才切换为 REVOKED 并展示服务端撤回时间；
// 4. 未确认撤回拦截：网络异常、HTTP 4xx/5xx（含 404）、非 JSON/损坏 JSON、缺失 REVOKED 状态或缺失/非法撤回时间时，一律保留原 SIGNED 状态与原回执，显示 role="alert" 未确认提示，严禁伪造撤回时间或误标已撤回；
// 5. 既有防线保持：初始远端快照缺失权威回执时不伪造默认回执，完整保留 B-010 草案禁签水印、所有者角色与 StepUp 二次验证、非所有者只读视图、原始 UUID 脱敏与成员确认面板（zh-CN / en 双语验收）。

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@/components/ui/toast-viewport'

const HERE = dirname(fileURLToPath(import.meta.url))
const CONSENT_DIR = resolve(HERE, '../src/app/settings/ai/consent')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CLIENT_CLOCK_ISO = '2026-12-16T08:45:00.000Z'
const CLIENT_DATE_RE = /2026[-/]12[-/]16|12\/16\/2026/

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_RECEIPT_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

type Locale = 'zh-CN' | 'en'

interface AiConsentModelModule {
  AI_CONSENT_CURRENT_VERSION: string
  buildDefaultAiConsentSnapshot: (overrides?: Record<string, unknown>) => Record<string, unknown>
  normalizeRemoteAiConsentSnapshot: (raw: unknown, fallback?: Record<string, unknown>) => Record<string, unknown>
}

interface WorkbenchProps {
  readonly locale: Locale
  readonly initialSnapshot?: unknown
  readonly autoFetch?: boolean
}

async function loadConsentModule<T>(fileName: string): Promise<T> {
  const abs = resolve(CONSENT_DIR, fileName)
  return (await import(/* @vite-ignore */ abs)) as T
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function dispatchReaderScrollToBottom(viewport: HTMLElement): void {
  Object.defineProperty(viewport, 'scrollTop', { value: 660, configurable: true })
  Object.defineProperty(viewport, 'clientHeight', { value: 260, configurable: true })
  Object.defineProperty(viewport, 'scrollHeight', { value: 900, configurable: true })
  viewport.dispatchEvent(new Event('scroll', { bubbles: true }))
}

describe('ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT · 签署或撤回 AI 处理同意书仅展示服务端权威确认结果', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(CLIENT_CLOCK_ISO))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
  })

  afterEach(async () => {
    if (root) {
      const currentRoot = root
      root = null
      await act(async () => currentRoot.unmount())
    }
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  async function mountIsolated(locale: Locale, node: ReactNode) {
    if (root) {
      const prevRoot = root
      root = null
      await act(async () => prevRoot.unmount())
    }
    host.innerHTML = ''
    root = createRoot(host)
    const activeRoot = root
    const toastProps = { locale, children: node }
    const intlProps = { locale, messages: MESSAGES[locale], timeZone: 'Asia/Shanghai', children: h(ToastProvider, toastProps) }
    await act(async () => activeRoot.render(h(NextIntlClientProvider, intlProps)))
  }

  async function unlockAndSubmitSignWithTotp(totpCode = '654321'): Promise<void> {
    const viewport = host.querySelector<HTMLElement>('[data-consent-reader="viewport"]')
    expect(viewport).not.toBeNull()
    await act(async () => {
      if (viewport) dispatchReaderScrollToBottom(viewport)
    })

    const ackCheckbox = host.querySelector<HTMLInputElement>('input[data-field="consent-acknowledge"]')
    expect(ackCheckbox).not.toBeNull()
    if (!ackCheckbox?.checked) {
      await act(async () => ackCheckbox?.click())
    }

    const signBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-sign-stepup"]')
    expect(signBtn).not.toBeNull()
    expect(signBtn?.disabled).toBe(false)
    await act(async () => signBtn?.click())

    const stepUpDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(stepUpDlg).not.toBeNull()
    const totpInput = stepUpDlg?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const stepUpForm = stepUpDlg?.querySelector<HTMLFormElement>('form')
    expect(totpInput).not.toBeNull()

    await act(async () => {
      if (totpInput) setInputValue(totpInput, totpCode)
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
  }

  it('1. 权威签署成功（zh-CN & en）：仅当 HTTP 2xx 且 JSON 含当前版本、非空服务端回执编号与有效签署时间时更新为 SIGNED 并脱敏展示服务端回执', async () => {
    const model = await loadConsentModule<AiConsentModelModule>('ai-consent-model.ts')
    const { AiConsentWorkbench } = await loadConsentModule<{ AiConsentWorkbench: ComponentType<WorkbenchProps> }>('ai-consent-workbench.tsx')

    for (const locale of ['zh-CN', 'en'] as const) {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            receipt: {
              receiptCode: `SRV-${RAW_RECEIPT_UUID}`,
              version: 'v1.3',
              signedAt: '2026-12-15T10:15:00.000Z',
              tenantTimeZone: 'Asia/Shanghai',
              signerDisplayName: `Authorized Signer ${RAW_USER_UUID}`,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      vi.stubGlobal('fetch', fetchMock)

      const initialSnap = model.buildDefaultAiConsentSnapshot({
        legalTemplateFinalized: true,
        status: 'UPGRADE_REQUIRED',
        isOwner: true,
      })

      await mountIsolated(locale, h(AiConsentWorkbench, { locale, initialSnapshot: initialSnap, autoFetch: false }))
      await unlockAndSubmitSignWithTotp('654321')

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(host.querySelector('[data-consent-status="SIGNED"]')).not.toBeNull()

      const receiptCard = host.querySelector<HTMLElement>('[data-consent-receipt="signed"]')
      expect(receiptCard).not.toBeNull()
      expect(receiptCard?.textContent).toContain('v1.3')
      expect(receiptCard?.textContent).toContain('SRV-RCP-')
      expect(receiptCard?.textContent).toContain('18:15')
      expect(receiptCard?.textContent).toContain('Asia/Shanghai')
      expect(receiptCard?.textContent).not.toMatch(CLIENT_DATE_RE)
      expect(host.textContent ?? '').not.toMatch(UUID_RE)
      expect(host.innerHTML).not.toMatch(UUID_RE)

      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })

  it('2. 未确认签署拒绝矩阵（zh-CN & en）：网络抛错、404/5xx、非 JSON、缺失版本/版本不符、缺失回执号或非法签署时间时保留原状态并告警，绝不伪造客户端回执', async () => {
    const model = await loadConsentModule<AiConsentModelModule>('ai-consent-model.ts')
    const { AiConsentWorkbench } = await loadConsentModule<{ AiConsentWorkbench: ComponentType<WorkbenchProps> }>('ai-consent-workbench.tsx')

    const rejectionScenarios: readonly { label: string; mockFetch: () => ReturnType<typeof vi.fn> }[] = [
      {
        label: 'network-error',
        mockFetch: () => vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')),
      },
      {
        label: 'http-404-unmounted-endpoint',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(JSON.stringify({ error: 'Not Found' }), {
              status: 404,
              headers: { 'content-type': 'application/json' },
            }),
          ),
      },
      {
        label: 'http-503-unavailable',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(JSON.stringify({ error: 'Service Unavailable' }), {
              status: 503,
              headers: { 'content-type': 'application/json' },
            }),
          ),
      },
      {
        label: 'http-200-html-non-json',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response('<!doctype html><html><body>Gateway Fallback</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            }),
          ),
      },
      {
        label: 'http-200-malformed-json',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response('{"receipt":', {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          ),
      },
      {
        label: 'http-200-missing-version',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                receipt: {
                  receiptCode: 'SRV-RCP-9001',
                  signedAt: '2026-12-15T10:15:00.000Z',
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          ),
      },
      {
        label: 'http-200-version-mismatch',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                receipt: {
                  receiptCode: 'SRV-RCP-9002',
                  version: 'v1.2',
                  signedAt: '2026-12-15T10:15:00.000Z',
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          ),
      },
      {
        label: 'http-200-empty-receipt-code',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                receipt: {
                  receiptCode: '   ',
                  version: 'v1.3',
                  signedAt: '2026-12-15T10:15:00.000Z',
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          ),
      },
      {
        label: 'http-200-invalid-signed-timestamp',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                receipt: {
                  receiptCode: 'SRV-RCP-9003',
                  version: 'v1.3',
                  signedAt: 'not-a-valid-iso-timestamp',
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          ),
      },
      {
        label: 'http-200-impossible-calendar-timestamp',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                receipt: {
                  receiptCode: 'SRV-RCP-9004',
                  version: 'v1.3',
                  signedAt: '2026-02-30T10:15:00.000Z',
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          ),
      },
    ]

    for (const locale of ['zh-CN', 'en'] as const) {
      for (const scenario of rejectionScenarios) {
        const fetchMock = scenario.mockFetch()
        vi.stubGlobal('fetch', fetchMock)

        const initialSnap = model.buildDefaultAiConsentSnapshot({
          legalTemplateFinalized: true,
          status: 'UPGRADE_REQUIRED',
          isOwner: true,
        })

        await mountIsolated(locale, h(AiConsentWorkbench, { locale, initialSnapshot: initialSnap, autoFetch: false }))
        await unlockAndSubmitSignWithTotp('654321')

        expect(fetchMock, `${locale}:${scenario.label} 应发起一次请求`).toHaveBeenCalledTimes(1)
        expect(host.querySelector('[data-consent-status="UPGRADE_REQUIRED"]'), `${locale}:${scenario.label} 必须保留原状态`).not.toBeNull()
        expect(host.querySelector('[data-consent-status="SIGNED"]'), `${locale}:${scenario.label} 严禁误标为 SIGNED`).toBeNull()
        expect(host.querySelector('[data-consent-receipt="signed"]'), `${locale}:${scenario.label} 严禁渲染签署回执`).toBeNull()

        const alerts = Array.from(host.querySelectorAll<HTMLElement>('[role="alert"]'))
        expect(alerts.length, `${locale}:${scenario.label} 必须显示未确认告警`).toBeGreaterThan(0)
        expect(alerts.some((el) => (el.textContent ?? '').trim().length > 0)).toBe(true)

        const fullText = host.textContent ?? ''
        expect(fullText, `${locale}:${scenario.label} 严禁伪造 RCP- 客户端回执号`).not.toContain('RCP-')
        expect(fullText, `${locale}:${scenario.label} 严禁使用客户端当前日期伪造签署时间`).not.toMatch(CLIENT_DATE_RE)

        const memberConfirmBtns = Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-action="confirm-member-v13"]'))
        for (const btn of memberConfirmBtns) {
          expect(btn.disabled, `${locale}:${scenario.label} 未生效时成员确认按钮必须保持禁用`).toBe(true)
        }

        if (locale === 'en') {
          expect(fullText, `en:${scenario.label} 禁止残留中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
        }
      }
    }
  })

  it('3. 权威撤回成功（zh-CN & en）：仅当 HTTP 2xx 且 JSON 显式返回 REVOKED 状态与有效撤回时间时切换为 REVOKED 并展示服务端撤回时间', async () => {
    const model = await loadConsentModule<AiConsentModelModule>('ai-consent-model.ts')
    const { AiConsentWorkbench } = await loadConsentModule<{ AiConsentWorkbench: ComponentType<WorkbenchProps> }>('ai-consent-workbench.tsx')

    for (const locale of ['zh-CN', 'en'] as const) {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'REVOKED',
            withdrawnAt: '2026-12-15T11:20:00.000Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      vi.stubGlobal('fetch', fetchMock)

      const signedSnap = model.buildDefaultAiConsentSnapshot({
        legalTemplateFinalized: true,
        status: 'SIGNED',
        isOwner: true,
        receipt: {
          receiptCode: 'RCP-AUTH-20261215',
          version: 'v1.3',
          signedAt: '2026-12-15T09:00:00.000Z',
          formattedSignedAt: '2026-12-15 17:00 UTC+8',
          tenantTimeZone: 'Asia/Shanghai',
          signerDisplayName: 'Workspace Owner',
        },
      })

      await mountIsolated(locale, h(AiConsentWorkbench, { locale, initialSnapshot: signedSnap, autoFetch: false }))
      expect(host.querySelector('[data-consent-receipt="signed"]')).not.toBeNull()

      const withdrawBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-withdraw-dialog"]')
      expect(withdrawBtn).not.toBeNull()
      await act(async () => withdrawBtn?.click())

      const confirmDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
      const confirmBtn = confirmDlg?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')
      expect(confirmBtn).not.toBeNull()
      await act(async () => confirmBtn?.click())

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(host.querySelector('[data-consent-status="REVOKED"]')).not.toBeNull()
      expect(host.querySelector('[data-consent-receipt="signed"]')).toBeNull()

      const revokedBanner = host.querySelector<HTMLElement>('[data-consent-revoked="true"]')
      expect(revokedBanner).not.toBeNull()
      expect(revokedBanner?.textContent).toContain('19:20')
      expect(revokedBanner?.textContent).not.toMatch(CLIENT_DATE_RE)

      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })

  it('4. 未确认撤回拒绝矩阵（zh-CN & en）：网络抛错、404/5xx、非 JSON、缺失 REVOKED 状态或非法撤回时间时保留 SIGNED 与原回执并告警', async () => {
    const model = await loadConsentModule<AiConsentModelModule>('ai-consent-model.ts')
    const { AiConsentWorkbench } = await loadConsentModule<{ AiConsentWorkbench: ComponentType<WorkbenchProps> }>('ai-consent-workbench.tsx')

    const withdrawRejectionScenarios: readonly { label: string; mockFetch: () => ReturnType<typeof vi.fn> }[] = [
      {
        label: 'network-error',
        mockFetch: () => vi.fn().mockRejectedValueOnce(new TypeError('Network unreachable')),
      },
      {
        label: 'http-404-unmounted-endpoint',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(JSON.stringify({ error: 'Not Found' }), {
              status: 404,
              headers: { 'content-type': 'application/json' },
            }),
          ),
      },
      {
        label: 'http-500-server-failure',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(JSON.stringify({ error: 'Internal Error' }), {
              status: 500,
              headers: { 'content-type': 'application/json' },
            }),
          ),
      },
      {
        label: 'http-200-html-non-json',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response('<html><body>Upstream HTML</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html' },
            }),
          ),
      },
      {
        label: 'http-200-malformed-json',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response('not-valid-json', {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          ),
      },
      {
        label: 'http-200-missing-revoked-status',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                status: 'PENDING',
                withdrawnAt: '2026-12-15T11:20:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          ),
      },
      {
        label: 'http-200-missing-withdrawn-timestamp',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                status: 'REVOKED',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          ),
      },
      {
        label: 'http-200-invalid-withdrawn-timestamp',
        mockFetch: () =>
          vi.fn().mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                status: 'REVOKED',
                withdrawnAt: 'invalid-timestamp',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          ),
      },
    ]

    for (const locale of ['zh-CN', 'en'] as const) {
      for (const scenario of withdrawRejectionScenarios) {
        const fetchMock = scenario.mockFetch()
        vi.stubGlobal('fetch', fetchMock)

        const signedSnap = model.buildDefaultAiConsentSnapshot({
          legalTemplateFinalized: true,
          status: 'SIGNED',
          isOwner: true,
          receipt: {
            receiptCode: 'RCP-AUTH-20261215',
            version: 'v1.3',
            signedAt: '2026-12-15T09:00:00.000Z',
            formattedSignedAt: '2026-12-15 17:00 UTC+8',
            tenantTimeZone: 'Asia/Shanghai',
            signerDisplayName: 'Workspace Owner',
          },
        })

        await mountIsolated(locale, h(AiConsentWorkbench, { locale, initialSnapshot: signedSnap, autoFetch: false }))

        const withdrawBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-withdraw-dialog"]')
        expect(withdrawBtn).not.toBeNull()
        await act(async () => withdrawBtn?.click())

        const confirmDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
        const confirmBtn = confirmDlg?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')
        expect(confirmBtn).not.toBeNull()
        await act(async () => confirmBtn?.click())

        expect(fetchMock, `${locale}:${scenario.label} 应发起一次撤回请求`).toHaveBeenCalledTimes(1)
        expect(host.querySelector('[data-consent-status="SIGNED"]'), `${locale}:${scenario.label} 必须保留 SIGNED 状态`).not.toBeNull()
        expect(host.querySelector('[data-consent-status="REVOKED"]'), `${locale}:${scenario.label} 严禁切换为 REVOKED`).toBeNull()
        expect(host.querySelector('[data-consent-revoked="true"]'), `${locale}:${scenario.label} 严禁展示撤回生效横幅`).toBeNull()

        const receiptCard = host.querySelector<HTMLElement>('[data-consent-receipt="signed"]')
        expect(receiptCard, `${locale}:${scenario.label} 必须完整保留原签署回执`).not.toBeNull()
        expect(receiptCard?.textContent).toContain('RCP-AUTH-20261215')
        expect(receiptCard?.textContent).toContain('2026-12-15 17:00 UTC+8')

        const alertsDuringDialog = Array.from(host.querySelectorAll<HTMLElement>('[role="alert"]'))
        expect(alertsDuringDialog.length, `${locale}:${scenario.label} 必须呈现未确认告警`).toBeGreaterThan(0)

        const openDlgAfterFailure = host.querySelector<HTMLDialogElement>('dialog[open]')
        if (openDlgAfterFailure) {
          const cancelBtn = openDlgAfterFailure.querySelector<HTMLButtonElement>('button[data-action="cancel"]')
          await act(async () => cancelBtn?.click())
        }

        const alertsAfterDismiss = Array.from(host.querySelectorAll<HTMLElement>('[role="alert"]'))
        expect(alertsAfterDismiss.length, `${locale}:${scenario.label} 关闭确认弹窗后主卡片仍须显示未确认提示`).toBeGreaterThan(0)

        const fullText = host.textContent ?? ''
        expect(fullText, `${locale}:${scenario.label} 严禁伪造客户端撤回时间`).not.toMatch(CLIENT_DATE_RE)

        if (locale === 'en') {
          expect(fullText, `en:${scenario.label} 禁止残留中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
        }
      }
    }
  })

  it('5. 远端快照归一化防伪造 + B-010 草案禁签、角色与 StepUp 门禁、成员视图与 UUID 脱敏保持完好', async () => {
    const model = await loadConsentModule<AiConsentModelModule>('ai-consent-model.ts')
    const { AiConsentWorkbench } = await loadConsentModule<{ AiConsentWorkbench: ComponentType<WorkbenchProps> }>('ai-consent-workbench.tsx')

    // 远端载荷若声明 SIGNED 但缺失回执编号或有效时间，不得伪造默认 RCP-20261215-V13 回执或切换为 SIGNED
    const unconfirmedSignedNorm = model.normalizeRemoteAiConsentSnapshot({
      status: 'SIGNED',
      legalTemplateFinalized: true,
      receipt: { version: 'v1.3' },
    })
    expect(unconfirmedSignedNorm.status).toBe('UPGRADE_REQUIRED')
    expect(unconfirmedSignedNorm.receipt).toBeNull()

    // 远端载荷若声明 REVOKED 但缺失有效撤回时间，不得切换为 REVOKED
    const unconfirmedRevokedNorm = model.normalizeRemoteAiConsentSnapshot({
      status: 'REVOKED',
      legalTemplateFinalized: true,
      withdrawnAt: '',
    })
    expect(unconfirmedRevokedNorm.status).toBe('UPGRADE_REQUIRED')

    // B-010 草案未定稿硬门禁保持不变
    const draftFetchMock = vi.fn()
    vi.stubGlobal('fetch', draftFetchMock)
    const draftSnap = model.buildDefaultAiConsentSnapshot({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
      legalTemplateFinalized: false,
      isOwner: true,
    })
    await mountIsolated('zh-CN', h(AiConsentWorkbench, { locale: 'zh-CN', initialSnapshot: draftSnap, autoFetch: false }))
    expect(host.querySelector('[data-watermark="b010-draft"]')).not.toBeNull()
    expect(host.querySelector('[data-b010-banner="unfinalized"]')).not.toBeNull()

    const viewport = host.querySelector<HTMLElement>('[data-consent-reader="viewport"]')
    const ackCheckbox = host.querySelector<HTMLInputElement>('input[data-field="consent-acknowledge"]')
    const signBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-sign-stepup"]')
    await act(async () => {
      if (viewport) dispatchReaderScrollToBottom(viewport)
      ackCheckbox?.click()
    })
    expect(signBtn?.disabled).toBe(true)
    expect(draftFetchMock).not.toHaveBeenCalled()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)

    // 非所有者成员只读视图与成员进度区块保持完好（en 零中文）
    const memberSnap = model.buildDefaultAiConsentSnapshot({
      legalTemplateFinalized: true,
      isOwner: false,
      status: 'UPGRADE_REQUIRED',
    })
    await mountIsolated('en', h(AiConsentWorkbench, { locale: 'en', initialSnapshot: memberSnap, autoFetch: false }))
    expect(host.querySelector('[data-readonly-member="true"]')).not.toBeNull()
    expect(host.querySelector('[data-section="member-progress"]')).not.toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button[data-action="open-sign-stepup"]')?.disabled).toBe(true)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })
})
