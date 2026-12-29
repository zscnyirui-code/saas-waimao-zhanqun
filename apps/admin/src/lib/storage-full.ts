// The words for the workspace's storage limit (A5-15), shared by the server pages and the upload forms.

export type StorageFull = {
  readonly usedBytes: string
  readonly limitBytes: string
  /** the file itself was kept as a source file; only the library copy was refused */
  readonly keptAsSource?: boolean
}

/** Binary units, as the 10 GB default is counted; two decimals at most, never rounded up. */
export function formatStorage(value: string | bigint): string {
  const bytes = BigInt(value)
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let step = 0
  while (step < units.length - 1 && bytes >= 1024n ** BigInt(step + 1)) step++
  const hundredths = (bytes * 100n) / 1024n ** BigInt(step)
  return `${Number(hundredths) / 100} ${units[step]}`
}

const FULL_HEAD = { en: 'Storage is full: ', zh: '存储空间不足：' } as const

/** Whether a message shown to the merchant is the storage refusal below; the screens then offer the support link. */
export const isStorageFullText = (message: string | null | undefined): boolean =>
  !!message && (message.startsWith(FULL_HEAD.en) || message.startsWith(FULL_HEAD.zh))

export function storageFullText(locale: string, full: StorageFull): string {
  const used = formatStorage(full.usedBytes)
  const limit = formatStorage(full.limitBytes)
  if (locale === 'en') {
    const what = full.keptAsSource
      ? 'The photo is in your source list, but no library copy was made, so it cannot be used on the website yet.'
      : 'Nothing was stored.'
    return `${FULL_HEAD.en}${used} of ${limit} used. ${what} You can delete unused files under Assets > Search and clean up, or ask support for more space.`
  }
  const what = full.keptAsSource ? '照片已在资料列表中，但没有生成素材库副本，暂时不能用在网站上。' : '本次未保存任何内容。'
  return `${FULL_HEAD.zh}已用 ${used}，上限 ${limit}。${what}可到“素材库 > 查找与清理”删除不再使用的文件，或联系客服增加空间。`
}

const isBytes = (value: unknown): value is string => typeof value === 'string' && /^\d{1,19}$/.test(value)

/** The figures from a refused upload's response body (or from address parameters); null for anything else. */
export function storageFullFrom(body: unknown): StorageFull | null {
  const { reason, usedBytes, limitBytes } = (body ?? {}) as Record<string, unknown>
  return reason === 'storage_full' && isBytes(usedBytes) && isBytes(limitBytes) ? { usedBytes, limitBytes } : null
}

/** The one "used" line of the library pages: the figure an upload is held against (`readStorageUse`). */
export const storageUsedLine = (locale: string, use: { readonly usedBytes: bigint; readonly limitBytes: bigint }): string =>
  locale === 'en'
    ? `Storage: ${formatStorage(use.usedBytes)} of ${formatStorage(use.limitBytes)} used (includes original files).`
    : `存储额度：已用 ${formatStorage(use.usedBytes)}，上限 ${formatStorage(use.limitBytes)}（含原件）。`
