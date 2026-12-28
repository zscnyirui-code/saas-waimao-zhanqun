'use client'

import { useEffect, useState } from 'react'
import { ModelPresetEditor, type PresetData } from './model-preset-editor'

const COPY = {
  en: {
    title: 'Models configured on this platform',
    none: 'No model is configured (AI_GATEWAY_BASE_URL and AI_GATEWAY_MODEL).',
    noRegion: 'Set AI_GATEWAY_PROVIDER and AI_GATEWAY_DATA_REGION: the provider and data region of this address are unknown.',
    registered: 'Registered',
    missing: 'Not registered',
    register: 'Register for merchants',
    forbidden: (provider: string) =>
      `The provider "${provider}" cannot be registered: this platform does not accept openai or anthropic. Set AI_GATEWAY_BASE_URL, AI_GATEWAY_MODEL and AI_GATEWAY_PROVIDER to another provider's service and restart.`,
    failed: 'The server did not confirm. Nothing may have changed; reload and check.',
  },
  'zh-CN': {
    title: '本平台已配置的模型',
    none: '尚未配置模型（AI_GATEWAY_BASE_URL 与 AI_GATEWAY_MODEL）。',
    noRegion: '请设置 AI_GATEWAY_PROVIDER 和 AI_GATEWAY_DATA_REGION：无法从该地址判断供应商与数据所在地。',
    registered: '已登记',
    missing: '未登记',
    register: '登记给商户使用',
    forbidden: (provider: string) =>
      `不能登记供应商“${provider}”：本平台不接受 openai 和 anthropic。请把 AI_GATEWAY_BASE_URL、AI_GATEWAY_MODEL、AI_GATEWAY_PROVIDER 改为其他供应商的服务后重启。`,
    failed: '服务器没有确认本次操作，请刷新后核对。',
  },
} as const

interface Snapshot extends PresetData {
  canRegister: boolean
  provider: string | null
  dataRegion: string | null
  models: { key: string; model: string; registered: boolean }[]
}

export function PlatformModelsPanel({ locale }: { readonly locale: string }) {
  const copy = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [data, setData] = useState<Snapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  // the model_endpoint table refuses these two providers
  const forbidden = data?.provider && ['openai', 'anthropic'].includes(data.provider) ? data.provider : null

  async function load(init?: RequestInit) {
    setBusy(true)
    try {
      const res = await fetch('/api/ops/platform-models', { cache: 'no-store', ...init })
      if (res.ok) setData((await res.json()) as Snapshot)
      setFailed(!res.ok)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once
  useEffect(() => {
    void load()
  }, [])

  return (
    <section data-testid="platform-models" className="mb-4 space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <h2 className="text-base font-semibold text-ink">{copy.title}</h2>
      {data && data.models.length === 0 ? <p className="text-sm text-ink-muted">{copy.none}</p> : null}
      {data && data.models.length > 0 && !(data.provider && data.dataRegion) ? <p className="text-sm text-ink-muted">{copy.noRegion}</p> : null}
      <ul className="space-y-1 text-sm text-ink [overflow-wrap:anywhere]">
        {data?.models.map((m) => (
          <li key={m.key}>{`${m.model} (${data.provider ?? '?'}, ${data.dataRegion ?? '?'}): ${m.registered ? copy.registered : copy.missing}`}</li>
        ))}
      </ul>
      {forbidden ? <p className="text-sm text-danger">{copy.forbidden(forbidden)}</p> : null}
      {data?.canRegister && !forbidden && data.provider && data.dataRegion && data.models.some((m) => !m.registered) ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void load({ method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })}
          className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink disabled:opacity-60"
        >
          {copy.register}
        </button>
      ) : null}
      {failed ? (
        <p role="alert" className="text-sm text-danger">
          {copy.failed}
        </p>
      ) : null}
      {data?.presets ? <ModelPresetEditor locale={locale} data={data} canWrite={data.canRegister} onSaved={() => load()} /> : null}
    </section>
  )
}
