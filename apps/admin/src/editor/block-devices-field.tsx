// Hiding or moving a block on phones, tablets or desktops only: the settings in the side panel, and what the canvas says.
import { blockDevices, DEVICE_MEDIA } from '@platform/renderer/block-devices'
import { type BlockDevices, DEVICES, type Device, MAX_DEVICE_MOVE } from '@platform/sitespec'
import type { CustomField } from '@puckeditor/core'
import type { CSSProperties, ReactNode } from 'react'
import type { EditorLocale } from './fields.tsx'

const COPY = {
  en: {
    label: 'On each device',
    device: { phone: 'Phones', tablet: 'Tablets', desktop: 'Desktops' },
    show: (device: string) => `Show on ${device.toLowerCase()}`,
    required: 'This block is required, so it shows on every device.',
    earlier: 'Earlier',
    later: 'Later',
    same: 'Same place as on the page',
    moved: (n: number) => `${Math.abs(n)} ${Math.abs(n) === 1 ? 'place' : 'places'} ${n < 0 ? 'earlier' : 'later'}`,
    hidden: (device: string) => `Hidden on ${device.toLowerCase()}`,
    at: (device: string, moved: string) => `${device}: ${moved}`,
  },
  'zh-CN': {
    label: '各设备上的显示',
    device: { phone: '手机', tablet: '平板', desktop: '电脑' },
    show: (device: string) => `在${device}上显示`,
    required: '这是必需区块，在所有设备上都会显示。',
    earlier: '提前',
    later: '推后',
    same: '和页面上的位置一样',
    moved: (n: number) => `${n < 0 ? '提前' : '推后'} ${Math.abs(n)} 位`,
    hidden: (device: string) => `${device}上隐藏`,
    at: (device: string, moved: string) => `${device}：${moved}`,
  },
} as const

const button: CSSProperties = {
  minHeight: 28,
  padding: '4px 8px',
  border: '1px solid var(--color-line)',
  borderRadius: 'var(--radius-control)',
  background: 'var(--color-surface)',
  color: 'var(--color-ink)',
  fontSize: 12,
  cursor: 'pointer',
  // a narrow panel wraps the line beside them, never the word on a button
  whiteSpace: 'nowrap',
  flexShrink: 0,
}

export function blockDevicesField(locale: EditorLocale, required = false): CustomField<unknown> {
  const t = COPY[locale]
  return {
    type: 'custom',
    label: t.label,
    render: ({ value, onChange, name, readOnly }) => {
      const devices = blockDevices(value)
      const set = (device: Device, change: { hide?: boolean; move?: number }): void => {
        const { hide, move } = { ...devices[device], ...change }
        const own = { ...(hide ? { hide } : {}), ...(move ? { move } : {}) }
        const next: BlockDevices = { ...devices, [device]: own }
        // what is the same as on the page is not stored
        const kept = Object.fromEntries(Object.entries(next).filter(([, v]) => v && Object.keys(v).length > 0))
        onChange(Object.keys(kept).length > 0 ? kept : undefined)
      }
      return (
        // biome-ignore lint/a11y/useSemanticElements: Puck puts each field in a flex column, which a fieldset does not take part in
        <div role="group" aria-label={t.label} data-field={name} style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
          <strong style={{ fontSize: 13, color: 'var(--color-ink)' }}>{t.label}</strong>
          {required ? <span style={{ color: 'var(--color-ink-muted)' }}>{t.required}</span> : null}
          {DEVICES.map((device) => {
            const move = devices[device]?.move ?? 0
            const label = t.device[device]
            return (
              <div key={device} data-device={device} style={{ display: 'flex', flexDirection: 'column', gap: 4, color: 'var(--color-ink)' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 24 }}>
                  <input
                    type="checkbox"
                    checked={!devices[device]?.hide}
                    disabled={readOnly || (required && !devices[device]?.hide)}
                    onChange={(e) => set(device, { hide: !e.target.checked })}
                  />
                  <span>{t.show(label)}</span>
                </label>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    aria-label={`${label}: ${t.earlier}`}
                    disabled={readOnly || move <= -MAX_DEVICE_MOVE}
                    onClick={() => set(device, { move: move - 1 })}
                    style={button}
                  >
                    {t.earlier}
                  </button>
                  <button
                    type="button"
                    aria-label={`${label}: ${t.later}`}
                    disabled={readOnly || move >= MAX_DEVICE_MOVE}
                    onClick={() => set(device, { move: move + 1 })}
                    style={button}
                  >
                    {t.later}
                  </button>
                  <span style={{ color: 'var(--color-ink-muted)' }}>{move === 0 ? t.same : t.moved(move)}</span>
                </div>
              </div>
            )
          })}
        </div>
      )
    },
  }
}

// The canvas keeps a hidden block in reach, faded at that width, the way it treats a block hidden everywhere.
const FADE_CSS = DEVICES.map((device) => `@media ${DEVICE_MEDIA[device]} { [data-fade-on~="${device}"] > :not([data-device-note]) { opacity: 0.45; } }`).join(
  ' ',
)

/** The block in the canvas, in the page's own order, with a line that says where it differs. */
export function withBlockDevices(block: ReactNode, raw: unknown, locale: EditorLocale): ReactNode {
  const t = COPY[locale]
  const devices = blockDevices(raw)
  const notes = DEVICES.flatMap((device) => {
    const own = devices[device]
    if (own?.hide) return [t.hidden(t.device[device])]
    return own?.move ? [t.at(t.device[device], t.moved(own.move))] : []
  })
  if (notes.length === 0) return block
  return (
    <div data-fade-on={DEVICES.filter((device) => devices[device]?.hide).join(' ')}>
      <style>{FADE_CSS}</style>
      <p data-device-note="" className="bg-warn-soft px-2 py-1 text-xs text-warn">
        {notes.join(' · ')}
      </p>
      {block}
    </div>
  )
}
