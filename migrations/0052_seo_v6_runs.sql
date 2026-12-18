CREATE TABLE seo_v6_runs (
 run_id TEXT PRIMARY KEY NOT NULL REFERENCES seo_editorial_runs(run_id),
 policy_revision TEXT NOT NULL CHECK(length(policy_revision) BETWEEN 12 AND 32),
 text_model TEXT NOT NULL CHECK(text_model='gpt-6.2-sol'),
 reasoning_effort TEXT NOT NULL CHECK(reasoning_effort='medium')
);
CREATE TRIGGER seo_v6_run_only_before_job BEFORE INSERT ON seo_v6_runs
WHEN EXISTS(SELECT 1 FROM seo_v6_runs WHERE run_id=NEW.run_id)
 OR NOT EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=NEW.run_id AND status='pending' AND candidate_index=0 AND job_id IS NULL)
 OR EXISTS(SELECT 1 FROM seo_editorial_jobs WHERE run_id=NEW.run_id)
BEGIN SELECT RAISE(ABORT,'seo_v6_new_only'); END;
CREATE TRIGGER seo_v6_run_update BEFORE UPDATE ON seo_v6_runs BEGIN SELECT RAISE(ABORT,'seo_v6_immutable'); END;
CREATE TRIGGER seo_v6_run_delete BEFORE DELETE ON seo_v6_runs BEGIN SELECT RAISE(ABORT,'seo_v6_immutable'); END;

CREATE TABLE seo_v6_jobs (
 job_id TEXT PRIMARY KEY NOT NULL REFERENCES seo_v5_job_models(job_id),
 run_id TEXT NOT NULL REFERENCES seo_v6_runs(run_id)
);
CREATE TRIGGER seo_v6_job_binding BEFORE INSERT ON seo_v6_jobs
WHEN EXISTS(SELECT 1 FROM seo_v6_jobs WHERE job_id=NEW.job_id)
 OR NOT EXISTS(SELECT 1 FROM seo_editorial_jobs WHERE id=NEW.job_id AND run_id=NEW.run_id AND status='queued')
BEGIN SELECT RAISE(ABORT,'seo_v6_job_binding'); END;
CREATE TRIGGER seo_v6_job_update BEFORE UPDATE ON seo_v6_jobs BEGIN SELECT RAISE(ABORT,'seo_v6_immutable'); END;
CREATE TRIGGER seo_v6_job_delete BEFORE DELETE ON seo_v6_jobs BEGIN SELECT RAISE(ABORT,'seo_v6_immutable'); END;

DROP TRIGGER seo_v5_call_validate;
CREATE TRIGGER seo_v5_call_validate BEFORE INSERT ON seo_v5_model_calls BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM seo_v5_job_models m JOIN seo_editorial_jobs j ON j.id=m.job_id
 JOIN seo_editorial_runs r ON r.run_id=j.run_id
 LEFT JOIN seo_v6_jobs v ON v.job_id=j.id
 LEFT JOIN seo_v6_runs b ON b.run_id=v.run_id
 WHERE m.job_id=NEW.job_id AND r.budget_run_id=NEW.budget_run_id
 AND NOT EXISTS(SELECT 1 FROM seo_budget_calls WHERE id=NEW.call_id)
 AND ((NEW.phase='generation' AND j.call_id=NEW.call_id) OR EXISTS(SELECT 1 FROM seo_all_checks c WHERE c.job_id=j.id AND c.call_id=NEW.call_id AND c.phase=NEW.phase))
 AND NEW.model=COALESCE(b.text_model,m.text_model))
 OR EXISTS(SELECT 1 FROM seo_v5_model_calls WHERE call_id=NEW.call_id)
 THEN RAISE(ABORT,'seo_v5_call_identity') END;
END;

