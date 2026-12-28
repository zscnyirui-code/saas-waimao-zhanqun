// Which reply of an inquiry is later. A resend is a copy made now of an older reply, so it keeps that reply's place.
export interface ReplyRow {
  readonly id: string
  readonly idempotencyKey: string | null
  /** any unit that compares: rows of one inquiry only */
  readonly at: number
}

export function replyOrder(rows: readonly ReplyRow[]): (id: string) => number {
  const byId = new Map(rows.map((row) => [row.id, row]))
  return (id) => {
    let row = byId.get(id)
    for (let steps = 0; row && steps < rows.length; steps += 1) {
      const origin = byId.get(/^resend:(.+)$/.exec(row.idempotencyKey ?? '')?.[1] ?? '')
      if (!origin) break
      row = origin
    }
    return row?.at ?? 0
  }
}
