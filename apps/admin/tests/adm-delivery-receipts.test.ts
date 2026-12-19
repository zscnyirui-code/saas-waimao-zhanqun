// @vitest-environment happy-dom
// ADM-DELIVERY-RECEIPTS（UI-OV-12 + MOBILE-QA-ARCHIVE）独立验收测试（J2-03 测试先行）：
// 1. 交付回执纯函数模型（无 use client）：冒烟核验中 / 冒烟通过已上线 / 冒烟失败自动退回 vN 且线上 LIVE 版本不变、回读对账、诚实 TLS 状态与多语覆盖摘要；
// 2. 桌面站点发布台增量挂载：交付回执卡、复制 DNS/预览地址确定性回执、历史版本 >=44px 查看质检报告原生 <dialog> 抽屉（加载态、阻断/警告分级、空报告、404/500 重试、Esc 归焦）；
// 3. 手机发布检查与历史质检归档页（/mobile/qa-archive）：page/loading/error 三件套、390px 单列卡片零横向溢出、>=44px 触控、读取 GET /api/releases 与只读历史质检报告、中英双语零混排。

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SiteReleasesConsole, type SiteReleasesSnapshotView } from '@/app/site/releases/site-releases-console'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')

type Locale = 'zh-CN' | 'en'

interface DeliveryReleaseRowInput {
  readonly id: string
  readonly version: number
  readonly status: string
  readonly qaStatus: string | null
  readonly blockingCount: number
  readonly warningCount: number
  readonly rollbackOfId: string | null
  readonly rollbackOfVersion: number | null
  readonly publishedAt: string | null
  readonly createdAt: string
  readonly smokeStatus?: 'VERIFYING' | 'PASSED' | 'ROLLED_BACK' | null
}

interface DeliverySnapshotInput {
  readonly site: {
    readonly id: string
    readonly defaultLocale: string
    readonly locales: readonly string[]
    readonly currentReleaseId: string | null
    readonly draftPageCount: number
  } | null
  readonly releases: readonly DeliveryReleaseRowInput[]
}

interface DeliveryReceiptView {
  readonly phase: 'idle' | 'smoke_verifying' | 'live_verified' | 'smoke_rolled_back'
  readonly liveReleaseId: string | null
  readonly liveVersion: number | null
  readonly livePublishedAt: string | null
  readonly verifyingReleaseId: string | null
  readonly verifyingVersion: number | null
  readonly failedCandidateId: string | null
  readonly failedCandidateVersion: number | null
  readonly revertedToVersion: number | null
  readonly livePointerConsistent: boolean
  readonly tls: {
    readonly state: 'unconfigured' | 'platform_subdomain_preview' | 'custom_pending_dns' | 'custom_verifying' | 'custom_tls_active' | 'custom_failed'
    readonly previewHost: string | null
    readonly cnameTarget: string
    readonly customHostname: string | null
    readonly isThirdPartyCertIssued: boolean
    readonly noindexPreview: boolean
  }
  readonly localeSummary: {
    readonly defaultLocale: string | null
    readonly enabledLocales: readonly string[]
    readonly enabledCount: number
    readonly syncedLocales: readonly string[]
    readonly pendingLocales: readonly string[]
    readonly draftPageCount: number
  }
}

interface ReleaseQaFindingView {
  readonly id: string
  readonly severity: 'BLOCKER' | 'WARNING'
  readonly code: string
  readonly locale: string | null
  readonly pointer: string | null
  readonly message: string
}

interface ReleaseQaReportBody {
  readonly id: string
  readonly source: 'BOUND' | 'LATEST'
  readonly status: 'RUNNING' | 'PASSED' | 'FAILED'
  readonly blockingCount: number
  readonly warningCount: number
  readonly findings: readonly ReleaseQaFindingView[]
  readonly hasMore?: boolean
}