-- Preserve the historical trial rows and constraints; only a new v6 trial may extend its clock.
CREATE TABLE seo_v6_trial_deadlines (
 root_run_id TEXT PRIMARY KEY NOT NULL REFERENCES seo_fallback_trials(root_run_id),
 deadline INTEGER NOT NULL
);
CREATE TRIGGER seo_v6_trial_deadline_before_attempt BEFORE INSERT ON seo_v6_trial_deadlines
WHEN EXISTS(SELECT 1 FROM seo_v6_trial_deadlines WHERE root_run_id=NEW.root_run_id)
 OR NOT EXISTS(SELECT 1 FROM seo_fallback_trials WHERE root_run_id=NEW.root_run_id
 AND NEW.deadline>created_at AND NEW.deadline<=created_at+1209600000)
 OR EXISTS(SELECT 1 FROM seo_fallback_attempts WHERE root_run_id=NEW.root_run_id)
BEGIN SELECT RAISE(ABORT,'seo_v6_trial_deadline'); END;
CREATE TRIGGER seo_v6_trial_deadline_update BEFORE UPDATE ON seo_v6_trial_deadlines BEGIN SELECT RAISE(ABORT,'seo_v6_immutable'); END;
CREATE TRIGGER seo_v6_trial_deadline_delete BEFORE DELETE ON seo_v6_trial_deadlines BEGIN SELECT RAISE(ABORT,'seo_v6_immutable'); END;
CREATE VIEW seo_effective_fallback_trials AS
 SELECT t.root_run_id,t.version,t.created_at,COALESCE(v.deadline,t.deadline) AS deadline
 FROM seo_fallback_trials t LEFT JOIN seo_v6_trial_deadlines v USING(root_run_id);

DROP TRIGGER seo_fallback_attempt_guard;
CREATE TRIGGER seo_fallback_attempt_guard BEFORE INSERT ON seo_fallback_attempts BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=NEW.run_id OR budget_run_id=NEW.budget_run_id)
 OR EXISTS(SELECT 1 FROM seo_budget_runs WHERE id=NEW.budget_run_id)
 OR NOT EXISTS(SELECT 1 FROM seo_effective_fallback_trials t WHERE t.root_run_id=NEW.root_run_id
 AND NEW.created_at>=t.created_at AND NEW.created_at<t.deadline)
 OR (NEW.ordinal=1 AND (NEW.run_id!=NEW.root_run_id OR NEW.previous_receipt_sha256 IS NOT NULL))
 OR (NEW.ordinal>1 AND NOT EXISTS(
 SELECT 1 FROM seo_fallback_attempts a JOIN seo_research_rejections x ON x.run_id=a.run_id
 JOIN seo_editorial_runs r ON r.run_id=a.run_id JOIN seo_editorial_jobs j ON j.id=x.job_id
 WHERE a.root_run_id=NEW.root_run_id AND a.ordinal=NEW.ordinal-1
 AND x.receipt_sha256=NEW.previous_receipt_sha256 AND j.callback_recorded=1
 AND j.generation_started=0 AND j.publication_started=0 AND j.next_step=0 AND j.call_id IS NULL
 AND r.pr_url IS NULL AND json_extract(x.receipt_json,'$.reason')='confirmed_insufficient'
 AND json_array_length(x.receipt_json,'$.refs')=0 AND json_array_length(x.receipt_json,'$.pullRequests')=0))
 THEN RAISE(ABORT,'seo_fallback_attempt_denied') END;
END;

DROP TRIGGER seo_fallback_run_insert;
CREATE TRIGGER seo_fallback_run_insert BEFORE INSERT ON seo_editorial_runs
WHEN EXISTS(SELECT 1 FROM seo_fallback_attempts WHERE run_id=NEW.run_id) BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM seo_fallback_attempts a JOIN seo_effective_fallback_trials t USING(root_run_id)
 WHERE a.run_id=NEW.run_id AND a.budget_run_id=NEW.budget_run_id AND NEW.deadline=t.deadline
 AND NEW.created_at=a.created_at AND json_array_length(NEW.candidates_json)=1)
 THEN RAISE(ABORT,'seo_fallback_run_identity') END;
END;

