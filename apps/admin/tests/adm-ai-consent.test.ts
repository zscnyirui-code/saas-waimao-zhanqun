// @vitest-environment happy-dom
// ADM-AI-CONSENT 独立验收锁测（J2-03 TDD 先行 · UI-DK-23b / UI-DX-05）：
// 1. 路由边界与 RSC 架构：/settings/ai/consent 独占路径（page.tsx requireSession + AppShell + LocalDemoNotice、loading.tsx、'use client' error.tsx、无 'use client' 纯领域模型）；
// 2. Tokens v2、触控尺寸与双语对称：零硬编码 hex/rgb/hsl 色值、交互控件 min-h-11（>=44px）、zh-CN/en 100% 键集对称且英文零中文残留、零原始 36 位 UUID 泄漏；
// 3. 滚动到底阅读门禁：未滚动到底前（含中途滚动与提前勾选确认框），签署按钮严格 disabled；
// 4. B-010 未定稿硬门禁（强制锁测）：legalTemplateFinalized === false（默认诚实态）时渲染「DRAFT / 草案（待法务定稿）」水印徽标，即便滚动到底并勾选确认框，签署提交依然严格 disabled 且零 POST 请求；
// 5. 正式签署 + OX01 StepUpDialog 二次验证与时间戳回执：legalTemplateFinalized === true 且滚动到底并勾选后，经 6 位 TOTP 验证触发 POST /api/merchant/consents/ai-processing 并展示租户时区时间戳回执；
// 6. v1.2 -> v1.3 差异摘要与成员逐一确认进度条（Progress 原语 + 非所有者只读门禁）；
// 7. 撤回同意原生 <dialog> 确认流与停用 AI 能力影响矩阵（境内模型端点 / AI 草稿生成 / 智能回复建议暂停，人工站点与询盘收发不受影响）。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@/components/ui/toast-viewport'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const CONSENT_DIR = resolve(ADMIN_SRC, 'app/settings/ai/consent')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_RECEIPT_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const RAW_MEMBER_UUID = '99999999-aaaa-4bbb-8ccc-dddddddddddd'

type Locale = 'zh-CN' | 'en'

interface RouteErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

interface AiConsentModelModule {
  AI_CONSENT_CURRENT_VERSION: string
  AI_CONSENT_PREVIOUS_VERSION: string
  redactRawUuid: (value: string, fallbackPrefix?: string) => string
  isScrolledToConsentBottom: (metrics: { scrollTop: number; clientHeight: number; scrollHeight: number }, tolerancePx?: number) => boolean
  computeConsentScrollPercent: (metrics: { scrollTop: number; clientHeight: number; scrollHeight: number }) => number
  canSignAiConsent: (input: {
    legalTemplateFinalized: boolean
    scrolledToBottom: boolean
    acknowledged: boolean
    isOwner: boolean
    status: 'UNSIGNED' | 'UPGRADE_REQUIRED' | 'SIGNED' | 'REVOKED'
    submitting?: boolean
  }) => boolean
  summarizeMemberConfirmations: (
    members: readonly {
      code: string
      displayName: string
      role: 'OWNER' | 'ADMIN' | 'MEMBER'
      confirmationState: 'CONFIRMED_V13' | 'OUTDATED_V12' | 'PENDING'
      confirmedVersion: string | null
      confirmedAt: string | null
    }[],
  ) => {
    confirmedCount: number
    totalCount: number
    percent: number
    isComplete: boolean
  }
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

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenStrings(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenStrings(v, key))
    }
  }
  return out
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function dispatchReaderScroll(viewport: HTMLElement, metrics: { scrollTop: number; clientHeight: number; scrollHeight: number }): void {
  Object.defineProperty(viewport, 'scrollTop', { value: metrics.scrollTop, configurable: true })
  Object.defineProperty(viewport, 'clientHeight', { value: metrics.clientHeight, configurable: true })
  Object.defineProperty(viewport, 'scrollHeight', { value: metrics.scrollHeight, configurable: true })
  viewport.dispatchEvent(new Event('scroll', { bubbles: true }))
}