interface DeliveryReceiptModelModule {
  readonly EDGE_CNAME_TARGET: string
  readonly deriveDeliveryReceipt: (
    snapshot: DeliverySnapshotInput | null,
    options?: {
      readonly customDomain?: { readonly hostname: string; readonly status: 'PENDING_DNS' | 'VERIFYING' | 'ACTIVE' | 'FAILED' } | null
      readonly syncedLocales?: readonly string[]
    },
  ) => DeliveryReceiptView
  readonly reconcileLiveVersionAfterReadback: (
    expectedLiveVersion: number | null,
    expectedLiveId: string | null,
    freshSnapshot: DeliverySnapshotInput,
  ) => {
    readonly consistent: boolean
    readonly liveReleaseId: string | null
    readonly liveVersion: number | null
    readonly unchangedFromExpected: boolean
  }
  readonly partitionQaFindings: (report: ReleaseQaReportBody | null) => {
    readonly status: 'UNRECORDED' | 'RUNNING' | 'PASSED' | 'FAILED'
    readonly source: 'BOUND' | 'LATEST' | null
    readonly blockingCount: number
    readonly warningCount: number
    readonly blockers: readonly ReleaseQaFindingView[]
    readonly warnings: readonly ReleaseQaFindingView[]
    readonly hasMore: boolean
  }
}

