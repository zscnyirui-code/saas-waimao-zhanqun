// What a reply box knows about the saved draft. The send takes the saved draft, so the box saves what it shows first.
import { REPLY_SEEN_HEADER, replyMark, type SeenReply } from '../../lib/reply-seen'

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
