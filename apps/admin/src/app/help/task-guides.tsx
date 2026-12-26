// A7-01: built-in task guides with screenshots of our own pages (example data). Articles published from Ops are listed below them.
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import type messages from './messages.zh-CN.json'

export function TaskGuides({ locale, copy }: { readonly locale: 'zh-CN' | 'en'; readonly copy: typeof messages.taskGuides }) {
  const shot = locale === 'en' ? 'en' : 'zh'
  return (
    <section aria-labelledby="task-guides-heading" data-task-guides="" className="min-w-0 space-y-3">
      <h2 id="task-guides-heading" className="type-h2 text-ink">
        {copy.title}
      </h2>
      <p className="type-caption text-ink-muted">{copy.intro}</p>
      {copy.guides.map((guide) => (
        <details key={guide.key} data-guide={guide.key} className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface px-4">
          <summary className="type-body-strong flex min-h-11 cursor-pointer items-center text-ink">{guide.title}</summary>
          <div className="space-y-3 pb-4">
            <ol className="type-body list-decimal space-y-1.5 pl-5 text-ink [overflow-wrap:anywhere]">
              {guide.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            {/* biome-ignore lint/performance/noImgElement: small static screenshot with fixed dimensions */}
            <img
              src={`/help-images/${guide.key}-${shot}.jpg`}
              alt={guide.alt}
              width={1100}
              height={760}
              loading="lazy"
              className="h-auto max-w-full rounded-[var(--radius-control)] border border-line"
            />
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href={guide.href}>{copy.open}</Link>
            </Button>
          </div>
        </details>
      ))}
    </section>
  )
}
