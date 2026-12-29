import { selectSeoEditorialModel } from "./seo-model-policy.ts";
import { SeoBatchPending } from "./seo-batch.ts";
import {
  batchCanResume,
  findSubmittedBatch,
  SeoBatchTerminal,
} from "./seo-batch-provider.ts";
import {
  loadSeoBatchPolicy,
  putSeoBatchEvidence,
  readSeoBatchSelection,
} from "./seo-batch-policy.ts";
import { MUSE_MODEL } from "./meta.ts";
import {
  savedGuidance,
  usesEditorialGuidance,
  type EditorialGuidance,
} from "./seo-editorial-guide.ts";
import { reviewScopeVersion } from "./seo-review-scope.ts";
import {
  prepareScopedRejection,
  finalizeScopedRejection,
} from "./seo-review-scope-reassessment.ts";
import { inspectContinuationRequest } from "./seo-review-continuation-retry.ts";
import {
  type ContinuationProgress,
  type ContinuationStage,
  sameContinuationSource,
  continuationBudgetFits,
  continuationRow,
  continuationInput,
  inspectReviewContinuation,
  loadContinuation,
} from "./seo-review-continuation.ts";
import { SEO_DEEPSEEK } from "./seo-deepseek.ts";
import { RETIRED_HAIKU_MODEL } from "./seo-model-retirement.ts";
import {
  parseTrial,
  trialStatements,
  fallbackPreflight,
  fallbackTotals,
  fallbackMaximum,
} from "./seo-fallback.ts";
import { prepareEditorialTransport } from "./seo-metadata-preservation.ts";
import { inputPreflight } from "./seo-input-preflight.ts";
import { assertTableContextPreserved } from "./seo-table-claims.ts";
import { hasExternalClaimCandidate } from "./seo-research-plan.ts";
import { stageBudget, CURRENT_BUDGET_VERSION } from "./seo-stage-budget.ts";
import {
  immutableReviewObject,
  prepareReviewRejection,
  finalizeReviewRejection,
  notifyReviewRejection,
  reviewRejectionRow,
} from "./seo-review-rejection.ts";
import {
  prepareRejection,
  finalizeRejection,
  notifyRejection,
  rejectionRow,
} from "./seo-rejection.ts";
import type { AppEnv } from "./env.ts";
import { dispatchSeoEditorialJob, rerunSeoEditorialJob } from "./github.ts";
import {
  sha256,
  jstMonth,
  monthBudgetMicros,
  newJobMonthLimit,
} from "./seo-budget.ts";
import { generateSeo } from "./seo-generation.ts";
import { validateSourceFiles } from "./inference.ts";
import { json, HttpError, readJsonObject } from "./http.ts";
import { authenticateRunner, type RunnerIdentity } from "./oidc.ts";
import { seoArticleUrl, seoSite } from "./sites.ts";
import {
  acceptEditorialChange,
  assertFormattedSource,
  normalizeLf,
  sourceIdentity,
  type EditorialFile,
} from "./seo-content.ts";
import {
  researchArticle,
  loadResearch,
  reviewArticle,
  assertReview,
  type CheckContext,
} from "./seo-checks.ts";
import { assertGenerationAllocation } from "./seo-stage-budget.ts";
import { evidenceReferences } from "./seo-evidence.ts";
import { buildEditorialInstruction } from "./seo-editorial-instruction.ts";

type Candidate = { site: string; url: string; reason: string };
type Run = {
  run_id: string;
  budget_run_id: string;
  input_sha256: string;
  deadline: number;
  candidates_json: string;
  status: "pending" | "draft_pr" | "no_eligible_article" | "unresolved";
  candidate_index: number;
  job_id: string | null;
  article_key: string | null;
  pr_url: string | null;
  created_at: number;
};
type EditorialJob = {
  editorial_scope: 1 | 2;
  source_recovery: 1 | 2;
  model_version: 1 | 2 | 3 | 4 | 5;
  generation_output: 1 | 2;
  batch: 0 | 1;
  effort_policy: 0 | 1;
  plan_instructions: 1 | 2;
  research_focus: 1 | 2;
  retrieval_fallback: 1 | 2;
  id: string;
  run_id: string;
  site_id: string;
  candidate_index: number;
  status: string;
  github_run_id: string | null;
  source_sha256: string | null;
  base_sha: string | null;
  article_key: string | null;
  article_path: string | null;
  paths_json: string | null;
  call_id: string | null;
  next_step: number;
  claim_recorded: number;
  callback_recorded: number;
  protocol_version: number;
  research_contract: number;
  retrieval_contract: number;
  budget_version: number;
  discovery_policy: 2 | 3;
  generation_syntax: 1 | 2;
  external_sources: 0 | 1;
  reference_policy: 1 | 2;
  url_instructions: 1 | 2;
  research_context: "low" | "high";
  research_recovery: 1 | 2;
  discovery_instructions: 1 | 2;
  code_preservation: 1 | 2;
  review_output: 1 | 2;
  metadata_preservation: 1 | 2;
  code_token_repair: 1 | 2;
  allocation_version: 1 | 2;
  variable_review: 0 | 1;
  input_allocation_sha256: string | null;
  generation_started: number;
  publication_started: number;
};
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const runPattern =
  /^(?:(?:editorial|manual)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|weekly-\d{4}-\d{2}-\d{2})$/;
export const runRow = (env: AppEnv, runId: string) =>
  env.CMS_AI_DB.prepare("SELECT * FROM seo_editorial_runs WHERE run_id=?")
    .bind(runId)
    .first<Run>();
export const jobRow = (env: AppEnv, jobId: string) =>
  env.CMS_AI_DB.prepare(
    "SELECT j.*,CASE WHEN b.job_id IS NULL THEN 0 ELSE 1 END AS batch,COALESCE(e.version,1) AS editorial_scope,COALESCE(v5.version,mu.version,h.version,m.version,1) AS model_version,COALESCE(p.version,1) AS plan_instructions,CASE WHEN b.job_id IS NULL THEN COALESCE(ve.generation_version,vg.version,mg.version,g.version,1) ELSE 2 END AS generation_output,COALESCE(ve.version,0) AS effort_policy,COALESCE(s.version,1) AS source_recovery,COALESCE(f.version,1) AS research_focus,COALESCE(rf.version,1) AS retrieval_fallback FROM seo_editorial_jobs j LEFT JOIN seo_v6_jobs b ON b.job_id=j.id LEFT JOIN seo_editorial_scope_contracts e ON e.job_id=j.id LEFT JOIN seo_job_models m ON m.job_id=j.id LEFT JOIN seo_haiku_job_models h ON h.job_id=j.id LEFT JOIN seo_muse_job_models mu ON mu.job_id=j.id LEFT JOIN seo_v5_job_models v5 ON v5.job_id=j.id LEFT JOIN seo_plan_contracts p ON p.job_id=j.id LEFT JOIN seo_generation_contracts g ON g.job_id=j.id LEFT JOIN seo_muse_generation_contracts mg ON mg.job_id=j.id LEFT JOIN seo_v5_generation_contracts vg ON vg.job_id=j.id LEFT JOIN seo_v5_effort_contracts ve ON ve.job_id=j.id LEFT JOIN seo_source_recovery_contracts s ON s.job_id=j.id LEFT JOIN seo_research_focus_contracts f ON f.job_id=j.id LEFT JOIN seo_retrieval_fallback_contracts rf ON rf.job_id=j.id WHERE j.id=?",
  )
    .bind(jobId)
    .first<EditorialJob>();
const baseKey = (job: EditorialJob) => "seo-editorial/" + job.id;
async function readAllocation(env: AppEnv, job: EditorialJob) {
  const object = await env.CMS_AI_IMAGES.get(
    baseKey(job) + "/eligibility-preflight.json",
  );
  const raw = object ? await object.text() : null;
  if (
    !raw ||
    !job.input_allocation_sha256 ||
    (await sha256(raw)) !== job.input_allocation_sha256
  )
    throw new Error("seo_check_evidence");
  return JSON.parse(raw);
}

async function continuationPolicy(env: AppEnv, jobId: string) {
  const row = await continuationRow(env, jobId);
  return row ? { reviewContinuation: row.version } : {};
}
const diagnosticCodes = new Set([
  "seo_review_scope_evidence",
  "seo_review_scope_response",
  "seo_continuation_retry_evidence",
  "seo_continuation_source",
  "seo_continuation_contract",
  "seo_continuation_evidence",
  "seo_continuation_claim",
  "seo_research_call",
  "seo_research_evidence",
  "seo_rejection_unverified",
  "seo_parallel_shape",
  "seo_parallel_evidence",
  "seo_parallel_response",
  "seo_parallel_initialize",
  "seo_parallel_size",
  "seo_research_no_search",
  "seo_research_insufficient",
  "seo_research_no_new_source",
  "seo_research_url",
  "seo_research_plan_invalid",
  "seo_research_plan_mismatch",
  "seo_stage_input_budget",
  "seo_check_conflict",
  "seo_check_evidence",
  "seo_check_files",
  "seo_ai_review_failed",
  "seo_frontmatter",
  "seo_article_id",
  "seo_content_unsafe",
  "seo_unverified_reference",
  "seo_code_changed",
  "seo_code_transport",
  "seo_metadata_transport",
  "seo_number_added",
  "seo_html_changed",
  "seo_change_path",
  "seo_immutable_metadata",
  "seo_no_copy_change",
  "seo_translation_hash_missing",
  "seo_update_date",
  "seo_deadline_or_terminal",
  "source_commit",
  "snapshot",
  "state",
  "identity",
  "format_source_missing",
  "format_source_changed",
  "format_source_unexpected",
  "generation",
  "generation_incomplete",
]);
async function recordFailure(
  env: AppEnv,
  job: EditorialJob,
  operation: string,
  error: unknown,
) {
  try {
    // Keep only the first failure and fixed codes; never serialize error objects,
    // messages outside this allowlist, source, upstream responses or credentials.
    await env.CMS_AI_IMAGES.put(
      baseKey(job) + "/failure.json",
      JSON.stringify({
        operation,
        step: job.next_step,
        code:
          error instanceof Error && diagnosticCodes.has(error.message)
            ? error.message
            : "unexpected_error",
      }),
      { onlyIf: { etagDoesNotMatch: "*" } },
    );
  } catch {
    // Diagnostic storage cannot prevent the authoritative unresolved transition.
  }
}
const enabled = (env: AppEnv) =>
  String(env.SEO_EDITORIAL_ENABLED) === "true" &&
  String(env.SEO_GENERATION_ENABLED) === "true" &&
  !!env.SEO_COORDINATOR;