interface MobileQaArchiveProps {
  readonly locale: string
  readonly initialSnapshot?: SiteReleasesSnapshotView | null
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadSrcModule<T>(relFromSrc: string): Promise<T> {
  const abs = resolve(ADMIN_SRC, relFromSrc)
  return (await import(/* @vite-ignore */ abs)) as T
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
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

const SITE_ID = '3a000000-0000-4000-8000-000000000010'
const REL_V17 = '3a000000-0000-4000-8000-000000000017'
const REL_V18 = '3a000000-0000-4000-8000-000000000018'
const REL_V19 = '3a000000-0000-4000-8000-000000000019'

const baseSite = {
  id: SITE_ID,
  defaultLocale: 'en',
  locales: ['en', 'zh-CN'],
  currentReleaseId: REL_V17,
  draftPageCount: 4,
} as const

const relV17Live: DeliveryReleaseRowInput = {
  id: REL_V17,
  version: 17,
  status: 'LIVE',
  qaStatus: 'PASSED',
  blockingCount: 0,
  warningCount: 1,
  rollbackOfId: null,
  rollbackOfVersion: null,
  publishedAt: '2026-12-14T08:00:00.000Z',
  createdAt: '2026-12-14T07:58:00.000Z',
}

const relV18SmokeFailed: DeliveryReleaseRowInput = {
  id: REL_V18,
  version: 18,
  status: 'FAILED',
  qaStatus: 'PASSED',
  blockingCount: 0,
  warningCount: 1,
  rollbackOfId: null,
  rollbackOfVersion: null,
  publishedAt: null,
  createdAt: '2026-12-15T02:10:00.000Z',
}

const relV19Verifying: DeliveryReleaseRowInput = {
  id: REL_V19,
  version: 19,
  status: 'READY',
  qaStatus: 'PASSED',
  blockingCount: 0,
  warningCount: 0,
  rollbackOfId: null,
  rollbackOfVersion: null,
  publishedAt: null,
  createdAt: '2026-12-15T03:00:00.000Z',
}

describe('ADM-DELIVERY-RECEIPTS · 纯模型状态机、双语字典与 Tokens v2 卫生核验', () => {
  it('delivery-receipt-model.ts 无 use client，精确推导冒烟三态、自动退回 vN 对账、诚实 TLS 与质检分级', async () => {
    const modelPath = resolve(ADMIN_SRC, 'app/site/releases/delivery-receipt-model.ts')
    expect(existsSync(modelPath), '缺少 delivery-receipt-model.ts').toBe(true)
    const rawModel = readFileSync(modelPath, 'utf8').trimStart()
    expect(rawModel.startsWith("'use client'") || rawModel.startsWith('"use client"')).toBe(false)

    const model = await loadSrcModule<DeliveryReceiptModelModule>('app/site/releases/delivery-receipt-model.ts')

    // 1. 空快照 -> idle + unconfigured TLS（绝不伪造证书已签发）
    const idle = model.deriveDeliveryReceipt(null)
    expect(idle.phase).toBe('idle')
    expect(idle.liveVersion).toBeNull()
    expect(idle.tls.state).toBe('unconfigured')
    expect(idle.tls.isThirdPartyCertIssued).toBe(false)

    // 2. 冒烟通过已上线 -> live_verified + 平台预览子域诚实标注 noindex
    const liveSnap: DeliverySnapshotInput = { site: baseSite, releases: [relV17Live] }
    const live = model.deriveDeliveryReceipt(liveSnap)
    expect(live.phase).toBe('live_verified')
    expect(live.liveVersion).toBe(17)
    expect(live.livePointerConsistent).toBe(true)
    expect(live.tls.state).toBe('platform_subdomain_preview')
    expect(live.tls.isThirdPartyCertIssued).toBe(false)
    expect(live.tls.noindexPreview).toBe(true)
    expect(live.tls.cnameTarget).toBe(model.EDGE_CNAME_TARGET)
    expect(live.localeSummary.enabledLocales).toEqual(['en', 'zh-CN'])
    expect(live.localeSummary.draftPageCount).toBe(4)

    // 3. 候选版本通过数据库质检进入 READY -> smoke_verifying（线上仍指向 v17）
    const verifying = model.deriveDeliveryReceipt({
      site: baseSite,
      releases: [relV19Verifying, relV17Live],
    })
    expect(verifying.phase).toBe('smoke_verifying')
    expect(verifying.verifyingVersion).toBe(19)
    expect(verifying.liveVersion).toBe(17)

    // 4. 候选版本 v18 质检 PASSED 但切流冒烟 FAILED -> smoke_rolled_back（自动退回 v17，线上版本不变）
    const rolledBackSnap: DeliverySnapshotInput = {
      site: baseSite,
      releases: [relV18SmokeFailed, relV17Live],
    }
    const rolledBack = model.deriveDeliveryReceipt(rolledBackSnap)
    expect(rolledBack.phase).toBe('smoke_rolled_back')
    expect(rolledBack.failedCandidateVersion).toBe(18)
    expect(rolledBack.revertedToVersion).toBe(17)
    expect(rolledBack.liveVersion).toBe(17)
    expect(rolledBack.livePointerConsistent).toBe(true)

    // 回读 GET /api/releases 对账：确认服务端 LIVE 仍为 v17 未被污染
    const recon = model.reconcileLiveVersionAfterReadback(17, REL_V17, rolledBackSnap)
    expect(recon.consistent).toBe(true)
    expect(recon.unchangedFromExpected).toBe(true)
    expect(recon.liveVersion).toBe(17)

    // 5. 数据库质检阻断（qaStatus=FAILED, blockingCount>0）属于切流前拦截，不误判为冒烟回退
    const qaBlockedCandidate: DeliveryReleaseRowInput = {
      ...relV18SmokeFailed,
      qaStatus: 'FAILED',
      blockingCount: 2,
    }
    const afterQaBlock = model.deriveDeliveryReceipt({
      site: baseSite,
      releases: [qaBlockedCandidate, relV17Live],
    })
    expect(afterQaBlock.phase).toBe('live_verified')
    expect(afterQaBlock.liveVersion).toBe(17)

    // 6. 质检报告条目分级：null 报告诚实返回 UNRECORDED，非空报告拆分为 blockers 与 warnings
    expect(model.partitionQaFindings(null).status).toBe('UNRECORDED')
    const partitioned = model.partitionQaFindings({
      id: '3a000000-0000-4000-8000-000000000090',
      source: 'BOUND',
      status: 'FAILED',
      blockingCount: 1,
      warningCount: 1,
      hasMore: false,
      findings: [
        {
          id: 'f-warn',
          severity: 'WARNING',
          code: 'meta_description_short',
          locale: 'en',
          pointer: '/products/high-bay/seo',
          message: 'Meta description is shorter than recommended range.',
        },
        {
          id: 'f-block',
          severity: 'BLOCKER',
          code: 'expired_certificate',
          locale: 'zh-CN',
          pointer: '/quality/ce-badge',
          message: 'Referenced CE certificate expired at UTC midnight.',
        },
      ],
    })
    expect(partitioned.status).toBe('FAILED')
    expect(partitioned.blockers.map((f) => f.code)).toEqual(['expired_certificate'])
    expect(partitioned.warnings.map((f) => f.code)).toEqual(['meta_description_short'])
  })

  it('双语 JSON 消息键集完全对称、英文零中文残留、源码 100% Tokens v2 零硬编码色值与零违禁词', () => {
    const zhPath = resolve(ADMIN_SRC, 'app/site/releases/delivery-receipt-messages.zh-CN.json')
    const enPath = resolve(ADMIN_SRC, 'app/site/releases/delivery-receipt-messages.en.json')
    expect(existsSync(zhPath), '缺少 delivery-receipt-messages.zh-CN.json').toBe(true)
    expect(existsSync(enPath), '缺少 delivery-receipt-messages.en.json').toBe(true)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(zhPath, 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(enPath, 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空值: ${key}`).not.toBe('')
      expect(val, `en 含中文残留: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `违禁词泄露: ${key}`).not.toMatch(/\b(?:Prototype|Demo|Mock|UI-OV-12|MOBILE-QA-ARCHIVE|mobPub|mobQaArchive|R3|L09|L12)\b|模拟|演示|假数据/i)
    }

    const sourceFiles = [
      'app/site/releases/delivery-receipt-model.ts',
      'app/site/releases/qa-report-drawer.tsx',
      'app/site/releases/site-releases-console.tsx',
      'app/mobile/qa-archive/page.tsx',
      'app/mobile/qa-archive/loading.tsx',
      'app/mobile/qa-archive/error.tsx',
      'app/mobile/qa-archive/mobile-qa-archive.tsx',
    ]
    for (const rel of sourceFiles) {
      const abs = resolve(ADMIN_SRC, rel)
      expect(existsSync(abs), `缺少源文件 ${rel}`).toBe(true)
      const src = readFileSync(abs, 'utf8')
      expect(src, `${rel} 含硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${rel} 含硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    }
  })
})

describe('ADM-DELIVERY-RECEIPTS · 桌面发布台交付回执卡与历史质检报告原生 <dialog> 抽屉', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()
  const writeTextSpy = vi.fn<(text: string) => Promise<void>>()

  beforeEach(() => {
    fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected network request'))
    writeTextSpy.mockReset().mockResolvedValue(undefined)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchSpy)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy },
    })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each(['zh-CN', 'en'] as const)('%s：渲染冒烟自动退回 v17 且线上 LIVE 保持 v17 不变，支持回读对账、诚实 TLS 与复制 DNS/预览回执', async (locale) => {
    const en = locale === 'en'
    const rolledBackSnapshot: SiteReleasesSnapshotView = {
      site: baseSite,
      releases: [relV18SmokeFailed, relV17Live],
    }

    fetchSpy.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/releases' && method === 'GET') {
        return jsonResponse(rolledBackSnapshot)
      }
      throw new Error(`Unexpected ${method} ${url}`)
    })

    await act(async () => {
      root.render(h(SiteReleasesConsole, { locale, initialSnapshot: rolledBackSnapshot }))
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    // 当前线上版本仍为 v17 · LIVE，绝不被失败候选 v18 覆盖
    expect(host.querySelector('[data-release-current-version]')?.textContent).toContain('v17')

    const receiptCard = host.querySelector<HTMLElement>('[data-delivery-receipt-card]')
    expect(receiptCard).not.toBeNull()
    expect(host.querySelector('[data-delivery-smoke-phase="smoke_rolled_back"]')).not.toBeNull()

    const rollbackAlert = host.querySelector<HTMLElement>('[data-smoke-rollback-alert]')
    expect(rollbackAlert).not.toBeNull()
    expect(rollbackAlert?.textContent).toContain(en ? 'Auto-reverted to v17' : '已自动退回 v17')

    // 诚实展示平台预览子域 TLS 状态，且多语覆盖完整
    expect(host.querySelector('[data-delivery-tls-status="platform_subdomain_preview"]')).not.toBeNull()
    expect(host.querySelector('[data-delivery-locale-summary]')?.textContent).toContain('en')
    expect(host.querySelector('[data-delivery-locale-summary]')?.textContent).toContain('zh-CN')

    // 复制 CNAME 与复制预览地址：产生确定性 role="status" 回执，且按钮 >= 44px
    const copyDnsBtn = host.querySelector<HTMLButtonElement>('[data-delivery-action="copy-dns"]')
    const copyPreviewBtn = host.querySelector<HTMLButtonElement>('[data-delivery-action="copy-preview"]')
    expect(copyDnsBtn?.className).toContain('min-h-11')
    expect(copyPreviewBtn?.className).toContain('min-h-11')

    await act(async () => {
      copyDnsBtn?.click()
    })
    await flushUi()
    expect(writeTextSpy).toHaveBeenCalledWith('edge.trade-platform.example')
    const dnsReceipt = host.querySelector<HTMLElement>('[data-delivery-copy-receipt="dns_cname"]')
    expect(dnsReceipt?.getAttribute('role')).toBe('status')
    expect(dnsReceipt?.textContent).toContain('edge.trade-platform.example')

    await act(async () => {
      copyPreviewBtn?.click()
    })
    await flushUi()
    expect(host.querySelector('[data-delivery-copy-receipt="preview_url"]')).not.toBeNull()

    // 点击回读核对线上版本：真实请求 GET /api/releases 并确认线上仍为 v17
    const reconcileBtn = host.querySelector<HTMLButtonElement>('[data-delivery-action="reconcile-live"]')
    expect(reconcileBtn?.className).toContain('min-h-11')
    await act(async () => {
      reconcileBtn?.click()
    })
    await flushUi()
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-delivery-reconcile-status="verified"]')?.textContent).toContain('v17')
    expect(host.querySelector('[data-release-current-version]')?.textContent).toContain('v17')

    if (en) {
      expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('点击历史版本“查看质检报告”打开原生 <dialog> 抽屉：覆盖加载态、404/500 出错重试、阻断/警告分级、零阻断通过态与 Esc 归焦', async () => {
    let v18Attempt = 0
    let resolvePendingReport: ((res: Response) => void) | null = null

    fetchSpy.mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url === `/api/releases/${REL_V18}/qa-report` && method === 'GET') {
        v18Attempt += 1
        if (v18Attempt === 1) {
          return new Promise<Response>((resolvePromise) => {
            resolvePendingReport = resolvePromise
          })
        }
        return Promise.resolve(
          jsonResponse({
            releaseId: REL_V18,
            report: {
              id: '3a000000-0000-4000-8000-000000000088',
              source: 'BOUND',
              status: 'FAILED',
              blockingCount: 1,
              warningCount: 1,
              hasMore: false,
              findings: [
                {
                  id: 'f-1',
                  severity: 'BLOCKER',
                  code: 'unconfirmed_fact',
                  locale: 'en',
                  pointer: '/products/floodlight-200w/lumen',
                  message: 'Lumen output claim references an unconfirmed draft fact.',
                },
                {
                  id: 'f-2',
                  severity: 'WARNING',
                  code: 'alt_text_concise',
                  locale: 'zh-CN',
                  pointer: '/factory/hero-image',
                  message: 'Hero image alt text could include fixture series model.',
                },
              ],
            },
          }),
        )
      }

      if (url === `/api/releases/${REL_V17}/qa-report` && method === 'GET') {
        return Promise.resolve(
          jsonResponse({
            releaseId: REL_V17,
            report: {
              id: '3a000000-0000-4000-8000-000000000077',
              source: 'BOUND',
              status: 'PASSED',
              blockingCount: 0,
              warningCount: 0,
              hasMore: false,
              findings: [],
            },
          }),
        )
      }

      return Promise.reject(new Error(`Unexpected ${method} ${url}`))
    })

    await act(async () => {
      root.render(
        h(SiteReleasesConsole, {
          locale: 'en',
          initialSnapshot: {
            site: baseSite,
            releases: [relV18SmokeFailed, relV17Live],
          },
        }),
      )
    })

    const inspectV18Btn = host.querySelector<HTMLButtonElement>(`[data-release-action="inspect-qa"][data-release-id="${REL_V18}"]`)
    const inspectV17Btn = host.querySelector<HTMLButtonElement>(`[data-release-action="inspect-qa"][data-release-id="${REL_V17}"]`)
    expect(inspectV18Btn).not.toBeNull()
    expect(inspectV17Btn).not.toBeNull()
    expect(inspectV18Btn?.className).toContain('min-h-11')
    expect(inspectV18Btn?.textContent).toContain('View QA Report')

    // 1. 点击打开 v18 质检报告抽屉 -> 原生 <dialog>.showModal()，无冗余 role/aria-modal，进入 loading 态
    inspectV18Btn?.focus()
    await act(async () => {
      inspectV18Btn?.click()
    })

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-qa-report-drawer]')
    expect(dialog).not.toBeNull()
    expect(dialog?.open).toBe(true)
    expect(dialog?.getAttribute('role')).toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBeNull()
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog?.querySelector('[data-qa-drawer-state="loading"]')).not.toBeNull()
    expect(dialog?.querySelector('progress')).not.toBeNull()

    // 2. 首次响应返回 500 -> 渲染 role="alert" 与 >=44px 重试按钮
    await act(async () => {
      resolvePendingReport?.(jsonResponse({ error: 'external_unavailable' }, 500))
    })
    await flushUi()

    const errAlert = dialog?.querySelector<HTMLElement>('[data-qa-drawer-error]')
    expect(errAlert?.getAttribute('role')).toBe('alert')
    const retryBtn = dialog?.querySelector<HTMLButtonElement>('[data-qa-drawer-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')

    // 3. 点击重试 -> 真实重调 GET /api/releases/[id]/qa-report，渲染阻断项与警告项分级列表（含规则码、语言与页面指针）
    await act(async () => {
      retryBtn?.click()
    })
    await flushUi()

    expect(v18Attempt).toBe(2)
    expect(dialog?.querySelector('[data-qa-drawer-state="loaded"]')).not.toBeNull()
    expect(dialog?.querySelector('[data-qa-report-status="FAILED"]')).not.toBeNull()

    const blockerGroup = dialog?.querySelector<HTMLElement>('[data-qa-findings-group="BLOCKER"]')
    const warningGroup = dialog?.querySelector<HTMLElement>('[data-qa-findings-group="WARNING"]')
    expect(blockerGroup?.textContent).toContain('unconfirmed_fact')
    expect(blockerGroup?.textContent).toContain('/products/floodlight-200w/lumen')
    expect(blockerGroup?.textContent).toContain('en')
    expect(warningGroup?.textContent).toContain('alt_text_concise')
    expect(warningGroup?.textContent).toContain('/factory/hero-image')
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    // 4. Esc / 原生关闭 -> 抽屉关闭并精准归焦到触发按钮 inspectV18Btn
    await act(async () => {
      dialog?.close()
    })
    expect(dialog?.open).toBe(false)
    expect(document.activeElement).toBe(inspectV18Btn)

    // 5. 打开 v17 质检报告抽屉 -> 零阻断通过态
    inspectV17Btn?.focus()
    await act(async () => {
      inspectV17Btn?.click()
    })
    await flushUi()
    expect(dialog?.open).toBe(true)
    expect(dialog?.querySelector('[data-qa-report-status="PASSED"]')).not.toBeNull()
    expect(dialog?.querySelector('[data-qa-report-empty-passed]')).not.toBeNull()
  })
})

describe('ADM-DELIVERY-RECEIPTS · /mobile/qa-archive 手机发布检查与历史只读质检归档页（390px）', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected network request'))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchSpy)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: Locale, node: ReactNode) {
    await act(async () => {
      const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
      root.render(h(NextIntlClientProvider, providerProps))
    })
  }

  it('page.tsx 接入 requireSession + AppShell，loading.tsx 与 error.tsx 符合 RouteSkeleton / RouteError 无障碍与防泄密契约', async () => {
    const pageSrc = readFileSync(resolve(ADMIN_SRC, 'app/mobile/qa-archive/page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')

    const errorSrc = readFileSync(resolve(ADMIN_SRC, 'app/mobile/qa-archive/error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const loadingMod = await loadSrcModule<{ default: ComponentType }>('app/mobile/qa-archive/loading.tsx')
    const errorMod = await loadSrcModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('app/mobile/qa-archive/error.tsx')

    for (const locale of ['zh-CN', 'en'] as const) {
      await mountWithIntl(locale, h(loadingMod.default))
      const loadingRegion = host.querySelector('[data-route-state="loading"]')
      expect(loadingRegion).not.toBeNull()
      expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('main')).toBeNull()
      expect(host.innerHTML).toContain('motion-reduce:animate-none')
      if (locale === 'en') expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)

      const reset = vi.fn()
      const secretErr = Object.assign(new Error('postgres://admin:supersecret@10.0.0.1/prod'), { digest: 'QA_ERR_01' })
      await mountWithIntl(locale, h(errorMod.default, { error: secretErr, reset }))
      expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      expect(host.textContent).not.toContain('supersecret')
      const retryBtn = host.querySelector<HTMLButtonElement>('[data-route-action="retry"]')
      expect(retryBtn?.className).toContain('min-h-11')
      await act(async () => retryBtn?.click())
      expect(reset).toHaveBeenCalledTimes(1)
    }
  })

  it.each(['zh-CN', 'en'] as const)(
    '%s：MobileQaArchive 390px 单列卡片零横向宽表，读取 GET /api/releases 展示线上版本与冒烟回退，点选历史版本查看只读质检报告',
    async (locale) => {
      const en = locale === 'en'
      const { MobileQaArchive } = await loadSrcModule<{ MobileQaArchive: ComponentType<MobileQaArchiveProps> }>('app/mobile/qa-archive/mobile-qa-archive.tsx')

      fetchSpy.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url === '/api/releases' && method === 'GET') {
          return jsonResponse({
            site: baseSite,
            releases: [relV18SmokeFailed, relV17Live],
          })
        }
        if (url === `/api/releases/${REL_V17}/qa-report` && method === 'GET') {
          return jsonResponse({
            releaseId: REL_V17,
            report: {
              id: '3a000000-0000-4000-8000-000000000077',
              source: 'BOUND',
              status: 'PASSED',
              blockingCount: 0,
              warningCount: 1,
              hasMore: false,
              findings: [
                {
                  id: 'f-v17-warn',
                  severity: 'WARNING',
                  code: 'cta_contrast_hint',
                  locale: 'en',
                  pointer: '/contact/rfq-banner',
                  message: 'Secondary RFQ link label can be more specific.',
                },
              ],
            },
          })
        }
        if (url === `/api/releases/${REL_V18}/qa-report` && method === 'GET') {
          return jsonResponse({ releaseId: REL_V18, report: null }, 404)
        }
        throw new Error(`Unexpected ${method} ${url}`)
      })

      // 模拟 390x844 手机容器挂载，未注入 initialSnapshot 时主动读取 GET /api/releases
      host.style.width = '390px'
      await act(async () => {
        root.render(h(MobileQaArchive, { locale }))
      })
      await flushUi()

      expect(fetchSpy).toHaveBeenCalledWith('/api/releases', expect.objectContaining({ method: 'GET' }))

      const archiveRoot = host.querySelector<HTMLElement>('[data-mobile-qa-archive]')
      expect(archiveRoot).not.toBeNull()
      // 手机单列卡片布局：严禁使用横向溢出的宽 table
      expect(archiveRoot?.querySelector('table')).toBeNull()
      expect(archiveRoot?.className).toContain('min-w-0')

      // 当前线上版本为 v17，且冒烟回退提醒清晰展示“已自动退回 v17 / Auto-reverted to v17”
      expect(host.querySelector('[data-mobile-live-version]')?.textContent).toContain('v17')
      expect(host.querySelector('[data-mobile-smoke-phase="smoke_rolled_back"]')).not.toBeNull()
      expect(host.querySelector('[data-mobile-smoke-rollback]')?.textContent).toContain(en ? 'Auto-reverted to v17' : '已自动退回 v17')

      // 全部可见按钮均满足 min-h-11 (>= 44px) 触控标准
      const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
      expect(buttons.length).toBeGreaterThanOrEqual(3)
      for (const btn of buttons) {
        expect(btn.className, `按钮缺少 min-h-11: ${btn.textContent}`).toContain('min-h-11')
      }

      // 点选历史版本 v17 -> 请求 GET /api/releases/[id]/qa-report 打开只读质检报告并展示警告明细
      const openV17Btn = host.querySelector<HTMLButtonElement>(`[data-mobile-qa-action="inspect-qa"][data-release-id="${REL_V17}"]`)
      expect(openV17Btn).not.toBeNull()
      openV17Btn?.focus()
      await act(async () => {
        openV17Btn?.click()
      })
      await flushUi()

      const dialog = host.querySelector<HTMLDialogElement>('dialog[data-qa-report-drawer]')
      expect(dialog?.open).toBe(true)
      expect(dialog?.textContent).toContain('cta_contrast_hint')
      expect(dialog?.textContent).toContain('/contact/rfq-banner')

      if (en) {
        expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      }

      // Esc / 关闭后焦点回到 v17 卡片触发按钮
      await act(async () => {
        dialog?.close()
      })
      expect(dialog?.open).toBe(false)
      expect(document.activeElement).toBe(openV17Btn)

      // 点选 v18 返回 404 -> 抽屉内展示 role="alert" 出错态与重试按钮
      const openV18Btn = host.querySelector<HTMLButtonElement>(`[data-mobile-qa-action="inspect-qa"][data-release-id="${REL_V18}"]`)
      await act(async () => {
        openV18Btn?.click()
      })
      await flushUi()
      expect(dialog?.open).toBe(true)
      expect(dialog?.querySelector('[data-qa-drawer-error]')?.getAttribute('role')).toBe('alert')
      expect(dialog?.querySelector('[data-qa-drawer-action="retry"]')).not.toBeNull()
    },
  )
})
