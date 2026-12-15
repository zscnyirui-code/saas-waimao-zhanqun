// @vitest-environment happy-dom
// ADM-EDITOR-BLOCK-PROPS-I18N-UI 独立验收测试（J2-03 测试先行锁测）：
// 1. 强制 $fact 绑定守卫：自由文本与声明字段手填未确认硬编码数值/证书（如 "ISO 9001"、"50,000 pcs/month"、"15 years experience"）被确定性拦截，
//    输出对应后台语言（zh-CN / en）的无障碍错误（aria-invalid="true" + aria-describedby + role="alert"），阻止写入受控属性与提交；
// 2. $fact 选择器严格过滤：仅允许绑定 confirmed 且未过期（utcToday < validUntil 或无期限）的事实；
//    pending / rejected / expired（含到期当天 B2-10）展示诚实状态标签、禁用绑定并提供事实账本复核跳转入口；空账本展示诚实引导空态；
// 3. 绑定 $fact 闭环：选中合格事实后区块属性输出标准 { $fact: "<id>" } 引用并立即清除阻断态；
// 4. 双视口（Desktop 1440px / Mobile 390px）与多语种（en / zh-CN / zh-TW / ar RTL）单语及双语并排对比实时解析预览，缺译与过期事实诚实标注；
// 5. 键盘与触控无障碍：显式 <label htmlFor>、role="tablist" 方向键/Home/End 漫游焦点、>=44px（min-h-11）触控目标、Tokens v2 零硬编码色值、中英单语零混排。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SiteLocale } from '@platform/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createFactBindingRef,
  EditorBlockPropsWorkbench,
  type EditorBlockSchema,
  type EditorFactLedgerEntry,
  FactBindingPicker,
  inspectTextForHardcodedClaims,
  isFactBindable,
  isFactBindingRef,
  type LocalizedBlockPropsMap,
  resolveFactEffectiveStatus,
} from '@/components/editor'

const HERE = dirname(fileURLToPath(import.meta.url))
const EDITOR_COMPONENTS_DIR = resolve(HERE, '../src/components/editor')
const UTC_TODAY = '2026-12-15'

const SITE_LOCALES: readonly SiteLocale[] = ['en', 'zh-CN', 'zh-TW', 'ar']

const FACT_CAPACITY_CONFIRMED: EditorFactLedgerEntry = {
  id: '4a000000-0000-4000-8000-000000000101',
  attributeKey: 'monthly_capacity',
  category: 'metric',
  label: { 'zh-CN': '月度产能', en: 'Monthly capacity' },
  status: 'confirmed',
  validUntil: null,
  factValue: { t: 'number', n: 50000, unit: 'pcs' },
  localizedValues: {
    en: '50,000 pcs/month',
    'zh-CN': '每月 50,000 件',
    'zh-TW': '每月 50,000 件',
    ar: '50,000 قطعة شهريا',
  },
  evidenceSummary: '2026 Audit Report #A-101',
}

const FACT_CERT_CONFIRMED: EditorFactLedgerEntry = {
  id: '4a000000-0000-4000-8000-000000000102',
  attributeKey: 'cert_iso_9001',
  category: 'certificate',
  label: { 'zh-CN': '质量管理体系证书', en: 'Quality management certificate' },
  status: 'CONFIRMED',
  validUntil: '2027-06-30',
  localizedValues: {
    en: 'ISO 9001:2015 Certified',
    'zh-CN': '质量管理体系已认证',
    'zh-TW': '品質管理體系已認證',
    ar: 'شهادة نظام إدارة الجودة معتمدة',
  },
}

const FACT_PENDING: EditorFactLedgerEntry = {
  id: '4a000000-0000-4000-8000-000000000103',
  attributeKey: 'lead_time_days',
  category: 'metric',
  label: { 'zh-CN': '标准交货周期', en: 'Standard lead time' },
  status: 'pending',
  validUntil: null,
  localizedValues: {
    en: '15 days lead time',
    'zh-CN': '15 天标准交期',
  },
}

const FACT_EXPIRED_TODAY: EditorFactLedgerEntry = {
  id: '4a000000-0000-4000-8000-000000000104',
  attributeKey: 'cert_ce_lvd',
  category: 'certificate',
  label: { 'zh-CN': '低压安全合规证书', en: 'Low voltage compliance certificate' },
  status: 'CONFIRMED',
  validUntil: '2026-12-15',
  localizedValues: {
    en: 'CE LVD Certificate',
    'zh-CN': '低压安全认证证书',
  },
}

