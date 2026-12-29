'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, type MouseEvent, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { type StorageFull, storageFullFrom, storageFullText } from '@/lib/storage-full'
import { StorageSupportLink } from '@/lib/storage-support-link'
import type en from '../messages.en.json'
import { CROPS, type Crop, cropBox, makeRenditions } from '../renditions'

const field = 'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base text-ink sm:text-sm'
const check = 'flex min-h-11 items-center gap-2 text-sm text-ink'

interface Props {
  readonly copy: typeof en
  readonly assetId: string
  readonly width: number
  readonly height: number
  readonly focalX: number
  readonly focalY: number
  readonly rightsIssues: readonly string[]
  readonly locale: string
  readonly published: boolean
}

export function PhotoForm(props: Props) {
  const { copy, assetId } = props
  const router = useRouter()
  const [crop, setCrop] = useState<Crop>('original')
  const [focal, setFocal] = useState({ x: props.focalX, y: props.focalY })
  const [logo, setLogo] = useState(props.rightsIssues.includes('THIRD_PARTY_LOGO'))
  const [face, setFace] = useState(props.rightsIssues.includes('FACE'))
  const [logoNote, setLogoNote] = useState('')
  const [faceNote, setFaceNote] = useState('')
  const [attest, setAttest] = useState(false)
  const [state, setState] = useState<'idle' | 'busy' | 'failed' | 'note'>('idle')
  const [full, setFull] = useState<StorageFull | null>(null)
  const fullText = full ? storageFullText(props.locale, full) : null
  const url = `/api/merchant/assets/${assetId}/content`
  const endpoint = `/api/merchant/assets/${assetId}/publication`
  const box = cropBox(props.width, props.height, CROPS[crop], focal.x, focal.y)

  function pick(event: MouseEvent<HTMLButtonElement>) {
    // 键盘触发的点击没有坐标，改用下面的滑块
    if (event.detail === 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    setFocal({ x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height })
  }

  async function publish(event: FormEvent) {
    event.preventDefault()
    if ((logo && !logoNote.trim()) || (face && !faceNote.trim())) return setState('note')
    setState('busy')
    setFull(null)
    try {
      const renditions = await makeRenditions(url, crop, focal.x, focal.y)
      const res = await fetch(endpoint, {
        method: 'POST',
        mode: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attest,
          focalX: focal.x,
          focalY: focal.y,
          logoPermission: logo ? logoNote : null,
          faceConsent: face ? faceNote : null,
          renditions,
        }),
      })
      if (!res.ok) {
        const refused = storageFullFrom(await res.json().catch(() => null))
        setFull(refused)
        return setState(refused ? 'idle' : 'failed')
      }
    } catch {
      return setState('failed')
    }
    setState('idle')
    setAttest(false)
    router.refresh()
  }

  async function withdraw() {
    setState('busy')
    const res = await fetch(endpoint, { method: 'DELETE', mode: 'same-origin' }).catch(() => null)
    setState(res?.ok ? 'idle' : 'failed')
    router.refresh()
  }

  return (
    <form onSubmit={publish} className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <label className="block space-y-1 text-sm font-medium text-ink">
        {copy.crop}
        <select value={crop} onChange={(e) => setCrop(e.target.value as Crop)} className={field}>
          {(Object.keys(CROPS) as Crop[]).map((value) => (
            <option key={value} value={value}>
              {copy.crops[value]}
            </option>
          ))}
        </select>
      </label>
      {crop === 'original' ? null : (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-ink">{copy.focal}</legend>
          <button type="button" onClick={pick} className="relative block w-full max-w-sm cursor-crosshair">
            {/* biome-ignore lint/performance/noImgElement: 素材内容接口需要会话，不走 next/image */}
            <img src={url} alt={copy.preview} className="block w-full" />
            <span
              data-crop-box=""
              aria-hidden="true"
              className="pointer-events-none absolute border-2 border-brand shadow-[0_0_0_1px_white]"
              style={{
                left: `${(box.x / props.width) * 100}%`,
                top: `${(box.y / props.height) * 100}%`,
                width: `${(box.w / props.width) * 100}%`,
                height: `${(box.h / props.height) * 100}%`,
              }}
            />
          </button>
          {(['x', 'y'] as const).map((axis) => (
            <label key={axis} className={check}>
              {axis === 'x' ? copy.focalX : copy.focalY}
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(focal[axis] * 100)}
                onChange={(e) => setFocal({ ...focal, [axis]: Number(e.target.value) / 100 })}
                className="min-h-11 flex-1"
              />
            </label>
          ))}
        </fieldset>
      )}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">{copy.rightsTitle}</legend>
        <p className="text-sm text-ink-muted">{copy.detection}</p>
        <label className={check}>
          <input type="checkbox" checked={logo} onChange={(e) => setLogo(e.target.checked)} />
          {copy.hasLogo}
        </label>
        {logo ? (
          <input
            aria-label={copy.logoNote}
            placeholder={copy.logoNote}
            value={logoNote}
            maxLength={500}
            onChange={(e) => setLogoNote(e.target.value)}
            className={field}
          />
        ) : null}
        <label className={check}>
          <input type="checkbox" checked={face} onChange={(e) => setFace(e.target.checked)} />
          {copy.hasFace}
        </label>
        {face ? (
          <input
            aria-label={copy.faceNote}
            placeholder={copy.faceNote}
            value={faceNote}
            maxLength={500}
            onChange={(e) => setFaceNote(e.target.value)}
            className={field}
          />
        ) : null}
        <label className={`${check} font-medium`}>
          <input type="checkbox" required checked={attest} onChange={(e) => setAttest(e.target.checked)} />
          {copy.attest}
        </label>
      </fieldset>
      <p role="alert" className="text-sm text-danger">
        {state === 'failed' ? copy.failed : state === 'note' ? copy.needNote : fullText}
        <StorageSupportLink message={fullText} locale={props.locale} />
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={state === 'busy'}>
          {state === 'busy' ? copy.busy : props.published ? copy.update : copy.publish}
        </Button>
        {props.published ? (
          <Button type="button" variant="outline" className="min-h-11" disabled={state === 'busy'} onClick={() => void withdraw()}>
            {copy.withdraw}
          </Button>
        ) : null}
      </div>
    </form>
  )
}

