// A member's role can be lowered while their page is open: the server then answers 403, and the page says why.
const WORDS = {
  en: 'Your role or rights have changed, so this was not done. Reload the page to see what you can do now.',
  'zh-CN': '您的角色或权限已变更，此操作未执行。请刷新页面，查看您现在可以做什么。',
} as const

export const rightsChangedWords = (locale: string): string => WORDS[locale === 'en' ? 'en' : 'zh-CN']

/** Null unless the refusal is about rights; "claim it first" keeps its own message. */
export async function rightsRefusal(res: Response, locale: string): Promise<string | null> {
  if (res.status !== 403) return null
  const reason = (
    (await res
      .clone()
      .json()
      .catch(() => null)) as { reason?: string } | null
  )?.reason
  return reason === 'claim_first' ? null : rightsChangedWords(locale)
}
