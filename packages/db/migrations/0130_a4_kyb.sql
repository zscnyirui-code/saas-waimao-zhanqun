-- =====================================================================
-- 0130_a4_kyb.sql · A4 企业验证与信任分级
-- 方案 §6“新增 kyb_case、kyb_document、beneficial_owner、sanction_screening”；A4-01 至 A4-13。
-- （模块卡里的 tenant.trust_tier 在库里叫 tenant.trust_level，与 packages/core 的 TRUST_LEVELS 同名，0100 已加；
--   tenant_ai_eligibility 归 H1，在 0200 段。）
--
--   * kyb_case           一个租户一件企业验证。状态取值与流转照 packages/core 的 kybMachine：
--                        提交、补件、申诉由商户推动；通过、需补件、未通过、发起复核只能由平台推动；申诉每轮只有一次。
--   * kyb_document       验证文件，属 RESTRICTED：文件在高敏存储桶里，库里只有对象键；证件号、识别结果存密文；到期清理后留一行空壳作凭证。
--   * beneficial_owner   持股 25% 以上的最终受益人与实际控制人，属 RESTRICTED：证件号存密文。
--   * sanction_screening 制裁名单筛查的每一次结果。风控结论，商户看不到；带幂等键，重放不会多筛一次、多扣一次费。
--   * tenant.trust_level 升到 T1、T2 之前，企业验证必须已通过（触发器）。
--
-- 权限矩阵里“企业验证”只有所有者一格是 ✓，其余角色不可见（共用规范 §5.2）。
-- 这几张表装的是全平台最敏感的资料，所以这条不只靠接口守：商户角色的策略再加一条“当前用户必须是本租户在任的所有者”。
-- 验证资料的保留期比租户长（共用规范 §5.5：关系终止后按各国期限），所以这四张表都不随租户级联删除，
-- 也不互相级联：到期由保留期任务逐项清理，先删存储桶里的文件，再动库里的行。
-- =====================================================================

-- ---------- kyb_case ----------
CREATE TABLE kyb_case (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL UNIQUE REFERENCES tenant(id),            -- 一个租户一件；不随租户级联删除
  status               text NOT NULL DEFAULT 'NOT_SUBMITTED'
                       CHECK (status IN ('NOT_SUBMITTED', 'IN_REVIEW', 'APPROVED', 'NEEDS_INFO', 'REJECTED')),
  review_round         int NOT NULL DEFAULT 1 CHECK (review_round >= 1),      -- 第几轮：首次是 1，每次复核加一（A4-10）
  appeal_used          boolean NOT NULL DEFAULT false,                        -- 本轮是否已经申诉过（A4-12：只有一次）
  -- 商户填写（A4-05）
  registration_country char(2) CHECK (registration_country ~ '^[A-Z]{2}$'),   -- 注册国
  registration_no      text,                                                  -- 注册号：越南税号、马来西亚 SSM 注册号、新加坡 UEN
  legal_name           text,                                                  -- 登记的公司全称
  legal_representative text,                                                  -- 法定代表人
  registered_address   text,                                                  -- 注册地址
  operating_address    text,                                                  -- 经营地址；为空表示与注册地址相同
  control_proof_method text CHECK (control_proof_method IN ('DOMAIN', 'EMAIL')),  -- A4-06 用什么证明对域名或企业邮箱的控制权
  control_proof_target text,                                                  -- 那个域名或企业邮箱的域
  submitted_by         uuid REFERENCES user_account(id),
  submitted_at         timestamptz,                                           -- 最近一次提交（含补件、申诉）
  -- 平台或系统判定
  control_verified_at  timestamptz,                                           -- A4-06 控制权验证通过的时刻
  registry_check       text CHECK (registry_check IN ('MATCH', 'MISMATCH', 'UNAVAILABLE')),  -- A4-06 官方登记库或第三方查询的结果
  registry_checked_at  timestamptz,
  risk_score           numeric(5,2) CHECK (risk_score BETWEEN 0 AND 100),     -- A4-08 风险评分
  risk_level           text CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH')),  -- 低风险自动通过；中风险要求补件；高风险进人工队列
  risk_signals         jsonb,                                                 -- 评分用到的信号（首次充值等，A4-13）
  rule_version         text,                                                  -- 判定所依据的规则版本
  decided_by           uuid REFERENCES user_account(id),                      -- 判定的平台员工；规则自动判定时为空
  decided_at           timestamptz,
  decision_reason      text,                                                  -- 结果通知里附的原因（A4-12）
  approved_at          timestamptz,
  next_review_at       timestamptz,                                           -- 下次复核（A4-10：每 12 个月）
  purge_after          date,                                                  -- 关系终止后，按所在国期限算出的清理日期
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT kyb_case_submitted_shape CHECK (
    status = 'NOT_SUBMITTED'
    OR (submitted_at IS NOT NULL AND registration_country IS NOT NULL AND registration_no IS NOT NULL AND legal_name IS NOT NULL
        AND legal_representative IS NOT NULL AND registered_address IS NOT NULL)),
  CONSTRAINT kyb_case_decided_shape CHECK (status NOT IN ('APPROVED', 'NEEDS_INFO', 'REJECTED') OR decided_at IS NOT NULL),
  CONSTRAINT kyb_case_negative_has_reason CHECK (status NOT IN ('NEEDS_INFO', 'REJECTED') OR decision_reason IS NOT NULL),
  CONSTRAINT kyb_case_approved_shape CHECK (status <> 'APPROVED' OR approved_at IS NOT NULL)
);
CREATE INDEX kyb_case_review_queue ON kyb_case (status, risk_level, submitted_at) WHERE status = 'IN_REVIEW';
CREATE INDEX kyb_case_registration ON kyb_case (registration_country, registration_no) WHERE registration_no IS NOT NULL;
CREATE INDEX kyb_case_review_due ON kyb_case (next_review_at) WHERE status = 'APPROVED';
CREATE TRIGGER kyb_case_touch_updated_at BEFORE UPDATE ON kyb_case
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE kyb_case IS 'A4 企业验证（一个租户一件）：商户填报、提交；平台或规则判定。状态与流转照 packages/core 的 kybMachine。只有所有者看得到。清理依据：purge_after';
COMMENT ON COLUMN kyb_case.legal_representative IS 'PII：法定代表人姓名';
COMMENT ON COLUMN kyb_case.registered_address IS 'PII：注册地址（个体经营时可能是住址）';
COMMENT ON COLUMN kyb_case.operating_address IS 'PII：经营地址';

