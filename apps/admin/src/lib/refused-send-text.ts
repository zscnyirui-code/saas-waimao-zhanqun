// What a send button says when the reply-send route refuses a listed address: the reply studio's own wording.
import { inquiryMailRefusal } from '@/app/inquiries/studio/inquiry-studio-model'
import en from '@/app/inquiries/studio/messages.en.json'
import zhCN from '@/app/inquiries/studio/messages.zh-CN.json'
import { replySaveWords } from '@/components/inquiries/saved-reply'

/** null: the response is some other failure. */
export async function refusedSendText(res: Response, locale: string): Promise<string | null> {
  const body = (await res.json().catch(() => null)) as { reason?: string } | null
  if (body?.reason === 'draft_changed') return replySaveWords(locale).changed
  if (body?.reason === 'reply_has_placeholder')
    return locale === 'en'
      ? 'Not sent: the subject or text still holds [TBD]. Write the missing value or remove that line.'
      : '未发送：标题或正文里还有 [TBD] 待填项。请填上内容或删掉那一行。'
  const refusal = inquiryMailRefusal(body?.reason)
  if (!refusal) return null
  const { title, description } = (locale === 'en' ? en : zhCN).refusals[refusal]
  return locale === 'en' ? `${title}. ${description}` : `${title}。${description}`
}
