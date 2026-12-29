DROP TRIGGER seo_rejection_validate;
CREATE TRIGGER seo_rejection_validate BEFORE INSERT ON seo_research_rejections BEGIN
 SELECT CASE WHEN NOT EXISTS (
  SELECT 1 FROM seo_editorial_jobs j JOIN seo_editorial_runs r ON r.run_id=j.run_id
  WHERE j.id=NEW.job_id AND r.run_id=NEW.run_id AND r.job_id=j.id
   AND json_extract(NEW.receipt_json,'$.version')=j.retrieval_contract AND (j.retrieval_contract=2 OR NOT EXISTS(SELECT 1 FROM seo_discovery_checks WHERE job_id=j.id)) AND j.research_contract=2 AND j.protocol_version=2 AND j.status='claimed' AND r.status='pending'
   AND j.next_step=0 AND j.call_id IS NULL AND j.generation_started=0 AND j.publication_started=0
   AND j.claim_recorded=1 AND j.callback_recorded=0 AND r.pr_url IS NULL
   AND NEW.created_at<r.deadline AND NEW.created_at>=r.created_at
   AND json_extract(NEW.receipt_json,'$.runId')=r.run_id
   AND json_extract(NEW.receipt_json,'$.jobId')=j.id
   AND json_extract(NEW.receipt_json,'$.articleKey')=j.article_key
   AND json_extract(NEW.receipt_json,'$.sourceSha256')=j.source_sha256
   AND json_extract(NEW.receipt_json,'$.baseSha')=j.base_sha
   AND json_extract(NEW.receipt_json,'$.githubRunId')=j.github_run_id
   AND json_extract(NEW.receipt_json,'$.deadline')=r.deadline
   AND (SELECT count(*) FROM seo_all_checks WHERE job_id=j.id AND phase IN ('plan','discovery','research')) BETWEEN 1 AND (1+j.retrieval_contract)
   AND NOT EXISTS(SELECT 1 FROM seo_all_checks WHERE job_id=j.id AND phase NOT IN ('plan','discovery','research'))
   AND NOT EXISTS(SELECT 1 FROM seo_budget_calls b WHERE b.run_id=r.budget_run_id AND (b.status!='complete' OR NOT EXISTS(SELECT 1 FROM seo_all_checks c WHERE c.job_id=j.id AND c.call_id=b.id)))
   AND (
    (SELECT count(*) FROM seo_budget_calls WHERE run_id=r.budget_run_id)=(SELECT count(*) FROM seo_all_checks WHERE job_id=j.id)
    OR (
     -- A completed Parallel search with zero eligible URLs has no paid selection.
     j.retrieval_contract=2
     AND (SELECT count(*) FROM seo_all_checks WHERE job_id=j.id)=2
     AND (SELECT count(*) FROM seo_budget_calls WHERE run_id=r.budget_run_id)=1
     AND (SELECT count(*) FROM seo_v5_model_calls WHERE job_id=j.id)=1
     AND (SELECT count(*) FROM seo_batch_receipts WHERE job_id=j.id)=1
     AND NOT EXISTS(SELECT 1 FROM seo_v5_research_proofs WHERE job_id=j.id)
     AND json_array_length(NEW.receipt_json,'$.calls')=2
     AND json_extract(NEW.receipt_json,'$.reason')='confirmed_insufficient'
     AND EXISTS(
       SELECT 1 FROM seo_editorial_checks p
       JOIN seo_budget_calls b ON b.id=p.call_id AND b.run_id=r.budget_run_id
       JOIN seo_v5_model_calls m ON m.call_id=p.call_id AND m.job_id=p.job_id
       JOIN seo_batch_receipts t ON t.call_id=p.call_id AND t.job_id=p.job_id
       WHERE p.job_id=j.id AND p.phase='plan' AND p.status='complete'
       AND m.phase='plan' AND t.status='complete' AND b.status='complete'
       AND b.request_sha256=m.request_sha256 AND m.request_sha256=t.request_sha256
       AND json_extract(NEW.receipt_json,'$.calls[0].callId')=p.call_id
       AND json_extract(NEW.receipt_json,'$.calls[0].phase')='plan'
       AND json_extract(NEW.receipt_json,'$.calls[0].verdict')='ready'
       AND json_extract(NEW.receipt_json,'$.calls[0].status')='completed'
     )
     AND EXISTS(
       SELECT 1 FROM seo_discovery_checks d JOIN seo_v5_parallel_searches s
       ON s.job_id=d.job_id AND s.call_id=d.call_id
       WHERE d.job_id=j.id AND d.phase='discovery' AND d.status='unresolved'
       AND d.result_sha256 IS NULL AND NOT EXISTS(SELECT 1 FROM seo_budget_calls WHERE id=d.call_id)
       AND json_extract(NEW.receipt_json,'$.calls[1].phase')='discovery'
       AND json_extract(NEW.receipt_json,'$.calls[1].callId')=d.call_id
       AND json_extract(NEW.receipt_json,'$.calls[1].responseSha256')=s.response_sha256
       AND json_extract(NEW.receipt_json,'$.calls[1].status')='completed'
       AND json_extract(NEW.receipt_json,'$.calls[1].verdict')='insufficient'
     )
    )
   )
 ) THEN RAISE(ABORT,'seo_rejection_state') END;
END;
