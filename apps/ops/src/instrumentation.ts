// Next.js 启动钩子：服务端进程起来时先过启动守卫，配置不合格记日志、以退出码 1 结束进程。
// 守卫（boot-guard.ts 的 runBootGuard，内含 assertAppBootEnvironment）要读 Node 内置模块，所以动态加载。
// nodeEnv 必须写成字面量 process.env.NODE_ENV：生产构建时会被替换成 "production"，运行时另设 NODE_ENV 也绕不过。
export async function register(): Promise<void> {
  const { runBootGuard } = await import('./server/boot-guard')
  runBootGuard({
    nodeEnv: process.env.NODE_ENV,
    env: process.env,
    runtime: process.env.NEXT_RUNTIME,
    exit: process.exit,
    log: console.error,
  })
}
