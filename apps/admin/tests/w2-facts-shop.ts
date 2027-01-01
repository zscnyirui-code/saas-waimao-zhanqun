// A shop with confirmed facts and blocks that hold them, on migrated tables, for the tests of facts inside the entries of a list.
import { randomUUID } from 'node:crypto'
import { asPlatform, db, type Member, newShop, type Shop } from './c3-pr2299-review1-shop.ts'

/** Only a person may confirm a fact, so it is written in the session of the owner */
export async function seedFact(handle: typeof db, owner: Member, words: string): Promise<string> {
  const id = randomUUID()
  await handle.asTenant({ tenantId: owner.tenantId, userId: owner.userId, actor: 'MEMBER' }, (tx) =>
    tx.query(
      `INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
       VALUES ($1, $2, 'COMPANY', $3, $4::jsonb, 'OWNER_INPUT', 'CONFIRMED', $5, now())`,
      [id, owner.tenantId, `w2_${id.replaceAll('-', '_')}`, JSON.stringify({ t: 'text', text: words }), owner.userId],
    ),
  )
  return id
}
export type FactShop = Shop & { facts: string[] }
/** Puts the blocks at the top of the stored home page */
export async function factShop<const W extends readonly string[]>(
  slug: string,
  words: W,
  blocks: (facts: { [K in keyof W]: string }) => object[],
): Promise<FactShop> {
  const shop = await newShop(slug)
  const facts: string[] = []
  for (const one of words) facts.push(await seedFact(db, shop.owner, one))
  await asPlatform(
    `UPDATE page SET draft_version = draft_version + 1, draft_data = jsonb_set(draft_data, '{locales,en,content}', $2::jsonb || (draft_data #> '{locales,en,content}')) WHERE id = $1`,
    [shop.pageId, JSON.stringify(blocks(facts as { [K in keyof W]: string }))],
  )
  return { ...shop, facts }
}
