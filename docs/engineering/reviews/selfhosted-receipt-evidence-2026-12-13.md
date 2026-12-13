# 九套自托管系统：两份评审已合并，验收仍需补证

**[#104](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/104) 和 [#105](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/105) 合入的是两份要求修改的报告，不是两份验收通过回执。** 本文比对 [#74](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/74) 的合并提交与[固定主线截点](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/1fd2d1c63d1d6af2484700955bc0ccfdca212b6b...f0e82eb75cfd0223b9542548ba3a4d6c0bca4ecf)。只核对存档，不重新评审或更改台账。

## 评审与台账分别记录了什么

| 原任务 | 登记的通过数 | 已合并的原评审 | 仍需核对 |
| --- | ---: | --- | --- |
| FIX-FRZ-07 | TR-000249，165 | [#104 原报告](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/9c4ae4e86740b6c351b63965d581e7b96480a4d1/docs/engineering/reviews/FIX-FRZ-07-cross-review.md) | 九项归档都有记录，但不能从汇总值确认每个系统实际完成了所要求的生命周期与隔离验收。 |
| FIX-IMG-CVE | TR-000248，82 | [#105 原报告](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/e403784d982fcf17c7c8099fb75bf16d1626413f/docs/engineering/reviews/FIX-IMG-CVE-cross-review.md) | 镜像摘要匹配不代表对应扫描全部通过。原报告要求补充逐项绑定的扫描证据，不能从演练结果推断当前扫描结论。 |

两份评审均于 2026-12-12 16:30:31 UTC 合入，每个 PR 只改一个文件。按各自合并提交从 GitHub 读取报告对象，与截点主线逐份比对一致。本次用 `verify-review` 核对两份报告的结构与角色字段，读到的结论均为 `CHANGES_REQUESTED`。

在 #74 合入时和本次截点，两项修复均为 `passed`，不是 `completed`；对应的两项 XR 仍为 `ready`，没有关联测试记录。**不能据此把原评审当成没有人做过。** 早期阻塞 B-015 在 12 月 9 日已记为解决，早于两份评审合入，也不能替代签收。

## 空日志与完整归档并不矛盾

- **测试登记。** 两条 TR 均记为 `pass`，记录的工作树基线为 `a23a1558`，带未提交变更，耗时字段为 0。两份日志在 #74 与截点都存在，但均为 0 字节。[记录入口](../../../tools/eng/lib/records.mjs)允许登记计数而不附运行输出。空日志只能说明不能凭它还原执行过程，不能断言未运行或登记有误。
- **独立演练归档。** 清单、报告和原始归档在两端分别是同一 Git 对象。三者系统标识集合相同，各有九项。报告与归档都标注 2026-12-09 11:41:12 UTC，原始文件 SHA-256 与报告引用相符，报告的九条记录均标为成功。这证明文件对应关系，不是九套系统的新实测，也不能代替上述两份日志。

## 复核需要的回执

按[工位分工第 5 节](../agents/dot-fleet-briefs.md)，修复归 dot1，修复后由非实现方复核。两项均需标明修复提交、受控环境类别、运行时间、可核验的运行编号和产物摘要。#104 另需逐系统的预期、实测与清理结果；#105 另需逐镜像的固定摘要、扫描时间、扫描工具与数据库版本、原门槛判定。只附非敏感摘要和受控证据位置，不公开原始交互或配置。此次没有连接服务器、启动容器、扫描、部署或调整门禁。

## 只读复核

从含 #74 合并提交及截点对象的仓库根目录运行。下段核对台账、归档及截点报告对象；预期的两个报告对象号来自上表固定版本。脚本不调用外部服务，不执行记录中的命令，也不打印原始归档内容。

```bash
python3 - <<'PY'
import hashlib, json, subprocess
start = '1fd2d1c63d1d6af2484700955bc0ccfdca212b6b'
end = 'f0e82eb75cfd0223b9542548ba3a4d6c0bca4ecf'
def git(*args): return subprocess.check_output(['git',*args])
def blob(rev, p): return git('show',rev+':'+p)
def oid(rev, p): return git('rev-parse',rev+':'+p).decode().strip()
def check(ok, label):
    if not ok: raise SystemExit('证据不符：'+label)
items = [
    ('FIX-FRZ-07','TR-000249',165,'d0a87e68952d15d9a2e401b0f37aa06773a0d48b'),
    ('FIX-IMG-CVE','TR-000248',82,'f096e4935f8ac7930cf889acf2dc4f3ab375aea2'),
]
for task, tr, count, expected in items:
    p = 'docs/engineering/reviews/'+task+'-cross-review.md'
    check(oid(end,p)==expected and 'CHANGES_REQUESTED' in blob(end,p).decode(), task)
    print(task,expected)
files = ['infra/selfhosted/'+name+'.json' for name in
         ('selfhosted-stack','verification-report','verification-raw-evidence')]
for p in files: check(oid(start,p)==oid(end,p), p)
for rev in (start,end):
    s = json.loads(blob(rev,'.eng/state.json'))
    check(s['blockers']['B-015']['status']=='resolved', 'B-015')
    for task, tr, count, _ in items:
        orig, xr, run = s['tasks'][task],s['tasks']['XR-'+task],s['tests'][tr]
        check(orig['status']=='passed' and orig['evidence']==[tr], task)
        check(xr['status']=='ready' and not xr['evidence'], 'XR-'+task)
        check(run['task']==task and run['result']=='pass' and run['counts']['passed']==count, tr)
        check(run['dirty'] and run['duration_ms']==0 and run['git_head'].startswith('a23a1558'), tr)
        check(run['log']=='evidence/'+tr+'.log' and len(blob(rev,'.eng/'+run['log']))==0, tr)
        print(rev[:8],tr,count,'log bytes: 0')
stack, report, raw = [blob(end,p) for p in files]
a, b, c = map(json.loads,(stack,report,raw))
digest = hashlib.sha256(raw).hexdigest()
check(b['rawEvidenceFile']==files[2] and digest==b['rawEvidenceSha256'], '归档摘要')
check(b['verifiedAtIso']==c['verifiedAtIso'], '归档时刻')
check(len(a['services'])==len(b['systems'])==len(c['systems'])==9, '数量')
keys = {x['key'] for x in a['services']}
check(len(keys)==9 and all({x['system'] for x in v['systems']}==keys for v in (b,c)), '系统集合')
check(b['allNinePassed'] is True and all(x['ok'] is True for x in b['systems']), '报告原始标记')
print('归档条目',len(keys),b['verifiedAtIso'],digest)
PY
```
