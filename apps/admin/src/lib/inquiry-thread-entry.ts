// One entry of the conversation on an inquiry. Kept apart from the server reader so that client components can use it.
export interface InquiryThreadEntry {
  readonly id: string
  readonly kind: 'buyer' | 'reply' | 'receipt'
  readonly atIso: string
  /** null = this role does not see message text. */
  readonly body: string | null
  readonly subject?: string
  /** The member who sent a reply. */
  readonly author?: string | null
  readonly toEmail?: string
  readonly status?: string
  readonly deliveryEnvironment?: 'LIVE' | 'SANDBOX_QUEUE'
  readonly fromEmail?: string
  readonly attachmentNames?: readonly string[]
  /** Files stored with the inquiry, which a member can download. */
  readonly attachments?: readonly { readonly id: string; readonly fileName: string; readonly sizeBytes: number }[]
  readonly automatic?: boolean
  readonly senderUnverified?: boolean
  /** the mail names the address of an active member of this workspace, not the buyer's */
  readonly teamAddress?: boolean
  /** no single sender address could be read from the mail */
  readonly unknownSender?: boolean
  /** The mail came from another address than the one given with the inquiry. */
  readonly otherAddress?: boolean
  readonly copySent?: boolean
  /** the copy went out without the files: they were too large for it */
  readonly copyWithoutFiles?: boolean
}