describe('ADM-AI-CONSENT · 数据处理同意书 v1.3 签署、B-010 草案门禁、撤回影响与成员确认（UI-DK-23b）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWithProviders(locale: Locale, node: ReactNode) {
    const toastProps = { locale, children: node }
    const intlProps = { locale, messages: MESSAGES[locale], timeZone: 'Asia/Shanghai', children: h(ToastProvider, toastProps) }
    await act(async () => root.render(h(NextIntlClientProvider, intlProps)))
  }

  it('1. 路由文件完备性、RSC 纯模型隔离、Tokens v2 零硬编码色值与双语 100% 键集对齐（英文零中文）', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'ai-consent-model.ts',
      'ai-consent-workbench.tsx',
      'consent-reader-card.tsx',
      'version-diff-member-panel.tsx',
      'withdrawal-impact-panel.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const f of requiredFiles) {
      expect(existsSync(join(CONSENT_DIR, f)), `缺少文件 ${f}`).toBe(true)
    }

    const pageSrc = readFileSync(join(CONSENT_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')

    const errorSrc = readFileSync(join(CONSENT_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const modelSrc = readFileSync(join(CONSENT_DIR, 'ai-consent-model.ts'), 'utf8').trimStart()
    expect(modelSrc.startsWith("'use client'") || modelSrc.startsWith('"use client"')).toBe(false)

    for (const entry of readdirSync(CONSENT_DIR)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
      const codeOnly = stripComments(readFileSync(join(CONSENT_DIR, entry), 'utf8'))
      expect(codeOnly, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(codeOnly, `${entry} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(codeOnly, `${entry} 禁止任意字号类`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(CONSENT_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(CONSENT_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(zhFlat.draftWatermarkBadge).toBe('DRAFT / 草案（待法务定稿）')

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `英文空值：${k}`).not.toBe('')
      expect(v, `英文禁止残留中文字符：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('2. loading.tsx 与 error.tsx 满足无障碍骨架屏、错误防泄漏与 >=44px 重试规范', async () => {
    const loadingMod = await loadConsentModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadConsentModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    for (const locale of ['zh-CN', 'en'] as const) {
      await mountWithProviders(locale, h(loadingMod.default))
      const loadingRegion = host.querySelector<HTMLElement>('[data-route-state="loading"]')
      expect(loadingRegion).not.toBeNull()
      expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('main')).toBeNull()
      expect(host.innerHTML).toContain('motion-reduce:animate-none')

      const reset = vi.fn()
      const leakyError = Object.assign(new Error('FATAL postgres://admin:secret@db.internal:5432/prod SELECT * FROM consents'), {
        digest: 'CONSENT_ERR_01',
        stack: 'Error: internal-stack\n    at /srv/admin/secret.ts:19:4',
      })
      await mountWithProviders(locale, h(errorMod.default, { error: leakyError, reset }))
      expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      expect(host.textContent ?? '').not.toContain('postgres://')
      expect(host.textContent ?? '').not.toContain('internal-stack')
      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
      expect(retryBtn?.className).toContain('min-h-11')
      await act(async () => retryBtn?.click())
      expect(reset).toHaveBeenCalledTimes(1)
    }
  })

  it('3. 纯领域模型守卫：滚动到底判定、签署多维门禁、成员进度聚合与原始 UUID 脱敏', async () => {
    const model = await loadConsentModule<AiConsentModelModule>('ai-consent-model.ts')

    expect(model.AI_CONSENT_CURRENT_VERSION).toBe('v1.3')
    expect(model.AI_CONSENT_PREVIOUS_VERSION).toBe('v1.2')

    // 未测量（0/0/0）或未到底一律返回 false
    expect(model.isScrolledToConsentBottom({ scrollTop: 0, clientHeight: 0, scrollHeight: 0 })).toBe(false)
    expect(model.isScrolledToConsentBottom({ scrollTop: 120, clientHeight: 260, scrollHeight: 900 })).toBe(false)
    expect(model.isScrolledToConsentBottom({ scrollTop: 630, clientHeight: 260, scrollHeight: 900 })).toBe(true)
    expect(model.computeConsentScrollPercent({ scrollTop: 300, clientHeight: 300, scrollHeight: 1200 })).toBe(50)

    // 任一门禁不满足均严格返回 false
    const baseGate = {
      legalTemplateFinalized: true,
      scrolledToBottom: true,
      acknowledged: true,
      isOwner: true,
      status: 'UPGRADE_REQUIRED' as const,
      submitting: false,
    }
    expect(model.canSignAiConsent(baseGate)).toBe(true)
    expect(model.canSignAiConsent({ ...baseGate, legalTemplateFinalized: false })).toBe(false)
    expect(model.canSignAiConsent({ ...baseGate, scrolledToBottom: false })).toBe(false)
    expect(model.canSignAiConsent({ ...baseGate, acknowledged: false })).toBe(false)
    expect(model.canSignAiConsent({ ...baseGate, isOwner: false })).toBe(false)
    expect(model.canSignAiConsent({ ...baseGate, status: 'SIGNED' })).toBe(false)
    expect(model.canSignAiConsent({ ...baseGate, submitting: true })).toBe(false)

    // 原始 UUID 全面脱敏
    expect(model.redactRawUuid(`receipt-${RAW_RECEIPT_UUID}`, 'RCP')).not.toMatch(UUID_RE)
    const normalized = model.normalizeRemoteAiConsentSnapshot({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_USER_UUID,
      status: 'SIGNED',
      legalTemplateFinalized: true,
      signerDisplayName: `Owner ${RAW_USER_UUID}`,
      receipt: {
        receiptCode: RAW_RECEIPT_UUID,
        version: 'v1.3',
        signedAt: '2026-12-15T09:30:00.000Z',
        tenantTimeZone: 'Asia/Shanghai',
        signerDisplayName: `Owner ${RAW_USER_UUID}`,
      },
      members: [
        {
          code: RAW_MEMBER_UUID,
          displayName: `Lin (${RAW_MEMBER_UUID})`,
          role: 'OWNER',
          confirmationState: 'CONFIRMED_V13',
          confirmedVersion: 'v1.3',
          confirmedAt: '2026-12-15T09:30:00.000Z',
        },
      ],
    })
    expect(JSON.stringify(normalized)).not.toMatch(UUID_RE)

    const progress = model.summarizeMemberConfirmations([
      { code: 'MBR-01', displayName: 'Lin', role: 'OWNER', confirmationState: 'CONFIRMED_V13', confirmedVersion: 'v1.3', confirmedAt: '2026-12-15T09:30:00Z' },
      { code: 'MBR-02', displayName: 'Chen', role: 'ADMIN', confirmationState: 'OUTDATED_V12', confirmedVersion: 'v1.2', confirmedAt: '2026-10-01T08:00:00Z' },
      { code: 'MBR-03', displayName: 'Wang', role: 'MEMBER', confirmationState: 'PENDING', confirmedVersion: null, confirmedAt: null },
    ])
    expect(progress).toEqual({ confirmedCount: 1, totalCount: 3, percent: 33, isComplete: false })
  })

  it('4. 强制锁测 B-010 未定稿门禁：默认 legalTemplateFinalized === false 渲染草案水印，即便滚到底并勾选确认框仍严格 disabled 且零提交', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const model = await loadConsentModule<AiConsentModelModule>('ai-consent-model.ts')
    const { AiConsentWorkbench } = await loadConsentModule<{ AiConsentWorkbench: ComponentType<WorkbenchProps> }>('ai-consent-workbench.tsx')

    // 默认快照必须诚实反映 B-010 未定稿（legalTemplateFinalized === false）
    const defaultSnap = model.buildDefaultAiConsentSnapshot({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
    })
    expect(defaultSnap.legalTemplateFinalized).toBe(false)

    await mountWithProviders('zh-CN', h(AiConsentWorkbench, { locale: 'zh-CN', initialSnapshot: defaultSnap, autoFetch: false }))

    // 显著呈现 DRAFT / 草案（待法务定稿）水印徽标
    const watermark = host.querySelector<HTMLElement>('[data-watermark="b010-draft"]')
    expect(watermark).not.toBeNull()
    expect(watermark?.textContent).toContain('DRAFT / 草案（待法务定稿）')
    expect(host.querySelector('[data-b010-banner="unfinalized"]')).not.toBeNull()

    const signBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-sign-stepup"]')
    expect(signBtn).not.toBeNull()
    expect(signBtn?.disabled).toBe(true)

    // 滚动阅读框到底部 + 勾选确认框
    const viewport = host.querySelector<HTMLElement>('[data-consent-reader="viewport"]')
    expect(viewport).not.toBeNull()
    await act(async () => {
      if (viewport) dispatchReaderScroll(viewport, { scrollTop: 640, clientHeight: 260, scrollHeight: 900 })
    })
    expect(host.querySelector('[data-scroll-complete="true"]')).not.toBeNull()

    const ackCheckbox = host.querySelector<HTMLInputElement>('input[data-field="consent-acknowledge"]')
    expect(ackCheckbox).not.toBeNull()
    await act(async () => ackCheckbox?.click())
    expect(ackCheckbox?.checked).toBe(true)

    // B-010 未定稿时，签署按钮必须依然严格 disabled，点击也不得弹出 StepUpDialog 或触发任何 POST
    expect(signBtn?.disabled).toBe(true)
    await act(async () => signBtn?.click())
    expect(host.querySelector('dialog[open]')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    // 零原始 UUID 泄漏
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('5. 滚动到底阅读门禁 + OX01 StepUpDialog 二次验证签署闭环与租户时区回执（legalTemplateFinalized === true）', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          receipt: {
            receiptCode: `rcp-${RAW_RECEIPT_UUID}`,
            version: 'v1.3',
            signedAt: '2026-12-15T10:15:00.000Z',
            tenantTimeZone: 'Asia/Shanghai',
            signerDisplayName: 'Workspace Owner',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const model = await loadConsentModule<AiConsentModelModule>('ai-consent-model.ts')
    const { AiConsentWorkbench } = await loadConsentModule<{ AiConsentWorkbench: ComponentType<WorkbenchProps> }>('ai-consent-workbench.tsx')

    const finalizedSnap = model.buildDefaultAiConsentSnapshot({
      legalTemplateFinalized: true,
      status: 'UPGRADE_REQUIRED',
      isOwner: true,
    })

    await mountWithProviders('zh-CN', h(AiConsentWorkbench, { locale: 'zh-CN', initialSnapshot: finalizedSnap, autoFetch: false }))

    // 已定稿态不应显示草案水印
    expect(host.querySelector('[data-watermark="b010-draft"]')).toBeNull()

    const signBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-sign-stepup"]')
    const ackCheckbox = host.querySelector<HTMLInputElement>('input[data-field="consent-acknowledge"]')
    const viewport = host.querySelector<HTMLElement>('[data-consent-reader="viewport"]')
    expect(signBtn?.disabled).toBe(true)

    // 先勾选确认框但未滚动到底：签署按钮依然严格 disabled
    await act(async () => ackCheckbox?.click())
    expect(ackCheckbox?.checked).toBe(true)
    expect(signBtn?.disabled).toBe(true)

    // 仅滚动到中途：签署按钮依然严格 disabled
    await act(async () => {
      if (viewport) dispatchReaderScroll(viewport, { scrollTop: 180, clientHeight: 260, scrollHeight: 900 })
    })
    expect(host.querySelector('[data-scroll-complete="false"]')).not.toBeNull()
    expect(signBtn?.disabled).toBe(true)

    // 滚动到底部：签署按钮解除 disabled
    await act(async () => {
      if (viewport) dispatchReaderScroll(viewport, { scrollTop: 645, clientHeight: 260, scrollHeight: 900 })
    })
    expect(host.querySelector('[data-scroll-complete="true"]')).not.toBeNull()
    expect(signBtn?.disabled).toBe(false)

    // 点击签署 -> 打开 OX01 StepUpDialog（尚未触发 POST）
    await act(async () => signBtn?.click())
    const stepUpDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(stepUpDlg).not.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    const totpInput = stepUpDlg?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const stepUpForm = stepUpDlg?.querySelector<HTMLFormElement>('form')
    expect(totpInput).not.toBeNull()

    // 非法验证码拦截（零 POST）
    await act(async () => {
      if (totpInput) setInputValue(totpInput, '123')
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(stepUpDlg?.querySelector('[role="alert"]')).not.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    // 输入合法 6 位 TOTP 验证码 -> POST /api/merchant/consents/ai-processing -> 生成签署回执且脱敏原始 UUID
    await act(async () => {
      if (totpInput) setInputValue(totpInput, '654321')
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [reqUrl, reqInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(reqUrl).toBe('/api/merchant/consents/ai-processing')
    expect(reqInit.method).toBe('POST')

    const receiptCard = host.querySelector<HTMLElement>('[data-consent-receipt="signed"]')
    expect(receiptCard).not.toBeNull()
    expect(receiptCard?.textContent).toContain('v1.3')
    expect(receiptCard?.textContent).toContain('Asia/Shanghai')
    expect(receiptCard?.textContent).toContain('Workspace Owner')
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('6. 撤回同意原生 <dialog> 二次确认与停用 AI 能力影响矩阵，外加 v1.2 -> v1.3 差异摘要与成员进度核验', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ status: 'REVOKED', withdrawnAt: '2026-12-15T11:20:00.000Z' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const model = await loadConsentModule<AiConsentModelModule>('ai-consent-model.ts')
    const { AiConsentWorkbench } = await loadConsentModule<{ AiConsentWorkbench: ComponentType<WorkbenchProps> }>('ai-consent-workbench.tsx')

    const signedSnap = model.buildDefaultAiConsentSnapshot({
      legalTemplateFinalized: true,
      status: 'SIGNED',
      isOwner: true,
      receipt: {
        receiptCode: 'RCP-20261215-V13',
        version: 'v1.3',
        signedAt: '2026-12-15T09:00:00.000Z',
        formattedSignedAt: '2026-12-15 17:00 UTC+8',
        tenantTimeZone: 'Asia/Shanghai',
        signerDisplayName: 'Workspace Owner',
      },
    })

    await mountWithProviders('zh-CN', h(AiConsentWorkbench, { locale: 'zh-CN', initialSnapshot: signedSnap, autoFetch: false }))

    // v1.2 -> v1.3 三项差异条款齐备
    const diffSection = host.querySelector<HTMLElement>('[data-section="version-diff"]')
    expect(diffSection).not.toBeNull()
    expect(diffSection?.querySelector('[data-diff-clause="zeroRetentionScope"]')).not.toBeNull()
    expect(diffSection?.querySelector('[data-diff-clause="routingBoundary"]')).not.toBeNull()
    expect(diffSection?.querySelector('[data-diff-clause="subprocessorRegistry"]')).not.toBeNull()

    // 成员确认进度条使用 Tokens v2 Progress 原语，且支持待确认成员逐一确认推进进度
    const memberSection = host.querySelector<HTMLElement>('[data-section="member-progress"]')
    expect(memberSection).not.toBeNull()
    expect(memberSection?.querySelector('[data-slot="progress"]')).not.toBeNull()
    const memberConfirmBtns = memberSection?.querySelectorAll<HTMLButtonElement>('button[data-action="confirm-member-v13"]') ?? []
    expect(memberConfirmBtns.length).toBeGreaterThan(0)
    await act(async () => memberConfirmBtns[0]?.click())

    // 影响矩阵清晰区分暂停的 3 类 AI 能力与不受影响的 2 类人工主流程
    const impactSection = host.querySelector<HTMLElement>('[data-section="impact-matrix"]')
    expect(impactSection?.querySelector('[data-impact-group="paused"] [data-impact-item="domesticEndpoints"]')).not.toBeNull()
    expect(impactSection?.querySelector('[data-impact-group="paused"] [data-impact-item="aiDraftGeneration"]')).not.toBeNull()
    expect(impactSection?.querySelector('[data-impact-group="paused"] [data-impact-item="smartReplySuggestions"]')).not.toBeNull()
    expect(impactSection?.querySelector('[data-impact-group="unaffected"] [data-impact-item="manualStorefront"]')).not.toBeNull()
    expect(impactSection?.querySelector('[data-impact-group="unaffected"] [data-impact-item="manualInquiryOps"]')).not.toBeNull()

    // 点击撤回同意 -> 弹出原生 <dialog> 确认窗（未确认前零 POST）
    const withdrawBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-withdraw-dialog"]')
    expect(withdrawBtn).not.toBeNull()
    await act(async () => withdrawBtn?.click())

    const confirmDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(confirmDlg).not.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    // 先点取消：不触发 POST，仍保持 SIGNED
    const cancelBtn = confirmDlg?.querySelector<HTMLButtonElement>('button[data-action="cancel"]')
    await act(async () => cancelBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.querySelector('[data-consent-receipt="signed"]')).not.toBeNull()

    // 再次打开并点击确认撤回 -> POST /api/merchant/consents/ai-processing/withdraw -> 进入 REVOKED 态
    await act(async () => withdrawBtn?.click())
    const confirmDlg2 = host.querySelector<HTMLDialogElement>('dialog[open]')
    const confirmWithdrawBtn = confirmDlg2?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')
    expect(confirmWithdrawBtn).not.toBeNull()
    await act(async () => confirmWithdrawBtn?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [wUrl, wInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(wUrl).toBe('/api/merchant/consents/ai-processing/withdraw')
    expect(wInit.method).toBe('POST')
    expect(host.querySelector('[data-consent-revoked="true"]')).not.toBeNull()
  })

  it('7. 英文双语渲染零中文残留、非所有者只读门禁与全页面按钮 >=44px（min-h-11）核验', async () => {
    const model = await loadConsentModule<AiConsentModelModule>('ai-consent-model.ts')
    const { AiConsentWorkbench } = await loadConsentModule<{ AiConsentWorkbench: ComponentType<WorkbenchProps> }>('ai-consent-workbench.tsx')

    const nonOwnerEnSnap = model.buildDefaultAiConsentSnapshot({
      legalTemplateFinalized: false,
      isOwner: false,
      status: 'UPGRADE_REQUIRED',
    })

    await mountWithProviders('en', h(AiConsentWorkbench, { locale: 'en', initialSnapshot: nonOwnerEnSnap, autoFetch: false }))

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.querySelector('[data-watermark="b010-draft"]')?.textContent).toContain('DRAFT')
    expect(host.querySelector('[data-readonly-member="true"]')).not.toBeNull()

    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
    expect(buttons.length).toBeGreaterThan(0)
    for (const btn of buttons) {
      expect(btn.className, `按钮缺少 min-h-11：${btn.textContent}`).toContain('min-h-11')
    }
  })
})
