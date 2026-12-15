import { z } from 'zod'

export const TEMPLATE_PURPOSES = ['FIRST_REPLY', 'QUOTE_FOLLOW_UP', 'SAMPLE_CONFIRMATION', 'PAYMENT_REMINDER', 'OTHER'] as const

export type TemplatePurpose = (typeof TEMPLATE_PURPOSES)[number]

export interface RawReplyTemplateItem {
  readonly id: string
  readonly name: string
  readonly purpose: TemplatePurpose
  readonly language: string
}

export interface ReplyTemplateRecord extends RawReplyTemplateItem {
  readonly ordinal: number
  readonly catalogCode: string
}

export interface ParsedTemplatePage {
  readonly items: readonly RawReplyTemplateItem[]
  readonly nextCursor: string | null
}

export interface TemplateFilterCriteria {
  readonly purpose: 'ALL' | TemplatePurpose
  readonly language: string
  readonly keyword: string
}

export interface TemplateLanguageBucket {
  readonly language: string
  readonly count: number
}

export interface TemplateInventoryStats {
  readonly totalLoaded: number
  readonly byPurpose: Readonly<Record<TemplatePurpose, number>>
  readonly byLanguage: readonly TemplateLanguageBucket[]
}

const FULL_PAGE_SIZE = 50
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

const templateItemSchema = z.object({
  id: z.guid(),
  name: z.string().refine((value) => {
    const codePoints = Array.from(value.replace(/^ +| +$/g, ''))
    return codePoints.length > 0 && codePoints.length <= 100
  }),
  purpose: z.enum(TEMPLATE_PURPOSES),
  language: z.string().regex(LANGUAGE_TAG_RE),
})

const templateBatchSchema = z.object({
  items: z.array(templateItemSchema).max(FULL_PAGE_SIZE),
  nextCursor: z.guid().nullable(),
})

export function stripRawUuids(input: string): string {
  return input.replace(RAW_UUID_GLOBAL_RE, '[redacted-id]')
}

export function formatCatalogCode(ordinal: number): string {
  return `#${String(Math.max(1, ordinal)).padStart(2, '0')}`
}

export function parseReplyTemplateBatch(payload: unknown, afterCursor: string | null): ParsedTemplatePage | null {
  const parsed = templateBatchSchema.safeParse(payload)
  if (!parsed.success) return null

  const { items, nextCursor } = parsed.data
  if (nextCursor !== null && (items.length !== FULL_PAGE_SIZE || nextCursor.toLowerCase() !== items.at(-1)?.id.toLowerCase())) {
    return null
  }

  let previousId = afterCursor?.toLowerCase() ?? ''
  const projected: RawReplyTemplateItem[] = []

  for (const item of items) {
    const normalizedId = item.id.toLowerCase()
    if (normalizedId <= previousId) {
      return null
    }
    previousId = normalizedId
    projected.push({
      id: item.id,
      name: item.name,
      purpose: item.purpose,
      language: item.language,
    })
  }

  return {
    items: projected,
    nextCursor,
  }
}

export function toCatalogRecords(rawItems: readonly RawReplyTemplateItem[]): ReplyTemplateRecord[] {
  return rawItems.map((item, index) => {
    const ordinal = index + 1
    return {
      id: item.id,
      name: item.name,
      purpose: item.purpose,
      language: item.language,
      ordinal,
      catalogCode: formatCatalogCode(ordinal),
    }
  })
}

export function filterReplyTemplates(records: readonly ReplyTemplateRecord[], criteria: TemplateFilterCriteria): ReplyTemplateRecord[] {
  const normalizedKeyword = criteria.keyword.trim().toLowerCase()
  const activeLanguage = criteria.language.trim()

  return records.filter((record) => {
    if (criteria.purpose !== 'ALL' && record.purpose !== criteria.purpose) {
      return false
    }
    if (activeLanguage !== '' && activeLanguage !== 'ALL' && record.language !== activeLanguage) {
      return false
    }
    if (normalizedKeyword !== '' && !record.name.toLowerCase().includes(normalizedKeyword)) {
      return false
    }
    return true
  })
}

export function summarizeTemplateInventory(records: readonly ReplyTemplateRecord[]): TemplateInventoryStats {
  const byPurposeCounts: Record<TemplatePurpose, number> = {
    FIRST_REPLY: 0,
    QUOTE_FOLLOW_UP: 0,
    SAMPLE_CONFIRMATION: 0,
    PAYMENT_REMINDER: 0,
    OTHER: 0,
  }
  const languageMap = new Map<string, number>()

  for (const record of records) {
    byPurposeCounts[record.purpose] += 1
    languageMap.set(record.language, (languageMap.get(record.language) ?? 0) + 1)
  }

  const byLanguage = Array.from(languageMap.entries())
    .map(([language, count]) => ({ language, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.language.localeCompare(b.language)))

  return {
    totalLoaded: records.length,
    byPurpose: byPurposeCounts,
    byLanguage,
  }
}

export function resolvePurposeBadgeTone(purpose: TemplatePurpose): string {
  switch (purpose) {
    case 'FIRST_REPLY':
      return 'bg-brand-soft text-brand'
    case 'QUOTE_FOLLOW_UP':
      return 'bg-info-soft text-info'
    case 'SAMPLE_CONFIRMATION':
      return 'bg-ok-soft text-ok'
    case 'PAYMENT_REMINDER':
      return 'bg-warn-soft text-warn'
    case 'OTHER':
      return 'bg-surface-muted text-ink-muted'
  }
}
