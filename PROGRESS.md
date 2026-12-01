# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 62 |
| 就绪 | 7 |
| 已中断 | 1 |
| 外部阻塞 | 2 |
| 已通过 | 4 |
| 已完成 | 61 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 128。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000226 | 2026-12-01T21:54:39.158Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000225 | 2026-12-01T21:51:52.681Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000224 | 2026-12-01T21:47:53.084Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000223 | 2026-12-01T21:07:27.260Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000222 | 2026-12-01T21:07:12.708Z | manual |  | feat(FRZ-06,XR): 释放 FRZ-09 锁交接 claude；完成 5 项跨模型交叉评审；补齐 FRZ-06 九大开源系统与外部服务共 18 个适配器契约并解锁下游模块 |
| CP-000221 | 2026-12-01T21:04:30.996Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000220 | 2026-12-01T20:58:45.738Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000219 | 2026-12-01T20:48:25.600Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000218 | 2026-12-01T20:42:52.398Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000217 | 2026-12-01T20:41:11.281Z | manual |  | review: 完成 XR-FRZ-04/08、XR-ENG-12/13/15 五项独立交叉评审 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000147 | 2026-12-01T22:08:03.053Z | M-I6 | growth-ops | pass | pnpm --filter @platform/growth-ops run test |
| TR-000146 | 2026-12-01T22:03:45.738Z | M-J5 | oss-governance | pass | pnpm --filter @platform/oss-governance run test |
| TR-000145 | 2026-12-01T20:58:25.167Z | FRZ-06 | adapters | pass | pnpm --filter @platform/adapters run test |
| TR-000144 | 2026-12-01T20:53:51.229Z | FRZ-06 | adapters | pass | pnpm --filter @platform/adapters run test |
| TR-000143 | 2026-12-01T20:41:10.953Z | XR-FRZ-04 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz04-tests.json && pnpm --filter @platform/db run test && node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-04-cross-review.md" |
| TR-000142 | 2026-12-01T20:40:40.332Z | XR-ENG-15 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng15-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng15-trust-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng15-paths-tests.json && node --test tools/eng/tests/eng15-*.test.mjs && node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-15-cross-review.md" |
| TR-000141 | 2026-12-01T20:40:39.573Z | XR-ENG-13 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng13-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng13-safety2-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng13-safety3-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng13-fleet-tests.json && node --test tools/eng/tests/eng13-*.test.mjs && node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-13-cross-review.md" |
| TR-000140 | 2026-12-01T20:40:31.914Z | XR-ENG-12 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng12-tests.json && node --test tools/eng/tests/eng12-file-activity.test.mjs && node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-12-cross-review.md" |
| TR-000139 | 2026-12-01T20:39:00.939Z | XR-FRZ-08 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz08-tests.json && node --test tools/accept/tests/frz08-test-script-honored.test.mjs && node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-08-cross-review.md" |
| TR-000138 | 2026-12-01T12:10:48.749Z | ENG-10 | eng10-figma-tokens-and-ledger | pass | sh -c "pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/admin run test && node -e \"const fs=require(\\\"fs\\\"); const css=fs.readFileSync(\\\"apps/admin/src/app/globals.css\\\",\\\"utf8\\\"); for(const k of [\\\"--color-sidebar\\\",\\\"--color-sidebar-ink\\\",\\\"--radius-pill\\\"]) if(!css.includes(k)) throw new Error(\\\"missing \\\"+k); const st=JSON.parse(fs.readFileSync(\\\".eng/state.json\\\",\\\"utf8\\\")); if(Object.keys(st.figma.pages).length < 158) throw new Error(\\\"pages < 158\\\"); console.log(\\\"ENG-10 verified: pages=\\\", Object.keys(st.figma.pages).length);\"" |
<!-- eng:auto:end -->
