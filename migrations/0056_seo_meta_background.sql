-- Like v5, retain the legacy adapter contract and pin the provider on new runs.
-- NULL means the original Sol Batch contract. Existing runs are immutable.
ALTER TABLE seo_v6_runs ADD COLUMN background_model TEXT
 CHECK(background_model IS NULL OR background_model='muse-ember-1.1');
ALTER TABLE seo_v6_runs ADD COLUMN background_effort TEXT
 CHECK((background_model IS NULL AND background_effort IS NULL)
    OR (background_model IS NOT NULL AND background_effort IS 'max'));

DROP TRIGGER seo_v5_call_validate;
CREATE TRIGGER seo_v5_call_validate BEFORE INSERT ON seo_v5_model_calls BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM seo_v5_job_models m JOIN seo_editorial_jobs j ON j.id=m.job_id
 JOIN seo_editorial_runs r ON r.run_id=j.run_id
 LEFT JOIN seo_v5_registry_routes s ON s.run_id=r.run_id
 LEFT JOIN seo_v6_jobs v ON v.job_id=j.id
 LEFT JOIN seo_v6_runs b ON b.run_id=v.run_id
 WHERE m.job_id=NEW.job_id AND r.budget_run_id=NEW.budget_run_id
 AND NOT EXISTS(SELECT 1 FROM seo_budget_calls WHERE id=NEW.call_id)
 AND ((NEW.phase='generation' AND j.call_id=NEW.call_id) OR EXISTS(SELECT 1 FROM seo_all_checks c WHERE c.job_id=j.id AND c.call_id=NEW.call_id AND c.phase=NEW.phase))
 AND NEW.model=COALESCE(b.background_model,b.text_model,s.provider_model,m.text_model))
 OR EXISTS(SELECT 1 FROM seo_v5_model_calls WHERE call_id=NEW.call_id)
 THEN RAISE(ABORT,'seo_v5_call_identity') END;
END;