export function seoBatchCapability(env: AppEnv) {
  let ready = false;
  try {
    readSeoBatchSelection();
    ready =
      enabled(env) &&
      String(env.SEO_RESEARCH_ENABLED) === "true" &&
      env.SEO_SEARCH_PROVIDER === "parallel-free" &&
      !!env.META_API_KEY_STORE;
  } catch {
    // A missing or invalid distribution keeps the new admission path disabled.
  }
  return { executionMode: "provider_batch" as const, enabled: ready };
}
function researchEnabled(env: AppEnv, runId: string) {
  return (
    String(env.SEO_RESEARCH_ENABLED) === "true" ||
    (/^editorial-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      runId,
    ) &&
      env.SEO_RESEARCH_CANARY_RUN_ID === runId)
  );
}
function alive(run: Run) {
  if (Date.now() >= run.deadline || run.status !== "pending")
    throw new Error("seo_deadline_or_terminal");
}

// A start is persisted before dispatch. A duplicate/uncertain dispatch is never retried.
export async function startEditorial(
  env: AppEnv,
  input: unknown,
  trialInput?: unknown,
) {
  if (!enabled(env)) return { status: "stopped" as const };
  try {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("input");
    const value = input as Record<string, unknown>;
    const batch = value.executionMode === "provider_batch";
    if (
      Object.keys(value).sort().join() !==
        (batch
          ? "candidates,deadline,executionMode,runId"
          : "candidates,deadline,runId") ||
      (batch && (!trialInput || !seoBatchCapability(env).enabled)) ||
      typeof value.runId !== "string" ||
      !runPattern.test(value.runId) ||
      !Number.isSafeInteger(value.deadline) ||
      !Array.isArray(value.candidates) ||
      value.candidates.length > 3
    )
      throw new Error("input");
    const candidates: Candidate[] = value.candidates.map((raw) => {
      if (
        !raw ||
        typeof raw !== "object" ||
        typeof raw.site !== "string" ||
        !seoSite(raw.site) ||
        typeof raw.url !== "string" ||
        raw.url.length > 2048 ||
        (raw.reason !== undefined &&
          (typeof raw.reason !== "string" || raw.reason.length > 2000))
      )
        throw new Error("candidate");
      const spec = seoSite(raw.site)!;
      const url = new URL(raw.url);
      if (
        url.origin !== new URL(spec.site.canonicalUrl).origin ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        /[\\\s]/u.test(raw.url)
      )
        throw new Error("candidate");
      return {
        site: spec.key,
        url: raw.url,
        reason: raw.reason || "選定理由の追加情報なし",
      };
    });
    const trial =
      trialInput === undefined
        ? null
        : parseTrial(trialInput, value.runId, candidates[0]);
    if (
      trial &&
      (candidates.length !== 1 || !researchEnabled(env, value.runId))
    )
      throw Error("seo_fallback_input");
    const deadline = value.deadline as number;
    const inputHash = await sha256(
      JSON.stringify({
        deadline,
        candidates,
        ...(batch ? { executionMode: value.executionMode } : {}),
      }),
    );
    const existing = await runRow(env, value.runId);
    if (existing) {
      if (trial) {
        const saved = await env.CMS_AI_DB.prepare(
          "SELECT * FROM seo_fallback_attempts WHERE run_id=?",
        )
          .bind(value.runId)
          .first<any>();
        if (
          !saved ||
          saved.root_run_id !== trial.rootRunId ||
          saved.ordinal !== trial.ordinal ||
          saved.previous_receipt_sha256 !== trial.previousReceiptSha256 ||
          saved.candidate_key !== trial.candidateKey
        )
          return { status: "unresolved" as const };
      }
      if (existing.input_sha256 !== inputHash)
        return { status: "unresolved" as const };
      if (
        existing.job_id &&
        (await jobRow(env, existing.job_id))?.model_version === 3
      )
        return {
          status: "retired" as const,
          reason: "seo_haiku_retired" as const,
        };
      return {
        status:
          existing.status === "unresolved"
            ? ("unresolved" as const)
            : ("started" as const),
        ...(existing.job_id ? { jobId: existing.job_id } : {}),
      };
    }
    const parallel = env.SEO_SEARCH_PROVIDER === "parallel-free";
    if (!parallel && String(env.SEO_AI_MODEL) === RETIRED_HAIKU_MODEL)
      return {
        status: "retired" as const,
        reason: "seo_haiku_retired" as const,
      };
    const now = Date.now();
    if (
      deadline <= now ||
      deadline > now + (batch ? 14 * 24 * 60 : 30) * 60_000
    )
      return { status: "stopped" as const };
    const route = parallel && !batch ? selectSeoEditorialModel() : null;
    const batchRoute = batch ? readSeoBatchSelection() : null;
    const budgetRunId = "seo-" + crypto.randomUUID();
    const statement = env.CMS_AI_DB.prepare(
      "INSERT INTO seo_editorial_runs(run_id,budget_run_id,input_sha256,deadline,candidates_json,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(run_id) DO NOTHING",
    ).bind(
      value.runId,
      budgetRunId,
      inputHash,
      deadline,
      JSON.stringify(candidates),
      now,
    );
    const statements = trial
      ? trialStatements(
          env,
          trial,
          value.runId,
          budgetRunId,
          now,
          deadline,
          batch,
        )
      : [];
    statements.push(statement);
    const runInsertIndex = statements.length - 1;
    if (route) {
      statements.push(
        env.CMS_AI_DB.prepare(
          "INSERT INTO seo_v5_registry_routes(run_id,policy_revision,text_model,provider_model) SELECT run_id,?,?,? FROM seo_editorial_runs WHERE run_id=? AND budget_run_id=?",
        ).bind(
          route.policyRevision,
          MUSE_MODEL,
          route.model,
          value.runId,
          budgetRunId,
        ),
      );
    }
    if (batchRoute) {
      statements.push(
        env.CMS_AI_DB.prepare(
          "INSERT INTO seo_v6_runs(run_id,policy_revision,text_model,reasoning_effort,background_model,background_effort) SELECT run_id,?,'gpt-6.2-sol','medium',?,? FROM seo_editorial_runs WHERE run_id=? AND budget_run_id=?",
        ).bind(
          batchRoute.policyRevision,
          batchRoute.model,
          batchRoute.effort,
          value.runId,
          budgetRunId,
        ),
      );
    }
    const inserted = (await env.CMS_AI_DB.batch(statements))[runInsertIndex];
    if (inserted.meta.changes === 1) await advance(env, value.runId);
    const run = await runRow(env, value.runId);
    return {
      status:
        run?.status === "unresolved"
          ? ("unresolved" as const)
          : ("started" as const),
      ...(run?.job_id ? { jobId: run.job_id } : {}),
    };
  } catch {
    return { status: "unresolved" as const };
  }
}

