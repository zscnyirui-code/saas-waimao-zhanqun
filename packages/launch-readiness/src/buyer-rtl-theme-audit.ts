// RENDERER-BUYER-RTL-THEME-QA：买家站多行业模板、阿拉伯语 dir="rtl" 镜像排版、WCAG 2.2 AA 主题对比度与全页面切片零死链审计器。
// 遵循 Modern Web Guidance（color / contrast-color / accessibility / css / css-layout / forms / typography）：
//   1. 阿拉伯语 dir="rtl" 根方向、CSS 逻辑属性（margin-inline / padding-inline / inset-inline / border-inline / text-align: start）
//      与电话/邮箱/型号/SKU/URL 等 LTR 令牌双向隔离核验，拦截物理方向泄漏、缺失 dir="rtl" 与 Bidi 覆盖伪造
//   2. 多套内置行业主题 + 买家页主题预设 WCAG 2.1/2.2 相对亮度对比度精确数学计算（正文 >= 4.5:1，大号标题/UI 控件边界 >= 3.0:1，表单危险错误色）
//   3. 买家站五大核心页面切片（首页 / 产品列表 / 产品详情 / 询盘抽屉与流程 / 合规页）零死链与同语种路由可达核验

import { isRtl } from '@platform/core'

const HEX6_RE = /^#[0-9a-fA-F]{6}$/

/**
 * 按 WCAG 2.1 / 2.2 标准计算 #rrggbb 颜色的相对亮度（0..1）；非法色值返回 NaN（调用方一律按不达标处理，零假绿）。
 */
