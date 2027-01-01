'use client'
// All icons of the registry, to be found by name and chosen by looking. The list and its keys are cmdk's.
import { blockIconSvg } from '@platform/renderer/block-icons'
import { ICONS } from '@platform/sitespec'
import { Command } from 'cmdk'
import { type ReactNode, type RefObject, useState } from 'react'
import { PaletteInput } from '@/components/ui/palette-input'
import type { EditorLocale } from './fields.tsx'

const NAMES: Record<EditorLocale, Record<(typeof ICONS)[number] | 'none', string>> = {
  en: {
    award: 'Award',
    'badge-check': 'Checked badge',
    box: 'Box',
    building: 'Building',
    calendar: 'Calendar',
    clock: 'Clock',
    cog: 'Gear',
    factory: 'Factory',
    globe: 'Globe',
    handshake: 'Handshake',
    leaf: 'Leaf',
    lightbulb: 'Light bulb',
    package: 'Package',
    ruler: 'Ruler',
    'shield-check': 'Checked shield',
    ship: 'Ship',
    sparkles: 'Sparkles',
    truck: 'Truck',
    users: 'People',
    wrench: 'Wrench',
    zap: 'Lightning',
    none: 'No icon',
  },
  'zh-CN': {
    award: '奖章',
    'badge-check': '认证徽章',
    box: '盒子',
    building: '大楼',
    calendar: '日历',
    clock: '时钟',
    cog: '齿轮',
    factory: '工厂',
    globe: '地球',
    handshake: '握手',
    leaf: '叶子',
    lightbulb: '灯泡',
    package: '包裹',
    ruler: '尺子',
    'shield-check': '安全盾牌',
    ship: '轮船',
    sparkles: '闪光',
    truck: '卡车',
    users: '人员',
    wrench: '扳手',
    zap: '闪电',
    none: '不用图标',
  },
}

const COPY = {
  en: { search: 'Search by name', noMatch: 'Nothing has that name.', current: 'In use', hidden: 'This style of section does not show the icon.' },
  'zh-CN': { search: '按名称搜索', noMatch: '没有这个名称。', current: '正在使用', hidden: '这种样式的区域不显示图标。' },
} as const

export function IconPicker({
  locale,
  current,
  none,
  unseen,
  search,
  onPick,
}: {
  locale: EditorLocale
  current: string
  /** the section can do without an icon */
  none: boolean
  /** the style in use stores the icon but draws none */
  unseen: boolean
  search: RefObject<HTMLInputElement | null>
  onPick: (name: string) => void
}): ReactNode {
  const t = COPY[locale]
  const names = NAMES[locale]
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(current)
  const all = [...ICONS, ...(none ? (['none'] as const) : [])]
  const matching = (words: string) => all.filter((name) => names[name].toLowerCase().includes(words.trim().toLowerCase()))
  const shown = matching(query)
  return (
    <Command shouldFilter={false} value={active} onValueChange={setActive} className="flex flex-col gap-2">
      <PaletteInput
        ref={search}
        value={query}
        onValueChange={(words) => {
          setQuery(words)
          setActive(matching(words)[0] ?? '')
        }}
        placeholder={t.search}
        aria-label={t.search}
        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
      />
      {unseen ? <p className="text-xs text-ink-muted">{t.hidden}</p> : null}
      <Command.List className="max-h-[min(20rem,45dvh)] overflow-y-auto overscroll-contain">
        {shown.length === 0 ? <p className="py-4 text-center text-sm text-ink-muted">{t.noMatch}</p> : null}
        <div className="grid grid-cols-3 gap-1">
          {shown.map((name) => (
            <Command.Item
              key={name}
              value={name}
              onSelect={() => onPick(name)}
              data-icon-option={name}
              data-current={name === current ? 'true' : undefined}
              className="flex min-h-16 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-[var(--radius-control)] border-2 border-transparent p-1 text-center text-xs text-ink data-[current=true]:border-line data-[selected=true]:border-brand"
            >
              {name === 'none' ? (
                <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M5 5l14 14" />
                </svg>
              ) : (
                // biome-ignore lint/security/noDangerouslySetInnerHtml: a drawing from the renderer's own fixed list
                <span aria-hidden="true" className="[&_svg]:size-6" dangerouslySetInnerHTML={{ __html: blockIconSvg(name) }} />
              )}
              <span data-icon-name="" className="max-w-full [overflow-wrap:anywhere]">
                {names[name]}
              </span>
              {name === current ? <span className="text-brand">{t.current}</span> : null}
            </Command.Item>
          ))}
        </div>
      </Command.List>
    </Command>
  )
}
