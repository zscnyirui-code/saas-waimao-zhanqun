// What the program takes out of model-written text, or warns about (second security review).
import { describe, expect, it } from 'vitest'
import { isInternalCostKey, namesClaimScheme } from '@/lib/fact-evidence-rule'
import { hasPendingMark, protect, screenText, translationProblems, translationWarnings } from '@/server/ai-claim-filter'

const rules = { values: [], names: ['FL-200'], foreign: [] }
const kept = (text: string, over: Partial<Parameters<typeof screenText>[1]> = {}) => screenText(text, { ...rules, ...over }).text

describe('number words', () => {
  it.each([
    'The lamp runs for fifty thousand hours.',
    'It lasts five years.',
    'A carton holds twelve units.',
    'It is bright for a lifetime.',
    '灯具可用五万小时。',
    '每箱十二件。',
    '亮度提高三倍。',
  ])('takes out %s', (sentence) => expect(kept(sentence)).toBe(''))

  it.each([
    'FL-200 is one of our lamps.',
    'Each one is checked by hand.',
    'We look at one thing first.',
    '这是一款灯具。',
    '请看一下附件。',
    '第一次合作请联系我们。',
  ])('keeps %s', (sentence) => expect(kept(sentence)).toBe(sentence))
})

describe('other gaps', () => {
  it.each(['We are halal.', 'Our boards are ce marked.', 'The wood is FSC.'])('takes out a scheme name: %s', (s) => expect(kept(s)).toBe(''))

  it.each(['t.me/acme', 'wa.me/4915', 'acme-lamps.app', 'lamps.ai'])('finds %s as a link', (link) => {
    const { texts, kept: tokens } = protect([`Write to ${link} today`], [])
    expect([...tokens.values()]).toContain(link)
    expect(texts[0]).not.toContain(link)
  })

  it.each(['[tbc]', '[待填]', '[T.B.D.]', '（待定）', '【待填】'])('counts %s as an open item', (mark) => expect(hasPendingMark(`Price ${mark}`)).toBe(true))

  it('refuses a range whose ends changed places', () => {
    expect(translationProblems('From {{t1}} to {{t2}}', '从 {{t2}} 到 {{t1}}')).not.toEqual([])
    expect(translationProblems('From {{t1}} to {{t2}}', '从 {{t1}} 到 {{t2}}')).toEqual([])
  })

  it('warns, and only warns, about a negation or a number word that does not carry over', () => {
    for (const [from, to] of [
      ['Do not use outdoors.', '可在户外使用。'],
      ['Suitable outdoors.', '不适合户外使用。'],
      ['Two sizes, two years of work.', '多种尺寸。'],
    ] as const)
      expect(translationWarnings(from, to), from).toBe(true)
    expect(translationProblems('Do not use outdoors.', '可在户外使用。')).toEqual([])
    for (const [from, to] of [
      ['Stainless steel, wireless.', '不锈钢，无线。'],
      ['Very bright.', '非常明亮。'],
      ['Not for outdoor use.', '不适合户外使用。'],
    ] as const)
      expect(translationWarnings(from, to), from).toBe(false)
  })

  it('takes out a fact of another product than the sentence names', () => {
    const values = [{ id: 'f1', topic: 'figure' as const, label: 'beam angle', value: '60 degrees', aliases: ['FL-200'] }]
    const over = { values, names: ['FL-200', 'FL-300'], models: ['FL-200', 'FL-300'] }
    expect(kept('FL-300 has a beam of {{f1}}.', over)).toBe('')
    expect(kept('FL-200 has a beam of {{f1}}.', over)).toBe('FL-200 has a beam of 60 degrees.')
  })
})

describe('which facts stay with the merchant', () => {
  it.each([
    'purchase_cost',
    'x_purchase_cost',
    'cost_price',
    'unit_cost',
    'floor_price',
    'x_supplier_price',
    'supplier_name',
    'x_supplier',
    'profit_margin',
    'x_成本',
    'x_进价',
  ])('hides %s', (key) => expect(isInternalCostKey(key)).toBe(true))
  it.each(['internal_diameter_mm', 'internal_memory', 'purchase_unit', 'freight_cost', 'supplier_warranty', 'safety_margin_mm', 'base_material', 'unit_price'])(
    'keeps %s',
    (key) => expect(isInternalCostKey(key)).toBe(false),
  )
})

describe('smaller forms', () => {
  it.each(['Price: 待定', 'Lead time [待补充]', '交期待定'])('counts %s as an open item', (text) => expect(hasPendingMark(text)).toBe(true))
  it('reads C.E. marked as a mark', () => expect(namesClaimScheme('C.E. marked housing')).toBe(true))
})