export function computeRelativeLuminance(hexColor: string): number {
  if (typeof hexColor !== 'string' || !HEX6_RE.test(hexColor)) {
    return Number.NaN
  }
  const linearChannel = (offset: number): number => {
    const srgb = Number.parseInt(hexColor.slice(offset, offset + 2), 16) / 255
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linearChannel(1) + 0.7152 * linearChannel(3) + 0.0722 * linearChannel(5)
}

/**
 * 按 WCAG 2.1 / 2.2 公式 (Lmax + 0.05) / (Lmin + 0.05) 计算前景色与背景色对比度（1..21）。
 */
export function computeWcagContrastRatio(foregroundHex: string, backgroundHex: string): number {
  const lumA = computeRelativeLuminance(foregroundHex)
  const lumB = computeRelativeLuminance(backgroundHex)
  return (Math.max(lumA, lumB) + 0.05) / (Math.min(lumA, lumB) + 0.05)
}

function truncateTwoDecimals(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.floor(value * 100) / 100
}

export interface SiteThemePaletteInput {
  readonly id: string
  readonly kind?: 'site-theme'
  readonly industry?: string
  readonly colors: {
    readonly background: string
    readonly surface: string
    readonly text: string
    readonly textMuted: string
    readonly primary: string
    readonly onPrimary: string
    readonly accent: string
    readonly onAccent: string
    readonly border: string
    readonly danger?: string
    readonly dangerBg?: string
  }
}

export interface BuyerPresetPaletteInput {
  readonly id: string
  readonly kind: 'buyer-preset'
  readonly industry?: string
  readonly darkMode?: boolean
  readonly colors: {
    readonly bg: string
    readonly surface: string
    readonly text: string
    readonly textMuted: string
    readonly primary: string
    readonly onPrimary: string
    readonly accent: string
    readonly onAccent: string
    readonly border: string
    readonly danger: string
    readonly dangerBg: string
    readonly warning?: string
    readonly warningBg?: string
    readonly success?: string
    readonly successBg?: string
    readonly successText?: string
    readonly badgeBg?: string
    readonly badgeText?: string
  }
}

export type AuditableThemeInput = SiteThemePaletteInput | BuyerPresetPaletteInput

export type ContrastCheckCategory = 'normal-text' | 'ui-control-or-large-text' | 'form-danger'

export interface ThemeContrastPairCheck {
  readonly themeId: string
  readonly pair: string
  readonly foreground: string
  readonly background: string
  readonly ratio: number
  readonly requiredRatio: number
  readonly category: ContrastCheckCategory
  readonly passed: boolean
}

export interface ThemeContrastViolation {
  readonly themeId: string
  readonly pair: string
  readonly foreground: string
  readonly background: string
  readonly ratio: number
  readonly requiredRatio: number
  readonly category: ContrastCheckCategory
  readonly message: string
}

export interface ThemeContrastAuditReport {
  readonly passed: boolean
  readonly auditedThemeCount: number
  readonly totalPairsChecked: number
  readonly checks: readonly ThemeContrastPairCheck[]
  readonly violations: readonly ThemeContrastViolation[]
}

/**
 * 核验多套内置行业主题及买家页预设色板的 WCAG 2.2 AA 对比度：
 * - 正文/次级文字/按钮前景 vs 按钮背景/卡片表面 vs 标题文字 >= 4.5:1
 * - 大号标题 / 焦点环与 UI 控件主色边界 >= 3.0:1
 * - 表单危险错误色（danger vs dangerBg >= 4.5:1；站点主题 danger vs background >= 3.0:1）
 */
export function auditThemeContrastWcagAa(themes: readonly AuditableThemeInput[]): ThemeContrastAuditReport {
  const checks: ThemeContrastPairCheck[] = []
  const violations: ThemeContrastViolation[] = []

  if (!Array.isArray(themes) || themes.length === 0) {
    violations.push({
      themeId: '<empty>',
      pair: 'themes',
      foreground: '',
      background: '',
      ratio: 0,
      requiredRatio: 4.5,
      category: 'normal-text',
      message: 'At least one theme must be provided for WCAG 2.2 AA contrast audit',
    })
    return {
      passed: false,
      auditedThemeCount: 0,
      totalPairsChecked: 0,
      checks,
      violations,
    }
  }

  const evaluatePair = (
    themeId: string,
    pair: string,
    foreground: string,
    background: string,
    requiredRatio: number,
    category: ContrastCheckCategory,
  ): void => {
    const rawRatio = computeWcagContrastRatio(foreground, background)
    const passed = rawRatio >= requiredRatio
    const reportedRatio = truncateTwoDecimals(rawRatio)
    checks.push({
      themeId,
      pair,
      foreground,
      background,
      ratio: reportedRatio,
      requiredRatio,
      category,
      passed,
    })
    if (!passed) {
      violations.push({
        themeId,
        pair,
        foreground,
        background,
        ratio: reportedRatio,
        requiredRatio,
        category,
        message: `Theme "${themeId}" failed WCAG contrast on ${pair} (${foreground} vs ${background}): ${reportedRatio}:1 < ${requiredRatio}:1`,
      })
    }
  }

  for (const theme of themes) {
    if (theme.kind === 'buyer-preset') {
      const c = theme.colors
      evaluatePair(theme.id, 'text/background', c.text, c.bg, 4.5, 'normal-text')
      evaluatePair(theme.id, 'text/surface', c.text, c.surface, 4.5, 'normal-text')
      evaluatePair(theme.id, 'textMuted/background', c.textMuted, c.bg, 4.5, 'normal-text')
      evaluatePair(theme.id, 'textMuted/surface', c.textMuted, c.surface, 4.5, 'normal-text')
      evaluatePair(theme.id, 'onPrimary/primary', c.onPrimary, c.primary, 4.5, 'normal-text')
      evaluatePair(theme.id, 'onAccent/accent', c.onAccent, c.accent, 4.5, 'normal-text')
      evaluatePair(theme.id, 'primary/background', c.primary, c.bg, 3.0, 'ui-control-or-large-text')
      evaluatePair(theme.id, 'primary/surface', c.primary, c.surface, 3.0, 'ui-control-or-large-text')
      evaluatePair(theme.id, 'danger/dangerBg', c.danger, c.dangerBg, 4.5, 'form-danger')
      evaluatePair(theme.id, 'danger/background', c.danger, c.bg, 4.5, 'form-danger')
      if (c.warning && c.warningBg) {
        evaluatePair(theme.id, 'warning/warningBg', c.warning, c.warningBg, 4.5, 'normal-text')
      }
      if (c.successText && c.successBg) {
        evaluatePair(theme.id, 'successText/successBg', c.successText, c.successBg, 4.5, 'normal-text')
      }
      if (c.badgeText && c.badgeBg) {
        evaluatePair(theme.id, 'badgeText/badgeBg', c.badgeText, c.badgeBg, 4.5, 'normal-text')
      }
    } else {
      const c = theme.colors
      const dangerColor = c.danger ?? '#dc2626'
      evaluatePair(theme.id, 'text/background', c.text, c.background, 4.5, 'normal-text')
      evaluatePair(theme.id, 'text/surface', c.text, c.surface, 4.5, 'normal-text')
      evaluatePair(theme.id, 'textMuted/background', c.textMuted, c.background, 4.5, 'normal-text')
      evaluatePair(theme.id, 'textMuted/surface', c.textMuted, c.surface, 4.5, 'normal-text')
      evaluatePair(theme.id, 'onPrimary/primary', c.onPrimary, c.primary, 4.5, 'normal-text')
      evaluatePair(theme.id, 'onAccent/accent', c.onAccent, c.accent, 4.5, 'normal-text')
      evaluatePair(theme.id, 'primary/background', c.primary, c.background, 3.0, 'ui-control-or-large-text')
      evaluatePair(theme.id, 'primary/surface', c.primary, c.surface, 3.0, 'ui-control-or-large-text')
      if (c.dangerBg) {
        evaluatePair(theme.id, 'danger/dangerBg', dangerColor, c.dangerBg, 4.5, 'form-danger')
      } else {
        evaluatePair(theme.id, 'danger/background', dangerColor, c.background, 3.0, 'form-danger')
      }
    }
  }

  return {
    passed: violations.length === 0,
    auditedThemeCount: themes.length,
    totalPairsChecked: checks.length,
    checks,
    violations,
  }
}

export interface RtlHtmlDocumentInput {
  readonly path: string
  readonly locale: string
  readonly html: string
}

export interface CssLogicalRtlCheckInput {
  readonly stylesheets: Readonly<Record<string, string>>
  readonly documents: readonly RtlHtmlDocumentInput[]
}

export type RtlViolationCode =
  | 'EMPTY_RTL_AUDIT_INPUT'
  | 'MISSING_RTL_ROOT_DIR'
  | 'LOCALE_LANG_MISMATCH'
  | 'UNEXPECTED_RTL_ON_LTR_LOCALE'
  | 'MISSING_LOGICAL_CSS_PROPERTY'
  | 'PHYSICAL_DIRECTION_CSS_LEAK'
  | 'MISSING_RTL_MARQUEE_REVERSAL'
  | 'MISSING_LTR_TOKEN_OVERFLOW_WRAP'
  | 'UNPROTECTED_LTR_INPUT_IN_RTL'
  | 'FORCED_RTL_ON_LTR_TOKEN'
  | 'BIDI_OVERRIDE_SPOOF_DETECTED'

export interface RtlViolation {
  readonly code: RtlViolationCode
  readonly source: string
  readonly detail: string
}

export interface CssLogicalRtlAuditReport {
  readonly passed: boolean
  readonly rtlDocumentCount: number
  readonly ltrDocumentCount: number
  readonly stylesheetCount: number
  readonly detectedLogicalProperties: readonly string[]
  readonly protectedLtrTokenCount: number
  readonly violations: readonly RtlViolation[]
}

function isRtlLocaleCode(locale: string): boolean {
  const normalized = locale.trim()
  if (isRtl(normalized as Parameters<typeof isRtl>[0])) return true
  return /^(?:ar|he|fa|ur)(?:-|$)/i.test(normalized)
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function extractMediaBlocks(css: string): { readonly cond: string; readonly body: string; readonly start: number; readonly end: number }[] {
  const out: { readonly cond: string; readonly body: string; readonly start: number; readonly end: number }[] = []
  const re = /@media\s*([^{]+)\{/g
  let m: RegExpExecArray | null = re.exec(css)
  while (m) {
    let depth = 1
    let idx = m.index + m[0].length
    while (idx < css.length && depth > 0) {
      if (css[idx] === '{') depth += 1
      else if (css[idx] === '}') depth -= 1
      idx += 1
    }
    out.push({
      cond: (m[1] ?? '').trim(),
      body: css.slice(m.index + m[0].length, idx - 1),
      start: m.index,
      end: idx,
    })
    re.lastIndex = idx
    m = re.exec(css)
  }
  return out
}

function scanDeclarationListForPhysicalLeaks(source: string, declarationsText: string, violations: RtlViolation[]): void {
  const parts = declarationsText.split(';')
  for (const rawDecl of parts) {
    const colonIdx = rawDecl.indexOf(':')
    if (colonIdx <= 0) continue
    const prop = rawDecl.slice(0, colonIdx).trim().toLowerCase()
    const val = rawDecl
      .slice(colonIdx + 1)
      .replace(/\s*!important\s*$/i, '')
      .trim()
      .toLowerCase()
    if (!prop || !val) continue

    if (/^(?:margin|padding|border|inset)-(?:left|right)(?:-[a-z]+)?$/.test(prop) || prop === 'left' || prop === 'right') {
      violations.push({
        code: 'PHYSICAL_DIRECTION_CSS_LEAK',
        source,
        detail: `Disallowed physical directional property "${prop}: ${val}" (use CSS logical properties instead)`,
      })
      continue
    }

    if ((prop === 'text-align' || prop === 'float' || prop === 'clear') && /\b(?:left|right)\b/.test(val)) {
      violations.push({
        code: 'PHYSICAL_DIRECTION_CSS_LEAK',
        source,
        detail: `Disallowed physical alignment/float "${prop}: ${val}" (use start/end logical keywords)`,
      })
      continue
    }

    if (prop === 'margin' || prop === 'padding') {
      const tokens = val.split(/\s+(?![^()]*\))/).filter(Boolean)
      if (tokens.length === 4 && tokens[1] !== tokens[3]) {
        violations.push({
          code: 'PHYSICAL_DIRECTION_CSS_LEAK',
          source,
          detail: `Asymmetric 4-value physical shorthand "${prop}: ${val}" breaks RTL mirroring (use ${prop}-inline-start / ${prop}-inline-end)`,
        })
      }
    }
  }
}

function scanStylesheetForPhysicalLeaks(source: string, css: string, violations: RtlViolation[]): void {
  const clean = stripCssComments(css)
  const leafBlockRe = /\{([^{}]*)\}/g
  let m: RegExpExecArray | null = leafBlockRe.exec(clean)
  while (m) {
    scanDeclarationListForPhysicalLeaks(source, m[1] ?? '', violations)
    m = leafBlockRe.exec(clean)
  }
}

function readAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
  const m = re.exec(attrs)
  if (!m) return undefined
  return m[1] ?? m[2] ?? ''
}

/**
 * 核验阿拉伯语 dir="rtl" 根方向、CSS 逻辑属性、零物理方向偏移泄漏及电话/邮箱/型号/SKU/URL 等 LTR 令牌的双向隔离保护。
 */
export function checkCssLogicalRtlCompliance(input: CssLogicalRtlCheckInput): CssLogicalRtlAuditReport {
  const violations: RtlViolation[] = []
  let rtlDocumentCount = 0
  let ltrDocumentCount = 0
  let protectedLtrTokenCount = 0
  let hasMarqueeInRtlDoc = false

  const allCssChunks: string[] = []
  const stylesheetEntries = Object.entries(input.stylesheets ?? {})
  for (const [sheetPath, sheetCss] of stylesheetEntries) {
    const clean = stripCssComments(sheetCss)
    if (clean.trim().length > 0) {
      allCssChunks.push(clean)
    }
    scanStylesheetForPhysicalLeaks(sheetPath, sheetCss, violations)
  }

  for (const doc of input.documents ?? []) {
    const expectRtl = isRtlLocaleCode(doc.locale)
    if (expectRtl) {
      rtlDocumentCount += 1
    } else {
      ltrDocumentCount += 1
    }

    const htmlOpenMatch = /<html\b([^>]*)>/i.exec(doc.html)
    if (!htmlOpenMatch) {
      violations.push({
        code: expectRtl ? 'MISSING_RTL_ROOT_DIR' : 'LOCALE_LANG_MISMATCH',
        source: doc.path,
        detail: 'Missing <html> root element',
      })
      continue
    }

    const htmlAttrs = htmlOpenMatch[1] ?? ''
    const langVal = readAttr(htmlAttrs, 'lang')
    if (!langVal || langVal.toLowerCase() !== doc.locale.toLowerCase()) {
      violations.push({
        code: 'LOCALE_LANG_MISMATCH',
        source: doc.path,
        detail: `Expected <html lang="${doc.locale}">, got lang="${langVal ?? ''}"`,
      })
    }

    const dirVal = readAttr(htmlAttrs, 'dir')?.toLowerCase()
    if (expectRtl) {
      if (dirVal !== 'rtl') {
        violations.push({
          code: 'MISSING_RTL_ROOT_DIR',
          source: doc.path,
          detail: `RTL locale "${doc.locale}" requires dir="rtl" on <html>, got dir="${dirVal ?? '<missing>'}"`,
        })
      }
    } else if (dirVal === 'rtl') {
      violations.push({
        code: 'UNEXPECTED_RTL_ON_LTR_LOCALE',
        source: doc.path,
        detail: `LTR locale "${doc.locale}" must not declare dir="rtl" on <html>`,
      })
    }

    // 提取页面内联 <style> 一并纳入逻辑属性与物理泄漏扫描
    const inlineStyleBlocks = doc.html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)
    let styleIdx = 0
    for (const sb of inlineStyleBlocks) {
      const body = sb[1] ?? ''
      const clean = stripCssComments(body)
      if (clean.trim().length > 0) {
        allCssChunks.push(clean)
      }
      scanStylesheetForPhysicalLeaks(`${doc.path}#style[${styleIdx}]`, body, violations)
      styleIdx += 1
    }

    // 扫描元素级内联 style="..." 属性中的物理方向偏移泄漏
    for (const inlineAttr of doc.html.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const decls = inlineAttr[1] ?? inlineAttr[2] ?? ''
      scanDeclarationListForPhysicalLeaks(`${doc.path}[inline-style]`, decls, violations)
    }

    if (expectRtl) {
      if (doc.html.includes('showcase-logo-marquee') || doc.html.includes('marquee-track')) {
        hasMarqueeInRtlDoc = true
      }

      // 检测 Unicode Bidi 覆盖控制符（LRO \u202D / RLO \u202E）伪造/篡改账号或型号风险
      if (/[\u202D\u202E]/.test(doc.html)) {
        violations.push({
          code: 'BIDI_OVERRIDE_SPOOF_DETECTED',
          source: doc.path,
          detail: 'Disallowed Unicode Bidi Override character (U+202D / U+202E) detected in RTL HTML',
        })
      }

      // 核验表单中邮箱、电话、URL 输入控件的 LTR 语义/方向保护
      for (const inputMatch of doc.html.matchAll(/<input\b([^>]*)>/gi)) {
        const attrs = inputMatch[1] ?? ''
        const inputType = (readAttr(attrs, 'type') ?? 'text').toLowerCase()
        const inputName = readAttr(attrs, 'name') ?? ''
        const inputId = readAttr(attrs, 'id') ?? ''
        const autoComplete = (readAttr(attrs, 'autocomplete') ?? '').toLowerCase()
        const inputDir = readAttr(attrs, 'dir')?.toLowerCase()

        if (inputType === 'email' || inputType === 'tel' || inputType === 'url') {
          if (inputDir === 'rtl') {
            violations.push({
              code: 'FORCED_RTL_ON_LTR_TOKEN',
              source: doc.path,
              detail: `LTR form control <input type="${inputType}" name="${inputName}"> must not force dir="rtl"`,
            })
          } else {
            protectedLtrTokenCount += 1
          }
          continue
        }

        const isEmailOrPhoneField =
          /(?:^|[-_])(?:email|businessemail|buyeremail|phone|tel|whatsapp)(?:$|[-_])/i.test(inputName) ||
          /(?:^|[-_])(?:email|businessemail|buyeremail|phone|tel|whatsapp)(?:$|[-_])/i.test(inputId) ||
          autoComplete === 'email' ||
          autoComplete === 'tel'

        if (isEmailOrPhoneField && inputType === 'text' && inputDir !== 'ltr') {
          violations.push({
            code: 'UNPROTECTED_LTR_INPUT_IN_RTL',
            source: doc.path,
            detail: `Email/phone control "${inputName || inputId}" degraded to type="text" without dir="ltr" in RTL page`,
          })
        }
      }

      // 核验显式 dir="ltr" / <bdi> 与等宽/结构化 SKU/型号/邮箱/电话/URL 令牌容器未被强置 dir="rtl"
      for (const bdiMatch of doc.html.matchAll(/<bdi\b([^>]*)>/gi)) {
        const bdiDir = readAttr(bdiMatch[1] ?? '', 'dir')?.toLowerCase()
        if (bdiDir === 'rtl') {
          violations.push({
            code: 'FORCED_RTL_ON_LTR_TOKEN',
            source: doc.path,
            detail: '<bdi> token container must not force dir="rtl"',
          })
        } else {
          protectedLtrTokenCount += 1
        }
      }

      for (const explicitLtr of doc.html.matchAll(/<[a-z0-9]+\b[^>]*\bdir\s*=\s*["']ltr["'][^>]*>/gi)) {
        if (explicitLtr[0]) {
          protectedLtrTokenCount += 1
        }
      }

      for (const tokenTag of doc.html.matchAll(/<(span|td|dd|code|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
        const attrs = tokenTag[2] ?? ''
        const innerText = (tokenTag[3] ?? '').replace(/<[^>]+>/g, '').trim()
        const cls = readAttr(attrs, 'class') ?? ''
        const href = readAttr(attrs, 'href') ?? ''
        const tagDir = readAttr(attrs, 'dir')?.toLowerCase()

        const isMonoOrLinkToken = /\b(?:bt-mono|inquiry-ref-value)\b/.test(cls) || /^(?:mailto:|tel:|https?:\/\/wa\.me\/)/i.test(href)
        const isStructuredIdentifier =
          innerText.length > 0 &&
          innerText.length <= 80 &&
          (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(innerText) ||
            /^\+\d[\d\s()-]{6,}$/.test(innerText) ||
            /\b[A-Z]{2,6}-\d{2,}[A-Z0-9-]*\b/.test(innerText))

        if (isMonoOrLinkToken || isStructuredIdentifier) {
          if (tagDir === 'rtl') {
            violations.push({
              code: 'FORCED_RTL_ON_LTR_TOKEN',
              source: doc.path,
              detail: `LTR identifier token "${innerText.slice(0, 40) || href}" must not force dir="rtl"`,
            })
          } else {
            protectedLtrTokenCount += 1
          }
        }
      }
    }
  }

  const combinedCss = allCssChunks.join('\n')
  if (rtlDocumentCount === 0 || combinedCss.trim().length === 0) {
    violations.push({
      code: 'EMPTY_RTL_AUDIT_INPUT',
      source: '<audit>',
      detail: 'RTL compliance audit requires at least one RTL HTML document and non-empty CSS rules',
    })
  }

  const detectedLogicalProperties: string[] = []
  const logicalChecks: readonly { readonly name: string; readonly pattern: RegExp }[] = [
    { name: 'margin-inline', pattern: /\bmargin-inline(?:-(?:start|end))?\s*:/i },
    { name: 'padding-inline', pattern: /\bpadding-inline(?:-(?:start|end))?\s*:/i },
    { name: 'inset-inline', pattern: /\binset-inline(?:-(?:start|end))?\s*:/i },
    { name: 'border-inline-or-block', pattern: /\bborder-(?:inline|block)(?:-(?:start|end))?(?:-(?:width|style|color))?\s*:/i },
    { name: 'text-align-logical', pattern: /\btext-align\s*:\s*(?:start|end)\b/i },
  ]

  if (combinedCss.trim().length > 0) {
    for (const check of logicalChecks) {
      if (check.pattern.test(combinedCss)) {
        detectedLogicalProperties.push(check.name)
      } else {
        violations.push({
          code: 'MISSING_LOGICAL_CSS_PROPERTY',
          source: '<stylesheets>',
          detail: `Missing required CSS logical property family: ${check.name}`,
        })
      }
    }

    if (!/\boverflow-wrap\s*:\s*(?:anywhere|break-word)\b/i.test(combinedCss)) {
      violations.push({
        code: 'MISSING_LTR_TOKEN_OVERFLOW_WRAP',
        source: '<stylesheets>',
        detail: 'Missing overflow-wrap: anywhere/break-word guard for long LTR SKU/URL tokens in RTL 390px viewports',
      })
    }

    if (/\bunicode-bidi\s*:\s*(?:isolate|plaintext)\b/i.test(combinedCss) || /\bfont-variant-numeric\s*:\s*tabular-nums\b/i.test(combinedCss)) {
      protectedLtrTokenCount += 1
    }

    if (hasMarqueeInRtlDoc) {
      const normalizedCss = combinedCss.replace(/\s+/g, ' ')
      const mediaBlocks = extractMediaBlocks(normalizedCss)
      const noPrefBlocks = mediaBlocks.filter((b) => /prefers-reduced-motion\s*:\s*no-preference/i.test(b.cond))
      const noPrefBody = noPrefBlocks.map((b) => b.body).join(' ')

      let outsideNoPref = ''
      let cursor = 0
      for (const block of noPrefBlocks) {
        outsideNoPref += normalizedCss.slice(cursor, block.start)
        cursor = block.end
      }
      outsideNoPref += normalizedCss.slice(cursor)

      const hasRtlMarqueeInsideNoPref =
        noPrefBody.includes('@keyframes marquee-scroll-rtl') && noPrefBody.includes('[dir="rtl"] .showcase-logo-marquee .marquee-track')
      const leakedOutsideNoPref = outsideNoPref.includes('marquee-scroll-rtl')

      if (!hasRtlMarqueeInsideNoPref || leakedOutsideNoPref) {
        violations.push({
          code: 'MISSING_RTL_MARQUEE_REVERSAL',
          source: '<stylesheets>',
          detail:
            'RTL marquee reversal (@keyframes marquee-scroll-rtl) must exist and remain strictly gated inside @media (prefers-reduced-motion: no-preference)',
        })
      }
    }
  }

  return {
    passed: violations.length === 0,
    rtlDocumentCount,
    ltrDocumentCount,
    stylesheetCount: stylesheetEntries.length,
    detectedLogicalProperties,
    protectedLtrTokenCount,
    violations,
  }
}

export interface DeadLinkAuditInput {
  readonly files: Readonly<Record<string, { readonly content: string; readonly contentType?: string }>>
  readonly locales?: readonly string[]
  readonly defaultLocale?: string
  readonly allowedEndpointPrefixes?: readonly string[]
  readonly verifyCrossPageFragments?: boolean
}

export type DeadLinkViolationCode =
  | 'NO_HTML_FILES'
  | 'MISSING_HREF_ATTRIBUTE'
  | 'EMPTY_HREF'
  | 'DEAD_HASH_ANCHOR'
  | 'DISALLOWED_PROTOCOL'
  | 'PROTOCOL_RELATIVE_URL'
  | 'MISSING_FRAGMENT_TARGET'
  | 'DEAD_INTERNAL_ROUTE'
  | 'CROSS_LOCALE_UNPREFIXED_LINK'

export interface DeadLinkViolation {
  readonly code: DeadLinkViolationCode
  readonly pagePath: string
  readonly href: string
  readonly detail: string
}

export interface DeadLinkAuditReport {
  readonly passed: boolean
  readonly auditedPageCount: number
  readonly totalLinksChecked: number
  readonly internalLinksChecked: number
  readonly sameLocaleLinksVerified: number
  readonly violations: readonly DeadLinkViolation[]
}

const BUYER_TEMPLATE_ACTION_HASH_HOOKS: Readonly<Record<string, ReadonlySet<string>>> = {
  P01_QUOTE_PI: new Set(['pdf', 'checkout', 'revision']),
  P02_MILESTONE_CHECKOUT: new Set(['verify']),
  P03_ANTIFRAUD_BANK_VERIFY: new Set(['checkout']),
  P04_PAYMENT_OUTCOME: new Set(['receipt', 'upload', 'latest-pi']),
}

function decodeHtmlAttrEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

function decodeUriFragmentSafe(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function maskNonDomRegions(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length))
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => ' '.repeat(m.length))
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) => ' '.repeat(m.length))
}

function collectElementIds(maskedHtml: string): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const m of maskedHtml.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const id = (m[1] ?? m[2] ?? '').trim()
    if (id.length > 0) {
      ids.add(decodeHtmlAttrEntities(id))
    }
  }
  return ids
}

