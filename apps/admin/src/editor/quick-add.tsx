'use client'
// The strip of popular sections above the library. It adds with the library's own logic.
import { Plus } from 'lucide-react'
import en from '@/app/editor/window-messages/en.json'
import zhCN from '@/app/editor/window-messages/zh-CN.json'
import type { EditorLocale } from './fields.tsx'
import { HorizontalCardCarousel } from './oss-primitives.tsx'
import { sectionName } from './section-catalog.ts'

const POPULAR = ['Grid', 'Hero', 'FeatureStrip', 'ProductGrid', 'RichText', 'Faq']

export function QuickAdd({ uiLocale, has, add }: { uiLocale: EditorLocale; has: (type: string) => boolean; add: (type: string) => void }) {
  const copy = uiLocale === 'en' ? en : zhCN
  return (
    <div data-quick-add-carousel="">
      <HorizontalCardCarousel
        label={copy.quickAdd}
        prevLabel={copy.quickPrev}
        nextLabel={copy.quickNext}
        itemClassName="basis-40"
        items={POPULAR.filter(has).map((type) => ({
          id: type,
          content: (
            <button
              type="button"
              data-quick-add={type}
              onClick={() => add(type)}
              className="ui-interactive flex h-full min-h-11 w-full items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-left text-xs font-medium text-ink hover:border-brand hover:bg-surface-hover focus-visible:-outline-offset-2! focus-visible:shadow-none!"
            >
              <Plus aria-hidden="true" size={14} />
              <span className="min-w-0 break-words leading-tight">{sectionName(type, uiLocale)}</span>
            </button>
          ),
        }))}
      />
    </div>
  )
}
