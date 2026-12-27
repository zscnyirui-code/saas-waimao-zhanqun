// What a send button says when the reply-send route refuses a listed address: the reply studio's own wording.
import { inquiryMailRefusal } from '@/app/inquiries/studio/inquiry-studio-model'
import en from '@/app/inquiries/studio/messages.en.json'
import zhCN from '@/app/inquiries/studio/messages.zh-CN.json'

/** null: the response is some other failure. */
export async function refusedSendText(res: Response, locale: string): Promise<string | null> {
  const body = (await res.json().catch(() => null)) as { reason?: string } | null
  const refusal = inquiryMailRefusal(body?.reason)
  if (!refusal) return null
  const { title, description } = (locale === 'en' ? en : zhCN).refusals[refusal]
  return locale === 'en' ? `${title}. ${description}` : `${title}。${description}`
}
