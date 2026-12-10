# ENG-18: 单任务领取参考实现（未启用）

本改动实现设计 PR #173 的存储与单记录操作。它不注册网络路由、不接入
`eng task claim` / `eng next` / `agents-policy`，也不连接或迁移旧领取台账。
现行流程不变；此 PR 通过或合并都不代表允许恢复自动领取。

`openClaimStore(path)` 是 Node + SQLite 的单主机参考实现。同一私有本地数据库
可由多个进程使用；不在网络文件系统或多个各自持有副本的服务上部署。
部署者必须预先创建仅服务账号可访问的目录，数据库和日志不得放入 Git 或公开目录。

受信任的服务认证层负责验证调用者、GitHub 仓库与工作分支，并只向
`handle(verifiedGrant, request)` 传入经过认证和授权的
`{ repositoryId, branch, subject }`。其中 subject 是稳定的不透明主体标识；
不能从请求 JSON、查询参数、仓库文本或未验证的请求头构造授权。
请求只能包含 operation、taskId 与续期／释放所用的 version；该接口不枚举记录。
可用性只是一时的观测，不替代领取；服务故障须停止领取，不回退到本地无锁模式。

启动切换前还要选定真实身份授权、私有部署方式和切换负责人，另行实现
CLI/策略接入，冻结旧写端后验证只存在一个权威写端。保留必需的 PR 检查；
先用合成任务演练有效锁兼容、失败和回滚。本文不授权切换。

本地验收：`node --test tools/eng/tests/claims-v2.test.mjs`。
