import { expect, it } from 'vitest'
import { createPdfCandidateBudget } from '../internal/pdf-candidate-budget.ts'

it('shares one budget across ordinary units and reserves each unit before its producer starts', () => {
  const budget = createPdfCandidateBudget(5)
  const observed: number[] = []
  const build = (n: number, label: string) => budget.build(n, () => {
    observed.push(budget.remaining)
    return label
  })

  expect(build(2, 'first')).toEqual({ ok: true, value: 'first' })
  expect(build(1, 'second')).toEqual({ ok: true, value: 'second' })
  expect(build(2, 'exact fit')).toEqual({ ok: true, value: 'exact fit' })
  expect(build(1, 'no capacity')).toEqual({ ok: false })
  expect(observed).toEqual([3, 2, 0])
  expect(budget.remaining).toBe(0)
})

it('an oversized reservation calls no producer and leaves headroom for the next ordinary unit', () => {
  const budget = createPdfCandidateBudget(6)
  const calls: string[] = []
  expect(budget.build(4, () => calls.push('first')).ok).toBe(true)
  expect(budget.build(3, () => calls.push('oversized'))).toEqual({ ok: false })
  expect(budget.remaining).toBe(2)
  expect(calls).toEqual(['first'])
  expect(budget.build(2, () => calls.push('fits')).ok).toBe(true)
  expect(calls).toEqual(['first', 'fits'])
  expect(budget.remaining).toBe(0)
})
