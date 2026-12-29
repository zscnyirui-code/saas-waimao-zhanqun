// Shapes of the AI features that the browser code and the server share. Types only, so that client components never
// import from @/server/*.

/** Why a model was not called for money or permission */
export type ModelCallRefusal =
  | 'read_only'
  | 'insufficient_balance'
  | 'price_unavailable'
  | 'duplicate_request'
  | 'confirm_required'
  | 'estimate_raised'
  | 'workspace_suspended'

export type AiFallbackReason = 'no_credentials' | 'gateway_error' | 'output_rejected' | 'model_not_allowed' | ModelCallRefusal

/** What the merchant is asked to confirm before a task starts */
export interface CostConfirmation {
  readonly amountMicros: string
  readonly thresholdMicros: string
  readonly currency: string
}

/** What the wallet was debited for one request */
export interface ModelCharge {
  readonly amountMicros: number
  readonly currency: string
}

export type ClaimKind = 'PRICE' | 'LEAD_TIME' | 'CERTIFICATION' | 'OTHER'

export interface RemovedClaim {
  readonly claim: string
  readonly kind: ClaimKind
  /** a translation that says something else than its source; absent: no confirmed fact backs the sentence */
  readonly why?: 'changed' | 'added'
  /** e.g. "30 → 35" */
  readonly detail?: string
}

/** What the box shows before the button is pressed: the published price, or why the task cannot run */
export interface MeteredTextStatus {
  readonly state: 'ready' | 'no_model' | 'not_allowed' | 'no_price' | 'no_credits' | 'over_budget' | 'read_only' | 'workspace_suspended'
  /** the most one request can cost, in the wallet currency */
  readonly upTo: { readonly amountMicros: string; readonly currency: string } | null
  /** published merchant price per million tokens, USD micros */
  readonly price: { readonly inputUsdMicrosPerMtok: string; readonly outputUsdMicrosPerMtok: string } | null
  /** with too few credits or budget: what one request needs, in the wallet currency */
  readonly needed?: { readonly amountMicros: string; readonly currency: string }
  /** a dearer model that answers when the first one fails */
  readonly backup?: { readonly inputUsdMicrosPerMtok: string; readonly outputUsdMicrosPerMtok: string }
  /** a reply draft has no product to write about */
  readonly noProduct?: boolean
  /** whether this member may open the wallet's top-up page */
  readonly canTopUp?: boolean
}

export interface AiReplyDraft {
  readonly subject: string
  readonly body: string
  readonly translation: string
  readonly translationLocale: 'zh-CN' | 'en'
  readonly pendingFields: ReadonlyArray<{ readonly key: string; readonly kind: ClaimKind; readonly label: string }>
  /** values quoted from the buyer's own message: restated, not promised */
  readonly requested: readonly string[]
  /** confirmed records the program put into the body: everything else in it is the model's own wording */
  readonly confirmed: readonly string[]
  /** where in the body those records stand, as [start, end) */
  readonly confirmedSpans: ReadonlyArray<readonly [number, number]>
  /** the reference translation may not hold everything the reply says */
  readonly translationDoubt: boolean
  /** parts the check left empty */
  readonly blank: readonly string[]
  /** what the program took out because the model may not write it itself */
  readonly removed: readonly RemovedClaim[]
}

export type AiReplyResult =
  | { readonly status: 'ok'; readonly draft: AiReplyDraft; readonly charge: ModelCharge | null }
  | { readonly status: 'refused'; readonly reason: AiFallbackReason | 'over_budget'; readonly confirm?: CostConfirmation; readonly charge?: ModelCharge | null }
