// Puck 0.24.0 界面覆写（C3-PUCK-DND-CANVAS）：
// 1. fieldTypes.select：对 _variant（或带 variantPicker 标记的字段）升级为可视化样式卡片网格（Figma E1 [116:503]），其他 select 原样透传；
// 2. componentOverlay：在画布选中/悬停时呈现 Figma E1 [116:642]/[116:643] 靛蓝 #4f46e5 标签与必需锁标。
import type { BlockRegistry } from '@platform/sitespec'
import type { Config, Overrides } from '@puckeditor/core'
import { lazy, type ReactElement, type ReactNode, Suspense } from 'react'
import { useEditorWindow } from './editor-window-context.tsx'
import type { EditorLocale } from './fields.tsx'
import { VariantPicker, type VariantPickerProps } from './variant-picker.tsx'

export interface EditorOverridesOptions {
  locale: EditorLocale
  requiredBlockIds: readonly string[]
  registry: BlockRegistry
  depthByBlockId?: ReadonlyMap<string, number>
}

interface SelectMeta {
  variantPicker?: boolean
  blockType?: string
}

const PicturesField = lazy(() => import('./look-pictures.tsx'))

/** In the full window the looks are shown as pictures of the section itself; the advanced editor keeps its diagrams. */
function LookField(props: VariantPickerProps): ReactElement {
  const diagrams = <VariantPicker {...props} />
  if (!useEditorWindow()) return diagrams
  return (
    <Suspense fallback={diagrams}>
      <PicturesField {...props} />
    </Suspense>
  )
}

export function createEditorOverrides(opts: EditorOverridesOptions): Partial<Overrides<Config>> {
  const required = new Set(opts.requiredBlockIds)
  return {
    fieldTypes: {
      select: ({ field, name, value, onChange, readOnly, children }) => {
        const selectField = field as { metadata?: SelectMeta; options?: readonly { label: string; value: unknown }[] }
        const meta = selectField.metadata
        const options = selectField.options
        const isVariant = name === '_variant' || meta?.variantPicker === true
        if (!isVariant || !Array.isArray(options) || options.length === 0) {
          return <>{children}</>
        }
        return (
          <LookField
            blockType={meta?.blockType ?? 'Block'}
            locale={opts.locale}
            value={value}
            options={options}
            onChange={(next) => onChange(next)}
            readOnly={readOnly}
          />
        )
      },
    },
    componentOverlay: ({
      children,
      hover,
      isSelected,
      componentId,
      componentType,
    }: {
      children: ReactNode
      hover: boolean
      isSelected: boolean
      componentId: string
      componentType: string
    }) => {
      const def = opts.registry.get(componentType)
      const label = def?.label[opts.locale] ?? componentType
      const isReq = required.has(componentId)
      const depth = opts.depthByBlockId?.get(componentId)
      return (
        <div
          // how the bar on a section (section-toolbar.tsx) knows which one it is on
          data-overlay-for={componentId}
          style={{
            position: 'relative',
            width: '100%',
            height: '100%',
            outline: isSelected ? '2px solid var(--color-brand)' : hover ? '1px dashed var(--color-brand)' : undefined,
            outlineOffset: -1,
          }}
        >
          {isSelected || hover ? (
            <div
              data-overlay-badge={componentId}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                zIndex: 10,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '2px 8px',
                borderRadius: '0 0 4px 0',
                background: 'var(--color-brand)',
                color: 'var(--color-on-brand)',
                fontSize: 12,
                fontWeight: 400,
                lineHeight: 1.5,
                pointerEvents: 'none',
              }}
            >
              <span>{label}</span>
              {depth !== undefined && depth > 1 ? <span>· L{depth}</span> : null}
              {isReq ? <span>🔒</span> : null}
            </div>
          ) : null}
          {children}
        </div>
      )
    },
  }
}
