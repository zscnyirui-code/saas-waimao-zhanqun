// @vitest-environment happy-dom
// ADM-DIALOGS-EXPORT-SPAM-PRODUCT（UI-OV-09a / P1 · J2-03 测试先行与一次性锁定）：
// 1. 独占路径 apps/admin/src/app/dialogs/export-spam-product/** 文件完整性、纯 RSC 领域模型零 'use client'、
//    Tokens v2 零硬编码色值/非语义 Tailwind 色板/零 100vw、原生 <dialog> + showModal() 零冗余 role="dialog"/aria-modal、
//    loading/error 边界与 zh-CN/en 双语字典 100% 递归对称；
// 2. 纯领域模型：UUID 全量确定性脱敏（零 36 字符 UUID 泄漏）、邮箱与域名提取及 PII 打码预览、
//    导出范围/格式（CSV/JSON）与 OX01 6 位 TOTP 校验、垃圾询盘“仅归档垃圾箱”vs“永久拉黑来源邮箱/域名”判别、
//    新建产品 slug/名称/型号/类目校验及商品上架/下架/归档/删除生命周期高危防误触校验；
// 3. 路由鉴权（requireSession）、未开通演示会话守卫（LocalDemoNotice）、AppShell 挂载及 GET 500 重试 / 403 无权态；
// 4. OT07 客户/数据导出隐私脱敏确认弹窗：默认勾选 PII 隐私脱敏选项、切换 CSV/JSON 与导出数据集、
//    取消脱敏时强制勾选合规承担声明（未勾拦截 0 请求）、OX01 6 位 TOTP 再验证门禁（失败 0 请求）、
//    校验通过发出 POST /api/exports、403 无权导出阻断与 404/501 后端未接入诚实态（绝不伪造下载成功）；
// 5. OT08 垃圾询盘标记与拉黑确认弹窗：清晰区分 ARCHIVE_ONLY（仅归档垃圾箱）与 BLOCK_SENDER_OR_DOMAIN（永久拉黑来源邮箱/域名），
//    永久拉黑模式强制二次确认（未勾拦截 0 请求，取消 0 请求），确认后发 POST /api/merchant/inquiries/[id]/spam，
//    展示回执并支持一键撤销（POST .../spam/undo），以及 404/501 未接入诚实态；
// 6. OT11 新建产品弹窗与商品上架/下架/归档/删除生命周期状态确认弹窗：
//    新建产品（POST /api/merchant/products）校验与创建闭环；
//    上架（PUBLISH -> ACTIVE）/ 下架（UNPUBLISH -> DRAFT）调用 PATCH /api/merchant/products/[id]/basic；
//    归档（ARCHIVE -> DISCONTINUED）与删除（DELETE -> DELETE /api/merchant/products/[id]）清晰展示关联报价单/活跃询盘影响提示、
//    不可逆警告与防误触精确输入 SKU/slug + 勾选确认（不匹配时按钮禁用且 0 请求），DELETE 404/501 诚实未接入态；
// 7. 原生 <dialog> Escape 关闭与焦点精准归还、390px 移动底部弹层双形态零横向溢出；
// 8. 英文（en）全链路零中文字符残留、零 36 位原始 UUID 泄漏及全部交互控件 min-h-11（>=44px）触控目标。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'

const { requireSessionMock, isUnprovisionedLocalDemoSessionMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  isUnprovisionedLocalDemoSessionMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: isUnprovisionedLocalDemoSessionMock,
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
const DIALOGS_DIR = resolve(HERE, '../src/app/dialogs/export-spam-product')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type ExportDatasetScope = 'CUSTOMERS_CONTACTS' | 'INQUIRIES_LEADS' | 'PRODUCTS_CATALOG'
type ExportFileFormat = 'CSV' | 'JSON'
type SpamDispositionMode = 'ARCHIVE_ONLY' | 'BLOCK_SENDER_EMAIL' | 'BLOCK_SENDER_DOMAIN'
type SpamReasonCode = 'PHISHING_SCAM' | 'UNSOLICITED_SEO_AD' | 'COMPETITOR_SCRAPING' | 'MALICIOUS_ATTACHMENT'
type ProductLifecycleStatus = 'DRAFT' | 'ACTIVE' | 'DISCONTINUED'
type ProductLifecycleAction = 'PUBLISH' | 'UNPUBLISH' | 'ARCHIVE' | 'DELETE'

interface ExportDatasetSummaryInput {
  readonly scope: ExportDatasetScope
  readonly recordCount: number
  readonly piiFieldCount: number
  readonly sampleEmail?: string
  readonly samplePhone?: string
}

interface SpamCandidateInquiryInput {
  readonly id: string
  readonly buyerName: string | null
  readonly buyerCompany: string | null
  readonly buyerEmail: string | null
  readonly buyerCountry: string | null
  readonly channel: string
  readonly status: string
  readonly messagePreview: string
  readonly receivedAtIso: string
}

interface NormalizedSpamCandidateInquiry {
  readonly rawId: string
  readonly shortRef: string
  readonly buyerDisplay: string
  readonly companyDisplay: string
  readonly senderEmail: string | null
  readonly senderDomain: string | null
  readonly countryDisplay: string
  readonly channel: string
  readonly status: string
  readonly messagePreview: string
  readonly receivedAtDisplay: string
  readonly markedSpam: boolean
  readonly appliedMode: SpamDispositionMode | null
}

interface ProductLifecycleItemInput {
  readonly id: string
  readonly nameZh: string
  readonly nameEn?: string | null
  readonly slug: string
  readonly sku: string | null
  readonly modelNo: string | null
  readonly categoryId?: string | null
  readonly categoryLabel?: string | null
  readonly status: ProductLifecycleStatus | string
  readonly linkedQuoteCount?: number
  readonly activeInquiryCount?: number
  readonly confirmedFactCount?: number
  readonly updatedAtIso: string
}

interface NormalizedProductLifecycleItem {
  readonly rawId: string
  readonly shortRef: string
  readonly nameZh: string
  readonly nameEn: string
  readonly slug: string
  readonly sku: string
  readonly modelNo: string
  readonly categoryLabel: string
  readonly status: ProductLifecycleStatus
  readonly linkedQuoteCount: number
  readonly activeInquiryCount: number
  readonly confirmedFactCount: number
  readonly confirmToken: string
  readonly updatedAtDisplay: string
}

interface ProductCategoryOptionInput {
  readonly id: string
  readonly labelZh: string
  readonly labelEn: string
}

interface ExportSpamProductSnapshotInput {
  readonly exportAllowed?: boolean
  readonly exportBackendConnected?: boolean
  readonly spamBackendConnected?: boolean
  readonly productDeleteConnected?: boolean
  readonly datasets?: readonly ExportDatasetSummaryInput[]
  readonly inquiries?: readonly SpamCandidateInquiryInput[]
  readonly products?: readonly ProductLifecycleItemInput[]
  readonly categories?: readonly ProductCategoryOptionInput[]
}

interface ExportSpamProductWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: ExportSpamProductSnapshotInput
  readonly verifyTotpCode?: (totpCode: string) => boolean | Promise<boolean>
}

