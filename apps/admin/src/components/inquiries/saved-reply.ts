// What a reply box knows about the saved draft. The send takes the saved draft, so the box saves what it shows first.
import { LAST_REPLY_HEADER, REPLY_SEEN_HEADER, replyMark, type SeenReply } from '../../lib/reply-seen'

export type { SeenReply }

export const seenReply = (draft: { subject?: string | null; body?: string | null } | null | undefined): SeenReply =>
  draft ? { subject: (draft.subject ?? '').trim(), body: (draft.body ?? '').trim() } : null

export const seenHeader = (seen: SeenReply) => ({ [REPLY_SEEN_HEADER]: replyMark(seen) })

/** the save was refused because somebody else changed the draft */
export const changedMeanwhile = async (res: Response): Promise<boolean> =>
  res.status === 409 &&
  (
    (await res
      .clone()
      .json()
      .catch(() => null)) as { reason?: string } | null
  )?.reason === 'draft_changed'

export const replySaveWords = (locale: string) =>
  locale === 'en'
    ? {
        changed: 'Someone else changed this reply. Nothing was sent or overwritten. Copy your text, then reload to see theirs.',
        notSaved: 'The reply could not be saved. Nothing was sent; your text is still here.',
      }
    : {
        changed: '这封回复已被他人改动。没有发送，也没有覆盖对方内容。请先复制您的文字，再刷新查看对方版本。',
        notSaved: '回复未能保存，没有发送任何内容；您的文字仍在。',
      }

/** the newest reply to the buyer in a list read newest first */
export const newestReplyId = (messages: readonly { id?: string; kind?: string }[] | null | undefined): string | null =>
  messages?.find((mail) => mail.kind === 'REPLY')?.id ?? null

export const lastReplyHeader = (id: string | null | undefined) => ({ [LAST_REPLY_HEADER]: id ?? 'none' })

/** the send was refused: a reply the member has not seen went to the buyer. Its id and what to show them */
export async function newerReply(res: Response, locale: string): Promise<{ id: string; text: string } | null> {
  if (res.status !== 409) return null
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { reason?: string; newer?: { id: string; body: string } } | null
  if (body?.reason !== 'newer_reply_sent' || !body.newer) return null
  const said = body.newer.body.length > 400 ? `${body.newer.body.slice(0, 400)}…` : body.newer.body
  return {
    id: body.newer.id,
    text:
      locale === 'en'
        ? `Not sent: a newer reply has gone to the buyer since you last looked. It says: "${said}" Press send again if yours should still go.`
        : `没有发送：在您上次查看之后，已有一封更新的回复发给了买家，内容是：“${said}”。如仍要发送您这封，请再按一次发送。`,
  }
}

/** For a reply with no subject yet: the buyer's own subject, else a plain one in the reply's language. */
export function replySubject(subject: string | null, language: string): string {
  if (subject) return /^re\s*:/i.test(subject) ? subject : `Re: ${subject}`.slice(0, 500)
  return language.startsWith('zh') ? 'Re: 您的询盘' : 'Re: Your inquiry'
}
