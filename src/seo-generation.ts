import { executeSeoBatch, SeoBatchPending } from "./seo-batch.ts";
import {
  loadSeoBatchPolicy,
  seoBatchPayload,
  putSeoBatchEvidence,
} from "./seo-batch-policy.ts";
import { loadSeoV5TextModel } from "./seo-model-policy.ts";
import { loadSeoMuseEffort } from "./seo-muse-effort.ts";
import { MUSE_MODEL } from "./meta.ts";
import { museUpperCost } from "./seo-muse.ts";
import { SEO_DEEPSEEK, deepseekUpperCost } from "./seo-deepseek.ts";
import { stageBudget, assertStageInput } from "./seo-stage-budget.ts";
import type { AppEnv } from "./env.ts";
import {
  runInference,
  parseInferenceResponse,
  validateSourceFiles,
  buildTextInferencePayload,
  type SourceFile,
} from "./inference.ts";
import type { Job } from "./models.ts";
import { ProviderFailure } from "./provider-failure.ts";
import { SITES, isSiteWritablePath, type SiteConfig } from "./sites.ts";
import {
  SeoBudget,
  sha256,
  upperCost,
  SEO_BUDGET,
  RATE_VALID_UNTIL,
} from "./seo-budget.ts";

const uuid =
  /^seo-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function generationReadiness(env: AppEnv) {
  return {
    protocol: "acecore-seo-generation-v1",
    enabled: String(env.SEO_GENERATION_ENABLED) === "true",
    dispatchEnabled: false,
    budget: { ...SEO_BUDGET, currency: "USD", monthTimezone: "Asia/Tokyo" },
    rateValidUntil: RATE_VALID_UNTIL,
  };
}
export async function generateSeo(
  env: AppEnv,
  input: unknown,
  modelProfile?: {
    jobId: string;
    version: 2 | 3 | 4 | 5;
    generationVersion?: 1 | 2;
    batch?: boolean;
  },
) {
  const modelVersion = modelProfile?.version;
  if (modelVersion === 3)
    return { status: "retired" as const, reason: "seo_haiku_retired" as const };
  if (String(env.SEO_GENERATION_ENABLED) !== "true")
    return { status: "disabled" as const };
  if (
    env.SEO_SEARCH_PROVIDER === "parallel-free" &&
    modelProfile?.version !== 5
  )
    return { status: "failed" as const, error: "seo_legacy_model_retired" };
  let reserved = false;
  let stage = "validation";
  let callId = "";
  const budget = new SeoBudget(env.CMS_AI_DB);
  try {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("invalid");
    const value = input as Record<string, unknown>;
    const keys = [
      "runId",
      "callId",
      "siteId",
      "articlePath",
      "allowedPaths",
      "instruction",
      "files",
    ];
    if (
      Object.keys(value).some(
        (k) =>
          !keys.includes(k) &&
          k !== "deadline" &&
          k !== "researchBudget" &&
          k !== "generationInputCap" &&
          k !== "budgetVersion",
      ) ||
      !keys.every((k) => k in value)
    )
      throw new Error("invalid");
    if (value.researchBudget !== undefined && value.researchBudget !== true)
      throw new Error("invalid");
    const version = value.budgetVersion === undefined ? 1 : value.budgetVersion;
    if (version !== 1 && version !== 2) throw new Error("seo_budget_version");
    const cap = value.generationInputCap;
    if (
      cap !== undefined &&
      (value.researchBudget !== true ||
        !Number.isSafeInteger(cap) ||
        (cap as number) <= 0 ||
        (cap as number) > stageBudget(version).pool)
    )
      throw new Error("invalid");
    const deadline = value.deadline;
    if (
      deadline !== undefined &&
      (!Number.isSafeInteger(deadline) ||
        (deadline as number) <= Date.now() ||
        (deadline as number) >
          Date.now() + (modelProfile?.batch ? 14 * 86_400_000 : 30 * 60_000))
    )
      throw new Error("deadline");
    const { runId, siteId, articlePath, instruction } = value;
    callId = typeof value.callId === "string" ? value.callId : "";
    const site = SITES.find((s) => s.id === siteId);
    if (
      !site ||
      typeof runId !== "string" ||
      !uuid.test(runId) ||
      !uuid.test(callId) ||
      typeof articlePath !== "string" ||
      !articlePath.endsWith(".md") ||
      !isSiteWritablePath(site, articlePath) ||
      typeof instruction !== "string" ||
      instruction.length < 1 ||
      instruction.length > 12_000
    )
      throw new Error("invalid");
    const files = validateSourceFiles(site, value.files);
    const paths = value.allowedPaths;
    if (
      !Array.isArray(paths) ||
      paths.length < 1 ||
      paths.length > 20 ||
      new Set(paths).size !== paths.length ||
      !files.some((f) => f.path === articlePath) ||
      !paths.every(
        (p) =>
          typeof p === "string" &&
          isSiteWritablePath(site, p) &&
          files.some((f) => f.path === p),
      )
    )
      throw new Error("invalid");
    const job = generationJob(
      site,
      articlePath,
      paths,
      instruction,
      runId,
      callId,
    );
    if (modelProfile?.batch) {
      if (modelVersion !== 5 || typeof deadline !== "number")
        throw Error("seo_batch_contract");
      const route = await loadSeoBatchPolicy(env, modelProfile.jobId);
      if (!route) throw Error("seo_batch_contract");
      const request = buildSeoGenerationRequest(
        site,
        articlePath,
        paths,
        instruction,
        files,
      );
      const payload = seoBatchPayload(route, request, "generation");
      if (cap === undefined) assertStageInput("generation", payload, version);
      else if (
        new TextEncoder().encode(JSON.stringify(payload)).length > Number(cap)
      )
        throw Error("seo_stage_input_budget");
      stage = "batch_generation";
      const raw = await executeSeoBatch(env, {
        runId,
        jobId: modelProfile.jobId,
        callId,
        phase: "generation",
        articleKey: site.id + ":" + articlePath,
        deadline,
        payload,
        budgetVersion: version,
      });
      // The transport validated a single completed message against the requested schema.
      const text = raw.output.find(
        (item: { type: string }) => item.type === "message",
      ).content[0].text;
      const result = parseInferenceResponse(site, { response: text });
      if (!result.changes.every((change) => paths.includes(change.path)))
        throw Error("unexpected_path");
      await putSeoBatchEvidence(
        env,
        "seo-provider-responses/" + callId + ".json",
        JSON.stringify(raw),
      );
      await putSeoBatchEvidence(
        env,
        "seo-proposals/" + callId + ".json",
        JSON.stringify(result),
      );
      return {
        status: "proposal_created" as const,
        result,
        dispatchExecuted: false,
      };
    }
    const profiledModel =
      modelProfile?.version === 5
        ? await loadSeoV5TextModel(env, modelProfile.jobId)
        : modelProfile?.version === 4
          ? MUSE_MODEL
          : SEO_DEEPSEEK;
    const result = await runInference(
      env,
      site,
      job,
      files,
      [],
      undefined,
      async (model, request) => {
        stage = "budget";
        if (value.researchBudget === true) {
          if (cap === undefined)
            assertStageInput("generation", request, version);
          else if (
            new TextEncoder().encode(JSON.stringify(request)).length >
            (cap as number)
          )
            throw new Error("seo_stage_input_budget");
        }
        await budget.reserve(
          runId,
          callId,
          site.id + ":" + articlePath,
          await sha256(JSON.stringify(request)),
          modelVersion === 4 || modelVersion === 5
            ? museUpperCost(request)
            : modelProfile
              ? deepseekUpperCost(request)
              : upperCost(model, request),
          Date.now(),
          deadline as number | undefined,
          version,
          modelProfile
            ? {
                jobId: modelProfile.jobId,
                phase: "generation",
                model,
                modelVersion: modelVersion!,
              }
            : undefined,
        );
        reserved = true;
        stage = "generation";
      },
      deadline as number | undefined,
      "seo",
      modelProfile
        ? {
            model: profiledModel,
            ...(modelVersion === 5
              ? {
                  reasoningEffort: await loadSeoMuseEffort(
                    env,
                    modelProfile.jobId,
                    "generation",
                  ),
                }
              : {}),
            ...(modelProfile.generationVersion === 2
              ? { maxCompletionTokens: 48000 as const }
              : {}),
            onResponse: async (raw: unknown) => {
              if (
                !(await env.CMS_AI_IMAGES.put(
                  "seo-provider-responses/" + callId + ".json",
                  JSON.stringify(raw),
                  { onlyIf: { etagDoesNotMatch: "*" } },
                ))
              )
                throw Error("seo_response_storage");
            },
          }
        : undefined,
    );
    stage = "result_validation";
    if (!result.changes.every((c) => paths.includes(c.path)))
      throw new Error("unexpected_path");
    // Saving before returning preserves a result when the RPC response is lost. No public read route.
    stage = "result_storage";
    const saved = await env.CMS_AI_IMAGES.put(
      "seo-proposals/" + callId + ".json",
      JSON.stringify(result),
      {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: "application/json" },
      },
    );
    if (!saved) throw new Error("result_conflict");
    stage = "completion";
    await budget.finish(callId, "complete");
    return {
      status: "proposal_created" as const,
      result,
      dispatchExecuted: false,
    };
  } catch (error) {
    if (error instanceof SeoBatchPending) throw error;
    const diagnostic = {
      stage,
      ...(error instanceof ProviderFailure
        ? {
            providerStatus: error.providerStatus,
            providerCode: error.providerCode,
            providerParam: error.providerParam,
          }
        : {}),
    };
    if (reserved) {
      try {
        await budget.finish(callId, "unresolved");
      } catch {
        /* Keep the reservation. */
      }
      try {
        await env.CMS_AI_IMAGES.put(
          "seo-outcomes/" + callId + ".json",
          JSON.stringify(diagnostic),
          { onlyIf: { etagDoesNotMatch: "*" } },
        );
      } catch {
        /* Reservation remains authoritative. */
      }
    }
    // Never return source, credentials, SQL/provider error text, or a raw upstream response.
    return {
      status: reserved ? ("unresolved" as const) : ("stopped" as const),
      ...diagnostic,
    };
  }
}

