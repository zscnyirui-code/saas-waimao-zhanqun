// Reference MOQ and lead time are kept as company facts: saved as drafts, confirmed by a person in the fact ledger.
export interface StoredTerm {
  readonly n: number
  readonly unit: string
  readonly draft: boolean
}

export interface StoredTerms {
  readonly moq?: StoredTerm
  readonly lead_time_days?: StoredTerm
}

interface FactItem {
  readonly attributeKey: string
  readonly valueDisplay: string
  readonly status: string
}

/** The newest draft or confirmed value of each, or null when the facts could not be read. */
export async function fetchStoredTerms(): Promise<StoredTerms | null> {
  const res = await fetch('/api/merchant/facts?subjectType=COMPANY', { method: 'GET', mode: 'same-origin', cache: 'no-store' }).catch(() => null)
  if (!res?.ok) return null
  const body = (await res.json().catch(() => null)) as { items?: readonly FactItem[] } | null
  if (!Array.isArray(body?.items)) return null
  const find = (key: string): StoredTerm | undefined => {
    // The list is newest first.
    const item = (body.items as readonly FactItem[]).find((x) => x.attributeKey === key && (x.status === 'DRAFT' || x.status === 'CONFIRMED'))
    const match = item && /^(\d+) (\S+)$/.exec(item.valueDisplay)
    return item && match ? { n: Number(match[1]), unit: String(match[2]), draft: item.status === 'DRAFT' } : undefined
  }
  return { moq: find('moq'), lead_time_days: find('lead_time_days') }
}

/** Adds a draft fact for each entered value that differs from the stored one. An empty field removes nothing: it is reported as kept. */
export async function saveTermFacts(
  terms: readonly { readonly key: keyof StoredTerms; readonly n: number | null; readonly unit: string }[],
): Promise<{ ok: true; hasDraft: boolean; kept: readonly (keyof StoredTerms)[] } | { ok: false; status: number }> {
  const stored = await fetchStoredTerms()
  if (!stored) return { ok: false, status: 503 }
  let hasDraft = false
  const kept: (keyof StoredTerms)[] = []
  for (const { key, n, unit } of terms) {
    const current = stored[key]
    if (n === null) {
      if (current) kept.push(key)
      continue
    }
    if (current && current.n === n && current.unit === unit) {
      hasDraft ||= current.draft
      continue
    }
    const res = await fetch('/api/merchant/facts', {
      method: 'POST',
      mode: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subjectType: 'COMPANY', subjectId: null, attributeKey: key, value: { t: 'number', n, unit } }),
    }).catch(() => null)
    if (!res?.ok) return { ok: false, status: res?.status ?? 503 }
    hasDraft = true
  }
  return { ok: true, hasDraft, kept }
}
