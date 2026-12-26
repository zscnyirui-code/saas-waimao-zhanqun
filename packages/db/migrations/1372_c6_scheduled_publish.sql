-- C6-10 scheduled publish: a member schedules a publish, the server runner publishes it once as that member.
-- publish_runner_heartbeat tells the admin whether that runner is alive; without it no schedule is accepted.
CREATE TABLE scheduled_publish (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  requested_by   uuid NOT NULL REFERENCES user_account(id),
  scheduled_at   timestamptz NOT NULL,
  time_zone      text NOT NULL CHECK (char_length(time_zone) BETWEEN 1 AND 64),
  locale         text NOT NULL CHECK (locale IN ('en', 'zh-CN')),
  note           text CHECK (char_length(note) <= 200),
  status         text NOT NULL DEFAULT 'PENDING'
                   CHECK (status IN ('PENDING', 'RUNNING', 'PUBLISHED', 'CANCELLED', 'BLOCKED', 'FAILED', 'MISSED')),
  changed_by     uuid REFERENCES user_account(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  started_at     timestamptz,
  dispatched_at  timestamptz,
  finished_at    timestamptz,
  version_number integer,
  reason_code    text CHECK (char_length(reason_code) <= 40),
  reason_detail  text CHECK (char_length(reason_detail) <= 1000),
  UNIQUE (tenant_id, id)
);
CREATE INDEX scheduled_publish_due ON scheduled_publish (scheduled_at) WHERE status = 'PENDING';
CREATE INDEX scheduled_publish_by_tenant ON scheduled_publish (tenant_id, created_at DESC);
SELECT app_secure_tenant_table('scheduled_publish', 'SELECT, INSERT');
GRANT UPDATE (scheduled_at, time_zone, status, changed_by, updated_at, dispatched_at) ON scheduled_publish TO app_user;

-- A member session may only book, move or cancel (owner or admin), and hand a running row to the publisher once.
CREATE FUNCTION trg_scheduled_publish_member_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'app_user' THEN RETURN NEW; END IF;
  IF app_initiator() IS DISTINCT FROM 'MEMBER' OR coalesce(app_member_role(NEW.tenant_id, app_user_id()), '') NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'only an owner or admin can change a scheduled publish' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.requested_by <> app_user_id() OR NEW.status <> 'PENDING' OR NEW.dispatched_at IS NOT NULL OR NEW.started_at IS NOT NULL THEN
      RAISE EXCEPTION 'a new scheduled publish must be pending and booked in your own name' USING ERRCODE = '42501';
    END IF;
  ELSIF OLD.status = 'PENDING' THEN
    IF NEW.status NOT IN ('PENDING', 'CANCELLED') OR NEW.dispatched_at IS NOT NULL THEN
      RAISE EXCEPTION 'a pending schedule can only be moved or cancelled' USING ERRCODE = '55000';
    END IF;
  ELSIF NOT (OLD.status = 'RUNNING' AND NEW.status = 'RUNNING' AND OLD.dispatched_at IS NULL AND OLD.requested_by = app_user_id()
             AND NEW.scheduled_at = OLD.scheduled_at) THEN
    RAISE EXCEPTION 'this schedule can no longer be changed' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scheduled_publish_member_guard BEFORE INSERT OR UPDATE ON scheduled_publish
  FOR EACH ROW EXECUTE FUNCTION trg_scheduled_publish_member_guard();

CREATE TABLE publish_runner_heartbeat (
  id          boolean PRIMARY KEY DEFAULT true CHECK (id),
  last_run_at timestamptz NOT NULL
);
SELECT app_secure_platform_table('publish_runner_heartbeat', true);

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('scheduled_publish', 'TENANT', 'C6', false, false, 'Scheduled publishes and their outcome'),
  ('publish_runner_heartbeat', 'PLATFORM', 'C6', false, false, 'Last successful run of the scheduled publish runner');
