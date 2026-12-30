// Editor for block properties whose shape has no field of its own: a choice of source, lists of words, table rows, a price
// plan, a video, chosen products. It is driven by the property's JSON Schema, so a new block needs nothing here.
// Confirmed facts stay locked (C3-03): a value that holds one is shown and cannot be changed, as the save refuses it too.
import { idSchema } from '@platform/sitespec'
import { type CSSProperties, type ReactElement, useState } from 'react'
import type { EditorCatalogChoices } from './catalog-choices.ts'
import { type EditorMediaAsset, isFactualPhotoSlot } from './factual-photo-guard.ts'
import {
  addListItem,
  btnSoftStyle,
  btnStyle,
  ChoiceSelect,
  cardStyle,
  type EditorLocale,
  inputStyle,
  labelStyle,
  makeButtonField,
  makeFactField,
  makeImageField,
  makeLinkField,
  makeRichTextField,
  moveListItem,
  type PlatformField,
  removeListItem,
  SAMPLE_ASSET_ID,
  stableListEntries,
  updateListItem,
} from './fields.tsx'
import {
  branchesBy,
  constOf,
  containsFact,
  isButtonSchema,
  isEmbedSchema,
  isFactRefSchema,
  isFactRefValue,
  isImageSchema,
  isLinkSchema,
  isRichTextSchema,
  type Json,
  literalOptions,
  textOrFactSpec,
} from './schema-shapes.ts'
import { fieldLabel } from './structured-labels.ts'

const TEXT = {
  'zh-CN': {
    add: '＋ 添加一项',
    addCell: '＋ 添加一格',
    moveUp: '上移',
    moveDown: '下移',
    remove: '删除',
    kind: '类型',
    yes: '是',
    notSet: '不设置',
    needsFact: '其余类型要用到已确认的价格或参数，不能在这里新建。',
    locked: '这里绑定了已确认的事实，不能直接修改。',
    chosen: (n: number) => `已选 ${n} 个产品，按这个顺序显示，最多显示到数量上限`,
    search: '搜索产品名称或 SKU',
    noMatch: '没有匹配的产品。',
    noProducts: '还没有已上架的产品。',
    noCategories: '还没有产品分类。',
    openProducts: '去产品页 →',
    notLive: '未上架或已删除，网站会略去它',
    unavailable: '产品清单还没有读到。如果一直这样，请重新打开编辑器。',
    pickFirst: '请先选择，选好后才会保存。',
    full: (n: number) => `最多选 ${n} 个`,
    videoLink: 'YouTube 或 Vimeo 视频链接',
    videoInvalid: '请粘贴 YouTube 或 Vimeo 的视频链接，修改才会保存。',
    clear: '清除',
    contactUs: '联系我们',
  },
  en: {
    add: '+ Add item',
    addCell: '+ Add cell',
    moveUp: 'Move up',
    moveDown: 'Move down',
    remove: 'Delete',
    kind: 'Type',
    yes: 'Yes',
    notSet: 'Not set',
    needsFact: 'The other types need confirmed prices or figures and cannot be started here.',
    locked: 'This holds confirmed facts, so it cannot be changed here.',
    chosen: (n: number) => `${n} chosen, shown in this order up to the item limit`,
    search: 'Search by product name or SKU',
    noMatch: 'No product matches.',
    noProducts: 'You have no live products yet.',
    noCategories: 'You have no product categories yet.',
    openProducts: 'Go to products →',
    notLive: 'Not live or deleted, so the site leaves it out',
    unavailable: 'Your products are not loaded yet. If this stays, open the editor again.',
    pickFirst: 'Choose one first. Nothing is saved until you do.',
    full: (n: number) => `You can choose up to ${n}`,
    videoLink: 'YouTube or Vimeo link',
    videoInvalid: 'Paste a YouTube or Vimeo video link. Nothing is saved until it is one.',
    clear: 'Clear',
    contactUs: 'Contact us',
  },
} as const

export interface StructuredContext {
  locale: EditorLocale
  blockType: string
  factValues?: Readonly<Record<string, string>>
  mediaAssets?: readonly EditorMediaAsset[]
  choices?: EditorCatalogChoices
  readOnly?: boolean
}

const hintStyle: CSSProperties = { margin: 0, fontSize: 12, color: 'var(--color-ink-muted)' }
const warnStyle: CSSProperties = { margin: 0, fontSize: 12, color: 'var(--color-warn)' }
const linkStyle: CSSProperties = { color: 'var(--color-brand)', textDecoration: 'underline' }