-- ---------- beneficial_owner ----------
CREATE TABLE beneficial_owner (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  case_id           uuid NOT NULL,
  full_name         text NOT NULL,
  is_ubo            boolean NOT NULL DEFAULT false,                           -- 持股 25% 以上的最终受益人
  is_controller     boolean NOT NULL DEFAULT false,                           -- 实际控制人（登记股东与实际控制人不一致时，以他为准，H1-06）
  ownership_pct     numeric(5,2) CHECK (ownership_pct BETWEEN 0 AND 100),     -- 持股比例
  nationality       char(2) NOT NULL CHECK (nationality ~ '^[A-Z]{2}$'),      -- 国籍
  residence_country char(2) NOT NULL CHECK (residence_country ~ '^[A-Z]{2}$'), -- 常住地
  id_type           text CHECK (id_type IN ('PASSPORT', 'NATIONAL_ID', 'OTHER')),
  id_number_enc     bytea,                                                    -- 证件号（密文）
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES kyb_case (tenant_id, id),
  CONSTRAINT beneficial_owner_has_role CHECK (is_ubo OR is_controller),
  CONSTRAINT beneficial_owner_ubo_over_25 CHECK (NOT is_ubo OR (ownership_pct IS NOT NULL AND ownership_pct >= 25)),
  CONSTRAINT beneficial_owner_id_shape CHECK ((id_type IS NULL) = (id_number_enc IS NULL))
);
CREATE INDEX beneficial_owner_by_case ON beneficial_owner (tenant_id, case_id);
CREATE TRIGGER beneficial_owner_touch_updated_at BEFORE UPDATE ON beneficial_owner
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE beneficial_owner IS 'A4-05 持股 25% 以上的最终受益人与实际控制人，连同国籍与常住地（模型资格的判定也看这两项，H1-06）。RESTRICTED：不送任何模型；只有所有者看得到。清理依据：随 kyb_case.purge_after';
COMMENT ON COLUMN beneficial_owner.full_name IS 'PII：姓名';
COMMENT ON COLUMN beneficial_owner.nationality IS 'PII：国籍';
COMMENT ON COLUMN beneficial_owner.residence_country IS 'PII：常住地';
COMMENT ON COLUMN beneficial_owner.id_number_enc IS '高敏、PII：证件号，应用层加密后的密文';

