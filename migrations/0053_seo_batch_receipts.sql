-- An OpenAI Batch create is performed only by the winner of uploaded -> submitting.
-- A lost acknowledgement is reconciled using the stored input file and opaque call ID.
CREATE TABLE seo_batch_receipts (
  call_id TEXT PRIMARY KEY NOT NULL REFERENCES seo_budget_calls(id),
  job_id TEXT NOT NULL REFERENCES seo_v6_jobs(job_id),
  request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64),
  status TEXT NOT NULL CHECK(status IN ('preparing','uploaded','submitting','submitted','complete','unresolved')),
  file_id TEXT UNIQUE,
  batch_id TEXT UNIQUE,
  CHECK(status IN ('preparing','unresolved') OR file_id IS NOT NULL),
  CHECK(status NOT IN ('submitted','complete') OR batch_id IS NOT NULL)
);
CREATE INDEX seo_batch_receipts_job ON seo_batch_receipts(job_id, status);
CREATE TRIGGER seo_batch_receipt_identity BEFORE INSERT ON seo_batch_receipts
WHEN NEW.status <> 'preparing' OR NEW.file_id IS NOT NULL OR NEW.batch_id IS NOT NULL
 OR NOT EXISTS (
  SELECT 1 FROM seo_v5_model_calls c JOIN seo_budget_calls b ON b.id=c.call_id
  WHERE c.job_id=NEW.job_id AND c.call_id=NEW.call_id AND c.request_sha256=NEW.request_sha256
   AND b.request_sha256=NEW.request_sha256 AND b.status='reserved'
 )
BEGIN SELECT RAISE(ABORT,'seo_batch_receipt_identity'); END;
CREATE TRIGGER seo_batch_receipt_transition BEFORE UPDATE ON seo_batch_receipts
WHEN NEW.call_id IS NOT OLD.call_id OR NEW.job_id IS NOT OLD.job_id OR NEW.request_sha256 IS NOT OLD.request_sha256
 OR (OLD.file_id IS NOT NULL AND NEW.file_id IS NOT OLD.file_id)
 OR (OLD.batch_id IS NOT NULL AND NEW.batch_id IS NOT OLD.batch_id)
 OR NOT ((OLD.status='preparing' AND NEW.status='uploaded') OR
         (OLD.status='uploaded' AND NEW.status='submitting') OR
         (OLD.status='submitting' AND NEW.status='submitted') OR
         (OLD.status='submitted' AND NEW.status='complete') OR
         (OLD.status NOT IN ('complete','unresolved') AND NEW.status='unresolved'))
BEGIN SELECT RAISE(ABORT,'seo_batch_receipt_transition'); END;
