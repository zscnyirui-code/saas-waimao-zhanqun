import { type GuideInline, parseGuideMarkdown } from '@platform/core/guide-markdown'
import type { ReactNode } from 'react'

// Pages of the website itself; every other same-site path in an article is a page of the dashboard
const WEBSITE_PATH = /^\/(?:help|pricing|legal|status|templates|cases|features|join|rates)?(?:[/?#]|$)/
const LINK = 'font-medium text-brand underline underline-offset-4'

function inline(nodes: readonly GuideInline[], adminUrl: string): ReactNode {
  return nodes.map((node, index) => {
    const key = `${index}-${node.type}`
    if (node.type === 'text') return node.text
    if (node.type === 'strong') return <strong key={key}>{inline(node.children, adminUrl)}</strong>
    const href = node.href.startsWith('/') && !WEBSITE_PATH.test(node.href) ? `${adminUrl.replace(/\/$/, '')}${node.href}` : node.href
    return (
      <a key={key} href={href} className={LINK} {...(node.href.startsWith('http') ? { rel: 'noreferrer' } : {})}>
        {inline(node.children, adminUrl)}
      </a>
    )
  })
}

/** A published article as elements; the screenshots it embeds are the dashboard's own files. */
export function GuideMarkdown({ source, adminUrl }: { readonly source: string; readonly adminUrl: string }) {
  return parseGuideMarkdown(source).map((block, index) => {
    const key = `${index}-${block.type}`
    if (block.type === 'heading') {
      const Tag = block.level <= 2 ? 'h2' : 'h3'
      return (
        <Tag key={key} className={block.level <= 2 ? 'pt-2 text-lg font-bold' : 'pt-1 text-base font-bold'}>
          {inline(block.children, adminUrl)}
        </Tag>
      )
    }
    if (block.type === 'list') {
      const Tag = block.ordered ? 'ol' : 'ul'
      return (
        <Tag key={key} className={`space-y-1 pl-6 ${block.ordered ? 'list-decimal' : 'list-disc'}`}>
          {block.items.map((item, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a parsed article never reorders
            <li key={at}>{inline(item, adminUrl)}</li>
          ))}
        </Tag>
      )
    }
    if (block.type === 'image') {
      if (!block.src) return block.alt ? <p key={key}>{block.alt}</p> : null
      const src = block.src.startsWith('/help-images/') ? `${adminUrl.replace(/\/$/, '')}${block.src}` : block.src
      // biome-ignore lint/performance/noImgElement: screenshots are plain files with unknown dimensions
      return <img key={key} src={src} alt={block.alt} loading="lazy" className="h-auto max-w-full rounded-[var(--radius-control)] border border-line" />
    }
    return <p key={key}>{inline(block.children, adminUrl)}</p>
  })
}
