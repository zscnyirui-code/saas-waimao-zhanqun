// B7 术语库（B7-01 标准译名、B7-02 禁译词保护与译后还原）与翻译记忆（B7-04 多租户同语对精确匹配）

import { AppError } from '@platform/core'
import { type CatalogFactsStore, cloneGlossaryEntry, getOrCreateTenantBucket, requireNonEmptyString } from './store.ts'
import type { CatalogFactsService, GlossaryCheckResult, GlossaryEntry } from './types.ts'

// 拉丁字母、组合音标、数字和下划线在词内相连；汉字之间无需空格。
const LATIN_WORD_CHAR = /[\p{Script=Latin}\p{M}0-9_]/u.source
const STARTS_WITH_LATIN_WORD_CHAR = new RegExp(`^${LATIN_WORD_CHAR}`, 'u')
const ENDS_WITH_LATIN_WORD_CHAR = new RegExp(`${LATIN_WORD_CHAR}$`, 'u')

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildTermRegExp(termKey: string, caseInsensitive: boolean): RegExp {
  const escaped = escapeRegExp(termKey)
  const prefix = STARTS_WITH_LATIN_WORD_CHAR.test(termKey) ? `(?<!${LATIN_WORD_CHAR})` : ''
  const suffix = ENDS_WITH_LATIN_WORD_CHAR.test(termKey) ? `(?!${LATIN_WORD_CHAR})` : ''
  return new RegExp(`${prefix}${escaped}${suffix}`, caseInsensitive ? 'giu' : 'gu')
}

function translationForTag(translations: GlossaryEntry['translations'], tag: string): string | null {
  const exact = translations[tag]
  if (typeof exact === 'string' && exact.trim()) return exact

  const folded = tag.toLowerCase()
  for (const [storedTag, value] of Object.entries(translations)) {
    if (storedTag.toLowerCase() === folded && typeof value === 'string' && value.trim()) return value
  }
  return null
}

function resolveTranslationTarget(entry: GlossaryEntry, targetLocale: string): string | null {
  if (entry.lockedDoNotTranslate) return entry.termKey
  // 语言标签不分大小写；先找完整标签，再沿用原有的主语言回退，不借用其他语言的译名。
  const full = translationForTag(entry.translations, targetLocale)
  if (full !== null) return full
  const base = targetLocale.split('-')[0]
  return base && base !== targetLocale ? translationForTag(entry.translations, base) : null
}

function choosePlaceholderPrefix(text: string): string {
  let prefix = '__GLOSSARY_TERM_'
  while (text.includes(prefix)) {
    prefix = `${prefix}X_`
  }
  return prefix
}

// 空白用于判空，不参与标准化：原句是精确匹配键，已确认的译文也要原样返回。
function requireMemorySegment(value: string, field: string): string {
  requireNonEmptyString(value, field)
  return value
}

function translationMemoryKey(sourceLocale: string, targetLocale: string, sourceText: string): string {
  return `${sourceLocale.length}:${sourceLocale}|${targetLocale.length}:${targetLocale}|${sourceText}`
}

