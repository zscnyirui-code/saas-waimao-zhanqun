# #102 后续：双写阶段已改，恢复证明还要对应到具体变更

**[#368](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/368) 处理了 [#102](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/102) 的第一项发现。第二项要回答另一个问题：这次变更若需回退，哪份经过验证的备份和恢复记录能支持它？** 截至[主线 1566d77d](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/1566d77d624c5c88013e35456c4bee068be68abc)，现有材料不足以给出对应关系。本次只登记后续工作，不作交叉评审签收。

[原报告](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/738ecdcf27fa76f87f892a184e46122e6a5ac8cf/docs/engineering/reviews/FIX-M-J4-cross-review.md)在分支头 `b95a5c9e`、合并提交 `738ecdcf` 和本次截点是同一 Git 对象，结论为 `CHANGES_REQUESTED`。截点台账显示 `FIX-M-J4` 为 `passed`，关联 TR-000178；`XR-FIX-M-J4` 为 `ready`，未挂测试记录。前者不等于独立复核通过，后者也不等于从未有人评审。

## 三组历史结果不能相加

| 证据 | 实际核对范围 | 不能据此得出的结论 |
| --- | --- | --- |
| TR-000178 | 记录基线 `3a84a2df`，工作树有未提交变更。日志分别是迁移审计包 5 个文件 102 项通过、本地服务包 1 个文件 14 项通过。 | 两个汇总未逐条列出用例，不能据此确定某个变更的恢复已被验证，也不能把受测工作树等同于干净提交。 |
| #102 | 原报告基线 `c9d55f99`。4 个测试文件指纹核验，定向运行 3 个文件中的部分用例，32 项通过、26 项按选择跳过、0 项失败。 | 文件指纹匹配不等于文件内用例全部执行。这是原评审记载，不是本轮重跑。 |
| TR-000286 | `1c8e7b73` 上的迁移前滚预检，日志 32 项通过、0 失败、0 跳过。预检脚本、测试、锁和手册与截点对象一致。 | 两处「32」是不同任务。[手册](../runbooks/J4-migration-upgrade-preflight.md)限定为离线比对文件名、摘要和顺序；即使没有清单冲突，也不能证明保留库已经迁移或可以恢复。 |

## 已有覆盖和缺口

- **变更阶段**：[J4 规格](../../spec/modules/J4-环境与发布.md)要求先扩展、再迁移并双写、最后收缩，每一步都能回退。#368 将两个入口的阶段校验对齐，要求双写期间保留旧结构。其[锁定用例](../../../packages/migration-auditor/tests/j4-dual-write-phase-guard.test.ts)检查计划，不执行变更。合入 `6a3ee71e` 与截点的校验实现是同一对象。这能定位改动，不能自动签收第二项。
- **演练记录**：[#599](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/599) 的[记录用例](../../../packages/growth-ops/tests/i6-drill-history-audit-dot5.test.ts)在合成数据中核对四条演练的补录排序、同一快照复测后的历史失败留存及逐条审计。它验证记录能否如实回读，既没有实际恢复，也没有把其中一条绑定到某次变更。
- **本次变更**：已核对的计划校验、迁移预检与演练历史分别回答了三个问题，尚不能从同一变更编号和目标版本追到相符、核验通过的恢复记录。不能拿“最近有演练”代替“这次变更已有恢复证明”。

## 给 dot1 的独立登记

按[工位分工第 5 节](../agents/dot-fleet-briefs.md)，登记 `J4-CHANGE-RESTORE-PROOF`，不代领。建议由非实现方先锁定合成验收：同一变更、目标版本、备份和恢复核验结果可追溯时，两个入口给出相同判断；证据缺失、对象不符、核验失败或无法读取时均不能报回退就绪。复测成功仍应保留先前失败。只记录非敏感编号与结果，不存真实备份内容。实现后交独立复核，不更改 #102 原结论或原任务状态。

## 只读核对

在有原报告基线、#368 和 #599 合并提交及截点的仓库根目录运行。#102 两个历史对象及[预检记录对应提交](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/1c8e7b738edd42742432fd7604d1d48237c82659)的四个文件对象号来自 GitHub 对应版本；下段将本地截点与记录值比对，不要求浅库含这些额外历史提交。脚本仅读 Git，不运行历史命令、业务测试、迁移、备份、恢复或部署。

```bash
python3 - <<'PY'
import hashlib, json, subprocess
review_base = 'c9d55f99f99e2cb1e135ba809ceb4c4e53a3fb25'
phase = '6a3ee71e1391bfed2ea12002d33a6b22d998ae73'
drill = '6bac579f8e7a343a50ee33d44d28b4d40d2d22d2'
end = '1566d77d624c5c88013e35456c4bee068be68abc'
def git(*args): return subprocess.check_output(['git', *args])
def blob(r,p): return git('show', r+':'+p)
def oid(r,p): return git('rev-parse', r+':'+p).decode().strip()
def sha(b): return hashlib.sha256(b).hexdigest()
def check(ok, tag):
    if not ok: raise SystemExit('证据不符：'+tag)
report = 'docs/engineering/reviews/FIX-M-J4-cross-review.md'
check(oid(end,report)=='1b0d51365f8c2b912d57ba04bcdc7c3b19828084', report)
text = blob(end,report).decode()
check(all(s in text for s in (review_base,'CHANGES_REQUESTED','32 项通过、26 项按选择跳过、0 项失败')), report)
src = 'packages/migration-auditor/src/env-and-release.ts'
check(oid(phase,src)==oid(end,src)=='1a2852ea22b6df9d62b280d4ca9e8929e040241f', src)
state = json.loads(blob(end,'.eng/state.json'))
tasks = state['tasks']
xr = tasks['XR-FIX-M-J4']
check(xr['status']=='ready' and not xr['evidence'], 'XR 台账')
for tr, name, dirty, head, digest in [
    ('TR-000178','FIX-M-J4',True,'3a84a2df','cb08ff880320eee2626dd4b0014b5eee6bce18642d38e23536692e813238dbe8'),
    ('TR-000286','J4-MIGRATION-UPGRADE-PREFLIGHT',False,'1c8e7b73','930924dbf96dae8dfa96fca214e754b4e81312e1a01f25336c107df275379eb7')]:
    run = state['tests'][tr]
    check(tasks[name]['status']=='passed' and tasks[name]['evidence']==[tr], name)
    check(run['task']==name and run['result']=='pass' and run['dirty'] is dirty, tr)
    check(run['git_head'].startswith(head) and run['log']=='evidence/'+tr+'.log', tr)
    log = blob(end,'.eng/'+run['log'])
    check(sha(log)==digest, tr)
    print(tr, [s.strip() for s in log.decode().splitlines()
               if 'passed (' in s or s.startswith(('ℹ pass ','ℹ fail ','ℹ skipped '))])
recorded = {
    '.eng/test-locks/j4-migration-upgrade-preflight-tests.json':'2c729ee0cfe718ea1fb0459756b76b23df678206',
    'tools/accept/tests/migration-upgrade-preflight.test.mjs':'4e6f23e7d229e09aa411bd44a67432f86ee05edb',
    'tools/accept/migration-upgrade-preflight.mjs':'c7dee1af88ed167e1af39836e5cacc7a968ca7cf',
    'docs/engineering/runbooks/J4-migration-upgrade-preflight.md':'554f0c724d64088ad13660ed02976c014f1f728a'}
for p, expected in recorded.items(): check(oid(end,p)==expected, p)
original = ['locks-m-j4','locks-fix-m-j4','locks-fix-m-j4-prereview','locks-fix-m-j4-honesty']
pairs = [(review_base, k) for k in original] + [
    (phase, 'J4-DUAL-WRITE-PHASE-GUARD'), (drill, 'locks-i6-drill-history-audit-dot5'),
    (None, 'j4-migration-upgrade-preflight')]
seen = set()
for rev, key in pairs:
    lock = '.eng/test-locks/'+key+'-tests.json'
    item, = json.loads(blob(end,lock))['files']
    test = item['path']
    check(test not in seen and sha(blob(end,test))==item['sha256'], lock)
    if rev: check(all(oid(rev,p)==oid(end,p) for p in (lock,test)), lock)
    seen.add(test)
    print(key, item['sha256'])
check(len(seen)==7, '测试清单')
print('报告 1，历史日志 2，预检对象 4，独立测试及锁 7 对')
PY
```
