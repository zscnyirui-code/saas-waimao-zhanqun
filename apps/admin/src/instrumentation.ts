// Next.js 启动钩子：服务启动时跑一次。生产构建漏设 APP_PROFILE 就拒绝启动（FIX-FRZ-09，失败即关闭）。
// 只检查环境变量，不碰数据库与其他模块状态。
import { productionProfileProblem } from './server/profile'

export async function register(): Promise<void> {
  // 必须写成字面量 process.env.NODE_ENV：生产构建时会被替换成 "production"，
  // 这样运行时另设 NODE_ENV=staging 之类也绕不过闸门（预审发现）。不要改成传整个 process.env。
  const problem = productionProfileProblem({ NODE_ENV: process.env.NODE_ENV, APP_PROFILE: process.env.APP_PROFILE })
  if (problem) throw new Error(`[admin] ${problem}`)
}