DROP TRIGGER seo_fallback_preflight_guard;
CREATE TRIGGER seo_fallback_preflight_guard BEFORE INSERT ON seo_fallback_preflights BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM seo_editorial_jobs j JOIN seo_fallback_attempts a ON a.run_id=j.run_id
 JOIN seo_effective_fallback_trials t USING(root_run_id) WHERE j.id=NEW.job_id AND j.status='inspecting'
 AND j.generation_started=0 AND NEW.created_at<t.deadline AND NEW.created_at>=t.created_at
 AND NEW.maximum_micros+COALESCE((SELECT SUM(b.reserved_micros) FROM seo_budget_calls b
 JOIN seo_fallback_attempts x ON x.budget_run_id=b.run_id WHERE x.root_run_id=t.root_run_id),0)<=1250000)
 THEN RAISE(ABORT,'seo_fallback_preflight_denied') END;
END;

DROP TRIGGER seo_fallback_budget_cap;
CREATE TRIGGER seo_fallback_budget_cap BEFORE INSERT ON seo_budget_calls
WHEN EXISTS(SELECT 1 FROM seo_fallback_attempts WHERE budget_run_id=NEW.run_id) BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM seo_fallback_attempts a JOIN seo_effective_fallback_trials t USING(root_run_id)
 JOIN seo_editorial_runs r ON r.run_id=a.run_id JOIN seo_fallback_preflights p ON p.job_id=r.job_id
 WHERE a.budget_run_id=NEW.run_id AND NEW.created_at>=a.created_at AND NEW.created_at<t.deadline
 AND NEW.reserved_micros+COALESCE((SELECT SUM(b.reserved_micros) FROM seo_budget_calls b
 JOIN seo_fallback_attempts x ON x.budget_run_id=b.run_id WHERE x.root_run_id=t.root_run_id),0)<=1250000)
 THEN RAISE(ABORT,'seo_fallback_budget_exhausted') END;
END;

DROP TRIGGER seo_fallback_budget_identity;
CREATE TRIGGER seo_fallback_budget_identity BEFORE INSERT ON seo_budget_runs
WHEN EXISTS(SELECT 1 FROM seo_fallback_attempts WHERE budget_run_id=NEW.id) BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM seo_fallback_attempts a JOIN seo_effective_fallback_trials t USING(root_run_id)
 WHERE a.budget_run_id=NEW.id AND NEW.deadline=t.deadline AND NEW.run_limit_micros=1250000)
 THEN RAISE(ABORT,'seo_fallback_budget_identity') END;
END;

CREATE TABLE seo_v6_resume_polls (
 job_id TEXT PRIMARY KEY NOT NULL REFERENCES seo_v6_jobs(job_id),
 next_poll_after INTEGER NOT NULL
);
CREATE TRIGGER seo_v6_fallback_mode BEFORE INSERT ON seo_v6_runs
WHEN NOT EXISTS(
 SELECT 1 FROM seo_fallback_attempts a JOIN seo_v6_trial_deadlines d USING(root_run_id)
 WHERE a.run_id=NEW.run_id)
BEGIN SELECT RAISE(ABORT,'seo_v6_fallback_mode'); END;

CREATE TRIGGER seo_v6_bound_identity BEFORE UPDATE ON seo_editorial_jobs
WHEN EXISTS(SELECT 1 FROM seo_v6_jobs WHERE job_id=OLD.id)
 AND (NEW.site_id IS NOT OLD.site_id OR NEW.candidate_index IS NOT OLD.candidate_index
 OR (OLD.github_run_id IS NOT NULL AND NEW.github_run_id IS NOT OLD.github_run_id)
 OR (OLD.base_sha IS NOT NULL AND NEW.base_sha IS NOT OLD.base_sha)
 OR (OLD.source_sha256 IS NOT NULL AND NEW.source_sha256 IS NOT OLD.source_sha256))
BEGIN SELECT RAISE(ABORT,'seo_v6_bound_identity'); END;
