import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHomeDraft, loadHomeDraft, saveDraft } from '../src/server/pages.ts'

let t: TestDb
beforeAll(async () => { t = await createTestDb() }, 120_000)
afterAll(async () => { await t?.close() })
type Q = (sql: string, args?: unknown[]) => Promise<Record<string, unknown>[]>
async function platform<T>(read: (q: Q) => Promise<T>) {
  return t.admin.transaction(async tx => {
    await tx.query('SET LOCAL ROLE app_platform')
    return read(async (sql, args = []) => (await tx.query<Record<string, unknown>>(sql, args)).rows)
  })
}
function page(headline: string): PageData {
  const block = (type: string, id: string, extra = {}) => ({type, props: {...structuredClone(coreRegistry.get(type)!.defaults), id, ...extra}})
  return { root: {props:{title:'Store'}}, content:[block('Hero','hero',{headline}), block('InquiryForm','form')] } as unknown as PageData
}
async function seed() {
  const tenantId=randomUUID(), userId=randomUUID(), siteId=randomUUID()
  await platform(async q => {
    await q("INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES ($1,$2,'Test','测试','VN','lighting','1.0')", [tenantId,'c5-'+tenantId.slice(0,10)])
    await q("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [userId,userId+'@example.test'])
    await q("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId,userId])
    await q("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en','zh-CN','zh-TW'])",[siteId,tenantId])
  })
  const session={tenantId,userId}
  const {pageId}=await createHomeDraft(t.db,session,siteId,'en',page('Original'))
  return {session,pageId,siteId}
}
type Fixture=Awaited<ReturnType<typeof seed>>
async function bind(f:Fixture, locale:string, source:string, status='UP_TO_DATE') {
  await platform(q=>q(`INSERT INTO translation_status(tenant_id,page_id,locale,source_locale,status,source_version_id)
    VALUES ($1,$2,$3,$4,$5,(SELECT id FROM page_version WHERE page_id=$2 AND version=1))`,[f.session.tenantId,f.pageId,locale,source,status]))
}
function rows(pageId:string) {
  return platform(q=>q(`SELECT locale,source_locale,status,source_version_id,updated_at::text AS updated FROM translation_status WHERE page_id=$1 ORDER BY locale`,[pageId]))
}
const save=(f:Fixture, data:unknown, baseVersion=1, locale:'en'|'zh-CN'='en') =>
  saveDraft(t.db,f.session,{pageId:f.pageId,locale,baseVersion,data,requiredBlockIds:['form']})

describe('C5-05: only changed source content ages its direct stored R1 translations',()=>{
  it('updates the direct en translation and preserves the original source pointer, other page, tenant, draft text and R2',async()=>{
    const f=await seed(), foreign=await seed()
    const translated=page('中文原稿')
    expect(await save(f,translated,1,'zh-CN')).toMatchObject({ok:true})
    const sibling={...f,pageId:randomUUID()}
    await platform(q=>q("INSERT INTO page(id,tenant_id,site_id,route,page_type) VALUES ($1,$2,$3,'/catalog-test','CUSTOM')",[sibling.pageId,f.session.tenantId,f.siteId]))
    for(const record of [f,sibling,foreign]) await bind(record,'zh-CN','en')
    await bind(f,'zh-TW','zh-CN')
    await bind(f,'de','en')
    const before=await rows(f.pageId), other=await rows(sibling.pageId), elsewhere=await rows(foreign.pageId)
    expect(await save(f,page('Changed English'),2)).toMatchObject({ok:true})
    const after=await rows(f.pageId)
    expect(after).toHaveLength(before.length)
    for(const b of before) {
      const a=after.find(r=>r.locale===b.locale)
      if (b.locale==='zh-CN') {
        expect(b.source_version_id).toEqual(expect.any(String))
        expect(a).toMatchObject({locale:b.locale,source_locale:b.source_locale,source_version_id:b.source_version_id,status:'STALE'})
      } else expect(a).toEqual(b)
    }
    expect(await rows(sibling.pageId)).toEqual(other)
    expect(await rows(foreign.pageId)).toEqual(elsewhere)
    expect(await loadHomeDraft(t.db,f.session,'zh-CN')).toMatchObject({status:'ok',page:translated})
  })
  it('uses the saved simplified source rather than always assuming the English source',async()=>{
    const f=await seed()
    expect(await save(f,page('简体原稿'),1,'zh-CN')).toMatchObject({ok:true})
    await bind(f,'zh-CN','en'); await bind(f,'zh-TW','zh-CN')
    const before=await rows(f.pageId)
    expect(await save(f,page('新版简体'),2,'zh-CN')).toMatchObject({ok:true})
    const after=await rows(f.pageId)
    expect(after.find(r=>r.locale==='zh-CN')).toEqual(before.find(r=>r.locale==='zh-CN'))
    expect(after.find(r=>r.locale==='zh-TW')).toMatchObject({status:'STALE',source_locale:'zh-CN',source_version_id:before.find(r=>r.locale==='zh-TW')!.source_version_id})
  })
  it('keeps manually locked and already-stale rows untouched and creates no synthetic statuses',async()=>{
    const f=await seed()
    await bind(f,'zh-CN','en','MANUAL_LOCKED'); await bind(f,'zh-TW','en','STALE')
    const before=await rows(f.pageId)
    expect(await save(f,page('New heading'))).toMatchObject({ok:true})
    expect(await rows(f.pageId)).toEqual(before)
  })
  it('treats reordered JSON object keys as equal, without falsely aging a translation',async()=>{
    const f=await seed()
    await bind(f,'zh-CN','en')
    const before=await rows(f.pageId)
    const p=page('Original')
    const reordered={content:p.content.map(b=>({props:Object.fromEntries(Object.entries(b.props).reverse()),type:b.type})),root:p.root}
    expect(await save(f,reordered)).toMatchObject({ok:true})
    expect(await rows(f.pageId)).toEqual(before)
  })
  it('preserves the whole stored record on conflict, rejected input, and a foreign-tenant attempt',async()=>{
    const f=await seed(), foreign=await seed()
    await bind(f,'zh-CN','en')
    const before=await rows(f.pageId)
    expect(await save(f,page('Wrong version'),0)).toMatchObject({ok:false,conflict:true})
    expect(await save(f,{invalid:true})).toMatchObject({ok:false})
    await expect(save({...f,session:foreign.session},page('Wrong tenant'))).rejects.toMatchObject({code:'not_found'})
    expect(await rows(f.pageId)).toEqual(before)
  })
})