export function createGlossaryHandlers(
  store: CatalogFactsStore,
): Pick<CatalogFactsService, 'upsertGlossaryTerm' | 'applyGlossaryLocks' | 'lookupTranslationMemory' | 'saveTranslationMemory'> {
  /** B7-01 / B7-02 写入或更新租户术语条目 */
  const upsertGlossaryTerm: CatalogFactsService['upsertGlossaryTerm'] = (entry) => {
    const tenantId = requireNonEmptyString(entry.tenantId, 'entry.tenantId')
    const termKey = requireNonEmptyString(entry.termKey, 'entry.termKey')
    const bucket = getOrCreateTenantBucket(store, tenantId)
    const cloned = cloneGlossaryEntry({
      ...entry,
      tenantId,
      termKey,
    })
    bucket.glossaryByTerm.set(termKey, cloned)
  }

  /** B7-02 / B7-03 译前替换为防翻译占位符，译后无损还原为禁译原词或目标语言标准译名 */
  const applyGlossaryLocks: CatalogFactsService['applyGlossaryLocks'] = (tenantId: string, targetLocale: string, text: string) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const normalizedLocale = requireNonEmptyString(targetLocale, 'targetLocale')
    const bucket = getOrCreateTenantBucket(store, normalizedTenant)

    interface CandidateTerm {
      readonly termKey: string
      readonly lockedDoNotTranslate: boolean
      readonly restoreValue: string
    }

    const applicable: CandidateTerm[] = []
    for (const entry of bucket.glossaryByTerm.values()) {
      const restoreValue = resolveTranslationTarget(entry, normalizedLocale)
      if (restoreValue !== null) {
        applicable.push({
          termKey: entry.termKey,
          lockedDoNotTranslate: entry.lockedDoNotTranslate,
          restoreValue,
        })
      }
    }

    // 最长术语优先匹配，防止子串覆盖长词
    applicable.sort((a, b) => b.termKey.length - a.termKey.length)

    interface MatchedSpan {
      readonly start: number
      readonly end: number
      readonly restoreValue: string
    }

    const spans: MatchedSpan[] = []
    const overlapsExisting = (start: number, end: number): boolean => spans.some((s) => start < s.end && end > s.start)

    for (const term of applicable) {
      const re = buildTermRegExp(term.termKey, !term.lockedDoNotTranslate)
      for (const match of text.matchAll(re)) {
        const start = match.index
        if (start === undefined) continue
        const end = start + match[0].length
        if (!overlapsExisting(start, end)) {
          // 普通词忽略大小写；同一位置若恰好是租户锁定的原词，必须原样还原。
          const restoreValue = bucket.glossaryByTerm.get(match[0])?.lockedDoNotTranslate ? match[0] : term.restoreValue
          spans.push({ start, end, restoreValue })
        }
      }
    }

    spans.sort((a, b) => a.start - b.start)

    const prefix = choosePlaceholderPrefix(text)
    const restoreMap = new Map<string, string>()
    let protectedText = ''
    let cursor = 0

    for (let i = 0; i < spans.length; i++) {
      const span = spans[i]
      if (!span) continue
      const token = `${prefix}${i}__`
      protectedText += text.slice(cursor, span.start) + token
      restoreMap.set(token, span.restoreValue)
      const legacyPlaceholder = `__GLOSSARY_${i}__`
      // 旧客户端可能回传短占位符，但不能把商户原文里的同名字符串当作成功命中。
      if (!text.includes(legacyPlaceholder)) restoreMap.set(legacyPlaceholder, span.restoreValue)
      cursor = span.end
    }
    protectedText += text.slice(cursor)

    const restore = (translatedText: string): string => {
      if (restoreMap.size === 0) return translatedText
      const tokenRe = new RegExp(`(?:${escapeRegExp(prefix)}|__GLOSSARY_)\\d+__`, 'g')
      return translatedText.replace(tokenRe, (matchedToken) => restoreMap.get(matchedToken) ?? matchedToken)
    }

    const requiredTargets = [...new Set(spans.map(({ restoreValue }) => restoreValue))]
    const check = (draft: string, rewritten: boolean): GlossaryCheckResult => {
      const text = restore(draft)
      const missingTerms = requiredTargets.filter((target) => !buildTermRegExp(target, false).test(text))
      return { text, status: missingTerms.length ? 'needs_review' : 'ok', missingTerms, rewritten }
    }

    return {
      protectedText,
      restore,
      async restoreWithOneRewrite(draft, rewrite) {
        const first = check(draft, false)
        if (first.status === 'ok') return first
        // 由调用方适配器计量并重写当前段落；再次检查全部标准词，而非只检查第一次漏掉的词。
        return check(await rewrite(first.text, first.missingTerms), true)
      },
    }
  }

  /** B7-04 写入翻译记忆（同租户同语言对同原句唯一存储） */
  const saveTranslationMemory: CatalogFactsService['saveTranslationMemory'] = (
    tenantId: string,
    sourceLocale: string,
    targetLocale: string,
    sourceText: string,
    translatedText: string,
  ) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const srcLoc = requireNonEmptyString(sourceLocale, 'sourceLocale')
    const tgtLoc = requireNonEmptyString(targetLocale, 'targetLocale')
    const srcText = requireMemorySegment(sourceText, 'sourceText')
    const tgtText = requireMemorySegment(translatedText, 'translatedText')

    if (srcLoc === tgtLoc) {
      throw new AppError('invalid_input', 'sourceLocale and targetLocale must be different')
    }

    const bucket = getOrCreateTenantBucket(store, normalizedTenant)
    bucket.translationMemory.set(translationMemoryKey(srcLoc, tgtLoc, srcText), tgtText)
  }

  /** B7-04 精确命中同租户同语言对翻译记忆 */
  const lookupTranslationMemory: CatalogFactsService['lookupTranslationMemory'] = (
    tenantId: string,
    sourceLocale: string,
    targetLocale: string,
    sourceText: string,
  ) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const srcLoc = requireNonEmptyString(sourceLocale, 'sourceLocale')
    const tgtLoc = requireNonEmptyString(targetLocale, 'targetLocale')
    const srcText = requireMemorySegment(sourceText, 'sourceText')

    const bucket = getOrCreateTenantBucket(store, normalizedTenant)
    return bucket.translationMemory.get(translationMemoryKey(srcLoc, tgtLoc, srcText)) ?? null
  }

  return {
    upsertGlossaryTerm,
    applyGlossaryLocks,
    lookupTranslationMemory,
    saveTranslationMemory,
  }
}
