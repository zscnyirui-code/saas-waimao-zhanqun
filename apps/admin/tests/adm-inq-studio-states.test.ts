// @vitest-environment happy-dom
// ADM-INQ-STUDIO-STATES（J2-03 测试先行与一次性锁定 · 对应询盘回复工作台专页）：
// 1. 独占路径 apps/admin/src/app/inquiries/studio/** 完备性、纯同构模型零 'use client'、Tokens v2 零硬编码色值/零 100vw、
//    原生 <dialog> + showModal() + aria-labelledby 零冗余 role="dialog"/aria-modal、中英双语键集 100% 递归对称与零内部规格/画框编号；
// 2. 三大真实业务动作闭环（未选中询盘时全部 disabled 且 0 请求，选中可写询盘后真实发请求）：
//    - 「编辑草稿」进入可编辑双语草稿区并提交 PUT /api/merchant/inquiries/:id/reply-draft；
//    - 「批准发送」提交 POST /api/merchant/inquiries/:id/reply-send（发信通道未配置时诚实展示“已入发送队列（发信通道尚未配置）”，绝不伪造“已送达”）；
//    - 「生成报价」提交 POST /api/merchant/inquiries/:id/quote-drafts，成功后跳转 /quotes?quote=<id>；
// 3. 完整 10 个询盘子状态（data-inq-state 驱动）：spam、quarantine、converted_quote、internal_note（PATCH /api/merchant/inquiries/:id）、
//    attachment_preview、needs_approval、blocked（拦截原因与修改建议、「改写后再发」与「转人工处理」，焦点自动移至拦截卡片标题）、
//    send_failed_retry（失败保留草稿重试）、sent_receipt、readonly_non_assignee（非负责人只读态且 0 写操作入口）；
// 4. 分渠道送达恢复（GET /api/merchant/inquiries/:id/deliveries 列表、重试与空数据诚实空态）与生命周期/「超时提醒已升级」事件时间线（GET /api/merchant/inquiries/:id/events）；
// 5. RSC page.tsx / loading.tsx / error.tsx 四态守卫、36 位 UUID 全量脱敏、min-h-11（>=44px）与 1440 三栏 / 390 列表详情分屏零横向溢出。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'

const { requireSessionMock, isUnprovisionedLocalDemoSessionMock, routerPushMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  isUnprovisionedLocalDemoSessionMock: vi.fn(),
  routerPushMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: isUnprovisionedLocalDemoSessionMock,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: routerPushMock,
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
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
const ROUTE_DIR = resolve(HERE, '../src/app/inquiries/studio')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type InquiryStudioState =
  | 'spam'
  | 'quarantine'
  | 'converted_quote'
  | 'internal_note'
  | 'attachment_preview'
  | 'needs_approval'
  | 'blocked'
  | 'send_failed_retry'
  | 'sent_receipt'
  | 'readonly_non_assignee'

type InquiryActorRole = 'owner' | 'admin' | 'member' | 'viewer'
type InquiryDeliveryChannel = 'email' | 'in_app' | 'web_push' | 'whatsapp' | 'telegram' | 'wechat' | 'zalo'
type InquiryDeliveryStatus = 'delivered' | 'queued' | 'failed' | 'retrying' | 'unconfigured'
type InquiryShortRefPrefix = 'INQ' | 'DRF' | 'QTE' | 'DLV' | 'EVT' | 'ATT' | 'MBR' | 'REF'

interface InquiryPendingFieldInput {
  readonly key: string
  readonly kind: 'PRICE' | 'LEAD_TIME' | 'CERTIFICATION' | 'OTHER'
  readonly label: string
}

interface InquiryAttachmentInput {
  readonly id: string
  readonly fileName: string
  readonly mimeType?: string | null
  readonly sizeLabel: string
  readonly scanStatus?: 'clean' | 'pending' | 'quarantined' | string
  readonly safeSummary?: string | null
}

interface InquiryReplyDraftInput {
  readonly id: string
  readonly status?: 'DRAFT' | 'NEEDS_APPROVAL' | 'BLOCKED' | 'FAILED' | 'SENT' | string
  readonly tone?: 'SHORT' | 'DETAILED' | 'FOLLOW_UP' | string | null
  readonly language?: string | null
  readonly subject?: string | null
  readonly body?: string | null
  readonly translation?: string | null
  readonly translationLocale?: 'zh-CN' | 'en' | string | null
  readonly pendingFields?: readonly InquiryPendingFieldInput[]
  readonly sentAtIso?: string | null
  readonly channelConfigured?: boolean
  readonly deliveryEnvironment?: 'SANDBOX_QUEUE' | 'LIVE' | string | null
  readonly blockReason?: string | null
  readonly blockSuggestion?: string | null
  readonly failureReason?: string | null
}

interface InquiryDeliveryRecordInput {
  readonly id: string
  readonly channel: InquiryDeliveryChannel | string
  readonly status: InquiryDeliveryStatus | string
  readonly recipientMasked?: string | null
  readonly attempts?: number
  readonly updatedAtIso?: string | null
  readonly failureReason?: string | null
}

interface InquiryLifecycleEventInput {
  readonly id: string
  readonly kind?: string | null
  readonly type?: string | null
  readonly isEscalatedOverdue?: boolean
  readonly escalationLevel?: string | null
  readonly actorDisplay?: string | null
  readonly summary?: string | null
  readonly occurredAtIso?: string | null
}

interface InquiryStudioItemInput {
  readonly id: string
  readonly buyerName?: string | null
  readonly buyerCompany?: string | null
  readonly buyerCountry?: string | null
  readonly buyerEmail?: string | null
  readonly buyerPhone?: string | null
  readonly channel?: string | null
  readonly status?: string | null
  readonly isMine?: boolean
  readonly assigneeDisplay?: string | null
  readonly message?: string | null
  readonly receivedAtIso?: string | null
  readonly piiRedacted?: boolean
  readonly subState?: InquiryStudioState | null
  readonly linkedQuoteId?: string | null
  readonly internalNote?: string | null
  readonly attachments?: readonly InquiryAttachmentInput[]
  readonly draft?: InquiryReplyDraftInput | null
  readonly deliveries?: readonly InquiryDeliveryRecordInput[]
  readonly events?: readonly InquiryLifecycleEventInput[]
}

interface InquiryStudioSnapshotInput {
  readonly actorRole?: InquiryActorRole | string | null
  readonly actorMemberId?: string | null
  readonly channelConfigured?: boolean
  readonly initialSelectedInquiryId?: string | null
  readonly inquiries?: readonly InquiryStudioItemInput[]
}

interface NormalizedInquiryStudioItem {
  readonly id: string
  readonly shortRef: string
  readonly buyerName: string
  readonly buyerCompany: string
  readonly buyerCountry: string
  readonly buyerEmail: string
  readonly buyerPhone: string
  readonly channel: string
  readonly status: string
  readonly isMine: boolean
  readonly assigneeDisplay: string | null
  readonly message: string
  readonly receivedAtIso: string
  readonly piiRedacted: boolean
  readonly subState: InquiryStudioState | null
  readonly linkedQuoteId: string | null
  readonly linkedQuoteShortRef: string | null
  readonly internalNote: string | null
}

interface NormalizedInquiryStudioSnapshot {
  readonly actorRole: InquiryActorRole
  readonly actorMemberShortRef: string | null
  readonly channelConfigured: boolean
  readonly initialSelectedInquiryId: string | null
  readonly inquiries: readonly NormalizedInquiryStudioItem[]
}

interface NormalizedInquiryDeliveryRecord {
  readonly id: string
  readonly shortRef: string
  readonly channel: InquiryDeliveryChannel
  readonly status: InquiryDeliveryStatus
  readonly recipientMasked: string
  readonly attempts: number
  readonly updatedAtIso: string
  readonly failureReason: string | null
}

interface NormalizedInquiryLifecycleEvent {
  readonly id: string
  readonly shortRef: string
  readonly kind: string
  readonly isEscalatedOverdue: boolean
  readonly escalationLevel: string | null
  readonly actorDisplay: string
  readonly summary: string | null
  readonly occurredAtIso: string
}

interface InquiryStudioModelModule {
  readonly INQUIRY_STUDIO_STATES: readonly InquiryStudioState[]
  readonly INQUIRY_ACTOR_ROLES: readonly InquiryActorRole[]
  readonly INQUIRY_API_ENDPOINTS: {
    readonly list: string
    readonly detail: (inquiryId: string) => string
    readonly patchInquiry: (inquiryId: string) => string
    readonly replyDraft: (inquiryId: string) => string
    readonly replySend: (inquiryId: string) => string
    readonly quoteDrafts: (inquiryId: string) => string
    readonly deliveries: (inquiryId: string) => string
    readonly deliveryRetry: (inquiryId: string, deliveryId: string) => string
    readonly events: (inquiryId: string) => string
    readonly quoteWorkbenchHref: (quoteId: string) => string
  }
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: InquiryShortRefPrefix) => string
  readonly toShortInquiryRef: (rawId: string, prefix?: InquiryShortRefPrefix) => string
  readonly buildInquiryStudioScopeKey: (tenantId: string, userId: string, locale: string) => string
  readonly buildIdempotencyKey: (prefix: string, inquiryId: string, seed?: string | number) => string
  readonly normalizeInquiryActorRole: (raw: string | null | undefined) => InquiryActorRole
  readonly normalizeInquiryStudioSnapshot: (input: InquiryStudioSnapshotInput) => NormalizedInquiryStudioSnapshot
  readonly normalizeInquiryDeliveries: (list: readonly InquiryDeliveryRecordInput[] | null | undefined) => readonly NormalizedInquiryDeliveryRecord[]
  readonly normalizeInquiryEvents: (list: readonly InquiryLifecycleEventInput[] | null | undefined) => readonly NormalizedInquiryLifecycleEvent[]
  readonly canActorMutateInquiry: (params: { readonly actorRole: InquiryActorRole; readonly isMine: boolean; readonly forbidden403?: boolean }) => boolean
  readonly resolveInquiryStudioState: (params: {
    readonly inquiry: NormalizedInquiryStudioItem
    readonly actorRole: InquiryActorRole
    readonly forbidden403?: boolean
    readonly activeOverlayState?: 'internal_note' | 'attachment_preview' | null
  }) => InquiryStudioState
  readonly validateReplyDraftInput: (params: {
    readonly subject: string
    readonly body: string
    readonly translation?: string | null
    readonly tone?: 'SHORT' | 'DETAILED' | 'FOLLOW_UP'
    readonly language?: string
    readonly pendingFields?: readonly InquiryPendingFieldInput[]
    readonly locale: EnabledAdminLocale
  }) =>
    | {
        readonly ok: true
        readonly payload: {
          readonly language: string
          readonly tone: 'SHORT' | 'DETAILED' | 'FOLLOW_UP'
          readonly subject: string
          readonly body: string
          readonly translation: string | null
          readonly translationLocale: 'zh-CN' | 'en' | null
          readonly pendingFields: readonly InquiryPendingFieldInput[]
        }
      }
    | { readonly ok: false; readonly code: 'SUBJECT_REQUIRED' | 'BODY_REQUIRED' }
  readonly validateInternalNoteInput: (rawNote: string) => { readonly ok: true; readonly note: string } | { readonly ok: false; readonly code: 'NOTE_REQUIRED' }
  readonly filterStudioInquiries: (
    inquiries: readonly NormalizedInquiryStudioItem[],
    filter: { readonly stateFilter?: 'all' | 'actionable' | 'quoted' | 'flagged'; readonly query?: string },
  ) => readonly NormalizedInquiryStudioItem[]
}

