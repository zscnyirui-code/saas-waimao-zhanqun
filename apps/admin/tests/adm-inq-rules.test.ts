// @vitest-environment happy-dom
// ADM-INQ-RULES 独立验收锁测（J2-03 TDD 先行并一次性锁定 · UI-DK-26 / D49 / P1）：
// 1. 独占路径边界、纯 RSC 领域模型零 'use client'、Tokens v2 零硬编码色值/零原始 Tailwind 色板/零 100vw、
//    原生 <dialog> 零冗余 role="dialog"/aria-modal 及 zh-CN/en 100% 递归对称双语字典；
// 2. 纯领域模型：36 位 UUID 确定性脱敏、隔离箱买家摘要 PII 打码、R-057 退信抑制零明文哈希指纹规范化、
//    分配规则重复条件校验与拖拽/键盘上下移优先级重排纯函数；
// 3. 路由鉴权（requireSession）、未开通演示工作台守卫（LocalDemoNotice）、AppShell 挂载及 loading/error 边界；
// 4. 四态严格区分：loading 骨架态、真实 200 空列表 empty 态、500 错误可重试态、404/501 接口未接入诚实态（绝不伪装成“隔离箱为空”）；
// 5. 询盘隔离箱工作台：放行（POST /api/merchant/inquiries/[id]/release）移回主收件箱并展示回执，
//    确认垃圾（原生 <dialog> 二次确认 + Escape 焦点回退 + 可选同步加入抑制名单 POST .../spam）；
// 6. 地区/品类 -> 成员自动分配规则与优先级排序：新增/删除/兜底负责人更新、指针拖拽排序 + 无障碍键盘“上移/下移”按钮（min-h-11）、
//    PUT /api/merchant/inquiry-rules 保存与 GET 回读顺序 100% 一致；
// 7. 只读角色（viewer / 403 响应）拦截规则写操作并展示权限说明；
// 8. 退信抑制名单（GET / DELETE /api/merchant/suppressions）：R-057 零明文展示、<search> 关键词筛选、原生 <dialog> 移除风险二次确认；
// 9. 英文（en）全链路零中文字符残留、零 36 位原始 UUID 泄漏、1440 桌面 <table> + 390 移动卡片零横向溢出及全交互控件 min-h-11（>=44px）。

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
const RULES_DIR = resolve(HERE, '../src/app/inquiries/rules')

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const INTERNAL_CODE_LEAK_RE = /\b(?:UI-DK-26|D49|ADM-INQ-RULES|R-057|agy1|agy2)\b/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const USER_UUID = '22222222-3333-4444-8555-666666666666'
const QUARANTINE_UUID_A = '33333333-4444-4555-8666-777777777701'
const QUARANTINE_UUID_B = '33333333-4444-4555-8666-777777777702'
const RULE_UUID_1 = '44444444-5555-4666-8777-888888888801'
const RULE_UUID_2 = '44444444-5555-4666-8777-888888888802'
const RULE_UUID_3 = '44444444-5555-4666-8777-888888888803'
const MEMBER_UUID_ALICE = '55555555-6666-4777-8888-999999999901'
const MEMBER_UUID_BRUNO = '55555555-6666-4777-8888-999999999902'
const MEMBER_UUID_CLARA = '55555555-6666-4777-8888-999999999903'
const SUPPRESSION_UUID_1 = '66666666-7777-4888-8999-aaaaaaaaaa01'
const SUPPRESSION_UUID_2 = '66666666-7777-4888-8999-aaaaaaaaaa02'

type QuarantineHitReasonCode = 'HIGH_RISK_SCORE' | 'DISPOSABLE_DOMAIN' | 'HONEYPOT_TRIGGERED' | 'LINK_FLOOD' | 'SUSPICIOUS_CONTENT'
type QuarantineRiskTier = 'HIGH' | 'MEDIUM' | 'LOW'
type AssignmentMode = 'RULES' | 'ROUND_ROBIN' | 'MANUAL'
type SuppressionReasonCode = 'HARD_BOUNCE' | 'SPAM_COMPLAINT' | 'BUYER_UNSUBSCRIBE' | 'GDPR_ERASURE_TOMBSTONE'

interface NormalizedQuarantineInquiry {
  readonly rawId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly sourceRegion: string
  readonly buyerMaskedSummary: string
  readonly senderDomain: string | null
  readonly hitReasonCode: QuarantineHitReasonCode
  readonly hitReasonDetail: string
  readonly riskScore: number
  readonly riskTier: QuarantineRiskTier
  readonly receivedAtIso: string
  readonly receivedAtDisplay: string
}

interface AssignableMemberItem {
  readonly rawId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly displayName: string
  readonly roleLabel: string
}

interface NormalizedAssignmentRule {
  readonly rawId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly priority: number
  readonly regionCode: string
  readonly categoryCode: string
  readonly assigneeRawId: string
  readonly assigneeSafeKey: string
  readonly assigneeName: string
  readonly enabled: boolean
}

interface ParsedInquiryRulesSnapshot {
  readonly assignmentMode: AssignmentMode
  readonly canWrite: boolean
  readonly role: string
  readonly members: readonly AssignableMemberItem[]
  readonly fallbackAssigneeSafeKey: string
  readonly fallbackAssigneeRawId: string | null
  readonly rules: readonly NormalizedAssignmentRule[]
}

interface NormalizedSuppressionRecord {
  readonly rawId: string
  readonly rawSha256: string
  readonly safeKey: string
  readonly shortRef: string
  readonly maskedIdentifier: string
  readonly fingerprintDisplay: string
  readonly reason: SuppressionReasonCode
  readonly createdAtIso: string
  readonly createdAtDisplay: string
}

