'use client'

// /marketing/plans: create, change and stop the workspace's posting plan rules.
import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DatePicker } from '@/components/ui/date-picker'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

// third column: F2-02 default posts per week, shown while the field is blank (the spec gives none for Threads)
const PLATFORMS = [
  ['FACEBOOK', 'Facebook', '3'],
  ['INSTAGRAM', 'Instagram', '3'],
  ['LINKEDIN', 'LinkedIn', '2'],
  ['PINTEREST', 'Pinterest', '5'],
  ['YOUTUBE', 'YouTube', '1–2'],
  ['TIKTOK', 'TikTok', '1–2'],
  ['X', 'X', '3'],
  ['THREADS', 'Threads', undefined],
] as const

const COPY = {
  'zh-CN': {
    heading: '内容计划',
    subtitle: '设定每个平台每周发几条、不谈哪些话题、哪些日期不发帖。',
    notPosting: '还没有已连接的社媒账号：计划会保存，但不会生成或发布任何帖子。',
    statusNone: '还没有计划',
    statusSaved: '计划已保存',
    statusStopped: '计划已停止：每个平台每周 0 条',
    frequency: '每周条数（0–21，留空按默认频率）',
    topics: '不想谈的话题（每行一个）',
    dates: '不发帖的日期',
    addDate: '选择日期添加',
    removeDate: '移除',
    focus: '重点产品（最多 50 个）',
    focusHint: '勾选的产品会随计划保存；目前发帖内容还不会按它来挑选。',
    noProducts: '还没有产品。',
    productsFailed: '产品列表没有加载出来，已选的重点产品保持不变。请刷新页面重试。',
    create: '创建计划',
    save: '保存修改',
    stop: '停止计划',
    saved: '已保存。',
    forbidden: '你的角色不能查看或修改内容计划。请联系工作区所有者。',
    failed: '操作没有完成，请重试。',
    invalid: '请检查填写内容：条数为 0–21 的整数，话题每个不超过 200 字。',
    weekdays: ['一', '二', '三', '四', '五', '六', '日'],
  },
  en: {
    heading: 'Content plan',
    subtitle: 'Set posts per week for each platform, topics to avoid and dates without posts.',
    notPosting: 'No social account is connected: the plan is saved, but no post is generated or published.',
    statusNone: 'No plan yet',
    statusSaved: 'Plan saved',
    statusStopped: 'Plan stopped: 0 posts per week on every platform',
    frequency: 'Posts per week (0–21, blank keeps the default)',
    topics: 'Topics to avoid (one per line)',
    dates: 'Dates without posts',
    addDate: 'Pick a date to add',
    removeDate: 'Remove',
    focus: 'Focus products (up to 50)',
    focusHint: 'Your picks are saved with the plan. Posts are not yet chosen from them.',
    noProducts: 'No products yet.',
    productsFailed: 'The product list did not load, so your focus products stay as they are. Reload the page to try again.',
    create: 'Create plan',
    save: 'Save changes',
    stop: 'Stop plan',
    saved: 'Saved.',
    forbidden: 'Your role cannot view or change the content plan. Ask a workspace owner.',
    failed: 'That did not go through. Try again.',
    invalid: 'Check the values: posts per week is a whole number from 0 to 21, each topic at most 200 characters.',
    weekdays: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
  },
} as const

type Status = 'loading' | 'none' | 'saved' | 'stopped' | 'forbidden' | 'unknown'
type Note = 'saved' | 'failed' | 'invalid' | null
type Product = { id: string; nameZh: string; status: string; enCopy?: { title?: string | null } | null }

/** The English screen uses the product's English name where there is one. */
export const planProductName = (p: Pick<Product, 'nameZh' | 'enCopy'>, locale: EnabledAdminLocale) => (locale === 'en' && p.enCopy?.title?.trim()) || p.nameZh

