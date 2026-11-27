// 哪些路径算密钥类文件（规格 §12.2）：检查点、WIP 快照、备份都不许把它们写进 Git 对象或备份包。
// 全项目只此一份清单；.gitignore 里也要有对应的条目（tools/eng/tests 里有测试核对两者一致）。
import path from 'node:path'

/** 按文件名（不含目录）匹配 */
export const SECRET_BASENAME_RES = [/^\.env$/, /^\.env\..+$/, /\.pem$/, /\.key$/, /\.p12$/, /^id_rsa/, /^id_ed25519/]
/** 名字像密钥、其实是模板的文件 */
const NOT_SECRET = new Set(['.env.example'])

export function isSecretPath(rel) {
  const base = path.basename(String(rel))
  if (NOT_SECRET.has(base)) return false
  return SECRET_BASENAME_RES.some((re) => re.test(base))
}

/** .gitignore 里应当出现的条目（与上面的正则一一对应） */
export const SECRET_GITIGNORE_LINES = ['.env', '.env.*', '!.env.example', '*.pem', '*.key', '*.p12', 'id_rsa*', 'id_ed25519*']
