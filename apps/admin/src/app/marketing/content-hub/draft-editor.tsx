// Change or delete an article draft that is not on the site.
import type { ContentHubArticleItem } from '@/server/r3-marketing-store'

const field = 'mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 text-sm text-ink'
const summaryStyle =
  'ui-interactive flex min-h-11 cursor-pointer items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink'
const submit =
  'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-3.5 text-xs font-medium text-on-brand hover:bg-brand-strong'

function Fields({ action, id }: { readonly action: string; readonly id: string }) {
  return (
    <>
      <input type="hidden" name="action" value={action} />
      <input type="hidden" name="articleId" value={id} />
      <input type="hidden" name="returnTo" value="/marketing/content-hub" />
    </>
  )
}

export function ArticleDraftEditor({ article, isEn }: { readonly article: ContentHubArticleItem; readonly isEn: boolean }) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <details>
        <summary className={summaryStyle}>{isEn ? 'Change the Wording' : '修改文字'}</summary>
        <form method="POST" action="/api/r3/marketing" className="mt-2 space-y-3">
          <Fields action="update_article_draft" id={article.id} />
          <label className="block text-xs font-medium text-ink">
            {isEn ? 'Headline' : '标题'}
            <input name="title" required minLength={3} maxLength={200} defaultValue={article.title} className={field} />
          </label>
          <label className="block text-xs font-medium text-ink">
            {isEn ? 'Executive Summary' : '核心摘要'}
            <textarea name="summary" required minLength={5} maxLength={2000} rows={3} defaultValue={article.summary} className={field} />
          </label>
          <label className="block text-xs font-medium text-ink">
            {isEn ? 'Body Markdown (optional)' : '正文（选填）'}
            <textarea name="bodyMarkdown" rows={6} defaultValue={article.bodyMarkdown} className={field} />
          </label>
          <p className="text-xs text-ink-muted">
            {isEn
              ? 'The new text is checked again when you publish. A page already made from the old text, with its translation and editor changes, is removed.'
              : '新的文字会在发布时重新核验。按旧文字生成的页面（含译文和编辑器里的改动）会一并删除。'}
          </p>
          <button type="submit" className={submit}>
            {isEn ? 'Save Changes' : '保存修改'}
          </button>
        </form>
      </details>
      <form method="POST" action="/api/r3/marketing">
        <Fields action="delete_article_draft" id={article.id} />
        <details>
          <summary className={summaryStyle}>{isEn ? 'Delete Draft' : '删除草稿'}</summary>
          <p className="my-2 text-xs text-ink-muted">{isEn ? 'This removes the draft and its unpublished page.' : '将删除这篇草稿及其尚未发布的页面。'}</p>
          <button type="submit" className={submit}>
            {isEn ? 'Delete This Draft' : '确认删除草稿'}
          </button>
        </details>
      </form>
    </div>
  )
}
