# 租户导出：#103 验证的是哪一版测试

**#103 记录的 31 项通过，使用的是 #97 实现提交里的第二版用例。** 第一版和第二版各有 16 项新增测试，但对导出刚开始时应有几条步骤记录，预期并不相同。两版各自与当时的锁匹配。现有证据不足以认定实现偏离需求，也不能把两版说成同一份独立验收。

本次对照 [#97](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/97) 合并提交 `c9d55f99` 与[主线截点](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/412b8ef8c72098eba5a491b5786ca819194effef) `412b8ef8`（2026-12-13 12:17:53 UTC）。[#103 合并时的报告](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/8fe9aec8d3c984c2234f94942425b9e690b61423/docs/engineering/reviews/FU-M-J5-B-TAIL-cross-review.md)与[截点的报告](FU-M-J5-B-TAIL-cross-review.md)是同一个 Git 对象 `69684253ae6a44d500fe9ad97936ed248872a295`。结论仍是 `CHANGES_REQUESTED`。合并报告不等于通过评审。本次只查存档，不代签、不重开或关闭任务。

## 为什么同样是 16 项，验收含义却不同

[原评审 L5](FIX-M-J5-B-cross-review.md)关注的是后续系统轮到执行时，能否从自己的开始时间计时。两版都试图验证这一点，但记录建立的时机不同。

| 版本 | 首个系统运行时的预期 | 测试文件 SHA-256 前缀 |
| --- | --- | --- |
| [先行测试 f441f09](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/f441f09cfe1dfb639f601f7ca2bb7ef7f3d66705/packages/oss-governance/tests/fu-m-j5-b-tail.test.ts) | 已建 9 行；首个运行，其余待执行且尚未计时 | `56621c0c` |
| [实现提交 e7b1f6e](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/e7b1f6e64f700a1500a58a99e8fd43525081a41c/packages/oss-governance/tests/fu-m-j5-b-tail.test.ts) | 只建首行；后续按需建立，抽查的后续步骤起始时间不早于首步 | `1cc933d5` |

实现提交同时改变了测试和锁。后一版沿用到 #97 合并及本次截点，#103 写明的测试摘要也对应后一版。**按需建行的时序检查不能单独证明整个请求在各步交接时持续互斥。** 应分开验收这两个条件。上述差异不说明谁批准了测试变动，也不能据此定性为删测。

## 三份记录分别能证明什么

- **实现方登记**：两处台账的 `TR-000272` 都记为进程内 PGlite 测试，181 项通过、无失败或跳过。记录基于先行提交 `f441f09`，标有未提交改动；入库日志为 0 字节。摘要提到 16 项、治理模块 181 项与全量验收 83 项，范围不同，不能相加，也不能从空日志还原未提交工作区。没有原始输出不代表当时失败。
- **评审方记录**：#103 列出的治理模块 3 个文件分别是新增导出 16 项、原有导出 10 项、时序 5 项，合计 31 项。[新增导出锁](../../../.eng/test-locks/locks-fu-m-j5-b-tail-tests.json)、[原导出锁](../../../.eng/test-locks/locks-fix-m-j5-b-export-tests.json)和[时序锁](../../../.eng/test-locks/locks-fix-m-j5-b-export-race-tests.json)共引用 **4 个**文件；原导出锁还含适配器契约的 8 项声明，它们不在这次 31 项的命令中。
- **此次静态复核**：从 #97 到截点，三份锁及四个测试文件逐字节一致，文件摘要全部匹配。[治理源码](../../../packages/oss-governance/src/db-governance.ts)整体有变，但导出辅助区（953–1025 → 1068–1140）与导出、按号取件两方法（1633–1930 → 1781–2078）各自逐字节一致。比较的只是这两段，不推断外层调用、环境及真实运行行为完全相同。两处台账都是 `FU-M-J5-B-TAIL: passed`、`XR-FU-M-J5-B-TAIL: ready`。

## 交给 dot1 的复验清单

以同一待验提交和合成租户，保留测试版本、脱敏请求编号、时间和结果摘要，不保存导出正文。对照原评审的五项发现分别给出回执：

1. **持久化与完整性（F1、F5）**：在同租户的第二个独立实例按编号取回，核对系统清单、内容摘要和完成状态。失败、取消或未齐全时不得作为可交付件。明确区分模拟存储与受控对象存储。
2. **整单互斥（F2）**：把逐步计时与整单排他分开记录。给出从请求受理、各步交接到完成的连续记录，覆盖同号重试与生命周期操作，证明确实只有一个有效结果。
3. **归属与留存（F3、F4）**：独立核对发起者、授权、取件审计与批准的留存规则，在受控环境核对过期处置后的对象与摘要状态。不要把单个适配器返回成功当成全链完成。

本次未重跑业务用例，未操作实际账号、对象存储、外部服务或服务器。上述为仍需的证据，不是本次已验证结论。

## 只读复核

在包含以下提交的仓库根目录运行。#103 原报告对象另按上方固定链接核对；脚本核对截点对象及内容标记，统计测试声明，不执行测试。

```bash
python3 - <<'PY'
import hashlib, json, re, subprocess
early = 'f441f09cfe1dfb639f601f7ca2bb7ef7f3d66705'
impl = 'e7b1f6e64f700a1500a58a99e8fd43525081a41c'
base = 'c9d55f99f99e2cb1e135ba809ceb4c4e53a3fb25'
end = '412b8ef8c72098eba5a491b5786ca819194effef'
def git(*args): return subprocess.check_output(['git', *args])
def blob(r, p): return git('show', r+':'+p)
def sha(b): return hashlib.sha256(b).hexdigest()
def check(ok, label):
    if not ok: raise SystemExit('不符：'+label)
def lock(k): return '.eng/test-locks/locks-'+k+'-tests.json'
def suite(r, k):
    files = json.loads(blob(r, lock(k)))['files']
    for f in files:
        check(sha(blob(r,f['path']))==f['sha256'],f['path'])
    return [f['path'] for f in files]
report = 'docs/engineering/reviews/FU-M-J5-B-TAIL-cross-review.md'
m = blob(end,report)
check(git('rev-parse',end+':'+report).strip()==b'69684253ae6a44d500fe9ad97936ed248872a295',report)
check(b'CHANGES_REQUESTED' in m and b'31/31' in m and base.encode() in m,report)
check(git('rev-parse',impl+'^1').decode().strip()==early,'实现父提交')
keys = ['fu-m-j5-b-tail','fix-m-j5-b-export','fix-m-j5-b-export-race']
tail, = suite(early, keys[0])
before, after = blob(early,tail), blob(impl,tail)
for r in (impl,base,end):
    check(suite(r,keys[0])==[tail] and blob(r,tail)==after and
          blob(r,lock(keys[0]))==blob(impl,lock(keys[0])),r)
check(sha(before)=='56621c0c6d93a8198d9b2233b950f52e99a7c443d84c3abe69aa8b4b80bd87b5','先行测试')
check(sha(after)=='1cc933d5fd49b6dc045561c923c52c75cb46ab197f6bf2eab58af0fa91a58963'
      and sha(after).encode() in m,'第二版测试')
for data,n in [(before,9),(after,1)]:
    check(('expect(snapshotAtFirst).toHaveLength('+str(n)+')').encode() in data,'L5')
    check(len(re.findall(rb'^ *(?:it|test)\(',data,re.M))==16,'用例声明')
    print('L5 首步行数',n,sha(data))
paths = [p for k in keys for p in suite(end,k)]
check(len(set(paths))==len(paths)==4,'文件数')
for p in paths+[lock(k) for k in keys]:
    check(blob(base,p)==blob(end,p),p)
for p,expected in zip(paths,[16,10,8,5]):
    count = len(re.findall(rb'^ *(?:it|test)\(',blob(end,p),re.M))
    check(count==expected,p)
    print(p,count)
src = 'packages/oss-governance/src/db-governance.ts'
check(blob(base,src)!=blob(end,src),'治理文件整体')
for a,b,n,d in [(953,1068,73,'dc1bb8062730ef0dc4dd76de18dc7bef75b8255ba9fd829b861e76c36402c571'),
                (1633,1781,298,'cb0cb882d70e4dc7c3a12c6a75294b02e82ad4d81f02a2f5b9d1ccd1cda8ea79')]:
    for r,i in [(base,a),(end,b)]:
        check(sha(b''.join(blob(r,src).splitlines(True)[i-1:i-1+n]))==d,r)
    print('一致行数',n,d)
task = 'FU-M-J5-B-TAIL'
for r in [base,end]:
    s = json.loads(blob(r,'.eng/state.json'))
    tr = s['tests']['TR-000272']
    check(tr['task']==task and tr['result']=='pass' and tr['counts']==dict(passed=181,failed=0,skipped=0),r)
    check(tr['dirty'] and tr['git_head']==early and not blob(r,'.eng/'+tr['log']),r)
    check(all(i in tr['summary'] for i in ('PGlite','16/16','181/181','83/83')),r)
    check(s['tasks'][task]['status']=='passed' and s['tasks']['XR-'+task]['status']=='ready',r)
print('核对通过：两代测试、三份锁、四个文件、两段代码、两处台账')
PY
```
