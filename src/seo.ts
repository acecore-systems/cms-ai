import { selectSeoEditorialModel } from "./seo-model-policy.ts";
import { reviewContinuationProof } from "./seo-review-continuation.ts";
import { reconsiderationProof } from "./seo-reconsideration.ts";
import { seoRepositoryReader } from "./github.ts";
import { seoSite } from "./sites.ts";
import { editorialEligibility } from "./seo-eligibility.ts";
import { WorkerEntrypoint } from "cloudflare:workers";
import type { AppEnv } from "./env.ts";
import { seoConnectionContract } from "./seo-contract.ts";
import { generationReadiness } from "./seo-generation.ts";
import {
  startEditorial,
  resumeEditorialAttempt,
  seoBatchCapability,
  startReviewContinuation,
  fallbackReport,
  editorialStatus,
  editorialReport,
} from "./seo-editorial.ts";

// Only an explicitly configured Service Binding can call this named entrypoint.
// No HTTP route, Access bypass, token export, inference, D1 write or GitHub dispatch.
export class SeoConnection extends WorkerEntrypoint<AppEnv> {
  async fetch() {
    return new Response(null, { status: 404 });
  }

  async readiness() {
    return seoConnectionContract();
  }
}

// Separate capability: opt-in binding, no HTTP route or CMS user-role reuse.
export class SeoGeneration extends WorkerEntrypoint<AppEnv> {
  async fetch() {
    return new Response(null, { status: 404 });
  }
  async readiness() {
    return { ...generationReadiness(this.env), enabled: false };
  }
  async propose(input: unknown) {
    // Unprofiled legacy RPC defaulted to Luna; no new paid call is authorized.
    void input;
    return {
      status: "retired" as const,
      reason: "seo_legacy_model_retired" as const,
    };
  }
}

// Explicit capability, separate from the read-only connection and proposal RPCs.
export class SeoEditorial extends WorkerEntrypoint<AppEnv> {
  async reviewContinuationProof(input: unknown) {
    return reviewContinuationProof(this.env, input);
  }
  async startReviewContinuation(input: unknown) {
    if (this.env.SEO_SEARCH_PROVIDER !== "parallel-free")
      return {
        status: "retired" as const,
        reason: "seo_legacy_model_retired" as const,
      };
    return startReviewContinuation(this.env, input);
  }
  async reconsideration(input: unknown) {
    return reconsiderationProof(this.env, input);
  }
  async eligibility(input: unknown) {
    const v = input as { site?: string; deadline?: number };
    const spec = v && typeof v.site === "string" ? seoSite(v.site) : null;
    if (!spec) throw new Error("seo_eligibility_unknown");
    if (this.env.SEO_SEARCH_PROVIDER !== "parallel-free")
      throw new Error("seo_model_not_allowed");
    selectSeoEditorialModel();
    return editorialEligibility(
      input,
      seoRepositoryReader(this.env, spec.site, v.deadline!),
      5,
    );
  }
  async fetch() {
    return new Response(null, { status: 404 });
  }
  async start(input: unknown) {
    if (this.env.SEO_SEARCH_PROVIDER !== "parallel-free")
      return {
        status: "retired" as const,
        reason: "seo_legacy_model_retired" as const,
      };
    return startEditorial(this.env, input);
  }
  async startAttempt(input: {
    version: 1;
    rootRunId: string;
    ordinal: number;
    previousReceiptSha256: string | null;
    runId: string;
    deadline: number;
    candidates: unknown[];
    executionMode?: "provider_batch";
  }) {
    if (this.env.SEO_SEARCH_PROVIDER !== "parallel-free")
      return {
        status: "retired" as const,
        reason: "seo_legacy_model_retired" as const,
      };
    const {
      version,
      rootRunId,
      ordinal,
      previousReceiptSha256,
      runId,
      deadline,
      candidates,
      executionMode,
    } = input;
    return startEditorial(
      this.env,
      {
        runId,
        deadline,
        candidates,
        ...(executionMode !== undefined ? { executionMode } : {}),
      },
      { version, rootRunId, ordinal, previousReceiptSha256 },
    );
  }
  async batchCapability() {
    return seoBatchCapability(this.env);
  }
  async resumeAttempt(input: { runId: string }) {
    return resumeEditorialAttempt(this.env, input);
  }
  async trialReport(input: { runId: string }) {
    return fallbackReport(this.env, input);
  }
  async report(input: unknown) {
    return editorialReport(this.env, input);
  }
  async status(input: unknown) {
    return editorialStatus(this.env, input);
  }
}