async function advance(env: AppEnv, runId: string) {
  let run = await runRow(env, runId);
  if (!run) throw new Error("run");
  if (run.job_id || run.status !== "pending") return;
  const savedRoute = await env.CMS_AI_DB.prepare(
    "SELECT text_model FROM seo_v5_registry_routes WHERE run_id=?",
  )
    .bind(runId)
    .first<{ text_model: string }>();
  const batch = await env.CMS_AI_DB.prepare(
    "SELECT 1 FROM seo_v6_runs WHERE run_id=?",
  )
    .bind(runId)
    .first();
  const configuredModel = String(env.SEO_AI_MODEL);
  const legacyModel =
    configuredModel === "registry" &&
    env.SEO_SEARCH_PROVIDER === "parallel-free"
      ? MUSE_MODEL // Pre-registry v5 runs were admitted under this fixed contract.
      : configuredModel;
  const candidates: Candidate[] = JSON.parse(run.candidates_json);
  while (run.candidate_index < candidates.length) {
    alive(run);
    const candidate = candidates[run.candidate_index];
    const target = seoArticleUrl(candidate.site, candidate.url);
    if (!target) {
      const changed = await env.CMS_AI_DB.prepare(
        "UPDATE seo_editorial_runs SET candidate_index=candidate_index+1 WHERE run_id=? AND candidate_index=? AND job_id IS NULL AND status='pending'",
      )
        .bind(runId, run.candidate_index)
        .run();
      if (changed.meta.changes !== 1) return;
      run = (await runRow(env, runId))!;
      continue;
    }
    if (!batch && !savedRoute && legacyModel === SEO_DEEPSEEK)
      throw Error("seo_deepseek_retired");
    if (
      !batch &&
      !savedRoute &&
      legacyModel === MUSE_MODEL &&
      !["parallel-free", "luna-legacy"].includes(
        String(env.SEO_SEARCH_PROVIDER),
      )
    )
      throw Error("seo_search_provider_invalid");
    const jobId = crypto.randomUUID();
    const transaction = await env.CMS_AI_DB.batch([
      env.CMS_AI_DB.prepare(
        "INSERT INTO seo_review_scope_contracts(job_id,version) SELECT ?,2 WHERE EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?)",
      ).bind(jobId, runId, run.candidate_index),
      env.CMS_AI_DB.prepare(
        "INSERT INTO seo_editorial_scope_contracts(job_id,version) SELECT ?,2 WHERE EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?)",
      ).bind(jobId, runId, run.candidate_index),
      env.CMS_AI_DB.prepare(
        "INSERT INTO seo_review_effort_contracts(job_id,version) SELECT ?,2 WHERE EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?)",
      ).bind(jobId, runId, run.candidate_index),
      ...(researchEnabled(env, runId)
        ? [
            env.CMS_AI_DB.prepare(
              "INSERT INTO seo_source_recovery_contracts(job_id,version) SELECT ?,2 WHERE EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?)",
            ).bind(jobId, runId, run.candidate_index),
            env.CMS_AI_DB.prepare(
              "INSERT INTO seo_retrieval_fallback_contracts(job_id,version) SELECT ?,2 WHERE EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?)",
            ).bind(jobId, runId, run.candidate_index),
            env.CMS_AI_DB.prepare(
              "INSERT INTO seo_research_focus_contracts(job_id,version) SELECT ?,2 WHERE EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?)",
            ).bind(jobId, runId, run.candidate_index),
            env.CMS_AI_DB.prepare(
              "INSERT INTO seo_plan_contracts(job_id,version) SELECT ?,2 WHERE EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?)",
            ).bind(jobId, runId, run.candidate_index),
          ]
        : []),
      ...(batch ||
      savedRoute ||
      (legacyModel === MUSE_MODEL &&
        env.SEO_SEARCH_PROVIDER === "parallel-free")
        ? [
            env.CMS_AI_DB.prepare(
              "INSERT INTO seo_v5_job_models(job_id,version,text_model,search_model) SELECT ?,5,?,'parallel-free' WHERE EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?)",
            ).bind(
              jobId,
              savedRoute?.text_model ?? MUSE_MODEL,
              runId,
              run.candidate_index,
            ),
            ...(!batch
              ? [
                  env.CMS_AI_DB.prepare(
                    "INSERT INTO seo_v5_effort_contracts(job_id,version,generation_version,max_completion_tokens,generation_effort) SELECT ?,1,2,48000,'max' WHERE EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?)",
                  ).bind(jobId, runId, run.candidate_index),
                ]
              : []),
          ]
        : []),
      ...(!batch &&
      !savedRoute &&
      legacyModel === MUSE_MODEL &&
      env.SEO_SEARCH_PROVIDER === "luna-legacy"
        ? [
            env.CMS_AI_DB.prepare(
              "INSERT INTO seo_muse_job_models(job_id,version,text_model,search_model) SELECT ?,4,?,'gpt-6-luna' WHERE EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?)",
            ).bind(jobId, MUSE_MODEL, runId, run.candidate_index),
            env.CMS_AI_DB.prepare(
              "INSERT INTO seo_muse_generation_contracts(job_id,version,max_completion_tokens,reasoning_effort) SELECT ?,2,48000,'medium' WHERE EXISTS(SELECT 1 FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?)",
            ).bind(jobId, runId, run.candidate_index),
          ]
        : []),
      env.CMS_AI_DB.prepare(
        "INSERT INTO seo_editorial_jobs(id,run_id,site_id,candidate_index,protocol_version,research_contract,retrieval_contract,budget_version,discovery_policy,generation_syntax,external_sources,research_context,allocation_version,variable_review,reference_policy,url_instructions,research_recovery,discovery_instructions,code_preservation,review_output,metadata_preservation,code_token_repair) SELECT ?,run_id,?,candidate_index,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? FROM seo_editorial_runs WHERE run_id=? AND job_id IS NULL AND status='pending' AND candidate_index=?",
      ).bind(
        jobId,
        target.spec.site.id,
        researchEnabled(env, runId) ? 2 : 1,
        researchEnabled(env, runId) ? 2 : 1,
        researchEnabled(env, runId) ? 2 : 1,
        CURRENT_BUDGET_VERSION,
        3,
        2,
        1,
        "high",
        2,
        1,
        2,
        2,
        2,
        2,
        2,
        2,
        2,
        2,
        runId,
        run.candidate_index,
      ),
      ...(batch
        ? [
            env.CMS_AI_DB.prepare(
              "INSERT INTO seo_v6_jobs(job_id,run_id) SELECT id,run_id FROM seo_editorial_jobs WHERE id=?",
            ).bind(jobId),
          ]
        : []),
      env.CMS_AI_DB.prepare(
        "UPDATE seo_editorial_runs SET job_id=? WHERE run_id=? AND job_id IS NULL AND status='pending' AND EXISTS(SELECT 1 FROM seo_editorial_jobs WHERE id=?)",
      ).bind(jobId, runId, jobId),
    ]);
    if (transaction.at(-1)!.meta.changes !== 1) return;
    try {
      await dispatchSeoEditorialJob(
        env,
        target.spec.site,
        runId,
        jobId,
        run.deadline,
      );
    } catch {
      await markUnresolved(env, jobId);
    }
    return;
  }
  await env.CMS_AI_DB.prepare(
    "UPDATE seo_editorial_runs SET status='no_eligible_article' WHERE run_id=? AND status='pending' AND job_id IS NULL",
  )
    .bind(runId)
    .run();
}

async function notify(env: AppEnv, run: Run, job: EditorialJob) {
  const reviewRejection = await notifyReviewRejection(env, job);
  if (reviewRejection !== null) return reviewRejection;
  const rejection = await notifyRejection(env, job);
  if (rejection !== null) return rejection;
  if (
    job.callback_recorded ||
    !job.article_key ||
    !["draft_pr", "unresolved"].includes(run.status)
  )
    return true;
  try {
    const response = await env.SEO_COORDINATOR!.complete({
      runId: run.run_id,
      articleKey: job.article_key,
      status: run.status === "draft_pr" ? "draft_pr" : "unresolved",
      ...(run.status === "draft_pr" && run.pr_url ? { prUrl: run.pr_url } : {}),
    });
    if (response.status !== "recorded") return false;
    await env.CMS_AI_DB.prepare(
      "UPDATE seo_editorial_jobs SET callback_recorded=1 WHERE id=?",
    )
      .bind(job.id)
      .run();
    return true;
  } catch {
    return false;
  }
}
async function markUnresolved(env: AppEnv, jobId: string) {
  const job = await jobRow(env, jobId);
  if (!job) return;
  await env.CMS_AI_DB.batch([
    env.CMS_AI_DB.prepare(
      "UPDATE seo_editorial_jobs SET status='unresolved' WHERE id=? AND status NOT IN ('draft_pr','ineligible')",
    ).bind(jobId),
    env.CMS_AI_DB.prepare(
      "UPDATE seo_editorial_runs SET status='unresolved' WHERE run_id=? AND job_id=? AND status='pending'",
    ).bind(job.run_id, jobId),
  ]);
  await notify(
    env,
    (await runRow(env, job.run_id))!,
    (await jobRow(env, jobId))!,
  );
}
// Read-only projection: unlike status(), never expires jobs or retries callbacks.
export async function editorialReport(env: AppEnv, input: unknown) {
  const empty = {
    status: "unresolved",
    phase: null as string | null,
    reason: "unknown" as string | null,
    reservedMicros: null as number | null,
    monthReservedMicros: null as number | null,
    monthLimitMicros: null as number | null,
    runLimitMicros: stageBudget(CURRENT_BUDGET_VERSION).runMicros,
    articleKey: null as string | null,
    prUrl: null as string | null,
  };
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).join() !== "runId" ||
    typeof (input as { runId: unknown }).runId !== "string" ||
    !runPattern.test((input as { runId: string }).runId)
  )
    return empty;
  try {
    // One SELECT gives a consistent ledger/status snapshot. No receipt or content
    // is fetched; immutable receipt presence supplies only a fixed reason code.
    const row = await env.CMS_AI_DB.prepare(
      `
      SELECT r.status, r.article_key, r.pr_url,
        strftime('%Y-%m', r.created_at / 1000 + 32400, 'unixepoch') AS month_jst,
        j.budget_version, b.run_limit_micros,
        CASE WHEN b.id IS NOT NULL THEN
          (SELECT COALESCE(SUM(reserved_micros),0) FROM seo_budget_calls WHERE run_id=b.id)
        END AS reserved_micros,
        (SELECT COALESCE(SUM(reserved_micros),0) FROM seo_budget_calls
          WHERE month_jst=strftime('%Y-%m', r.created_at / 1000 + 32400, 'unixepoch')) AS month_reserved_micros,
        CASE WHEN j.generation_started=1 AND NOT EXISTS(SELECT 1 FROM seo_all_checks WHERE job_id=j.id AND phase='review') THEN 'generation' ELSE (SELECT phase FROM seo_all_checks WHERE job_id=j.id
          AND phase IN ('plan','discovery','research','review')
          ORDER BY CASE phase WHEN 'review' THEN 4 WHEN 'research' THEN 3 WHEN 'discovery' THEN 2 ELSE 1 END DESC LIMIT 1) END AS phase,
        EXISTS(SELECT 1 FROM seo_research_rejections WHERE job_id=j.id AND run_id=r.run_id) AS research_rejected,
        (EXISTS(SELECT 1 FROM seo_review_rejections WHERE job_id=j.id AND run_id=r.run_id) OR
         EXISTS(SELECT 1 FROM seo_variable_review_rejections WHERE job_id=j.id AND run_id=r.run_id) OR EXISTS(SELECT 1 FROM seo_japanese_review_rejections WHERE job_id=j.id AND run_id=r.run_id) OR EXISTS(SELECT 1 FROM seo_scope_review_rejections WHERE job_id=j.id AND run_id=r.run_id)) AS review_rejected
      FROM seo_editorial_runs r
      LEFT JOIN seo_editorial_jobs j ON j.id=r.job_id AND j.run_id=r.run_id
      LEFT JOIN seo_budget_runs b ON b.id=r.budget_run_id
      WHERE r.run_id=?
    `,
    )
      .bind((input as { runId: string }).runId)
      .first<{
        status: string;
        article_key: string | null;
        pr_url: string | null;
        month_jst: string;
        budget_version: number | null;
        run_limit_micros: number | null;
        reserved_micros: number | null;
        month_reserved_micros: number;
        phase: string | null;
        research_rejected: number;
        review_rejected: number;
      }>();
    if (!row) return { ...empty, status: "not_found", reason: null };
    const status = row.review_rejected
      ? "review_rejected"
      : row.research_rejected
        ? "research_rejected"
        : ["pending", "draft_pr", "no_eligible_article", "unresolved"].includes(
              row.status,
            )
          ? row.status
          : "unresolved";
    const run = await runRow(env, (input as { runId: string }).runId);
    const job = run?.job_id ? await jobRow(env, run.job_id) : null;
    return {
      status,
      ...(job?.batch ? await batchProgress(env, job) : {}),
      phase: row.phase,
      reason: row.review_rejected
        ? "confirmed_review_rejection"
        : row.research_rejected
          ? "confirmed_insufficient"
          : status === "unresolved"
            ? "unknown"
            : null,
      reservedMicros: row.reserved_micros,
      monthReservedMicros: row.month_reserved_micros,
      monthLimitMicros: monthBudgetMicros(row.month_jst),
      runLimitMicros:
        row.run_limit_micros ??
        stageBudget(row.budget_version ?? CURRENT_BUDGET_VERSION).runMicros,
      articleKey: row.article_key,
      prUrl: status === "draft_pr" ? row.pr_url : null,
    };
  } catch {
    return empty;
  }
}

