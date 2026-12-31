'use client'
// Click to edit, for the full-window editor: wrapped around the canvas, it lets a click on words type over them, and a click
// on a picture or a product choose another one. Every change goes through Puck, so undo, autosave and publish see it.
import { STARTER_CC0_MEDIA, starterCc0ById, starterCc0Label } from '@platform/renderer/example-content'
import { createUsePuck, useGetPuck } from '@puckeditor/core'
import { Command } from 'cmdk'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { editorPhotosAction } from '@/app/editor/photo-actions'
import { Dialog } from '@/components/ui/dialog'
import { PaletteInput } from '@/components/ui/palette-input'
import { type CanvasBlock, type CanvasEdit, CanvasEditContext } from './canvas-html.tsx'
import { type EditorPlaceProps, useEditorWindow } from './editor-window-context.tsx'
import { type EditorMediaAsset, evaluateFactualPhotoSelection, isFactualPhotoSlot, NOT_APPROVED_COPY } from './factual-photo-guard.ts'
import type { EditorLocale } from './fields.tsx'
import { applyPropEdit, type PropPath, valueAt } from './inline-edit.ts'
import { altAfterChange } from './picture-places.ts'
import { useCanvasProducts } from './storefront-block.tsx'

const COPY = {
  en: {
    picture: 'Choose a picture',
    product: 'Choose a product',
    productHint: 'Only products that are live on your website are here.',
    productDetails: 'Change a product’s name, picture or price',
    search: 'Search by name',
    noMatch: 'Nothing has that name.',
    noPictures: 'You have no pictures yet.',
    noProducts: 'You have no live products yet.',
    upload: 'Upload a new picture',
    current: 'In use',
    starterNote: 'Built-in B2B scene (CC0)',
    loading: 'Loading…',
    failed: 'Your pictures could not be loaded.',
    retry: 'Try again',
    close: 'Close',
    empty: 'This text cannot be empty.',
    refused: 'This could not be changed here. Use the settings on the right.',
    fact: 'This comes from your confirmed facts, so it can only be changed there.',
    ownList: 'This section now shows the products you choose. New products no longer appear in it by themselves.',
  },
  'zh-CN': {
    picture: '选择图片',
    product: '选择产品',
    productHint: '这里只有网站上已上架的产品。',
    productDetails: '修改产品的名称、图片或价格',
    search: '按名称搜索',
    noMatch: '没有这个名称。',
    noPictures: '还没有图片。',
    noProducts: '还没有已上架的产品。',
    upload: '上传新图片',
    current: '正在使用',
    starterNote: '内置行业场景图（CC0）',
    loading: '正在读取…',
    failed: '没能读取你的图片。',
    retry: '重试',
    close: '关闭',
    empty: '这段文字不能为空。',
    refused: '这里改不了，请用右侧的设置修改。',
    fact: '这是已确认的事实，只能到事实账本里修改。',
    ownList: '这个区域现在只显示你挑选的产品，以后新上架的产品不会自动出现在这里。',
  },
} as const satisfies Record<EditorLocale, Record<string, string>>

type Asking = { kind: 'picture'; block: CanvasBlock; path: PropPath } | { kind: 'product'; block: CanvasBlock; shown: readonly string[]; index: number }

