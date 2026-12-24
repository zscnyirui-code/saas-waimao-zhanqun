import Link from 'next/link'
import type { WeeklyTodo, WeeklyTodoKey } from '@/server/weekly-todos'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

const HREFS: Record<WeeklyTodoKey, string> = {
  unanswered: '/inquiries',
  facts: '/facts',
  certificates: '/facts',
  domains: '/site/domains',
  balance: '/wallet',
}

// G4-02: 本周待办。数为 0 的项目不列；全部为 0 时明说没有待办。
export function WeeklyTodosSection({ locale, todos }: { locale: string; todos: readonly WeeklyTodo[] }) {
  const copy = (locale === 'en' ? en : zhCN).todos
  const open = todos.filter((todo) => todo.count > 0)
  return (
    <section
      aria-labelledby="weekly-todos-heading"
      data-weekly-todos
      className="mt-5 max-w-6xl rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <h2 id="weekly-todos-heading" className="text-base font-medium">
        {copy.title}
      </h2>
      {open.length === 0 ? (
        <p className="mt-2 text-sm text-ink-muted">{copy.none}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {open.map((todo) => (
            <li key={todo.key} data-weekly-todo={todo.key}>
              <Link href={HREFS[todo.key]} className="ui-interactive flex min-h-11 items-center justify-between gap-3 text-sm hover:text-brand">
                <span>{copy.items[todo.key]}</span>
                <span className="tabular-nums">{todo.count}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
