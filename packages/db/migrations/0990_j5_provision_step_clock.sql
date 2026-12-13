-- FU-M-J5-G-TAIL: preserve the 0145 state/role guards, but timestamp transitions when they happen, not when the transaction began.
CREATE OR REPLACE FUNCTION trg_provision_run_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.attempts <> 0 OR num_nonnulls(NEW.started_at, NEW.finished_at, NEW.external_ref, NEW.result, NEW.last_error) <> 0 THEN
      RAISE EXCEPTION '编排步骤只能从“待执行”建起，执行结果由后面的流转写';
    END IF;
    SELECT o.kind, o.status INTO c FROM oss_component o WHERE o.key = NEW.system;
    IF c.kind IS DISTINCT FROM 'SYSTEM' THEN
      RAISE EXCEPTION '% 不是独立部署的系统，没有租户数据可编排', NEW.system;
    END IF;
    -- 开户、恢复只对采用中的系统做；停用、删除、导出、清理、对账对已退出的系统照样要做（那里可能还有租户数据）
    IF NEW.action IN ('PROVISION', 'RESUME') AND c.status <> 'ADOPTED' THEN
      RAISE EXCEPTION '系统 % 不在采用中（%），不能开户或恢复', NEW.system, c.status;
    END IF;
    IF c.status NOT IN ('ADOPTED', 'RETIRED') THEN
      RAISE EXCEPTION '系统 % 没有采用过（%），不能编排', NEW.system, c.status;
    END IF;
    -- 同一次编排只属于一个租户、一个动作：“这次请求做完了没有”才问得清楚
    IF EXISTS (SELECT 1 FROM provision_run p
               WHERE p.request_id = NEW.request_id AND (p.tenant_id <> NEW.tenant_id OR p.action <> NEW.action)) THEN
      RAISE EXCEPTION '编排请求 % 已用于别的租户或别的动作', NEW.request_id;
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.request_id, NEW.action, NEW.system, NEW.idempotency_key, NEW.requested_by, NEW.reason, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.request_id, OLD.action, OLD.system, OLD.idempotency_key, OLD.requested_by, OLD.reason, OLD.created_at) THEN
    RAISE EXCEPTION '编排步骤的租户、请求、动作、系统、幂等键和发起信息不可改';
  END IF;
  IF OLD.status = 'SUCCEEDED' THEN
    RAISE EXCEPTION '已成功的编排步骤是执行记录，不可改';
  END IF;

  -- 尝试次数和时间只由下面的流转来盖，应用传什么都不算
  NEW.attempts := OLD.attempts;
  NEW.started_at := OLD.started_at;
  NEW.finished_at := OLD.finished_at;
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF NEW.status = 'RUNNING' AND OLD.status IN ('PENDING', 'FAILED') THEN
    NEW.attempts := OLD.attempts + 1;
    NEW.started_at := clock_timestamp();
    NEW.finished_at := NULL;
  ELSIF OLD.status = 'RUNNING' AND NEW.status IN ('SUCCEEDED', 'FAILED') THEN
    NEW.finished_at := clock_timestamp();
  ELSE
    RAISE EXCEPTION '编排步骤不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
