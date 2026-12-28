// The free reply template does not ask for what the buyer already wrote, nor call a confirmed term undecided.
import { describe, expect, it } from 'vitest'
import { composeBuyerBody } from '@/server/inquiry-bilingual-draft'

const fact = (attributeKey: string) => ({ attributeKey, owner: null, buyerFormatted: '500', merchantFormatted: '500', names: null }) as never
const body = (message: string, facts: string[] = [], buyerLocale = 'en', tone = 'PROFESSIONAL') =>
  composeBuyerBody({
    buyerLocale,
    tone,
    buyerName: 'Kari',
    sellerName: 'Northgate',
    quantities: [],
    focusSnippet: '',
    message,
    facts: facts.map(fact),
  } as never)

describe('free reply template', () => {
  it('asks for Incoterms and port only when the buyer did not give them', () => {
    expect(body('Please quote 500 panels')).toContain('preferred Incoterms and destination port')
    const given = body('Please quote 500 panels CIF Oslo')
    expect(given).not.toMatch(/Incoterm|destination port/)
    expect(given).toContain('[TBD]')
    const termOnly = body('Please quote on CIF terms')
    expect(termOnly).not.toContain('Incoterms')
    expect(termOnly).toContain('destination port')
    expect(body('请报价 CIF Oslo', [], 'zh-CN')).not.toContain('目的港')
    expect(body('Angebot bitte FOB Hamburg', [], 'de')).not.toContain('Zielhafen')
  })

  it.each(['en', 'zh-CN', 'es', 'de', 'fr', 'ar'])('does not put a confirmed MOQ or lead time among the open terms (%s)', (locale) => {
    const open = (text: string) => text.split('\n').find((line) => line.includes('[TBD]')) ?? ''
    const moq = /MOQ|起订量|Mindestbestellmenge|الحد الأدنى/
    const lead = /lead time|交期|Lieferzeit|fabrication|producción|التسليم/
    const nothing = open(body('Please quote', [], locale))
    expect(nothing).toMatch(moq)
    const both = open(body('Please quote', ['moq', 'lead_time_days'], locale))
    expect(both).toContain('[TBD]')
    expect(both).not.toMatch(moq)
    expect(both).not.toMatch(lead)
    for (const tone of ['SHORT', 'FOLLOW_UP']) expect(open(body('Please quote', ['lead_time_days'], locale, tone))).not.toMatch(lead)
  })
})