export async function editorialStatus(env: AppEnv, input: unknown) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).join() !== "runId" ||
    typeof (input as { runId: unknown }).runId !== "string"
  )
    return { status: "unresolved" as const };
  try {
    let run = await runRow(env, (input as { runId: string }).runId);
    if (!run) return { status: "unresolved" as const };
    // Only a run without a job can resume admission safely. Once a job is
    // committed, a GitHub dispatch may already have happened.
    if (
      run.status === "pending" &&
      !run.job_id &&
      Date.now() < run.deadline &&
      seoBatchCapability(env).enabled &&
      (await env.CMS_AI_DB.prepare("SELECT 1 FROM seo_v6_runs WHERE run_id=?")
        .bind(run.run_id)
        .first())
    ) {
      await advance(env, run.run_id);
      run = (await runRow(env, run.run_id))!;
    }
    const job = run.job_id ? await jobRow(env, run.job_id) : null;
    const retiredJob = job?.model_version === 3;
    const batch = job?.batch ? await batchProgress(env, job) : {};
    if (!retiredJob && run.status === "pending" && Date.now() >= run.deadline) {
      if (run.job_id) await markUnresolved(env, run.job_id);
      else
        await env.CMS_AI_DB.prepare(
          "UPDATE seo_editorial_runs SET status='unresolved' WHERE run_id=? AND status='pending'",
        )
          .bind(run.run_id)
          .run();
      run = (await runRow(env, run.run_id))!;
    }
    if (
      run.job_id &&
      !retiredJob &&
      !(await notify(env, run, (await jobRow(env, run.job_id))!))
    )
      return {
        status: "unresolved" as const,
        ...(run.article_key ? { articleKey: run.article_key } : {}),
      };
    return {
      status:
        run.job_id && (await reviewRejectionRow(env, run.job_id))
          ? "review_rejected"
          : run.job_id && (await rejectionRow(env, run.job_id))
            ? "research_rejected"
            : run.status,
      ...batch,
      ...(run.article_key ? { articleKey: run.article_key } : {}),
      ...(run.job_id && (await reviewRejectionRow(env, run.job_id))
        ? {
            receiptSha256: (await reviewRejectionRow(env, run.job_id))!
              .receipt_sha256,
          }
        : {}),
      ...(run.job_id && (await rejectionRow(env, run.job_id))
        ? {
            receiptSha256: (await rejectionRow(env, run.job_id))!
              .receipt_sha256,
          }
        : {}),
      ...(run.status === "draft_pr" && run.pr_url ? { prUrl: run.pr_url } : {}),
    };
  } catch {
    return { status: "unresolved" as const };
  }
}

async function batchProgress(env: AppEnv, job: EditorialJob) {
  const poll = await env.CMS_AI_DB.prepare(
    "SELECT next_poll_after FROM seo_v6_resume_polls WHERE job_id=?",
  )
    .bind(job.id)
    .first<{ next_poll_after: number }>();
  return {
    batch: true as const,
    jobId: job.id,
    githubRunId: job.github_run_id,
    nextPollAfter: poll?.next_poll_after ?? 0,
  };
}

async function scheduleBatchPoll(env: AppEnv, jobId: string, now: number) {
  const after = now + SEO_BATCH_POLL_MS;
  const result = await env.CMS_AI_DB.prepare(
    "INSERT INTO seo_v6_resume_polls(job_id,next_poll_after) VALUES(?,?) ON CONFLICT(job_id) DO UPDATE SET next_poll_after=excluded.next_poll_after WHERE seo_v6_resume_polls.next_poll_after<=?",
  )
    .bind(jobId, after, now)
    .run();
  return result.meta.changes === 1;
}

async function seoBatchReadyToResume(
  env: AppEnv,
  jobId: string,
  deadline: number,
) {
  const row = await env.CMS_AI_DB.prepare(
    "SELECT r.call_id,r.file_id,r.batch_id,r.status,b.created_at FROM seo_batch_receipts r JOIN seo_budget_calls b ON b.id=r.call_id WHERE r.job_id=? AND r.status NOT IN ('complete','unresolved') ORDER BY b.created_at DESC LIMIT 1",
  )
    .bind(jobId)
    .first<{
      call_id: string;
      file_id: string | null;
      batch_id: string | null;
      status: string;
      created_at: number;
    }>();
  if (!row || row.status === "preparing" || row.status === "uploaded")
    return {
      ready: true,
      preparingCallId: row?.status === "preparing" ? row.call_id : undefined,
    };
  if (!row.file_id) throw Error("seo_batch_receipt");
  try {
    const batchId =
      row.batch_id ??
      (await findSubmittedBatch(env, row.file_id, row.call_id, row.created_at));
    // When a create acknowledgement is lost, do not rerun until the provider
    // confirms its identity. The deadline will close an unconfirmed job.
    const ready = batchId
      ? await batchCanResume(env, batchId, row.file_id, row.call_id)
      : false;
    return { ready, preparingCallId: undefined };
  } catch (error) {
    if (
      error instanceof SeoBatchTerminal &&
      row.batch_id &&
      Date.now() < deadline
    )
      return { ready: true, preparingCallId: undefined };
    throw error;
  }
}

// Service Binding only. The caller cannot choose a workflow, run or repository.
export async function resumeEditorialAttempt(env: AppEnv, input: unknown) {
  const unresolved = { status: "unresolved" as const };
  if (
    !enabled(env) ||
    !input ||
    typeof input !== "object" ||
    Object.keys(input).join() !== "runId" ||
    !("runId" in input) ||
    typeof input.runId !== "string" ||
    !runPattern.test(input.runId)
  )
    return unresolved;
  try {
    const run = await runRow(env, input.runId);
    if (!run?.job_id || run.status !== "pending" || Date.now() >= run.deadline)
      return unresolved;
    const job = await jobRow(env, run.job_id);
    if (!job?.batch) return unresolved;
    const progress = await batchProgress(env, job);
    const now = Date.now();
    if (
      !job.github_run_id ||
      progress.nextPollAfter > now ||
      !(await scheduleBatchPoll(env, job.id, now))
    )
      return {
        status: "pending" as const,
        nextPollAfter: Math.max(
          now + SEO_BATCH_POLL_MS,
          progress.nextPollAfter,
        ),
      };
    const nextPollAfter = now + SEO_BATCH_POLL_MS;
    const resume = await seoBatchReadyToResume(env, job.id, run.deadline);
    if (!resume.ready) return { status: "pending" as const, nextPollAfter };
    const candidate: Candidate = JSON.parse(run.candidates_json)[
      job.candidate_index
    ];
    const site = seoSite(candidate.site)?.site;
    if (!site || site.id !== job.site_id) return unresolved;
    return {
      status: (await rerunSeoEditorialJob(
        env,
        site,
        job.github_run_id,
        run.deadline,
        resume.preparingCallId,
      ))
        ? ("resumed" as const)
        : ("pending" as const),
      nextPollAfter,
    };
  } catch (error) {
    if (error instanceof Error && error.message === "seo_batch_resume_stopped")
      return unresolved;
    console.warn(
      JSON.stringify({
        event: "seo_batch_resume_unavailable",
        stage: "resume",
        code: "unavailable",
      }),
    );
    return {
      status: "pending" as const,
      nextPollAfter: Date.now() + SEO_BATCH_POLL_MS,
    };
  }
}

async function authorizedJob(
  env: AppEnv,
  identity: RunnerIdentity,
  jobId: string,
  bind = false,
) {
  if (!uuid.test(jobId) || !enabled(env))
    throw new HttpError(403, "SEO runnerは利用できません。");
  let job = await jobRow(env, jobId);
  if (!job || job.site_id !== identity.site.id)
    throw new HttpError(403, "SEOジョブを確認できません。");
  const run = await runRow(env, job.run_id);
  if (!run || run.job_id !== job.id)
    throw new HttpError(409, "SEOジョブは終了しています。");
  if (
    (identity.runAttempt ?? 1) > 1 &&
    (!job.batch ||
      job.github_run_id !== identity.runId ||
      job.status === "queued")
  )
    throw new HttpError(403, "SEO実行を確認できません。");
  if (bind && job.status === "queued" && job.model_version === 3)
    throw new HttpError(409, "seo_haiku_retired");
  if (bind && job.status === "queued") {
    await env.CMS_AI_DB.prepare(
      "UPDATE seo_editorial_jobs SET github_run_id=?,status='inspecting' WHERE id=? AND status='queued' AND github_run_id IS NULL",
    )
      .bind(identity.runId, jobId)
      .run();
    job = (await jobRow(env, jobId))!;
  }
  if (job.github_run_id !== identity.runId)
    throw new HttpError(403, "SEO実行を確認できません。");
  return { job, run };
}

