import type { AppEnv } from "./env.ts";
import type { CheckContext } from "./seo-checks.ts";
import { externalScope } from "./seo-external-sources.ts";
import { normalizeLf } from "./seo-content.ts";
import { sha256 } from "./seo-hash.ts";
import {
  parallelCandidates,
  parallelSearchEnvelope,
} from "./seo-parallel-search.ts";
import {
  selectionInput,
  selectionRequest,
  researchRequest,
} from "./seo-parallel-flow.ts";
import { parallelVisibleText } from "./seo-parallel-evidence.ts";
import {
  focusedInput,
  parsePlan,
  type ResearchPlan,
} from "./seo-research-plan.ts";
import { responseText } from "./seo-responses.ts";
import { loadSeoBatchPolicy, seoBatchPayload } from "./seo-batch-policy.ts";

function requireEvidence(condition: unknown): asserts condition {
  if (!condition) throw Error("seo_rejection_unverified");
}
type Check = {
  phase: "plan" | "discovery" | "research";
  status: string;
  call_id: string;
  input_sha256: string;
  result_sha256: string | null;
  model: string | null;
  request_sha256: string | null;
  paid: string | null;
  receipt: string | null;
  charged_hash: string | null;
  receipt_hash: string | null;
  model_phase: string | null;
  budget_run: string | null;
};
// Only a successful search can stand in for an unsent selection.
// An unavailable page, a missing model result or an invalid response cannot.
export async function verifyParallelRejection(
  env: AppEnv,
  context: CheckContext,
  source: string,
) {
  requireEvidence(
    context.contractVersion === 2 &&
      context.retrievalVersion === 2 &&
      context.siteId &&
      context.modelVersion === 5 &&
      context.batch &&
      (await sha256(normalizeLf(source))) === context.sourceSha256,
  );
  const scope = externalScope(context.siteId, {
    path: context.articleKey.slice(context.articleKey.indexOf(":") + 1),
    content: source,
  });
  const route = await loadSeoBatchPolicy(env, context.jobId);
  requireEvidence(route);
  const prefix = "seo-editorial/" + context.jobId + "/";
  async function read(path: string) {
    const object = await env.CMS_AI_IMAGES.get(path);
    requireEvidence(object);
    const raw = await object.text();
    return { value: JSON.parse(raw), hash: await sha256(raw), raw };
  }
  const rows = (
    await env.CMS_AI_DB.prepare(
      `SELECT c.*, m.model,m.phase AS model_phase,m.request_sha256,
       b.status AS paid,b.run_id AS budget_run,b.request_sha256 AS charged_hash,
       r.status AS receipt,r.request_sha256 AS receipt_hash
     FROM seo_all_checks c
     LEFT JOIN seo_budget_calls b ON b.id=c.call_id
     LEFT JOIN seo_v5_model_calls m ON m.call_id=c.call_id AND m.job_id=c.job_id
     LEFT JOIN seo_batch_receipts r ON r.call_id=c.call_id AND r.job_id=c.job_id
     WHERE c.job_id=? ORDER BY CASE c.phase WHEN 'plan' THEN 0 WHEN 'discovery' THEN 1 ELSE 2 END`,
    )
      .bind(context.jobId)
      .all<Check>()
  ).results;
  requireEvidence(
    rows.length >= 1 &&
      rows.length <= 3 &&
      !(await env.CMS_AI_DB.prepare(
        "SELECT 1 FROM seo_v5_research_proofs WHERE job_id=?",
      )
        .bind(context.jobId)
        .first()),
  );
  const calls = [];
  let plan: ResearchPlan | undefined;
  let selection: { selectedUrl: string; title: string } | undefined;
  for (const [i, row] of rows.entries()) {
    const { phase, call_id: callId } = row,
      last = i === rows.length - 1;
    requireEvidence(
      phase === ["plan", "discovery", "research"][i] &&
        row.status === (last ? "unresolved" : "complete") &&
        (!last || row.result_sha256 === null),
    );
    const responseKey = "seo-responses/" + callId + ".json";
    const manifest = await read(prefix + phase + "-call.json");
    requireEvidence(
      manifest.value.phase === phase &&
        manifest.value.callId === callId &&
        manifest.value.inputSha256 === row.input_sha256 &&
        manifest.value.responseKey === responseKey &&
        manifest.value.resultKey === prefix + phase + ".json" &&
        !(await env.CMS_AI_IMAGES.get("seo-proposals/" + callId + ".json")),
    );
    const searchOnly = phase === "discovery" && last && row.paid === null;
    if (last) {
      const failure = (await read(prefix + phase + "-failure.json")).value;
      requireEvidence(
        failure.phase === phase &&
          failure.callId === callId &&
          failure.responseKey === responseKey &&
          failure.code === "seo_research_insufficient" &&
          failure.responseStored === !searchOnly &&
          !(await env.CMS_AI_IMAGES.get(prefix + phase + ".json")),
      );
    }
    let responseSha256: string;
    let candidates: ReturnType<typeof selectionInput> = [];
    let searchHash: string | undefined;
    if (phase === "discovery") {
      requireEvidence(
        plan &&
          row.input_sha256 ===
            (await sha256(
              JSON.stringify({
                sourceSha256: context.sourceSha256,
                plan,
                scope,
                version: 5,
              }),
            )),
      );
      const search = await env.CMS_AI_DB.prepare(
        "SELECT request_sha256,response_sha256 FROM seo_v5_parallel_searches WHERE job_id=? AND call_id=?",
      )
        .bind(context.jobId, callId)
        .first<{ request_sha256: string; response_sha256: string }>();
      const request = await read(prefix + "parallel-request.json"),
        response = await read(prefix + "parallel-search.json");
      requireEvidence(
        search &&
          search.request_sha256 === request.hash &&
          search.response_sha256 === response.hash &&
          request.raw ===
            JSON.stringify(parallelSearchEnvelope(plan.queries, callId)) &&
          response.value?.result?.structuredContent?.session_id === callId,
      );
      searchHash = response.hash;
      candidates = selectionInput(
        parallelCandidates(
          response.value,
          source,
          scope,
          context.referencePolicy ?? 1,
        ),
      );
      requireEvidence(
        new Set(candidates.map((c) => c.url)).size === candidates.length,
      );
    }
    if (searchOnly) {
      requireEvidence(
        searchHash &&
          candidates.length === 0 &&
          !row.model &&
          !row.receipt &&
          !(await env.CMS_AI_IMAGES.get(responseKey)) &&
          !(await env.CMS_AI_IMAGES.get(
            "seo-batch-results/" + callId + ".json",
          )),
      );
      responseSha256 = searchHash;
    } else {
      requireEvidence(
        row.paid === "complete" &&
          row.budget_run === context.budgetRunId &&
          row.receipt === "complete" &&
          row.model_phase === phase &&
          row.model === route.model &&
          row.request_sha256 === row.charged_hash &&
          row.receipt_hash === row.charged_hash,
      );
      const raw = await read(responseKey);
      requireEvidence(
        (await read("seo-batch-results/" + callId + ".json")).hash ===
          raw.hash &&
          raw.value.status === "completed" &&
          Number.isSafeInteger(raw.value.usage?.input_tokens) &&
          Number.isSafeInteger(raw.value.usage?.output_tokens),
      );
      responseSha256 = raw.hash;
      const value = responseText(raw.value).value;
      if (phase === "plan") {
        if (last) {
          requireEvidence(
            Object.keys(value).sort().join() ===
              "anchors,claimId,conditions,queries,targetQuote,verdict" &&
              value.verdict === "insufficient" &&
              value.claimId === "" &&
              value.targetQuote === "" &&
              [value.conditions, value.anchors, value.queries].every(
                (x) => Array.isArray(x) && !x.length,
              ),
          );
        } else {
          plan = parsePlan(
            value,
            source,
            context.sourceSha256,
            2,
            context.recovery,
          );
          focusedInput(source, context.sourceSha256, plan);
          const saved = await read(prefix + "plan.json");
          requireEvidence(
            saved.hash === row.result_sha256 &&
              saved.raw === JSON.stringify(plan),
          );
        }
      } else if (phase === "discovery") {
        requireEvidence(
          plan &&
            candidates.length > 0 &&
            searchHash &&
            row.request_sha256 ===
              (await sha256(
                JSON.stringify(
                  seoBatchPayload(
                    route,
                    selectionRequest(plan, candidates),
                    phase,
                  ),
                ),
              )) &&
            Object.keys(value).sort().join() === "reason,selectedUrl,verdict" &&
            typeof value.reason === "string" &&
            value.reason.trim(),
        );
        if (last) {
          requireEvidence(
            value.verdict === "insufficient" && value.selectedUrl === "",
          );
        } else {
          const selected = candidates.find((c) => c.url === value.selectedUrl);
          requireEvidence(value.verdict === "selected" && selected);
          const saved = await read(prefix + "discovery.json");
          requireEvidence(
            saved.hash === row.result_sha256 &&
              saved.raw ===
                JSON.stringify({
                  version: 1,
                  callId,
                  searchSha256: searchHash,
                  selectedUrl: selected.url,
                  title: selected.title,
                  modelResponseId: raw.value.id,
                  modelResponseSha256: raw.hash,
                }),
          );
          selection = saved.value;
        }
      } else {
        requireEvidence(
          last &&
            plan &&
            selection &&
            row.input_sha256 ===
              (await sha256(
                JSON.stringify({
                  sourceSha256: context.sourceSha256,
                  plan,
                  selection,
                  version: 5,
                }),
              )) &&
            Object.keys(value).sort().join() ===
              "assessment,claimId,excerpt,title,url,verdict" &&
            value.verdict === "insufficient" &&
            value.assessment === "unverified" &&
            value.claimId === plan.claimId &&
            value.url === selection.selectedUrl &&
            value.title === selection.title &&
            typeof value.excerpt === "string",
        );
        const body = await env.CMS_AI_IMAGES.get(prefix + "parallel-body.bin");
        const retrieval = (await read(prefix + "batch-retrieval.json")).value;
        const chain = retrieval.recovery?.chains?.[0],
          visit = chain?.visits?.[0];
        requireEvidence(
          body &&
            retrieval.callId === callId &&
            Number.isSafeInteger(retrieval.retrievedAt) &&
            retrieval.retrievedAt > 0 &&
            retrieval.retrievedAt < context.deadline &&
            retrieval.retrievedAt <= Date.now() &&
            retrieval.recovery.chains.length === 1 &&
            chain.visits.length === 1 &&
            visit.status === 200 &&
            visit.url === selection.selectedUrl &&
            visit.bytes > 0 &&
            visit.bytes <= 262144,
        );
        const bytes = await body.arrayBuffer();
        requireEvidence(
          bytes.byteLength === visit.bytes &&
            Array.from(
              new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
              (b) => b.toString(16).padStart(2, "0"),
            ).join("") === visit.bodySha256,
        );
        const text = parallelVisibleText(new Uint8Array(bytes)).slice(0, 2000);
        requireEvidence(
          text &&
            row.request_sha256 ===
              (await sha256(
                JSON.stringify(
                  seoBatchPayload(
                    route,
                    researchRequest(
                      plan,
                      selection.selectedUrl,
                      selection.title,
                      text,
                    ),
                    phase,
                  ),
                ),
              )),
        );
      }
    }
    calls.push({
      phase,
      callId,
      responseSha256,
      manifestSha256: manifest.hash,
      status: "completed",
      verdict: last ? "insufficient" : "ready",
    });
  }
  return {
    version: 2,
    runId: context.runId,
    jobId: context.jobId,
    articleKey: context.articleKey,
    sourceSha256: context.sourceSha256,
    deadline: context.deadline,
    calls,
  };
}