interface InquiryStudioWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: InquiryStudioSnapshotInput | null
  readonly autoFetch?: boolean
  readonly fetchTelemetry?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onNavigate?: (href: string) => void
}

interface InquiryStudioWorkbenchModule {
  readonly InquiryStudioWorkbench: ComponentType<InquiryStudioWorkbenchProps>
  readonly InquiryStudioRoutedWorkbench: ComponentType<Omit<InquiryStudioWorkbenchProps, 'onNavigate'>>
}

interface InquiryStudioPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importRouteModule<T>(relFile: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, relFile)
  return (await import(/* @vite-ignore */ abs)) as T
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

function collectSourceFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectSourceFiles(abs))
    else if (entry.isFile()) results.push(abs)
  }
  return results
}

function setNativeControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  if (descriptor?.set) {
    descriptor.set.call(el, value)
  } else {
    el.value = value
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...extraHeaders,
    },
  })
}

const TENANT_ID = '10101010-2020-4030-8040-505050505000'
const ACTOR_ID = '11111111-2222-4333-8444-555555555501'
const INQ_1_ID = '22222222-3333-4444-8555-666666666602'
const INQ_2_ID = '33333333-4444-4555-8666-777777777703'
const DRAFT_1_ID = '44444444-5555-4666-8777-888888888804'
const QUOTE_1_ID = '55555555-6666-4777-8888-999999999905'
const ATT_1_ID = '66666666-7777-4888-8999-aaaaaaaaaa06'
const DLV_1_ID = '77777777-8888-4999-8aaa-bbbbbbbbbb07'
const DLV_2_ID = '88888888-9999-4aaa-8bbb-cccccccccc08'
const EVT_1_ID = '99999999-aaaa-4bbb-8ccc-dddddddddd09'
const EVT_2_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee10'

function makeEditableInquiry(overrides?: Partial<InquiryStudioItemInput>): InquiryStudioItemInput {
  return {
    id: INQ_1_ID,
    buyerName: 'Claire Dupont',
    buyerCompany: 'Lumiere Nord SAS',
    buyerCountry: 'FR',
    buyerEmail: 'claire.dupont@lumierenord.example',
    buyerPhone: '+33 1 40 20 50 80',
    channel: 'WEBSITE_FORM',
    status: 'IN_PROGRESS',
    isMine: true,
    assigneeDisplay: 'Lin Wei',
    message: 'Need 1,200 pcs IP66 warehouse LED high-bay fixtures with CE/CB reports and FOB Ningbo lead time.',
    receivedAtIso: '2026-12-17T08:30:00.000Z',
    piiRedacted: false,
    attachments: [
      {
        id: ATT_1_ID,
        fileName: 'lumiere-warehouse-spec-v2.pdf',
        mimeType: 'application/pdf',
        sizeLabel: '1.8 MB',
        scanStatus: 'clean',
        safeSummary: '240V 50Hz industrial high-bay luminaire specification sheet (12 pages, macro-free).',
      },
    ],
    draft: {
      id: DRAFT_1_ID,
      status: 'DRAFT',
      tone: 'DETAILED',
      language: 'en',
      subject: 'Re: IP66 Industrial LED High-Bay Fixtures Inquiry',
      body: 'Hello Claire, thank you for your specification sheet. Our IP66 high-bay fixtures carry CE and CB reports.',
      translation: 'Claire 您好，感谢发来规格书，我司 IP66 工矿灯具备 CE 与 CB 报告。',
      translationLocale: 'zh-CN',
      pendingFields: [],
      channelConfigured: false,
      deliveryEnvironment: 'SANDBOX_QUEUE',
    },
    ...overrides,
  }
}

