'use client'

// H1-12: which registered models the merchant presets "Standard" and "High quality" use, one task at a time.
import { useState } from 'react'

const COPY = {
  en: {
    title: 'Merchant presets',
    intro: 'Merchants apply these in one click. Only registered models that can do the task are listed.',
    readOnly: 'Only a platform administrator can change the presets.',
    presets: { STANDARD: 'Standard', HIGH_QUALITY: 'High quality' },
    primary: 'Primary model',
    backup: 'Backup model',
    notSet: 'Not set',
    noBackup: 'No backup',
    save: 'Save',
    saved: 'Saved.',
    failed: 'Not saved. Reload and check; the backup must differ from the primary model.',
    history: 'Latest changes',
    noHistory: 'No preset has been changed yet.',
    categories: [
      ['SITE_WRITING', 'Site and writing'],
      ['SITE_EDIT_ASSISTANT', 'Site editing and assistant'],
      ['REPLY_DRAFT', 'Reply drafts'],
      ['SITE_CHAT', 'Site chat'],
      ['IMAGE', 'Images'],
      ['VIDEO', 'Video'],
      ['CHECK_CLAIM_SCAN', 'Claim check'],
      ['CHECK_GATE', 'Publish gate check'],
      ['CHECK_SPAM_FILTER', 'Spam filter'],
    ],
  },
  'zh-CN': {
    title: '商户预设',
    intro: '商户一键套用这两个预设。这里只列出已登记且能做该任务的模型。',
    readOnly: '只有平台管理员能修改预设。',
    presets: { STANDARD: '标准', HIGH_QUALITY: '高质量' },
    primary: '主模型',
    backup: '备用模型',
    notSet: '未设置',
    noBackup: '无备用',
    save: '保存',
    saved: '已保存。',
    failed: '未保存。请刷新后核对；备用模型不能与主模型相同。',
    history: '最近改动',
    noHistory: '还没有改过预设。',
    categories: [
      ['SITE_WRITING', '建站与写作'],
      ['SITE_EDIT_ASSISTANT', '对话改站与助手'],
      ['REPLY_DRAFT', '回复草稿'],
      ['SITE_CHAT', '站点客服'],
      ['IMAGE', '图片'],
      ['VIDEO', '视频'],
      ['CHECK_CLAIM_SCAN', '宣称扫描'],
      ['CHECK_GATE', '发布闸门检查'],
      ['CHECK_SPAM_FILTER', '垃圾过滤'],
    ],
  },
} as const

type Copy = (typeof COPY)[keyof typeof COPY]
type PresetKey = 'STANDARD' | 'HIGH_QUALITY'

interface Endpoint {
  key: string
  model: string
  provider: string
  dataRegion: string
  modalities: string[]
  restricted: boolean
}

interface Pick {
  preset: string
  category: string
  primaryKey: string
  fallbackKey: string | null
}

export interface PresetData {
  endpoints: Endpoint[]
  presets: Pick[]
  presetAudit: (Pick & { id: string; at: string; actor: string | null })[]
}

const selectClass = 'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink disabled:opacity-60'

