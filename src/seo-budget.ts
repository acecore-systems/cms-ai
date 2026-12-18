import { stageBudget } from "./seo-stage-budget.ts";
import type { AppEnv } from "./env.ts";
export { sha256 } from "./seo-hash.ts";

// User-approved ceiling, in millionths of USD. Failed/unknown calls retain their reservation.
export const SEO_BUDGET = {
  runMicros: 1_250_000,
  monthMicros: 7_000_000,
} as const;
// Explicit one-month exception; no rolling extension into November or later years.
export function monthBudgetMicros(monthJst: string): number {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthJst))
    throw new Error("seo_invalid_budget_month");
  return monthJst === "2026-10" ? 14_600_000 : SEO_BUDGET.monthMicros;
}
// Conservative rates above standard long-context rates verified 2026-10-19.
// Text only; no cache writes, tools, images, priority tier or model fallback.
// Owner-approved indefinite rate configuration. null is JSON-safe and means no expiry.
// Rates remain versioned estimates; per-run/month reservations still apply.
export const RATE_VALID_UNTIL = null;
export function upperCost(
  model: string,
  request: Record<string, unknown>,
  now = Date.now(),
) {
  if (
    model !== "gpt-6-luna" ||
    !Number.isFinite(now) ||
    now < Date.parse("2026-10-19T00:00:00Z")
  )
    throw new Error("seo_rate_review_required");
  const output = request.max_completion_tokens;
  if (
    !Number.isSafeInteger(output) ||
    (output as number) < 1 ||
    (output as number) > 12_000 ||
    request.tools ||
    request.service_tier !== "default"
  )
    throw new Error("seo_request_not_bounded");
  // UTF-8 bytes bound byte-level text tokens. Include a generous envelope/schema allowance.
  const bytes = new TextEncoder().encode(JSON.stringify(request)).length;
  if (bytes > 900_000) throw new Error("seo_request_too_large");
  return bytes + 8192 + (output as number) * 2;
}
export function jstMonth(now: number) {
  return new Date(now + 9 * 3600_000).toISOString().slice(0, 7);
}
export class SeoBudget {
  constructor(private db: AppEnv["CMS_AI_DB"]) {}
  async reserve(
    runId: string,
    callId: string,
    article: string,
    hash: string,
    amount: number,
    now = Date.now(),
    deadline = now + 30 * 60_000,
    version = 1,
    modelAudit?: {
      jobId: string;
      phase: string;
      model: string;
      modelVersion?: 2 | 3 | 4 | 5 | 6;
    },
  ) {
    if (modelAudit?.modelVersion === 3) throw new Error("seo_haiku_retired");
    const runLimit = stageBudget(version).runMicros;
    if (
      !/^seo-[0-9a-f-]{36}$/.test(runId) ||
      !/^seo-[0-9a-f-]{36}$/.test(callId) ||
      !/^[0-9a-f]{64}$/.test(hash) ||
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      amount > 1_000_000 ||
      !Number.isSafeInteger(deadline) ||
      deadline <= now ||
      deadline >
        now + (modelAudit?.modelVersion === 6 ? 14 * 86_400_000 : 30 * 60_000)
    )
      throw new Error("seo_invalid_budget_request");
    // One transaction: a conflicting article, expired run, duplicate call or cap cannot charge/run again.
    const statements = [
      this.db
        .prepare(
          "INSERT INTO seo_budget_runs(id,article_key,created_at,deadline,run_limit_micros) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
        )
        .bind(runId, article, now, deadline, runLimit),
      ...(modelAudit
        ? [
            this.db
              .prepare(
                `INSERT INTO ${modelAudit.modelVersion === 5 || modelAudit.modelVersion === 6 ? "seo_v5_model_calls" : modelAudit.modelVersion === 4 ? "seo_muse_model_calls" : "seo_model_calls"}(call_id,job_id,phase,model,request_sha256,budget_run_id) VALUES(?,?,?,?,?,?)`,
              )
              .bind(
                callId,
                modelAudit.jobId,
                modelAudit.phase,
                modelAudit.model,
                hash,
                runId,
              ),
          ]
        : []),
      this.db
        .prepare(
          "INSERT INTO seo_budget_calls(id,run_id,month_jst,request_sha256,reserved_micros,created_at) SELECT ?,id,?,?,?,? FROM seo_budget_runs WHERE id=? AND article_key=? AND deadline>? AND created_at<=? AND run_limit_micros=? ON CONFLICT(id) DO NOTHING",
        )
        .bind(
          callId,
          jstMonth(now),
          hash,
          amount,
          now,
          runId,
          article,
          now,
          now,
          runLimit,
        ),
    ];
    if (modelAudit?.modelVersion === 6) {
      statements.push(
        this.db
          .prepare(
            "INSERT INTO seo_batch_receipts(call_id,job_id,request_sha256,status) VALUES(?,?,?,'preparing')",
          )
          .bind(callId, modelAudit.jobId, hash),
      );
    }
    const results = await this.db.batch(statements);
    if (results.at(-1)!.meta.changes !== 1)
      throw new Error("seo_duplicate_or_conflict");
  }
  async finish(callId: string, status: "complete" | "unresolved") {
    const result = await this.db
      .prepare(
        "UPDATE seo_budget_calls SET status=? WHERE id=? AND status='reserved'",
      )
      .bind(status, callId)
      .run();
    if (result.meta.changes !== 1) throw new Error("seo_budget_state_conflict");
  }
}

// New model protocol only: preserve the approved 26 October weekly slot.
export function newJobMonthLimit(month: string, now = Date.now()) {
  return (
    monthBudgetMicros(month) -
    (month === "2026-10" && now < Date.parse("2026-10-26T00:00:00Z")
      ? 1250000
      : 0)
  );
}