// Dedicated OIDC boundary. No Access/user/CMS role can invoke these operations.
export async function handleSeoRunnerRequest(request: Request, env: AppEnv) {
  const match =
    /^\/seo-runner\/jobs\/([a-f0-9-]{36})(?:\/(claim|research|research-reject|review-reject|review|propose|publish|finish|skip|unresolved))?$/.exec(
      new URL(request.url).pathname,
    );
  if (!match) return json({ status: "not_found" }, 404);
  const operation = match[2] || "read";
  if (request.method !== (operation === "read" ? "GET" : "POST"))
    return json({ status: "method_not_allowed" }, 405);
  const identity = await authenticateRunner(request, env, true, true);
  const { job, run } = await authorizedJob(
    env,
    identity,
    match[1],
    operation === "read",
  );
  if (job.model_version === 3 && operation !== "read")
    return json({ status: "retired", reason: "seo_haiku_retired" }, 409);
  if (operation === "unresolved") {
    await markUnresolved(env, job.id);
    return json({ status: "unresolved" });
  }
  if (operation === "read")
    return json({
      job: {
        id: job.id,
        runId: run.run_id,
        deadline: run.deadline,
        status: job.status,
        nextStep: job.next_step,
        baseSha: job.base_sha,
      },
      candidate: JSON.parse(run.candidates_json)[job.candidate_index],
      policy: {
        siteId: identity.site.id,
        repository: identity.site.repository,
        baseBranch: identity.site.branch,
        packageDirectory: identity.site.packageDirectory,
        validationCommands: identity.site.validationCommands,
        draftOnly: true,
        protocolVersion: job.protocol_version,
        researchContract: job.research_contract,
        generationOutput: job.generation_output,
        editorialScope: job.editorial_scope,
        ...(job.batch ? { batch: true } : {}),
        ...(await continuationPolicy(env, job.id)),
      },
    });
  try {
    if (operation === "review-reject")
      return json(
        await (
          (await continuationRow(env, job.id))?.version === 3
            ? finalizeScopedRejection
            : finalizeReviewRejection
        )(env, job, run, await readJsonObject(request)),
      );
    if (operation === "research-reject")
      return json(
        await finalizeRejection(env, job, run, await readJsonObject(request)),
      );
    if (operation !== "finish") alive(run);
    if (operation === "skip") {
      if (job.status !== "inspecting") throw new Error("state");
      await skipJob(env, job);
      return json({ status: "skipped" });
    }
    if (operation === "claim")
      return json(
        await claimJob(
          env,
          job,
          run,
          identity,
          await readJsonObject(request, 1024 * 1024),
        ),
      );
    if (operation === "research" || operation === "review") {
      if (job.protocol_version !== 2 || !job.claim_recorded)
        throw new Error("state");
      const body = await readJsonObject(request, 1024 * 1024);
      const originalObject = await env.CMS_AI_IMAGES.get(
        baseKey(job) + "/source.json",
      );
      if (!originalObject) throw new Error("snapshot");
      const originals = await originalObject.json<EditorialFile[]>();
      const candidate: Candidate = JSON.parse(run.candidates_json)[
        job.candidate_index
      ];
      const article = sourceIdentity(
        candidate.site,
        candidate.url,
        originals,
        Date.now(),
        job.editorial_scope,
      );
      if (!article || article.articleKey !== job.article_key)
        throw new Error("identity");
      const context = checkContext(job, run);
      if (operation === "research") {
        if (await continuationRow(env, job.id))
          throw Error("seo_continuation_contract");
        if (
          (job.batch
            ? !["claimed", "generating", "generated", "publishing"].includes(
                job.status,
              )
            : job.status !== "claimed" || job.next_step !== 0) ||
          Object.keys(body).length
        )
          throw new Error("state");
        try {
          return json({
            status: "researched",
            evidence: await researchArticle(env, context, article.source),
          });
        } catch (error) {
          if (
            job.research_contract === 2 &&
            error instanceof Error &&
            error.message === "seo_research_insufficient"
          )
            return json({
              status: "research_insufficient",
              offerSha256: await prepareRejection(
                env,
                context,
                article.source.content,
              ),
            });
          throw error;
        }
      }
      if (
        (job.status !== "generated" &&
          !(job.batch && job.status === "publishing")) ||
        job.next_step !== JSON.parse(job.paths_json!).length ||
        Object.keys(body).join() !== "files"
      )
        throw new Error("state");
      let inherited: Awaited<ReturnType<typeof loadContinuation>> = null;
      try {
        inherited = await loadContinuation(env, job.id, run.deadline, true);
        if (
          inherited &&
          (JSON.stringify(body.files) !== JSON.stringify(inherited.final) ||
            JSON.stringify(originals) !== JSON.stringify(inherited.source))
        )
          throw Error("seo_check_files");
        const inheritedStep = inherited?.step;
        const receipt = await reviewArticle(
          env,
          context,
          article,
          originals,
          inherited
            ? inherited.source.map((f: EditorialFile) =>
                f.path === job.article_path ? inheritedStep : f,
              )
            : await snapshot(env, job),
          body.files as EditorialFile[],
          inherited?.evidence,
          inherited
            ? inherited.continuationVersion === 3
              ? 2
              : 1
            : await reviewScopeVersion(env, job.id),
          !inherited && usesEditorialGuidance(job, !!job.batch)
            ? savedGuidance(
                (await readAllocation(env, job)).guidance,
                article.target.spec.cmsId,
              )
            : undefined,
        );
        return json({ status: "reviewed", receipt });
      } catch (error) {
        if (
          job.research_contract === 2 &&
          error instanceof Error &&
          error.message === "seo_ai_review_failed"
        )
          return json({
            status: "review_failed",
            offerSha256:
              inherited?.continuationVersion === 3
                ? await prepareScopedRejection(env, job, run, inherited)
                : await prepareReviewRejection(env, job, run),
          });
        throw error;
      }
    }
    if (operation === "propose")
      return json(
        await propose(
          env,
          job,
          run,
          await readJsonObject(request, 1024 * 1024),
        ),
      );
    if (operation === "publish") {
      const paths: string[] = JSON.parse(job.paths_json || "[]");
      if (
        (job.status !== "generated" &&
          !(job.batch && job.status === "publishing")) ||
        job.next_step !== paths.length
      )
        throw new Error("generation_incomplete");
      if (job.protocol_version === 2) {
        const body = await readJsonObject(request);
        if (Object.keys(body).join() !== "filesSha256")
          throw new Error("seo_check_files");
        const inherited = await loadContinuation(
          env,
          job.id,
          run.deadline,
          true,
        );
        if (inherited && body.filesSha256 !== inherited.manifest.filesSha256)
          throw Error("seo_check_files");
        await assertReview(env, checkContext(job, run), body.filesSha256);
      }
      if (job.batch && job.status === "publishing")
        return json({ status: "publishing" });
      const changed = await env.CMS_AI_DB.prepare(
        "UPDATE seo_editorial_jobs SET status='publishing',publication_started=1 WHERE id=? AND status='generated'",
      )
        .bind(job.id)
        .run();
      if (changed.meta.changes !== 1) throw new Error("state");
      return json({ status: "publishing" });
    }
    const body = await readJsonObject(request);
    if (
      operation === "finish" &&
      job.batch &&
      job.status === "draft_pr" &&
      body.prUrl === run.pr_url
    )
      return json(await editorialStatus(env, { runId: run.run_id }));
    if (
      operation === "finish" &&
      job.status === "publishing" &&
      typeof body.prUrl === "string" &&
      new RegExp(
        "^https://github\\.com/" +
          identity.site.repository.replaceAll(".", "\\.") +
          "/pull/[1-9][0-9]*$",
      ).test(body.prUrl)
    ) {
      await env.CMS_AI_DB.batch([
        env.CMS_AI_DB.prepare(
          "UPDATE seo_editorial_jobs SET status='draft_pr' WHERE id=? AND status='publishing'",
        ).bind(job.id),
        env.CMS_AI_DB.prepare(
          "UPDATE seo_editorial_runs SET status='draft_pr',pr_url=? WHERE run_id=? AND job_id=? AND status='pending'",
        ).bind(body.prUrl, run.run_id, job.id),
      ]);
      return json(await editorialStatus(env, { runId: run.run_id }));
    }
    throw new Error("state");
  } catch (error) {
    if (job.batch && error instanceof SeoBatchPending) {
      await scheduleBatchPoll(env, job.id, Date.now());
      const phase =
        operation === "propose"
          ? "generation"
          : "phase" in error
            ? error.phase
            : operation;
      return json({
        status: "pending",
        phase,
        nextPollAfter: Date.now() + SEO_BATCH_POLL_MS,
      });
    }
    await recordFailure(env, job, operation, error);
    await markUnresolved(env, job.id);
    return json({ status: "unresolved" });
  }
}

async function skipJob(env: AppEnv, job: EditorialJob) {
  const changed = await env.CMS_AI_DB.batch([
    env.CMS_AI_DB.prepare(
      "UPDATE seo_editorial_jobs SET status='ineligible' WHERE id=? AND status IN ('inspecting','claiming') AND claim_recorded=0",
    ).bind(job.id),
    env.CMS_AI_DB.prepare(
      "UPDATE seo_editorial_runs SET job_id=NULL,candidate_index=candidate_index+1 WHERE run_id=? AND job_id=? AND status='pending' AND EXISTS(SELECT 1 FROM seo_editorial_jobs WHERE id=? AND status='ineligible')",
    ).bind(job.run_id, job.id, job.id),
  ]);
  if (changed[1].meta.changes === 1) await advance(env, job.run_id);
}
const SEO_BATCH_POLL_MS = 15 * 60_000;