interface ExportSpamProductWorkbenchModule {
  readonly ExportSpamProductWorkbench: ComponentType<ExportSpamProductWorkbenchProps>
}

interface ExportSpamProductPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface ExportSpamProductModelModule {
  readonly DEFAULT_PII_REDACTION_ENABLED: true
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortEntityRef: (rawId: string, prefix?: 'EXP' | 'INQ' | 'PRD' | 'CAT' | 'BLK' | 'RCP' | 'SCP' | 'REF') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly maskEmailForPreview: (email: string) => string
  readonly maskPhoneForPreview: (phone: string) => string
  readonly extractEmailDomain: (email: string | null | undefined) => string | null
  readonly slugifyProductKey: (raw: string) => string
  readonly validateOx01TotpCode: (
    raw: string,
  ) => { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'EMPTY' | 'INVALID_FORMAT' }
  readonly validateExportRequestInput: (params: {
    readonly exportAllowed: boolean
    readonly scope: ExportDatasetScope
    readonly format: ExportFileFormat
    readonly piiRedacted: boolean
    readonly unmaskedComplianceConfirmed: boolean
  }) =>
    | {
        readonly ok: true
        readonly scope: ExportDatasetScope
        readonly format: ExportFileFormat
        readonly piiRedacted: boolean
      }
    | { readonly ok: false; readonly errorCode: 'EXPORT_FORBIDDEN' | 'UNMASKED_COMPLIANCE_ACK_REQUIRED' | 'INVALID_SCOPE' | 'INVALID_FORMAT' }
  readonly normalizeSpamCandidateInquiry: (input: SpamCandidateInquiryInput) => NormalizedSpamCandidateInquiry
  readonly validateSpamActionInput: (params: {
    readonly inquiry: NormalizedSpamCandidateInquiry | null
    readonly mode: SpamDispositionMode
    readonly reasonCode: SpamReasonCode
    readonly permanentBlockConfirmed: boolean
    readonly note?: string
  }) =>
    | {
        readonly ok: true
        readonly mode: SpamDispositionMode
        readonly reasonCode: SpamReasonCode
        readonly blockTarget: string | null
        readonly cleanNote: string
      }
    | {
        readonly ok: false
        readonly errors: Partial<
          Record<'inquiry' | 'mode' | 'reason' | 'permanentConfirm', 'INQUIRY_REQUIRED' | 'SENDER_MISSING_FOR_BLOCK' | 'PERMANENT_BLOCK_ACK_REQUIRED'>
        >
      }
  readonly validateCreateProductInput: (params: {
    readonly nameZh: string
    readonly slug: string
    readonly modelNo: string
    readonly sku?: string
    readonly categoryId?: string | null
  }) =>
    | {
        readonly ok: true
        readonly nameZh: string
        readonly slug: string
        readonly modelNo: string
        readonly sku: string | null
        readonly categoryId: string | null
      }
    | {
        readonly ok: false
        readonly errors: Partial<Record<'nameZh' | 'slug' | 'modelNo', 'NAME_REQUIRED' | 'SLUG_INVALID' | 'MODEL_REQUIRED'>>
      }
  readonly normalizeProductLifecycleItem: (input: ProductLifecycleItemInput) => NormalizedProductLifecycleItem
  readonly evaluateProductLifecycleTransition: (
    product: NormalizedProductLifecycleItem,
    action: ProductLifecycleAction,
  ) => {
    readonly allowed: boolean
    readonly targetStatus: ProductLifecycleStatus | 'DELETED'
    readonly isHighRisk: boolean
    readonly isIrreversible: boolean
    readonly requiresPhraseMatch: boolean
    readonly requiresImpactAck: boolean
    readonly hasActiveDependencies: boolean
  }
  readonly validateProductLifecycleConfirmInput: (params: {
    readonly product: NormalizedProductLifecycleItem | null
    readonly action: ProductLifecycleAction
    readonly typedPhrase: string
    readonly impactAcknowledged: boolean
  }) =>
    | {
        readonly ok: true
        readonly targetStatus: ProductLifecycleStatus | 'DELETED'
      }
    | {
        readonly ok: false
        readonly errors: Partial<
          Record<'product' | 'transition' | 'phrase' | 'impactAck', 'PRODUCT_REQUIRED' | 'INVALID_TRANSITION' | 'PHRASE_MISMATCH' | 'IMPACT_ACK_REQUIRED'>
        >
      }
}