interface InquiryRulesModelModule {
  readonly QUARANTINE_INQUIRIES_ENDPOINT: string
  readonly INQUIRY_RULES_ENDPOINT: string
  readonly SUPPRESSIONS_ENDPOINT: string
  readonly REGION_ROUTE_CODES: readonly string[]
  readonly CATEGORY_ROUTE_CODES: readonly string[]
  readonly buildQuarantineReleaseEndpoint: (inquiryId: string) => string
  readonly buildQuarantineSpamEndpoint: (inquiryId: string) => string
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortEntityRef: (rawId: string, prefix?: 'QRN' | 'RUL' | 'MBR' | 'SUP' | 'RCP' | 'SCP') => string
  readonly toDomSafeKey: (rawId: string, prefix?: string) => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly maskEmailForDisplay: (email: string) => string
  readonly redactPlaintextEmails: (text: string) => string
  readonly classifyHttpFailureStatus: (status: number) => 'not_connected' | 'forbidden' | 'error'
  readonly normalizeQuarantineInquiry: (input: unknown) => NormalizedQuarantineInquiry | null
  readonly parseQuarantineListPayload: (
    payload: unknown,
  ) => { readonly ok: true; readonly items: readonly NormalizedQuarantineInquiry[] } | { readonly ok: false }
  readonly parseInquiryRulesPayload: (payload: unknown) => { readonly ok: true; readonly snapshot: ParsedInquiryRulesSnapshot } | { readonly ok: false }
  readonly reorderRulesByIndex: (rules: readonly NormalizedAssignmentRule[], fromIndex: number, toIndex: number) => readonly NormalizedAssignmentRule[]
  readonly moveRulePriority: (rules: readonly NormalizedAssignmentRule[], safeKey: string, direction: 'UP' | 'DOWN') => readonly NormalizedAssignmentRule[]
  readonly validateAssignmentRuleDraft: (
    draft: {
      readonly regionCode: string
      readonly categoryCode: string
      readonly assigneeSafeKey: string
      readonly editingSafeKey?: string | null
    },
    existingRules: readonly NormalizedAssignmentRule[],
    members: readonly AssignableMemberItem[],
  ) =>
    | {
        readonly ok: true
        readonly regionCode: string
        readonly categoryCode: string
        readonly member: AssignableMemberItem
      }
    | {
        readonly ok: false
        readonly errorCode: 'ASSIGNEE_REQUIRED' | 'INVALID_MEMBER' | 'DUPLICATE_ROUTE_CONDITION'
        readonly field: 'assignee' | 'condition'
      }
  readonly serializeInquiryRulesPutBody: (params: {
    readonly assignmentMode: AssignmentMode
    readonly rules: readonly NormalizedAssignmentRule[]
    readonly fallbackAssigneeSafeKey: string
    readonly members: readonly AssignableMemberItem[]
  }) => {
    readonly assignmentMode: AssignmentMode
    readonly fallbackAssigneeId: string | null
    readonly rules: readonly {
      readonly id: string
      readonly priority: number
      readonly position: number
      readonly regionCode: string
      readonly matchCountry: string | null
      readonly categoryCode: string
      readonly matchCategoryId: string | null
      readonly assigneeId: string
      readonly enabled: boolean
    }[]
  }
  readonly normalizeSuppressionRecord: (input: unknown) => NormalizedSuppressionRecord | null
  readonly parseSuppressionsPayload: (
    payload: unknown,
  ) => { readonly ok: true; readonly items: readonly NormalizedSuppressionRecord[] } | { readonly ok: false }
  readonly filterSuppressionRecords: (items: readonly NormalizedSuppressionRecord[], keyword: string) => readonly NormalizedSuppressionRecord[]
}

interface InquiryRulesWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly userRole?: 'owner' | 'admin' | 'editor' | 'viewer'
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

interface InquiryRulesWorkbenchModule {
  readonly InquiryRulesWorkbench: ComponentType<InquiryRulesWorkbenchProps>
}

interface InquiryRulesPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadRulesModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(RULES_DIR, fileName))) as T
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

const SAMPLE_QUARANTINE_PAYLOAD = {
  items: [
    {
      id: QUARANTINE_UUID_A,
      sourceRegion: 'DE',
      buyerName: 'Klaus Weber',
      buyerCompany: 'Nordlicht Solar GmbH',
      buyerEmail: 'klaus.weber@nordlicht-solar.de',
      hitReasonCode: 'HIGH_RISK_SCORE',
      hitReasonDetail: 'Rapid repeat submission from shared gateway (trace 9f11a222-3333-4444-8555-666677778888)',
      riskScore: 84,
      receivedAtIso: '2026-12-16T08:30:00.000Z',
    },
    {
      id: QUARANTINE_UUID_B,
      sourceRegion: 'BG',
      buyerName: 'Promo Blast Bot',
      buyerCompany: 'FastBacklinks Agency',
      buyerEmail: 'blast-offer@seo-spam-links.biz',
      hitReasonCode: 'LINK_FLOOD',
      hitReasonDetail: 'Contains 14 external promotional URLs',
      riskScore: 96,
      receivedAtIso: '2026-12-16T09:45:00.000Z',
    },
  ],
}

const SAMPLE_RULES_PAYLOAD = {
  assignmentMode: 'RULES',
  canWrite: true,
  role: 'admin',
  fallbackAssigneeId: MEMBER_UUID_CLARA,
  members: [
    { id: MEMBER_UUID_ALICE, displayName: 'Alice Zhang', roleLabel: 'Senior Sales · EU' },
    { id: MEMBER_UUID_BRUNO, displayName: 'Bruno Silva', roleLabel: 'Regional Sales · Americas' },
    { id: MEMBER_UUID_CLARA, displayName: 'Clara Chen', roleLabel: 'Global Desk Lead' },
  ],
  rules: [
    {
      id: RULE_UUID_1,
      priority: 1,
      regionCode: 'EU',
      categoryCode: 'SOLAR_STORAGE',
      assigneeId: MEMBER_UUID_ALICE,
      enabled: true,
    },
    {
      id: RULE_UUID_2,
      priority: 2,
      regionCode: 'NA',
      categoryCode: 'INDUSTRIAL_LIGHTING',
      assigneeId: MEMBER_UUID_BRUNO,
      enabled: true,
    },
    {
      id: RULE_UUID_3,
      priority: 3,
      regionCode: 'MEA',
      categoryCode: 'CNC_MACHINERY',
      assigneeId: MEMBER_UUID_CLARA,
      enabled: true,
    },
  ],
}

const SAMPLE_SUPPRESSIONS_PAYLOAD = {
  items: [
    {
      id: SUPPRESSION_UUID_1,
      recipientEmailSha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
      maskedHint: 'bo***@unreachable-foundry.de',
      reason: 'HARD_BOUNCE',
      createdAtIso: '2026-12-14T11:20:00.000Z',
    },
    {
      id: SUPPRESSION_UUID_2,
      recipientEmailSha256: '4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a',
      email: 'complaint.raw-pii@strict-mailbox.org',
      reason: 'SPAM_COMPLAINT',
      createdAtIso: '2026-12-15T16:05:00.000Z',
    },
  ],
}