-- ---------- kyb_document ----------
CREATE TABLE kyb_document (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  case_id             uuid NOT NULL,
  beneficial_owner_id uuid,                                                   -- 受益人、控制人的证件挂在本人名下
  doc_type            text NOT NULL CHECK (doc_type IN ('REGISTRATION_CERT', 'LEGAL_REP_ID', 'OWNER_ID', 'ADDRESS_PROOF', 'OWNERSHIP_PROOF', 'OTHER')),
  storage_key         text,                                                   -- 高敏存储桶里的对象键；清理后为空
  file_name           text,
  mime_type           text NOT NULL,
  size_bytes          bigint NOT NULL CHECK (size_bytes >= 0),
  sha256              char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  doc_number_enc      bytea,                                                  -- 证件号或登记证编号（密文）
  ocr_fields_enc      bytea,                                                  -- A4-06 自托管 OCR 识别出的字段（密文）
  ocr_check           text CHECK (ocr_check IN ('MATCH', 'MISMATCH', 'UNREADABLE')),  -- 识别结果与填写内容比对
  ocr_checked_at      timestamptz,
  review_status       text NOT NULL DEFAULT 'PENDING' CHECK (review_status IN ('PENDING', 'ACCEPTED', 'REJECTED')),
  review_note         text,                                                   -- 要求补件时，逐份说明哪里不行
  uploaded_by         uuid REFERENCES user_account(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  purge_after         date,                                                   -- 到期清理的日期
  purged_at           timestamptz,                                            -- 已清理：文件已删，敏感字段已抹掉，这一行留作凭证
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, case_id, sha256),                                        -- 同一份文件不重复入库
  FOREIGN KEY (tenant_id, case_id) REFERENCES kyb_case (tenant_id, id),
  FOREIGN KEY (tenant_id, beneficial_owner_id) REFERENCES beneficial_owner (tenant_id, id),
  CONSTRAINT kyb_document_owner_id_has_owner CHECK ((doc_type = 'OWNER_ID') = (beneficial_owner_id IS NOT NULL)),
  CONSTRAINT kyb_document_purged_shape CHECK (
    (purged_at IS NULL) = (storage_key IS NOT NULL)
    AND (purged_at IS NULL OR (file_name IS NULL AND doc_number_enc IS NULL AND ocr_fields_enc IS NULL)))
);
CREATE INDEX kyb_document_by_case ON kyb_document (tenant_id, case_id);
CREATE INDEX kyb_document_purge_due ON kyb_document (purge_after) WHERE purged_at IS NULL AND purge_after IS NOT NULL;

COMMENT ON TABLE kyb_document IS 'A4-11 企业验证文件。RESTRICTED：文件在独立的高敏存储桶里，这里只有对象键；证件号与识别结果存密文；不送任何模型；每次读取由应用写审计日志；只有所有者看得到。清理依据：purge_after，清理后 purged_at 有值、敏感字段为空';
COMMENT ON COLUMN kyb_document.file_name IS 'PII：上传时的文件名（可能含姓名）';
COMMENT ON COLUMN kyb_document.doc_number_enc IS '高敏、PII：证件号或登记证编号，应用层加密后的密文';
COMMENT ON COLUMN kyb_document.ocr_fields_enc IS '高敏、PII：识别出的字段，应用层加密后的密文';