const FACT_REJECTED: EditorFactLedgerEntry = {
  id: '4a000000-0000-4000-8000-000000000105',
  attributeKey: 'warranty_years',
  category: 'metric',
  label: { 'zh-CN': '整灯质保年限', en: 'Luminaire warranty period' },
  status: 'rejected',
  validUntil: null,
  localizedValues: {
    en: '5 years warranty',
    'zh-CN': '5 年整灯质保',
  },
}

const LEDGER_FACTS: readonly EditorFactLedgerEntry[] = [FACT_CAPACITY_CONFIRMED, FACT_CERT_CONFIRMED, FACT_PENDING, FACT_EXPIRED_TODAY, FACT_REJECTED]

const TEST_BLOCK_SCHEMA: EditorBlockSchema = {
  blockId: 'block-factory-trust-1',
  blockType: 'FactoryTrustSection',
  title: { 'zh-CN': '工厂实力与认证区块', en: 'Factory capability block' },
  fields: [
    {
      key: 'headline',
      kind: 'localized-text',
      label: { 'zh-CN': '区块主标题', en: 'Section headline' },
      hint: { 'zh-CN': '填写纯叙述标题，不可直接写入客观数字或证书编号', en: 'Enter descriptive headline without raw metrics or certificate numbers' },
      required: true,
      maxLength: 90,
    },
    {
      key: 'summary',
      kind: 'localized-text',
      label: { 'zh-CN': '区块说明文案', en: 'Section description' },
      multiline: true,
      maxLength: 240,
    },
    {
      key: 'monthlyCapacity',
      kind: 'fact',
      factCategory: 'metric',
      required: true,
      label: { 'zh-CN': '月度产能声明', en: 'Monthly capacity claim' },
    },
    {
      key: 'certificateBadge',
      kind: 'text-or-fact',
      factCategory: 'certificate',
      required: true,
      label: { 'zh-CN': '认证资质声明', en: 'Certification claim' },
    },
  ],
}