export function ModelPresetEditor({
  locale,
  data,
  canWrite,
  onSaved,
}: {
  readonly locale: string
  readonly data: PresetData
  readonly canWrite: boolean
  readonly onSaved: () => Promise<void>
}) {
  const copy = locale === 'en' ? COPY.en : COPY['zh-CN']
  const label = (category: string) => copy.categories.find(([key]) => key === category)?.[1] ?? category
  return (
    <div data-model-presets="" className="space-y-3 border-t border-line pt-3">
      <h3 className="text-base font-semibold text-ink">{copy.title}</h3>
      <p className="text-sm text-ink-muted">{canWrite ? copy.intro : copy.readOnly}</p>
      {copy.categories.map(([category, name]) => (
        <fieldset key={category} data-category={category} className="min-w-0 rounded-[var(--radius-control)] border border-line p-3">
          <legend className="px-1 text-sm font-semibold text-ink">{name}</legend>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {(['STANDARD', 'HIGH_QUALITY'] as const).map((preset) => {
              const current = data.presets.find((p) => p.preset === preset && p.category === category)
              return (
                <PresetForm
                  key={preset}
                  copy={copy}
                  preset={preset}
                  category={category}
                  current={current}
                  endpoints={data.endpoints.filter(
                    (e) => e.modalities.includes(category === 'IMAGE' || category === 'VIDEO' ? category : 'TEXT') && (preset !== 'STANDARD' || !e.restricted),
                  )}
                  canWrite={canWrite}
                  onSaved={onSaved}
                />
              )
            })}
          </div>
        </fieldset>
      ))}
      <h3 className="text-sm font-semibold text-ink">{copy.history}</h3>
      {data.presetAudit.length === 0 ? <p className="text-sm text-ink-muted">{copy.noHistory}</p> : null}
      <ul data-preset-audit="" className="space-y-1 text-sm text-ink-muted [overflow-wrap:anywhere]">
        {data.presetAudit.map((entry) => (
          <li key={entry.id}>
            {`${String(entry.at).slice(0, 16).replace('T', ' ')} UTC · ${entry.actor ?? '?'} · ${copy.presets[entry.preset as PresetKey]} · ${label(entry.category)} · ${entry.primaryKey}${entry.fallbackKey ? ` / ${entry.fallbackKey}` : ''}`}
          </li>
        ))}
      </ul>
    </div>
  )
}

function PresetForm({
  copy,
  preset,
  category,
  current,
  endpoints,
  canWrite,
  onSaved,
}: {
  readonly copy: Copy
  readonly preset: PresetKey
  readonly category: string
  readonly current: Pick | undefined
  readonly endpoints: readonly Endpoint[]
  readonly canWrite: boolean
  readonly onSaved: () => Promise<void>
}) {
  const [primaryKey, setPrimary] = useState(current?.primaryKey ?? '')
  const [fallbackKey, setFallback] = useState(current?.fallbackKey ?? '')
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const changed = primaryKey !== (current?.primaryKey ?? '') || fallbackKey !== (current?.fallbackKey ?? '')

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setState('saving')
    try {
      const res = await fetch('/api/ops/platform-models', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ preset, category, primaryKey, fallbackKey: fallbackKey || null }),
      })
      setState(res.ok ? 'saved' : 'failed')
      // The form is rebuilt from what the database now holds
      if (res.ok) await onSaved()
    } catch {
      setState('failed')
    }
  }

  const options = endpoints.map((e) => <option key={e.key} value={e.key}>{`${e.model} (${e.provider}, ${e.dataRegion})`}</option>)
  const disabled = !canWrite || state === 'saving'

  return (
    <form data-preset={preset} onSubmit={save} className="min-w-0 space-y-2">
      <p className="text-sm font-medium text-ink">{copy.presets[preset]}</p>
      <label className="block space-y-1 text-sm text-ink-muted">
        {copy.primary}
        <select value={primaryKey} disabled={disabled} onChange={(e) => setPrimary(e.target.value)} className={selectClass}>
          <option value="" disabled>
            {copy.notSet}
          </option>
          {options}
        </select>
      </label>
      <label className="block space-y-1 text-sm text-ink-muted">
        {copy.backup}
        <select value={fallbackKey} disabled={disabled} onChange={(e) => setFallback(e.target.value)} className={selectClass}>
          <option value="">{copy.noBackup}</option>
          {options}
        </select>
      </label>
      {canWrite ? (
        <button
          type="submit"
          disabled={disabled || !primaryKey || !changed || primaryKey === fallbackKey}
          className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink disabled:opacity-60"
        >
          {copy.save}
        </button>
      ) : null}
      <p role={state === 'failed' ? 'alert' : 'status'} className={state === 'failed' ? 'text-sm text-danger' : 'text-sm text-ink-muted'}>
        {state === 'saved' ? copy.saved : state === 'failed' ? copy.failed : null}
      </p>
    </form>
  )
}