describe('ADM-INQ-RULES 询盘隔离箱、自动分配规则与退信抑制工作台（UI-DK-26 / D49）', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
    requireSessionMock.mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValue(false)
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(props: InquiryRulesWorkbenchProps): Promise<void> {
    const { InquiryRulesWorkbench } = await loadRulesModule<InquiryRulesWorkbenchModule>('inquiry-rules-workbench.tsx')
    root = createRoot(host)
    await act(async () => {
      root?.render(withIntl(props.locale, h(InquiryRulesWorkbench, props)))
    })
    await flushUi()
  }

  it('① 独占目录完整性、纯 RSC 模型、Tokens v2 零硬编码色值、MWG 原生 <dialog> 与 zh-CN/en 100% 递归对称', () => {
    expect(existsSync(RULES_DIR)).toBe(true)

    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'inquiry-rules-model.ts',
      'inquiry-rules-dialog.tsx',
      'quarantine-box-panel.tsx',
      'assignment-rules-panel.tsx',
      'suppression-list-panel.tsx',
      'inquiry-rules-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const fileName of expectedFiles) {
      expect(existsSync(join(RULES_DIR, fileName)), `missing ${fileName}`).toBe(true)
    }

    const modelSrc = readFileSync(join(RULES_DIR, 'inquiry-rules-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(RULES_DIR, 'error.tsx'), 'utf8')
    expect(errorSrc.trimStart().startsWith("'use client'")).toBe(true)

    const codeFiles = readdirSync(RULES_DIR).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    for (const name of codeFiles) {
      const stripped = stripComments(readFileSync(join(RULES_DIR, name), 'utf8'))
      expect(stripped, `${name} contains hardcoded hex color`).not.toMatch(HEX_COLOR_RE)
      expect(stripped, `${name} contains rgb()/hsl() literal`).not.toMatch(RGB_HSL_RE)
      expect(stripped, `${name} contains non-semantic Tailwind palette utility`).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      expect(stripped, `${name} uses 100vw causing horizontal overflow`).not.toMatch(/\b100vw\b/)
      expect(stripped, `${name} adds redundant role="dialog"`).not.toMatch(/role\s*=\s*['"]dialog['"]/)
      expect(stripped, `${name} adds redundant aria-modal`).not.toMatch(/aria-modal\s*=/)
      expect(stripped, `${name} wraps checkbox/radio inside <li>`).not.toMatch(/<li\b[^>]*>[\s\S]{0,120}?type=['"](?:checkbox|radio)['"]/)
    }

    const dialogSrc = stripComments(readFileSync(join(RULES_DIR, 'inquiry-rules-dialog.tsx'), 'utf8'))
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')

    const zhJson = JSON.parse(readFileSync(join(RULES_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enJson = JSON.parse(readFileSync(join(RULES_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
    const zhFlat = flattenStrings(zhJson)
    const enFlat = flattenStrings(enJson)

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)

    for (const [key, zhVal] of Object.entries(zhFlat)) {
      const enVal = enFlat[key] ?? ''
      expect(zhVal.trim().length, `empty zh-CN value at ${key}`).toBeGreaterThan(0)
      expect(enVal.trim().length, `empty en value at ${key}`).toBeGreaterThan(0)
      expect(enVal, `CJK residue in en at ${key}`).not.toMatch(CJK_RE)
      expect(zhVal, `internal code leaked in zh-CN at ${key}`).not.toMatch(INTERNAL_CODE_LEAK_RE)
      expect(enVal, `internal code leaked in en at ${key}`).not.toMatch(INTERNAL_CODE_LEAK_RE)
    }
  })

  it('② 纯领域模型：UUID 确定性脱敏、买家摘要打码、R-057 退信抑制零明文哈希与规则优先级重排/校验', async () => {
    const model = await loadRulesModule<InquiryRulesModelModule>('inquiry-rules-model.ts')

    expect(model.QUARANTINE_INQUIRIES_ENDPOINT).toBe('/api/merchant/inquiries?box=quarantine')
    expect(model.INQUIRY_RULES_ENDPOINT).toBe('/api/merchant/inquiry-rules')
    expect(model.SUPPRESSIONS_ENDPOINT).toBe('/api/merchant/suppressions')

    // 36 位 UUID 全量脱敏
    expect(model.containsRawUuid(`item-${QUARANTINE_UUID_A}`)).toBe(true)
    const redacted = model.redactRawUuids(`trace ${QUARANTINE_UUID_A} -> ${MEMBER_UUID_ALICE}`, 'REF')
    expect(model.containsRawUuid(redacted)).toBe(false)
    expect(redacted).not.toMatch(RAW_UUID_RE)
    expect(model.toDomSafeKey(RULE_UUID_1, 'rul')).not.toMatch(RAW_UUID_RE)
    expect(model.buildScopeHashKey(TENANT_UUID, USER_UUID, 'zh-CN')).not.toMatch(RAW_UUID_RE)

    // 隔离箱条目规范化：邮箱与内嵌 UUID 均被脱敏，风险分钳制并分级
    const qItem = model.normalizeQuarantineInquiry(SAMPLE_QUARANTINE_PAYLOAD.items[0])
    expect(qItem).not.toBeNull()
    expect(qItem?.shortRef).toMatch(/^QRN-/)
    expect(qItem?.buyerMaskedSummary).not.toContain('klaus.weber@nordlicht-solar.de')
    expect(qItem?.buyerMaskedSummary).toContain('@nordlicht-solar.de')
    expect(qItem?.hitReasonDetail).not.toMatch(RAW_UUID_RE)
    expect(qItem?.riskScore).toBe(84)
    expect(qItem?.riskTier).toBe('HIGH')

    // R-057 退信抑制规范化：即便原始输入带明文 email，输出结构序列化后也绝不含明文邮箱
    const sItem = model.normalizeSuppressionRecord(SAMPLE_SUPPRESSIONS_PAYLOAD.items[1])
    expect(sItem).not.toBeNull()
    expect(JSON.stringify(sItem)).not.toContain('complaint.raw-pii@strict-mailbox.org')
    expect(sItem?.safeKey).not.toMatch(RAW_UUID_RE)
    expect(sItem?.fingerprintDisplay).toMatch(/^sha256:[0-9a-f]{8}…[0-9a-f]{6}$/)
    expect(sItem?.reason).toBe('SPAM_COMPLAINT')

    // 规则解析、拖拽/上下移重排与重复条件拦截
    const parsedRules = model.parseInquiryRulesPayload(SAMPLE_RULES_PAYLOAD)
    expect(parsedRules.ok).toBe(true)
    if (!parsedRules.ok) return

    const initialRules = parsedRules.snapshot.rules
    expect(initialRules.map((r) => r.priority)).toEqual([1, 2, 3])
    expect(initialRules.map((r) => r.regionCode)).toEqual(['EU', 'NA', 'MEA'])

    // 边界保护：第一条上移不变，最后一条下移不变
    const stayTop = model.moveRulePriority(initialRules, mustAt(initialRules, 0).safeKey, 'UP')
    expect(stayTop.map((r) => r.regionCode)).toEqual(['EU', 'NA', 'MEA'])
    const stayBottom = model.moveRulePriority(initialRules, mustAt(initialRules, 2).safeKey, 'DOWN')
    expect(stayBottom.map((r) => r.regionCode)).toEqual(['EU', 'NA', 'MEA'])

    // 键盘上移第 3 条 -> ['EU', 'MEA', 'NA']，再拖拽索引 1 到索引 0 -> ['MEA', 'EU', 'NA']
    const afterKeyboardUp = model.moveRulePriority(initialRules, mustAt(initialRules, 2).safeKey, 'UP')
    expect(afterKeyboardUp.map((r) => r.regionCode)).toEqual(['EU', 'MEA', 'NA'])
    expect(afterKeyboardUp.map((r) => r.priority)).toEqual([1, 2, 3])

    const afterDrag = model.reorderRulesByIndex(afterKeyboardUp, 1, 0)
    expect(afterDrag.map((r) => r.regionCode)).toEqual(['MEA', 'EU', 'NA'])
    expect(afterDrag.map((r) => r.priority)).toEqual([1, 2, 3])

    // 重复 (regionCode, categoryCode) 拦截，编辑自身放行
    const dupCheck = model.validateAssignmentRuleDraft(
      {
        regionCode: 'EU',
        categoryCode: 'SOLAR_STORAGE',
        assigneeSafeKey: mustAt(parsedRules.snapshot.members, 0).safeKey,
      },
      initialRules,
      parsedRules.snapshot.members,
    )
    expect(dupCheck.ok).toBe(false)
    if (!dupCheck.ok) {
      expect(dupCheck.errorCode).toBe('DUPLICATE_ROUTE_CONDITION')
    }

    const selfEditCheck = model.validateAssignmentRuleDraft(
      {
        regionCode: 'EU',
        categoryCode: 'SOLAR_STORAGE',
        assigneeSafeKey: mustAt(parsedRules.snapshot.members, 1).safeKey,
        editingSafeKey: mustAt(initialRules, 0).safeKey,
      },
      initialRules,
      parsedRules.snapshot.members,
    )
    expect(selfEditCheck.ok).toBe(true)

    // HTTP 错误分类：404/501 -> not_connected，401/403 -> forbidden，500/503 -> error
    expect(model.classifyHttpFailureStatus(404)).toBe('not_connected')
    expect(model.classifyHttpFailureStatus(501)).toBe('not_connected')
    expect(model.classifyHttpFailureStatus(403)).toBe('forbidden')
    expect(model.classifyHttpFailureStatus(500)).toBe('error')
  })

  it('③ 路由鉴权、LocalDemoNotice 守卫、AppShell 挂载及 loading/error 边界安全防护', async () => {
    // 1) loading.tsx
    const loadingMod = await loadRulesModule<{ default: () => Promise<ReactElement> }>('loading.tsx')
    const loadingEl = await loadingMod.default()
    root = createRoot(host)
    await act(async () => {
      root?.render(withIntl('zh-CN', loadingEl))
    })
    await flushUi()

    const loadingSection = mustQuery(host, '[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(loadingSection.innerHTML).toContain('motion-reduce:animate-none')

    // 2) error.tsx：重试回调触发且绝不泄露内部错误 message 或原始 UUID
    const errorMod = await loadRulesModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetSpy = vi.fn()
    const rawDangerError = Object.assign(new Error(`PG connection leaked tenant ${TENANT_UUID}`), {
      digest: 'ERR_INQ_RULES_901',
    })
    await act(async () => {
      root?.render(withIntl('zh-CN', h(errorMod.default, { error: rawDangerError, reset: resetSpy })))
    })
    await flushUi()

    const errorSection = mustQuery(host, '[data-route-state="error"]')
    expect(errorSection.querySelector('[role="alert"]')).not.toBeNull()
    expect(errorSection.textContent ?? '').toContain('ERR_INQ_RULES_901')
    expect(errorSection.innerHTML).not.toContain('PG connection leaked')
    expect(errorSection.innerHTML).not.toMatch(RAW_UUID_RE)

    const retryRouteBtn = mustQuery<HTMLButtonElement>(errorSection, '[data-route-action="retry"]')
    expect(retryRouteBtn.className).toContain('min-h-11')
    await act(async () => {
      retryRouteBtn.click()
    })
    expect(resetSpy).toHaveBeenCalledTimes(1)

    // 3) page.tsx：未开通本地演示会话返回 LocalDemoNotice，已开通会话挂载 AppShell + InquiryRulesWorkbench
    const pageMod = await loadRulesModule<InquiryRulesPageModule>('page.tsx')
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoPageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(demoPageEl.type).toBe(AppShell)
    expect(demoPageEl.props.current).toBe('/inquiries')
    expect(JSON.stringify(demoPageEl.props.children)).toContain('zh-CN')

    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)
    const livePageEl = await pageMod.default()
    expect(livePageEl.type).toBe(AppShell)
    expect(livePageEl.props.current).toBe('/inquiries')
  })

  it('④ 四态严格区分：loading 态、404/501 接口未接入诚实态（绝不伪装为空列表）、500 错误重试恢复至真实 0 条 empty 态', async () => {
    let resolveInitialQuarantine!: (res: Response) => void
    let quarantineAttempt = 0

    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/merchant/inquiries?box=quarantine') {
        quarantineAttempt += 1
        if (quarantineAttempt === 1) {
          return await new Promise<Response>((res) => {
            resolveInitialQuarantine = res
          })
        }
        if (quarantineAttempt === 2) {
          return jsonResponse({ error: { code: 'internal_error' } }, 500)
        }
        return jsonResponse({ items: [] }, 200)
      }
      if (url === '/api/merchant/inquiry-rules') {
        return jsonResponse({ error: { code: 'not_found' } }, 404)
      }
      if (url === '/api/merchant/suppressions') {
        return jsonResponse({ error: { code: 'not_implemented' } }, 501)
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchSpy)

    const { InquiryRulesWorkbench } = await loadRulesModule<InquiryRulesWorkbenchModule>('inquiry-rules-workbench.tsx')
    root = createRoot(host)
    await act(async () => {
      root?.render(withIntl('zh-CN', h(InquiryRulesWorkbench, { locale: 'zh-CN' })))
    })

    // 1) 请求挂起时：隔离箱面板严格处于 loading 态
    const quarantinePanel = mustQuery(host, '[data-panel="quarantine"]')
    expect(quarantinePanel.getAttribute('data-section-state')).toBe('loading')
    expect(quarantinePanel.getAttribute('aria-busy')).toBe('true')

    await flushUi()

    // 2) 规则（404）与退信抑制（501）处于诚实 not_connected 态，绝不伪装成 empty
    const rulesPanel = mustQuery(host, '[data-panel="assignment-rules"]')
    const suppressionsPanel = mustQuery(host, '[data-panel="suppressions"]')
    expect(rulesPanel.getAttribute('data-section-state')).toBe('not_connected')
    expect(rulesPanel.querySelector('[data-honest-state="not-connected"]')).not.toBeNull()
    expect(suppressionsPanel.getAttribute('data-section-state')).toBe('not_connected')
    expect(suppressionsPanel.querySelector('[data-honest-state="not-connected"]')).not.toBeNull()

    // 3) 首次隔离箱返回 404：同样必须呈现 not_connected，绝不显示 empty 空态文案
    const zhCopy = JSON.parse(readFileSync(join(RULES_DIR, 'messages.zh-CN.json'), 'utf8')) as {
      quarantine: { emptyTitle: string; notConnectedTitle: string }
    }
    await act(async () => {
      resolveInitialQuarantine(jsonResponse({ error: { code: 'not_found' } }, 404))
    })
    await flushUi()

    expect(quarantinePanel.getAttribute('data-section-state')).toBe('not_connected')
    expect(quarantinePanel.textContent ?? '').toContain(zhCopy.quarantine.notConnectedTitle)
    expect(quarantinePanel.textContent ?? '').not.toContain(zhCopy.quarantine.emptyTitle)

    // 4) 点击重新检查（attempt 2 -> 500 错误态，带 role="alert" 与重试按钮）
    const recheckBtn = mustQuery<HTMLButtonElement>(quarantinePanel, '[data-quarantine-action="retry"]')
    await act(async () => {
      recheckBtn.click()
    })
    await flushUi()

    expect(quarantinePanel.getAttribute('data-section-state')).toBe('error')
    expect(quarantinePanel.querySelector('[role="alert"]')).not.toBeNull()

    // 5) 再次点击重试（attempt 3 -> 200 { items: [] }），恢复为真实 0 条 empty 态
    const retryBtn = mustQuery<HTMLButtonElement>(quarantinePanel, '[data-quarantine-action="retry"]')
    await act(async () => {
      retryBtn.click()
    })
    await flushUi()

    expect(quarantinePanel.getAttribute('data-section-state')).toBe('empty')
    expect(quarantinePanel.textContent ?? '').toContain(zhCopy.quarantine.emptyTitle)
  })

  it('⑤ 隔离箱放行回到主收件箱并展示回执，确认垃圾采用原生 <dialog> 二次确认（支持 Escape 焦点回退与同步加入抑制名单）', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/inquiries?box=quarantine' && method === 'GET') {
        return jsonResponse(SAMPLE_QUARANTINE_PAYLOAD, 200)
      }
      if (url === '/api/merchant/inquiry-rules' && method === 'GET') {
        return jsonResponse(SAMPLE_RULES_PAYLOAD, 200)
      }
      if (url === '/api/merchant/suppressions' && method === 'GET') {
        return jsonResponse(SAMPLE_SUPPRESSIONS_PAYLOAD, 200)
      }
      if (url === `/api/merchant/inquiries/${QUARANTINE_UUID_A}/release` && method === 'POST') {
        return jsonResponse({ released: true, targetBox: 'inbox' }, 200)
      }
      if (url === `/api/merchant/inquiries/${QUARANTINE_UUID_B}/spam` && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { addToSuppression?: boolean }
        return jsonResponse(
          {
            confirmedSpam: true,
            suppressionAdded: Boolean(body.addToSuppression),
            suppression: body.addToSuppression
              ? {
                  id: '77777777-8888-4999-8aaa-bbbbbbbbbb03',
                  recipientEmailSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
                  maskedHint: 'bl***@seo-spam-links.biz',
                  reason: 'SPAM_COMPLAINT',
                  createdAtIso: '2026-12-16T10:00:00.000Z',
                }
              : null,
          },
          200,
        )
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({ locale: 'zh-CN' })

    const quarantinePanel = mustQuery(host, '[data-panel="quarantine"]')
    expect(quarantinePanel.getAttribute('data-section-state')).toBe('ready')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toContain('klaus.weber@nordlicht-solar.de')

    const desktopTable = mustQuery(quarantinePanel, 'table[data-slot="quarantine-table"]')
    expect(desktopTable.querySelectorAll('tbody tr').length).toBe(2)

    // 1) 放行第 1 条隔离询盘 -> 调用 POST .../release，移出隔离箱并展示回到主收件箱回执与 /inquiries 跳转入口
    const releaseBtns = desktopTable.querySelectorAll<HTMLButtonElement>('[data-quarantine-action="release"]')
    await act(async () => {
      mustAt(releaseBtns, 0, 'release first item').click()
    })
    await flushUi()

    expect(fetchSpy.mock.calls.some(([u, i]) => String(u) === `/api/merchant/inquiries/${QUARANTINE_UUID_A}/release` && (i?.method ?? 'GET') === 'POST')).toBe(
      true,
    )
    expect(desktopTable.querySelectorAll('tbody tr').length).toBe(1)

    const releaseReceipt = mustQuery(quarantinePanel, '[data-quarantine-receipt="released"]')
    expect(releaseReceipt.querySelector('a[href="/inquiries"]')).not.toBeNull()

    // 2) 对剩余第 2 条点击“确认垃圾” -> 弹出原生 <dialog>，按 Escape 取消不发请求且焦点精准归还触发按钮
    const spamTriggerBtn = mustQuery<HTMLButtonElement>(desktopTable, '[data-quarantine-action="open-spam-dialog"]')
    spamTriggerBtn.focus()
    expect(document.activeElement).toBe(spamTriggerBtn)

    await act(async () => {
      spamTriggerBtn.click()
    })
    await flushUi()

    const spamDialog = mustQuery<HTMLDialogElement>(host, 'dialog#quarantine-confirm-spam-dialog')
    expect(spamDialog.open).toBe(true)
    expect(spamDialog.getAttribute('role')).toBeNull()
    expect(spamDialog.getAttribute('aria-modal')).toBeNull()
    expect(spamDialog.getAttribute('aria-labelledby')).toBeTruthy()

    const callsBeforeEsc = fetchSpy.mock.calls.length
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      if (spamDialog.dispatchEvent(cancelEv) && spamDialog.open) {
        spamDialog.close()
      }
    })
    await flushUi()

    expect(spamDialog.open).toBe(false)
    expect(fetchSpy.mock.calls.length).toBe(callsBeforeEsc)
    expect(document.activeElement).toBe(spamTriggerBtn)

    // 3) 再次打开确认垃圾弹窗，勾选“同步加入抑制名单”，确认后移出隔离箱（变为 empty 态）并同步出现在抑制名单中
    await act(async () => {
      spamTriggerBtn.click()
    })
    await flushUi()
    expect(spamDialog.open).toBe(true)

    const syncSuppressionCheckbox = mustQuery<HTMLInputElement>(spamDialog, 'input[name="addToSuppression"]')
    await act(async () => {
      setCheckboxValue(syncSuppressionCheckbox, true)
    })
    await flushUi()

    await act(async () => {
      mustQuery<HTMLButtonElement>(spamDialog, '[data-quarantine-action="confirm-spam"]').click()
    })
    await flushUi()

    const spamCall = fetchSpy.mock.calls.find(([u]) => String(u) === `/api/merchant/inquiries/${QUARANTINE_UUID_B}/spam`)
    expect(spamCall).toBeDefined()
    expect(JSON.parse(String(spamCall?.[1]?.body ?? '{}'))).toMatchObject({
      sourceBox: 'quarantine',
      confirmSpam: true,
      addToSuppression: true,
    })

    expect(quarantinePanel.getAttribute('data-section-state')).toBe('empty')
    expect(quarantinePanel.querySelector('[data-quarantine-receipt="spam"]')).not.toBeNull()

    const suppressionsTable = mustQuery(host, 'table[data-slot="suppressions-table"]')
    expect(suppressionsTable.querySelectorAll('tbody tr').length).toBe(3)
    expect(suppressionsTable.textContent ?? '').toContain('bl***@seo-spam-links.biz')
  })

  it('⑥ 自动分配规则新增/删除、指针拖拽 + 无障碍键盘上下移优先级排序、PUT 保存与 GET 回读顺序 100% 一致', async () => {
    let persistedRulesState = structuredClone(SAMPLE_RULES_PAYLOAD)
    type CapturedRulesPut = {
      assignmentMode: string
      fallbackAssigneeId: string | null
      rules: Array<{
        id: string
        priority: number
        position: number
        regionCode: string
        categoryCode: string
        assigneeId: string
        enabled: boolean
      }>
    }
    const capturedPuts: CapturedRulesPut[] = []

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/inquiries?box=quarantine') return jsonResponse({ items: [] }, 200)
      if (url === '/api/merchant/suppressions') return jsonResponse({ items: [] }, 200)
      if (url === '/api/merchant/inquiry-rules' && method === 'GET') {
        return jsonResponse(persistedRulesState, 200)
      }
      if (url === '/api/merchant/inquiry-rules' && method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as CapturedRulesPut
        capturedPuts.push(body)
        persistedRulesState = {
          ...persistedRulesState,
          assignmentMode: body.assignmentMode,
          fallbackAssigneeId: body.fallbackAssigneeId ?? MEMBER_UUID_CLARA,
          rules: body.rules.map((r, index) => ({
            id: r.id,
            priority: index + 1,
            regionCode: r.regionCode,
            categoryCode: r.categoryCode,
            assigneeId: r.assigneeId,
            enabled: r.enabled,
          })),
        }
        return jsonResponse(persistedRulesState, 200)
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({ locale: 'zh-CN' })

    const rulesPanel = mustQuery(host, '[data-panel="assignment-rules"]')
    const getDesktopRuleRegions = () =>
      Array.from(rulesPanel.querySelectorAll('table[data-slot="assignment-rules-table"] tbody tr[data-rule-row]')).map(
        (tr) => tr.getAttribute('data-rule-region') ?? '',
      )

    expect(getDesktopRuleRegions()).toEqual(['EU', 'NA', 'MEA'])

    // 1) 校验拦截重复 (EU, SOLAR_STORAGE) 组合，并同步 aria-invalid="true"
    const regionSelect = mustQuery<HTMLSelectElement>(rulesPanel, 'select[name="regionCode"]')
    const categorySelect = mustQuery<HTMLSelectElement>(rulesPanel, 'select[name="categoryCode"]')
    const assigneeSelect = mustQuery<HTMLSelectElement>(rulesPanel, 'select[name="assigneeSafeKey"]')
    expect(regionSelect.getAttribute('aria-invalid')).toBe('false')

    const firstMemberOptionValue = mustAt(
      Array.from(assigneeSelect.options).filter((opt) => opt.value !== ''),
      0,
      'first member option',
    ).value

    await act(async () => {
      setControlValue(regionSelect, 'EU')
      setControlValue(categorySelect, 'SOLAR_STORAGE')
      setControlValue(assigneeSelect, firstMemberOptionValue)
    })
    await flushUi()

    await act(async () => {
      mustQuery<HTMLButtonElement>(rulesPanel, '[data-rules-action="submit-rule"]').click()
    })
    await flushUi()

    expect(rulesPanel.querySelector('#rule-form-error[role="alert"]')).not.toBeNull()
    expect(regionSelect.getAttribute('aria-invalid')).toBe('true')
    expect(getDesktopRuleRegions()).toEqual(['EU', 'NA', 'MEA'])

    // 2) 新增合法规则 (SEA, PACKAGING -> Alice) -> 追加至末尾 ['EU', 'NA', 'MEA', 'SEA']
    await act(async () => {
      setControlValue(regionSelect, 'SEA')
      setControlValue(categorySelect, 'PACKAGING')
    })
    await flushUi()

    await act(async () => {
      mustQuery<HTMLButtonElement>(rulesPanel, '[data-rules-action="submit-rule"]').click()
    })
    await flushUi()

    expect(getDesktopRuleRegions()).toEqual(['EU', 'NA', 'MEA', 'SEA'])

    // 3) 无障碍键盘“上移 / 下移”按钮核验：min-h-11、首行上移禁用、末行下移禁用、点击末行上移两次 -> ['EU', 'SEA', 'NA', 'MEA']
    const getDesktopRows = () =>
      Array.from(rulesPanel.querySelectorAll<HTMLTableRowElement>('table[data-slot="assignment-rules-table"] tbody tr[data-rule-row]'))

    const firstRowMoveUp = mustQuery<HTMLButtonElement>(mustAt(getDesktopRows(), 0), '[data-rules-action="move-up"]')
    const lastRowMoveDown = mustQuery<HTMLButtonElement>(mustAt(getDesktopRows(), 3), '[data-rules-action="move-down"]')
    expect(firstRowMoveUp.className).toContain('min-h-11')
    expect(firstRowMoveUp.disabled).toBe(true)
    expect(lastRowMoveDown.className).toContain('min-h-11')
    expect(lastRowMoveDown.disabled).toBe(true)

    // 将 SEA 从第 4 位上移两次到第 2 位
    await act(async () => {
      mustQuery<HTMLButtonElement>(mustAt(getDesktopRows(), 3), '[data-rules-action="move-up"]').click()
    })
    await flushUi()
    expect(getDesktopRuleRegions()).toEqual(['EU', 'NA', 'SEA', 'MEA'])

    await act(async () => {
      mustQuery<HTMLButtonElement>(mustAt(getDesktopRows(), 2), '[data-rules-action="move-up"]').click()
    })
    await flushUi()
    expect(getDesktopRuleRegions()).toEqual(['EU', 'SEA', 'NA', 'MEA'])

    // 无障碍 aria-live 读屏播报已更新新优先级位置
    const liveAnnouncer = mustQuery(host, '[data-rules-live-announcer]')
    expect(liveAnnouncer.getAttribute('aria-live')).toBe('polite')
    expect((liveAnnouncer.textContent ?? '').trim().length).toBeGreaterThan(0)

    // 4) 指针拖拽排序：将第 2 位（index 1: SEA）拖拽至第 1 位（index 0: EU） -> ['SEA', 'EU', 'NA', 'MEA']
    const rowsBeforeDrag = getDesktopRows()
    const dragSourceRow = mustAt(rowsBeforeDrag, 1)
    const dropTargetRow = mustAt(rowsBeforeDrag, 0)

    await act(async () => {
      dragSourceRow.dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true }))
      dropTargetRow.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }))
      dropTargetRow.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
      dragSourceRow.dispatchEvent(new Event('dragend', { bubbles: true }))
    })
    await flushUi()

    expect(getDesktopRuleRegions()).toEqual(['SEA', 'EU', 'NA', 'MEA'])

    // 5) 删除最后一条规则（MEA）并切换兜底负责人为 Bruno
    await act(async () => {
      mustQuery<HTMLButtonElement>(mustAt(getDesktopRows(), 3), '[data-rules-action="delete-rule"]').click()
    })
    await flushUi()
    expect(getDesktopRuleRegions()).toEqual(['SEA', 'EU', 'NA'])

    const fallbackSelect = mustQuery<HTMLSelectElement>(rulesPanel, 'select[name="fallbackAssignee"]')
    const brunoSafeKey = mustAt(
      Array.from(fallbackSelect.options).filter((o) => o.textContent?.includes('Bruno')),
      0,
      'Bruno fallback option',
    ).value
    await act(async () => {
      setControlValue(fallbackSelect, brunoSafeKey)
    })
    await flushUi()

    // 6) 点击保存规则（PUT /api/merchant/inquiry-rules）-> 校验载荷顺序，且卸载重新挂载从 GET 回读顺序 100% 一致
    await act(async () => {
      mustQuery<HTMLButtonElement>(rulesPanel, '[data-rules-action="save-rules"]').click()
    })
    await flushUi()

    const savedPut = mustAt(capturedPuts, 0, 'PUT /api/merchant/inquiry-rules')
    expect(savedPut.fallbackAssigneeId).toBe(MEMBER_UUID_BRUNO)
    expect(savedPut.rules.map((r) => ({ region: r.regionCode, priority: r.priority, position: r.position }))).toEqual([
      { region: 'SEA', priority: 1, position: 1 },
      { region: 'EU', priority: 2, position: 2 },
      { region: 'NA', priority: 3, position: 3 },
    ])
    expect(rulesPanel.querySelector('[data-rules-receipt="saved"]')).not.toBeNull()

    // 卸载并重新挂载，模拟刷新页面从 GET /api/merchant/inquiry-rules 回读
    await act(async () => {
      root?.unmount()
    })
    root = null
    await mountWorkbench({ locale: 'zh-CN' })

    const reloadedRegions = Array.from(
      host.querySelectorAll('[data-panel="assignment-rules"] table[data-slot="assignment-rules-table"] tbody tr[data-rule-row]'),
    ).map((tr) => tr.getAttribute('data-rule-region') ?? '')
    expect(reloadedRegions).toEqual(['SEA', 'EU', 'NA'])
  })

  it('⑦ 只读角色（viewer 或 403 响应）禁用规则写操作并展示权限说明', async () => {
    let putCalled = 0
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/inquiries?box=quarantine') return jsonResponse({ items: [] }, 200)
      if (url === '/api/merchant/suppressions') return jsonResponse({ items: [] }, 200)
      if (url === '/api/merchant/inquiry-rules' && method === 'GET') {
        return jsonResponse(SAMPLE_RULES_PAYLOAD, 200)
      }
      if (url === '/api/merchant/inquiry-rules' && method === 'PUT') {
        putCalled += 1
        return jsonResponse({ error: { code: 'forbidden' } }, 403)
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchSpy)

    // 1) viewer 角色直接进入只读保护模式
    await mountWorkbench({ locale: 'zh-CN', userRole: 'viewer' })

    const viewerRulesPanel = mustQuery(host, '[data-panel="assignment-rules"]')
    expect(viewerRulesPanel.getAttribute('data-rules-readonly')).toBe('true')
    expect(viewerRulesPanel.querySelector('[data-readonly-banner="true"]')).not.toBeNull()
    expect(mustQuery<HTMLButtonElement>(viewerRulesPanel, '[data-rules-action="submit-rule"]').disabled).toBe(true)
    expect(mustQuery<HTMLButtonElement>(viewerRulesPanel, '[data-rules-action="save-rules"]').disabled).toBe(true)
    expect(mustQuery<HTMLSelectElement>(viewerRulesPanel, 'select[name="fallbackAssignee"]').disabled).toBe(true)

    const allMoveDownBtns = viewerRulesPanel.querySelectorAll<HTMLButtonElement>('[data-rules-action="move-down"]')
    expect(allMoveDownBtns.length).toBeGreaterThan(0)
    for (const btn of Array.from(allMoveDownBtns)) {
      expect(btn.disabled).toBe(true)
    }
    expect(putCalled).toBe(0)

    // 2) 会话初始可写但服务端 PUT 返回 403 -> 提示无权并锁定为只读态，绝不伪装保存成功
    await act(async () => {
      root?.unmount()
    })
    root = null
    await mountWorkbench({ locale: 'zh-CN', userRole: 'editor' })

    const editorRulesPanel = mustQuery(host, '[data-panel="assignment-rules"]')
    expect(editorRulesPanel.getAttribute('data-rules-readonly')).toBe('false')

    await act(async () => {
      mustQuery<HTMLButtonElement>(editorRulesPanel, '[data-rules-action="save-rules"]').click()
    })
    await flushUi()

    expect(putCalled).toBe(1)
    expect(editorRulesPanel.getAttribute('data-rules-readonly')).toBe('true')
    expect(editorRulesPanel.querySelector('[data-readonly-banner="true"]')).not.toBeNull()
    expect(editorRulesPanel.querySelector('[data-rules-receipt="saved"]')).toBeNull()
  })

  it('⑧ 退信抑制名单查看、<search> 关键词筛选、R-057 零明文展示及原生 <dialog> 二次确认移除（含风险说明）', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/inquiries?box=quarantine') return jsonResponse({ items: [] }, 200)
      if (url === '/api/merchant/inquiry-rules') return jsonResponse(SAMPLE_RULES_PAYLOAD, 200)
      if (url === '/api/merchant/suppressions' && method === 'GET') {
        return jsonResponse(SAMPLE_SUPPRESSIONS_PAYLOAD, 200)
      }
      if (url === '/api/merchant/suppressions' && method === 'DELETE') {
        return jsonResponse({ removed: true }, 200)
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({ locale: 'zh-CN' })

    const suppressionsPanel = mustQuery(host, '[data-panel="suppressions"]')
    expect(suppressionsPanel.getAttribute('data-section-state')).toBe('ready')
    // R-057 零明文核验：后端夹带的明文邮箱绝不出现在 DOM 中
    expect(suppressionsPanel.innerHTML).not.toContain('complaint.raw-pii@strict-mailbox.org')
    expect(suppressionsPanel.innerHTML).not.toMatch(RAW_UUID_RE)

    // <search> 语义地标与关键词筛选
    const searchEl = mustQuery(suppressionsPanel, 'search')
    const filterInput = mustQuery<HTMLInputElement>(searchEl, 'input[name="suppressionKeyword"]')
    const getSuppressionRows = () => suppressionsPanel.querySelectorAll('table[data-slot="suppressions-table"] tbody tr[data-suppression-row]')
    expect(getSuppressionRows().length).toBe(2)

    await act(async () => {
      setControlValue(filterInput, 'foundry.de')
    })
    await flushUi()
    expect(getSuppressionRows().length).toBe(1)

    // 清空筛选恢复 2 条
    await act(async () => {
      setControlValue(filterInput, '')
    })
    await flushUi()
    expect(getSuppressionRows().length).toBe(2)

    // 点击移除 -> 弹出原生 <dialog> 二次确认并展示发信信誉/二次退信风险说明
    const removeTriggerBtn = mustQuery<HTMLButtonElement>(mustAt(getSuppressionRows(), 0), '[data-suppressions-action="open-remove-dialog"]')
    removeTriggerBtn.focus()

    await act(async () => {
      removeTriggerBtn.click()
    })
    await flushUi()

    const removeDialog = mustQuery<HTMLDialogElement>(host, 'dialog#suppression-remove-confirm-dialog')
    expect(removeDialog.open).toBe(true)
    expect(removeDialog.getAttribute('role')).toBeNull()
    expect(removeDialog.getAttribute('aria-modal')).toBeNull()
    expect(removeDialog.querySelector('[data-suppression-risk-warning="true"]')).not.toBeNull()

    // 先点取消：不发 DELETE 请求且焦点回到触发按钮
    await act(async () => {
      mustQuery<HTMLButtonElement>(removeDialog, '[data-suppressions-action="cancel-remove"]').click()
    })
    await flushUi()

    expect(removeDialog.open).toBe(false)
    expect(fetchSpy.mock.calls.some(([, i]) => (i?.method ?? 'GET') === 'DELETE')).toBe(false)
    expect(document.activeElement).toBe(removeTriggerBtn)

    // 再次打开并确认移除 -> 发出 DELETE /api/merchant/suppressions，列表减少至 1 条并展示回执
    await act(async () => {
      removeTriggerBtn.click()
    })
    await flushUi()
    await act(async () => {
      mustQuery<HTMLButtonElement>(removeDialog, '[data-suppressions-action="confirm-remove"]').click()
    })
    await flushUi()

    const deleteCall = fetchSpy.mock.calls.find(([u, i]) => String(u) === '/api/merchant/suppressions' && i?.method === 'DELETE')
    expect(deleteCall).toBeDefined()
    expect(JSON.parse(String(deleteCall?.[1]?.body ?? '{}'))).toMatchObject({
      id: SUPPRESSION_UUID_1,
    })
    expect(getSuppressionRows().length).toBe(1)
    expect(suppressionsPanel.querySelector('[data-suppressions-receipt="removed"]')).not.toBeNull()
  })

  it('⑨ 英文（en）全链路零中文字符残留、零 36 位 UUID 泄漏、桌面 <table> + 390px 移动卡片双形态及全交互控件 min-h-11', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/merchant/inquiries?box=quarantine') return jsonResponse(SAMPLE_QUARANTINE_PAYLOAD, 200)
      if (url === '/api/merchant/inquiry-rules') return jsonResponse(SAMPLE_RULES_PAYLOAD, 200)
      if (url === '/api/merchant/suppressions') return jsonResponse(SAMPLE_SUPPRESSIONS_PAYLOAD, 200)
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({ locale: 'en', viewportMode: 'mobile' })

    // 打开确认垃圾弹窗一并检查移动底部弹层与全英文文案
    const mobileSpamTrigger = mustQuery<HTMLButtonElement>(
      host,
      '[data-panel="quarantine"] [data-layout="mobile-cards"] [data-quarantine-action="open-spam-dialog"]',
    )
    await act(async () => {
      mobileSpamTrigger.click()
    })
    await flushUi()

    const spamDialog = mustQuery<HTMLDialogElement>(host, 'dialog#quarantine-confirm-spam-dialog')
    expect(spamDialog.open).toBe(true)
    expect(spamDialog.getAttribute('data-overlay-mode')).toBe('mobile')
    expect(spamDialog.querySelector('[data-bottom-sheet-handle]')).not.toBeNull()
    expect(spamDialog.className).toContain('safe-area-inset-bottom')

    // 1) 零中文残留与零 36 位原始 UUID 泄漏
    expect(host.textContent ?? '').not.toMatch(CJK_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    for (const el of Array.from(host.querySelectorAll('[aria-label]'))) {
      expect(el.getAttribute('aria-label') ?? '').not.toMatch(CJK_RE)
    }

    // 2) 三大面板均同时具备桌面端语义化 <table> 与 390px 移动端堆叠卡片且带 min-w-0 防横向溢出
    for (const panelName of ['quarantine', 'assignment-rules', 'suppressions']) {
      const panel = mustQuery(host, `[data-panel="${panelName}"]`)
      expect(panel.querySelector('[data-layout="desktop-table"] table')).not.toBeNull()
      const mobileCards = mustQuery(panel, '[data-layout="mobile-cards"]')
      expect(mobileCards.className).toContain('min-w-0')
    }

    // 3) 全部交互控件（button / select / 非 checkbox|radio 的 input）均满足 min-h-11（>=44px）触控尺寸
    const interactiveControls = host.querySelectorAll<HTMLElement>('button, select, input:not([type="checkbox"]):not([type="radio"])')
    expect(interactiveControls.length).toBeGreaterThan(15)
    for (const ctrl of Array.from(interactiveControls)) {
      expect(ctrl.className, `control <${ctrl.tagName.toLowerCase()}> missing min-h-11: ${ctrl.outerHTML}`).toContain('min-h-11')
    }
  })
})
