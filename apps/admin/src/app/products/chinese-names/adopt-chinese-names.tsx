'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import type { ChineseNameRow } from '@/server/chinese-name-notice'
import { adoptedCopy } from './adopted-copy'

const COPY = {
  en: {
    intro: 'These products have a Chinese name but no Chinese copy, so the Chinese page shows the English name.',
    only: 'Only the name is saved, exactly as you wrote it; nothing is translated. The Chinese page then shows no description, selling points or applications for these products until you write them in Chinese. Nothing is published until you publish the site.',
    none: 'No product is waiting for a Chinese name.',
    sku: 'SKU',
    english: 'Name on the Chinese page now',
    chinese: 'Your Chinese name',
    take: (n: number) => `Use ${n === 1 ? 'this Chinese name' : `these ${n} Chinese names`}`,
    saving: 'Saving…',
    saved: (n: number) => `Saved ${n}. Publish the site to show them.`,
    failed: (skus: string) => `Not saved: ${skus}. Open the product and save its Chinese copy there.`,
    readOnly: 'Your role can view these but not change them.',
    publish: 'Go to publishing',
  },
  'zh-CN': {
    intro: '这些商品有中文名称，但没有中文文案，所以中文页面显示的是英文名称。',
    only: '只保存名称，按你填写的原样，不做翻译。保存后，这些商品的中文页面不显示描述、卖点和应用场景，直到你用中文写好。发布网站之前，线上内容不会改变。',
    none: '没有等待补中文名称的商品。',
    sku: '货号',
    english: '中文页面现在显示的名称',
    chinese: '你的中文名称',
    take: (n: number) => `采用这 ${n} 个中文名称`,
    saving: '正在保存……',
    saved: (n: number) => `已保存 ${n} 个。发布网站后生效。`,
    failed: (skus: string) => `以下商品没有保存：${skus}。请打开商品，在那里保存中文文案。`,
    readOnly: '你的角色只能查看，不能修改。',
    publish: '前往发布',
  },
}

export function AdoptChineseNames({ locale, rows, canWrite }: { locale: string; rows: readonly ChineseNameRow[]; canWrite: boolean }) {
  const c = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const take = async () => {
    setBusy(true)
    setNotice(c.saving)
    const failed: string[] = []
    for (const row of rows) {
      // the same save as the product's own copy editor; `expected: null` leaves copy saved meanwhile as it is
      const ok = await fetch(`/api/merchant/products/${row.id}/copy/zh-CN`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(adoptedCopy(row.nameZh)),
      }).then(
        (res) => res.ok,
        () => false,
      )
      if (!ok) failed.push(row.sku || row.nameZh)
    }
    setNotice([c.saved(rows.length - failed.length), failed.length ? c.failed(failed.join(', ')) : ''].filter(Boolean).join(' '))
    setBusy(false)
    router.refresh()
  }

  return (
    <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 text-sm text-ink shadow-[var(--shadow-card)] [overflow-wrap:anywhere]">
      {rows.length === 0 ? (
        <p>{c.none}</p>
      ) : (
        <>
          <p>{c.intro}</p>
          <p className="text-ink-muted">{c.only}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr>
                  <th scope="col" className="py-2 pr-4">
                    {c.sku}
                  </th>
                  <th scope="col" className="py-2 pr-4">
                    {c.english}
                  </th>
                  <th scope="col" className="py-2">
                    {c.chinese}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} data-chinese-name={row.id} className="border-t border-line">
                    <td className="py-2 pr-4">{row.sku}</td>
                    <td className="py-2 pr-4">{row.englishName}</td>
                    <td className="py-2" lang="zh-CN">
                      {row.nameZh}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canWrite ? (
            <button
              type="button"
              onClick={take}
              disabled={busy}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {c.take(rows.length)}
            </button>
          ) : (
            <p className="text-ink-muted">{c.readOnly}</p>
          )}
        </>
      )}
      <p role="status" aria-live="polite" className="font-medium">
        {notice}
      </p>
      <p>
        <a href="/site/releases" className="inline-flex min-h-11 items-center underline">
          {c.publish}
        </a>
      </p>
    </section>
  )
}