export function PlanSettings({ locale }: { locale: EnabledAdminLocale }) {
  const t = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [status, setStatus] = useState<Status>('loading')
  const [frequency, setFrequency] = useState<Record<string, string>>({})
  const [topics, setTopics] = useState('')
  const [dates, setDates] = useState<string[]>([])
  const [focus, setFocus] = useState<string[]>([])
  // undefined while loading, null when the list could not be read
  const [products, setProducts] = useState<Product[] | null | undefined>(undefined)
  const [connected, setConnected] = useState<number | null>(null)
  const [note, setNote] = useState<Note>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    const res = await fetch('/api/merchant/content-plan', { cache: 'no-store' }).catch(() => null)
    if (!res?.ok) return setStatus(res?.status === 403 ? 'forbidden' : 'unknown')
    const { setting, connectedAccounts } = await res.json()
    const chosen: string[] = setting?.focusProductIds ?? []
    const list = await fetch('/api/merchant/products', { cache: 'no-store' }).catch(() => null)
    const all: Product[] | null = list?.ok ? (await list.json()).products : null
    // Archived products are offered only while still picked, so they can be unpicked.
    const offered = all?.filter((p) => p.status !== 'ARCHIVED' || chosen.includes(p.id)) ?? null
    setProducts(offered)
    setFocus(chosen.filter((id) => offered?.some((p) => p.id === id)))
    setConnected(connectedAccounts)
    if (!setting) return setStatus('none')
    setFrequency(Object.fromEntries(Object.entries(setting.weeklyFrequency).map(([k, v]) => [k, String(v)])))
    setTopics(setting.avoidTopics.join('\n'))
    setDates(setting.blackoutDates)
    setStatus(PLATFORMS.every(([key]) => setting.weeklyFrequency[key] === 0) ? 'stopped' : 'saved')
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once
  useEffect(() => {
    void load()
  }, [])

  async function save(values: Record<string, string>) {
    setBusy(true)
    setNote(null)
    const weeklyFrequency = Object.fromEntries(
      Object.entries(values)
        .filter(([, v]) => v !== '')
        .map(([k, v]) => [k, Number(v)]),
    )
    const avoidTopics = topics
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const res = await fetch('/api/merchant/content-plan', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ weeklyFrequency, avoidTopics, blackoutDates: dates, ...(products ? { focusProductIds: focus } : {}) }),
    }).catch(() => null)
    if (res?.ok) {
      await load()
      setNote('saved')
    } else {
      setNote(res?.status === 400 || res?.status === 422 ? 'invalid' : 'failed')
    }
    setBusy(false)
  }

  if (status === 'forbidden') {
    return (
      <div className="space-y-3">
        <h1 className="type-h1 text-ink">{t.heading}</h1>
        <p role="alert" className="type-body text-ink-muted">
          {t.forbidden}
        </p>
      </div>
    )
  }

  const editable = status === 'none' || status === 'saved' || status === 'stopped'
  const submit = (event: FormEvent) => {
    event.preventDefault()
    void save(frequency)
  }
  const stop = () => {
    const zero = Object.fromEntries(PLATFORMS.map(([key]) => [key, '0']))
    setFrequency(zero)
    void save(zero)
  }

  return (
    <div className="space-y-5">
      <header className="space-y-1">
        <h1 className="type-h1 text-ink">{t.heading}</h1>
        <p className="type-body text-ink-muted">{t.subtitle}</p>
      </header>

      {connected === 0 ? (
        <p className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-2.5 type-body text-warn">{t.notPosting}</p>
      ) : null}
      <p data-plan-status={status} className="type-body-strong text-ink">
        {status === 'none' ? t.statusNone : status === 'saved' ? t.statusSaved : status === 'stopped' ? t.statusStopped : null}
        {status === 'unknown' ? t.failed : null}
      </p>

      <form onSubmit={submit} className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <fieldset className="space-y-3">
          <legend className="type-body-strong text-ink">{t.frequency}</legend>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {PLATFORMS.map(([key, name, defaultPerWeek]) => (
              <div key={key} className="space-y-1">
                <label htmlFor={`plan-${key}`} className="type-caption text-ink-muted">
                  {name}
                </label>
                <Input
                  id={`plan-${key}`}
                  name={key}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={21}
                  step={1}
                  placeholder={defaultPerWeek}
                  disabled={!editable}
                  value={frequency[key] ?? ''}
                  onChange={(e) => setFrequency((prev) => ({ ...prev, [key]: e.target.value }))}
                />
              </div>
            ))}
          </div>
        </fieldset>

        <fieldset className="space-y-2" aria-describedby="plan-focus-hint">
          <legend className="type-body-strong text-ink">{t.focus}</legend>
          <p id="plan-focus-hint" className="type-caption text-ink-muted">
            {t.focusHint}
          </p>
          {products === null ? (
            <p role="alert" className="type-body text-ink-muted">
              {t.productsFailed}
            </p>
          ) : products?.length === 0 ? (
            <p className="type-body text-ink-muted">{t.noProducts}</p>
          ) : (
            <ul className="grid max-h-60 gap-x-4 overflow-y-auto sm:grid-cols-2">
              {products?.map((p) => (
                <li key={p.id}>
                  <label className="flex min-h-11 items-center gap-2 type-body text-ink">
                    <input
                      type="checkbox"
                      name="focusProductIds"
                      value={p.id}
                      className="size-4 shrink-0"
                      checked={focus.includes(p.id)}
                      disabled={!editable || (!focus.includes(p.id) && focus.length >= 50)}
                      onChange={(e) => {
                        const on = e.target.checked
                        setFocus((prev) => (on ? [...prev, p.id] : prev.filter((id) => id !== p.id)))
                      }}
                    />
                    <span className="min-w-0 wrap-anywhere">{planProductName(p, locale)}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>

        <div className="space-y-1">
          <label htmlFor="plan-topics" className="type-body-strong text-ink">
            {t.topics}
          </label>
          <Textarea id="plan-topics" name="avoidTopics" rows={3} disabled={!editable} value={topics} onChange={(e) => setTopics(e.target.value)} />
        </div>

        <div className="space-y-2">
          <p className="type-body-strong text-ink">{t.dates}</p>
          <DatePicker
            value=""
            disabled={!editable}
            onChange={(day) => setDates((prev) => [...new Set([...prev, day])].sort())}
            aria-label={t.addDate}
            placeholder={t.addDate}
            weekdays={t.weekdays}
            formatMonthTitle={locale === 'en' ? (y, m) => `${y}-${String(m).padStart(2, '0')}` : (y, m) => `${y} 年 ${m} 月`}
            prevMonthLabel={locale === 'en' ? 'Previous month' : '上个月'}
            nextMonthLabel={locale === 'en' ? 'Next month' : '下个月'}
          />
          <ul className="flex flex-wrap gap-2">
            {dates.map((day) => (
              <li key={day} className="flex items-center gap-2 rounded-[var(--radius-pill)] border border-line-strong py-1 pr-1 pl-3 type-caption text-ink">
                <span className="tabular-nums">{day}</span>
                <Button type="button" variant="outline" size="sm" onClick={() => setDates((prev) => prev.filter((d) => d !== day))}>
                  {t.removeDate}
                  <span className="sr-only"> {day}</span>
                </Button>
              </li>
            ))}
          </ul>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={!editable || busy}>
            {status === 'none' ? t.create : t.save}
          </Button>
          {status === 'saved' ? (
            <Button type="button" variant="danger" disabled={busy} onClick={stop}>
              {t.stop}
            </Button>
          ) : null}
          <p role="status" className="type-body text-ink-muted">
            {note ? t[note] : null}
          </p>
        </div>
      </form>
    </div>
  )
}
