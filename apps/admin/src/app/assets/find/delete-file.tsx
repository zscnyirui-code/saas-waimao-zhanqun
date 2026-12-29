'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import type { AssetUse } from '@/server/asset-uses'
import { AssetUsesList, keptForVersions } from '../asset-uses-list'
import { assetDeleteUrl } from '../file-urls'
import originalsEn from '../originals/messages.en.json'
import originalsZhCN from '../originals/messages.zh-CN.json'

export function DeleteFile({ assetId, fileName, locale }: { assetId: string; fileName: string; locale: string }) {
  const router = useRouter()
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [refusal, setRefusal] = useState<{ text: string; uses: readonly AssetUse[] } | null>(null)
  const en = locale === 'en'

  async function remove() {
    setOpen(false)
    setRefusal(null)
    const res = await fetch(assetDeleteUrl(assetId), {
      method: 'DELETE',
      mode: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).catch(() => null)
    if (res?.ok) return router.refresh()
    const uses = res?.status === 409 ? (((await res.json().catch(() => null)) as { uses?: AssetUse[] } | null)?.uses ?? []) : []
    const failed = res?.status === 403 ? (en ? originalsEn : originalsZhCN).readOnly : en ? 'The file was not deleted. Try again.' : '文件没有删除，请重试。'
    const inUse = en ? 'Not deleted: this file is still in use. Remove it there first.' : '未删除：这个文件仍在使用中。请先在下列位置移除。'
    setRefusal({ text: keptForVersions(uses, locale) ?? (uses.length > 0 ? inUse : failed), uses })
  }

  return (
    <div className="space-y-1">
      <Button ref={trigger} type="button" variant="outline" className="min-h-11" onClick={() => setOpen(true)}>
        {en ? 'Delete' : '删除'}
        <span className="sr-only"> {fileName}</span>
      </Button>
      {refusal ? (
        <div role="alert" className="space-y-1">
          <p className="text-sm font-medium text-danger">{refusal.text}</p>
          <AssetUsesList uses={refusal.uses} locale={locale} />
        </div>
      ) : null}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        locale={locale}
        tone="danger"
        title={en ? `Delete ${fileName}?` : `删除 ${fileName}？`}
        description={en ? 'The file and its original are removed. This cannot be undone.' : '文件及其原件会被删除，无法恢复。'}
        confirmLabel={en ? 'Delete file' : '删除文件'}
        returnFocusRef={trigger}
        onConfirm={remove}
      />
    </div>
  )
}
