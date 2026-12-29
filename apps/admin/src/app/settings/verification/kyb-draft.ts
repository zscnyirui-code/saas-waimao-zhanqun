// What a half-filled business verification keeps in this browser until it is filed. Company fields may wait a day or
// two for a bank top-up (localStorage, 14 days); anything about a person stays in this tab only (sessionStorage).
// The licence file and the declaration are never kept.
import type { SubmissionFormValues } from './verification-model'

const PREFIX = 'kyb-filing:'
export const KYB_DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000
const COMPANY_FIELDS = ['legalName', 'registrationNumber', 'countryRegion', 'registeredAddress'] as const
const PERSONAL_FIELDS = ['legalRepresentative', 'uboRows', 'supplementRemark'] as const

const pick = (values: Partial<SubmissionFormValues>, keys: readonly (keyof SubmissionFormValues)[]) =>
  Object.fromEntries(keys.filter((k) => values[k] !== undefined).map((k) => [k, values[k]])) as Partial<SubmissionFormValues>

/** Storage can be missing or refused; the entries then stay on the page only */
function quietly(run: () => void) {
  try {
    run()
  } catch {}
}

export const kybDraftKey = (workspaceRef: string, accountRef: string) => `${PREFIX}${workspaceRef}:${accountRef}`

export function saveKybDraft(key: string, values: SubmissionFormValues) {
  quietly(() => window.localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), company: pick(values, COMPANY_FIELDS) })))
  quietly(() => window.sessionStorage.setItem(key, JSON.stringify(pick(values, PERSONAL_FIELDS))))
}

export function loadKybDraft(key: string): Partial<SubmissionFormValues> {
  pruneKybDrafts()
  let company: Partial<SubmissionFormValues> = {}
  let personal: Partial<SubmissionFormValues> = {}
  quietly(() => {
    company = pick(JSON.parse(window.localStorage.getItem(key) ?? 'null')?.company ?? {}, COMPANY_FIELDS)
  })
  quietly(() => {
    personal = pick(JSON.parse(window.sessionStorage.getItem(key) ?? 'null') ?? {}, PERSONAL_FIELDS)
  })
  return { ...company, ...personal }
}

export function clearKybDraft(key: string) {
  quietly(() => window.localStorage.removeItem(key))
  quietly(() => window.sessionStorage.removeItem(key))
}

const draftKeys = (storage: Storage) => Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? '').filter((k) => k.startsWith(PREFIX))

/** Sign-out: every draft, whoever typed it */
export function clearAllKybDrafts() {
  quietly(() => {
    for (const key of draftKeys(window.localStorage)) window.localStorage.removeItem(key)
  })
  quietly(() => {
    for (const key of draftKeys(window.sessionStorage)) window.sessionStorage.removeItem(key)
  })
}

/** Removes company parts older than 14 days, and anything that cannot say how old it is */
export function pruneKybDrafts(now = Date.now()) {
  quietly(() => {
    for (const key of draftKeys(window.localStorage)) {
      let savedAt = 0
      quietly(() => {
        savedAt = Number(JSON.parse(window.localStorage.getItem(key) ?? 'null')?.savedAt) || 0
      })
      if (now - savedAt >= KYB_DRAFT_TTL_MS) window.localStorage.removeItem(key)
    }
  })
}

/** The next free row number, so an added owner never takes the id of a restored one */
export const nextRowSeq = (rows: readonly { readonly id: string }[]) => Math.max(1, ...rows.map((r) => Number(/\d+$/.exec(r.id)?.[0] ?? 0))) + 1
