'use client'
// 素材库的客户端部件（Figma D11）：素材详情抽屉（替代文本、焦点与标签、权利确认、派生文件与字幕、挂到产品、改标来源、删除）。
// 结果用 aria-live 播报；抽屉由 Radix Dialog 管焦点，关闭时回到列表地址（?asset= 去掉）。
import { Check, Link2, ShieldCheck, Trash2, Unlink } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { type ReactNode, useActionState, useEffect, useId, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input, Label, Select, Textarea } from '@/components/ui/field'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import {
  type AssetFormState,
  altTextAction,
  attachAction,
  confirmRightsAction,
  confirmSubtitleAction,
  deleteAssetAction,
  detachAction,
  setOriginAction,
  updateAssetAction,
} from './actions'

function Result({ state, okText }: { state: AssetFormState; okText?: string }) {
  const t = useTranslations()
  return (
    <p role="status" aria-live="polite" className="min-h-4 text-xs">
      {state.error ? (
        <span className="text-danger">{t(`errors.${state.error === 'unknown' ? 'internal' : state.error}`)}</span>
      ) : state.ok ? (
        <span className="text-ok">{okText ?? t('assets.saved')}</span>
      ) : null}
    </p>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid gap-2 border-t border-line pt-3 text-sm">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

export interface DrawerAsset {
  id: string
  fileName: string
  kind: string
  origin: string
  meta: { label: string; value: string }[]
  altText: Record<string, string>
  focal: { x: number; y: number } | null
  tags: string[]
  galleryGroup: string | null
  rightsNote: string | null
  rightsIssues: string[]
  rightsPending: boolean
  rights: { id: string; text: string }[]
  renditions: { id: string; text: string; subtitle: boolean; confirmed: boolean }[]
  usages: { key: string; text: string; productId: string | null }[]
  duplicates: { id: string; fileName: string; reason: string; href: string }[]
  canWrite: boolean
  canBeMain: boolean
  canDelete: boolean
}

export function AssetDrawer({
  asset,
  closeHref,
  locales,
  products,
  galleryGroups,
  roles,
}: {
  asset: DrawerAsset
  closeHref: string
  locales: { code: string; label: string }[]
  products: { id: string; name: string; variants: { id: string; modelNo: string }[] }[]
  galleryGroups: readonly string[]
  roles: readonly string[]
}) {
  const t = useTranslations('assets')
  const tc = useTranslations('common')
  const router = useRouter()
  return (
    <Sheet open onOpenChange={(o) => (o ? null : router.push(closeHref))}>
      <SheetContent closeLabel={tc('close')} className="w-full max-w-none gap-4 overflow-y-auto p-5 sm:max-w-xl">
        <div className="pr-8">
          <SheetTitle className="break-all text-lg font-semibold">{asset.fileName}</SheetTitle>
          <SheetDescription className="mt-1 flex flex-wrap gap-1.5 text-sm text-ink-muted">
            <Badge tone={asset.origin === 'UPLOADED' ? 'neutral' : asset.origin === 'LICENSED_STOCK' ? 'info' : 'warn'}>{t(`origin.${asset.origin}`)}</Badge>
            <Badge dot={false}>{t(`kind.${asset.kind}`)}</Badge>
            {asset.rightsPending ? <Badge tone="danger">{t('rightsPending')}</Badge> : null}
          </SheetDescription>
        </div>

        <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-sm">
          {asset.meta.map((m) => (
            <div key={m.label} className="contents">
              <dt className="text-ink-muted">{m.label}</dt>
              <dd className="break-all">{m.value}</dd>
            </div>
          ))}
        </dl>

        <Section title={t('altText')}>
          <p className="text-xs text-ink-subtle">{t('altHint')}</p>
          <AltTextEditor asset={asset} locales={locales} />
        </Section>

        <Section title={t('details')}>
          {asset.canWrite ? <DetailsForm asset={asset} galleryGroups={galleryGroups} /> : <p>{asset.tags.length > 0 ? asset.tags.join('、') : t('noTags')}</p>}
        </Section>

        <Section title={t('rights')}>
          {asset.rightsIssues.length > 0 ? (
            <p className={asset.rightsPending ? 'rounded-[var(--radius-control)] bg-warn-soft p-2 text-xs text-warn' : 'text-xs text-ink-muted'}>
              {t('rightsIssues', { list: asset.rightsIssues.map((x) => t(`issue.${x}`)).join('、') })}
              {asset.rightsPending ? ` ${t('rightsBlock')}` : ` ${t('rightsDone')}`}
            </p>
          ) : null}
          {asset.rights.length > 0 ? (
            <ul className="grid gap-1 text-xs text-ink-muted">
              {asset.rights.map((r) => (
                <li key={r.id} className="flex items-start gap-1.5">
                  <ShieldCheck aria-hidden="true" size={14} className="mt-0.5 shrink-0 text-ok" />
                  {r.text}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-ink-muted">{t('noRights')}</p>
          )}
          {asset.canWrite ? <RightsForm id={asset.id} /> : null}
        </Section>

        <Section title={t('usages')}>
          {asset.usages.length === 0 ? (
            <p className="text-xs text-ink-muted">{t('unused')}</p>
          ) : (
            <ul className="grid gap-1">
              {asset.usages.map((u) => (
                <li key={u.key} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words">{u.text}</span>
                  {asset.canWrite && u.productId ? <DetachButton id={asset.id} productId={u.productId} label={u.text} /> : null}
                </li>
              ))}
            </ul>
          )}
          {asset.canWrite ? <AttachForm asset={asset} products={products} roles={roles} /> : null}
        </Section>

        {asset.renditions.length > 0 ? (
          <Section title={t('renditions')}>
            <ul className="grid gap-1 text-xs">
              {asset.renditions.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span>{r.text}</span>
                  {r.subtitle ? (
                    r.confirmed ? (
                      <Badge tone="ok">{t('subtitleConfirmed')}</Badge>
                    ) : asset.canWrite ? (
                      <SubtitleButton id={r.id} label={r.text} />
                    ) : (
                      <Badge tone="warn">{t('subtitlePending')}</Badge>
                    )
                  ) : null}
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        {asset.duplicates.length > 0 ? (
          <Section title={t('duplicates')}>
            <ul className="grid gap-1 text-xs">
              {asset.duplicates.map((d) => (
                <li key={d.id}>
                  <a href={d.href} className="text-brand underline-offset-2 hover:underline">
                    {d.fileName}
                  </a>{' '}
                  <span className="text-ink-muted">· {t(`dup.${d.reason}`)}</span>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        {asset.canWrite ? (
          <Section title={t('manage')}>
            {asset.origin === 'UPLOADED' ? <OriginForm id={asset.id} /> : <p className="text-xs text-ink-muted">{t('originFixed')}</p>}
            <DeleteForm id={asset.id} disabled={!asset.canDelete} closeHref={closeHref} />
          </Section>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

function AltTextEditor({ asset, locales }: { asset: DrawerAsset; locales: { code: string; label: string }[] }) {
  const t = useTranslations('assets')
  const present = locales.filter((l) => asset.altText[l.code] !== undefined)
  const missing = locales.filter((l) => asset.altText[l.code] === undefined)
  const [extra, setExtra] = useState<string>('')
  const rows = extra ? [...present, ...locales.filter((l) => l.code === extra)] : present
  if (!asset.canWrite) {
    return present.length === 0 ? (
      <p className="text-xs text-warn">{t('noAlt')}</p>
    ) : (
      <dl className="grid grid-cols-[5rem_minmax(0,1fr)] gap-1 text-sm">
        {present.map((l) => (
          <div key={l.code} className="contents">
            <dt className="text-ink-muted">{l.label}</dt>
            <dd>{asset.altText[l.code]}</dd>
          </div>
        ))}
      </dl>
    )
  }
  return (
    <div className="grid gap-2">
      {rows.length === 0 ? <p className="text-xs text-warn">{t('noAlt')}</p> : null}
      {rows.map((l) => (
        <AltRow key={l.code} id={asset.id} locale={l} value={asset.altText[l.code] ?? ''} />
      ))}
      {missing.length > 0 ? (
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Label htmlFor={`alt-add-${asset.id}`}>{t('addLocale')}</Label>
            <Select id={`alt-add-${asset.id}`} value={extra} onChange={(e) => setExtra(e.currentTarget.value)}>
              <option value="">{t('chooseLocale')}</option>
              {missing.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </Select>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function AltRow({ id, locale, value }: { id: string; locale: { code: string; label: string }; value: string }) {
  const t = useTranslations('assets')
  const uid = useId()
  const [state, action, pending] = useActionState(altTextAction, {})
  return (
    <form action={action} className="grid gap-1">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="locale" value={locale.code} />
      <Label htmlFor={uid}>{locale.label}</Label>
      <div className="flex gap-2">
        <Input id={uid} name="text" maxLength={250} defaultValue={value} placeholder={t('altPlaceholder')} className="min-w-0 flex-1" />
        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {t('save')}
        </Button>
      </div>
      <Result state={state} />
    </form>
  )
}

function DetailsForm({ asset, galleryGroups }: { asset: DrawerAsset; galleryGroups: readonly string[] }) {
  const t = useTranslations('assets')
  const uid = useId()
  const [state, action, pending] = useActionState(updateAssetAction, {})
  return (
    <form action={action} className="grid gap-3">
      <input type="hidden" name="id" value={asset.id} />
      <div>
        <Label htmlFor={`${uid}-tags`}>{t('tags')}</Label>
        <Input id={`${uid}-tags`} name="tags" defaultValue={asset.tags.join(', ')} aria-describedby={`${uid}-tags-hint`} autoComplete="off" />
        <p id={`${uid}-tags-hint`} className="mt-1 text-xs text-ink-subtle">
          {t('tagsHint')}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <Label htmlFor={`${uid}-group`}>{t('galleryGroup')}</Label>
          <Select id={`${uid}-group`} name="galleryGroup" defaultValue={asset.galleryGroup ?? ''}>
            <option value="">{t('noGroup')}</option>
            {galleryGroups.map((g) => (
              <option key={g} value={g}>
                {t(`group.${g}`)}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor={`${uid}-fx`}>{t('focalX')}</Label>
          <Input id={`${uid}-fx`} name="focalX" inputMode="decimal" defaultValue={asset.focal ? String(asset.focal.x) : ''} placeholder="0.5" />
        </div>
        <div>
          <Label htmlFor={`${uid}-fy`}>{t('focalY')}</Label>
          <Input id={`${uid}-fy`} name="focalY" inputMode="decimal" defaultValue={asset.focal ? String(asset.focal.y) : ''} placeholder="0.5" />
        </div>
      </div>
      <p className="-mt-2 text-xs text-ink-subtle">{t('focalHint')}</p>
      <div>
        <Label htmlFor={`${uid}-note`}>{t('rightsNote')}</Label>
        <Textarea id={`${uid}-note`} name="rightsNote" maxLength={500} defaultValue={asset.rightsNote ?? ''} />
      </div>
      <div className="flex items-center justify-between gap-2">
        <Result state={state} />
        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {t('save')}
        </Button>
      </div>
    </form>
  )
}

function RightsForm({ id }: { id: string }) {
  const t = useTranslations('assets')
  const uid = useId()
  const [kind, setKind] = useState('LOGO_PERMISSION')
  const [state, action, pending] = useActionState(confirmRightsAction, {})
  const stock = kind === 'STOCK_LICENSE'
  return (
    <details className="rounded-[var(--radius-card)] border border-line p-3">
      <summary className="cursor-pointer text-sm font-medium">{t('confirmRights')}</summary>
      <form action={action} className="mt-3 grid gap-3">
        <input type="hidden" name="id" value={id} />
        <div>
          <Label htmlFor={`${uid}-kind`}>{t('rightsKind')}</Label>
          <Select id={`${uid}-kind`} name="kind" value={kind} onChange={(e) => setKind(e.currentTarget.value)}>
            {['LOGO_PERMISSION', 'PORTRAIT_CONSENT', 'STOCK_LICENSE'].map((k) => (
              <option key={k} value={k}>
                {t(`rightsKinds.${k}`)}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${uid}-licensor`}>{t('licensor')}</Label>
            <Input id={`${uid}-licensor`} name="licensor" maxLength={200} required={stock} />
          </div>
          <div>
            <Label htmlFor={`${uid}-ref`}>{t('licenseRef')}</Label>
            <Input id={`${uid}-ref`} name="licenseRef" maxLength={200} required={stock} />
          </div>
          <div>
            <Label htmlFor={`${uid}-scope`}>{t('scope')}</Label>
            <Input id={`${uid}-scope`} name="scope" maxLength={500} />
          </div>
          <div>
            <Label htmlFor={`${uid}-vu`}>{t('validUntil')}</Label>
            <Input id={`${uid}-vu`} name="validUntil" type="date" />
          </div>
        </div>
        <div>
          <Label htmlFor={`${uid}-note`}>{t('note')}</Label>
          <Input id={`${uid}-note`} name="note" maxLength={500} />
        </div>
        <p className="text-xs text-ink-subtle">{t('rightsDeclare')}</p>
        <div className="flex items-center justify-between gap-2">
          <Result state={state} okText={t('rightsSaved')} />
          <Button type="submit" size="sm" disabled={pending}>
            <ShieldCheck aria-hidden="true" size={14} />
            {t('confirmRights')}
          </Button>
        </div>
      </form>
    </details>
  )
}

function AttachForm({
  asset,
  products,
  roles,
}: {
  asset: DrawerAsset
  products: { id: string; name: string; variants: { id: string; modelNo: string }[] }[]
  roles: readonly string[]
}) {
  const t = useTranslations('assets')
  const uid = useId()
  const [productId, setProductId] = useState(products[0]?.id ?? '')
  const [state, action, pending] = useActionState(attachAction, {})
  const variants = products.find((p) => p.id === productId)?.variants ?? []
  if (products.length === 0) return <p className="text-xs text-ink-muted">{t('noProducts')}</p>
  return (
    <details className="rounded-[var(--radius-card)] border border-line p-3">
      <summary className="cursor-pointer text-sm font-medium">{t('attach')}</summary>
      <form action={action} className="mt-3 grid gap-3">
        <input type="hidden" name="id" value={asset.id} />
        <div>
          <Label htmlFor={`${uid}-p`}>{t('product')}</Label>
          <Select id={`${uid}-p`} name="productId" value={productId} onChange={(e) => setProductId(e.currentTarget.value)}>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${uid}-v`}>{t('variant')}</Label>
            <Select id={`${uid}-v`} name="variantId" defaultValue="">
              <option value="">{t('allVariants')}</option>
              {variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.modelNo}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor={`${uid}-r`}>{t('role')}</Label>
            <Select id={`${uid}-r`} name="role" defaultValue={asset.canBeMain ? 'MAIN' : 'GALLERY'} aria-describedby={`${uid}-r-hint`}>
              {roles.map((r) => (
                <option key={r} value={r} disabled={(r === 'MAIN' && !asset.canBeMain) || (r === 'CERTIFICATE' && asset.origin !== 'UPLOADED')}>
                  {t(`roles.${r}`)}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <p id={`${uid}-r-hint`} className="text-xs text-ink-subtle">
          {asset.canBeMain ? t('mainReplaces') : t('cannotBeMain')}
        </p>
        {asset.rightsPending ? <p className="text-xs text-warn">{t('rightsBlock')}</p> : null}
        <div className="flex items-center justify-between gap-2">
          <Result state={state} okText={t('attached')} />
          <Button type="submit" size="sm" disabled={pending || asset.rightsPending}>
            <Link2 aria-hidden="true" size={14} />
            {t('attach')}
          </Button>
        </div>
      </form>
    </details>
  )
}

function DetachButton({ id, productId, label }: { id: string; productId: string; label: string }) {
  const t = useTranslations('assets')
  const [state, action, pending] = useActionState(detachAction, {})
  return (
    <form action={action} className="flex items-center gap-1">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="productId" value={productId} />
      <Button type="submit" variant="ghost" size="sm" disabled={pending} aria-label={`${t('detach')} ${label}`} className="text-danger">
        <Unlink aria-hidden="true" size={14} />
        {t('detach')}
      </Button>
      {state.error ? <Result state={state} /> : null}
    </form>
  )
}

function SubtitleButton({ id, label }: { id: string; label: string }) {
  const t = useTranslations('assets')
  const [state, action, pending] = useActionState(confirmSubtitleAction, {})
  return (
    <form action={action} className="flex items-center gap-1">
      <input type="hidden" name="renditionId" value={id} />
      <Button type="submit" variant="outline" size="sm" disabled={pending} aria-label={`${t('confirmSubtitle')} ${label}`}>
        <Check aria-hidden="true" size={14} />
        {t('confirmSubtitle')}
      </Button>
      {state.error ? <Result state={state} /> : null}
    </form>
  )
}

function OriginForm({ id }: { id: string }) {
  const t = useTranslations('assets')
  const uid = useId()
  const [origin, setOrigin] = useState('AI_EDITED')
  const [state, action, pending] = useActionState(setOriginAction, {})
  const ai = origin !== 'LICENSED_STOCK'
  return (
    <details className="rounded-[var(--radius-card)] border border-line p-3">
      <summary className="cursor-pointer text-sm font-medium">{t('relabel')}</summary>
      <form action={action} className="mt-3 grid gap-3">
        <input type="hidden" name="id" value={id} />
        <p className="text-xs text-ink-subtle">{t('relabelHint')}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${uid}-o`}>{t('newOrigin')}</Label>
            <Select id={`${uid}-o`} name="origin" value={origin} onChange={(e) => setOrigin(e.currentTarget.value)}>
              {['AI_EDITED', 'AI_GENERATED', 'LICENSED_STOCK'].map((o) => (
                <option key={o} value={o}>
                  {t(`origin.${o}`)}
                </option>
              ))}
            </Select>
          </div>
          {ai ? (
            <div>
              <Label htmlFor={`${uid}-m`}>{t('aiModel')}</Label>
              <Input id={`${uid}-m`} name="aiModel" maxLength={100} required />
            </div>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-2">
          <Result state={state} />
          <Button type="submit" variant="outline" size="sm" disabled={pending}>
            {t('relabel')}
          </Button>
        </div>
      </form>
    </details>
  )
}

function DeleteForm({ id, disabled, closeHref }: { id: string; disabled: boolean; closeHref: string }) {
  const t = useTranslations('assets')
  const router = useRouter()
  const [state, action, pending] = useActionState(deleteAssetAction, {})
  useEffect(() => {
    if (state.ok) router.push(closeHref)
  }, [state, closeHref, router])
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm(t('deleteConfirm'))) e.preventDefault()
      }}
      className="flex flex-wrap items-center justify-between gap-2"
    >
      <input type="hidden" name="id" value={id} />
      <p className="text-xs text-ink-subtle">{disabled ? t('deleteInUse') : t('deleteHint')}</p>
      <Button type="submit" variant="outline" size="sm" disabled={pending || disabled} className="text-danger">
        <Trash2 aria-hidden="true" size={14} />
        {t('delete')}
      </Button>
      <Result state={state} />
    </form>
  )
}
