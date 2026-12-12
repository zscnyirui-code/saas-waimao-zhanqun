/** Per-request accounting for generated candidates. Rejected work never calls its producer. */
export function createPdfCandidateBudget(limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('invalid candidate budget')
  let remaining = limit
  return {
    get remaining(): number {
      return remaining
    },
    build<T>(length: number, make: () => T): { ok: true; value: T } | { ok: false } {
      if (!Number.isSafeInteger(length) || length < 0 || length > remaining) return { ok: false }
      remaining -= length
      return { ok: true, value: make() }
    },
  }
}