function generationJob(
  site: SiteConfig,
  articlePath: string,
  paths: string[],
  instruction: string,
  runId = "preflight",
  callId = "preflight",
): Job {
  return {
    attachments: [],
    assistantMessage: null,
    branchName: "",
    changedPaths: [],
    clarification: null,
    conversationId: runId,
    createdAt: new Date().toISOString(),
    errorMessage: null,
    id: callId,
    instruction:
      "SEOの改訂案のみを作成する。提供資料を根拠とし、未確認の事実を追加しない。URL・公開日・著者・画像・既存事実を維持する。変更は次の許可pathだけ: " +
      JSON.stringify(paths) +
      "\n" +
      instruction,
    prUrl: null,
    // The production Chat Completions endpoint rejected max (400 unsupported_value).
    // Pin high for SEO; do not retry or silently switch effort after an API call.
    reasoningEffort: "high",
    requestedBy: "seo-service",
    requestedRole: "editor",
    siteId: site.id,
    status: "running",
    summary: null,
    turnNumber: 1,
    updatedAt: new Date().toISOString(),
  };
}
export function buildSeoGenerationRequest(
  site: SiteConfig,
  articlePath: string,
  paths: string[],
  instruction: string,
  files: SourceFile[],
  generationVersion = 1,
) {
  const request = buildTextInferencePayload(
    site,
    generationJob(site, articlePath, paths, instruction),
    files,
  );
  return generationVersion === 2
    ? { ...request, max_completion_tokens: 48000 }
    : request;
}
