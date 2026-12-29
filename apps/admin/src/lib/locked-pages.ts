// A save of the company names leaves a page somebody else is editing as it is, and says so.

/** saveAgainHelps: saving once more, with no further change, brings this page up to date after it is free again */
export type LockedPage = { readonly route: string; readonly holder: string; readonly saveAgainHelps: boolean }

export function readLockedPages(value: unknown): LockedPage[] {
  if (!Array.isArray(value)) return []
  return value.filter((p): p is LockedPage => typeof p?.route === 'string' && typeof p.holder === 'string')
}

export function lockedPagesText(pages: readonly LockedPage[], locale: string): string {
  const zh = locale.startsWith('zh')
  return pages
    .map(({ route, holder, saveAgainHelps }) => {
      if (zh) {
        const page = route === '/' ? '首页' : `页面 ${route} `
        return `${holder} 正在编辑${page}，所以该页标题仍是旧名称；请在该页修改${saveAgainHelps ? '，或稍后在这里再保存一次' : ''}。`
      }
      const page = route === '/' ? 'The home page' : `The page ${route}`
      return `${page} is being edited by ${holder}, so its heading still shows the old name; change it there${saveAgainHelps ? ' or save here again later' : ''}.`
    })
    .join(zh ? '' : ' ')
}
