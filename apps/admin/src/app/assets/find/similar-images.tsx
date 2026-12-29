'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { OriginalFile } from '@/server/source-originals'
import type originals from '../originals/messages.en.json'
import { OriginalsList } from '../originals/originals-list'
import { contentUrl } from './content-url'
import type en from './messages.en.json'
import { differenceHash, similarGroups } from './similar'

interface Image {
  readonly id: string
  readonly sourceFileId: string | null
  readonly fileName: string
  readonly sizeBytes: number
  readonly createdAtIso: string
}

async function hashOf(url: string): Promise<boolean[]> {
  const image = new window.Image()
  image.src = url
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = 9
  canvas.height = 8
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('no canvas')
  // 透明底按白底比较
  context.fillStyle = 'white'
  context.fillRect(0, 0, 9, 8)
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, 9, 8)
  return differenceHash(context.getImageData(0, 0, 9, 8).data)
}

export function SimilarImages(props: { copy: typeof en; originalsCopy: typeof originals; images: readonly Image[]; canDelete: boolean; locale: string }) {
  const { copy, images } = props
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ hashes: ReadonlyMap<string, boolean[]>; skipped: number } | null>(null)

  async function run() {
    setBusy(true)
    const hashes = new Map<string, boolean[]>()
    let skipped = 0
    for (const image of images) {
      try {
        hashes.set(image.id, await hashOf(contentUrl(image.id)))
      } catch {
        skipped += 1
      }
    }
    setResult({ hashes, skipped })
    setBusy(false)
  }

  // 删掉一张后页面刷新，已经不在库里的图不再列出
  const byId = new Map(images.map((image) => [image.id, image]))
  const groups = result ? similarGroups(new Map([...result.hashes].filter(([id]) => byId.has(id)))) : []
  const files = groups.flat().flatMap((id): OriginalFile[] => {
    const image = byId.get(id)
    return image?.sourceFileId ? [{ id: image.sourceFileId, fileName: image.fileName, sizeBytes: image.sizeBytes, createdAtIso: image.createdAtIso }] : []
  })

  return (
    <section data-similar="" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <h2 className="type-h2 text-ink">{copy.similarTitle}</h2>
      <p className="text-sm text-ink-muted">{copy.similarIntro}</p>
      <Button type="button" variant="outline" className="min-h-11" disabled={busy || images.length < 2} onClick={() => void run()}>
        {busy ? copy.similarBusy : copy.similarRun}
      </Button>
      <div role="status" className="space-y-1 text-sm">
        {result && groups.length === 0 ? <p>{copy.similarNone}</p> : null}
        {result?.skipped ? <p>{copy.similarSkipped.replace('{count}', String(result.skipped))}</p> : null}
      </div>
      {groups.map((group, index) => (
        <div key={group.join()} data-similar-group="" className="space-y-2">
          <h3 className="text-sm font-semibold text-ink">{copy.similarGroup.replace('{index}', String(index + 1))}</h3>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {group.map((id) => (
              <li key={id} className="min-w-0 text-xs [overflow-wrap:anywhere]">
                {/* biome-ignore lint/performance/noImgElement: 素材内容接口需要会话，不走 next/image */}
                <img src={contentUrl(id)} alt="" loading="lazy" className="aspect-square w-full rounded-[var(--radius-control)] object-contain" />
                {byId.get(id)?.fileName}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {files.length > 0 ? <OriginalsList locale={props.locale} copy={props.originalsCopy} files={files} canDelete={props.canDelete} /> : null}
    </section>
  )
}
