// M-J3 交叉评审复现脚本（只读）：node --experimental-strip-types docs/engineering/reviews/m-j3/cov.mjs
import fs from 'node:fs'; import path from 'node:path'
const R = new URL('../../../../', import.meta.url).pathname.replace(/\/$/, '')
const src=fs.readFileSync(R+'/packages/launch-readiness/src/quality-gate-matrix.ts','utf8')
const block=src.slice(src.indexOf('MODULE_ACCEPTANCE_MAP'),src.indexOf('function sha256Hex'))
const map={}; for(const m of block.matchAll(/^\s+([A-Z]\d+): \[(.*)\],$/gm)) map[m[1]]=[...m[2].matchAll(/'([^']+)'/g)].map(x=>x[1])
const locked=new Set(); for(const f of fs.readdirSync(R+'/.eng/test-locks').filter(f=>f.endsWith('.json'))) for(const e of JSON.parse(fs.readFileSync(R+'/.eng/test-locks/'+f)).files??[]) locked.add(e.path)
const use={}; for(const [k,v] of Object.entries(map)) for(const f of v){ if(!use[f]) use[f]=[]; use[f].push(k) }
let noMention=[], lockedOnlyOther=[]
for(const [k,v] of Object.entries(map)){
  const mention=v.some(f=>{const t=fs.readFileSync(path.join(R,f),'utf8');return new RegExp(`\\b${k}\\b|${k}[-_]`).test(t)})
  if(!mention) noMention.push(k)
  const lk=v.filter(f=>locked.has(f)); 
  if(!lk.length) lockedOnlyOther.push(k)
}
console.log('modules',Object.keys(map).length)
console.log('mapped test files never mention module code:',noMention.length,noMention.join(','))
console.log('no locked file:',lockedOnlyOther.join(',')||'none')
console.log('shared files:',Object.entries(use).filter(([f,m])=>m.length>2).map(([f,m])=>f.split('/').pop()+'→'+m.join('/')).join('; '))
// 验收 items count per spec vs nothing checked
const specs=fs.readdirSync(R+'/docs/spec/modules')
let acc=0; for(const s of specs){const t=fs.readFileSync(R+'/docs/spec/modules/'+s,'utf8'); acc+=(t.match(/^\|.*\|$/gm)||[]).length}
console.log('spec files',specs.length)
