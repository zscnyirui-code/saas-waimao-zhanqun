// A buyer page speaks one language: no Chinese label followed by its English.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Chinese buyer wording', () => {
  it.each(['buyer-pages-templates.ts', 'buyer-quote-ac-checkout.ts', 'buyer-dsar-imprint.ts'])('%s has no English twin', (file) => {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    expect(source.match(/[\u4e00-\u9fff](?: · |（)(?:Paid|Pending|Expired|Stop Transfer|Imprint|Submit RFQ)/g)).toBeNull()
  })
})
