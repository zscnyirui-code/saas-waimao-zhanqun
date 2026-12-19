// @vitest-environment happy-dom
// ADM-EDITOR-FORM-DESIGNER 独立验收测试（J2-03 TDD 先红后锁）：
// 1. 独占路径完备性、纯同构模型零 'use client'、Tokens v2 零硬编码色值、双语键结构 100% 递归对称与零内部规格代号泄露；
// 2. 硬性规则 1：email 字段永久锁定为 required，界面禁用 optional/hidden，纯函数拦截任何试图隐藏或改为选填的变更；
// 3. 硬性规则 2：必填/选填/隐藏切换，隐藏字段绝不进入 buildCompiledBuyerFormFields 编译产物与 390px 买家预览；
// 4. 硬性规则 3：非隐藏字段支持 en / zh-CN / zh-TW 三语标签编辑，任一缺失时内联高亮报错并 0 次 PUT 请求硬拦截保存；
// 5. 右侧 390px 买家预览支持切换 en / zh-CN / zh-TW，实时同步标签文本、隐藏字段剔除与必填星标；
// 6. 保存进行中防连点互斥锁、保存成功回执（提示重新发布站点后对外生效）、500 失败保留本地草稿一键重试；
// 7. 403 只读角色禁用保存与权限说明、404/501/503 诚实降级不伪造数据、36 位 UUID 全量脱敏、min-h-11 触控与路由加载/错误边界。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requireSessionMock, isUnprovisionedLocalDemoSessionMock, getDbMock, loadHomeDraftMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  isUnprovisionedLocalDemoSessionMock: vi.fn(),
  getDbMock: vi.fn(),
  loadHomeDraftMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: isUnprovisionedLocalDemoSessionMock,
}))
vi.mock('@/server/db', () => ({
  getDb: getDbMock,
}))
vi.mock('@/server/pages', () => ({
  loadHomeDraft: loadHomeDraftMock,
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
const ROUTE_DIR = resolve(HERE, '../src/app/editor/form-designer')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555511'
const USER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee22'
const SITE_UUID = '99999999-8888-4777-8666-555555555533'
const RECEIPT_UUID = '77777777-6666-4555-8444-333333333399'

type AdminUiLocale = 'zh-CN' | 'en'
type BuyerFormLocale = 'en' | 'zh-CN' | 'zh-TW'
type InquiryFieldVisibility = 'required' | 'optional' | 'hidden'
type InquiryFieldInputKind = 'email' | 'text' | 'tel' | 'textarea'
type DesignerFieldKey = 'email' | 'name' | 'company' | 'country' | 'phone' | 'quantity' | 'message'

type TrilingualFieldLabels = Readonly<Record<BuyerFormLocale, string>>

interface InquiryDesignerField {
  readonly key: DesignerFieldKey
  readonly visibility: InquiryFieldVisibility
  readonly lockedRequired: boolean
  readonly inputKind: InquiryFieldInputKind
  readonly labels: TrilingualFieldLabels
}

interface CompiledBuyerFormField {
  readonly key: DesignerFieldKey
  readonly visibility: 'required' | 'optional'
  readonly required: boolean
  readonly inputKind: InquiryFieldInputKind
  readonly labels: TrilingualFieldLabels
  readonly activeLabel: string
}

interface FormDesignerSiteSummary {
  readonly siteShortRef: string
  readonly workspaceShortRef: string
  readonly scopeKey: string
  readonly hasSite: boolean
}

type FormDesignerLoadStatus = 'ready' | 'unconnected' | 'forbidden' | 'unauthenticated' | 'load_error'

interface FormDesignerLoadSnapshot {
  readonly status: FormDesignerLoadStatus
  readonly canEdit: boolean
  readonly fields: readonly InquiryDesignerField[]
  readonly updatedAtIso: string | null
  readonly errorDetail: string | null
}

interface FieldValidationIssue {
  readonly fieldKey: DesignerFieldKey
  readonly locale?: BuyerFormLocale
  readonly code: 'EMAIL_MUST_BE_REQUIRED' | 'LABEL_REQUIRED' | 'LABEL_UNSAFE_TEXT'
}

interface FormDesignerValidationResult {
  readonly canSave: boolean
  readonly issues: readonly FieldValidationIssue[]
}

type VisibilityTransitionResult =
  | { readonly ok: true; readonly fields: readonly InquiryDesignerField[] }
  | { readonly ok: false; readonly reason: 'EMAIL_LOCKED_REQUIRED'; readonly fields: readonly InquiryDesignerField[] }

interface InquiryFieldsSavePayload {
  readonly fields: readonly {
    readonly key: DesignerFieldKey
    readonly visibility: InquiryFieldVisibility
    readonly required: boolean
    readonly labels: TrilingualFieldLabels
  }[]
  readonly compiledFields: readonly CompiledBuyerFormField[]
  readonly extraFields: readonly ('company' | 'phone' | 'country' | 'quantity')[]
  readonly baseUpdatedAt?: string
}

type FormDesignerSaveOutcome =
  | {
      readonly status: 'saved'
      readonly fields: readonly InquiryDesignerField[]
      readonly updatedAtIso: string | null
      readonly receiptRef: string | null
    }
  | { readonly status: 'forbidden'; readonly errorDetail: string | null }
  | { readonly status: 'unconnected'; readonly errorDetail: string | null }
  | { readonly status: 'validation_error'; readonly errorDetail: string | null }
  | { readonly status: 'save_error'; readonly errorDetail: string | null }

interface FormDesignerModelModule {
  readonly BUYER_FORM_LOCALES: readonly BuyerFormLocale[]
  readonly INQUIRY_FIELD_VISIBILITIES: readonly InquiryFieldVisibility[]
  readonly DESIGNER_FIELD_KEYS: readonly DesignerFieldKey[]
  readonly FORM_DESIGNER_API_ENDPOINTS: {
    readonly getInquiryFormFields: (siteId: string, locale?: BuyerFormLocale) => string
    readonly putInquiryFormFields: (siteId: string) => string
  }
  readonly containsRawUuid: (value: string) => boolean
  readonly toShortDesignerRef: (rawId: string, prefix?: 'SITE' | 'ORG' | 'FRM' | 'REF') => string
  readonly redactRawUuids: (value: string, prefix?: 'SITE' | 'ORG' | 'FRM' | 'REF') => string
  readonly buildFormDesignerSiteSummary: (input: {
    readonly rawTenantId: string
    readonly rawSiteId: string | null
    readonly locale?: AdminUiLocale
  }) => FormDesignerSiteSummary
  readonly createDefaultInquiryDesignerFields: () => readonly InquiryDesignerField[]
  readonly isLockedRequiredField: (fieldKey: string) => boolean
  readonly setInquiryFieldVisibility: (
    fields: readonly InquiryDesignerField[],
    fieldKey: DesignerFieldKey,
    nextVisibility: InquiryFieldVisibility,
  ) => VisibilityTransitionResult
  readonly updateInquiryFieldLabel: (
    fields: readonly InquiryDesignerField[],
    fieldKey: DesignerFieldKey,
    locale: BuyerFormLocale,
    nextLabel: string,
  ) => readonly InquiryDesignerField[]
  readonly validateInquiryFormDesignerDraft: (fields: readonly InquiryDesignerField[]) => FormDesignerValidationResult
  readonly buildCompiledBuyerFormFields: (fields: readonly InquiryDesignerField[], activeLocale?: BuyerFormLocale) => readonly CompiledBuyerFormField[]
  readonly buildInquiryFieldsSavePayload: (fields: readonly InquiryDesignerField[], baseUpdatedAt?: string | null) => InquiryFieldsSavePayload
  readonly normalizeInquiryFieldsLoadResponse: (httpStatus: number, payload: unknown) => FormDesignerLoadSnapshot
  readonly normalizeInquiryFieldsSaveResponse: (
    httpStatus: number,
    payload: unknown,
    submittedFields: readonly InquiryDesignerField[],
  ) => FormDesignerSaveOutcome
}

interface FormDesignerWorkbenchProps {
  readonly locale: AdminUiLocale
  readonly siteId: string | null
  readonly siteSummary: FormDesignerSiteSummary
  readonly initialReadOnly?: boolean
  readonly autoFetch?: boolean
}

interface FormDesignerWorkbenchModule {
  readonly FormDesignerWorkbench: ComponentType<FormDesignerWorkbenchProps>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadRouteModule<T>(fileName: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, fileName)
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

function collectRouteFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...collectRouteFiles(abs))
    else if (entry.isFile()) files.push(abs)
  }
  return files
}

function setNativeInputValue(input: HTMLInputElement, nextValue: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (setter) {
    setter.call(input, nextValue)
  } else {
    input.value = nextValue
  }
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function buildSampleServerPayload(overrides?: Record<string, unknown>) {
  return {
    canEdit: true,
    updatedAt: '2026-12-17T08:30:00.000Z',
    fields: [
      {
        key: 'email',
        visibility: 'required',
        labels: { en: 'Business Email', 'zh-CN': '商务邮箱', 'zh-TW': '商務信箱' },
      },
      {
        key: 'name',
        visibility: 'required',
        labels: { en: 'Contact Name', 'zh-CN': '联系人姓名', 'zh-TW': '聯絡人姓名' },
      },
      {
        key: 'company',
        visibility: 'optional',
        labels: { en: 'Company Name', 'zh-CN': '公司名称', 'zh-TW': '公司名稱' },
      },
      {
        key: 'country',
        visibility: 'optional',
        labels: { en: 'Country or Region', 'zh-CN': '国家或地区', 'zh-TW': '國家或地區' },
      },
      {
        key: 'phone',
        visibility: 'hidden',
        labels: { en: 'Phone or WhatsApp', 'zh-CN': '电话或即时通讯', 'zh-TW': '電話或即時通訊' },
      },
      {
        key: 'quantity',
        visibility: 'optional',
        labels: { en: 'Target Order Quantity', 'zh-CN': '预计采购数量', 'zh-TW': '預計採購數量' },
      },
      {
        key: 'message',
        visibility: 'required',
        labels: { en: 'Inquiry Details', 'zh-CN': '询盘需求备注', 'zh-TW': '詢盤需求備註' },
      },
    ],
    ...overrides,
  }
}

describe('ADM-EDITOR-FORM-DESIGNER · 询价表单字段设计器、三语标签校验与 390 买家预览专页', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
    getDbMock.mockReset()
    loadHomeDraftMock.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: AdminUiLocale, node: ReactNode) {
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => root.render(h(NextIntlClientProvider, providerProps)))
  }

  async function flushMicrotasks() {
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
  }

  it('1. 独占路径文件齐备、Tokens v2 零硬编码色值、zh-CN/en 键集 100% 递归对称且零内部规格代号泄露', () => {
    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'form-designer-model.ts',
      'form-designer-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of expectedFiles) {
      expect(existsSync(resolve(ROUTE_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(resolve(ROUTE_DIR, 'form-designer-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(resolve(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const forbiddenInternalCodeRe =
      /\b(?:UI-ED-02a|UI-ED-02b|C3-12|F03|DSN-AUTO|ADM-EDITOR-FORM-DESIGNER|A3-15|A3-06|A3-04|B2-07|B2-05|B2-06|C9-04|C9-05|L09|L12|R3|I1)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/i

    for (const abs of collectRouteFiles(ROUTE_DIR)) {
      const content = readFileSync(abs, 'utf8')
      expect(content, `${abs} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${abs} 禁止 rgb/hsl 硬编码函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${abs} 禁止 100vw 溢出风险`).not.toMatch(/\b100vw\b/)
      expect(content, `${abs} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(content, `${abs} 禁止泄露内部编号或调试字样`).not.toMatch(forbiddenInternalCodeRe)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).length).toBeGreaterThan(25)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `英文空值: ${k}`).not.toBe('')
      expect(v, `英文不应残留中文: ${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `中文空值: ${k}`).not.toBe('')
    }
  })

  it('2. 硬性规则 1：email 邮箱字段永久锁定为 required，纯函数拦截任何 optional/hidden 变更且界面禁用切换', async () => {
    const model = await loadRouteModule<FormDesignerModelModule>('form-designer-model.ts')
    const { FormDesignerWorkbench } = await loadRouteModule<FormDesignerWorkbenchModule>('form-designer-workbench.tsx')

    expect(model.isLockedRequiredField('email')).toBe(true)
    expect(model.isLockedRequiredField('company')).toBe(false)

    const initialFields = model.createDefaultInquiryDesignerFields()
    const hideAttempt = model.setInquiryFieldVisibility(initialFields, 'email', 'hidden')
    expect(hideAttempt.ok).toBe(false)
    if (!hideAttempt.ok) {
      expect(hideAttempt.reason).toBe('EMAIL_LOCKED_REQUIRED')
    }
    expect(hideAttempt.fields.find((f) => f.key === 'email')?.visibility).toBe('required')

    const optionalAttempt = model.setInquiryFieldVisibility(initialFields, 'email', 'optional')
    expect(optionalAttempt.ok).toBe(false)
    expect(optionalAttempt.fields.find((f) => f.key === 'email')?.visibility).toBe('required')

    // 即便外部构造篡改了 email 可见度，校验器也必须拦截保存
    const tampered = initialFields.map((f) => (f.key === 'email' ? { ...f, visibility: 'hidden' as const } : f))
    const tamperedValidation = model.validateInquiryFormDesignerDraft(tampered)
    expect(tamperedValidation.canSave).toBe(false)
    expect(tamperedValidation.issues.some((i) => i.fieldKey === 'email' && i.code === 'EMAIL_MUST_BE_REQUIRED')).toBe(true)

    const fetchMock = vi.fn(async () => new Response(JSON.stringify(buildSampleServerPayload()), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const summary = model.buildFormDesignerSiteSummary({ rawTenantId: TENANT_UUID, rawSiteId: SITE_UUID, locale: 'zh-CN' })
    await mountWithIntl('zh-CN', h(FormDesignerWorkbench, { locale: 'zh-CN', siteId: SITE_UUID, siteSummary: summary, autoFetch: true }))
    await flushMicrotasks()

    const emailRequiredBtn = host.querySelector<HTMLButtonElement>('button[data-visibility-option="email:required"]')
    const emailOptionalBtn = host.querySelector<HTMLButtonElement>('button[data-visibility-option="email:optional"]')
    const emailHiddenBtn = host.querySelector<HTMLButtonElement>('button[data-visibility-option="email:hidden"]')

    expect(emailRequiredBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(emailOptionalBtn?.disabled).toBe(true)
    expect(emailHiddenBtn?.disabled).toBe(true)
    expect(host.querySelector('[data-email-locked-badge="true"]')).not.toBeNull()

    await act(async () => {
      emailHiddenBtn?.click()
      emailOptionalBtn?.click()
    })

    expect(host.querySelector('[data-preview-field="email"]')?.getAttribute('data-preview-required')).toBe('true')
  })

  it('3. 硬性规则 2：必填/选填/隐藏三态切换，隐藏字段绝不进入 buildCompiledBuyerFormFields 编译产物与 390 买家预览', async () => {
    const model = await loadRouteModule<FormDesignerModelModule>('form-designer-model.ts')
    const { FormDesignerWorkbench } = await loadRouteModule<FormDesignerWorkbenchModule>('form-designer-workbench.tsx')

    let fields = model.createDefaultInquiryDesignerFields()
    const hideCompany = model.setInquiryFieldVisibility(fields, 'company', 'hidden')
    expect(hideCompany.ok).toBe(true)
    fields = hideCompany.fields

    const hideCountry = model.setInquiryFieldVisibility(fields, 'country', 'hidden')
    expect(hideCountry.ok).toBe(true)
    fields = hideCountry.fields

    const requireQuantity = model.setInquiryFieldVisibility(fields, 'quantity', 'required')
    expect(requireQuantity.ok).toBe(true)
    fields = requireQuantity.fields

    const compiled = model.buildCompiledBuyerFormFields(fields, 'en')
    expect(compiled.map((f) => f.key)).not.toContain('company')
    expect(compiled.map((f) => f.key)).not.toContain('country')
    expect(compiled.find((f) => f.key === 'email')?.required).toBe(true)
    expect(compiled.find((f) => f.key === 'quantity')?.required).toBe(true)

    const savePayload = model.buildInquiryFieldsSavePayload(fields)
    expect(savePayload.compiledFields.map((f) => f.key)).not.toContain('company')
    expect(savePayload.compiledFields.map((f) => f.key)).not.toContain('country')
    expect(savePayload.extraFields).not.toContain('company')
    expect(savePayload.extraFields).not.toContain('country')
    expect(savePayload.extraFields).toContain('quantity')

    const fetchMock = vi.fn(async () => new Response(JSON.stringify(buildSampleServerPayload()), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const summary = model.buildFormDesignerSiteSummary({ rawTenantId: TENANT_UUID, rawSiteId: SITE_UUID, locale: 'zh-CN' })
    await mountWithIntl('zh-CN', h(FormDesignerWorkbench, { locale: 'zh-CN', siteId: SITE_UUID, siteSummary: summary, autoFetch: true }))
    await flushMicrotasks()

    // 初始 phone 为 hidden，不应出现在 390 买家预览；company 为 optional（无必填星标）
    expect(host.querySelector('[data-buyer-preview="390"]')).not.toBeNull()
    expect(host.querySelector('[data-preview-field="phone"]')).toBeNull()
    expect(host.querySelector('[data-preview-field="company"]')?.getAttribute('data-preview-required')).toBe('false')
    expect(host.querySelector('[data-preview-asterisk="company"]')).toBeNull()

    // 将 company 切换为 required -> 买家预览立即出现必填星标
    const companyReqBtn = host.querySelector<HTMLButtonElement>('button[data-visibility-option="company:required"]')
    await act(async () => companyReqBtn?.click())
    expect(host.querySelector('[data-preview-field="company"]')?.getAttribute('data-preview-required')).toBe('true')
    expect(host.querySelector('[data-preview-asterisk="company"]')).not.toBeNull()

    // 将 company 切换为 hidden -> 立即从 390 买家预览剔除
    const companyHideBtn = host.querySelector<HTMLButtonElement>('button[data-visibility-option="company:hidden"]')
    await act(async () => companyHideBtn?.click())
    expect(host.querySelector('[data-preview-field="company"]')).toBeNull()
  })

  it('4. 右侧 390px 买家预览支持 en / zh-CN / zh-TW 三语切换并实时同步标签编辑', async () => {
    const model = await loadRouteModule<FormDesignerModelModule>('form-designer-model.ts')
    const { FormDesignerWorkbench } = await loadRouteModule<FormDesignerWorkbenchModule>('form-designer-workbench.tsx')

    const fetchMock = vi.fn(async () => new Response(JSON.stringify(buildSampleServerPayload()), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const summary = model.buildFormDesignerSiteSummary({ rawTenantId: TENANT_UUID, rawSiteId: SITE_UUID, locale: 'zh-CN' })
    await mountWithIntl('zh-CN', h(FormDesignerWorkbench, { locale: 'zh-CN', siteId: SITE_UUID, siteSummary: summary, autoFetch: true }))
    await flushMicrotasks()

    const enInput = host.querySelector<HTMLInputElement>('input[data-label-input="company:en"]')
    const zhCnInput = host.querySelector<HTMLInputElement>('input[data-label-input="company:zh-CN"]')
    const zhTwInput = host.querySelector<HTMLInputElement>('input[data-label-input="company:zh-TW"]')
    expect(enInput).not.toBeNull()
    expect(zhCnInput).not.toBeNull()
    expect(zhTwInput).not.toBeNull()

    await act(async () => {
      if (enInput) setNativeInputValue(enInput, 'Buyer Enterprise Name')
      if (zhCnInput) setNativeInputValue(zhCnInput, '采购企业全称')
      if (zhTwInput) setNativeInputValue(zhTwInput, '採購企業全稱')
    })

    const previewEnBtn = host.querySelector<HTMLButtonElement>('button[data-preview-locale="en"]')
    const previewZhCnBtn = host.querySelector<HTMLButtonElement>('button[data-preview-locale="zh-CN"]')
    const previewZhTwBtn = host.querySelector<HTMLButtonElement>('button[data-preview-locale="zh-TW"]')

    await act(async () => previewEnBtn?.click())
    expect(host.querySelector('[data-preview-field="company"]')?.textContent).toContain('Buyer Enterprise Name')

    await act(async () => previewZhCnBtn?.click())
    expect(host.querySelector('[data-preview-field="company"]')?.textContent).toContain('采购企业全称')

    await act(async () => previewZhTwBtn?.click())
    expect(host.querySelector('[data-preview-field="company"]')?.textContent).toContain('採購企業全稱')
  })

  it('5. 硬性规则 3：任一非隐藏字段缺少 en / zh-CN / zh-TW 标签时立即内联高亮报错且 0 次 PUT 请求硬拦截保存', async () => {
    const model = await loadRouteModule<FormDesignerModelModule>('form-designer-model.ts')
    const { FormDesignerWorkbench } = await loadRouteModule<FormDesignerWorkbenchModule>('form-designer-workbench.tsx')

    let putCount = 0
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        putCount += 1
        return new Response(JSON.stringify(buildSampleServerPayload()), { status: 200 })
      }
      return new Response(JSON.stringify(buildSampleServerPayload()), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const summary = model.buildFormDesignerSiteSummary({ rawTenantId: TENANT_UUID, rawSiteId: SITE_UUID, locale: 'zh-CN' })
    await mountWithIntl('zh-CN', h(FormDesignerWorkbench, { locale: 'zh-CN', siteId: SITE_UUID, siteSummary: summary, autoFetch: true }))
    await flushMicrotasks()

    // 清空非隐藏字段 company 的繁体中文 zh-TW 标签
    const companyZhTwInput = host.querySelector<HTMLInputElement>('input[data-label-input="company:zh-TW"]')
    expect(companyZhTwInput).not.toBeNull()
    await act(async () => {
      if (companyZhTwInput) setNativeInputValue(companyZhTwInput, '   ')
    })

    // 立即内联高亮报错（aria-invalid="true"）
    expect(companyZhTwInput?.getAttribute('aria-invalid')).toBe('true')

    // 点击保存 -> 硬拦截，0 次 PUT 请求
    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-fields"]')
    await act(async () => saveBtn?.click())
    await flushMicrotasks()

    expect(putCount).toBe(0)
    expect(host.querySelector('[data-save-status="validation_error"]')).not.toBeNull()

    // 再测试清空英文标签同样硬拦截 0 次 PUT
    const nameEnInput = host.querySelector<HTMLInputElement>('input[data-label-input="name:en"]')
    await act(async () => {
      if (companyZhTwInput) setNativeInputValue(companyZhTwInput, '公司名稱')
      if (nameEnInput) setNativeInputValue(nameEnInput, '')
    })
    expect(nameEnInput?.getAttribute('aria-invalid')).toBe('true')
    await act(async () => saveBtn?.click())
    await flushMicrotasks()
    expect(putCount).toBe(0)

    // 补齐三语标签后允许正常发出 PUT
    await act(async () => {
      if (nameEnInput) setNativeInputValue(nameEnInput, 'Contact Name')
    })
    await act(async () => saveBtn?.click())
    await flushMicrotasks()
    expect(putCount).toBe(1)
  })

  it('6. 保存进行中防连点互斥锁与保存成功回执（明确提示重新发布站点后对外生效）', async () => {
    const model = await loadRouteModule<FormDesignerModelModule>('form-designer-model.ts')
    const { FormDesignerWorkbench } = await loadRouteModule<FormDesignerWorkbenchModule>('form-designer-workbench.tsx')

    let resolvePut: ((res: Response) => void) | null = null
    let putCalls = 0
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        putCalls += 1
        return new Promise<Response>((res) => {
          resolvePut = res
        })
      }
      return Promise.resolve(new Response(JSON.stringify(buildSampleServerPayload()), { status: 200 }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const summary = model.buildFormDesignerSiteSummary({ rawTenantId: TENANT_UUID, rawSiteId: SITE_UUID, locale: 'zh-CN' })
    await mountWithIntl('zh-CN', h(FormDesignerWorkbench, { locale: 'zh-CN', siteId: SITE_UUID, siteSummary: summary, autoFetch: true }))
    await flushMicrotasks()

    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-fields"]')
    expect(saveBtn).not.toBeNull()

    // 连续快速点击两次，防连点互斥锁确保仅发出 1 次 PUT
    await act(async () => {
      saveBtn?.click()
      saveBtn?.click()
    })
    expect(putCalls).toBe(1)
    expect(host.querySelector('[data-save-status="saving"]')).not.toBeNull()
    expect(saveBtn?.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      resolvePut?.(
        new Response(
          JSON.stringify({
            ...buildSampleServerPayload(),
            updatedAt: '2026-12-17T09:00:00.000Z',
            receiptId: RECEIPT_UUID,
          }),
          { status: 200 },
        ),
      )
    })
    await flushMicrotasks()

    const savedBanner = host.querySelector('[data-save-status="saved"]')
    expect(savedBanner).not.toBeNull()
    expect(savedBanner?.textContent).toMatch(/发布/)
    expect(host.querySelector('a[href="/site/releases"]')).not.toBeNull()

    // 继续编辑字段后应清除旧的“已保存”回执，防止误导
    const companyEnInput = host.querySelector<HTMLInputElement>('input[data-label-input="company:en"]')
    await act(async () => {
      if (companyEnInput) setNativeInputValue(companyEnInput, 'Updated Company Label')
    })
    expect(host.querySelector('[data-save-status="saved"]')).toBeNull()
  })

  it('7. 服务端 500 保存失败时完整保留本地编辑草稿，支持一键重试成功', async () => {
    const model = await loadRouteModule<FormDesignerModelModule>('form-designer-model.ts')
    const { FormDesignerWorkbench } = await loadRouteModule<FormDesignerWorkbenchModule>('form-designer-workbench.tsx')

    const submittedBodies: InquiryFieldsSavePayload[] = []
    let putAttempt = 0
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        putAttempt += 1
        submittedBodies.push(JSON.parse(String(init.body ?? '{}')) as InquiryFieldsSavePayload)
        if (putAttempt === 1) {
          return new Response(JSON.stringify({ error: 'external_unavailable' }), { status: 500 })
        }
        return new Response(JSON.stringify(buildSampleServerPayload()), { status: 200 })
      }
      return new Response(JSON.stringify(buildSampleServerPayload()), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const summary = model.buildFormDesignerSiteSummary({ rawTenantId: TENANT_UUID, rawSiteId: SITE_UUID, locale: 'zh-CN' })
    await mountWithIntl('zh-CN', h(FormDesignerWorkbench, { locale: 'zh-CN', siteId: SITE_UUID, siteSummary: summary, autoFetch: true }))
    await flushMicrotasks()

    const quantityReqBtn = host.querySelector<HTMLButtonElement>('button[data-visibility-option="quantity:required"]')
    const quantityEnInput = host.querySelector<HTMLInputElement>('input[data-label-input="quantity:en"]')
    await act(async () => {
      quantityReqBtn?.click()
      if (quantityEnInput) setNativeInputValue(quantityEnInput, 'MOQ & Annual Volume')
    })

    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-fields"]')
    await act(async () => saveBtn?.click())
    await flushMicrotasks()

    // 500 失败后展示错误提示，且本地草稿（标签 + 必填切换）丝毫不丢
    expect(putAttempt).toBe(1)
    expect(host.querySelector('[data-save-status="save_error"]')).not.toBeNull()
    expect(host.querySelector<HTMLInputElement>('input[data-label-input="quantity:en"]')?.value).toBe('MOQ & Annual Volume')
    expect(host.querySelector('[data-preview-field="quantity"]')?.getAttribute('data-preview-required')).toBe('true')

    // 点击一键重试，携带完整草稿保存成功
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-save"]')
    expect(retryBtn).not.toBeNull()
    await act(async () => retryBtn?.click())
    await flushMicrotasks()

    expect(putAttempt).toBe(2)
    expect(submittedBodies[1]?.fields.find((f) => f.key === 'quantity')?.labels.en).toBe('MOQ & Annual Volume')
    expect(submittedBodies[1]?.fields.find((f) => f.key === 'quantity')?.visibility).toBe('required')
    expect(host.querySelector('[data-save-status="saved"]')).not.toBeNull()
  })

  it('8. 403 只读角色禁用保存并展示权限说明，0 写请求发出', async () => {
    const model = await loadRouteModule<FormDesignerModelModule>('form-designer-model.ts')
    const { FormDesignerWorkbench } = await loadRouteModule<FormDesignerWorkbenchModule>('form-designer-workbench.tsx')

    let putCalls = 0
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        putCalls += 1
        return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })
      }
      return new Response(JSON.stringify(buildSampleServerPayload({ canEdit: false })), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const summary = model.buildFormDesignerSiteSummary({ rawTenantId: TENANT_UUID, rawSiteId: SITE_UUID, locale: 'zh-CN' })
    await mountWithIntl('zh-CN', h(FormDesignerWorkbench, { locale: 'zh-CN', siteId: SITE_UUID, siteSummary: summary, autoFetch: true }))
    await flushMicrotasks()

    expect(host.querySelector('[data-readonly-notice="true"]')).not.toBeNull()
    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-fields"]')
    expect(saveBtn?.disabled).toBe(true)

    await act(async () => saveBtn?.click())
    await flushMicrotasks()
    expect(putCalls).toBe(0)

    // 直接 GET 返回 403 同样展示只读无权限提示且不伪造可编辑态
    const forbiddenSnap = model.normalizeInquiryFieldsLoadResponse(403, { error: 'forbidden' })
    expect(forbiddenSnap.status).toBe('forbidden')
    expect(forbiddenSnap.canEdit).toBe(false)
  })

  it('9. 404 / 501 / 503 诚实降级不伪造数据，500 初次加载失败支持重试恢复', async () => {
    const model = await loadRouteModule<FormDesignerModelModule>('form-designer-model.ts')
    const { FormDesignerWorkbench } = await loadRouteModule<FormDesignerWorkbenchModule>('form-designer-workbench.tsx')

    for (const code of [404, 501, 503]) {
      const snap = model.normalizeInquiryFieldsLoadResponse(code, { error: 'not_implemented' })
      expect(snap.status).toBe('unconnected')
      expect(snap.fields).toHaveLength(0)
    }

    const summary = model.buildFormDesignerSiteSummary({ rawTenantId: TENANT_UUID, rawSiteId: SITE_UUID, locale: 'zh-CN' })

    // 挂载 501 未接入态：诚实展示未连接提示，不渲染虚假字段卡片
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'not_implemented' }), { status: 501 })),
    )
    await mountWithIntl('zh-CN', h(FormDesignerWorkbench, { locale: 'zh-CN', siteId: SITE_UUID, siteSummary: summary, autoFetch: true }))
    await flushMicrotasks()

    expect(host.querySelector('[data-load-status="unconnected"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-field-card]').length).toBe(0)

    // 挂载 500 加载失败 -> 点击重试恢复 200
    let getAttempt = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        getAttempt += 1
        if (getAttempt === 1) return new Response(JSON.stringify({ error: 'internal' }), { status: 500 })
        return new Response(JSON.stringify(buildSampleServerPayload()), { status: 200 })
      }),
    )

    await mountWithIntl(
      'zh-CN',
      h(FormDesignerWorkbench, {
        key: 'reload-500-case',
        locale: 'zh-CN',
        siteId: SITE_UUID,
        siteSummary: summary,
        autoFetch: true,
      }),
    )
    await flushMicrotasks()

    expect(host.querySelector('[data-load-status="load_error"]')).not.toBeNull()
    const reloadBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-load"]')
    expect(reloadBtn).not.toBeNull()
    expect(reloadBtn?.className).toContain('min-h-11')

    await act(async () => reloadBtn?.click())
    await flushMicrotasks()
    expect(getAttempt).toBe(2)
    expect(host.querySelectorAll('[data-field-card]').length).toBeGreaterThanOrEqual(6)
  })

  it('10. 36 位原始 UUID 全量脱敏守卫：服务端与客户端 DOM 绝不泄露任何原始 UUID', async () => {
    const model = await loadRouteModule<FormDesignerModelModule>('form-designer-model.ts')
    const { FormDesignerWorkbench } = await loadRouteModule<FormDesignerWorkbenchModule>('form-designer-workbench.tsx')

    expect(model.containsRawUuid(SITE_UUID)).toBe(true)
    const shortRef = model.toShortDesignerRef(SITE_UUID, 'SITE')
    expect(shortRef).not.toMatch(RAW_UUID_RE)
    expect(model.redactRawUuids(`site ${SITE_UUID} failed on tenant ${TENANT_UUID}`)).not.toMatch(RAW_UUID_RE)

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return new Response(
          JSON.stringify({
            error: `write timeout on site ${SITE_UUID} for user ${USER_UUID}`,
          }),
          { status: 500 },
        )
      }
      return new Response(
        JSON.stringify(
          buildSampleServerPayload({
            siteId: SITE_UUID,
            tenantId: TENANT_UUID,
          }),
        ),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const summary = model.buildFormDesignerSiteSummary({ rawTenantId: TENANT_UUID, rawSiteId: SITE_UUID, locale: 'zh-CN' })
    expect(JSON.stringify(summary)).not.toMatch(RAW_UUID_RE)

    await mountWithIntl('zh-CN', h(FormDesignerWorkbench, { locale: 'zh-CN', siteId: SITE_UUID, siteSummary: summary, autoFetch: true }))
    await flushMicrotasks()

    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-fields"]')
    await act(async () => saveBtn?.click())
    await flushMicrotasks()

    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('11. 英文态零中文残留、全部交互控件满足 min-h-11（>=44px）且 1440/390 双视口自适应容器零横向溢出隐患', async () => {
    const model = await loadRouteModule<FormDesignerModelModule>('form-designer-model.ts')
    const { FormDesignerWorkbench } = await loadRouteModule<FormDesignerWorkbenchModule>('form-designer-workbench.tsx')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(buildSampleServerPayload()), { status: 200 })),
    )

    const summary = model.buildFormDesignerSiteSummary({ rawTenantId: TENANT_UUID, rawSiteId: SITE_UUID, locale: 'en' })
    await mountWithIntl('en', h(FormDesignerWorkbench, { locale: 'en', siteId: SITE_UUID, siteSummary: summary, autoFetch: true }))
    await flushMicrotasks()

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const controls = Array.from(host.querySelectorAll<HTMLElement>('button, input, textarea, select'))
    expect(controls.length).toBeGreaterThan(15)
    for (const el of controls) {
      expect(el.className, `交互控件缺少 min-h-11: ${el.tagName}`).toContain('min-h-11')
    }

    const workbenchEl = host.querySelector<HTMLElement>('[data-workbench="form-designer"]')
    const previewAside = host.querySelector<HTMLElement>('[data-buyer-preview="390"]')
    expect(workbenchEl?.className).toContain('min-w-0')
    expect(previewAside?.className).toContain('min-w-0')
    expect(previewAside?.className).toContain('w-full')
    expect(previewAside?.className).toContain('max-w-[24.375rem]')
  })

  it('12. RSC page.tsx（含 LocalDemoNotice 守卫）、loading.tsx 与 error.tsx 路由状态边界完备且不泄露敏感堆栈', async () => {
    const pageSrc = readFileSync(resolve(ROUTE_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')

    const pageMod = await loadRouteModule<{ default: (props?: unknown) => Promise<ReactElement> }>('page.tsx')
    const loadingMod = await loadRouteModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    // 未开通本地演示租户 -> 渲染温和 LocalDemoNotice（无 role="alert"）
    requireSessionMock.mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoTree = await pageMod.default()
    await mountWithIntl('zh-CN', demoTree)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 正式租户会话 -> 渲染 FormDesignerWorkbench 且 DOM 零原始 UUID
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)
    getDbMock.mockResolvedValueOnce({})
    loadHomeDraftMock.mockResolvedValueOnce({
      status: 'ok',
      siteId: SITE_UUID,
      pageId: '44444444-5555-4666-8777-888888888844',
      route: '/',
      draftVersion: 1,
      page: null,
      factBindings: [],
      factValues: {},
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(buildSampleServerPayload()), { status: 200 })),
    )
    const liveTree = await pageMod.default()
    await mountWithIntl('zh-CN', liveTree)
    await flushMicrotasks()
    expect(host.querySelector('[data-workbench="form-designer"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // loading.tsx 骨架屏校验
    await mountWithIntl('en', h(loadingMod.default))
    const loadingEl = host.querySelector('[data-route-state="loading"]')
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // error.tsx 错误边界校验（绝不泄露内部凭据或堆栈）
    const resetFn = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://admin:secret@db.internal:5432/prod SELECT * FROM site'), {
      digest: 'ERR_FORM_8821',
      stack: 'Error: secret-stack\n  at /srv/internal/form.ts:19:3',
    })
    await mountWithIntl('en', h(errorMod.default, { error: leakyErr, reset: resetFn }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errText = host.textContent ?? ''
    expect(errText).not.toContain('postgres://')
    expect(errText).not.toContain('secret-stack')
    expect(errText).not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(resetFn).toHaveBeenCalledTimes(1)
    expect(host.querySelector<HTMLAnchorElement>('a[data-route-action="home"]')?.getAttribute('href')).toBe('/')
  })
})