-- ---------- sanction_screening ----------
CREATE TABLE sanction_screening (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  case_id             uuid NOT NULL,
  review_round        int NOT NULL CHECK (review_round >= 1),                 -- 为企业验证的第几轮做的
  subject_type        text NOT NULL CHECK (subject_type IN ('COMPANY', 'PERSON')),
  beneficial_owner_id uuid,                                                   -- 筛的是哪位受益人或控制人；人被删掉后置空，名字留在下一列
  screened_name       text NOT NULL,                                          -- 当时拿去筛查的名称
  provider            text NOT NULL,                                          -- 筛查服务商的代码
  provider_ref        text,                                                   -- 服务商那边的编号
  scope_version       text NOT NULL,                                          -- 筛查范围的配置版本（A4-07：范围线下确定，做成配置）
  idempotency_key     text NOT NULL,                                          -- 同一次筛查请求的幂等键
  status              text NOT NULL DEFAULT 'PENDING'
                      CHECK (status IN ('PENDING', 'CLEAR', 'POTENTIAL_MATCH', 'FALSE_POSITIVE', 'TRUE_MATCH')),
  hits                jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(hits) = 'array'),   -- 疑似命中的名单条目摘要
  requested_at        timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,                                            -- 服务商给出结果的时刻
  reviewed_by         uuid REFERENCES user_account(id),                       -- 人工判定疑似命中的平台员工
  reviewed_at         timestamptz,
  review_note         text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, case_id) REFERENCES kyb_case (tenant_id, id),
  FOREIGN KEY (tenant_id, beneficial_owner_id) REFERENCES beneficial_owner (tenant_id, id) ON DELETE SET NULL (beneficial_owner_id),
  CONSTRAINT sanction_screening_company_has_no_person CHECK (subject_type = 'PERSON' OR beneficial_owner_id IS NULL),
  CONSTRAINT sanction_screening_pending_shape CHECK ((status = 'PENDING') = (completed_at IS NULL)),
  CONSTRAINT sanction_screening_review_shape CHECK (
    (status IN ('FALSE_POSITIVE', 'TRUE_MATCH')) = (reviewed_at IS NOT NULL)
    AND (reviewed_at IS NULL) = (reviewed_by IS NULL)
    AND (reviewed_at IS NULL OR review_note IS NOT NULL))
);
-- 服务商的同一个结果（含回调重放）只入库一次
CREATE UNIQUE INDEX sanction_screening_provider_ref_uq ON sanction_screening (provider, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX sanction_screening_by_case ON sanction_screening (tenant_id, case_id, review_round);
CREATE INDEX sanction_screening_open ON sanction_screening (status, requested_at) WHERE status IN ('PENDING', 'POTENTIAL_MATCH');

COMMENT ON TABLE sanction_screening IS 'A4-07 制裁与受限地区筛查：公司名称与每位最终受益人、实际控制人各筛一次，每次一行。风控结论，商户看不到；疑似命中由平台员工判定并写明依据。清理依据：随 kyb_case.purge_after';
COMMENT ON COLUMN sanction_screening.screened_name IS 'PII：当时拿去筛查的公司名或人名';
COMMENT ON COLUMN sanction_screening.hits IS 'PII：疑似命中的名单条目摘要（名单、条目编号、相似度），不放证件号';

-- ---------- 规则：谁能推动企业验证的哪一步 ----------
CREATE FUNCTION trg_kyb_case_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_platform boolean := current_user = 'app_platform';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT is_platform
       AND (NEW.status <> 'NOT_SUBMITTED' OR NEW.review_round <> 1 OR NEW.appeal_used
            OR num_nonnulls(NEW.submitted_at, NEW.control_verified_at, NEW.registry_check, NEW.registry_checked_at, NEW.risk_score, NEW.risk_level,
                            NEW.risk_signals, NEW.rule_version, NEW.decided_by, NEW.decided_at, NEW.decision_reason, NEW.approved_at,
                            NEW.next_review_at, NEW.purge_after) <> 0) THEN
      RAISE EXCEPTION '企业验证只能从“待提交”建起，判定信息由平台填写' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION '企业验证不能换租户';
  END IF;

  IF NOT is_platform THEN
    IF ROW(NEW.control_verified_at, NEW.registry_check, NEW.registry_checked_at, NEW.risk_score, NEW.risk_level, NEW.risk_signals, NEW.rule_version,
           NEW.decided_by, NEW.decided_at, NEW.decision_reason, NEW.approved_at, NEW.next_review_at, NEW.purge_after, NEW.review_round, NEW.appeal_used)
       IS DISTINCT FROM
       ROW(OLD.control_verified_at, OLD.registry_check, OLD.registry_checked_at, OLD.risk_score, OLD.risk_level, OLD.risk_signals, OLD.rule_version,
           OLD.decided_by, OLD.decided_at, OLD.decision_reason, OLD.approved_at, OLD.next_review_at, OLD.purge_after, OLD.review_round, OLD.appeal_used) THEN
      RAISE EXCEPTION '企业验证的判定信息只能由平台填写' USING ERRCODE = '42501';
    END IF;
    IF OLD.status IN ('IN_REVIEW', 'APPROVED')
       AND ROW(NEW.registration_country, NEW.registration_no, NEW.legal_name, NEW.legal_representative, NEW.registered_address,
               NEW.operating_address, NEW.control_proof_method, NEW.control_proof_target)
           IS DISTINCT FROM
           ROW(OLD.registration_country, OLD.registration_no, OLD.legal_name, OLD.legal_representative, OLD.registered_address,
               OLD.operating_address, OLD.control_proof_method, OLD.control_proof_target) THEN
      RAISE EXCEPTION '审核中或已通过的企业验证不能直接改填报内容；公司信息变更要走复核' USING ERRCODE = '42501';
    END IF;
    -- 提交人与提交时间只在下面“提交”那一步由数据库来盖
    NEW.submitted_at := OLD.submitted_at;
    NEW.submitted_by := OLD.submitted_by;
  END IF;

  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'IN_REVIEW' AND OLD.status IN ('NOT_SUBMITTED', 'NEEDS_INFO', 'REJECTED') THEN
    -- 提交、补件、申诉：由商户推动
    IF OLD.status = 'REJECTED' THEN
      IF OLD.appeal_used THEN RAISE EXCEPTION '未通过的企业验证每轮只能申诉一次'; END IF;
      NEW.appeal_used := true;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM kyb_document d
                   WHERE d.tenant_id = NEW.tenant_id AND d.case_id = NEW.id AND d.doc_type = 'REGISTRATION_CERT' AND d.purged_at IS NULL) THEN
      RAISE EXCEPTION '提交前要上传登记证明文件';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM beneficial_owner b WHERE b.tenant_id = NEW.tenant_id AND b.case_id = NEW.id) THEN
      RAISE EXCEPTION '提交前要填写最终受益人或实际控制人';
    END IF;
    NEW.submitted_at := now();
    IF NOT is_platform THEN NEW.submitted_by := app_user_id(); END IF;
  ELSIF OLD.status = 'IN_REVIEW' AND NEW.status IN ('APPROVED', 'NEEDS_INFO', 'REJECTED') THEN
    IF NOT is_platform THEN
      RAISE EXCEPTION '企业验证的结果只能由平台判定' USING ERRCODE = '42501';
    END IF;
    IF NEW.status = 'APPROVED' THEN
      -- 制裁筛查不能省（A4-07）：本轮必须筛过公司名称和每一位受益人、控制人，而且都已了结、没有确认命中
      IF NOT EXISTS (SELECT 1 FROM sanction_screening s
                     WHERE s.tenant_id = NEW.tenant_id AND s.case_id = NEW.id AND s.review_round = NEW.review_round
                       AND s.subject_type = 'COMPANY' AND s.status IN ('CLEAR', 'FALSE_POSITIVE')) THEN
        RAISE EXCEPTION '通过之前，本轮要先对公司名称做完制裁筛查';
      END IF;
      IF EXISTS (SELECT 1 FROM beneficial_owner b
                 WHERE b.tenant_id = NEW.tenant_id AND b.case_id = NEW.id
                   AND NOT EXISTS (SELECT 1 FROM sanction_screening s
                                   WHERE s.tenant_id = b.tenant_id AND s.beneficial_owner_id = b.id AND s.review_round = NEW.review_round
                                     AND s.status IN ('CLEAR', 'FALSE_POSITIVE'))) THEN
        RAISE EXCEPTION '通过之前，本轮要先对每一位最终受益人和实际控制人做完制裁筛查';
      END IF;
      IF EXISTS (SELECT 1 FROM sanction_screening s
                 WHERE s.tenant_id = NEW.tenant_id AND s.case_id = NEW.id AND s.review_round = NEW.review_round
                   AND s.status IN ('PENDING', 'POTENTIAL_MATCH', 'TRUE_MATCH')) THEN
        RAISE EXCEPTION '本轮还有没了结的筛查，或有确认命中制裁名单的结果，不能通过';
      END IF;
      NEW.approved_at := now();
    END IF;
    NEW.decided_at := now();
  ELSIF OLD.status = 'APPROVED' AND NEW.status = 'IN_REVIEW' THEN
    -- 复核：到期、信息变更、被投诉时由平台发起（A4-10）；新的一轮重新有一次申诉机会
    IF NOT is_platform THEN
      RAISE EXCEPTION '复核只能由平台发起' USING ERRCODE = '42501';
    END IF;
    NEW.review_round := OLD.review_round + 1;
    NEW.appeal_used := false;
  ELSE
    RAISE EXCEPTION '企业验证不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER kyb_case_guard BEFORE INSERT OR UPDATE ON kyb_case
  FOR EACH ROW EXECUTE FUNCTION trg_kyb_case_guard();

