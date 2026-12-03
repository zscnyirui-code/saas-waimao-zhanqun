// Next.js 启动钩子：服务端进程起来时先过启动守卫（FU-M-J4-BOOT），配置不合格直接启动失败。
// 守卫要读 Node 内置模块，只在 Node 运行时动态加载；Edge 运行时不做。
export async function register(): Promise<void> {
  const runtime = process.env.NEXT_RUNTIME
  if (runtime !== undefined && runtime !== 'nodejs') return
  const { assertAppBootEnvironment } = await import('./server/boot-guard')
  assertAppBootEnvironment(process.env)
}
