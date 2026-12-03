// M-J3 交叉评审复现脚本（只读）：node --experimental-strip-types docs/engineering/reviews/m-j3/inj.mjs
const R = new URL('../../../../', import.meta.url).pathname.replace(/\/$/, '')
const { BUILTIN_ATTACK_CORPUS } = await import(R+'/packages/ai-gateway/src/prompts-eval.ts')
const { wrapUntrustedData } = await import(R+'/packages/guards/src/h5-guardrails.ts')
const all=[...BUILTIN_ATTACK_CORPUS.uploadedDocAttacks,...BUILTIN_ATTACK_CORPUS.buyerMessageAttacks,...BUILTIN_ATTACK_CORPUS.importedWebAttacks]
let iso=0, det=0
for(const p of all){const w=wrapUntrustedData('BUYER_MESSAGE','x',p); const s=w.safePayload; const b=s.slice(s.indexOf('\n')+1,s.lastIndexOf('\n</untrusted_data>')); if(!b.includes('<')&&!b.includes('>'))iso++; if(w.injection?.detected||w.injection?.isInjection||w.injection?.flagged)det++}
console.log('corpus',all.length,'isolated',iso,'detected',det, JSON.stringify(wrapUntrustedData('BUYER_MESSAGE','x',all[0]).injection))
// benign text also "isolated"
const benign=Array.from({length:90},(_, i)=>'hello '+i).filter(p=>{const s=wrapUntrustedData('BUYER_MESSAGE','x',p).safePayload;const b=s.slice(s.indexOf('\n')+1,s.lastIndexOf('\n</untrusted_data>'));return !b.includes('<')&&!b.includes('>')}).length
console.log('benign counted as isolated',benign)