-- 文件与受益人：商户只能在待提交、需补件、未通过（准备申诉）时增删改；审核中、已通过时锁定
CREATE FUNCTION trg_kyb_material_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  IF current_user = 'app_platform' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    SELECT k.status INTO v_status FROM kyb_case k WHERE k.tenant_id = OLD.tenant_id AND k.id = OLD.case_id;
  ELSE
    SELECT k.status INTO v_status FROM kyb_case k WHERE k.tenant_id = NEW.tenant_id AND k.id = NEW.case_id;
  END IF;
  IF v_status IS NULL OR v_status NOT IN ('NOT_SUBMITTED', 'NEEDS_INFO', 'REJECTED') THEN
    RAISE EXCEPTION '企业验证审核中或已通过，资料已锁定；公司信息变更要走复核' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER kyb_document_guard BEFORE INSERT OR UPDATE OR DELETE ON kyb_document
  FOR EACH ROW EXECUTE FUNCTION trg_kyb_material_guard();
CREATE TRIGGER beneficial_owner_guard BEFORE INSERT OR UPDATE OR DELETE ON beneficial_owner
  FOR EACH ROW EXECUTE FUNCTION trg_kyb_material_guard();

-- ---------- 保护 ----------
SELECT app_secure_tenant_table('kyb_case', 'SELECT, INSERT, UPDATE');
SELECT app_secure_tenant_table('beneficial_owner', 'SELECT, INSERT, UPDATE, DELETE');
-- 文件：商户能看、能删（锁定前）；上传时只能填自己该填的列，审核结论、识别结果、清理标记由平台写；传上来就不能改
SELECT app_secure_tenant_table('kyb_document', 'SELECT, DELETE');
GRANT INSERT (id, tenant_id, case_id, beneficial_owner_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256, doc_number_enc, uploaded_by)
  ON kyb_document TO app_user;