function collectLangSwitcherRanges(maskedHtml: string): readonly { readonly start: number; readonly end: number }[] {
  const ranges: { readonly start: number; readonly end: number }[] = []
  const re = /<div\b[^>]*(?:data-lang-switcher\s*=\s*["']true["']|class\s*=\s*["'][^"']*\b(?:lang-switcher|bt-lang-switch)\b[^"']*["'])[^>]*>[\s\S]*?<\/div>/gi
  let m: RegExpExecArray | null = re.exec(maskedHtml)
  while (m) {
    ranges.push({ start: m.index, end: m.index + m[0].length })
    m = re.exec(maskedHtml)
  }
  return ranges
}

function inferPageLocale(pagePath: string, html: string, locales: readonly string[], defaultLocale: string): string {
  const nonDefault = locales.filter((loc) => loc !== defaultLocale)
  for (const loc of nonDefault) {
    if (pagePath === `${loc}.html` || pagePath.startsWith(`${loc}/`)) {
      return loc
    }
  }
  const langMatch = /<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i.exec(html)
  if (langMatch?.[1]) {
    const matchedLocale = locales.find((loc) => loc.toLowerCase() === langMatch[1]?.toLowerCase())
    if (matchedLocale) return matchedLocale
    return langMatch[1]
  }
  return defaultLocale
}

