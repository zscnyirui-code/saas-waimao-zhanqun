// Next.js 启动钩子：服务端进程起来时先过启动检查，配置不合格直接启动失败。
// 1. FIX-FRZ-09：生产构建漏设 APP_PROFILE 就拒绝启动（不依赖 Node 内置模块，任何运行时都先查）。
//    必须写成字面量 process.env.NODE_ENV：生产构建时会被替换成 "production"，运行时另设 NODE_ENV=staging 之类也绕不过。
// 2. FU-M-J4-BOOT：启动守卫要读 Node 内置模块，只在 Node 运行时动态加载；Edge 运行时不做。
import { productionProfileProblem } from './server/profile'

export async function register(): Promise<void> {
  const problem = productionProfileProblem({ NODE_ENV: process.env.NODE_ENV, APP_PROFILE: process.env.APP_PROFILE })
  if (problem) throw new Error(`[admin] ${problem}`)
  const runtime = process.env.NEXT_RUNTIME
  if (runtime !== undefined && runtime !== 'nodejs') return
  const { assertAppBootEnvironment } = await import('./server/boot-guard')
  assertAppBootEnvironment(process.env)
}