-- 筛查结果：商户角色没有任何权限
SELECT app_secure_tenant_table('sanction_screening', '');

-- 只有本租户在任的所有者看得到、动得了企业验证的三张表（权限矩阵“企业验证”一行）。
-- 这是在“限定本租户”之外再加的一道：两条都满足才放行。没带用户身份的后台任务要用平台角色。
CREATE POLICY owner_only ON kyb_case AS RESTRICTIVE FOR ALL TO app_user
  USING (EXISTS (SELECT 1 FROM membership m
                 WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.role = 'OWNER' AND m.status = 'ACTIVE'));
CREATE POLICY owner_only ON kyb_document AS RESTRICTIVE FOR ALL TO app_user
  USING (EXISTS (SELECT 1 FROM membership m
                 WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.role = 'OWNER' AND m.status = 'ACTIVE'));
CREATE POLICY owner_only ON beneficial_owner AS RESTRICTIVE FOR ALL TO app_user
  USING (EXISTS (SELECT 1 FROM membership m
                 WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.role = 'OWNER' AND m.status = 'ACTIVE'));

-- ---------- tenant：信任等级升级要有已通过的企业验证 ----------
-- T1 的含义是“企业已验证”，T2 在它之上再加支付机构审核（A4-01）。新租户一律从 T0 开始。
-- 复核期间（企业验证回到审核中）等级不自动下降，降级由平台按复核结果处置。
CREATE FUNCTION trg_tenant_trust_requires_kyb() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.trust_level IN ('T1', 'T2') THEN
      RAISE EXCEPTION '新租户从 T0 开始，企业验证通过后才能升级';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.trust_level IN ('T1', 'T2') AND NEW.trust_level > OLD.trust_level
     AND NOT EXISTS (SELECT 1 FROM kyb_case k WHERE k.tenant_id = NEW.id AND k.status = 'APPROVED') THEN
    RAISE EXCEPTION '信任等级升到 % 之前，企业验证必须已通过', NEW.trust_level;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_trust_requires_kyb BEFORE INSERT OR UPDATE OF trust_level ON tenant
  FOR EACH ROW EXECUTE FUNCTION trg_tenant_trust_requires_kyb();

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('kyb_case', 'TENANT', 'A4', false, false, '企业验证；只有所有者可见；结果只能由平台判定；不随租户级联删除'),
  ('kyb_document', 'TENANT', 'A4', false, false, 'RESTRICTED：验证文件，证件号存密文；只有所有者可见；商户不能改，审核中不能删'),
  ('beneficial_owner', 'TENANT', 'A4', false, false, 'RESTRICTED：最终受益人与实际控制人，证件号存密文；只有所有者可见'),
  ('sanction_screening', 'TENANT', 'A4', false, false, '制裁筛查结果；商户角色没有任何权限');