function resolveRelativeToPage(pagePath: string, relHref: string): string {
  const slashIdx = pagePath.lastIndexOf('/')
  const dir = slashIdx >= 0 ? pagePath.slice(0, slashIdx) : ''
  const baseSegments = dir ? dir.split('/').filter(Boolean) : []
  for (const seg of relHref.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      baseSegments.pop()
    } else {
      baseSegments.push(seg)
    }
  }
  return `/${baseSegments.join('/')}`
}

/**
 * 核验编译产物内全部 HTML 页面的 <a href="..."> 零死链与同语种路由可达性：
 * - 拦截无 href、空 href=""、死锚点 href="#"、javascript:/data:/vbscript: 伪协议、协议相对 URL //
 * - 拦截页内锚点 #id 未命中目标元素 id、站内相对路由未命中同批产物文件或受控端点（/_api/...）
 * - 核验非语言切换器的站内页面链接严格保持在当前语种路由前缀内（防止 ar 页面漏回无前缀默认语种）
 */
export function auditBuyerPagesZeroDeadLinks(input: DeadLinkAuditInput): DeadLinkAuditReport {
  const files = input.files ?? {}
  const defaultLocale = input.defaultLocale ?? 'en'
  const locales = input.locales && input.locales.length > 0 ? input.locales : ['en', 'zh-CN', 'ar']
  const nonDefaultLocales = locales.filter((loc) => loc !== defaultLocale)
  const allowedPrefixes = input.allowedEndpointPrefixes ?? ['/_api/']
  const verifyCrossPageFragments = input.verifyCrossPageFragments === true

  const violations: DeadLinkViolation[] = []
  const htmlEntries = Object.entries(files).filter(([path]) => path.endsWith('.html'))

  if (htmlEntries.length === 0) {
    violations.push({
      code: 'NO_HTML_FILES',
      pagePath: '<none>',
      href: '',
      detail: 'No compiled HTML files found in release artifact',
    })
    return {
      passed: false,
      auditedPageCount: 0,
      totalLinksChecked: 0,
      internalLinksChecked: 0,
      sameLocaleLinksVerified: 0,
      violations,
    }
  }

  const maskedByPage = new Map<string, string>()
  const idsByPage = new Map<string, ReadonlySet<string>>()
  for (const [pagePath, file] of htmlEntries) {
    const masked = maskNonDomRegions(file.content)
    maskedByPage.set(pagePath, masked)
    idsByPage.set(pagePath, collectElementIds(masked))
  }

  let totalLinksChecked = 0
  let internalLinksChecked = 0
  let sameLocaleLinksVerified = 0

  for (const [pagePath, file] of htmlEntries) {
    const masked = maskedByPage.get(pagePath) ?? maskNonDomRegions(file.content)
    const pageIds = idsByPage.get(pagePath) ?? new Set<string>()
    const langRanges = collectLangSwitcherRanges(masked)
    const pageLocale = inferPageLocale(pagePath, file.content, locales, defaultLocale)
    const buyerPageId = /data-buyer-page\s*=\s*["']([A-Z0-9_]+)["']/i.exec(file.content)?.[1]
    const allowedActionHooks = buyerPageId ? BUYER_TEMPLATE_ACTION_HASH_HOOKS[buyerPageId] : undefined
    const is404File = pagePath === '404.html' || pagePath.endsWith('/404.html')

    const anchorRe = /<a\b([^>]*)>/gi
    let m: RegExpExecArray | null = anchorRe.exec(masked)
    while (m) {
      totalLinksChecked += 1
      const attrs = m[1] ?? ''
      const anchorPos = m.index
      const rawHrefAttr = readAttr(attrs, 'href')

      if (rawHrefAttr === undefined) {
        violations.push({
          code: 'MISSING_HREF_ATTRIBUTE',
          pagePath,
          href: '',
          detail: '<a> element is missing an href attribute',
        })
        m = anchorRe.exec(masked)
        continue
      }

      const decodedHref = decodeHtmlAttrEntities(rawHrefAttr)
      const trimmedHref = decodedHref.trim()

      if (trimmedHref.length === 0) {
        violations.push({
          code: 'EMPTY_HREF',
          pagePath,
          href: rawHrefAttr,
          detail: 'Empty href="" attribute is a dead link',
        })
        m = anchorRe.exec(masked)
        continue
      }

      if (trimmedHref === '#' || /^#\s+$/.test(decodedHref)) {
        violations.push({
          code: 'DEAD_HASH_ANCHOR',
          pagePath,
          href: rawHrefAttr,
          detail: 'Bare href="#" is a dead placeholder anchor',
        })
        m = anchorRe.exec(masked)
        continue
      }

      if (/^(?:javascript|vbscript|data)\s*:/i.test(trimmedHref)) {
        violations.push({
          code: 'DISALLOWED_PROTOCOL',
          pagePath,
          href: trimmedHref,
          detail: `Disallowed pseudo-protocol in href="${trimmedHref}"`,
        })
        m = anchorRe.exec(masked)
        continue
      }

      if (trimmedHref.startsWith('//')) {
        violations.push({
          code: 'PROTOCOL_RELATIVE_URL',
          pagePath,
          href: trimmedHref,
          detail: `Disallowed protocol-relative URL href="${trimmedHref}"`,
        })
        m = anchorRe.exec(masked)
        continue
      }

      if (/^(?:https?:|mailto:|tel:)/i.test(trimmedHref)) {
        const payload = trimmedHref.replace(/^[a-z]+:/i, '').trim()
        if (payload.length === 0) {
          violations.push({
            code: 'EMPTY_HREF',
            pagePath,
            href: trimmedHref,
            detail: `External/contact scheme href="${trimmedHref}" has an empty target`,
          })
        }
        m = anchorRe.exec(masked)
        continue
      }

      if (trimmedHref.startsWith('#')) {
        const frag = decodeUriFragmentSafe(trimmedHref.slice(1))
        if (!pageIds.has(frag) && !allowedActionHooks?.has(frag)) {
          violations.push({
            code: 'MISSING_FRAGMENT_TARGET',
            pagePath,
            href: trimmedHref,
            detail: `In-page anchor "${trimmedHref}" does not match any id="${frag}" in ${pagePath}`,
          })
        }
        m = anchorRe.exec(masked)
        continue
      }

      if (trimmedHref.startsWith('?')) {
        internalLinksChecked += 1
        sameLocaleLinksVerified += 1
        m = anchorRe.exec(masked)
        continue
      }

      // 站内相对路径核验
      internalLinksChecked += 1
      const hashIdx = trimmedHref.indexOf('#')
      const fragment = hashIdx >= 0 ? decodeUriFragmentSafe(trimmedHref.slice(hashIdx + 1)) : ''
      const withoutHash = hashIdx >= 0 ? trimmedHref.slice(0, hashIdx) : trimmedHref
      const rawPathPart = (withoutHash.split('?')[0] ?? '').trim()
      const resolvedPath = rawPathPart.startsWith('/') ? rawPathPart : resolveRelativeToPage(pagePath, rawPathPart)
      const trimmedSegments = resolvedPath.replace(/^\/+|\/+$/g, '')
      const normRoute = trimmedSegments.length === 0 ? '/' : `/${trimmedSegments}`

      if (allowedPrefixes.some((prefix) => normRoute.startsWith(prefix) || normRoute === prefix.replace(/\/+$/, ''))) {
        m = anchorRe.exec(masked)
        continue
      }

      let targetFileKey: string | undefined
      if (trimmedSegments.length === 0) {
        if (files['index.html']) targetFileKey = 'index.html'
      } else if (files[`${trimmedSegments}/index.html`]) {
        targetFileKey = `${trimmedSegments}/index.html`
      } else if (files[trimmedSegments]) {
        targetFileKey = trimmedSegments
      }

      const inLangSwitcherRange = langRanges.some((r) => anchorPos >= r.start && anchorPos <= r.end)
      const hasLangPillMarker =
        /\bbt-lang-pill\b/.test(readAttr(attrs, 'class') ?? '') || readAttr(attrs, 'hreflang') !== undefined || /\bdata-lang-link\b/i.test(attrs)
      const isLangSwitcherLink = inLangSwitcherRange || hasLangPillMarker

      if (!targetFileKey && is404File && isLangSwitcherLink) {
        if ((trimmedSegments === '404' || trimmedSegments === 'not-found') && files['404.html']) {
          targetFileKey = '404.html'
        } else {
          for (const loc of nonDefaultLocales) {
            if ((trimmedSegments === `${loc}/404` || trimmedSegments === `${loc}/not-found`) && files[`${loc}/404.html`]) {
              targetFileKey = `${loc}/404.html`
              break
            }
          }
        }
      }

      if (!targetFileKey) {
        violations.push({
          code: 'DEAD_INTERNAL_ROUTE',
          pagePath,
          href: trimmedHref,
          detail: `Internal link "${trimmedHref}" (route "${normRoute}") does not match any compiled file in artifact`,
        })
        m = anchorRe.exec(masked)
        continue
      }

      if (verifyCrossPageFragments && fragment.length > 0 && targetFileKey.endsWith('.html')) {
        const targetIds = idsByPage.get(targetFileKey)
        if (!targetIds?.has(fragment)) {
          violations.push({
            code: 'MISSING_FRAGMENT_TARGET',
            pagePath,
            href: trimmedHref,
            detail: `Cross-page anchor "${trimmedHref}" points to missing id="${fragment}" in ${targetFileKey}`,
          })
        }
      }

      if (targetFileKey.endsWith('.html') && !isLangSwitcherLink) {
        if (pageLocale !== defaultLocale) {
          const staysInLocale = normRoute === `/${pageLocale}` || normRoute.startsWith(`/${pageLocale}/`)
          if (!staysInLocale) {
            violations.push({
              code: 'CROSS_LOCALE_UNPREFIXED_LINK',
              pagePath,
              href: trimmedHref,
              detail: `Localized page "${pagePath}" (locale "${pageLocale}") links to unprefixed/cross-locale route "${normRoute}" outside language switcher`,
            })
          } else {
            sameLocaleLinksVerified += 1
          }
        } else {
          const crossesToNonDefault = nonDefaultLocales.some((loc) => normRoute === `/${loc}` || normRoute.startsWith(`/${loc}/`))
          if (crossesToNonDefault) {
            violations.push({
              code: 'CROSS_LOCALE_UNPREFIXED_LINK',
              pagePath,
              href: trimmedHref,
              detail: `Default-locale page "${pagePath}" unexpectedly links to localized route "${normRoute}" outside language switcher`,
            })
          } else {
            sameLocaleLinksVerified += 1
          }
        }
      }

      m = anchorRe.exec(masked)
    }
  }

  return {
    passed: violations.length === 0,
    auditedPageCount: htmlEntries.length,
    totalLinksChecked,
    internalLinksChecked,
    sameLocaleLinksVerified,
    violations,
  }
}

export const BUYER_REQUIRED_PAGE_SLICES = ['home', 'product-list', 'product-detail', 'inquiry-drawer-or-flow', 'compliance'] as const

export type BuyerPageSliceKind = (typeof BUYER_REQUIRED_PAGE_SLICES)[number]

export interface BuyerRtlAndThemeReadinessInput {
  readonly files: Readonly<Record<string, { readonly content: string; readonly contentType?: string }>>
  readonly themes: readonly AuditableThemeInput[]
  readonly locales?: readonly string[]
  readonly defaultLocale?: string
  readonly rtlLocale?: string
  readonly extraStylesheets?: Readonly<Record<string, string>>
  readonly verifyCrossPageFragments?: boolean
}

export interface BuyerRtlAndThemeReadinessReport {
  readonly passed: boolean
  readonly coveredSlices: readonly BuyerPageSliceKind[]
  readonly missingSlices: readonly BuyerPageSliceKind[]
  readonly rtlCompliance: CssLogicalRtlAuditReport
  readonly themeContrast: ThemeContrastAuditReport
  readonly deadLinks: DeadLinkAuditReport
  readonly summaryViolations: readonly string[]
}

/**
 * 买家站全链路 RTL 镜像排版 + 多行业主题对比度 + 五大核心页面切片零死链总装回归门禁。
 */
export function auditBuyerRtlAndThemeReadiness(input: BuyerRtlAndThemeReadinessInput): BuyerRtlAndThemeReadinessReport {
  const files = input.files ?? {}
  const defaultLocale = input.defaultLocale ?? 'en'
  const rtlLocale = input.rtlLocale ?? 'ar'
  const locales = input.locales && input.locales.length > 0 ? input.locales : ['en', 'zh-CN', rtlLocale]

  const rtlPrefix = rtlLocale === defaultLocale ? '' : `${rtlLocale}/`
  const rtlHtmlEntries = Object.entries(files).filter(([path]) => (rtlPrefix ? path.startsWith(rtlPrefix) && path.endsWith('.html') : path.endsWith('.html')))

  const hasHome = Boolean(files[`${rtlPrefix}index.html`])
  const hasProductList = rtlHtmlEntries.some(
    ([path, f]) =>
      path === `${rtlPrefix}products/index.html` || f.content.includes('data-buyer-page="B06_CATALOG_SEARCH"') || f.content.includes('block-catalog'),
  )
  const hasProductDetail = rtlHtmlEntries.some(([path, f]) => {
    const detailPrefix = `${rtlPrefix}products/`
    if (!path.startsWith(detailPrefix) || path === `${detailPrefix}index.html` || !path.endsWith('/index.html')) {
      return false
    }
    return f.content.includes('block-purchase') || f.content.includes('block-spec-table')
  })
  const hasInquiryPage = Boolean(files[`${rtlPrefix}inquiry/index.html`] || files[`${rtlPrefix}inquiry-basket/index.html`])
  const hasInquiryDrawerOrFlowMarkup = rtlHtmlEntries.some(
    ([, f]) =>
      f.content.includes('data-buyer-inquiry-flow="true"') ||
      f.content.includes('data-buyer-page="B05_INQUIRY_BASKET"') ||
      /<dialog\b[^>]*class="[^"]*\b(?:consult-dialog|buyer-chat-dialog)\b/i.test(f.content),
  )
  const hasInquirySlice = hasInquiryPage && hasInquiryDrawerOrFlowMarkup

  const hasPrivacy = Boolean(files[`${rtlPrefix}privacy/index.html`] || files[`${rtlPrefix}privacy-center/index.html`])
  const hasTerms = Boolean(files[`${rtlPrefix}terms/index.html`])
  const hasReportEntry = rtlHtmlEntries.some(([, f]) => f.content.includes('/_api/report') || f.content.includes('/report-site'))
  const hasComplianceSlice = hasPrivacy && hasTerms && hasReportEntry

  const slicePresence: Readonly<Record<BuyerPageSliceKind, boolean>> = {
    home: hasHome,
    'product-list': hasProductList,
    'product-detail': hasProductDetail,
    'inquiry-drawer-or-flow': hasInquirySlice,
    compliance: hasComplianceSlice,
  }

  const coveredSlices: BuyerPageSliceKind[] = []
  const missingSlices: BuyerPageSliceKind[] = []
  for (const slice of BUYER_REQUIRED_PAGE_SLICES) {
    if (slicePresence[slice]) {
      coveredSlices.push(slice)
    } else {
      missingSlices.push(slice)
    }
  }

  const stylesheets: Record<string, string> = { ...(input.extraStylesheets ?? {}) }
  const documents: RtlHtmlDocumentInput[] = []
  for (const [path, file] of Object.entries(files)) {
    if (path.endsWith('.css')) {
      stylesheets[path] = file.content
    } else if (path.endsWith('.html')) {
      documents.push({
        path,
        locale: inferPageLocale(path, file.content, locales, defaultLocale),
        html: file.content,
      })
    }
  }

  const rtlCompliance = checkCssLogicalRtlCompliance({ stylesheets, documents })
  const themeContrast = auditThemeContrastWcagAa(input.themes)
  const deadLinks = auditBuyerPagesZeroDeadLinks({
    files,
    locales,
    defaultLocale,
    verifyCrossPageFragments: input.verifyCrossPageFragments,
  })

  const summaryViolations: string[] = []
  for (const missing of missingSlices) {
    summaryViolations.push(`Missing required RTL (${rtlLocale}) buyer page slice: ${missing}`)
  }
  for (const v of rtlCompliance.violations) {
    summaryViolations.push(`[RTL:${v.code}] ${v.source}: ${v.detail}`)
  }
  for (const v of themeContrast.violations) {
    summaryViolations.push(`[CONTRAST:${v.themeId}:${v.pair}] ${v.message}`)
  }
  for (const v of deadLinks.violations) {
    summaryViolations.push(`[LINK:${v.code}] ${v.pagePath} (${v.href}): ${v.detail}`)
  }

  return {
    passed: missingSlices.length === 0 && rtlCompliance.passed && themeContrast.passed && deadLinks.passed,
    coveredSlices,
    missingSlices,
    rtlCompliance,
    themeContrast,
    deadLinks,
    summaryViolations,
  }
}
