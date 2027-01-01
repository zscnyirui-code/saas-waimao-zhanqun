// What the ready-made combinations are to Puck. A card of the library is dragged like any section, through Puck's Drawer,
// so each needs a part of its own name: an empty stand-in, which the library replaces with the real sections as soon as
// it is dropped. It never reaches the registry, a saved page or a buyer.
import { BUILTIN_COMBINATIONS, type BuiltinCombination } from '@platform/renderer/builtin-combinations'
import type { ComponentData, Config } from '@puckeditor/core'
import type { EditorLocale } from './fields.tsx'

const PREFIX = 'ready:'

export const readyName = (combination: BuiltinCombination): string => `${PREFIX}${combination.id}`
export const readyOf = (name: string): BuiltinCombination | undefined =>
  name.startsWith(PREFIX) ? BUILTIN_COMBINATIONS.find(({ id }) => id === name.slice(PREFIX.length)) : undefined

export function readyStandIns(locale: EditorLocale): Config['components'] {
  return Object.fromEntries(
    BUILTIN_COMBINATIONS.map((combination) => [
      readyName(combination),
      {
        label: combination.name[locale],
        fields: {},
        // seen only while it is carried over the page
        render: () => <div style={{ padding: '2rem 1rem', textAlign: 'center' }}>{combination.name[locale]}</div>,
      },
    ]),
  )
}

/** Its sections as one would be added alone, in the looks and with the settings the combination names */
export function readyBlocks({ blocks }: BuiltinCombination, config: Config): ComponentData[] {
  return blocks.map(({ type, variant, props }) => ({
    type,
    props: {
      ...structuredClone(config.components[type]?.defaultProps ?? {}),
      ...structuredClone(props ?? {}),
      ...(variant ? { _variant: variant } : {}),
    },
  })) as ComponentData[]
}

/** A page takes one form that buyers send */
export const isBuyerForm = (type: string): boolean => type === 'InquiryForm' || type === 'ContactForm'

const isBlock = (value: unknown): value is ComponentData =>
  typeof (value as ComponentData | null)?.type === 'string' && typeof (value as ComponentData).props === 'object'

/** The first block, inside containers too, that passes */
export function findDeep(blocks: readonly unknown[], test: (block: ComponentData) => boolean): ComponentData | undefined {
  for (const block of blocks) {
    if (!isBlock(block)) continue
    if (test(block)) return block
    for (const value of Object.values(block.props)) {
      const found = Array.isArray(value) ? findDeep(value, test) : undefined
      if (found) return found
    }
  }
  return undefined
}

/** The list without the block of this id, wherever it is */
export function withoutBlock(blocks: readonly ComponentData[], id: string): ComponentData[] {
  return blocks
    .filter((block) => block.props?.id !== id)
    .map((block) =>
      isBlock(block)
        ? {
            ...block,
            props: Object.fromEntries(
              Object.entries(block.props).map(([key, value]) => [key, Array.isArray(value) ? withoutBlock(value, id) : value]),
            ) as ComponentData['props'],
          }
        : block,
    )
}