export function AltForm({ copy, assetId, locale, alt }: { copy: typeof en; assetId: string; locale: keyof (typeof en)['altLocales']; alt: string }) {
  const router = useRouter()
  const id = useId()
  const [value, setValue] = useState(alt)
  const [state, setState] = useState<'idle' | 'saved' | 'failed'>('idle')

  async function save(event: FormEvent) {
    event.preventDefault()
    // 这个地址的读取路由只出 GET；带此标记的写入由 next.config 转给 /api/merchant/assets/[assetId]
    const res = await fetch(`/api/merchant/assets/${assetId}/alt/${locale}`, {
      method: 'PUT',
      mode: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'x-asset-alt-save': locale },
      body: JSON.stringify({ alt: value }),
    }).catch(() => null)
    setState(res?.ok ? 'saved' : 'failed')
    if (res?.ok) router.refresh()
  }

  return (
    <form onSubmit={save} className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {copy.altLocales[locale]}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={id}
          name={`alt-${locale}`}
          lang={locale}
          value={value}
          required
          maxLength={240}
          autoComplete="off"
          onChange={(e) => {
            setValue(e.target.value)
            setState('idle')
          }}
          className={`${field} flex-1`}
        />
        <Button type="submit" variant="outline" className="min-h-11">
          {copy.saveAlt}
        </Button>
      </div>
      <p role="status" className={state === 'failed' ? 'text-xs text-danger' : 'text-xs text-ok'}>
        {state === 'saved' ? copy.saved : state === 'failed' ? copy.altFailed : ''}
      </p>
    </form>
  )
}
