// The last small faults of the batch 29 walk: a refusal names specs in words, and every event of a payment request has words.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import en from '@/app/quotes/payments/[requestId]/messages.en.json'
import zh from '@/app/quotes/payments/[requestId]/messages.zh-CN.json'
import { unconfirmedSpecsText } from '@/lib/product-listing-refusal'
import { namesOfSpecs } from '@/server/spec-names'

describe('words instead of codes', () => {
  it('names an unconfirmed spec in the language of the screen', async () => {
    const refusal = () => Response.json({ reason: 'specs_unconfirmed', specs: ['moq', 'own_key'], specNames: namesOfSpecs(['moq', 'own_key']) })
    const zhText = await unconfirmedSpecsText(refusal(), 'zh-CN')
    expect(zhText).toContain('起订量')
    expect(zhText).not.toContain('moq')
    expect(await unconfirmedSpecsText(refusal(), 'en')).toContain('Minimum Order Quantity (MOQ), own key')
  })

  it('has words for every event written about a payment request', () => {
    const source = readFileSync(path.resolve(__dirname, '../src/server/payment-request-detail-api.ts'), 'utf8')
    const actions = [...source.matchAll(/appendAuditLog\([^;]*?'PAYMENT_REQUEST'/g)].flatMap((m) =>
      [...m[0].matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((a) => a[1] as string),
    )
    expect(actions).toContain('bank_slip.review')
    for (const action of actions) {
      expect(Object.keys(en.events.types), action).toContain(action)
      expect(Object.keys(zh.events.types), action).toContain(action)
    }
  })
})