async function claimJob(
  env: AppEnv,
  job: EditorialJob,
  run: Run,
  identity: RunnerIdentity,
  body: Record<string, unknown>,
) {
  if (
    job.batch &&
    job.claim_recorded &&
    ["claimed", "generating", "generated", "publishing"].includes(job.status)
  ) {
    if (
      body.baseSha !== job.base_sha ||
      body.generationOutput !== job.generation_output ||
      body.editorialScope !== job.editorial_scope ||
      body.reviewContinuation !== undefined
    )
      throw Error("source_commit");
    const files = validateSourceFiles(identity.site, body.files);
    const source = await env.CMS_AI_IMAGES.get(baseKey(job) + "/source.json");
    if (!source || (await source.text()) !== JSON.stringify(files))
      throw Error("source_commit");
    return {
      status: "claimed",
      paths: JSON.parse(job.paths_json!),
      articleKey: job.article_key,
    };
  }
  if (
    job.status !== "inspecting" ||
    typeof body.baseSha !== "string" ||
    !/^[a-f0-9]{40}$/.test(body.baseSha) ||
    body.baseSha !== identity.workflowSha
  )
    throw new Error("source_commit");
  const started = Date.now();
  let stage: ContinuationStage | undefined;
  const progress: ContinuationProgress = (next) => {
    stage = next;
  };
  const report = (outcome: "claimed" | "failed", error?: unknown) => {
    if (!stage) return;
    const code =
      error &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string" &&
      [
        "proof_read_deadline",
        "proof_read_bound",
        "token_authentication",
        "token_permission_denied",
        "token_unavailable",
        "token_scope_mismatch",
      ].includes(error.code)
        ? error.code
        : error instanceof Error && diagnosticCodes.has(error.message)
          ? error.message
          : outcome === "claimed"
            ? "ok"
            : "exception";
    console.info(
      JSON.stringify({
        event: "seo_continuation_claim",
        outcome,
        stage,
        code,
        elapsedMs: Date.now() - started,
        remainingMs: run.deadline - Date.now(),
      }),
    );
  };
  try {
    const continuation = await loadContinuation(
      env,
      job.id,
      run.deadline,
      true,
      progress,
    );
    if (continuation) {
      const result = await claimReviewContinuation(
        env,
        job,
        run,
        body,
        continuation,
        progress,
      );
      report("claimed");
      return result;
    }
  } catch (error) {
    report("failed", error);
    throw error;
  }
  if (body.reviewContinuation !== undefined)
    throw Error("seo_continuation_contract");
  if (job.generation_output === 2 && body.generationOutput !== 2)
    throw new Error("seo_generation_runner_contract");
  if ((body.editorialScope ?? 1) !== job.editorial_scope)
    throw new Error("seo_editorial_runner_contract");
  const files = validateSourceFiles(identity.site, body.files);
  const candidate: Candidate = JSON.parse(run.candidates_json)[
    job.candidate_index
  ];
  const article = sourceIdentity(
    candidate.site,
    candidate.url,
    files,
    Date.now(),
    job.editorial_scope,
  );
  if (!article) {
    await skipJob(env, job);
    return { status: "skipped" };
  }
  if (
    job.editorial_scope === 2 &&
    files.some(
      (f) => f.path !== article.source.path && !f.path.startsWith("docs/"),
    )
  )
    throw new Error("seo_editorial_scope");
  const sourceHash = await sha256(normalizeLf(article.source.content));
  const paths = [
    article.source.path,
    ...article.translations.map((t) => t.path),
  ];
  // Local size estimates only: no evidence acquisition, lock or API reservation.
  // Keep legacy jobs on their original contract.
  let allocationHash: string | null = null;
  if (job.research_contract === 2) {
    const batchRoute = job.batch ? await loadSeoBatchPolicy(env, job.id) : null;
    if (job.batch && !batchRoute) throw Error("seo_batch_policy");
    const {
      baseline,
      guidance,
      planBytes,
      reviewBytes,
      generationInputs,
      generationAllocation,
      sizeReasons,
    } = inputPreflight(
      identity.site,
      article,
      files,
      sourceHash,
      candidate.reason,
      {
        ...job,
        ...(batchRoute ? { batchRoute } : {}),
        review_scope: await reviewScopeVersion(env, job.id),
      },
    );
    const monthJst = jstMonth(Date.now());
    const monthly =
      job.retrieval_contract === 2
        ? await env.CMS_AI_DB.prepare(
            "SELECT COALESCE(SUM(reserved_micros),0) AS held FROM seo_budget_calls WHERE month_jst=?",
          )
            .bind(monthJst)
            .first<{ held: number }>()
        : null;
    if (
      job.retrieval_contract === 2 &&
      (!monthly || !Number.isSafeInteger(monthly.held) || monthly.held < 0)
    )
      throw new Error("seo_budget_state_conflict");
    const fallback = await fallbackPreflight(
      env,
      run.run_id,
      generationAllocation,
      job.model_version,
      job.generation_output,
      !!job.batch,
    );
    const modelMaximum =
      (job.model_version === 2 ||
        job.model_version === 3 ||
        job.model_version === 4 ||
        job.model_version === 5) &&
      generationAllocation
        ? fallbackMaximum(
            generationAllocation,
            job.model_version,
            job.generation_output,
            !!job.batch,
          )
        : undefined;
    const reasons = [
      ...(fallback && !fallback.fits ? ["shared_budget_insufficient"] : []),
      ...(job.research_recovery === 2 &&
      !hasExternalClaimCandidate(article.source.content)
        ? ["no_external_factual_claim"]
        : []),
      ...(monthly &&
      monthly.held +
        (modelMaximum ??
          fallback?.maximum ??
          stageBudget(
            job.budget_version,
            job.research_recovery,
            job.review_output,
          ).maximum) >
        (job.model_version === 2 ||
        job.model_version === 3 ||
        job.model_version === 4 ||
        job.model_version === 5
          ? newJobMonthLimit(monthJst)
          : monthBudgetMicros(monthJst))
        ? ["monthly_budget_insufficient"]
        : []),
      ...sizeReasons,
    ];
    const preflightRaw = JSON.stringify({
      version: 1,
      guidance,
      ...(modelMaximum
        ? { modelVersion: job.model_version, modelMaximumMicros: modelMaximum }
        : {}),
      ...(fallback
        ? {
            fallbackVersion: 1,
            sharedReservedMicros: fallback.held,
            maximumMicros: fallback.maximum,
          }
        : {}),
      researchContract: 2,
      ...(job.editorial_scope === 2 ? { editorialScope: 2 } : {}),
      ...(job.plan_instructions === 2 ? { planInstructions: 2 } : {}),
      ...(job.research_recovery === 2 ? { recovery: 2 } : {}),
      ...(job.reference_policy === 2 ? { referencePolicy: 2 } : {}),
      ...(job.url_instructions === 2 ? { urlInstructions: 2 } : {}),
      ...(job.discovery_instructions === 2 ? { discoveryInstructions: 2 } : {}),
      ...(job.code_preservation === 2 ? { codePreservation: 2 } : {}),
      ...(job.review_output === 2 ? { reviewOutput: 2 } : {}),
      ...(job.metadata_preservation === 2 ? { metadataPreservation: 2 } : {}),
      ...(job.code_token_repair === 2 ? { codeTokenRepair: 2 } : {}),
      ...(job.allocation_version === 2 ? { allocationVersion: 2 } : {}),
      ...(job.generation_syntax === 2 ? { generationSyntax: 2 } : {}),
      ...(job.discovery_policy === 3
        ? {
            discoveryPolicy:
              job.research_recovery === 2 ? 5 : job.external_sources ? 4 : 3,
          }
        : {}),
      ...(job.budget_version === 2 ? { budgetVersion: 2 } : {}),
      baseSha: body.baseSha,
      sourceSha256: sourceHash,
      sourceBundleSha256: await sha256(JSON.stringify(baseline)),
      knownInputBundleSha256: await sha256(JSON.stringify(files)),
      planBytes,
      reviewBytes,
      generationInputs,
      ...(generationAllocation
        ? { generationAllocation, retrievalContract: 2 }
        : {}),
      limits: {
        plan: stageBudget(job.budget_version).limits.plan,
        review: stageBudget(
          job.budget_version,
          job.research_recovery,
          job.review_output,
        ).limits.review,
        generation: stageBudget(job.budget_version).limits.generation,
        ...(job.budget_version === 2
          ? {
              generationPool:
                job.allocation_version === 2
                  ? Math.floor((stageBudget(2).pool * paths.length) / 9)
                  : stageBudget(2).pool,
              maximumMicros: stageBudget(
                2,
                job.research_recovery,
                job.review_output,
              ).maximum,
              runMicros: stageBudget(2).runMicros,
            }
          : {}),
      },
      evidenceStatus: "not_acquired_size_estimate_only",
      reasons,
      status: reasons.length ? "ineligible" : "baseline_fits_not_reviewed",
    });
    const saved = await env.CMS_AI_IMAGES.put(
      baseKey(job) + "/eligibility-preflight.json",
      preflightRaw,
      { onlyIf: { etagDoesNotMatch: "*" } },
    );
    if (!saved) throw new Error("snapshot");
    allocationHash =
      job.retrieval_contract === 2 ? await sha256(preflightRaw) : null;
    if (reasons.length) {
      await skipJob(env, job);
      return { status: "skipped" };
    }
    if (fallback)
      await env.CMS_AI_DB.prepare(
        "INSERT INTO seo_fallback_preflights(job_id,maximum_micros,allocation_json,created_at) VALUES(?,?,?,?)",
      )
        .bind(
          job.id,
          fallback.maximum,
          JSON.stringify(generationAllocation),
          Date.now(),
        )
        .run();
  }
  const changed = await env.CMS_AI_DB.prepare(
    "UPDATE seo_editorial_jobs SET status='claiming',source_sha256=?,base_sha=?,article_key=?,article_path=?,paths_json=?,input_allocation_sha256=? WHERE id=? AND status='inspecting'",
  )
    .bind(
      sourceHash,
      body.baseSha,
      article.articleKey,
      article.source.path,
      JSON.stringify(paths),
      allocationHash,
      job.id,
    )
    .run();
  if (changed.meta.changes !== 1) throw new Error("state");
  const stored = await env.CMS_AI_IMAGES.put(
    baseKey(job) + "/source.json",
    JSON.stringify(files),
    { onlyIf: { etagDoesNotMatch: "*" } },
  );
  if (!stored) throw new Error("snapshot");
  alive(run);
  const claim = await env.SEO_COORDINATOR!.claim({
    runId: run.run_id,
    articleKey: article.articleKey,
    sourceSha256: sourceHash,
  });
  if (claim.status !== "claimed") {
    await skipJob(env, (await jobRow(env, job.id))!);
    return { status: "skipped" };
  }
  await env.CMS_AI_DB.batch([
    env.CMS_AI_DB.prepare(
      "UPDATE seo_editorial_jobs SET status='claimed',claim_recorded=1 WHERE id=? AND status='claiming'",
    ).bind(job.id),
    env.CMS_AI_DB.prepare(
      "UPDATE seo_editorial_runs SET article_key=? WHERE run_id=? AND job_id=? AND status='pending'",
    ).bind(article.articleKey, run.run_id, job.id),
  ]);
  return { status: "claimed", paths, articleKey: article.articleKey };
}

export function checkContext(job: EditorialJob, run: Run): CheckContext {
  return {
    modelVersion: job.model_version,
    batch: !!job.batch,
    editorialScope: job.editorial_scope,
    planInstructions: job.plan_instructions,
    researchFocus: job.research_focus,
    retrievalFallback: job.retrieval_fallback,
    sourceRecovery: job.source_recovery,
    jobId: job.id,
    runId: run.run_id,
    budgetRunId: run.budget_run_id,
    articleKey: job.article_key!,
    budgetArticleKey: job.site_id + ":" + job.article_path,
    sourceSha256: job.source_sha256!,
    deadline: run.deadline,
    contractVersion: job.research_contract,
    retrievalVersion: job.retrieval_contract,
    budgetVersion: job.budget_version,
    reviewOutput: job.review_output,
    researchContext: job.research_context,
    recovery: job.research_recovery,
    referencePolicy: job.reference_policy,
    urlInstructions: job.url_instructions,
    discoveryInstructions: job.discovery_instructions,
    discoveryPolicy:
      job.research_recovery === 2
        ? 5
        : job.external_sources
          ? 4
          : job.discovery_policy,
    ...(job.external_sources ? { siteId: job.site_id } : {}),
  };
}

