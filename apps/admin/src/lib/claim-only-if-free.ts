// A claim is sent from a list that may be old: with this body the server never takes an inquiry from a colleague, and a
// refusal is put into words that name who has it.
export const CLAIM_ONLY_IF_FREE = { onlyIfFree: true } as const

export interface ClaimRefusal {
  readonly reason: 'assigned_elsewhere' | 'not_claimable'
  readonly message: string
  readonly assigneeId: string | null
  readonly assigneeName: string | null
}

const WORDS = {
  en: {
    named: '{name} has this inquiry. Nothing was changed.',
    unnamed: 'A colleague has this inquiry. Nothing was changed.',
    assigned: 'Assigned',
    notClaimable: 'This inquiry is in spam or under review. Nothing was changed.',
  },
  'zh-CN': {
    named: '这条询盘现在由 {name} 负责，未做任何改动。',
    unnamed: '这条询盘现在由同事负责，未做任何改动。',
    assigned: '已指派',
    notClaimable: '这条询盘在垃圾箱或待复核中，未做任何改动。',
  },
} as const

const words = (locale: string) => WORDS[locale === 'en' ? 'en' : 'zh-CN']

/** What a row says about its holder when no name could be read. */
export const assignedWord = (locale: string): string => words(locale).assigned

/** Null when the refusal is something else, so the page keeps its own message. */
export async function claimRefusal(res: Response, inquiryId: string, locale: string): Promise<ClaimRefusal | null> {
  if (res.status !== 409) return null
  const reason = ((await res.json().catch(() => null)) as { reason?: string } | null)?.reason
  if (reason === 'not_claimable') return { reason, message: words(locale).notClaimable, assigneeId: null, assigneeName: null }
  if (reason !== 'assigned_elsewhere') return null
  const holder = await fetch(`/api/merchant/inquiries/${encodeURIComponent(inquiryId)}`, { mode: 'same-origin', cache: 'no-store' })
    .then((found) => (found.ok ? (found.json() as Promise<{ inquiry?: { assigneeId?: string | null; assigneeName?: string | null } }>) : null))
    .catch(() => null)
  const assigneeName = holder?.inquiry?.assigneeName ?? null
  const message = assigneeName ? words(locale).named.replace('{name}', () => assigneeName) : words(locale).unnamed
  return { reason, message, assigneeId: holder?.inquiry?.assigneeId ?? null, assigneeName }
}
