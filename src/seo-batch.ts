import type { AppEnv } from "./env.ts";
import { SeoBudget, sha256 } from "./seo-budget.ts";
import {
  uploadBatchInput,
  createBatch,
  createSeoBackground,
  findSubmittedBatch,
  collectBatch,
  seoBatchUpperCost,
  SeoBatchPending,
  SeoBatchTerminal,
} from "./seo-batch-provider.ts";
export {
  SeoBatchPending,
  seoBatchUpperCost,
  seoBatchCostBound,
} from "./seo-batch-provider.ts";

interface Receipt {
  status:
    | "preparing"
    | "uploaded"
    | "submitting"
    | "submitted"
    | "complete"
    | "unresolved";
  job_id: string;
  request_sha256: string;
  file_id: string | null;
  batch_id: string | null;
  created_at: number;
  run_id: string;
  article_key: string;
  phase: string;
  deadline: number;
}
type BatchArgs = {
  runId: string;
  jobId: string;
  callId: string;
  articleKey: string;
  deadline: number;
  phase: "plan" | "generation" | "review" | "discovery" | "research";
  budgetVersion?: number;
  payload: Record<string, unknown>;
};

export async function executeSeoBatch(
  env: AppEnv,
  args: BatchArgs,
): Promise<Record<string, any>> {
  const { callId, jobId, runId, articleKey, phase, deadline, payload } = args;
  const db = env.CMS_AI_DB;
  const resultKey = "seo-batch-results/" + callId + ".json";
  const hash = await sha256(JSON.stringify(payload));
  const amount = seoBatchUpperCost(payload);
  const meta = payload.model === "muse-ember-1.1";
  // Per-call identity: identical inputs in different runs must not collide on file_id.
  const identity = meta
    ? "meta:" + (await sha256(JSON.stringify([callId, hash])))
    : null;
  const load = () =>
    db
      .prepare(
        "SELECT t.*,b.created_at,b.run_id,r.article_key,r.deadline,c.phase FROM seo_batch_receipts t JOIN seo_budget_calls b ON b.id=t.call_id JOIN seo_budget_runs r ON r.id=b.run_id JOIN seo_v5_model_calls c ON c.call_id=t.call_id WHERE t.call_id=?",
      )
      .bind(callId)
      .first<Receipt>();
  let receipt = await load();
  if (!receipt) {
    try {
      await new SeoBudget(db).reserve(
        runId,
        callId,
        articleKey,
        hash,
        amount,
        Date.now(),
        deadline,
        args.budgetVersion,
        { jobId, phase, model: String(payload.model), modelVersion: 6 },
      );
    } catch (error) {
      receipt = await load();
      if (!receipt) throw error;
    }
    receipt ??= await load();
  }
  if (
    !receipt ||
    receipt.job_id !== jobId ||
    receipt.run_id !== runId ||
    receipt.article_key !== articleKey ||
    receipt.phase !== phase ||
    receipt.deadline !== deadline ||
    receipt.request_sha256 !== hash
  )
    throw Error("seo_batch_receipt_mismatch");

  // Both records change in one transaction, and only from their original state.
  const finish = async (state: "complete" | "unresolved") => {
    await db.batch([
      db
        .prepare(
          "UPDATE seo_batch_receipts SET status=? WHERE call_id=? AND status NOT IN ('complete','unresolved')",
        )
        .bind(state, callId),
      db
        .prepare(
          "UPDATE seo_budget_calls SET status=? WHERE id=? AND status='reserved' AND EXISTS(SELECT 1 FROM seo_batch_receipts WHERE call_id=? AND status=?)",
        )
        .bind(state, callId, callId, state),
    ]);
  };
  if (receipt.status === "unresolved") throw new SeoBatchTerminal();
  if (receipt.status === "complete") {
    const object = await env.CMS_AI_IMAGES.get(resultKey);
    if (!object) throw Error("seo_batch_result_missing");
    return object.json();
  }
  if (Date.now() >= deadline) {
    await finish("unresolved");
    throw Error("seo_deadline");
  }
  let stage = "upload";
  try {
    if (receipt.status === "preparing") {
      // Racing uploads have no inference side effects. Only the recorded file may be submitted.
      const inputId =
        identity ?? (await uploadBatchInput(env, callId, payload));
      const change = await db
        .prepare(
          "UPDATE seo_batch_receipts SET status='uploaded',file_id=? WHERE call_id=? AND status='preparing'",
        )
        .bind(inputId, callId)
        .run();
      if (!change.meta.changes) throw new SeoBatchPending();
      receipt = { ...receipt, status: "uploaded", file_id: inputId };
    }
    const file = receipt.file_id!;
    if (meta && file !== identity) throw new SeoBatchTerminal();
    stage = receipt.status === "uploaded" ? "submit" : "reconcile";
    if (receipt.status === "uploaded" || receipt.status === "submitting") {
      let batch: string | null;
      if (receipt.status === "uploaded") {
        const claimSubmission = async () => {
          if (Date.now() >= deadline) throw new SeoBatchPending();
          const claim = await db
            .prepare(
              "UPDATE seo_batch_receipts SET status='submitting' WHERE call_id=? AND status='uploaded'",
            )
            .bind(callId)
            .run();
          if (!claim.meta.changes || Date.now() >= deadline)
            throw new SeoBatchPending();
        };
        // Once claimed, even a crash before the HTTP response must never repeat this POST.
        if (meta) {
          batch = await createSeoBackground(
            env,
            callId,
            file,
            payload,
            claimSubmission,
          );
        } else {
          await claimSubmission();
          batch = await createBatch(env, file, callId);
        }
      } else {
        batch = await findSubmittedBatch(env, file, callId, receipt.created_at);
        if (!batch) throw new SeoBatchPending();
      }
      await db
        .prepare(
          "UPDATE seo_batch_receipts SET status='submitted',batch_id=? WHERE call_id=? AND status='submitting'",
        )
        .bind(batch, callId)
        .run();
      throw new SeoBatchPending();
    }
    if (receipt.status !== "submitted" || !receipt.batch_id)
      throw new SeoBatchTerminal();
    stage = "collect";
    const existing = await env.CMS_AI_IMAGES.get(resultKey);
    let raw: Record<string, any>;
    if (existing) raw = await existing.json();
    else {
      raw = await collectBatch(env, receipt.batch_id, file, callId, payload);
      const text = JSON.stringify(raw);
      const saved = await env.CMS_AI_IMAGES.put(resultKey, text, {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: "application/json" },
      });
      if (
        !saved &&
        (await (await env.CMS_AI_IMAGES.get(resultKey))?.text()) !== text
      )
        throw new SeoBatchTerminal();
    }
    if (Date.now() >= deadline) throw new SeoBatchTerminal();
    await finish("complete");
    return raw;
  } catch (error) {
    if (!(error instanceof SeoBatchPending))
      console.warn(
        JSON.stringify({
          event: "seo_batch_interrupted",
          stage,
          code: error instanceof SeoBatchTerminal ? "terminal" : "unavailable",
        }),
      );
    if (error instanceof SeoBatchTerminal) {
      await finish("unresolved");
      throw error;
    }
    // Read, network and storage interruptions can be retried using the saved IDs.
    throw new SeoBatchPending();
  }
}