type Item = Record<string, unknown>
const asItem = (v: unknown): Item => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Item) : {})
const isId = (v: unknown): boolean => idSchema.safeParse(v).success

type PickerKind = 'product' | 'category'
/** Which ids name a product or a category. A product card of the catalog block keeps its product in `id`. */
function pickerKind(key: string, blockType: string): PickerKind | null {
  if (key === 'categoryId') return 'category'
  return key === 'productId' || (blockType === 'Catalog' && key === 'id') ? 'product' : null
}
const optionsOf = (kind: PickerKind, choices: EditorCatalogChoices | undefined) => (kind === 'product' ? choices?.products : choices?.categories)

// ---------------------------------------------------------------- what a new value starts with, and when it may be saved

/** Cannot be made without a confirmed fact */
function needsFact(schema: Json): boolean {
  if (isFactRefSchema(schema)) return true
  if (schema.type === 'object') return (schema.required ?? []).some((key) => needsFact(schema.properties?.[key] ?? {}))
  return schema.type === 'array' && (schema.minItems ?? 0) > 0 && needsFact(schema.items ?? {})
}

const isAddressOrCode = (schema: Json, key: string): boolean => schema.type === 'string' && (schema.pattern !== undefined || /url|href/i.test(key))

/** The value a new entry starts with; undefined when the merchant has to choose it, or a fact is needed */
export function startValue(schema: Json, key: string, ctx: StructuredContext): unknown {
  const literals = literalOptions(schema)
  if (literals) return literals[0]
  const words = textOrFactSpec(schema) ?? (schema.type === 'string' ? schema : null)
  if (words) {
    const picker = pickerKind(key, ctx.blockType)
    if (picker) return optionsOf(picker, ctx.choices)?.[0]?.id
    if (schema.format === 'uuid') return undefined
    if (schema.pattern) return 'item'
    if (/url|href/i.test(key)) return 'https://example.com'
    return (words.minLength ?? 0) > 0 ? 'Item' : ''
  }
  const image = isImageSchema(schema)
  if (image.match) return image.nullable ? null : { assetId: SAMPLE_ASSET_ID, alt: '' }
  if (isLinkSchema(schema)) return { kind: 'inquiry' }
  if (isButtonSchema(schema)) return { label: TEXT[ctx.locale].contactUs, link: { kind: 'inquiry' } }
  if (isRichTextSchema(schema)) return { blocks: [{ type: 'p', children: [{ text: 'Text' }] }] }
  if (schema.type === 'boolean') return false
  if (schema.type === 'number' || schema.type === 'integer') return schema.minimum ?? 0
  if (schema.type === 'array') {
    if (key === 'productIds') return []
    const first = startValue(schema.items ?? {}, key, ctx)
    const count = schema.minItems ?? 0
    return count === 0 ? [] : first === undefined ? undefined : Array.from({ length: count }, () => structuredClone(first))
  }
  if (schema.type === 'object' && !isFactRefSchema(schema)) {
    const out: Item = {}
    for (const name of schema.required ?? []) {
      const value = startValue(schema.properties?.[name] ?? {}, name, ctx)
      if (value === undefined) return undefined
      out[name] = value
    }
    return out
  }
  return undefined
}

/** Whether the page would take this value: every required part is there and every product or category is chosen */
export function isComplete(schema: Json, value: unknown): boolean {
  if (schema.type === 'object') return (schema.required ?? []).every((key) => isComplete(schema.properties?.[key] ?? {}, asItem(value)[key]))
  if (schema.type === 'array') return Array.isArray(value) && value.length >= (schema.minItems ?? 0) && value.every((v) => isComplete(schema.items ?? {}, v))
  return schema.format === 'uuid' ? isId(value) : value !== undefined
}

