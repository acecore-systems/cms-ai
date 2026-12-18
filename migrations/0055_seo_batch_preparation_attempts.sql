CREATE TABLE seo_v6_preparation_attempts (
  call_id TEXT PRIMARY KEY REFERENCES seo_batch_receipts(call_id),
  first_attempt INTEGER NOT NULL CHECK(first_attempt >= 1)
);