/** The canvas goes in `children` (`Puck.Preview`) */
export function CanvasClickEdit({ uiLocale, contentLocale, canEdit, children }: EditorPlaceProps & { children: ReactNode }): ReactNode {
  const t = COPY[uiLocale]
  const [usePuck] = useState(() => createUsePuck())
  const editing = usePuck((s) => s.appState.ui.previewMode) !== 'interactive' && canEdit
  const getPuck = useGetPuck()
  const notify = useEditorWindow()?.notify
  const [asking, setAsking] = useState<Asking | null>(null)

  /** The block's properties as the page holds them now, which may be newer than the ones that were clicked */
  const propsNow = (block: CanvasBlock) => (getPuck().getSelectorForId(block.id) ? getPuck().getItemById(block.id)?.props : undefined)

  const change = (block: CanvasBlock, path: PropPath, value: unknown): boolean => {
    const { dispatch, getItemById, getSelectorForId } = getPuck()
    const at = getSelectorForId(block.id)
    const item = at && getItemById(block.id)
    // deleted in the meantime
    if (!at || !item) return false
    const result = applyPropEdit(block.def, item.props, path, value)
    if (!result.ok) {
      notify?.(t[result.reason], 'danger')
      return false
    }
    dispatch({ type: 'replace', destinationIndex: at.index, destinationZone: at.zone, data: { ...item, props: result.props as typeof item.props } })
    return true
  }

  const latest = useRef({ change, explain: () => {} })
  latest.current = { change, explain: () => notify?.(t.fact, 'info') }
  // one value for as long as editing is on, so the blocks are not drawn again with every change
  const edit = useMemo<CanvasEdit | null>(
    () =>
      editing
        ? {
            locale: uiLocale,
            changeText: (block, path, words) => void latest.current.change(block, path, words),
            choosePicture: (block, path) => setAsking({ kind: 'picture', block, path }),
            chooseProduct: (block, shown, index) => setAsking({ kind: 'product', block, shown, index }),
            explainFact: () => latest.current.explain(),
          }
        : null,
    [editing, uiLocale],
  )

  const takePicture = (block: CanvasBlock, path: PropPath, photo: EditorMediaAsset): void => {
    const before = valueAt(propsNow(block), path) as { alt?: string } | undefined
    // the locked c3 click-to-edit test: here a photo of the library that nobody described keeps the words of the place
    const picked = photo.alt || starterCc0ById(photo.assetId) ? photo : { assetId: photo.assetId, alt: before?.alt }
    change(block, path, { ...before, assetId: photo.assetId, alt: altAfterChange(before, picked, contentLocale) })
  }

  const takeProduct = ({ block, shown, index }: Extract<Asking, { kind: 'product' }>, picked: string): void => {
    const props = propsNow(block)
    const old = shown[index]
    if (!props || picked === old) return
    const direct = Array.isArray(props.productIds)
    const source = props.source as { kind?: string; productIds?: string[] } | undefined
    const own: readonly string[] | undefined = direct ? props.productIds : source?.kind === 'manual' ? source.productIds : undefined
    // a product that is already in the section changes places with the one that was clicked
    const productIds = (own ?? shown).map((id) => (id === old ? picked : id === picked ? old : id))
    const done = change(block, [direct ? 'productIds' : 'source'], direct ? productIds : { kind: 'manual', productIds })
    if (done && !own) notify?.(t.ownList, 'info')
  }

  return (
    <CanvasEditContext.Provider value={edit}>
      {children}
      {asking?.kind === 'picture' ? (
        <PictureChoice
          locale={uiLocale}
          contentLocale={contentLocale}
          current={String(valueAt(asking.block.props, [...asking.path, 'assetId']) ?? '')}
          realPhotosOnly={isFactualPhotoSlot({
            blockType: asking.block.def.type,
            fieldName: asking.path.filter((part): part is string => typeof part === 'string').join('.') || String(asking.path[0] ?? ''),
          })}
          onPick={(photo) => takePicture(asking.block, asking.path, photo)}
          onClose={() => setAsking(null)}
        />
      ) : null}
      {asking?.kind === 'product' ? (
        <ProductChoice locale={uiLocale} current={asking.shown[asking.index] ?? ''} onPick={(id) => takeProduct(asking, id)} onClose={() => setAsking(null)} />
      ) : null}
    </CanvasEditContext.Provider>
  )
}

interface Tile {
  readonly id: string
  readonly name: string
  readonly picture: string | null | undefined
  readonly note?: string
  readonly off?: boolean
}

/** Pictures large enough to choose by looking, with a search for whoever has many. The list and its keys are cmdk's. */
function Tiles({
  locale,
  tiles,
  current,
  none,
  onPick,
}: {
  locale: EditorLocale
  tiles: readonly Tile[]
  current: string
  none: string
  onPick: (id: string) => void
}): ReactNode {
  const t = COPY[locale]
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  if (tiles.length === 0) return <p className="py-6 text-center text-sm text-ink-muted">{none}</p>
  const wanted = query.trim().toLowerCase()
  const matching = tiles.filter((tile) => tile.name.toLowerCase().includes(wanted))
  return (
    <Command shouldFilter={false} defaultValue={current} className="flex flex-col gap-3">
      <PaletteInput
        ref={search}
        value={query}
        onValueChange={setQuery}
        placeholder={t.search}
        aria-label={t.search}
        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
      />
      <Command.List>
        {matching.length === 0 ? <p className="py-6 text-center text-sm text-ink-muted">{t.noMatch}</p> : null}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {matching.map((tile) => (
            <Command.Item
              key={tile.id}
              value={tile.id}
              disabled={tile.off}
              data-tile={tile.id}
              onSelect={() => onPick(tile.id)}
              className="flex min-w-0 cursor-pointer flex-col gap-2 rounded-[var(--radius-control)] border-2 border-line p-2 text-sm text-ink data-[disabled=true]:cursor-not-allowed data-[selected=true]:border-brand data-[disabled=true]:opacity-45"
            >
              {tile.picture ? (
                // biome-ignore lint/performance/noImgElement: a signed-in, per-tenant file the image optimizer cannot read
                <img src={tile.picture} alt="" loading="lazy" className="aspect-[4/3] w-full rounded-[4px] bg-surface-muted object-cover" />
              ) : (
                <span aria-hidden="true" className="aspect-[4/3] w-full rounded-[4px] bg-surface-muted" />
              )}
              <span className="truncate">{tile.name}</span>
              {tile.id === current ? <span className="text-xs text-brand">{t.current}</span> : null}
              {tile.note ? <span className="text-xs text-ink-muted">{tile.note}</span> : null}
            </Command.Item>
          ))}
        </div>
      </Command.List>
    </Command>
  )
}