function makeBaseSnapshot(overrides?: Partial<InquiryStudioSnapshotInput>): InquiryStudioSnapshotInput {
  return {
    actorRole: 'member',
    actorMemberId: ACTOR_ID,
    channelConfigured: false,
    initialSelectedInquiryId: INQ_1_ID,
    inquiries: [
      makeEditableInquiry(),
      {
        id: INQ_2_ID,
        buyerName: 'Henrik Larsen',
        buyerCompany: 'Fjord Grid ApS',
        buyerCountry: 'DK',
        buyerEmail: 'henrik@fjordgrid.example',
        buyerPhone: '+45 33 14 22 99',
        channel: 'LIVE_CHAT',
        status: 'IN_PROGRESS',
        isMine: false,
        assigneeDisplay: 'Sarah Chen',
        message: 'Requesting OEM bracket samples for coastal substation lighting.',
        receivedAtIso: '2026-12-17T07:10:00.000Z',
        piiRedacted: false,
        draft: null,
      },
    ],
    ...overrides,
  }
}

describe('ADM-INQ-STUDIO-STATES · 询盘回复工作台十子状态、三动作闭环与分渠道送达恢复专页', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
    routerPushMock.mockReset()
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

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
    activeLocale = locale
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => {
      root.render(h(NextIntlClientProvider, providerProps))
    })
  }

  it('1. 独占目录契约、Tokens v2 零硬编码色值、原生 <dialog> 无冗余 ARIA、双语 100% 对称与 UX 卫生守卫', () => {
    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'inquiry-studio-model.ts',
      'inquiry-studio-dialog.tsx',
      'inquiry-studio-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of expectedFiles) {
      expect(existsSync(join(ROUTE_DIR, rel)), `缺少必需文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(ROUTE_DIR, 'inquiry-studio-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    for (const clientFile of ['error.tsx', 'inquiry-studio-dialog.tsx', 'inquiry-studio-workbench.tsx']) {
      const src = readFileSync(join(ROUTE_DIR, clientFile), 'utf8').trimStart()
      expect(src, `${clientFile} 必须声明 'use client'`).toMatch(/^['"]use client['"]/)
    }

    const dialogSrc = readFileSync(join(ROUTE_DIR, 'inquiry-studio-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).toContain('overscroll-contain')
    expect(dialogSrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(dialogSrc).not.toMatch(/aria-modal/)

    const allFiles = collectSourceFiles(ROUTE_DIR)
    for (const file of allFiles) {
      const src = readFileSync(file, 'utf8')
      if (file.endsWith('.ts') || file.endsWith('.tsx')) {
        expect(src, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
        expect(src, `${file} 禁止硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
        expect(src, `${file} 禁止使用 100vw`).not.toMatch(/\b100vw\b/)
        expect(src, `${file} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
        expect(src, `${file} 禁止冗余 role="dialog"`).not.toMatch(/role\s*=\s*['"]dialog['"]/)
        expect(src, `${file} 禁止冗余 aria-modal`).not.toMatch(/aria-modal/)
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(55)

    const forbiddenLeakRe =
      /\b(?:UI-DK-\d+[a-z]?|UI-AU-\d+|ADM-[A-Z0-9-]+|D02|D33|RD16|RD17|RD24|F04|A[1-7]-\d+|B\d?-\d+|C9-\d+|L09|L12|O11|I1|I3|R[123]|INQ-2026-0189)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en:${k} 不可为空`).not.toBe('')
      expect(v, `en:${k} 不可残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k} 不可泄露内部研发或画框编号`).not.toMatch(forbiddenLeakRe)
    }
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN:${k} 不可为空`).not.toBe('')
      expect(v, `zh-CN:${k} 不可泄露内部研发或画框编号`).not.toMatch(forbiddenLeakRe)
    }
  })

  it('2. 纯领域模型：10 个子状态推导、非负责人只读权限守卫、双语草稿校验、升级事件识别与 36 位 UUID 脱敏', async () => {
    const model = await importRouteModule<InquiryStudioModelModule>('inquiry-studio-model.ts')

    expect(model.INQUIRY_STUDIO_STATES).toEqual([
      'spam',
      'quarantine',
      'converted_quote',
      'internal_note',
      'attachment_preview',
      'needs_approval',
      'blocked',
      'send_failed_retry',
      'sent_receipt',
      'readonly_non_assignee',
    ])

    expect(model.canActorMutateInquiry({ actorRole: 'owner', isMine: false })).toBe(true)
    expect(model.canActorMutateInquiry({ actorRole: 'admin', isMine: false })).toBe(true)
    expect(model.canActorMutateInquiry({ actorRole: 'member', isMine: true })).toBe(true)
    expect(model.canActorMutateInquiry({ actorRole: 'member', isMine: false })).toBe(false)
    expect(model.canActorMutateInquiry({ actorRole: 'viewer', isMine: true })).toBe(false)
    expect(model.canActorMutateInquiry({ actorRole: 'owner', isMine: true, forbidden403: true })).toBe(false)

    // 逐一验证 10 种状态推导
    const snap = model.normalizeInquiryStudioSnapshot(
      makeBaseSnapshot({
        actorRole: 'member',
        inquiries: [
          makeEditableInquiry({ id: '10000000-0000-4000-8000-000000000001', status: 'SPAM' }),
          makeEditableInquiry({ id: '10000000-0000-4000-8000-000000000002', status: 'QUARANTINE' }),
          makeEditableInquiry({ id: '10000000-0000-4000-8000-000000000003', linkedQuoteId: QUOTE_1_ID }),
          makeEditableInquiry({ id: '10000000-0000-4000-8000-000000000004', internalNote: 'Check FOB terms with logistics', attachments: [] }),
          makeEditableInquiry({ id: '10000000-0000-4000-8000-000000000005', internalNote: null }),
          makeEditableInquiry({
            id: '10000000-0000-4000-8000-000000000006',
            draft: {
              id: DRAFT_1_ID,
              status: 'NEEDS_APPROVAL',
              pendingFields: [{ key: 'unit_price', kind: 'PRICE', label: 'Unit price' }],
            },
          }),
          makeEditableInquiry({
            id: '10000000-0000-4000-8000-000000000007',
            draft: { id: DRAFT_1_ID, status: 'BLOCKED', blockReason: 'Unverified certificate claim' },
          }),
          makeEditableInquiry({
            id: '10000000-0000-4000-8000-000000000008',
            draft: { id: DRAFT_1_ID, status: 'FAILED', failureReason: 'Upstream gateway timeout' },
          }),
          makeEditableInquiry({
            id: '10000000-0000-4000-8000-000000000009',
            draft: { id: DRAFT_1_ID, status: 'SENT' },
          }),
          makeEditableInquiry({
            id: '10000000-0000-4000-8000-000000000010',
            isMine: false,
          }),
        ],
      }),
    )

    const derivedStates = snap.inquiries.map((inq) => model.resolveInquiryStudioState({ inquiry: inq, actorRole: 'member' }))
    expect(derivedStates).toEqual([
      'spam',
      'quarantine',
      'converted_quote',
      'internal_note',
      'attachment_preview',
      'needs_approval',
      'blocked',
      'send_failed_retry',
      'sent_receipt',
      'readonly_non_assignee',
    ])

    // 双语草稿与内部备注校验（严格对齐后端 saveReplyDraftSchema 的 translation/translationLocale 成对约束）
    expect(model.validateReplyDraftInput({ subject: '   ', body: 'Valid body', locale: 'zh-CN' })).toEqual({
      ok: false,
      code: 'SUBJECT_REQUIRED',
    })
    expect(model.validateReplyDraftInput({ subject: 'Valid subject', body: '  ', locale: 'zh-CN' })).toEqual({
      ok: false,
      code: 'BODY_REQUIRED',
    })
    const validNoTrans = model.validateReplyDraftInput({ subject: 'Subject A', body: 'Body B', translation: '  ', locale: 'zh-CN' })
    expect(validNoTrans).toEqual({
      ok: true,
      payload: {
        language: 'en',
        tone: 'DETAILED',
        subject: 'Subject A',
        body: 'Body B',
        translation: null,
        translationLocale: null,
        pendingFields: [],
      },
    })
    expect(model.validateInternalNoteInput('   ')).toEqual({ ok: false, code: 'NOTE_REQUIRED' })

    // 事件升级识别与 UUID 全量脱敏
    const normalizedEvents = model.normalizeInquiryEvents([
      { id: EVT_1_ID, type: 'SLA_ESCALATION_TRIGGERED', actorDisplay: `system ${ACTOR_ID}`, summary: `Overdue ${INQ_1_ID}` },
    ])
    expect(normalizedEvents[0]?.isEscalatedOverdue).toBe(true)
    expect(normalizedEvents[0]?.actorDisplay).not.toMatch(RAW_UUID_RE)
    expect(normalizedEvents[0]?.summary).not.toMatch(RAW_UUID_RE)

    expect(model.containsRawUuid(INQ_1_ID)).toBe(true)
    expect(model.redactRawUuids(`inquiry=${INQ_1_ID}`, 'INQ')).not.toMatch(RAW_UUID_RE)
    expect(model.buildInquiryStudioScopeKey(TENANT_ID, ACTOR_ID, 'zh-CN')).not.toMatch(RAW_UUID_RE)
    expect(model.buildIdempotencyKey('send', INQ_1_ID, 1)).toMatch(/^[A-Za-z0-9_.:-]{16,128}$/)
    expect(model.buildIdempotencyKey('send', INQ_1_ID, 1)).not.toMatch(RAW_UUID_RE)
  })

  it.each(['zh-CN', 'en'] as const)('3. %s · RSC page.tsx、loading.tsx 与 error.tsx 边界守卫与零堆栈/UUID 泄露', async (locale) => {
    const loadingMod = await importRouteModule<{ default: () => Promise<ReactNode> }>('loading.tsx')
    activeLocale = locale
    const loadingNode = await loadingMod.default()
    await mountWithIntl(locale, loadingNode)

    const loadingSection = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingSection).not.toBeNull()
    expect(loadingSection?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const errorMod = await importRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyError = Object.assign(new Error(`FATAL postgres://admin:topsecret@db.internal/app ${INQ_1_ID}`), {
      digest: 'INQ_STUDIO_5021',
      stack: 'Error: secret-inquiry-stack\n    at /srv/internal/inquiry.ts:48:11',
    })
    await mountWithIntl(locale, h(errorMod.default, { error: leakyError, reset }))

    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errText = host.textContent ?? ''
    expect(errText).not.toContain('postgres://')
    expect(errText).not.toContain('topsecret')
    expect(errText).not.toContain('secret-inquiry-stack')
    expect(errText).not.toMatch(RAW_UUID_RE)
    expect(errText).toContain('INQ_STUDIO_5021')
    if (locale === 'en') expect(errText).not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)

    const backLink = host.querySelector<HTMLAnchorElement>('a[data-route-action="home"]')
    expect(backLink?.getAttribute('href')).toBe('/inquiries')

    requireSessionMock.mockResolvedValue({ tenantId: TENANT_ID, userId: ACTOR_ID })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const pageMod = await importRouteModule<InquiryStudioPageModule>('page.tsx')
    const demoTree = await pageMod.default()
    await mountWithIntl(locale, demoTree.props.children)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('4. 三大真实业务动作闭环：未选中询盘时全部 disabled；选中后编辑草稿 PUT、批准发送 POST（未配置通道诚实入队）与生成报价跳转 /quotes?quote=<id>', async () => {
    const { InquiryStudioWorkbench } = await importRouteModule<InquiryStudioWorkbenchModule>('inquiry-studio-workbench.tsx')
    const model = await importRouteModule<InquiryStudioModelModule>('inquiry-studio-model.ts')
    const inq1ShortRef = model.toShortInquiryRef(INQ_1_ID, 'INQ')

    const fetchMock = vi.fn()
    const onNavigate = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    // 初始未选中任何询盘 -> 三大主操作按钮必须全部 disabled 且点击 0 请求
    await mountWithIntl(
      'zh-CN',
      h(InquiryStudioWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeBaseSnapshot({ initialSelectedInquiryId: null }),
        autoFetch: false,
        onNavigate,
      }),
    )

    const editDraftBtnBefore = host.querySelector<HTMLButtonElement>('button[data-studio-action="edit-draft"]')
    const approveSendBtnBefore = host.querySelector<HTMLButtonElement>('button[data-studio-action="approve-send"]')
    const createQuoteBtnBefore = host.querySelector<HTMLButtonElement>('button[data-studio-action="create-quote"]')
    expect(editDraftBtnBefore).not.toBeNull()
    expect(approveSendBtnBefore).not.toBeNull()
    expect(createQuoteBtnBefore).not.toBeNull()
    expect(editDraftBtnBefore?.disabled).toBe(true)
    expect(approveSendBtnBefore?.disabled).toBe(true)
    expect(createQuoteBtnBefore?.disabled).toBe(true)

    await act(async () => {
      editDraftBtnBefore?.click()
      approveSendBtnBefore?.click()
      createQuoteBtnBefore?.click()
    })
    expect(fetchMock).not.toHaveBeenCalled()

    // 选中可编辑询盘 -> 三大按钮全部解锁可用
    const selectInq1Btn = host.querySelector<HTMLButtonElement>(`button[data-inquiry-select="${inq1ShortRef}"]`)
    expect(selectInq1Btn).not.toBeNull()
    await act(async () => selectInq1Btn?.click())

    const editDraftBtn = host.querySelector<HTMLButtonElement>('button[data-studio-action="edit-draft"]')
    const approveSendBtn = host.querySelector<HTMLButtonElement>('button[data-studio-action="approve-send"]')
    const createQuoteBtn = host.querySelector<HTMLButtonElement>('button[data-studio-action="create-quote"]')
    expect(editDraftBtn?.disabled).toBe(false)
    expect(approveSendBtn?.disabled).toBe(false)
    expect(createQuoteBtn?.disabled).toBe(false)

    // 动作 1：「编辑草稿」进入可编辑双语草稿区并提交 PUT /api/merchant/inquiries/:id/reply-draft
    await act(async () => editDraftBtn?.click())
    const draftForm = host.querySelector<HTMLFormElement>('form[data-draft-form="true"]')
    const subjectInput = host.querySelector<HTMLInputElement>('input[data-draft-subject="true"]')
    const bodyTextarea = host.querySelector<HTMLTextAreaElement>('textarea[data-draft-body="true"]')
    const translationTextarea = host.querySelector<HTMLTextAreaElement>('textarea[data-draft-translation="true"]')
    const saveDraftBtn = host.querySelector<HTMLButtonElement>('button[data-studio-action="save-draft"]')
    expect(draftForm).not.toBeNull()

    // 空主题校验拦截（0 写请求）
    await act(async () => {
      if (subjectInput) setNativeControlValue(subjectInput, '   ')
    })
    await act(async () => saveDraftBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(subjectInput?.getAttribute('aria-invalid')).toBe('true')

    // 填写双语草稿后提交 PUT /api/merchant/inquiries/:id/reply-draft
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        ok: true,
        draft: {
          id: DRAFT_1_ID,
          status: 'DRAFT',
          tone: 'DETAILED',
          language: 'en',
          subject: 'Updated Quote & CE Report Confirmation',
          body: 'Hello Claire, updated technical specifications and FOB Ningbo schedule are enclosed.',
          translation: 'Claire 您好，已更新技术规格与宁波 FOB 船期说明。',
          translationLocale: 'zh-CN',
          pendingFields: [],
        },
      }),
    )

    await act(async () => {
      if (subjectInput) setNativeControlValue(subjectInput, 'Updated Quote & CE Report Confirmation')
      if (bodyTextarea) setNativeControlValue(bodyTextarea, 'Hello Claire, updated technical specifications and FOB Ningbo schedule are enclosed.')
      if (translationTextarea) setNativeControlValue(translationTextarea, 'Claire 您好，已更新技术规格与宁波 FOB 船期说明。')
    })
    await act(async () => saveDraftBtn?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [putUrl, putInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(putUrl).toBe(`/api/merchant/inquiries/${INQ_1_ID}/reply-draft`)
    expect(putInit.method).toBe('PUT')
    expect(JSON.parse(String(putInit.body))).toEqual({
      language: 'en',
      tone: 'DETAILED',
      subject: 'Updated Quote & CE Report Confirmation',
      body: 'Hello Claire, updated technical specifications and FOB Ningbo schedule are enclosed.',
      translation: 'Claire 您好，已更新技术规格与宁波 FOB 船期说明。',
      translationLocale: 'zh-CN',
      pendingFields: [],
    })

    // 动作 2：「批准发送」提交 POST /api/merchant/inquiries/:id/reply-send，通道未配置时诚实展示入队态，绝不伪造“已送达”
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        ok: true,
        outboundMessage: {
          id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffff11',
          status: 'QUEUED',
          deliveryEnvironment: 'SANDBOX_QUEUE',
          toEmail: 'claire.dupont@lumierenord.example',
        },
        draft: {
          id: DRAFT_1_ID,
          status: 'SENT',
          sentVia: 'PLATFORM',
        },
      }),
    )

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-studio-action="approve-send"]')?.click()
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [sendUrl, sendInit] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(sendUrl).toBe(`/api/merchant/inquiries/${INQ_1_ID}/reply-send`)
    expect(sendInit.method).toBe('POST')
    const sendBody = JSON.parse(String(sendInit.body)) as { draftId: string; idempotencyKey: string }
    expect(sendBody.draftId).toBe(DRAFT_1_ID)
    expect(sendBody.idempotencyKey).toMatch(/^[A-Za-z0-9_.:-]{16,128}$/)

    const receiptPane = host.querySelector('[data-inq-detail-pane="true"][data-inq-state="sent_receipt"]')
    expect(receiptPane).not.toBeNull()
    expect(host.querySelector('[data-receipt-transport="queued_unconfigured"]')).not.toBeNull()
    expect(host.textContent).toContain('已入发送队列（发信通道尚未配置）')
    expect(host.textContent).not.toContain('邮件已送达买家收件箱')

    // 动作 3：「生成报价」提交 POST /api/merchant/inquiries/:id/quote-drafts，成功后进入 converted_quote 并跳转 /quotes?quote=<id>
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        id: QUOTE_1_ID,
        status: 'DRAFT',
      }),
    )

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-studio-action="create-quote"]')?.click()
    })

    expect(fetchMock).toHaveBeenCalledTimes(3)
    const [quoteUrl, quoteInit] = fetchMock.mock.calls[2] as [string, RequestInit]
    expect(quoteUrl).toBe(`/api/merchant/inquiries/${INQ_1_ID}/quote-drafts`)
    expect(quoteInit.method).toBe('POST')
    const quoteBody = JSON.parse(String(quoteInit.body)) as { currency: string; idempotencyKey: string }
    expect(quoteBody.currency).toBe('USD')
    expect(quoteBody.idempotencyKey).toMatch(/^[A-Za-z0-9_.:-]{16,128}$/)

    expect(host.querySelector('[data-inq-detail-pane="true"][data-inq-state="converted_quote"]')).not.toBeNull()
    expect(onNavigate).toHaveBeenCalledWith(`/quotes?quote=${QUOTE_1_ID}`)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('5. 内容被拦截（blocked）焦点自动移至拦截卡片标题、「改写后再发」/「转人工处理」与发送失败保留草稿重试（send_failed_retry）', async () => {
    const { InquiryStudioWorkbench } = await importRouteModule<InquiryStudioWorkbenchModule>('inquiry-studio-workbench.tsx')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(InquiryStudioWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeBaseSnapshot(),
        autoFetch: false,
      }),
    )

    // 批准发送触发内容合规拦截（422 CONTENT_BLOCKED）-> 切换为 data-inq-state="blocked" 并将焦点移至拦截卡片标题
    fetchMock.mockResolvedValueOnce(
      jsonResponse(422, {
        code: 'CONTENT_BLOCKED',
        status: 'BLOCKED',
        reason: `检测到未经事实账本核实的 UL 认证承诺（关联记录 ${DRAFT_1_ID}）`,
        suggestion: '请移除未核实的 UL 认证表述，改用已核实的 CE/CB 报告编号后再发送。',
      }),
    )

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-studio-action="approve-send"]')?.click()
    })

    expect(host.querySelector('[data-inq-detail-pane="true"][data-inq-state="blocked"]')).not.toBeNull()
    const blockedHeading = host.querySelector<HTMLElement>('h3[data-blocked-heading="true"]')
    expect(blockedHeading).not.toBeNull()
    expect(document.activeElement).toBe(blockedHeading)
    expect(host.querySelector('[data-blocked-reason="true"]')?.textContent).toContain('UL 认证承诺')
    expect(host.querySelector('[data-blocked-suggestion="true"]')?.textContent).toContain('CE/CB')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 点击「改写后再发」-> 打开双语草稿编辑区、完整保留原草稿并将焦点移至正文输入框
    const rewriteBtn = host.querySelector<HTMLButtonElement>('button[data-blocked-action="rewrite"]')
    expect(rewriteBtn).not.toBeNull()
    await act(async () => rewriteBtn?.click())
    const bodyTextarea = host.querySelector<HTMLTextAreaElement>('textarea[data-draft-body="true"]')
    expect(bodyTextarea).not.toBeNull()
    expect(bodyTextarea?.value).toContain('Hello Claire, thank you for your specification sheet.')
    expect(document.activeElement).toBe(bodyTextarea)

    // 再次发送遇到 500 故障 -> 进入 send_failed_retry，100% 保留修改后的草稿并提供一键重试
    await act(async () => {
      if (bodyTextarea) setNativeControlValue(bodyTextarea, 'Hello Claire, revised reply strictly referencing verified CE/CB certificates.')
    })
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: `smtp queue failure ${INQ_1_ID}` }))
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-studio-action="approve-send"]')?.click()
    })

    const failedCard = host.querySelector('[data-inq-state-card="send_failed_retry"]')
    expect(host.querySelector('[data-inq-detail-pane="true"][data-inq-state="send_failed_retry"]')).not.toBeNull()
    expect(failedCard?.getAttribute('role')).toBe('alert')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 点击「重试发送」成功后转入 sent_receipt，随后测试被拦截态下「转人工处理」PATCH 调用
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        status: 'BLOCKED',
        blockReason: '包含超权限赔付条款',
        blockSuggestion: '转交主管人工复核处理',
      }),
    )
    const retrySendBtn = host.querySelector<HTMLButtonElement>('button[data-studio-action="retry-send"]')
    expect(retrySendBtn).not.toBeNull()
    await act(async () => retrySendBtn?.click())
    expect(host.querySelector('[data-inq-detail-pane="true"][data-inq-state="blocked"]')).not.toBeNull()
    expect(document.activeElement).toBe(host.querySelector('h3[data-blocked-heading="true"]'))

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true, status: 'MANUAL_REVIEW' }))
    const handoffBtn = host.querySelector<HTMLButtonElement>('button[data-blocked-action="handoff-human"]')
    expect(handoffBtn).not.toBeNull()
    await act(async () => handoffBtn?.click())

    const lastCall = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]
    expect(lastCall[0]).toBe(`/api/merchant/inquiries/${INQ_1_ID}`)
    expect(lastCall[1].method).toBe('PATCH')
    expect(JSON.parse(String(lastCall[1].body))).toEqual({
      status: 'manual_review',
      handoffToHuman: true,
    })
  })

  it('6. 完整覆盖全部 10 个 data-inq-state 子状态（含 spam / quarantine 原生 <dialog>、internal_note PATCH、attachment_preview、needs_approval 与 readonly_non_assignee 0 写操作）', async () => {
    const { InquiryStudioWorkbench } = await importRouteModule<InquiryStudioWorkbenchModule>('inquiry-studio-workbench.tsx')
    const model = await importRouteModule<InquiryStudioModelModule>('inquiry-studio-model.ts')
    const observedStates = new Set<string>()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    // 先验证 needs_approval、attachment_preview、internal_note、spam、quarantine 在同一可编辑询盘上的交互闭环
    await mountWithIntl(
      'zh-CN',
      h(InquiryStudioWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeBaseSnapshot({
          inquiries: [
            makeEditableInquiry({
              draft: {
                id: DRAFT_1_ID,
                status: 'NEEDS_APPROVAL',
                subject: 'Commercial offer pending unit price check',
                body: 'Hello Claire, please find our preliminary technical response.',
                pendingFields: [{ key: 'fob_unit_price', kind: 'PRICE', label: 'FOB 宁波单价待主管确认' }],
              },
            }),
            {
              id: INQ_2_ID,
              buyerName: 'Henrik Larsen',
              buyerCompany: 'Fjord Grid ApS',
              buyerCountry: 'DK',
              buyerEmail: 'henrik@fjordgrid.example',
              channel: 'LIVE_CHAT',
              status: 'IN_PROGRESS',
              isMine: false,
              assigneeDisplay: 'Sarah Chen',
              message: 'OEM bracket inquiry assigned to another rep.',
              receivedAtIso: '2026-12-17T07:10:00.000Z',
            },
          ],
        }),
        autoFetch: false,
      }),
    )

    // (1) needs_approval
    const pane1 = host.querySelector('[data-inq-detail-pane="true"]')
    expect(pane1?.getAttribute('data-inq-state')).toBe('needs_approval')
    if (pane1?.getAttribute('data-inq-state')) observedStates.add(String(pane1.getAttribute('data-inq-state')))
    expect(host.querySelector('[data-pending-commitments="true"]')?.textContent).toContain('FOB 宁波单价待主管确认')

    // (2) attachment_preview 安全预览
    const attShortRef = model.toShortInquiryRef(ATT_1_ID, 'ATT')
    const previewAttBtn = host.querySelector<HTMLButtonElement>(`button[data-preview-attachment="${attShortRef}"]`)
    expect(previewAttBtn).not.toBeNull()
    await act(async () => previewAttBtn?.click())
    expect(host.querySelector('[data-inq-detail-pane="true"]')?.getAttribute('data-inq-state')).toBe('attachment_preview')
    observedStates.add('attachment_preview')
    expect(host.querySelector('[data-safe-attachment-preview="true"]')?.textContent).toContain('lumiere-warehouse-spec-v2.pdf')

    // (3) internal_note 保存 PATCH /api/merchant/inquiries/:id
    const openNoteBtn = host.querySelector<HTMLButtonElement>('button[data-studio-action="open-internal-note"]')
    expect(openNoteBtn).not.toBeNull()
    await act(async () => openNoteBtn?.click())
    expect(host.querySelector('[data-inq-detail-pane="true"]')?.getAttribute('data-inq-state')).toBe('internal_note')
    observedStates.add('internal_note')

    const noteTextarea = host.querySelector<HTMLTextAreaElement>('textarea[data-internal-note-input="true"]')
    const saveNoteBtn = host.querySelector<HTMLButtonElement>('button[data-studio-action="save-internal-note"]')
    // 空备注拦截 0 请求
    await act(async () => {
      if (noteTextarea) setNativeControlValue(noteTextarea, '   ')
    })
    await act(async () => saveNoteBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(noteTextarea?.getAttribute('aria-invalid')).toBe('true')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true, internalNote: '客户要求下周二前确认宁波港船期，仅内部可见。' }))
    await act(async () => {
      if (noteTextarea) setNativeControlValue(noteTextarea, '客户要求下周二前确认宁波港船期，仅内部可见。')
    })
    await act(async () => saveNoteBtn?.click())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe(`/api/merchant/inquiries/${INQ_1_ID}`)
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBe('PATCH')
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({
      internalNote: '客户要求下周二前确认宁波港船期，仅内部可见。',
    })

    // (4) quarantine 原生 <dialog> 二次确认 + PATCH status='quarantine'
    const openQuarantineBtn = host.querySelector<HTMLButtonElement>('button[data-studio-action="open-quarantine-dialog"]')
    await act(async () => openQuarantineBtn?.click())
    const quarantineDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="confirm-quarantine"]')
    expect(quarantineDialog?.open).toBe(true)
    expect(quarantineDialog?.getAttribute('role')).toBeNull()
    expect(quarantineDialog?.getAttribute('aria-modal')).toBeNull()

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true, status: 'QUARANTINE' }))
    const confirmQuarantineBtn = quarantineDialog?.querySelector<HTMLButtonElement>('button[data-dialog-confirm="true"]')
    await act(async () => confirmQuarantineBtn?.click())
    expect(host.querySelector('[data-inq-detail-pane="true"]')?.getAttribute('data-inq-state')).toBe('quarantine')
    observedStates.add('quarantine')

    // (5) spam 原生 <dialog> 二次确认 + PATCH status='spam'
    const openSpamBtn = host.querySelector<HTMLButtonElement>('button[data-studio-action="open-spam-dialog"]')
    await act(async () => openSpamBtn?.click())
    const spamDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="confirm-mark-spam"]')
    expect(spamDialog?.open).toBe(true)
    // 先取消验证 0 额外请求
    const cancelSpamBtn = spamDialog?.querySelector<HTMLButtonElement>('button[data-dialog-cancel="true"]')
    const callsBeforeCancel = fetchMock.mock.calls.length
    await act(async () => cancelSpamBtn?.click())
    expect(spamDialog?.open).toBe(false)
    expect(fetchMock.mock.calls.length).toBe(callsBeforeCancel)

    await act(async () => openSpamBtn?.click())
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true, status: 'SPAM' }))
    const confirmSpamBtn = spamDialog?.querySelector<HTMLButtonElement>('button[data-dialog-confirm="true"]')
    await act(async () => confirmSpamBtn?.click())
    expect(host.querySelector('[data-inq-detail-pane="true"]')?.getAttribute('data-inq-state')).toBe('spam')
    observedStates.add('spam')

    // (6) readonly_non_assignee：切换到非本人负责的 INQ_2_ID -> 严格 0 写操作入口
    const inq2ShortRef = model.toShortInquiryRef(INQ_2_ID, 'INQ')
    const selectInq2Btn = host.querySelector<HTMLButtonElement>(`button[data-inquiry-select="${inq2ShortRef}"]`)
    await act(async () => selectInq2Btn?.click())
    expect(host.querySelector('[data-inq-detail-pane="true"]')?.getAttribute('data-inq-state')).toBe('readonly_non_assignee')
    observedStates.add('readonly_non_assignee')
    expect(host.querySelector('[data-readonly-non-assignee="true"]')).not.toBeNull()
    expect(host.querySelector('button[data-studio-action="edit-draft"]')).toBeNull()
    expect(host.querySelector('button[data-studio-action="approve-send"]')).toBeNull()
    expect(host.querySelector('button[data-studio-action="create-quote"]')).toBeNull()
    expect(host.querySelector('button[data-studio-action="open-spam-dialog"]')).toBeNull()
    expect(host.querySelector('button[data-studio-action="open-quarantine-dialog"]')).toBeNull()
    expect(host.querySelector('form[data-draft-form="true"]')).toBeNull()
    expect(host.querySelector('form[data-internal-note-form="true"]')).toBeNull()

    // (7..10) 挂载包含 blocked / send_failed_retry / sent_receipt / converted_quote 四条询盘的快照并逐一切换验证 DOM data-inq-state
    const remainingFixtures: readonly { id: string; expected: InquiryStudioState; item: InquiryStudioItemInput }[] = [
      {
        id: '20000000-0000-4000-8000-000000000001',
        expected: 'blocked',
        item: makeEditableInquiry({
          id: '20000000-0000-4000-8000-000000000001',
          subState: 'blocked',
          draft: { id: DRAFT_1_ID, status: 'BLOCKED', blockReason: 'Sensitive claim', blockSuggestion: 'Revise claim' },
        }),
      },
      {
        id: '20000000-0000-4000-8000-000000000002',
        expected: 'send_failed_retry',
        item: makeEditableInquiry({
          id: '20000000-0000-4000-8000-000000000002',
          subState: 'send_failed_retry',
          draft: { id: DRAFT_1_ID, status: 'FAILED', failureReason: 'Relay timeout' },
        }),
      },
      {
        id: '20000000-0000-4000-8000-000000000003',
        expected: 'sent_receipt',
        item: makeEditableInquiry({
          id: '20000000-0000-4000-8000-000000000003',
          subState: 'sent_receipt',
          draft: { id: DRAFT_1_ID, status: 'SENT', sentAtIso: '2026-12-17T09:00:00.000Z' },
        }),
      },
      {
        id: '20000000-0000-4000-8000-000000000004',
        expected: 'converted_quote',
        item: makeEditableInquiry({
          id: '20000000-0000-4000-8000-000000000004',
          subState: 'converted_quote',
          linkedQuoteId: QUOTE_1_ID,
        }),
      },
    ]

    await mountWithIntl(
      'zh-CN',
      h(InquiryStudioWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeBaseSnapshot({
          initialSelectedInquiryId: remainingFixtures[0]?.id ?? null,
          inquiries: remainingFixtures.map((f) => f.item),
        }),
        autoFetch: false,
      }),
    )

    for (const fixture of remainingFixtures) {
      const ref = model.toShortInquiryRef(fixture.id, 'INQ')
      await act(async () => {
        host.querySelector<HTMLButtonElement>(`button[data-inquiry-select="${ref}"]`)?.click()
      })
      const currentAttr = host.querySelector('[data-inq-detail-pane="true"]')?.getAttribute('data-inq-state')
      expect(currentAttr).toBe(fixture.expected)
      if (currentAttr) observedStates.add(currentAttr)
    }

    expect([...observedStates].sort()).toEqual([...model.INQUIRY_STUDIO_STATES].sort())
  })

  it('7. 分渠道送达恢复（GET .../deliveries 列表、失败重试与诚实空态）及生命周期与「超时提醒已升级」事件时间线（GET .../events）', async () => {
    const { InquiryStudioWorkbench } = await importRouteModule<InquiryStudioWorkbenchModule>('inquiry-studio-workbench.tsx')
    const model = await importRouteModule<InquiryStudioModelModule>('inquiry-studio-model.ts')
    const dlv1ShortRef = model.toShortInquiryRef(DLV_1_ID, 'DLV')
    const inq2ShortRef = model.toShortInquiryRef(INQ_2_ID, 'INQ')

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === `/api/merchant/inquiries/${INQ_1_ID}/deliveries` && (!init?.method || init.method === 'GET')) {
        return jsonResponse(200, {
          deliveries: [
            {
              id: DLV_1_ID,
              channel: 'email',
              status: 'failed',
              recipientMasked: 'l***@harbor-trade.example',
              attempts: 2,
              updatedAtIso: '2026-12-17T08:40:00.000Z',
              failureReason: `421 Temporary MX deferral (${DLV_1_ID})`,
            },
            {
              id: DLV_2_ID,
              channel: 'in_app',
              status: 'delivered',
              recipientMasked: 'Lin Wei',
              attempts: 1,
              updatedAtIso: '2026-12-17T08:31:00.000Z',
            },
          ],
        })
      }
      if (url === `/api/merchant/inquiries/${INQ_1_ID}/events` && (!init?.method || init.method === 'GET')) {
        return jsonResponse(200, {
          events: [
            {
              id: EVT_1_ID,
              type: 'INQUIRY_RECEIVED',
              actorDisplay: 'Buyer Storefront',
              summary: '买家通过官网产品页提交询盘',
              occurredAtIso: '2026-12-17T08:30:00.000Z',
            },
            {
              id: EVT_2_ID,
              type: 'SLA_ESCALATION_TRIGGERED',
              escalationLevel: 'L2',
              actorDisplay: `SLA Escalation Engine (${ACTOR_ID})`,
              summary: '超过 30 分钟首响阈值，已升级通知销售主管',
              occurredAtIso: '2026-12-17T09:01:00.000Z',
            },
          ],
        })
      }
      if (url === `/api/merchant/inquiries/${INQ_1_ID}/deliveries/${DLV_1_ID}/retry` && init?.method === 'POST') {
        return jsonResponse(200, {
          delivery: {
            id: DLV_1_ID,
            channel: 'email',
            status: 'queued',
            recipientMasked: 'l***@harbor-trade.example',
            attempts: 3,
            updatedAtIso: '2026-12-17T09:05:00.000Z',
          },
        })
      }
      if (url === `/api/merchant/inquiries/${INQ_2_ID}/deliveries`) {
        return jsonResponse(200, { deliveries: [] })
      }
      if (url === `/api/merchant/inquiries/${INQ_2_ID}/events`) {
        return jsonResponse(200, { events: [] })
      }
      return jsonResponse(404, { code: 'not_found' })
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(InquiryStudioWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeBaseSnapshot({ actorRole: 'admin' }),
        autoFetch: false,
        fetchTelemetry: true,
      }),
    )

    // 验证 GET /deliveries 与 GET /events 已真实调用并挂载通知恢复面板 + 分渠道列表 + 升级时间线
    expect(fetchMock).toHaveBeenCalledWith(`/api/merchant/inquiries/${INQ_1_ID}/deliveries`, expect.objectContaining({ method: 'GET' }))
    expect(fetchMock).toHaveBeenCalledWith(`/api/merchant/inquiries/${INQ_1_ID}/events`, expect.objectContaining({ method: 'GET' }))

    expect(host.querySelectorAll('[data-delivery-row]').length).toBe(2)
    expect(host.querySelector('[data-inquiry-notification-state]')).not.toBeNull()
    expect(host.querySelector('[data-events-timeline="true"]')).not.toBeNull()
    const escalatedEvent = host.querySelector('[data-event-escalated="true"]')
    expect(escalatedEvent).not.toBeNull()
    expect(escalatedEvent?.textContent).toContain('超时提醒已升级')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 点击失败邮件渠道重试 -> POST /api/merchant/inquiries/:id/deliveries/:deliveryId/retry
    const retryDeliveryBtn = host.querySelector<HTMLButtonElement>(`button[data-delivery-retry="${dlv1ShortRef}"]`)
    expect(retryDeliveryBtn).not.toBeNull()
    await act(async () => retryDeliveryBtn?.click())
    expect(fetchMock).toHaveBeenCalledWith(`/api/merchant/inquiries/${INQ_1_ID}/deliveries/${DLV_1_ID}/retry`, expect.objectContaining({ method: 'POST' }))
    expect(host.querySelector(`button[data-delivery-retry="${dlv1ShortRef}"]`)).toBeNull()

    // 切换到 INQ_2_ID（deliveries 与 events 均返回空数组）-> 诚实展示空态，绝不编造假成功率
    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[data-inquiry-select="${inq2ShortRef}"]`)?.click()
    })
    expect(host.querySelector('[data-deliveries-empty="true"]')).not.toBeNull()
    expect(host.querySelector('[data-events-empty="true"]')).not.toBeNull()
  })

  it('8. 四态守卫（loading / empty / 500 重试 / 404 未接入）、英文零中文残留、UUID 零泄露、min-h-11 与 1440 三栏 / 390 分屏适配', async () => {
    const { InquiryStudioWorkbench } = await importRouteModule<InquiryStudioWorkbenchModule>('inquiry-studio-workbench.tsx')
    const model = await importRouteModule<InquiryStudioModelModule>('inquiry-studio-model.ts')
    const inq1ShortRef = model.toShortInquiryRef(INQ_1_ID, 'INQ')

    let resolveInitialFetch: ((res: Response) => void) | undefined
    const fetchMock = vi.fn().mockImplementationOnce(
      () =>
        new Promise<Response>((resolvePromise) => {
          resolveInitialFetch = resolvePromise
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    // 1) autoFetch 初始 loading -> 500 报错 -> 重试 -> 404 未接入诚实态（全英文零中文）
    await mountWithIntl('en', h(InquiryStudioWorkbench, { locale: 'en', autoFetch: true, fetchTelemetry: false, viewportMode: 'desktop' }))
    const loadingEl = host.querySelector('[data-workbench-state="loading"]')
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    await act(async () => {
      resolveInitialFetch?.(jsonResponse(500, { message: `db connection failed ${INQ_1_ID}` }))
    })
    expect(host.querySelector('[data-workbench-state="error"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    fetchMock.mockResolvedValueOnce(jsonResponse(404, { code: 'not_found' }))
    const retryLoadBtn = host.querySelector<HTMLButtonElement>('button[data-workbench-action="retry-load"]')
    expect(retryLoadBtn?.className).toContain('min-h-11')
    await act(async () => retryLoadBtn?.click())
    expect(host.querySelector('[data-workbench-state="unconnected"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 2) 空收件箱诚实态
    await mountWithIntl(
      'en',
      h(InquiryStudioWorkbench, {
        locale: 'en',
        initialSnapshot: makeBaseSnapshot({ inquiries: [], initialSelectedInquiryId: null }),
        autoFetch: false,
        viewportMode: 'desktop',
      }),
    )
    expect(host.querySelector('[data-inquiries-empty="true"]')).not.toBeNull()
    expect(host.querySelector('[data-studio-column="list"]')).not.toBeNull()
    expect(host.querySelector('[data-studio-column="workspace"]')).not.toBeNull()
    expect(host.querySelector('[data-studio-column="telemetry"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 3) 390 窄屏列表/详情分屏切换 + 英文零中文 + UUID 零泄露 + 全部交互控件 min-h-11
    await mountWithIntl(
      'en',
      h(InquiryStudioWorkbench, {
        locale: 'en',
        initialSnapshot: makeBaseSnapshot({
          initialSelectedInquiryId: null,
          inquiries: [
            makeEditableInquiry({
              buyerName: `Claire ${ACTOR_ID}`,
              events: [
                {
                  id: EVT_2_ID,
                  type: 'SLA_ESCALATION_TRIGGERED',
                  escalationLevel: 'L1',
                  actorDisplay: 'SLA Engine',
                  summary: 'Overdue threshold reached',
                  occurredAtIso: '2026-12-17T09:01:00.000Z',
                },
              ],
              deliveries: [],
            }),
          ],
        }),
        autoFetch: false,
        viewportMode: 'mobile',
      }),
    )

    expect(host.querySelector('[data-viewport-mode="mobile"]')).not.toBeNull()
    expect(host.querySelector('[data-mobile-split-nav="true"]')).not.toBeNull()
    expect(host.querySelector('[data-mobile-active-pane]')?.getAttribute('data-mobile-active-pane')).toBe('list')

    // 在 390 列表分屏点击一条询盘 -> 自动切入 detail 分屏
    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[data-inquiry-select="${inq1ShortRef}"]`)?.click()
    })
    expect(host.querySelector('[data-mobile-active-pane]')?.getAttribute('data-mobile-active-pane')).toBe('detail')

    // 点击返回列表 -> 切回 list 分屏
    const backToListBtn = host.querySelector<HTMLButtonElement>('button[data-mobile-back-to-list="true"]')
    expect(backToListBtn).not.toBeNull()
    await act(async () => backToListBtn?.click())
    expect(host.querySelector('[data-mobile-active-pane]')?.getAttribute('data-mobile-active-pane')).toBe('list')

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    const interactiveControls = host.querySelectorAll<HTMLElement>('button, select, input')
    expect(interactiveControls.length).toBeGreaterThan(6)
    for (const control of interactiveControls) {
      expect(control.className, `控件 ${control.tagName} 必须具备 min-h-11 触控高度`).toContain('min-h-11')
    }
  })
})
