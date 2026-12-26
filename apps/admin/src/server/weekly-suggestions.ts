// G4-03: 后台页面读建议。规则在 weekly-suggestion-rules.ts（周一邮件用同一套）。
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import { type WeeklySuggestion, weeklySuggestionsIn } from './weekly-suggestion-rules.ts'

export { MAX_SUGGESTIONS, SUGGESTION_KEYS, type SuggestionKey, type WeeklySuggestion } from './weekly-suggestion-rules.ts'

export async function readWeeklySuggestions(session: AdminSession): Promise<WeeklySuggestion[]> {
  const db = await getDb()
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
    weeklySuggestionsIn(tx, session.tenantId, new Date()),
  )
}