const LINK = 'inline-flex min-h-11 items-center text-sm text-brand underline'

function PictureChoice({
  locale,
  contentLocale,
  current,
  realPhotosOnly,
  onPick,
  onClose,
}: {
  locale: EditorLocale
  contentLocale: EditorLocale
  current: string
  /** the place shows a product or the factory, so a generated picture may not go there */
  realPhotosOnly: boolean
  onPick: (photo: EditorMediaAsset) => void
  onClose: () => void
}): ReactNode {
  const t = COPY[locale]
  const [photos, setPhotos] = useState<readonly EditorMediaAsset[] | null>()
  const [load, setLoad] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `load` asks for the list again
  useEffect(() => {
    let wanted = true
    editorPhotosAction(contentLocale).then(
      (list) => wanted && setPhotos(list),
      () => wanted && setPhotos(null),
    )
    return () => {
      wanted = false
    }
  }, [contentLocale, load])
  useEffect(() => {
    // back from uploading in the other tab
    const again = (): void => setLoad((n) => n + 1)
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [])

  const tiles = (photos ?? []).map((photo): Tile => {
    const decision = evaluateFactualPhotoSelection({ factualPhotoSlot: realPhotosOnly, asset: photo, locale, surface: 'desktop' })
    const words = NOT_APPROVED_COPY[locale]
    const note = !decision.allowed ? decision.detail : photo.publicReady === false ? words[photo.cannotUse ? 'cannotLabel' : 'label'] : undefined
    return {
      id: photo.assetId,
      name: photo.label || photo.alt || '',
      picture: photo.thumbnailUrl,
      note,
      off: !decision.allowed || photo.cannotUse !== undefined,
    }
  })
  const cc0Assets: EditorMediaAsset[] = realPhotosOnly
    ? []
    : STARTER_CC0_MEDIA.map((item) => ({
        assetId: item.assetId,
        label: starterCc0Label(item, contentLocale),
        alt: starterCc0Label(item, contentLocale),
        origin: 'STOCK_LICENSED',
        isFactualDepiction: false,
        publicReady: true,
        thumbnailUrl: item.publicPath,
      }))
  const cc0Tiles: Tile[] = cc0Assets.map((asset) => ({
    id: asset.assetId,
    name: asset.label ?? '',
    picture: asset.thumbnailUrl,
    note: t.starterNote,
    off: false,
  }))
  // what cannot be used is still there, after what can
  const sorted = [...tiles.filter((tile) => !tile.off), ...cc0Tiles, ...tiles.filter((tile) => tile.off)]

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t.picture}
      closeLabel={t.close}
      className="w-[min(44rem,calc(100vw-1.5rem))]"
      footer={
        <a href="/assets/upload" target="_blank" rel="noopener" className={LINK}>
          {t.upload}
        </a>
      }
    >
      {photos === undefined ? <p role="status">{t.loading}</p> : null}
      {photos === null ? (
        <div role="alert" className="flex items-center gap-3 text-sm text-danger">
          {t.failed}
          <button type="button" onClick={() => setLoad((n) => n + 1)} className={LINK}>
            {t.retry}
          </button>
        </div>
      ) : null}
      {photos ? (
        <Tiles
          locale={locale}
          tiles={sorted}
          current={current}
          none={t.noPictures}
          onPick={(id) => {
            const photo = photos.find((one) => one.assetId === id) ?? cc0Assets.find((one) => one.assetId === id)
            if (photo && id !== current) {
              const decision = evaluateFactualPhotoSelection({ factualPhotoSlot: realPhotosOnly, asset: photo, locale, surface: 'desktop' })
              if (decision.allowed) onPick(photo)
            }
            onClose()
          }}
        />
      ) : null}
    </Dialog>
  )
}

function ProductChoice({
  locale,
  current,
  onPick,
  onClose,
}: {
  locale: EditorLocale
  current: string
  onPick: (id: string) => void
  onClose: () => void
}): ReactNode {
  const t = COPY[locale]
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t.product}
      description={t.productHint}
      closeLabel={t.close}
      className="w-[min(44rem,calc(100vw-1.5rem))]"
      footer={
        <a href="/products" target="_blank" rel="noopener" className={LINK}>
          {t.productDetails}
        </a>
      }
    >
      <Tiles
        locale={locale}
        tiles={useCanvasProducts()}
        current={current}
        none={t.noProducts}
        onPick={(id) => {
          onPick(id)
          onClose()
        }}
      />
    </Dialog>
  )
}
