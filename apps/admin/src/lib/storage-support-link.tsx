import Link from 'next/link'
import { isStorageFullText } from '@/lib/storage-full'

/** After a refusal for space: opens a support ticket with the subject filled in. Nothing for any other message. */
export function StorageSupportLink({ message, locale }: { readonly message: string | null | undefined; readonly locale: string }) {
  if (!isStorageFullText(message)) return null
  return (
    <Link href="/help?topic=storage-limit#help-support-tickets" className="ml-1 inline-flex min-h-11 items-center underline underline-offset-2">
      {locale === 'en' ? 'Ask support for more space' : '联系客服增加空间'}
    </Link>
  )
}
