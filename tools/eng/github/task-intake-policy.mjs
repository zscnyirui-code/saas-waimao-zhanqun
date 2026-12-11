// Pure, fail-closed admission check. Collect every non-PR input from the trusted
// base/workflow and GitHub API. A passing decision does not grant a lease,
// register task completion, waive required checks, or authorize a merge.
const PREFIX = '[TASK-INTAKE] '
const ROOT = '.eng/task-intake/'
const PATH = /^\.eng\/task-intake\/(FRZ09-UI-[A-Z0-9]+(?:-[A-Z0-9]+)*)\.json$/
const SHA = /^[0-9a-f]{40}$/
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const record = o => o !== null && typeof o === 'object' && !Array.isArray(o)
const nonempty = s => typeof s === 'string' && s.length > 0
const validSha = s => typeof s === 'string' && SHA.test(s)
const listOfStrings = a => Array.isArray(a) && a.every(nonempty)
const folded = s => s.toLowerCase()
const hasPrefixCollision = (p, known) => {
  const parts = p.split('/')
  for (let i = 1; i <= parts.length; i++) {
    const candidate = parts.slice(0, i).join('/')
    if (known.has(folded(candidate)) && known.get(folded(candidate)) !== candidate) return true
  }
  return false
}

// Input contract:
// title, baseRef, baseSha (trusted current main), headSha, prNumber, repository
// (canonical owner/repo), headRepository (API), baseRepository (API), author
// (API), owners (trusted main roster), permission (API);
// protections: {verified, repository, baseRef, baseSha, headSha, prNumber,
//   mainProtected, enforceOnMerge, checks} (policy configuration/expected
//   contexts, not the result of the currently-running policy check);
// baseFiles (all tracked paths on that exact base), stateTasks (baseline map),
// manifestIds (all already-accepted manifest IDs), files (complete actual
// merge-tree delta, each {path,status,rawStatus,oldMode,mode,objectType,source}).
// parseTaskIntakeManifest is the *trusted* strict schema parser. It must return
// the canonical manifest {id,deps,...} or throw; no loose JSON fallback.
export function taskIntakeAdmissionProblems(input, { parseTaskIntakeManifest } = {}) {
  if (!record(input)) return ['intake: missing trusted inputs']
  const {title, baseRef, baseSha, headSha, prNumber, repository, headRepository,
    baseRepository, author, owners, permission, protections, baseFiles, stateTasks,
    manifestIds, files} = input
  const bad = []
  if (typeof title !== 'string' || !title.startsWith(PREFIX) || !title.slice(PREFIX.length).trim() || /[\r\n]/.test(title))
    bad.push('intake: expected [TASK-INTAKE] title')
  if (baseRef !== 'main' || !validSha(baseSha) || !validSha(headSha) || !Number.isSafeInteger(prNumber) || prNumber <= 0)
    bad.push('intake: missing trusted main or event identity')
  if (!nonempty(repository) || baseRepository !== repository || headRepository !== repository)
    bad.push('intake: repository mismatch')
  if (!nonempty(author) || !listOfStrings(owners) || !owners.some(o => folded(o) === folded(author)) || !['write','maintain','admin'].includes(permission))
    bad.push('intake: writer must be a current trusted owner')
  if (!record(protections) || protections.verified !== true || protections.mainProtected !== true ||
    protections.enforceOnMerge !== true || protections.repository !== repository || protections.baseRef !== 'main' ||
    protections.baseSha !== baseSha || protections.headSha !== headSha || protections.prNumber !== prNumber ||
    !listOfStrings(protections.checks) || !['agents-policy','agents-ci'].every(n => protections.checks.includes(n)))
    bad.push('intake: missing or stale trusted protection evidence')
  if (!record(stateTasks) || !own(stateTasks, 'FRZ-09') || !record(stateTasks['FRZ-09']) || !['passed','completed'].includes(stateTasks['FRZ-09'].status))
    bad.push('intake: canonical FRZ-09 dependency unavailable or unsettled')
  if (!listOfStrings(baseFiles) || !listOfStrings(manifestIds)) bad.push('intake: baseline index unavailable')
  if (typeof parseTaskIntakeManifest !== 'function') bad.push('intake: strict parser unavailable')
  if (!Array.isArray(files) || files.length < 1 || files.length > 6) bad.push('intake: requires one to six additions')
  if (bad.length) return bad

  const paths = new Map(), baseFileSet = new Set(baseFiles.map(folded))
  for (const p of baseFiles) {
    const split=p.split('/')
    for (let i=1;i<=split.length;i++) {
      const q=split.slice(0,i).join('/'), k=folded(q)
      if (paths.has(k) && paths.get(k)!==q) return ['intake: ambiguous baseline path case']
      paths.set(k,q)
    }
  }
  if (baseFileSet.has('.eng') || baseFileSet.has(ROOT.slice(0,-1))) return ['intake: non-directory parent']
  const seen = new Set([...Object.keys(stateTasks), ...manifestIds].map(folded))
  for (const file of files) {
    if (!record(file) || typeof file.path !== 'string' || file.status !== 'added' || file.rawStatus !== 'A' ||
      file.oldMode !== '000000' || file.mode !== '100644' || file.objectType !== 'blob' || own(file,'previous')) {
      bad.push('intake: only raw regular-file additions allowed'); continue
    }
    const {path,source} = file
    const m=PATH.exec(path)
    if (!m || m[0] !== path || m[1].length > 64 || hasPrefixCollision(path,paths) ||
      paths.has(folded(path))) { bad.push('intake: invalid or existing path'); continue }
    const id=m[1], k=folded(id)
    if (seen.has(k)) { bad.push('intake: duplicate task ID'); continue }
    seen.add(k)
    if (typeof source!=='string' || Buffer.byteLength(source,'utf8')>16384) {bad.push('intake: missing or oversized manifest');continue}
    let value
    try { value=parseTaskIntakeManifest(path,source) } catch { bad.push('intake: invalid manifest'); continue }
    if (!record(value) || value.id!==id || !Array.isArray(value.deps) || value.deps.length!==1 || value.deps[0]!=='FRZ-09')
      bad.push('intake: manifest ID or dependency outside pilot')
  }
  return [...new Set(bad)]
}