export async function startReviewContinuation(env: AppEnv, input: unknown) {
  let created: string | null = null;
  try {
    const v = input as any;
    if (
      !v ||
      Object.keys(v).sort().join() !==
        "deadline,manifestSha256,oldRunId,runId" ||
      !/^[a-f0-9]{64}$/.test(v.manifestSha256)
    )
      throw Error("input");
    continuationInput({
      oldRunId: v.oldRunId,
      newRunId: v.runId,
      deadline: v.deadline,
    });
    if (!enabled(env)) throw Error("disabled");
    const priorRun = await runRow(env, v.oldRunId);
    if (
      priorRun?.job_id &&
      (await jobRow(env, priorRun.job_id))?.model_version === 3
    )
      return {
        status: "retired" as const,
        reason: "seo_haiku_retired" as const,
      };
    const old = await inspectContinuationRequest(env, v.oldRunId, v.deadline);
    if (!(await continuationBudgetFits(env, old.reviewMicros)))
      throw Error("budget");
    if (old.manifestSha256 !== v.manifestSha256) throw Error("manifest");
    const existing = await runRow(env, v.runId);
    if (existing) {
      const c =
        existing.job_id && (await continuationRow(env, existing.job_id));
      if (
        !c ||
        (c.previous_run_id ?? c.old_run_id) !== v.oldRunId ||
        c.manifest_sha256 !== v.manifestSha256 ||
        existing.deadline !== v.deadline
      )
        throw Error("conflict");
      return {
        status:
          existing.status === "pending"
            ? ("started" as const)
            : ("unresolved" as const),
        jobId: existing.job_id!,
      };
    }
    const jobId = crypto.randomUUID(),
      budgetId = "seo-" + crypto.randomUUID();
    const now = Date.now();
    const manifestKey = `seo-editorial/${jobId}/continuation-manifest.json`;
    await immutableReviewObject(env, manifestKey, old.manifest);
    const retryKey = `seo-editorial/${jobId}/${old.scope ? "continuation-scope" : "continuation-retry"}.json`;
    if (old.retry || old.scope)
      await immutableReviewObject(env, retryKey, old.registrationManifest);
    if (old.scope)
      await immutableReviewObject(
        env,
        `seo-editorial/${old.scope.previousJob.id}/review-rejection-v5.json`,
        old.scope.rejected.receipt,
      );
    const candidate = JSON.parse(old.run.candidates_json)[
      old.job.candidate_index
    ];
    // Static allowlist: lifecycle/call/check fields are NOT cloned.
    const columns = [
      "site_id",
      "source_sha256",
      "article_key",
      "article_path",
      "paths_json",
      "protocol_version",
      "research_contract",
      "retrieval_contract",
      "budget_version",
      "discovery_policy",
      "generation_syntax",
      "external_sources",
      "research_context",
      "allocation_version",
      "variable_review",
      "reference_policy",
      "url_instructions",
      "research_recovery",
      "discovery_instructions",
      "code_preservation",
      "review_output",
      "metadata_preservation",
      "code_token_repair",
    ] as const;
    const statements = [
      env.CMS_AI_DB.prepare(
        "INSERT INTO seo_editorial_runs(run_id,budget_run_id,input_sha256,deadline,candidates_json,job_id,article_key,created_at) VALUES(?,?,?,?,?,?,?,?)",
      ).bind(
        v.runId,
        budgetId,
        await sha256(JSON.stringify(v)),
        v.deadline,
        JSON.stringify([candidate]),
        jobId,
        old.job.article_key,
        now,
      ),
      ...(old.scope
        ? [
            env.CMS_AI_DB.prepare(
              "INSERT INTO seo_review_scope_contracts(job_id,version) VALUES(?,2)",
            ).bind(jobId),
            env.CMS_AI_DB.prepare(
              "INSERT INTO seo_scope_review_rejections(job_id,run_id,review_scope,receipt_sha256,receipt_json,created_at) VALUES(?,?,1,?,?,?)",
            ).bind(
              old.scope.previousJob.id,
              v.oldRunId,
              old.scope.rejected.rejectionSha256,
              JSON.stringify(old.scope.rejected.receipt),
              now,
            ),
          ]
        : []),
      old.scope
        ? env.CMS_AI_DB.prepare(
            "INSERT INTO seo_review_scope_reassessments(job_id,run_id,old_job_id,old_run_id,previous_job_id,previous_run_id,article_key,manifest_sha256,manifest_key,files_sha256,retry_sha256,retry_key,rejection_sha256,from_review_scope,to_review_scope,version,reasoning_effort,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,2,3,'low',?)",
          ).bind(
            jobId,
            v.runId,
            old.job.id,
            old.run.run_id,
            old.scope.previousJob.id,
            v.oldRunId,
            old.job.article_key,
            old.manifestSha256,
            manifestKey,
            old.manifest.filesSha256,
            old.registrationSha256,
            retryKey,
            old.scope.rejected.rejectionSha256,
            now,
          )
        : old.retry
          ? env.CMS_AI_DB.prepare(
              "INSERT INTO seo_review_continuation_retries(job_id,run_id,old_job_id,old_run_id,previous_job_id,previous_run_id,article_key,manifest_sha256,manifest_key,files_sha256,retry_sha256,retry_key,version,reasoning_effort,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,2,'low',?)",
            ).bind(
              jobId,
              v.runId,
              old.job.id,
              old.run.run_id,
              old.retry.previousJob.id,
              v.oldRunId,
              old.job.article_key,
              old.manifestSha256,
              manifestKey,
              old.manifest.filesSha256,
              old.registrationSha256,
              retryKey,
              now,
            )
          : env.CMS_AI_DB.prepare(
              "INSERT INTO seo_review_continuations(job_id,run_id,old_job_id,old_run_id,article_key,manifest_sha256,manifest_key,files_sha256,version,reasoning_effort,created_at) VALUES(?,?,?,?,?,?,?,?,1,'low',?)",
            ).bind(
              jobId,
              v.runId,
              old.job.id,
              v.oldRunId,
              old.job.article_key,
              v.manifestSha256,
              manifestKey,
              old.manifest.filesSha256,
              now,
            ),
      ...[
        "seo_editorial_scope_contracts",
        "seo_plan_contracts",
        "seo_research_focus_contracts",
        "seo_retrieval_fallback_contracts",
        "seo_source_recovery_contracts",
      ].map((table) =>
        env.CMS_AI_DB.prepare(
          `INSERT INTO ${table}(job_id,version) SELECT ?,version FROM ${table} WHERE job_id=?`,
        ).bind(jobId, old.job.id),
      ),
      env.CMS_AI_DB.prepare(
        "INSERT INTO seo_review_effort_contracts(job_id,version) VALUES(?,2)",
      ).bind(jobId),
      env.CMS_AI_DB.prepare(
        "INSERT INTO seo_job_models(job_id,version,text_model,search_model) SELECT ?,version,text_model,search_model FROM seo_job_models WHERE job_id=?",
      ).bind(jobId, old.job.id),
      env.CMS_AI_DB.prepare(
        "INSERT INTO seo_generation_contracts(job_id,version,max_completion_tokens,reasoning_effort) SELECT ?,version,max_completion_tokens,reasoning_effort FROM seo_generation_contracts WHERE job_id=?",
      ).bind(jobId, old.job.id),
      env.CMS_AI_DB.prepare(
        `INSERT INTO seo_editorial_jobs(id,run_id,candidate_index,next_step,${columns.join()}) VALUES(?,?,0,1,${columns.map(() => "?").join()})`,
      ).bind(jobId, v.runId, ...columns.map((c) => old.job[c])),
    ];
    await env.CMS_AI_DB.batch(statements);
    created = jobId;
    await dispatchSeoEditorialJob(
      env,
      seoSite(candidate.site)!.site,
      v.runId,
      jobId,
      v.deadline,
    );
    return { status: "started" as const, jobId };
  } catch {
    if (created) {
      await markUnresolved(env, created);
      return { status: "unresolved" as const };
    }
    return { status: "stopped" as const };
  }
}

async function claimReviewContinuation(
  env: AppEnv,
  job: EditorialJob,
  run: Run,
  body: Record<string, unknown>,
  data: NonNullable<Awaited<ReturnType<typeof loadContinuation>>>,
  progress: ContinuationProgress,
) {
  progress("source-match");
  if (
    body.reviewContinuation !== data.continuationVersion ||
    body.editorialScope !== 2 ||
    body.generationOutput !== 2 ||
    Object.keys(body).sort().join() !==
      "baseSha,editorialScope,files,generationOutput,reviewContinuation" ||
    !sameContinuationSource(body.files, data.source)
  )
    throw Error("seo_continuation_source");
  progress("source-put");
  const source = JSON.stringify(data.source);
  if (
    !(await env.CMS_AI_IMAGES.put(baseKey(job) + "/source.json", source, {
      onlyIf: { etagDoesNotMatch: "*" },
    }))
  )
    throw Error("snapshot");
  progress("claim-state");
  const changed = await env.CMS_AI_DB.prepare(
    "UPDATE seo_editorial_jobs SET status='claiming',base_sha=? WHERE id=? AND status='inspecting' AND claim_recorded=0",
  )
    .bind(body.baseSha, job.id)
    .run();
  if (changed.meta.changes !== 1) throw Error("state");
  alive(run);
  progress("coordinator");
  const claim = await env.SEO_COORDINATOR!.claim({
    runId: run.run_id,
    articleKey: job.article_key!,
    sourceSha256: job.source_sha256!,
  });
  if (claim.status !== "claimed") throw Error("seo_continuation_claim");
  progress("claim-accepted");
  const accepted = await env.CMS_AI_DB.prepare(
    "UPDATE seo_editorial_jobs SET status='generated',claim_recorded=1 WHERE id=? AND status='claiming' AND claim_recorded=0",
  )
    .bind(job.id)
    .run();
  if (accepted.meta.changes !== 1) throw Error("state");
  return {
    status: "claimed",
    articleKey: job.article_key,
    paths: JSON.parse(job.paths_json!),
    continuation: {
      version: 1,
      files: data.final,
      filesSha256: data.manifest.filesSha256,
      evidence: data.evidence,
    },
  };
}

