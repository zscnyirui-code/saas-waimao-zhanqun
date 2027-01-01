// #2296, browser round (K11): a buyer whose quantity is refused learns that a number is needed, not that the text is too long. The page
// script runs on the answer the real parser gives; what the page says about every other field stays as it is.
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { REFUSED_FIELD_JS } from '@platform/renderer'
import { describe, expect, it } from 'vitest'
import { readInquiryFields } from '../src/inquiry-fields.ts'

interface Doc {
  write(html: string): void
  querySelector(sel: string): { getAttribute(name: string): string | null } | null
}
const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as { Window: new () => { readonly document: Doc } }

const LABELS = {
  en: { quantity: 'Estimated quantity', phone: 'Phone', company: 'Company', message: 'Message' },
  'zh-CN': { quantity: '预计数量', phone: '电话', company: '公司', message: '留言' },
} as const
type Lang = keyof typeof LABELS
type Field = keyof (typeof LABELS)['en']

/** What the page tells the buyer when the server refuses this value. */
function told(lang: Lang, field: Field, value: string) {
  let message = ''
  try {
    readInquiryFields({ [field]: value }, 'form')
  } catch (error) {
    message = (error as Error).message
  }
  if (!message) throw new Error(`the parser takes ${field} ${value.slice(0, 20)}`)
  const { document } = new Window()
  const controls = Object.entries(LABELS[lang]).map(([name, label]) => `<label for="i-${name}">${label} *</label><input id="i-${name}" name="${name}">`)
  document.write(`<!doctype html><html lang="${lang}"><body><form>${controls.join('')}</form></body></html>`)
  const text = runInNewContext(`${REFUSED_FIELD_JS};refusedField(document.querySelector("form"),answer)`, {
    document,
    answer: { code: 'invalid_input', message },
  }) as string
  return { text, marked: document.querySelector(`[name="${field}"]`)?.getAttribute('aria-invalid') }
}

describe('K11: a refused quantity', () => {
  it.each(['lots', '-5', '0', '5 to 10', '1'.repeat(40)])('%s: says that a number is needed', (value) => {
    const en = told('en', 'quantity', value)
    expect(en.text).toContain('Estimated quantity')
    expect(en.text).toMatch(/\bnumber\b/i)
    expect(en.text).not.toMatch(/shorten|finite|requestedQuantity/i)
    const zh = told('zh-CN', 'quantity', value)
    expect(zh.text).toContain('预计数量')
    expect(zh.text).toMatch(/数字/)
    expect(zh.text).not.toMatch(/缩短|[A-Za-z]/)
    expect([en.marked, zh.marked]).toEqual(['true', 'true'])
  })

  it.each([
    ['phone', 51, 'Phone', '电话'],
    ['company', 301, 'Company', '公司'],
    ['message', 10_001, 'Message', '留言'],
  ] as const)('%s: the words stay as they are', (field, length, en, zh) => {
    expect(told('en', field, 'x'.repeat(length)).text).toBe(`Please shorten or correct “${en}” and send again.`)
    expect(told('zh-CN', field, 'x'.repeat(length)).text).toBe(`请缩短或修改“${zh}”后重新提交。`)
  })
})