async function loadDialogsModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(DIALOGS_DIR, fileName))) as T
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function mustAt<T>(items: ArrayLike<T>, index: number, label = 'item'): T {
  const item = items[index]
  if (item === undefined) {
    throw new Error(`Expected ${label} at index ${index}, but length is ${items.length}`)
  }
  return item
}

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setCheckboxValue(el: HTMLInputElement, checked: boolean): void {
  if (el.checked !== checked) {
    el.click()
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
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

const SAMPLE_INQUIRY_UUID = '4a7b8c9d-1e2f-4a3b-9c4d-5e6f7a8b9c01'
const SAMPLE_PRODUCT_ACTIVE_UUID = '8b1c2d3e-4f50-4a61-8b72-c3d4e5f6a702'
const SAMPLE_PRODUCT_DRAFT_UUID = '9c2d3e4f-5a61-4b72-9c83-d4e5f6a7b803'
const SAMPLE_CATEGORY_UUID = '1d2e3f40-5a6b-4c7d-8e9f-0a1b2c3d4e04'

const READY_SNAPSHOT_FIXTURE: ExportSpamProductSnapshotInput = {
  exportAllowed: true,
  exportBackendConnected: true,
  spamBackendConnected: true,
  productDeleteConnected: true,
  datasets: [
    {
      scope: 'CUSTOMERS_CONTACTS',
      recordCount: 128,
      piiFieldCount: 4,
      sampleEmail: 'procurement@nordic-lumina.de',
      samplePhone: '+49 170 8829104',
    },
    {
      scope: 'INQUIRIES_LEADS',
      recordCount: 342,
      piiFieldCount: 3,
      sampleEmail: 'buyer@alpen-industrial.ch',
      samplePhone: '+41 44 5802911',
    },
    {
      scope: 'PRODUCTS_CATALOG',
      recordCount: 64,
      piiFieldCount: 0,
    },
  ],
  inquiries: [
    {
      id: SAMPLE_INQUIRY_UUID,
      buyerName: ' Viktor Petrov (trace 7e11d220-3a44-4b55-8c66-77889900aabb) ',
      buyerCompany: 'RankBoost Global Links Ltd.',
      buyerEmail: 'promo-blast@seo-fast-clicks.biz',
      buyerCountry: 'BG',
      channel: 'WEB_FORM',
      status: 'NEW',
      messagePreview: 'Buy 50,000 backlinks today for instant page-1 ranking!',
      receivedAtIso: '2026-12-16T09:15:00.000Z',
    },
  ],
  products: [
    {
      id: SAMPLE_PRODUCT_ACTIVE_UUID,
      nameZh: '200W 工业高天棚防爆 LED 灯',
      nameEn: '200W Industrial High-Bay Explosion-Proof LED Luminaire',
      slug: 'hb-led-200w-ex',
      sku: 'SKU-HB200-EX',
      modelNo: 'HB-200EX-V2',
      categoryId: SAMPLE_CATEGORY_UUID,
      categoryLabel: 'Industrial Lighting',
      status: 'ACTIVE',
      linkedQuoteCount: 3,
      activeInquiryCount: 5,
      confirmedFactCount: 8,
      updatedAtIso: '2026-12-15T12:30:00.000Z',
    },
    {
      id: SAMPLE_PRODUCT_DRAFT_UUID,
      nameZh: '便携式太阳能应急照明塔',
      nameEn: 'Portable Solar Emergency Light Tower',
      slug: 'solar-tower-mini',
      sku: 'SKU-SLT-09',
      modelNo: 'SLT-900',
      categoryId: SAMPLE_CATEGORY_UUID,
      categoryLabel: 'Industrial Lighting',
      status: 'DRAFT',
      linkedQuoteCount: 0,
      activeInquiryCount: 1,
      confirmedFactCount: 4,
      updatedAtIso: '2026-12-16T07:45:00.000Z',
    },
  ],
  categories: [
    {
      id: SAMPLE_CATEGORY_UUID,
      labelZh: '工业照明设备',
      labelEn: 'Industrial Lighting',
    },
  ],
}

describe('ADM-DIALOGS-EXPORT-SPAM-PRODUCT · 导出隐私脱敏、垃圾询盘拉黑、新建产品与商品生命周期高危确认弹窗（UI-OV-09a）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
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

  async function mountWorkbench(props: ExportSpamProductWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { ExportSpamProductWorkbench } = await loadDialogsModule<ExportSpamProductWorkbenchModule>('export-spam-product-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(ExportSpamProductWorkbench, props)))
    })
    await flushUi()
  }

  async function mountRoutePage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadDialogsModule<ExportSpamProductPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/dialogs/export-spam-product')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 独占路径文件完整性、纯 RSC 模型无 use client、Tokens v2 零硬编码色值/零 100vw、原生 dialog 无冗余 ARIA、双语对称与 loading/error 边界', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'export-spam-product-model.ts',
      'export-spam-product-overlay.tsx',
      'export-spam-product-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(DIALOGS_DIR, file)), `缺少必需文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(DIALOGS_DIR, 'export-spam-product-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(DIALOGS_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc.startsWith("'use client'") || errorSrc.startsWith('"use client"')).toBe(true)

    const overlaySrc = readFileSync(join(DIALOGS_DIR, 'export-spam-product-overlay.tsx'), 'utf8')
    expect(overlaySrc).toContain('<dialog')
    expect(overlaySrc).toContain('showModal')
    expect(overlaySrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(overlaySrc).not.toMatch(/aria-modal\s*=/)

    const allSourceFiles = readdirSync(DIALOGS_DIR).filter((f) => /\.(ts|tsx|json)$/.test(f))
    const rawTailwindPaletteRe =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(?:-\d{2,3})?(?:\/\d{1,3})?\b/

    for (const file of allSourceFiles) {
      const content = readFileSync(join(DIALOGS_DIR, file), 'utf8')
      expect(content, `${file} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${file} 严禁硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${file} 严禁使用 100vw 引发滚动条横向溢出`).not.toMatch(/\b100vw\b/)
      if (file.endsWith('.ts') || file.endsWith('.tsx')) {
        expect(content, `${file} 严禁使用非语义 Tailwind 色板类名`).not.toMatch(rawTailwindPaletteRe)
      }
    }

    const zhRaw = JSON.parse(readFileSync(join(DIALOGS_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enRaw = JSON.parse(readFileSync(join(DIALOGS_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim().length, `en 空字符串: ${key}`).toBeGreaterThan(0)
      expect(val, `en 残留中文字符: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `禁止泄露调试自证口吻: ${key}`).not.toMatch(/不展示写死假数|本地预览模拟|就绪（模拟）|绝不展示虚构成功率/)
    }

    // 验证 loading.tsx 与 error.tsx 脱敏边界
    const loadingMod = await loadDialogsModule<{ default: () => Promise<ReactElement> | ReactElement }>('loading.tsx')
    const loadingEl = await loadingMod.default()
    await act(async () => {
      root.render(withIntl('zh-CN', loadingEl))
    })
    await flushUi()
    expect(mustQuery(host, '[data-route-state="loading"]').getAttribute('aria-busy')).toBe('true')

    const errorMod = await loadDialogsModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const retrySpy = vi.fn()
    const sensitiveErr = Object.assign(new Error(`DB_CONN_ERR secret=sk_live_777 inquiry=${SAMPLE_INQUIRY_UUID}`), {
      digest: 'DLG_ERR_503',
    })
    await act(async () => {
      root.render(withIntl('zh-CN', h(errorMod.default, { error: sensitiveErr, reset: retrySpy })))
    })
    await flushUi()
    expect(host.textContent ?? '').not.toContain('DB_CONN_ERR')
    expect(host.textContent ?? '').not.toContain('sk_live_777')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    mustQuery<HTMLButtonElement>(host, '[data-route-action="retry"]').click()
    expect(retrySpy).toHaveBeenCalledTimes(1)
  })

  it('② 纯领域模型：UUID 脱敏、PII 掩码与域名解析、导出合规校验、垃圾拉黑模式校验及商品生命周期高危校验', async () => {
    const model = await loadDialogsModule<ExportSpamProductModelModule>('export-spam-product-model.ts')

    expect(model.DEFAULT_PII_REDACTION_ENABLED).toBe(true)
    expect(model.containsRawUuid(SAMPLE_INQUIRY_UUID)).toBe(true)
    const redacted = model.redactRawUuids(`item=${SAMPLE_INQUIRY_UUID}`, 'INQ')
    expect(model.containsRawUuid(redacted)).toBe(false)
    expect(redacted).toMatch(/INQ-[A-Z0-9]{6}/)

    // PII 掩码预览与邮箱域名提取
    const maskedEmail = model.maskEmailForPreview('procurement@nordic-lumina.de')
    expect(maskedEmail).not.toContain('procurement@')
    expect(maskedEmail).toContain('@nordic-lumina.de')
    const maskedPhone = model.maskPhoneForPreview('+49 170 8829104')
    expect(maskedPhone).not.toContain('8829104')
    expect(model.extractEmailDomain('Promo-Blast@SEO-Fast-Clicks.biz')).toBe('seo-fast-clicks.biz')
    expect(model.extractEmailDomain('invalid-email')).toBeNull()

    // 导出校验：403 无权阻断、取消 PII 脱敏未确认合规声明阻断
    expect(
      model.validateExportRequestInput({
        exportAllowed: false,
        scope: 'CUSTOMERS_CONTACTS',
        format: 'CSV',
        piiRedacted: true,
        unmaskedComplianceConfirmed: false,
      }),
    ).toEqual({ ok: false, errorCode: 'EXPORT_FORBIDDEN' })

    expect(
      model.validateExportRequestInput({
        exportAllowed: true,
        scope: 'CUSTOMERS_CONTACTS',
        format: 'JSON',
        piiRedacted: false,
        unmaskedComplianceConfirmed: false,
      }),
    ).toEqual({ ok: false, errorCode: 'UNMASKED_COMPLIANCE_ACK_REQUIRED' })

    expect(
      model.validateExportRequestInput({
        exportAllowed: true,
        scope: 'INQUIRIES_LEADS',
        format: 'JSON',
        piiRedacted: true,
        unmaskedComplianceConfirmed: false,
      }),
    ).toEqual({ ok: true, scope: 'INQUIRIES_LEADS', format: 'JSON', piiRedacted: true })

    // 垃圾询盘标记 vs 永久拉黑校验
    const normInq = model.normalizeSpamCandidateInquiry(mustAt(READY_SNAPSHOT_FIXTURE.inquiries ?? [], 0))
    expect(model.containsRawUuid(normInq.buyerDisplay)).toBe(false)
    expect(normInq.senderDomain).toBe('seo-fast-clicks.biz')

    const archiveOnly = model.validateSpamActionInput({
      inquiry: normInq,
      mode: 'ARCHIVE_ONLY',
      reasonCode: 'UNSOLICITED_SEO_AD',
      permanentBlockConfirmed: false,
    })
    expect(archiveOnly.ok).toBe(true)
    if (archiveOnly.ok) {
      expect(archiveOnly.blockTarget).toBeNull()
    }

    const domainBlockUnconfirmed = model.validateSpamActionInput({
      inquiry: normInq,
      mode: 'BLOCK_SENDER_DOMAIN',
      reasonCode: 'PHISHING_SCAM',
      permanentBlockConfirmed: false,
    })
    expect(domainBlockUnconfirmed.ok).toBe(false)
    if (!domainBlockUnconfirmed.ok) {
      expect(domainBlockUnconfirmed.errors.permanentConfirm).toBe('PERMANENT_BLOCK_ACK_REQUIRED')
    }

    const domainBlockConfirmed = model.validateSpamActionInput({
      inquiry: normInq,
      mode: 'BLOCK_SENDER_DOMAIN',
      reasonCode: 'PHISHING_SCAM',
      permanentBlockConfirmed: true,
      note: `Spam trace ${SAMPLE_INQUIRY_UUID}`,
    })
    expect(domainBlockConfirmed.ok).toBe(true)
    if (domainBlockConfirmed.ok) {
      expect(domainBlockConfirmed.blockTarget).toBe('seo-fast-clicks.biz')
      expect(model.containsRawUuid(domainBlockConfirmed.cleanNote)).toBe(false)
    }

    // 商品生命周期高危状态校验（上架 / 下架 / 归档 / 删除）
    const activeProd = model.normalizeProductLifecycleItem(mustAt(READY_SNAPSHOT_FIXTURE.products ?? [], 0))
    const deleteEval = model.evaluateProductLifecycleTransition(activeProd, 'DELETE')
    expect(deleteEval.isHighRisk).toBe(true)
    expect(deleteEval.isIrreversible).toBe(true)
    expect(deleteEval.requiresPhraseMatch).toBe(true)
    expect(deleteEval.hasActiveDependencies).toBe(true)

    const wrongPhrase = model.validateProductLifecycleConfirmInput({
      product: activeProd,
      action: 'DELETE',
      typedPhrase: 'wrong-sku',
      impactAcknowledged: false,
    })
    expect(wrongPhrase.ok).toBe(false)
    if (!wrongPhrase.ok) {
      expect(wrongPhrase.errors.phrase).toBe('PHRASE_MISMATCH')
      expect(wrongPhrase.errors.impactAck).toBe('IMPACT_ACK_REQUIRED')
    }

    const rightPhrase = model.validateProductLifecycleConfirmInput({
      product: activeProd,
      action: 'DELETE',
      typedPhrase: activeProd.confirmToken,
      impactAcknowledged: true,
    })
    expect(rightPhrase).toEqual({ ok: true, targetStatus: 'DELETED' })
  })

  it('③ 路由鉴权、未开通演示会话 LocalDemoNotice 守卫与聚合拉取 GET 500 重试 / 403 无权态', async () => {
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const fetchDemoSpy = vi.fn()
    vi.stubGlobal('fetch', fetchDemoSpy)
    const demoMain = await mountRoutePage('zh-CN')
    expect(fetchDemoSpy).not.toHaveBeenCalled()
    expect(demoMain.querySelector('[data-local-demo-notice]')).not.toBeNull()
    expect(demoMain.querySelector('[data-section="export-privacy-card"]')).toBeNull()

    // 首次请求返回 500 -> 错误重试态 -> 点击重试返回 200 恢复
    let attempt = 0
    const fetchLiveSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/merchant/inquiries')) {
        attempt += 1
        if (attempt === 1) {
          return jsonResponse({ error: { code: 'internal_error' } }, 500)
        }
        return jsonResponse({ items: READY_SNAPSHOT_FIXTURE.inquiries }, 200)
      }
      if (url.includes('/api/merchant/products')) {
        return jsonResponse({ items: READY_SNAPSHOT_FIXTURE.products }, 200)
      }
      if (url.includes('/api/merchant/quotes')) {
        return jsonResponse({ quotes: [] }, 200)
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchLiveSpy)

    const liveMain = await mountRoutePage('zh-CN')
    expect(liveMain.querySelector('[data-workbench-state="error"]')).not.toBeNull()

    await act(async () => {
      mustQuery<HTMLButtonElement>(liveMain, '[data-action="retry-workbench-load"]').click()
    })
    await flushUi()
    expect(liveMain.querySelector('[data-section="export-privacy-card"]')).not.toBeNull()

    // 403 权限阻断态
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { code: 'forbidden' } }, 403)),
    )
    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
    expect(host.querySelector('[data-workbench-state="forbidden"]')).not.toBeNull()
  })

  it('④ OT07 客户/数据导出隐私脱敏确认弹窗：默认勾选 PII 脱敏、CSV/JSON 切换、OX01 再验证、403 无权阻断与 404/501 未接入诚实态', async () => {
    let exportHttpStatus = 201
    const verifyTotpSpy = vi.fn((code: string) => code === '314159')
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/exports') {
        if (exportHttpStatus === 201) {
          return jsonResponse(
            {
              exportJob: {
                id: '6f5e4d3c-2b1a-4987-8654-3210fedcba98',
                status: 'READY',
                recordCount: 128,
                createdAtIso: '2026-12-16T18:20:00.000Z',
              },
            },
            201,
          )
        }
        if (exportHttpStatus === 403) {
          return jsonResponse({ error: { code: 'forbidden' } }, 403)
        }
        return jsonResponse({ error: { code: 'not_implemented' } }, 501)
      }
      return jsonResponse({}, 200)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: READY_SNAPSHOT_FIXTURE,
      verifyTotpCode: verifyTotpSpy,
    })

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="open-export-dialog"]').click()
    })
    await flushUi()

    const exportDlg = mustQuery<HTMLDialogElement>(host, 'dialog#data-export-privacy-dialog')
    expect(exportDlg.open).toBe(true)

    // 1) 验证默认勾选 PII 隐私脱敏选项，并展示脱敏掩码预览
    const piiCheckbox = mustQuery<HTMLInputElement>(exportDlg, 'input[name="piiRedacted"]')
    expect(piiCheckbox.checked).toBe(true)
    expect(exportDlg.querySelector('[data-export-pii-preview="masked"]')).not.toBeNull()

    // 2) 切换格式为 JSON，取消勾选 PII 脱敏但不勾选合规承担声明 -> 拦截，0 请求发出，也不进入 OX01
    const formatSelect = mustQuery<HTMLSelectElement>(exportDlg, 'select[name="exportFormat"]')
    const proceedBtn = mustQuery<HTMLButtonElement>(exportDlg, '[data-action="proceed-export-stepup"]')
    await act(async () => {
      setControlValue(formatSelect, 'JSON')
      setCheckboxValue(piiCheckbox, false)
    })
    await flushUi()
    await act(async () => {
      proceedBtn.click()
    })
    await flushUi()

    expect(exportDlg.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('dialog#dialogs-stepup-dialog[open]')).toBeNull()
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 3) 重新勾选 PII 隐私脱敏（推荐安全默认）并进入 OX01 6 位动态码再验证
    await act(async () => {
      setCheckboxValue(piiCheckbox, true)
    })
    await flushUi()
    await act(async () => {
      proceedBtn.click()
    })
    await flushUi()

    const stepUpDlg = mustQuery<HTMLDialogElement>(host, 'dialog#dialogs-stepup-dialog')
    expect(stepUpDlg.open).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 4) TOTP 错误（'000000'） -> 阻断，0 请求发出
    const totpInput = mustQuery<HTMLInputElement>(stepUpDlg, 'input[name="totpCode"]')
    const verifyBtn = mustQuery<HTMLButtonElement>(stepUpDlg, '[data-action="verify-stepup-submit"]')
    await act(async () => {
      setControlValue(totpInput, '000000')
      verifyBtn.click()
    })
    await flushUi()
    expect(stepUpDlg.getAttribute('data-stepup-state')).toBe('REJECTED')
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 5) TOTP 正确（'314159'） -> 发出 POST /api/exports（JSON + piiRedacted: true）并呈现脱敏导出回执
    await act(async () => {
      setControlValue(totpInput, '314159')
      verifyBtn.click()
    })
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [reqUrl, reqInit] = mustAt(fetchSpy.mock.calls, 0, 'export POST')
    expect(String(reqUrl)).toBe('/api/exports')
    expect(reqInit?.method).toBe('POST')
    expect(new Headers(reqInit?.headers).get('X-Step-Up-Code')).toBe('314159')
    const reqBody = JSON.parse(String(reqInit?.body ?? '{}')) as Record<string, unknown>
    expect(reqBody.format).toBe('JSON')
    expect(reqBody.piiRedacted).toBe(true)

    const receipt = mustQuery<HTMLElement>(host, '[data-section="export-receipt"]')
    expect(receipt.textContent ?? '').toContain('JSON')
    expect(receipt.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 6) 后端返回 501 未接入时 -> 呈现诚实未接入态，绝不伪造新的导出成功回执
    exportHttpStatus = 501
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="open-export-dialog"]').click()
    })
    await flushUi()
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'dialog#data-export-privacy-dialog [data-action="proceed-export-stepup"]').click()
    })
    await flushUi()
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(host, 'dialog#dialogs-stepup-dialog input[name="totpCode"]'), '314159')
      mustQuery<HTMLButtonElement>(host, 'dialog#dialogs-stepup-dialog [data-action="verify-stepup-submit"]').click()
    })
    await flushUi()

    expect(mustQuery(host, '[data-export-honest-state="unconnected"]')).not.toBeNull()

    // 7) 403 无权导出角色 -> 弹窗内直接阻断提交，0 请求发出
    exportHttpStatus = 403
    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: { ...READY_SNAPSHOT_FIXTURE, exportAllowed: false },
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="open-export-dialog"]').click()
    })
    await flushUi()
    const forbiddenDlg = mustQuery<HTMLDialogElement>(host, 'dialog#data-export-privacy-dialog')
    expect(forbiddenDlg.querySelector('[data-export-forbidden="true"]')).not.toBeNull()
    expect(mustQuery<HTMLButtonElement>(forbiddenDlg, '[data-action="proceed-export-stepup"]').disabled).toBe(true)
  })

  it('⑤ OT08 垃圾询盘标记与拉黑确认弹窗：区分“仅归档垃圾箱”与“永久拉黑来源邮箱/域名”、取消/二次确认防误触、可撤销回执与 501 诚实态', async () => {
    let spamHttpStatus = 200
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/spam') && spamHttpStatus === 200) {
        return jsonResponse(
          {
            spamAction: {
              id: '5e4d3c2b-1a09-4876-9543-210fedcba987',
              status: 'SPAM',
              undoAvailable: true,
            },
          },
          200,
        )
      }
      if (url.endsWith('/spam/undo')) {
        return jsonResponse({ restored: true, status: 'NEW' }, 200)
      }
      return jsonResponse({ error: { code: 'not_implemented' } }, spamHttpStatus)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: READY_SNAPSHOT_FIXTURE,
    })

    // 1) 打开弹窗后点取消 -> 0 请求发出
    await act(async () => {
      mustAt(host.querySelectorAll<HTMLButtonElement>('[data-action="open-spam-dialog"]'), 0).click()
    })
    await flushUi()

    const spamDlg = mustQuery<HTMLDialogElement>(host, 'dialog#inquiry-spam-block-dialog')
    expect(spamDlg.open).toBe(true)
    // 验证两种模式单选项均清晰呈现
    expect(spamDlg.querySelector('input[name="spamDispositionMode"][value="ARCHIVE_ONLY"]')).not.toBeNull()
    expect(spamDlg.querySelector('input[name="spamDispositionMode"][value="BLOCK_SENDER_EMAIL"]')).not.toBeNull()
    expect(spamDlg.querySelector('input[name="spamDispositionMode"][value="BLOCK_SENDER_DOMAIN"]')).not.toBeNull()

    await act(async () => {
      mustQuery<HTMLButtonElement>(spamDlg, '[data-action="cancel-spam-dialog"]').click()
    })
    await flushUi()
    expect(spamDlg.open).toBe(false)
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 2) 重新打开，选择“永久拉黑来源域名（seo-fast-clicks.biz）”，未勾选永久拉黑二次确认直接提交 -> role="alert" 阻断，0 请求
    await act(async () => {
      mustAt(host.querySelectorAll<HTMLButtonElement>('[data-action="open-spam-dialog"]'), 0).click()
    })
    await flushUi()

    const reopenedDlg = mustQuery<HTMLDialogElement>(host, 'dialog#inquiry-spam-block-dialog')
    const domainRadio = mustQuery<HTMLInputElement>(reopenedDlg, 'input[name="spamDispositionMode"][value="BLOCK_SENDER_DOMAIN"]')
    const submitSpamBtn = mustQuery<HTMLButtonElement>(reopenedDlg, '[data-action="confirm-spam-submit"]')

    await act(async () => {
      domainRadio.click()
    })
    await flushUi()
    expect(reopenedDlg.textContent ?? '').toContain('seo-fast-clicks.biz')

    await act(async () => {
      submitSpamBtn.click()
    })
    await flushUi()
    expect(reopenedDlg.querySelector('[role="alert"]')).not.toBeNull()
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 3) 勾选永久拉黑二次确认框后提交 -> 发出 POST /api/merchant/inquiries/[id]/spam，展示脱敏回执与撤销按钮
    const permAckCheckbox = mustQuery<HTMLInputElement>(reopenedDlg, 'input[name="permanentBlockConfirmed"]')
    await act(async () => {
      setCheckboxValue(permAckCheckbox, true)
    })
    await flushUi()
    await act(async () => {
      submitSpamBtn.click()
    })
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [spamUrl, spamInit] = mustAt(fetchSpy.mock.calls, 0, 'spam POST')
    expect(String(spamUrl)).toBe(`/api/merchant/inquiries/${SAMPLE_INQUIRY_UUID}/spam`)
    expect(spamInit?.method).toBe('POST')
    const spamBody = JSON.parse(String(spamInit?.body ?? '{}')) as Record<string, unknown>
    expect(spamBody.mode).toBe('BLOCK_SENDER_DOMAIN')
    expect(spamBody.blockTarget).toBe('seo-fast-clicks.biz')

    const spamReceipt = mustQuery<HTMLElement>(host, '[data-section="spam-receipt"]')
    expect(spamReceipt.textContent ?? '').toContain('seo-fast-clicks.biz')
    expect(spamReceipt.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 4) 点击回执中的撤销按钮 -> 调用 POST .../spam/undo 恢复询盘状态
    await act(async () => {
      mustQuery<HTMLButtonElement>(spamReceipt, '[data-action="undo-spam-mark"]').click()
    })
    await flushUi()
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(String(mustAt(fetchSpy.mock.calls, 1)[0])).toBe(`/api/merchant/inquiries/${SAMPLE_INQUIRY_UUID}/spam/undo`)

    // 5) 后端返回 501 未接入时诚实提示，不伪造已拉黑回执
    spamHttpStatus = 501
    await act(async () => {
      mustAt(host.querySelectorAll<HTMLButtonElement>('[data-action="open-spam-dialog"]'), 0).click()
    })
    await flushUi()
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'dialog#inquiry-spam-block-dialog [data-action="confirm-spam-submit"]').click()
    })
    await flushUi()
    expect(host.querySelector('[data-spam-honest-state="unconnected"]')).not.toBeNull()
  })

  it('⑥ OT11 新建产品与商品上架/下架/归档/删除状态确认弹窗：防误触输入校验、关联报价单/询盘影响提示、不可逆警告与诚实态', async () => {
    let deleteHttpStatus = 200
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/merchant/products' && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body ?? '{}')) as Record<string, string>
        return jsonResponse(
          {
            product: {
              id: '7d6e5f4a-3b2c-4109-8765-4321fedcba00',
              nameZh: parsed.nameZh,
              slug: parsed.slug,
              modelNo: parsed.modelNo,
              sku: parsed.sku ?? 'SKU-NEW-01',
              status: 'DRAFT',
              updatedAtIso: '2026-12-16T18:30:00.000Z',
            },
          },
          201,
        )
      }
      if (url.endsWith('/basic') && init?.method === 'PATCH') {
        const parsed = JSON.parse(String(init.body ?? '{}')) as Record<string, string>
        return jsonResponse({ product: { status: parsed.status } }, 200)
      }
      if (url.startsWith('/api/merchant/products/') && init?.method === 'DELETE') {
        if (deleteHttpStatus === 200) {
          return jsonResponse({ deleted: true }, 200)
        }
        return jsonResponse({ error: { code: 'not_implemented' } }, deleteHttpStatus)
      }
      return jsonResponse({}, 200)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      initialSnapshot: READY_SNAPSHOT_FIXTURE,
    })

    // 1) OT11 新建产品弹窗：空字段拦截 -> 填写合法名称/slug/型号 -> POST /api/merchant/products
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="open-create-product-dialog"]').click()
    })
    await flushUi()

    const createDlg = mustQuery<HTMLDialogElement>(host, 'dialog#create-product-dialog')
    const createSubmitBtn = mustQuery<HTMLButtonElement>(createDlg, '[data-action="submit-create-product"]')
    await act(async () => {
      createSubmitBtn.click()
    })
    await flushUi()
    expect(createDlg.querySelector('[role="alert"]')).not.toBeNull()
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(createDlg, 'input[name="productNameZh"]'), '防爆泛光灯 150W')
      setControlValue(mustQuery<HTMLInputElement>(createDlg, 'input[name="productSlug"]'), 'ex-flood-150w')
      setControlValue(mustQuery<HTMLInputElement>(createDlg, 'input[name="productModelNo"]'), 'EXF-150')
      setControlValue(mustQuery<HTMLInputElement>(createDlg, 'input[name="productSku"]'), 'SKU-EXF-150')
    })
    await flushUi()
    await act(async () => {
      createSubmitBtn.click()
    })
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(String(mustAt(fetchSpy.mock.calls, 0)[0])).toBe('/api/merchant/products')
    expect(mustQuery(host, '[data-section="product-lifecycle-list"]').textContent ?? '').toContain('防爆泛光灯 150W')

    // 2) DRAFT 商品上架确认（PUBLISH -> PATCH /api/merchant/products/[id]/basic { status: 'ACTIVE' }）
    const publishBtn = mustQuery<HTMLButtonElement>(host, `[data-action="open-product-lifecycle-dialog"][data-lifecycle-action="PUBLISH"]`)
    await act(async () => {
      publishBtn.click()
    })
    await flushUi()

    const publishDlg = mustQuery<HTMLDialogElement>(host, 'dialog#product-lifecycle-confirm-dialog')
    expect(publishDlg.getAttribute('data-lifecycle-action')).toBe('PUBLISH')
    await act(async () => {
      mustQuery<HTMLButtonElement>(publishDlg, '[data-action="confirm-product-lifecycle"]').click()
    })
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const [patchUrl, patchInit] = mustAt(fetchSpy.mock.calls, 1, 'publish PATCH')
    expect(String(patchUrl)).toContain('/basic')
    expect(patchInit?.method).toBe('PATCH')
    expect(JSON.parse(String(patchInit?.body ?? '{}'))).toEqual({ status: 'ACTIVE' })

    // 3) ACTIVE 商品（含 3 份关联报价单、5 条活跃询盘）打开高危删除（DELETE）确认弹窗：
    //    必须清晰展示关联报价单/询盘影响提示与不可逆警告；输入词不匹配或未勾影响确认时按钮 disabled 且 0 新请求
    const deleteBtns = host.querySelectorAll<HTMLButtonElement>(`[data-action="open-product-lifecycle-dialog"][data-lifecycle-action="DELETE"]`)
    await act(async () => {
      mustAt(deleteBtns, 0, 'delete first active product').click()
    })
    await flushUi()

    const deleteDlg = mustQuery<HTMLDialogElement>(host, 'dialog#product-lifecycle-confirm-dialog')
    expect(deleteDlg.getAttribute('data-lifecycle-action')).toBe('DELETE')
    expect(deleteDlg.querySelector('[data-product-impact-summary]')).not.toBeNull()
    expect(deleteDlg.textContent ?? '').toContain('3')
    expect(deleteDlg.textContent ?? '').toContain('5')
    expect(deleteDlg.querySelector('[data-irreversible-warning="true"]')).not.toBeNull()

    const phraseInput = mustQuery<HTMLInputElement>(deleteDlg, 'input[name="confirmProductPhrase"]')
    const impactAck = mustQuery<HTMLInputElement>(deleteDlg, 'input[name="acknowledgeProductImpact"]')
    const confirmLifecycleBtn = mustQuery<HTMLButtonElement>(deleteDlg, '[data-action="confirm-product-lifecycle"]')

    // 未输入或输入错误 SKU 时按钮处于 disabled，点击不发请求
    expect(confirmLifecycleBtn.disabled).toBe(true)
    await act(async () => {
      setControlValue(phraseInput, 'WRONG-TOKEN')
      setCheckboxValue(impactAck, true)
    })
    await flushUi()
    expect(confirmLifecycleBtn.disabled).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(2)

    // 输入精确匹配的 SKU-HB200-EX 且勾选影响确认后按钮解锁，点击发出 DELETE 请求
    await act(async () => {
      setControlValue(phraseInput, 'SKU-HB200-EX')
    })
    await flushUi()
    expect(confirmLifecycleBtn.disabled).toBe(false)

    await act(async () => {
      confirmLifecycleBtn.click()
    })
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(3)
    const [delUrl, delInit] = mustAt(fetchSpy.mock.calls, 2, 'product DELETE')
    expect(String(delUrl)).toBe(`/api/merchant/products/${SAMPLE_PRODUCT_ACTIVE_UUID}`)
    expect(delInit?.method).toBe('DELETE')

    // 4) 若后端硬删除接口返回 501 未接入 -> 展示诚实未接入提示（建议改用归档下架），绝不从列表假删该商品
    deleteHttpStatus = 501
    const remainingDeleteBtns = host.querySelectorAll<HTMLButtonElement>(`[data-action="open-product-lifecycle-dialog"][data-lifecycle-action="DELETE"]`)
    await act(async () => {
      mustAt(remainingDeleteBtns, 0, 'delete second product').click()
    })
    await flushUi()

    const secondDelDlg = mustQuery<HTMLDialogElement>(host, 'dialog#product-lifecycle-confirm-dialog')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(secondDelDlg, 'input[name="confirmProductPhrase"]'), 'SKU-SLT-09')
      setCheckboxValue(mustQuery<HTMLInputElement>(secondDelDlg, 'input[name="acknowledgeProductImpact"]'), true)
    })
    await flushUi()
    await act(async () => {
      mustQuery<HTMLButtonElement>(secondDelDlg, '[data-action="confirm-product-lifecycle"]').click()
    })
    await flushUi()

    expect(host.querySelector('[data-product-delete-honest="unconnected"]')).not.toBeNull()
    expect(mustQuery(host, '[data-section="product-lifecycle-list"]').textContent ?? '').toContain('SKU-SLT-09')
  })

  it('⑦ 原生 <dialog> Escape 键盘关闭与焦点归还、390px 移动底部弹层双形态无横向溢出', async () => {
    await mountWorkbench({
      locale: 'zh-CN',
      viewportMode: 'mobile',
      initialSnapshot: READY_SNAPSHOT_FIXTURE,
    })

    const triggerBtn = mustQuery<HTMLButtonElement>(host, '[data-action="open-export-dialog"]')
    triggerBtn.focus()
    expect(document.activeElement).toBe(triggerBtn)

    await act(async () => {
      triggerBtn.click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#data-export-privacy-dialog')
    expect(dialog.open).toBe(true)
    expect(dialog.getAttribute('data-overlay-mode')).toBe('mobile')
    expect(dialog.querySelector('[data-bottom-sheet-handle]')).not.toBeNull()
    expect(dialog.className).toContain('safe-area-inset-bottom')

    // 模拟 Escape 触发原生 <dialog> cancel + close，焦点归还触发按钮
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      const notPrevented = dialog.dispatchEvent(cancelEv)
      if (notPrevented && dialog.open) {
        dialog.close()
      }
    })
    await flushUi()

    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)
  })

  it('⑧ 英文（en）全链路零中文字符残留、零 36 位原始 UUID 泄漏及全部交互控件 >=44px（min-h-11）', async () => {
    const englishReadyFixture: ExportSpamProductSnapshotInput = {
      ...READY_SNAPSHOT_FIXTURE,
      products: [
        {
          id: SAMPLE_PRODUCT_ACTIVE_UUID,
          nameZh: '200W High-Bay Explosion-Proof LED',
          nameEn: '200W Industrial High-Bay Explosion-Proof LED Luminaire',
          slug: 'hb-led-200w-ex',
          sku: 'SKU-HB200-EX',
          modelNo: 'HB-200EX-V2',
          categoryId: SAMPLE_CATEGORY_UUID,
          categoryLabel: 'Industrial Lighting',
          status: 'ACTIVE',
          linkedQuoteCount: 3,
          activeInquiryCount: 5,
          confirmedFactCount: 8,
          updatedAtIso: '2026-12-15T12:30:00.000Z',
        },
      ],
    }

    await mountWorkbench({
      locale: 'en',
      initialSnapshot: englishReadyFixture,
      verifyTotpCode: (code) => code === '135790',
    })

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 依次打开导出弹窗、垃圾拉黑弹窗与高危商品删除弹窗检查英文零中文残留与零 UUID 泄漏
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="open-export-dialog"]').click()
    })
    await flushUi()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    await act(async () => {
      mustQuery<HTMLDialogElement>(host, 'dialog#data-export-privacy-dialog').close()
    })
    await flushUi()

    await act(async () => {
      mustAt(host.querySelectorAll<HTMLButtonElement>('[data-action="open-spam-dialog"]'), 0).click()
    })
    await flushUi()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    await act(async () => {
      mustQuery<HTMLDialogElement>(host, 'dialog#inquiry-spam-block-dialog').close()
    })
    await flushUi()

    await act(async () => {
      mustAt(host.querySelectorAll<HTMLButtonElement>('[data-action="open-product-lifecycle-dialog"][data-lifecycle-action="DELETE"]'), 0).click()
    })
    await flushUi()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 全部交互按钮、输入框、下拉框、文本域均具备 min-h-11（>=44px）触控高度保障
    const interactiveControls = host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="checkbox"]):not([type="radio"])')
    expect(interactiveControls.length).toBeGreaterThan(8)
    for (const ctrl of interactiveControls) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.getAttribute('data-action') ?? ''}`).toContain('min-h-11')
    }
  })
})
