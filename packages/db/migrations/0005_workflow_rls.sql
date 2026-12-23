-- Row-level security and grants for the workflow and controls tables (SPEC 5.1, 6.1, 9).
GRANT SELECT, INSERT, UPDATE ON deals, workflow_instances, tasks, sla_timers TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT ON workflow_transitions TO app_rw;--> statement-breakpoint

-- Deals: platform staff see all; a borrower sees only its own deals. Only staff write.
ALTER TABLE deals ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY deals_read ON deals FOR SELECT TO app_rw USING (app_is_platform() OR borrower_org_id = app_org_id());--> statement-breakpoint
CREATE POLICY deals_insert ON deals FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY deals_update ON deals FOR UPDATE TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint

ALTER TABLE workflow_instances ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workflow_instances_read ON workflow_instances FOR SELECT TO app_rw USING (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint
CREATE POLICY workflow_instances_insert ON workflow_instances FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY workflow_instances_update ON workflow_instances FOR UPDATE TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform());--> statement-breakpoint

-- Transitions are append-only: no UPDATE or DELETE grant.
ALTER TABLE workflow_transitions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workflow_transitions_read ON workflow_transitions FOR SELECT TO app_rw
  USING (app_is_platform() OR instance_id IN (SELECT w.id FROM workflow_instances w WHERE w.org_id = app_org_id()));--> statement-breakpoint
CREATE POLICY workflow_transitions_insert ON workflow_transitions FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint

-- Tasks: staff see all; everyone else sees and works only tasks for their own organisation.
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tasks_read ON tasks FOR SELECT TO app_rw USING (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint
CREATE POLICY tasks_insert ON tasks FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY tasks_update ON tasks FOR UPDATE TO app_rw
  USING (app_is_platform() OR org_id = app_org_id()) WITH CHECK (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint

ALTER TABLE sla_timers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY sla_timers_read ON sla_timers FOR SELECT TO app_rw USING (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint
CREATE POLICY sla_timers_write ON sla_timers FOR INSERT TO app_rw WITH CHECK (app_is_platform());--> statement-breakpoint
CREATE POLICY sla_timers_update ON sla_timers FOR UPDATE TO app_rw
  USING (app_is_platform() OR org_id = app_org_id()) WITH CHECK (app_is_platform() OR org_id = app_org_id());--> statement-breakpoint

-- Controls hub: platform only. Control runs and KRI readings are append-only.
GRANT SELECT, INSERT, UPDATE ON controls TO app_rw;--> statement-breakpoint
GRANT SELECT, INSERT ON control_runs, kri_values TO app_rw;--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['controls','control_runs','kri_values'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO app_rw USING (app_is_platform()) WITH CHECK (app_is_platform())', t || '_platform', t);
  END LOOP;
END $$;
