// C4-05: numbers inside the workspace's own product names are free. A workspace with 10,000 products must not wait for
// that check: it runs inside the request, on the server's only thread.
import { expect, it } from 'vitest'
import { unsupported } from '@/editor/ai-values'

const page = (texts: readonly string[]) => ({
  root: { props: {} },
  content: texts.map((headline, i) => ({ type: 'Hero', props: { id: `block-${i}`, headline } })),
})
const names = Array.from({ length: 10_000 }, (_, i) => `LED Panel AB-${i}W`)
const old = Array.from({ length: 150 }, (_, i) => `Good lamps for hotels, offices and shops, text number ${i}`)

it('150 texts and 10,000 product names are checked in under half a second, with the right answer', () => {
  // Every tenth text names a product, one text has a number of its own, one has a name the workspace does not own
  const texts = old.map((t, i) => (i % 10 === 0 ? `${t} with the led panel ab-${i * 60}w` : t))
  texts[3] = `${texts[3]} with 777 kg`
  texts[5] = `${texts[5]} and LED Panel AB-10001W`
  const [before, after] = [page(old), page(texts)]
  let best = Number.POSITIVE_INFINITY
  for (let run = 0; run < 3; run++) {
    const started = performance.now()
    const found = unsupported(before, after, [], names)
    best = Math.min(best, performance.now() - started)
    expect(found).toHaveLength(2)
    expect(found.join(' ')).toMatch(/777[\s\S]*10001/)
  }
  expect(best).toBeLessThan(500)
}, 170_000)

it('the longest name wins, and a name is only free as a whole', () => {
  const own = ['Lamp 5', 'Lamp 50W (IP65)', 'Lamp 50W']
  const check = (text: string) => unsupported(page(['Lamps']), page([text]), [], own)
  expect(check('Our Lamp 50W (IP65) and Lamp 5')).toEqual([])
  expect(check('Our Lamp 50W')).toEqual([])
  expect(check('Our Lamp 500W').join()).toContain('500')
})
