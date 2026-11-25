# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 76 |
| 就绪 | 5 |
| 进行中 | 2 |
| 待审查 | 1 |
| 已完成 | 2 |

需求覆盖：本轮 596 个功能点，已验证 0，已验收 0，覆盖率 0.0%。已实现待验证 0。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000008 | 2026-11-25T18:58:07.824Z | recover |  | 恢复前保全未提交改动 |
| CP-000007 | 2026-11-25T18:54:53.370Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000006 | 2026-11-25T18:53:36.761Z | work_unit |  | 恢复验收 35 项全过（独立测试查出并修复 2 处缺陷）；会话 Hooks；全库不变量测试；数据库约定、架构、需求文档；真实项目的备份恢复与服务崩溃演练已预演通过 |
| CP-000005 | 2026-11-25T18:44:53.153Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000004 | 2026-11-25T18:41:08.693Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000003 | 2026-11-25T18:40:35.785Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000002 | 2026-11-25T18:40:07.357Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000001 | 2026-11-25T18:39:50.988Z | work_unit |  | 工程底座第一批：状态系统 CLI、八个恢复技能、开发服务栈与本机 PostgreSQL 18、单仓骨架、规格导入、数据访问层（PGlite 与真实库双通过） |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000011 | 2026-11-25T18:51:00.418Z | ENG-01 | recovery-acceptance-R01-R12 | pass | node --test tools/eng/tests/recovery-acceptance.test.mjs |
| TR-000010 | 2026-11-25T18:44:53.534Z | ENG-05 | stack-heartbeat | pass | node -e "\nconst fs=require('fs');const s=JSON.parse(fs.readFileSync('.eng/runtime/services.json','utf8'));const age=(Date.now()-Date.parse(s.updated_at))/1000;\nconst pg=s.services.find(x=>x.name==='postgres'),mg=s.services.find(x=>x.name==='migrate');\nconsole.log('心跳',age.toFixed(1)+' 秒前；postgres',pg&&pg.status,pg&&pg.detail,'；migrate',mg&&mg.status,mg&&mg.detail);\nif(!(age<15&&pg&&pg.status==='running'&&mg&&mg.status==='done'))process.exit(1)" |
| TR-000009 | 2026-11-25T18:44:53.389Z | ENG-04 | hooks-selfcheck | pass | node tools/accept/check-engineering.mjs hooks launch |
| TR-000008 | 2026-11-25T18:44:52.783Z | ENG-03 | skills-selfcheck | pass | node tools/accept/check-engineering.mjs skills |
| TR-000007 | 2026-11-25T18:39:34.524Z | FRZ-03 | db-pglite | pass | pnpm --filter @platform/db run test |
| TR-000006 | 2026-11-25T18:39:24.980Z | FRZ-03 | db-real-pg18 | pass | node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/db run test |
| TR-000005 | 2026-11-25T18:39:12.471Z | FRZ-03 | db-real-pg18 | pass | node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/db run test |
| TR-000004 | 2026-11-25T18:39:04.279Z | FRZ-03 | db-pglite | pass | pnpm --filter @platform/db run test |
| TR-000003 | 2026-11-25T18:39:01.276Z | FRZ-02 | spec-import | pass | sh -c "node tools/accept/check-links.mjs docs/spec && test \"$(ls docs/spec/modules \| wc -l \| tr -d \" \")\" = 60 && test \"$(ls docs/spec/lines \| wc -l \| tr -d \" \")\" = 19 && test \"$(ls docs/spec/later \| wc -l \| tr -d \" \")\" = 9 && cmp -s docs/spec/manifest.json claude/任务卡/manifest.json && echo \"60 个模块卡、19 张线卡、9 张以后再做的卡、manifest 与原件一致\"" |
| TR-000002 | 2026-11-25T18:39:00.965Z | FRZ-01 | toolchain | pass | sh -c "node_modules/.bin/tsc --version && node_modules/.bin/biome --version && node_modules/.bin/vitest --version && node_modules/.bin/turbo --version && pnpm --filter @platform/db run typecheck" |
<!-- eng:auto:end -->
