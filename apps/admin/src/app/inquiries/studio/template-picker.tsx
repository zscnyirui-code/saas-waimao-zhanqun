'use client'

// D3-07: put a stored template into the reply being edited. Nothing is read until asked for; nothing is sent here.
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { fillTemplate } from '../templates/variables'

interface Item {
  readonly id: string
  readonly name: string
  readonly language: string
}

const copy = {
  en: {
    open: 'Insert a template',
    label: 'Template',
    insert: 'Insert into reply',
    empty: 'No templates yet.',
    manage: 'Manage templates',
    failed: 'Templates could not be read. Please retry.',
    unfilled: 'This inquiry has no value for a variable. Replace the {{…}} text before sending.',
  },
  'zh-CN': {
    open: '套用模板',
    label: '模板',
    insert: '填入回复',
    empty: '还没有模板。',
    manage: '管理模板',
    failed: '模板读取失败，请重试。',
    unfilled: '这条询盘缺少某个变量的内容，发送前请改掉 {{…}}。',
  },
}

/** The template goes in where the cursor was, or after what is there; typed text is never replaced. */
export function placeTemplate(current: string, added: string, caret: number | null): string {
  if (!current.trim()) return added
  if (caret === null) return `${current.trimEnd()}\n\n${added}`
  return [current.slice(0, caret).trimEnd(), added, current.slice(caret).trimStart()].filter(Boolean).join('\n\n')
}

interface Props {
  readonly locale: 'en' | 'zh-CN'
  readonly buyerName: string | null
  readonly buyerCompany: string | null
  readonly onInsert: (subject: string | null, body: string) => void
}

export function TemplatePicker({ locale, buyerName, buyerCompany, onInsert }: Props) {
  const t = copy[locale]
  const [items, setItems] = useState<readonly Item[] | null>(null)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  async function run(work: () => Promise<void>) {
    setBusy(true)
    setNotice(null)
    try {
      await work()
    } catch {
      setNotice(t.failed)
    } finally {
      setBusy(false)
    }
  }

  async function read<T>(url: string): Promise<T> {
    const response = await fetch(url, { cache: 'no-store' })
    if (!response.ok) throw new Error('read failed')
    return (await response.json()) as T
  }

  const open = () =>
    run(async () => {
      const all: Item[] = []
      let after: string | null = null
      do {
        const page: { items: Item[]; nextCursor: string | null } = await read(`/api/replies/templates${after ? `?after=${after}` : ''}`)
        all.push(...page.items)
        after = page.nextCursor
      } while (after)
      all.sort((a, b) => a.name.localeCompare(b.name))
      setItems(all)
      setSelected(all[0]?.id ?? '')
    })

  const insert = () =>
    run(async () => {
      const template = await read<{ subject: string | null; body: string }>(`/api/replies/templates/${selected}`)
      const values = { buyer_name: buyerName, buyer_company: buyerCompany }
      const subject = template.subject ? fillTemplate(template.subject, values) : null
      const body = fillTemplate(template.body, values)
      onInsert(subject, body)
      if (/\{\{.*?\}\}/.test(`${subject ?? ''}${body}`)) setNotice(t.unfilled)
    })

  return (
    <div data-template-picker="true" className="space-y-2">
      {items === null ? (
        <Button type="button" variant="outline" data-template-picker-action="open" disabled={busy} onClick={() => void open()} className="min-h-11">
          {t.open}
        </Button>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          {items.length ? (
            <>
              <label className="min-w-0 flex-1 space-y-1 type-caption font-medium text-ink">
                <span>{t.label}</span>
                <select
                  value={selected}
                  onChange={(e) => setSelected(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                >
                  {items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.language})
                    </option>
                  ))}
                </select>
              </label>
              <Button type="button" variant="outline" data-template-picker-action="insert" disabled={busy} onClick={() => void insert()} className="min-h-11">
                {t.insert}
              </Button>
            </>
          ) : (
            <p className="type-caption text-ink-muted">{t.empty}</p>
          )}
          <a href="/inquiries/templates" className="inline-flex min-h-11 items-center text-sm text-brand hover:underline">
            {t.manage}
          </a>
        </div>
      )}
      {notice ? (
        <p role="status" className="type-caption text-warn">
          {notice}
        </p>
      ) : null}
    </div>
  )
}