function createInitialValues(): LocalizedBlockPropsMap {
  return {
    en: {
      headline: 'Architectural lighting built for commercial spaces',
      summary: 'Engineered luminaires with consistent optical control.',
      monthlyCapacity: createFactBindingRef(FACT_CAPACITY_CONFIRMED.id),
      certificateBadge: createFactBindingRef(FACT_CERT_CONFIRMED.id),
    },
    'zh-CN': {
      headline: '面向商业建筑空间的专业工程照明方案',
      summary: '专注高一致性光学配光与结构可靠性设计。',
      monthlyCapacity: createFactBindingRef(FACT_CAPACITY_CONFIRMED.id),
      certificateBadge: createFactBindingRef(FACT_CERT_CONFIRMED.id),
    },
    'zh-TW': {
      headline: '',
      summary: '',
      monthlyCapacity: createFactBindingRef(FACT_CAPACITY_CONFIRMED.id),
      certificateBadge: createFactBindingRef(FACT_CERT_CONFIRMED.id),
    },
    ar: {
      headline: 'حلول إضاءة معمارية للمشاريع التجارية',
      summary: 'تصميم بصري متوازن للمساحات الصناعية والتجارية.',
      monthlyCapacity: createFactBindingRef(FACT_CAPACITY_CONFIRMED.id),
      certificateBadge: createFactBindingRef(FACT_CERT_CONFIRMED.id),
    },
  }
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

describe('ADM-EDITOR-BLOCK-PROPS-I18N-UI · 设计令牌、文件边界与双语文案纯净度', () => {
  it('独占目录包含完整模块与双语 JSON，零硬编码色值、零基准外字号、零中英混排与零模拟/演示字样', () => {
    const requiredFiles = [
      'fact-guard.ts',
      'fact-binding-picker.tsx',
      'block-props-panel.tsx',
      'i18n-viewport-preview.tsx',
      'editor-block-props-workbench.tsx',
      'index.ts',
      'editor-block-props-messages.zh-CN.json',
      'editor-block-props-messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(EDITOR_COMPONENTS_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const codeFiles = readdirSync(EDITOR_COMPONENTS_DIR).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(6)
    for (const file of codeFiles) {
      const src = readFileSync(join(EDITOR_COMPONENTS_DIR, file), 'utf8')
      expect(src, `${file} 禁止硬编码 hex 颜色`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${file} 禁止硬编码 rgb/hsl 颜色`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${file} 禁止使用 7 档基准外任意字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(EDITOR_COMPONENTS_DIR, 'editor-block-props-messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(EDITOR_COMPONENTS_DIR, 'editor-block-props-messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `英文空值: ${k}`).not.toBe('')
      expect(v, `英文文案不得含中文: ${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `英文文案禁词: ${k}`).not.toMatch(/模拟|演示|原型|\b(?:prototype|simulated|demo)\b/i)
    }
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `中文空值: ${k}`).not.toBe('')
      expect(v, `中文后台文案不得混排英文: ${k}`).not.toMatch(/[A-Za-z]/)
      expect(v, `中文文案禁词: ${k}`).not.toMatch(/模拟|演示|原型/)
    }
  })

  it('纯函数守卫：精准识别硬编码数值/证书宣称，严格遵循 B2-10 到期当天即不可绑定', () => {
    expect(inspectTextForHardcodedClaims('ISO 9001 certified workshop').map((c) => c.kind)).toContain('certificate_claim')
    expect(inspectTextForHardcodedClaims('Capacity up to 50,000 pcs/month').map((c) => c.kind)).toContain('numeric_claim')
    expect(inspectTextForHardcodedClaims('Over 15 years experience in lighting').map((c) => c.kind)).toContain('numeric_claim')
    expect(inspectTextForHardcodedClaims('月产 50000 件，通过 CE 认证').length).toBeGreaterThanOrEqual(2)
    expect(inspectTextForHardcodedClaims('Architectural luminaires for commercial interiors')).toEqual([])
    expect(inspectTextForHardcodedClaims('面向商业建筑空间的专业工程照明方案')).toEqual([])

    expect(resolveFactEffectiveStatus(FACT_CAPACITY_CONFIRMED, UTC_TODAY)).toBe('confirmed')
    expect(resolveFactEffectiveStatus(FACT_CERT_CONFIRMED, UTC_TODAY)).toBe('confirmed')
    expect(resolveFactEffectiveStatus(FACT_PENDING, UTC_TODAY)).toBe('pending')
    expect(resolveFactEffectiveStatus(FACT_EXPIRED_TODAY, UTC_TODAY)).toBe('expired')
    expect(resolveFactEffectiveStatus(FACT_REJECTED, UTC_TODAY)).toBe('rejected')

    expect(isFactBindable(FACT_CAPACITY_CONFIRMED, UTC_TODAY)).toBe(true)
    expect(isFactBindable(FACT_CERT_CONFIRMED, UTC_TODAY)).toBe(true)
    expect(isFactBindable(FACT_PENDING, UTC_TODAY)).toBe(false)
    expect(isFactBindable(FACT_EXPIRED_TODAY, UTC_TODAY)).toBe(false)
    expect(isFactBindable(FACT_REJECTED, UTC_TODAY)).toBe(false)

    const ref = createFactBindingRef(FACT_CAPACITY_CONFIRMED.id)
    expect(isFactBindingRef(ref)).toBe(true)
    expect(ref).toEqual({ $fact: FACT_CAPACITY_CONFIRMED.id })
  })
})

describe('ADM-EDITOR-BLOCK-PROPS-I18N-UI · 交互闭环、多语双视口预览与键盘无障碍', () => {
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
    vi.unstubAllGlobals()
  })

  function mustGet<T extends HTMLElement = HTMLElement>(selector: string): T {
    const el = host.querySelector<T>(selector)
    if (!el) throw new Error(`Missing element: ${selector}`)
    return el
  }

  async function typeInto(field: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (!setter) throw new Error('Missing native value setter')
    await act(async () => {
      setter.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  async function clickEl(el: HTMLElement): Promise<void> {
    await act(async () => {
      el.click()
    })
  }

  async function pressKey(target: HTMLElement, key: string, shiftKey = false): Promise<boolean> {
    const ev = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
    await act(async () => {
      target.dispatchEvent(ev)
    })
    return ev.defaultPrevented
  }

  it.each(['zh-CN', 'en'] as const)('%s · ① 硬编码数值/证书手填被确定性拦截并给出单语无障碍错误提示，且阻止保存提交并归焦首个错误字段', async (adminLocale) => {
    const onChangeSpy = vi.fn<(next: LocalizedBlockPropsMap) => void>()
    const onSaveSpy = vi.fn<(clean: LocalizedBlockPropsMap) => void>()

    await act(async () => {
      root.render(
        h(EditorBlockPropsWorkbench, {
          locale: adminLocale,
          schema: TEST_BLOCK_SCHEMA,
          siteLocales: SITE_LOCALES,
          sourceLocale: 'en',
          initialContentLocale: 'en',
          initialValueByLocale: createInitialValues(),
          facts: LEDGER_FACTS,
          utcToday: UTC_TODAY,
          onChangeValueByLocale: onChangeSpy,
          onSaveBlockProps: onSaveSpy,
        }),
      )
    })

    const headlineInput = mustGet<HTMLInputElement>('[data-field-input="headline"]')
    const summaryInput = mustGet<HTMLTextAreaElement>('[data-field-input="summary"]')
    const certInput = mustGet<HTMLInputElement>('[data-field-input="certificateBadge"]')

    // 显式 <label htmlFor> 关联且初始 aria-invalid 为 false
    for (const ctrl of [headlineInput, summaryInput, certInput]) {
      expect(ctrl.id).not.toBe('')
      expect(host.querySelector(`label[for="${ctrl.id}"]`)).not.toBeNull()
      expect(ctrl.getAttribute('aria-invalid')).toBe('false')
    }

    // 试图在标题手填硬编码产能数值 "50,000 pcs/month"，在说明文案手填 "15 years experience"，在证书栏手填 "ISO 9001"
    await typeInto(headlineInput, 'Factory output 50,000 pcs/month')
    await typeInto(summaryInput, 'Trusted team with 15 years experience')
    await typeInto(certInput, 'ISO 9001')

    for (const key of ['headline', 'summary', 'certificateBadge'] as const) {
      const ctrl = mustGet<HTMLElement>(`[data-field-input="${key}"]`)
      const errEl = mustGet<HTMLElement>(`[data-field-error="${key}"]`)
      expect(ctrl.getAttribute('aria-invalid')).toBe('true')
      expect(errEl.id).not.toBe('')
      expect(ctrl.getAttribute('aria-describedby')?.split(/\s+/)).toContain(errEl.id)
      expect(errEl.getAttribute('role')).toBe('alert')
      if (adminLocale === 'en') {
        expect(errEl.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      } else {
        expect(errEl.textContent ?? '').toMatch(/[\u4e00-\u9fff]/)
        expect(errEl.textContent ?? '').not.toMatch(/[A-Za-z]/)
      }
    }

    // 拦截未确认硬编码数值写入外部属性回调
    for (const call of onChangeSpy.mock.calls) {
      const enProps = call[0]?.en ?? {}
      expect(enProps.headline).not.toBe('Factory output 50,000 pcs/month')
      expect(enProps.summary).not.toBe('Trusted team with 15 years experience')
      expect(enProps.certificateBadge).not.toBe('ISO 9001')
    }

    // 点击保存提交被拦截，不触发 onSaveBlockProps，焦点移至首个违规输入框
    const saveBtn = mustGet<HTMLButtonElement>('[data-save-block-props]')
    await clickEl(saveBtn)
    expect(onSaveSpy).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(headlineInput)
  })

  it('② $fact 选择器仅允许绑定 confirmed 且未过期事实；pending / expired / rejected 禁用并附复核引导；空账本展示诚实空态', async () => {
    const onBindSpy = vi.fn()

    // 先验证空账本诚实空态
    await act(async () => {
      root.render(
        h(FactBindingPicker, {
          locale: 'zh-CN',
          facts: [],
          utcToday: UTC_TODAY,
          onBindFact: onBindSpy,
          factReviewHref: '/facts',
        }),
      )
    })
    const emptyBox = mustGet('[data-fact-picker-empty="ledger"]')
    const emptyLink = emptyBox.querySelector<HTMLAnchorElement>('a[href="/facts"]')
    expect(emptyLink).not.toBeNull()
    expect(emptyLink?.className ?? '').toContain('min-h-11')

    // 渲染含 5 种状态的真实账本条目
    await act(async () => {
      root.render(
        h(FactBindingPicker, {
          locale: 'en',
          facts: LEDGER_FACTS,
          utcToday: UTC_TODAY,
          previewLocale: 'en',
          onBindFact: onBindSpy,
          factReviewHref: '/facts',
        }),
      )
    })

    const btnConfirmedCap = mustGet<HTMLButtonElement>(`[data-fact-bind-button="${FACT_CAPACITY_CONFIRMED.id}"]`)
    const btnConfirmedCert = mustGet<HTMLButtonElement>(`[data-fact-bind-button="${FACT_CERT_CONFIRMED.id}"]`)
    const btnPending = mustGet<HTMLButtonElement>(`[data-fact-bind-button="${FACT_PENDING.id}"]`)
    const btnExpired = mustGet<HTMLButtonElement>(`[data-fact-bind-button="${FACT_EXPIRED_TODAY.id}"]`)
    const btnRejected = mustGet<HTMLButtonElement>(`[data-fact-bind-button="${FACT_REJECTED.id}"]`)

    expect(btnConfirmedCap.disabled).toBe(false)
    expect(btnConfirmedCert.disabled).toBe(false)
    expect(btnPending.disabled).toBe(true)
    expect(btnExpired.disabled).toBe(true)
    expect(btnRejected.disabled).toBe(true)

    expect(mustGet(`[data-fact-item="${FACT_PENDING.id}"] [data-fact-status]`).getAttribute('data-fact-status')).toBe('pending')
    expect(mustGet(`[data-fact-item="${FACT_EXPIRED_TODAY.id}"] [data-fact-status]`).getAttribute('data-fact-status')).toBe('expired')
    expect(mustGet(`[data-fact-item="${FACT_REJECTED.id}"] [data-fact-status]`).getAttribute('data-fact-status')).toBe('rejected')

    // 不可绑定条目均提供前往事实账本复核链接且满足 >=44px 触控尺寸
    for (const blocked of [FACT_PENDING, FACT_EXPIRED_TODAY, FACT_REJECTED]) {
      const reviewLink = mustGet<HTMLAnchorElement>(`[data-fact-review-link="${blocked.id}"]`)
      expect(reviewLink.getAttribute('href')).toBe('/facts')
      expect(reviewLink.className).toContain('min-h-11')
    }

    await clickEl(btnPending)
    await clickEl(btnExpired)
    await clickEl(btnRejected)
    expect(onBindSpy).not.toHaveBeenCalled()

    await clickEl(btnConfirmedCap)
    expect(onBindSpy).toHaveBeenCalledTimes(1)
    expect(onBindSpy.mock.calls[0]?.[0]).toEqual({ $fact: FACT_CAPACITY_CONFIRMED.id })
  })

  it('③ 绑定 $fact 后输出标准 { $fact } 引用并清除手填硬编码阻断，成功触发受控保存', async () => {
    const onSaveSpy = vi.fn<(clean: LocalizedBlockPropsMap) => void>()
    const initial = createInitialValues()
    // 构造初始未绑定证书且尝试手填硬编码再通过选择器修复的完整闭环
    initial.en = {
      ...initial.en,
      monthlyCapacity: undefined,
      certificateBadge: 'Pending manual input',
    }

    await act(async () => {
      root.render(
        h(EditorBlockPropsWorkbench, {
          locale: 'zh-CN',
          schema: TEST_BLOCK_SCHEMA,
          siteLocales: SITE_LOCALES,
          sourceLocale: 'en',
          initialContentLocale: 'en',
          initialValueByLocale: initial,
          facts: LEDGER_FACTS,
          utcToday: UTC_TODAY,
          onSaveBlockProps: onSaveSpy,
        }),
      )
    })

    // 先手填硬编码数值与证书触发阻断
    const capInput = mustGet<HTMLInputElement>('[data-field-input="monthlyCapacity"]')
    const certInput = mustGet<HTMLInputElement>('[data-field-input="certificateBadge"]')
    await typeInto(capInput, '50,000 pcs/month')
    await typeInto(certInput, 'ISO 9001')

    expect(host.querySelector('[data-field-error="monthlyCapacity"]')).not.toBeNull()
    expect(host.querySelector('[data-field-error="certificateBadge"]')).not.toBeNull()

    // 打开月度产能的 $fact 选择器并绑定 confirmed 产能事实
    await clickEl(mustGet('[data-open-fact-picker="monthlyCapacity"]'))
    await clickEl(mustGet(`[data-fact-picker-for="monthlyCapacity"] [data-fact-bind-button="${FACT_CAPACITY_CONFIRMED.id}"]`))
    expect(host.querySelector('[data-field-error="monthlyCapacity"]')).toBeNull()
    expect(mustGet('[data-bound-fact-field="monthlyCapacity"]').getAttribute('data-bound-fact-id')).toBe(FACT_CAPACITY_CONFIRMED.id)

    // 打开认证资质的 $fact 选择器并绑定 confirmed 证书事实
    await clickEl(mustGet('[data-open-fact-picker="certificateBadge"]'))
    await clickEl(mustGet(`[data-fact-picker-for="certificateBadge"] [data-fact-bind-button="${FACT_CERT_CONFIRMED.id}"]`))
    expect(host.querySelector('[data-field-error="certificateBadge"]')).toBeNull()
    expect(mustGet('[data-bound-fact-field="certificateBadge"]').getAttribute('data-bound-fact-id')).toBe(FACT_CERT_CONFIRMED.id)

    // 阻断全部解除，提交保存成功并输出标准 { $fact } 引用
    await clickEl(mustGet('[data-save-block-props]'))
    expect(onSaveSpy).toHaveBeenCalledTimes(1)
    const saved = onSaveSpy.mock.calls[0]?.[0]
    expect(saved?.en?.monthlyCapacity).toEqual({ $fact: FACT_CAPACITY_CONFIRMED.id })
    expect(saved?.['zh-CN']?.monthlyCapacity).toEqual({ $fact: FACT_CAPACITY_CONFIRMED.id })
    expect(saved?.en?.certificateBadge).toEqual({ $fact: FACT_CERT_CONFIRMED.id })
  })

  it('④ 桌面 1440 / 移动 390 视口切换 + 多语种（en / zh-CN / zh-TW 缺译 / ar RTL）单语与双语并排实时解析预览', async () => {
    await act(async () => {
      root.render(
        h(EditorBlockPropsWorkbench, {
          locale: 'zh-CN',
          schema: TEST_BLOCK_SCHEMA,
          siteLocales: SITE_LOCALES,
          sourceLocale: 'en',
          initialContentLocale: 'en',
          initialValueByLocale: createInitialValues(),
          facts: LEDGER_FACTS,
          utcToday: UTC_TODAY,
        }),
      )
    })

    // 1. 桌面 1440px 与移动 390px 视口实时切换
    const stage = () => mustGet('[data-preview-stage]')
    expect(stage().getAttribute('data-preview-viewport')).toBe('desktop')
    expect(stage().getAttribute('data-viewport-width')).toBe('1440')

    await clickEl(mustGet('[data-viewport-tab="mobile"]'))
    expect(stage().getAttribute('data-preview-viewport')).toBe('mobile')
    expect(stage().getAttribute('data-viewport-width')).toBe('390')

    await clickEl(mustGet('[data-viewport-tab="desktop"]'))
    expect(stage().getAttribute('data-preview-viewport')).toBe('desktop')
    expect(stage().getAttribute('data-viewport-width')).toBe('1440')

    // 2. 按语种独立受控编辑普通文案并实时同步脏态与预览
    expect(mustGet('[data-props-dirty]').getAttribute('data-props-dirty')).toBe('false')
    const headlineInput = () => mustGet<HTMLInputElement>('[data-field-input="headline"]')
    await typeInto(headlineInput(), 'Custom architectural lighting solutions')
    expect(mustGet('[data-props-dirty]').getAttribute('data-props-dirty')).toBe('true')
    expect(mustGet('[data-preview-pane="single"]').textContent).toContain('Custom architectural lighting solutions')
    expect(mustGet('[data-preview-pane="single"]').textContent).toContain('50,000 pcs/month')

    // 切换到 zh-CN 编辑语种：普通文案独立，已绑定 $fact 自动解析为简体中文确认值
    await clickEl(mustGet('[data-content-locale-tab="zh-CN"]'))
    expect(headlineInput().value).toBe('面向商业建筑空间的专业工程照明方案')
    await typeInto(headlineInput(), '定制化商业建筑照明系统')
    expect(mustGet('[data-preview-pane="single"]').textContent).toContain('定制化商业建筑照明系统')
    expect(mustGet('[data-preview-pane="single"]').textContent).toContain('每月 50,000 件')

    // 切换到 zh-TW：未翻译普通文案诚实展示缺译标记，而已确认 $fact 正常解析繁体值
    await clickEl(mustGet('[data-content-locale-tab="zh-TW"]'))
    const singlePaneTw = mustGet('[data-preview-pane="single"]')
    expect(singlePaneTw.querySelector('[data-preview-missing-translation="headline"]')).not.toBeNull()
    expect(singlePaneTw.textContent).toContain('每月 50,000 件')

    // 切换到 ar（阿拉伯语）：编辑输入框与预览容器均自动挂载 dir="rtl" 与逻辑对齐 text-start
    await clickEl(mustGet('[data-content-locale-tab="ar"]'))
    expect(headlineInput().getAttribute('dir')).toBe('rtl')
    const singlePaneAr = mustGet('[data-preview-pane="single"]')
    expect(singlePaneAr.getAttribute('dir')).toBe('rtl')
    expect(singlePaneAr.getAttribute('lang')).toBe('ar')
    expect(singlePaneAr.className).toContain('text-start')
    expect(singlePaneAr.textContent).toContain('50,000 قطعة شهريا')

    // 切回 en 验证刚才的英文独立草稿未丢失
    await clickEl(mustGet('[data-content-locale-tab="en"]'))
    expect(headlineInput().value).toBe('Custom architectural lighting solutions')

    // 3. 切换到双语并排对比预览模式（源语种 en vs 目标语种 ar / zh-TW）
    await clickEl(mustGet('[data-preview-mode-tab="compare"]'))
    await clickEl(mustGet('[data-preview-locale-tab="ar"]'))

    const sourcePane = mustGet('[data-preview-pane="source"]')
    const targetPaneAr = mustGet('[data-preview-pane="target"]')
    expect(sourcePane.getAttribute('data-preview-locale')).toBe('en')
    expect(sourcePane.getAttribute('dir')).toBe('ltr')
    expect(sourcePane.textContent).toContain('Custom architectural lighting solutions')
    expect(sourcePane.textContent).toContain('50,000 pcs/month')

    expect(targetPaneAr.getAttribute('data-preview-locale')).toBe('ar')
    expect(targetPaneAr.getAttribute('dir')).toBe('rtl')
    expect(targetPaneAr.textContent).toContain('حلول إضاءة معمارية للمشاريع التجارية')
    expect(targetPaneAr.textContent).toContain('50,000 قطعة شهريا')

    // 双语对比切到 zh-TW：右侧目标语种面板诚实标注缺译
    await clickEl(mustGet('[data-preview-locale-tab="zh-TW"]'))
    const targetPaneTw = mustGet('[data-preview-pane="target"]')
    expect(targetPaneTw.getAttribute('data-preview-locale')).toBe('zh-TW')
    expect(targetPaneTw.querySelector('[data-preview-missing-translation="headline"]')).not.toBeNull()
  })

  it.each(['zh-CN', 'en'] as const)('%s · ⑤ 键盘无障碍（tablist 左右方向键/Home/End 漫游焦点、>=44px 触控尺寸）与单语纯净渲染', async (adminLocale) => {
    const neutralValues: LocalizedBlockPropsMap = {
      en: {
        headline: adminLocale === 'en' ? 'Industrial luminaire series' : '工业照明灯具系列',
        summary: adminLocale === 'en' ? 'Reliable optical housing.' : '高可靠光学灯体结构。',
        monthlyCapacity: createFactBindingRef(FACT_CAPACITY_CONFIRMED.id),
        certificateBadge: createFactBindingRef(FACT_CERT_CONFIRMED.id),
      },
      'zh-CN': {
        headline: adminLocale === 'en' ? 'Simplified locale copy' : '简体语种标题文案',
        summary: adminLocale === 'en' ? 'Simplified locale description.' : '简体语种说明文案。',
        monthlyCapacity: createFactBindingRef(FACT_CAPACITY_CONFIRMED.id),
        certificateBadge: createFactBindingRef(FACT_CERT_CONFIRMED.id),
      },
    }
    const pureFacts: readonly EditorFactLedgerEntry[] = [
      {
        ...FACT_CAPACITY_CONFIRMED,
        localizedValues: {
          en: adminLocale === 'en' ? '50,000 units' : '50,000 件',
          'zh-CN': adminLocale === 'en' ? '50,000 units' : '50,000 件',
        },
        evidenceSummary: undefined,
      },
      {
        ...FACT_CERT_CONFIRMED,
        localizedValues: {
          en: adminLocale === 'en' ? 'Quality system certified' : '质量管理体系已认证',
          'zh-CN': adminLocale === 'en' ? 'Quality system certified' : '质量管理体系已认证',
        },
      },
    ]

    await act(async () => {
      root.render(
        h(EditorBlockPropsWorkbench, {
          locale: adminLocale,
          schema: TEST_BLOCK_SCHEMA,
          siteLocales: ['en', 'zh-CN', 'zh-TW', 'ar'],
          sourceLocale: 'en',
          initialContentLocale: 'en',
          initialValueByLocale: neutralValues,
          facts: pureFacts,
          utcToday: UTC_TODAY,
        }),
      )
    })

    // 1. 校验所有交互控件具备 >=44px 触控目标类名（min-h-11）
    const interactiveControls = Array.from(host.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href]'))
    expect(interactiveControls.length).toBeGreaterThan(6)
    for (const el of interactiveControls) {
      expect(el.className, `控件缺少 >=44px 触控类名 min-h-11: ${el.tagName}`).toContain('min-h-11')
    }

    // 2. 校验单语纯净度（后台控件无中英混排）
    if (adminLocale === 'en') {
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    } else {
      expect(host.textContent ?? '').not.toMatch(/[A-Za-z]/)
    }

    // 3. 校验内容语种 tablist 的键盘 ArrowRight / ArrowLeft / Home / End 漫游焦点与未拦截 Tab/上下键
    const enTab = mustGet<HTMLButtonElement>('[data-content-locale-tab="en"]')
    const zhTab = mustGet<HTMLButtonElement>('[data-content-locale-tab="zh-CN"]')
    const twTab = mustGet<HTMLButtonElement>('[data-content-locale-tab="zh-TW"]')
    const arTab = mustGet<HTMLButtonElement>('[data-content-locale-tab="ar"]')

    expect([enTab.tabIndex, zhTab.tabIndex, twTab.tabIndex, arTab.tabIndex]).toEqual([0, -1, -1, -1])
    enTab.focus()

    expect(await pressKey(enTab, 'ArrowRight')).toBe(true)
    expect(document.activeElement).toBe(zhTab)
    expect(zhTab.getAttribute('aria-selected')).toBe('true')
    expect([enTab.tabIndex, zhTab.tabIndex, twTab.tabIndex, arTab.tabIndex]).toEqual([-1, 0, -1, -1])

    expect(await pressKey(zhTab, 'End')).toBe(true)
    expect(document.activeElement).toBe(arTab)
    expect(arTab.getAttribute('aria-selected')).toBe('true')

    // 末项 ArrowRight 循环回首项
    expect(await pressKey(arTab, 'ArrowRight')).toBe(true)
    expect(document.activeElement).toBe(enTab)

    // 首项 ArrowLeft 循环到末项，Home 回到首项
    expect(await pressKey(enTab, 'ArrowLeft')).toBe(true)
    expect(document.activeElement).toBe(arTab)
    expect(await pressKey(arTab, 'Home')).toBe(true)
    expect(document.activeElement).toBe(enTab)

    // Tab 与 ArrowDown 不被 tablist 劫持
    expect(await pressKey(enTab, 'Tab')).toBe(false)
    expect(await pressKey(enTab, 'ArrowDown')).toBe(false)

    // 4. 校验视口 tablist 同样支持键盘左右方向键切换
    const desktopTab = mustGet<HTMLButtonElement>('[data-viewport-tab="desktop"]')
    const mobileTab = mustGet<HTMLButtonElement>('[data-viewport-tab="mobile"]')
    desktopTab.focus()
    expect(await pressKey(desktopTab, 'ArrowRight')).toBe(true)
    expect(document.activeElement).toBe(mobileTab)
    expect(mobileTab.getAttribute('aria-selected')).toBe('true')
    expect(mustGet('[data-preview-stage]').getAttribute('data-viewport-width')).toBe('390')
  })
})