async function snapshot(
  env: AppEnv,
  job: EditorialJob,
): Promise<EditorialFile[]> {
  const inherited = await loadContinuation(
    env,
    job.id,
    (await runRow(env, job.run_id))!.deadline,
  );
  if (inherited)
    return inherited.source.map((f: any) =>
      f.path === job.article_path ? inherited.step : f,
    );
  const original = await env.CMS_AI_IMAGES.get(baseKey(job) + "/source.json");
  if (!original) throw new Error("snapshot");
  const files: EditorialFile[] = await original.json();
  for (let i = 0; i < job.next_step; i++) {
    const object = await env.CMS_AI_IMAGES.get(
      baseKey(job) + "/step-" + i + ".json",
    );
    if (!object) throw new Error("snapshot");
    const file: EditorialFile = await object.json();
    const index = files.findIndex((f) => f.path === file.path);
    if (index < 0) throw new Error("snapshot");
    files[index] = file;
  }
  if (job.next_step > 1) {
    const formatted = await env.CMS_AI_IMAGES.get(
      baseKey(job) + "/formatted-ja.json",
    );
    if (!formatted) throw new Error("snapshot");
    const source: EditorialFile = await formatted.json();
    const index = files.findIndex((f) => f.path === source.path);
    if (index < 0) throw new Error("snapshot");
    files[index] = source;
  }
  return files;
}
async function propose(
  env: AppEnv,
  job: EditorialJob,
  run: Run,
  body: Record<string, unknown>,
) {
  if (
    !job.claim_recorded ||
    !Number.isSafeInteger(body.step) ||
    (body.step as number) < 0 ||
    Object.keys(body).some((key) => key !== "step" && key !== "japanese")
  )
    throw Error("state");
  const requestedStep = body.step as number;
  const receiptKey = baseKey(job) + "/step-" + requestedStep + "-input.json";
  const stepInput = JSON.stringify({
    japanese: body.japanese ?? null,
    step: requestedStep,
  });
  if (
    job.batch &&
    requestedStep < job.next_step &&
    ["generating", "generated", "publishing"].includes(job.status)
  ) {
    const input = await env.CMS_AI_IMAGES.get(receiptKey);
    const accepted = await env.CMS_AI_IMAGES.get(
      baseKey(job) + "/step-" + requestedStep + ".json",
    );
    const audit = await env.CMS_AI_IMAGES.get(
      baseKey(job) + "/step-" + requestedStep + "-call.json",
    );
    if (!input || (await input.text()) !== stepInput || !accepted || !audit)
      throw Error("state");
    const raw = await accepted.text();
    const receipt = await audit.json<{ acceptedSha256: string }>();
    if ((await sha256(raw)) !== receipt.acceptedSha256) throw Error("snapshot");
    return {
      status: "proposal_created",
      file: JSON.parse(raw),
      nextStep: requestedStep + 1,
    };
  }
  if (
    (!["claimed", "generated"].includes(job.status) &&
      !(job.batch && job.status === "generating")) ||
    body.step !== job.next_step
  )
    throw Error("state");
  if (await continuationRow(env, job.id))
    throw Error("seo_continuation_contract");
  const paths: string[] = JSON.parse(job.paths_json!);
  const path = paths[job.next_step];
  if (!path) throw new Error("state");
  const files = await snapshot(env, job);
  // Accept target-repository formatting only if metadata and the GFM AST match.
  if (job.next_step === 1) {
    if (typeof body.japanese !== "string")
      throw new Error("format_source_missing");
    const source = files.find((file) => file.path === job.article_path)!;
    assertFormattedSource(source.content, body.japanese);
    source.content = normalizeLf(body.japanese);
  } else if (body.japanese !== undefined)
    throw new Error("format_source_unexpected");
  const candidate: Candidate = JSON.parse(run.candidates_json)[
    job.candidate_index
  ];
  const article = sourceIdentity(
    candidate.site,
    candidate.url,
    files,
    Date.now(),
    job.editorial_scope,
  )!;
  if (!article || article.articleKey !== job.article_key)
    throw new Error("identity");
  const original = files.find((file) => file.path === path)!;
  const japanese = files.find(
    (file) => file.path === job.article_path,
  )!.content;
  const locale = article.translations.find((t) => t.path === path)?.locale;
  const context = files.filter(
    (f) =>
      f.path === job.article_path ||
      f.path === path ||
      f.path.startsWith("docs/"),
  );
  const research =
    job.protocol_version === 2
      ? await loadResearch(env, checkContext(job, run))
      : null;
  let generationInputCap: number | undefined;
  let guidance: EditorialGuidance | undefined;
  if (job.retrieval_contract === 2) {
    const saved = await readAllocation(env, job);
    if (
      !saved ||
      saved.retrievalContract !== 2 ||
      (saved.editorialScope ?? 1) !== job.editorial_scope ||
      (saved.planInstructions ?? 1) !== job.plan_instructions ||
      (saved.referencePolicy ?? 1) !== job.reference_policy ||
      (saved.recovery ?? 1) !== job.research_recovery ||
      (saved.urlInstructions ?? 1) !== job.url_instructions ||
      (saved.discoveryInstructions ?? 1) !== job.discovery_instructions ||
      (saved.codePreservation ?? 1) !== job.code_preservation ||
      (saved.reviewOutput ?? 1) !== job.review_output ||
      (saved.metadataPreservation ?? 1) !== job.metadata_preservation ||
      (saved.codeTokenRepair ?? 1) !== job.code_token_repair ||
      (saved.budgetVersion ?? 1) !== job.budget_version ||
      (saved.allocationVersion ?? 1) !== job.allocation_version ||
      (saved.discoveryPolicy ?? 2) !==
        (job.research_recovery === 2
          ? 5
          : job.external_sources
            ? 4
            : job.discovery_policy) ||
      (saved.generationSyntax ?? 1) !== job.generation_syntax ||
      saved.sourceSha256 !== job.source_sha256 ||
      saved.baseSha !== job.base_sha ||
      JSON.stringify(saved.generationAllocation?.map((x: any) => x.path)) !==
        JSON.stringify(paths)
    )
      throw new Error("seo_check_evidence");
    assertGenerationAllocation(
      saved.generationAllocation,
      job.budget_version,
      job.allocation_version,
    );
    guidance = savedGuidance(saved.guidance, article.target.spec.cmsId);
    generationInputCap = saved.generationAllocation[job.next_step].maxBytes;
  }
  const transport = prepareEditorialTransport(
    context,
    job.article_path!,
    path,
    buildEditorialInstruction({
      guidance,
      syntaxPolicy: job.generation_syntax,
      editorialScope: job.editorial_scope,
      step: job.next_step,
      paths,
      locale,
      translationCount: article.translations.length,
      reason: candidate.reason,
      research,
    }),
    job.code_preservation,
    article.target.spec.site.projectRoot,
    job.metadata_preservation,
    article.target.spec.editableFields,
    job.generation_syntax,
    job.code_token_repair,
  );
  const callId =
    job.batch && job.status === "generating"
      ? job.call_id!
      : "seo-" + crypto.randomUUID();
  if (job.batch) await putSeoBatchEvidence(env, receiptKey, stepInput);
  if (job.status !== "generating") {
    const changed = await env.CMS_AI_DB.prepare(
      "UPDATE seo_editorial_jobs SET status='generating',generation_started=1,call_id=? WHERE id=? AND status IN ('claimed','generated') AND next_step=?",
    )
      .bind(callId, job.id, job.next_step)
      .run();
    if (changed.meta.changes !== 1) throw new Error("state");
  }
  const generated = await generateSeo(
    env,
    {
      runId: run.budget_run_id,
      budgetVersion: job.budget_version,
      callId,
      deadline: run.deadline,
      siteId: job.site_id,
      articlePath: job.article_path,
      allowedPaths: [path],
      files: transport.files,
      ...(research ? { researchBudget: true } : {}),
      ...(generationInputCap !== undefined ? { generationInputCap } : {}),
      instruction: transport.instruction,
    },
    job.model_version === 2 ||
      job.model_version === 3 ||
      job.model_version === 4 ||
      job.model_version === 5
      ? {
          jobId: job.id,
          version: job.model_version,
          generationVersion: job.generation_output,
          ...(job.batch ? { batch: true } : {}),
        }
      : undefined,
  );
  alive(run);
  if (
    generated.status !== "proposal_created" ||
    generated.result.changes.length !== 1 ||
    generated.result.changes[0].path !== path
  )
    throw new Error("generation");
  const content = await acceptEditorialChange(
    article,
    original,
    {
      ...generated.result.changes[0],
      content: transport.restore(generated.result.changes[0].content),
    },
    locale ? japanese : null,
    Date.now(),
    research ? evidenceReferences(research) : [],
    job.generation_syntax,
  );
  if (job.next_step === 0 && research?.tableContext)
    assertTableContextPreserved(research.tableContext, content);
  if (job.next_step === 1) {
    // Persist formatting before later locales read the accepted Japanese source.
    if (job.batch)
      await putSeoBatchEvidence(
        env,
        baseKey(job) + "/formatted-ja.json",
        JSON.stringify({ path: job.article_path, content: japanese }),
      );
    else {
      const saved = await env.CMS_AI_IMAGES.put(
        baseKey(job) + "/formatted-ja.json",
        JSON.stringify({ path: job.article_path, content: japanese }),
        { onlyIf: { etagDoesNotMatch: "*" } },
      );
      if (!saved) throw new Error("snapshot");
    }
  }
  if (job.batch)
    await putSeoBatchEvidence(
      env,
      baseKey(job) + "/step-" + job.next_step + ".json",
      JSON.stringify({ path, content }),
    );
  else {
    const saved = await env.CMS_AI_IMAGES.put(
      baseKey(job) + "/step-" + job.next_step + ".json",
      JSON.stringify({ path, content }),
      { onlyIf: { etagDoesNotMatch: "*" } },
    );
    if (!saved) throw new Error("snapshot");
  }
  if (job.research_contract === 2) {
    const proposal = await env.CMS_AI_IMAGES.get(
      "seo-proposals/" + callId + ".json",
    );
    if (!proposal) throw new Error("snapshot");
    await immutableReviewObject(
      env,
      baseKey(job) + "/step-" + job.next_step + "-call.json",
      {
        step: job.next_step,
        path,
        callId,
        proposalSha256: await sha256(await proposal.text()),
        acceptedSha256: await sha256(JSON.stringify({ path, content })),
      },
    );
  }
  const finished = await env.CMS_AI_DB.prepare(
    "UPDATE seo_editorial_jobs SET status='generated',next_step=next_step+1 WHERE id=? AND status='generating' AND call_id=?",
  )
    .bind(job.id, callId)
    .run();
  if (finished.meta.changes !== 1) throw new Error("state");
  return {
    status: "proposal_created",
    file: { path, content },
    nextStep: job.next_step + 1,
  };
}

export async function fallbackReport(env: AppEnv, input: { runId: string }) {
  const totals = await fallbackTotals(env, input.runId);
  if (!totals) throw Error("seo_fallback_missing");
  const report = await editorialReport(env, { runId: totals.last_run_id });
  return {
    ...report,
    reservedMicros: totals.held,
    monthReservedMicros: totals.month_held,
    monthLimitMicros: totals.monthLimit,
    runLimitMicros: 1250000,
    attemptCount: totals.attempt_count,
  };
}