/** Fills in the required parts of a new list entry that its text boxes do not make; null when one cannot be made here */
export function completeListItem(itemSchema: Json, blank: Item, list: readonly unknown[], ctx: StructuredContext): Item | null {
  // The list starts every text with a word; an address or a code cannot start with one
  const out = Object.fromEntries(Object.entries(blank).filter(([key]) => !isAddressOrCode(itemSchema.properties?.[key] ?? {}, key)))
  for (const key of itemSchema.required ?? []) {
    const schema = itemSchema.properties?.[key] ?? {}
    const kind = pickerKind(key, ctx.blockType)
    if (kind) {
      const used = new Set(list.map((entry) => asItem(entry)[key]))
      const options = optionsOf(kind, ctx.choices) ?? []
      const next = options.find((option) => !used.has(option.id)) ?? options[0]
      if (!next) return null
      out[key] = next.id
      if (Object.hasOwn(itemSchema.properties ?? {}, 'name')) out.name = nameFor(itemSchema, next.name)
    } else if (key === 'stepNumber') {
      out[key] = Math.min(list.length + 1, schema.maximum ?? list.length + 1)
    } else if (out[key] === undefined) {
      const value = startValue(schema, key, ctx)
      if (value === undefined) return null
      out[key] = value
    }
  }
  return out
}

const nameFor = (itemSchema: Json, name: string): string => name.slice(0, itemSchema.properties?.name?.maxLength ?? 60)

/** The entry with another product or category; its name follows as long as the merchant has not worded it */
function withPicked(itemSchema: Json, item: Item, key: string, id: string, kind: PickerKind, ctx: StructuredContext): Item {
  const options = optionsOf(kind, ctx.choices) ?? []
  const before = options.find((option) => option.id === item[key])
  const after = options.find((option) => option.id === id)
  const own = typeof item.name === 'string' && item.name !== '' && item.name !== 'Item' && item.name !== (before && nameFor(itemSchema, before.name))
  const named = Object.hasOwn(itemSchema.properties ?? {}, 'name') && after && !own
  return { ...item, [key]: id, ...(named ? { name: nameFor(itemSchema, after.name) } : {}) }
}

// ---------------------------------------------------------------- pickers

function PickerNote({ kind, ctx }: { kind: PickerKind; ctx: StructuredContext }): ReactElement {
  const t = TEXT[ctx.locale]
  if (!ctx.choices) return <p style={hintStyle}>{t.unavailable}</p>
  return (
    <p style={hintStyle}>
      {kind === 'product' ? t.noProducts : t.noCategories}{' '}
      <a href="/products/catalog" style={linkStyle}>
        {t.openProducts}
      </a>
    </p>
  )
}

function ProductList({
  value,
  onChange,
  max,
  min,
  idPrefix,
  ctx,
}: {
  value: unknown
  onChange: (next: string[]) => void
  max: number
  min: number
  idPrefix: string
  ctx: StructuredContext
}): ReactElement {
  const t = TEXT[ctx.locale]
  const [query, setQuery] = useState('')
  const chosen = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  const products = ctx.choices?.products ?? []
  const byId = new Map(products.map((product) => [product.id, product]))
  const asked = query.trim().toLowerCase()
  const shown = asked ? products.filter((product) => `${product.name} ${product.sku ?? ''}`.toLowerCase().includes(asked)) : products
  const full = chosen.length >= max
  return (
    <div data-product-picker="true" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {chosen.length > 0 ? (
        <>
          <span style={hintStyle}>{t.chosen(chosen.length)}</span>
          <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {stableListEntries(chosen, 'chosen').map(({ item: id, key, pos }) => (
              <li key={key} data-chosen-product={id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                  {byId.get(id)?.name ?? (ctx.choices ? <span style={{ color: 'var(--color-warn)' }}>{t.notLive}</span> : id.slice(0, 13))}
                </span>
                <ListButtons list={chosen} pos={pos} min={min} onChange={(next) => onChange(next as string[])} ctx={ctx} />
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {products.length === 0 ? (
        <PickerNote kind="product" ctx={ctx} />
      ) : (
        <>
          <input
            id={`${idPrefix}-search`}
            type="search"
            aria-label={t.search}
            placeholder={t.search}
            autoComplete="off"
            disabled={ctx.readOnly}
            style={inputStyle}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {full ? <p style={hintStyle}>{t.full(max)}</p> : null}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 220, overflowY: 'auto' }}>
            {shown.length === 0 ? <p style={hintStyle}>{t.noMatch}</p> : null}
            {shown.map((product) => {
              const on = chosen.includes(product.id)
              return (
                <label key={product.id} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 28, fontSize: 12, color: 'var(--color-ink)' }}>
                  <input
                    type="checkbox"
                    data-product-option={product.id}
                    checked={on}
                    disabled={ctx.readOnly || (on ? chosen.length <= min : full)}
                    onChange={() => onChange(on ? chosen.filter((id) => id !== product.id) : [...chosen, product.id])}
                  />
                  <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{product.sku ? `${product.name} · ${product.sku}` : product.name}</span>
                </label>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- video link

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/

/** The video a pasted link names; null when it is not a YouTube or Vimeo video */
export function videoFromLink(link: string): { provider: 'youtube' | 'vimeo'; videoId: string } | null {
  let url: URL
  try {
    url = new URL(link.trim())
  } catch {
    return null
  }
  const host = url.hostname.replace(/^(www|m)\./, '')
  const parts = url.pathname.split('/').filter(Boolean)
  if (host === 'youtu.be' || host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const id = host === 'youtu.be' ? parts[0] : ['embed', 'shorts', 'live'].includes(parts[0] ?? '') ? parts[1] : url.searchParams.get('v')
    return id && YOUTUBE_ID.test(id) ? { provider: 'youtube', videoId: id } : null
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const id = parts.find((part) => /^\d{6,12}$/.test(part))
    return id ? { provider: 'vimeo', videoId: id } : null
  }
  return null
}

function linkOfVideo(value: unknown): string {
  const video = asItem(value)
  if (typeof video.videoId !== 'string') return ''
  return video.provider === 'vimeo' ? `https://vimeo.com/${video.videoId}` : `https://www.youtube.com/watch?v=${video.videoId}`
}

function VideoLink({
  value,
  onChange,
  empty,
  idPrefix,
  ctx,
}: {
  value: unknown
  onChange: (next: unknown) => void
  empty: null | undefined
  idPrefix: string
  ctx: StructuredContext
}): ReactElement {
  const t = TEXT[ctx.locale]
  // What is typed is kept here until it names a video, so a half-pasted link never reaches the page
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? linkOfVideo(value)
  // said once the merchant leaves the box, not while the link is being typed
  const [left, setLeft] = useState(false)
  const invalid = left && draft !== null
  const type = (text: string): void => {
    const video = videoFromLink(text)
    setDraft(video || text.trim() === '' ? null : text)
    setLeft(false)
    if (video) onChange(video)
    else if (text.trim() === '') onChange(empty)
  }
  return (
    <>
      <label htmlFor={`${idPrefix}-video`} style={labelStyle}>
        <span>{t.videoLink}</span>
        <input
          id={`${idPrefix}-video`}
          type="url"
          spellCheck={false}
          autoComplete="off"
          disabled={ctx.readOnly}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${idPrefix}-video-note` : undefined}
          style={{ ...inputStyle, borderColor: invalid ? 'var(--color-danger)' : 'var(--color-line)' }}
          value={shown}
          onChange={(e) => type(e.target.value)}
          onBlur={() => setLeft(true)}
        />
      </label>
      {invalid ? (
        <span id={`${idPrefix}-video-note`} role="alert" style={{ color: 'var(--color-danger)', fontSize: 12 }}>
          {t.videoInvalid}
        </span>
      ) : null}
      {shown !== '' ? (
        <button type="button" disabled={ctx.readOnly} style={{ ...btnStyle, alignSelf: 'flex-start' }} onClick={() => type('')}>
          {t.clear}
        </button>
      ) : null}
    </>
  )
}

// ---------------------------------------------------------------- lists, choices of kind, objects

function ListButtons({
  list,
  pos,
  min,
  onChange,
  ctx,
}: {
  list: readonly unknown[]
  pos: number
  min: number
  onChange: (next: unknown[]) => void
  ctx: StructuredContext
}): ReactElement {
  const t = TEXT[ctx.locale]
  const button = (action: string, name: string, sign: string, disabled: boolean, next: () => unknown[]) => (
    <button
      type="button"
      data-list-action={action}
      aria-label={`${name} #${pos + 1}`}
      disabled={ctx.readOnly || disabled}
      style={btnStyle}
      onClick={() => onChange(next())}
    >
      {sign}
    </button>
  )
  return (
    <span style={{ display: 'inline-flex', gap: 4 }}>
      {button('move-up', t.moveUp, '↑', pos === 0, () => moveListItem(list, pos, 'up'))}
      {button('move-down', t.moveDown, '↓', pos === list.length - 1, () => moveListItem(list, pos, 'down'))}
      {button('remove', t.remove, '×', list.length <= min, () => removeListItem(list, pos, min))}
    </span>
  )
}

type EditorProps = {
  schema: Json
  fieldKey: string
  value: unknown
  onChange: (next: unknown) => void
  idPrefix: string
  ctx: StructuredContext
  /** The page may leave this out: an emptied control removes it */
  optional?: boolean
}

function ListEditor({ schema, fieldKey, value, onChange, idPrefix, ctx }: EditorProps): ReactElement {
  const t = TEXT[ctx.locale]
  const items = schema.items ?? {}
  const list = Array.isArray(value) ? value : []
  const min = schema.minItems ?? 0
  const last = list.at(-1)
  // A new table row has as many cells as the row above it; the first one has two, like the headings a table starts with
  const cells = items.type === 'array' ? (Array.isArray(last) ? last.length : 2) : 0
  const fresh = cells > 0 ? Array.from({ length: cells }, () => startValue(items.items ?? {}, fieldKey, ctx)) : startValue(items, fieldKey, ctx)
  const inline = items.type === 'string' || textOrFactSpec(items) !== null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {stableListEntries(list, 'entry').map(({ item, key, pos }) => (
        <div key={key} style={inline ? { display: 'flex', alignItems: 'center', gap: 6 } : { ...cardStyle, background: 'var(--color-canvas)' }}>
          {inline ? null : (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontWeight: 500 }}>#{pos + 1}</span>
              <ListButtons list={list} pos={pos} min={min} onChange={onChange} ctx={ctx} />
            </div>
          )}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <ValueEditor
              schema={items}
              fieldKey={fieldKey}
              value={item}
              onChange={(next) => onChange(updateListItem(list, pos, next))}
              idPrefix={`${idPrefix}-${pos}`}
              ctx={ctx}
            />
          </div>
          {inline ? <ListButtons list={list} pos={pos} min={min} onChange={onChange} ctx={ctx} /> : null}
        </div>
      ))}
      <button
        type="button"
        data-list-action="add"
        disabled={ctx.readOnly || fresh === undefined || list.length >= (schema.maxItems ?? Number.POSITIVE_INFINITY)}
        style={btnSoftStyle}
        onClick={() => onChange(addListItem(list, structuredClone(fresh), schema.maxItems))}
      >
        {inline && fieldKey === 'rows' ? t.addCell : t.add}
      </button>
    </div>
  )
}

function KindEditor({ kinds, fieldKey, value, onChange, idPrefix, ctx }: Omit<EditorProps, 'schema'> & { kinds: Map<string, Json> }): ReactElement {
  const t = TEXT[ctx.locale]
  // A kind that still waits for its product or category stays here, not on the page
  const [waiting, setWaiting] = useState<Item | null>(null)
  const current = waiting ?? asItem(value)
  const kind = typeof current.kind === 'string' ? current.kind : ''
  const branch = kinds.get(kind)
  const open = [...kinds].filter(([name, schema]) => name === kind || !needsFact(schema))
  const take = (next: Item, schema: Json | undefined): void => {
    const ready = schema !== undefined && isComplete(schema, next)
    setWaiting(ready ? null : next)
    if (ready) onChange(next)
  }
  return (
    <>
      <label htmlFor={`${idPrefix}-kind`} style={labelStyle}>
        <span>{t.kind}</span>
        <select
          id={`${idPrefix}-kind`}
          data-kind-select="true"
          disabled={ctx.readOnly}
          style={inputStyle}
          value={kind}
          onChange={(e) => {
            const schema = kinds.get(e.target.value)
            const start: Item = { kind: e.target.value }
            for (const key of schema?.required ?? []) {
              if (key === 'kind' || pickerKind(key, ctx.blockType)) continue
              start[key] = startValue(schema?.properties?.[key] ?? {}, key, ctx)
            }
            take(start, schema)
          }}
        >
          {open.map(([name]) => (
            <option key={name} value={name}>
              {fieldLabel(`kind.${name}`, ctx.locale)}
            </option>
          ))}
        </select>
      </label>
      {branch ? (
        <ObjectEditor schema={branch} fieldKey={fieldKey} value={current} onChange={(next) => take(asItem(next), branch)} idPrefix={idPrefix} ctx={ctx} />
      ) : null}
      {waiting ? (
        <p role="status" data-waiting-for-choice="true" style={warnStyle}>
          {t.pickFirst}
        </p>
      ) : null}
      {open.length < kinds.size ? <p style={hintStyle}>{t.needsFact}</p> : null}
    </>
  )
}

function ObjectEditor({ schema, value, onChange, idPrefix, ctx }: EditorProps): ReactElement {
  const item = asItem(value)
  const required = new Set(schema.required ?? [])
  return (
    <>
      {Object.entries(schema.properties ?? {}).map(([key, sub]) => {
        // the kind is chosen above; a place for a fact shows only once a fact is bound there
        if (key === 'kind' && constOf(sub) !== undefined) return null
        if (isFactRefSchema(sub) && !isFactRefValue(item[key])) return null
        const kind = pickerKind(key, ctx.blockType)
        const set = (next: unknown): void => {
          if (kind && typeof next === 'string') onChange(withPicked(schema, item, key, next, kind, ctx))
          else if (next === undefined) onChange(Object.fromEntries(Object.entries(item).filter(([name]) => name !== key)))
          else onChange({ ...item, [key]: next })
        }
        return (
          <NamedValue
            key={key}
            schema={sub}
            fieldKey={key}
            value={item[key]}
            onChange={set}
            idPrefix={`${idPrefix}-${key}`}
            ctx={ctx}
            optional={!required.has(key)}
          />
        )
      })}
    </>
  )
}

/** A value under its name. Controls that carry their own label are not named twice. */
function NamedValue(props: EditorProps): ReactElement {
  const { schema, fieldKey, ctx, idPrefix } = props
  const name = fieldLabel(fieldKey, ctx.locale)
  if (pickerKind(fieldKey, ctx.blockType)) return <ValueEditor {...props} />
  const single = schema.type === 'string' || schema.type === 'number' || schema.type === 'integer' || textOrFactSpec(schema) || literalOptions(schema)
  return single ? (
    <label htmlFor={idPrefix} style={labelStyle}>
      <span>{name}</span>
      <ValueEditor {...props} />
    </label>
  ) : (
    <fieldset style={{ border: 0, margin: 0, padding: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <legend style={{ padding: 0, fontSize: 12, color: 'var(--color-ink-muted)' }}>{name}</legend>
      <ValueEditor {...props} />
    </fieldset>
  )
}

export function ValueEditor(props: EditorProps): ReactElement {
  const { schema, fieldKey, value, onChange, idPrefix, ctx, optional } = props
  const t = TEXT[ctx.locale]
  const own = { value, onChange, name: fieldKey, id: idPrefix, readOnly: ctx.readOnly } as unknown as Parameters<PlatformField['render']>[0]

  if (isFactRefValue(value) || isFactRefSchema(schema)) return makeFactField(ctx.locale, ctx.factValues).render(own) as ReactElement

  const picker = pickerKind(fieldKey, ctx.blockType)
  if (picker && schema.type === 'string') {
    const options = optionsOf(picker, ctx.choices)
    if (!options || options.length === 0) return <PickerNote kind={picker} ctx={ctx} />
    return (
      <ChoiceSelect
        id={idPrefix}
        label={fieldLabel(picker === 'product' ? 'productId' : 'categoryId', ctx.locale)}
        options={options}
        value={typeof value === 'string' ? value : ''}
        readOnly={ctx.readOnly}
        locale={ctx.locale}
        onPick={onChange}
      />
    )
  }
  if (fieldKey === 'productIds')
    return <ProductList key={idPrefix} value={value} onChange={onChange} max={schema.maxItems ?? 48} min={schema.minItems ?? 0} idPrefix={idPrefix} ctx={ctx} />

  const literals = literalOptions(schema)
  if (literals) {
    return (
      <select
        id={idPrefix}
        disabled={ctx.readOnly}
        style={inputStyle}
        value={value === undefined ? '' : String(value)}
        onChange={(e) => onChange(literals.find((option) => String(option) === e.target.value))}
      >
        {optional || value === undefined ? <option value="">{t.notSet}</option> : null}
        {literals.map((option) => (
          <option key={String(option)} value={String(option)}>
            {String(option)}
          </option>
        ))}
      </select>
    )
  }
  const image = isImageSchema(schema)
  if (image.match) {
    const allowClear = optional === true || image.nullable
    const field = makeImageField(ctx.locale, {
      allowClear,
      factualPhotoSlot: isFactualPhotoSlot({ blockType: ctx.blockType, fieldName: fieldKey }),
      mediaAssets: ctx.mediaAssets,
    })
    // the picture editor clears to null, which only a nullable picture takes
    return field.render({ ...own, onChange: (next: unknown) => onChange(next === null && !image.nullable ? undefined : next) }) as ReactElement
  }
  const embed = isEmbedSchema(schema)
  if (embed.match) return <VideoLink key={idPrefix} value={value} onChange={onChange} empty={embed.nullable ? null : undefined} idPrefix={idPrefix} ctx={ctx} />
  if (isLinkSchema(schema)) return makeLinkField(ctx.locale, { allowClear: optional === true, choices: ctx.choices }).render(own) as ReactElement
  if (isButtonSchema(schema)) return makeButtonField(ctx.locale, { allowClear: optional === true, choices: ctx.choices }).render(own) as ReactElement
  if (isRichTextSchema(schema)) return makeRichTextField(ctx.locale, ctx.factValues).render(own) as ReactElement
  const kinds = branchesBy(schema, 'kind')
  if (kinds) return <KindEditor key={idPrefix} kinds={kinds} fieldKey={fieldKey} value={value} onChange={onChange} idPrefix={idPrefix} ctx={ctx} />
  if (schema.type === 'array') return <ListEditor {...props} />
  if (schema.type === 'object') return <ObjectEditor {...props} />
  if (schema.type === 'boolean') {
    return (
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
        <input type="checkbox" disabled={ctx.readOnly} checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        <span>{t.yes}</span>
      </label>
    )
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    return (
      <input
        id={idPrefix}
        type="number"
        min={schema.minimum}
        max={schema.maximum}
        disabled={ctx.readOnly}
        style={inputStyle}
        value={typeof value === 'number' ? value : ''}
        onChange={(e) => {
          if (e.target.value === '') onChange(optional ? undefined : (schema.minimum ?? 0))
          else if (Number.isFinite(e.target.valueAsNumber)) onChange(e.target.valueAsNumber)
        }}
      />
    )
  }
  const words = textOrFactSpec(schema) ?? schema
  return (
    <input
      id={idPrefix}
      type="text"
      aria-label={fieldLabel(fieldKey, ctx.locale)}
      maxLength={words.maxLength}
      disabled={ctx.readOnly}
      style={inputStyle}
      value={typeof value === 'string' ? value : ''}
      onChange={(e) => onChange(e.target.value === '' && optional ? undefined : e.target.value)}
    />
  )
}

/** The sub-fields of a list entry that a text box cannot hold: writing words over a picture or a link breaks the save */
export function nestedFieldOf(itemSchema: Json, ctx: StructuredContext) {
  return ({
    propKey,
    item,
    onItemChange,
    readOnly,
    idPrefix,
  }: {
    propKey: string
    item: Item
    onItemChange: (next: Item) => void
    readOnly?: boolean
    idPrefix: string
  }): ReactElement | null => {
    const schema = itemSchema.properties?.[propKey]
    if (!schema) return null
    const kind = pickerKind(propKey, ctx.blockType)
    if (!kind && (schema.type === 'string' || textOrFactSpec(schema))) return null
    const set = (next: unknown): void => {
      if (kind && typeof next === 'string') onItemChange(withPicked(itemSchema, item, propKey, next, kind, ctx))
      else if (next === undefined) onItemChange(Object.fromEntries(Object.entries(item).filter(([key]) => key !== propKey)))
      else onItemChange({ ...item, [propKey]: next })
    }
    return (
      <NamedValue
        schema={schema}
        fieldKey={propKey}
        value={item[propKey]}
        onChange={set}
        idPrefix={idPrefix}
        ctx={{ ...ctx, readOnly }}
        optional={!(itemSchema.required ?? []).includes(propKey)}
      />
    )
  }
}

export function makeStructuredField(schema: Json, fieldKey: string, ctx: StructuredContext, opts: { optional?: boolean } = {}): PlatformField {
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: schema.type === 'array' ? 'list' : 'structured',
    render: ({ value, onChange, name, id, readOnly }) => {
      const locked = containsFact(value)
      return (
        <div data-field={name} data-kind="readonly-json" data-editor-kind={schema.type === 'array' ? 'list' : 'structured'} style={cardStyle}>
          {locked ? (
            <p data-facts-locked="true" style={hintStyle}>
              {TEXT[ctx.locale].locked}
            </p>
          ) : null}
          <ValueEditor
            schema={schema}
            fieldKey={fieldKey}
            value={value}
            onChange={onChange}
            idPrefix={id || name}
            ctx={{ ...ctx, readOnly: readOnly || locked }}
            optional={opts.optional}
          />
        </div>
      )
    },
  }
}
