import selection from "../config/ai-models.generated.json";
import { musePayload } from "../src/seo-muse.ts";
import { verifyParallelResearch } from "../src/seo-parallel-flow.ts";
import { expandSharedText } from "../src/seo-input-text.ts";
import { SeoRunner } from "../seo-runner/index.mjs";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { SeoBudget } from "../src/seo-budget.ts";
import { deepseekPayload, SEO_DEEPSEEK } from "../src/seo-deepseek.ts";
import { buildTextInferencePayload } from "../src/inference.ts";
import { prepareEditorialTransport } from "../src/seo-metadata-preservation.ts";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/env.ts";
import { SITES, seoSite, SEO_LOCALES } from "../src/sites.ts";
import {
  startEditorial,
  editorialStatus,
  editorialReport,
  handleSeoRunnerRequest,
  jobRow,
  runRow,
  checkContext,
} from "../src/seo-editorial.ts";
import { buildEditorialInstruction } from "../src/seo-editorial-instruction.ts";
import { sha256 } from "../src/seo-hash.ts";
import { assertEditorialFiles, sourceIdentity } from "../src/seo-content.ts";
import { format } from "prettier";
import { articleBody, portalFormat } from "./fixtures/seo-format.ts";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  workflow: vi.fn(),
  identity: null as unknown,
  infer: vi.fn(),
}));
vi.mock("../src/github.ts", () => ({
  dispatchSeoEditorialJob: mocks.dispatch,
  seoWorkflowCompleted: mocks.workflow,
}));
vi.mock("../src/oidc.ts", () => ({
  authenticateRunner: async () => mocks.identity,
}));
vi.mock("../src/inference.ts", async (original) => ({
  ...(await original()),
  runInference: (...args: unknown[]) => mocks.infer(...args),
}));
let now = Date.parse("2026-10-20T00:00:00Z");
const runId = "editorial-00000000-0000-4000-8000-000000000001";
const baseSha = "a".repeat(40);
const sourcePath = "src/content/stories/example.md";
const candidate = {
  site: "portal",
  url: "https://asv.acecore.net/en/stories/example/",
  reason: "既存本文の改善",
};
let sql: DatabaseSync,
  env: AppEnv,
  objects: Map<string, string>,
  files: { path: string; content: string }[],
  clock: ReturnType<typeof vi.spyOn>;
let deepseekProfile = false;
let legacyReview = false;
let japaneseOnly = false;
let legacyMetadata = false;
let claim: ReturnType<typeof vi.fn>, complete: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  now = Date.parse("2026-10-20T00:00:00Z");
  vi.clearAllMocks();
  deepseekProfile = false;
  legacyReview = false;
  japaneseOnly = false;
  legacyMetadata = false;
  clock = vi.spyOn(Date, "now").mockReturnValue(now);
  sql = new DatabaseSync(":memory:");
  for (const migration of [
    "0004_seo_budget.sql",
    "0005_seo_editorial.sql",
    "0006_seo_research.sql",
    "0007_seo_research_plan.sql",
    "0008_seo_rejection.sql",
    "0009_seo_review_rejection.sql",
    "0010_seo_discovery.sql",
    "0011_seo_month_budget.sql",
    "0012_seo_run_budget.sql",
    "0013_seo_discovery_policy.sql",
    "0014_seo_generation_syntax.sql",
    "0015_seo_october_budget.sql",
    "0016_seo_external_sources.sql",
    "0017_seo_research_context.sql",
    "0018_seo_allocation_cardinality.sql",
    "0019_seo_variable_review.sql",
    "0020_seo_reference_policy.sql",
    "0021_seo_url_instructions.sql",
    "0022_seo_research_recovery.sql",
    "0023_seo_discovery_instructions.sql",
    "0024_seo_code_preservation.sql",
    "0025_seo_review_output.sql",
    "0026_seo_metadata_preservation.sql",
    "0027_seo_october_budget_extension.sql",
    "0029_seo_october_budget_1114.sql",
    "0030_seo_october_budget_1189.sql",
    "0028_seo_code_token_repair.sql",
    "0031_seo_fallback.sql",
    "0032_seo_text_models.sql",
    "0033_seo_plan_contracts.sql",
    "0034_seo_generation_contracts.sql",
    "0035_seo_october_budget_1210.sql",
    "0036_seo_source_recovery.sql",
    "0037_seo_october_budget_1248.sql",
    "0038_seo_japanese_editorial.sql",
    "0039_seo_october_budget_1360.sql",
    "0040_seo_october_budget_1460.sql",
    "0041_seo_research_focus.sql",
    "0042_seo_retrieval_fallback.sql",
    "0043_seo_review_continuation.sql",
    "0044_seo_review_continuation_retry.sql",
    "0045_seo_review_scope.sql",
    "0046_seo_haiku_models.sql",
    "0047_seo_muse_models.sql",
    "0048_seo_parallel_models.sql",
    "0049_seo_muse_effort.sql",
    "0051_seo_v5_registry_routes.sql",
    "0052_seo_v6_runs.sql",
    "0053_seo_batch_receipts.sql",
    "0054_seo_ember_11.sql",
    "0056_seo_meta_background.sql",
    "0057_seo_parallel_empty.sql",
  ])
    sql.exec(
      readFileSync(
        new URL("../migrations/" + migration, import.meta.url),
        "utf8",
      ),
    );
  const prepare = (query: string) => {
    const bound = (args: unknown[] = []) => ({
      query,
      args,
      bind: (...values: unknown[]) => bound(values),
      run: async () => ({
        meta: {
          changes: Number(sql.prepare(query).run(...(args as [])).changes),
        },
      }),
      first: async () => sql.prepare(query).get(...(args as [])) || null,
      all: async () => ({ results: sql.prepare(query).all(...(args as [])) }),
    });
    return bound();
  };
  objects = new Map();
  claim = vi.fn(async () => ({ status: "claimed" }));
  complete = vi.fn(async () => ({ status: "recorded" }));
  env = {
    SEO_EDITORIAL_ENABLED: "true",
    SEO_GENERATION_ENABLED: "true",
    SEO_AI_MODEL: "gpt-6-luna",
    SEO_SEARCH_PROVIDER: "luna-legacy",
    CMS_AI_DB: {
      prepare,
      batch: async (statements: { query: string; args: unknown[] }[]) => {
        if (!japaneseOnly)
          statements = statements.filter(
            (item) =>
              !item.query.startsWith(
                "INSERT INTO seo_editorial_scope_contracts",
              ),
          );
        sql.exec("BEGIN");
        try {
          if (legacyReview)
            for (const item of statements) {
              if (item.query.startsWith("INSERT INTO seo_editorial_jobs"))
                item.args[item.args.length - 11] = 0;
            }
          if (legacyMetadata)
            for (const item of statements) {
              if (item.query.startsWith("INSERT INTO seo_editorial_jobs"))
                item.args[item.args.length - 4] = 1;
            }
          const values = statements.map((item) => ({
            meta: {
              changes: Number(
                sql.prepare(item.query).run(...(item.args as [])).changes,
              ),
            },
          }));
          sql.exec("COMMIT");
          return values;
        } catch (error) {
          sql.exec("ROLLBACK");
          throw error;
        }
      },
    },
    SEO_COORDINATOR: { claim, complete },
    CMS_AI_IMAGES: {
      put: async (
        key: string,
        value: string | Uint8Array,
        options?: { onlyIf?: unknown },
      ) => {
        if (options?.onlyIf && objects.has(key)) return null;
        objects.set(
          key,
          typeof value === "string" ? value : new TextDecoder().decode(value),
        );
        return {};
      },
      get: async (key: string) =>
        objects.has(key)
          ? {
              json: async () => JSON.parse(objects.get(key)!),
              text: async () => objects.get(key)!,
              arrayBuffer: async () =>
                new TextEncoder().encode(objects.get(key)!).buffer,
            }
          : null,
    },
  } as unknown as AppEnv;
  mocks.dispatch.mockResolvedValue(undefined);
  mocks.identity = {
    site: seoSite("portal")!.site,
    repository: seoSite("portal")!.site.repository,
    runId: "100",
    workflowSha: baseSha,
  };
  const source =
    "---\ntitle: Original ja\ndescription: Original description\ndate: 2026-08-08T10:00:00+09:00\nauthor: Gui\nimage: /uploads/story.webp\nlastUpdated: 2026-10-09T15:00:00+09:00\n---\n\nOriginal body with [reference](https://example.org/guide).\n";
  files = [
    { path: sourcePath, content: source },
    ...(await Promise.all(
      SEO_LOCALES.map(async (locale) => ({
        path: "src/content/stories/" + locale + "/example.md",
        content: source
          .replace("title: Original ja", "title: Original " + locale)
          .replace(
            "description: Original description",
            "translationOf: example\nsourceHash: sha256:" +
              (await sha256(source)) +
              "\ndescription: Original description",
          ),
      })),
    )),
  ];
  mocks.infer.mockImplementation(
    async (
      _env,
      _site,
      job,
      context,
      _history,
      _feedback,
      beforeRequest,
      deadline,
      _purpose,
      seoProvider,
    ) => {
      expect(deadline).toBe(now + 20 * 60_000);
      const path = JSON.parse(
        /変更は次の許可pathだけ: (\[[^\n]*\])/.exec(job.instruction)![1],
      )[0];
      const museModel = ["muse-ember-1.0", "muse-ember-1.1"].includes(
        seoProvider?.model,
      );
      await beforeRequest(
        museModel ? seoProvider.model : "gpt-6-luna",
        museModel
          ? musePayload(
              {
                ...buildTextInferencePayload(_site, job, context),
                ...(seoProvider?.maxCompletionTokens
                  ? { max_completion_tokens: seoProvider.maxCompletionTokens }
                  : {}),
              },
              false,
              seoProvider?.reasoningEffort,
              seoProvider.model,
            )
          : {
              max_completion_tokens: 12000,
              service_tier: "default",
              messages: [{ role: "user", content: "bounded" }],
            },
      );
      return {
        changes: [
          {
            path,
            content: context
              .find((f: { path: string }) => f.path === path)
              .content.replaceAll("Original", "Revised"),
            reason: "copy",
          },
        ],
        summary: "改訂案",
        clarification: null,
      };
    },
  );
});
afterEach(() => {
  sql.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const start = (candidates: unknown[] = [candidate]) =>
  startEditorial(env, { runId, deadline: now + 20 * 60_000, candidates });
const row = () =>
  sql.prepare("SELECT * FROM seo_editorial_runs WHERE run_id=?").get(runId)!;
async function request(jobId: string, operation = "", body?: unknown) {
  const response = await handleSeoRunnerRequest(
    new Request(
      "https://cms-ai.acecore.net/seo-runner/jobs/" +
        jobId +
        (operation ? "/" + operation : ""),
      {
        method: operation ? "POST" : "GET",
        ...(body === undefined
          ? {}
          : {
              body: JSON.stringify(body),
              headers: { "Content-Type": "application/json" },
            }),
      },
    ),
    env,
  );
  return response.json() as Promise<Record<string, any>>;
}
async function inspecting() {
  const result = await start();
  const jobId = result.jobId!;
  expect(
    sql
      .prepare(
        "SELECT discovery_instructions FROM seo_editorial_jobs WHERE id=?",
      )
      .get(jobId)!.discovery_instructions,
  ).toBe(2);
  await request(jobId);
  return jobId;
}
async function claimed() {
  const jobId = await inspecting();
  expect(
    (
      await request(jobId, "claim", {
        baseSha,
        files,
        ...(deepseekProfile ? { generationOutput: 2 } : {}),
        ...(japaneseOnly ? { editorialScope: 2 } : {}),
      })
    ).status,
  ).toBe("claimed");
  return jobId;
}

it("recovers v6 admission after the run commits and schedules an unrecorded poll immediately", async () => {
  japaneseOnly = true;
  env.SEO_RESEARCH_ENABLED = "true";
  env.SEO_SEARCH_PROVIDER = "parallel-free";
  env.SEO_AI_MODEL = "registry";
  env.META_API_KEY_STORE = { get: async () => "fixture-ember-key" };
  const deadline = now + 14 * 86_400_000;
  const underlying = env.CMS_AI_DB.batch.bind(env.CMS_AI_DB);
  // Stop after run admission commits but before the first job can be assigned.
  const interrupted = vi
    .spyOn(env.CMS_AI_DB, "batch")
    .mockImplementationOnce(underlying)
    .mockRejectedValueOnce(new Error("fixture: worker stopped"));
  await expect(
    startEditorial(
      env,
      {
        runId,
        deadline,
        candidates: [candidate],
        executionMode: "provider_batch",
      },
      { version: 1, rootRunId: runId, ordinal: 1, previousReceiptSha256: null },
    ),
  ).resolves.toEqual({ status: "unresolved" });
  interrupted.mockRestore();
  expect(await runRow(env, runId)).toMatchObject({
    status: "pending",
    job_id: null,
  });
  expect(mocks.dispatch).not.toHaveBeenCalled();

  const restored = await Promise.all([
    editorialStatus(env, { runId }),
    editorialStatus(env, { runId }),
  ]);
  const jobId = (await runRow(env, runId))!.job_id!;
  expect(restored).toEqual([
    {
      status: "pending",
      batch: true,
      jobId,
      githubRunId: null,
      nextPollAfter: 0,
    },
    {
      status: "pending",
      batch: true,
      jobId,
      githubRunId: null,
      nextPollAfter: 0,
    },
  ]);
  expect(mocks.dispatch).toHaveBeenCalledTimes(1);
  await editorialStatus(env, { runId });
  expect(mocks.dispatch).toHaveBeenCalledTimes(1);
});

it.each(["ember", "legacy"])(
  "resumes all five %s stages and creates one Japanese Draft",
  runWeeklyProvider,
  30_000,
);
it.each(["empty", "outside", "selection", "body", "plan"])(
  "advances on confirmed %s insufficiency without generating or publishing",
  async (kind) => runWeeklyProvider("ember", kind),
  30_000,
);
const unsafe = [
  "tampered",
  "missing-plan",
  "missing-request",
  "wrong-session",
  "unrecorded-search",
  "unexpected-batch",
  "unexpected-response",
  "warning",
  "duplicate",
  "wrong-selection",
  "fetch-failure",
  "bad-research",
  "missing-budget",
  "wrong-hash",
  "existing-branch",
];
it.each(unsafe)(
  "does not advance on %s even when generation has not started",
  async (kind) => runWeeklyProvider("ember", kind),
  30_000,
);
async function runWeeklyProvider(provider: string, kind = "success") {
  now = Date.parse("2026-11-02T00:00:00Z");
  clock.mockImplementation(() => now);
  japaneseOnly = true;
  env.SEO_RESEARCH_ENABLED = "true";
  env.SEO_SEARCH_PROVIDER = "parallel-free";
  env.SEO_AI_MODEL = "registry";
  env.OPENAI_API_KEY_STORE = { get: async () => "fixture-batch-key" };
  env.META_API_KEY_STORE = { get: async () => "fixture-meta" };
  // Emulate admission by the previous worker, which omitted the new nullable pins.
  const prepare = env.CMS_AI_DB.prepare.bind(env.CMS_AI_DB);
  if (provider === "legacy") {
    env.CMS_AI_DB.prepare = (query: string) =>
      prepare(
        query.replace(
          ",'gpt-6.2-sol','medium',?,?",
          ",'gpt-6.2-sol','medium',NULLIF(?, 'muse-ember-1.1'),NULLIF(?, 'max')",
        ),
      );
  }
  const weekly = "weekly-2026-11-02";
  const spec = seoSite("wiki")!;
  const repository = spec.site.repository;
  const target = {
    site: "wiki",
    url: "https://asv-wiki.acecore.net/article/example/",
    reason: "既存本文の改善",
  };
  const path = "poc/astro-sveltia/src/content/wiki/example.md";
  const original = files[0].content;
  const reference = "https://geysermc.org/wiki/geyser/";
  const excerpt = "Primary source supporting the original article statement.";
  const deadline = now + 14 * 86_400_000;
  const newJob = await startEditorial(
    env,
    {
      runId: weekly,
      deadline,
      candidates: [target],
      executionMode: "provider_batch",
    },
    { version: 1, rootRunId: weekly, ordinal: 1, previousReceiptSha256: null },
  );
  expect(newJob.status).toBe("started");
  const jobId = newJob.jobId!;
  const rejected = vi.fn(async () => ({ status: "recorded" }));
  (env.SEO_COORDINATOR as any).rejectResearch = rejected;
  const publishHead = "b".repeat(40);
  const branch = "codex/seo-" + jobId;
  const prUrl = "https://github.com/" + repository + "/pull/999";
  const calls = new Map<string, any>();
  const uploads = new Map<string, any>();
  const batches = new Map<string, any>();
  const requestedPhases: string[] = [];
  let parallelSearches = 0;
  let refusedForgedReceipt = false;
  let sourceReads = 0;
  let responseLost = false;
  let listReads = 0;
  let pushes = 0;
  let drafts = 0;
  type Target = string | Request;
  const fetcher = vi.fn(async (url: Target, options?: RequestInit) => {
    if (url instanceof Request) {
      const request = url;
      expect(request.url).toBe("https://api.meta.ai/v1/responses");
      expect(request.redirect).toBe("manual");
      const body = (await request.json()) as Record<string, any>;
      expect(body).toMatchObject({
        model: "muse-ember-1.1",
        reasoning: { effort: "max" },
        store: true,
        background: true,
      });
      expect(body.tools).toBeUndefined();
      const id = "resp_" + calls.size;
      calls.set(id, { body, polls: 0 });
      requestedPhases.push(body.text.format.name);
      return Response.json({ id, status: "queued", background: true });
    }
    if (url.startsWith("https://api.meta.ai/v1/responses/")) {
      const id = url.split("/").at(-1)!;
      const line = calls.get(id)!;
      const { model, metadata } = line.body;
      if (!line.polls++)
        return Response.json({ id, metadata, model, status: "in_progress" });
      return Response.json({ ...output(line), id, model, metadata });
    }
    if (url === "https://api.openai.com/v1/files") {
      const data = options?.body as FormData;
      const line = JSON.parse(await (data.get("file") as Blob).text());
      expect(data.get("purpose")).toBe("batch");
      expect(line).toMatchObject({
        method: "POST",
        url: "/v1/responses",
        body: {
          model: "gpt-6.2-sol",
          reasoning: { effort: "medium" },
          store: false,
        },
      });
      expect(line.body.tools).toBeUndefined();
      const id = "file-input" + (uploads.size + 1);
      uploads.set(id, line);
      return Response.json({ id, purpose: "batch" });
    }
    if (
      url === "https://api.openai.com/v1/batches" &&
      options?.method === "POST"
    ) {
      const request = JSON.parse(String(options.body));
      const input = uploads.get(request.input_file_id);
      expect(input.custom_id).toBe(request.metadata.seo_call);
      expect(request).toMatchObject({
        completion_window: "24h",
        endpoint: "/v1/responses",
      });
      const id = "batch_" + (batches.size + 1);
      const result = { ...request, id };
      batches.set(id, { result, input, polls: 0 });
      requestedPhases.push(input.body.text.format.name);
      if (!responseLost) {
        responseLost = true;
        throw new Error("simulated lost create response");
      }
      return Response.json(result);
    }
    if (url.startsWith("https://api.openai.com/v1/batches?")) {
      listReads++;
      return Response.json({
        data: [...batches.values()].map((batch) => batch.result),
        has_more: false,
      });
    }
    if (url.startsWith("https://api.openai.com/v1/batches/")) {
      const id = url.split("/").at(-1)!;
      const batch = batches.get(id)!;
      return Response.json(
        batch.polls++ === 0
          ? { ...batch.result, status: "in_progress" }
          : {
              ...batch.result,
              status: "completed",
              output_file_id: "file-output" + id.slice(6),
              request_counts: { total: 1, completed: 1, failed: 0 },
            },
      );
    }
    if (
      /^https:\/\/api\.openai\.com\/v1\/files\/file-output\d+\/content$/u.test(
        url,
      )
    ) {
      const id = "batch_" + /file-output(\d+)/u.exec(url)![1];
      const { input: line } = batches.get(id)!;
      return new Response(
        JSON.stringify({
          custom_id: line.custom_id,
          response: { status_code: 200, body: output(line) },
        }) + "\n",
      );
    }
    function output(line: any) {
      const phase = line.body.text.format.name;
      const input =
        phase === "seo_generation" ? null : JSON.parse(line.body.input);
      const value =
        kind === "plan" && phase === "seo_plan"
          ? {
              verdict: "insufficient",
              claimId: "",
              targetQuote: "",
              conditions: [],
              anchors: [],
              queries: [],
            }
          : ["selection", "wrong-selection"].includes(kind) &&
              phase === "seo_discovery"
            ? {
                verdict: "insufficient",
                selectedUrl: kind === "wrong-selection" ? reference : "",
                reason: "No primary source",
              }
            : ["body", "bad-research"].includes(kind) &&
                phase === "seo_research"
              ? {
                  verdict: "insufficient",
                  assessment: "unverified",
                  claimId:
                    kind === "bad-research" ? "wrong" : input.plan.claimId,
                  url: reference,
                  title: "Guide",
                  excerpt: "",
                }
              : phase === "seo_plan"
                ? {
                    verdict: "ready",
                    claimId: input.claims[0].id,
                    targetQuote: input.claims[0].contextParts.find(
                      (part: any) => part.selectable,
                    ).quote,
                    conditions: [
                      input.claims[0].contextParts.find(
                        (part: any) => part.selectable,
                      ).quote,
                    ],
                    anchors: ["Original"],
                    queries: ["Original article guide"],
                  }
                : phase === "seo_discovery"
                  ? {
                      verdict: "selected",
                      selectedUrl: reference,
                      reason: "Official documentation",
                    }
                  : phase === "seo_research"
                    ? {
                        verdict: "verified",
                        assessment: "supports",
                        claimId: input.plan.claimId,
                        url: reference,
                        title: "Guide",
                        excerpt,
                      }
                    : phase === "seo_generation"
                      ? {
                          changes: [
                            {
                              path,
                              content:
                                original
                                  .replace(
                                    /^(date|author|image|lastUpdated):.*\n/gm,
                                    "",
                                  )
                                  .replaceAll("Original", "Revised") +
                                "\n[Reference](" +
                                reference +
                                ")\n",
                              reason: "copy",
                            },
                          ],
                          clarification: "",
                          summary: "改訂案",
                        }
                      : {
                          verdict: "pass",
                          files: input.files.map((file: any) => ({
                            path: file.path,
                            meaningPreserved: true,
                            naturalLanguage: true,
                            referencesSupported: true,
                            issues: [],
                            ...(input.reviewScope === 2
                              ? { baselineIssues: [] }
                              : {}),
                          })),
                        };
      return {
        id: "resp_fixture",
        model: "gpt-6.2-sol",
        status: "completed",
        usage: { input_tokens: 1000, output_tokens: 200 },
        output: [
          {
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: JSON.stringify(value) }],
          },
        ],
      };
    }
    if (url === "https://search.parallel.ai/mcp") {
      const request = JSON.parse(String(options?.body));
      if (request.method === "initialize")
        return Response.json(
          { jsonrpc: "2.0", id: 1, result: {} },
          { headers: { "mcp-session-id": "test-session" } },
        );
      if (request.method === "notifications/initialized")
        return new Response(null, { status: 202 });
      parallelSearches++;
      return Response.json({
        jsonrpc: "2.0",
        id: 2,
        result: {
          structuredContent: {
            search_id: "search_fixture",
            session_id: request.params.arguments.session_id,
            warnings: kind === "warning" ? ["partial"] : null,
            results:
              kind === "duplicate"
                ? Array(2).fill({
                    url: reference,
                    title: "Guide",
                    excerpts: [],
                  })
                : [
                      "empty",
                      "tampered",
                      "missing-plan",
                      "missing-request",
                      "wrong-session",
                      "unrecorded-search",
                      "unexpected-batch",
                      "unexpected-response",
                      "warning",
                      "missing-budget",
                      "wrong-hash",
                      "existing-branch",
                    ].includes(kind)
                  ? []
                  : [
                      {
                        url:
                          kind === "outside"
                            ? "https://unlisted.example/docs/"
                            : reference,
                        title: "Guide",
                        excerpts: ["Original article guide"],
                      },
                    ],
          },
        },
      });
    }
    if (url === reference) {
      sourceReads++;
      if (kind === "fetch-failure") return new Response(null, { status: 503 });
      return new Response("<html><main><p>" + excerpt + "</p></main></html>", {
        headers: { "content-type": "text/html" },
      });
    }
    throw Error("unexpected endpoint: " + url);
  });
  vi.stubGlobal("fetch", fetcher);
  const cache = join(process.cwd(), "node_modules", ".cache");
  await mkdir(cache, { recursive: true });
  const workspace = await mkdtemp(join(cache, "seo-batch-runner-"));
  try {
    await mkdir(join(workspace, path, ".."), { recursive: true });
    const guides = ["AGENTS.md", "README.md", "poc/astro-sveltia/README.md"];
    for (const guide of guides)
      await writeFile(join(workspace, guide), "# Fixture guide");
    const phases: string[] = [];
    let result;
    for (let attempt = 1; attempt <= 24; attempt++) {
      // The workflow identity/claim snapshot stays fixed while unrelated site changes land.
      const publicationBase = attempt === 1 ? baseSha : "c".repeat(40);
      mocks.identity = {
        site: spec.site,
        repository,
        workflowSha: baseSha,
        runId: "100",
        runAttempt: attempt,
      };
      await writeFile(join(workspace, path), original);
      const runner = new SeoRunner({
        workspace,
        now: () => now,
        env: {
          SEO_RUN_ID: weekly,
          SEO_JOB_ID: jobId,
          GITHUB_REPOSITORY: repository,
          GITHUB_SHA: baseSha,
          GITHUB_TOKEN: "fixture",
          ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.example.test/",
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture",
        },
        execute: async (command: string, args: string[]) => {
          if (command === "git" && args[0] === "push") pushes++;
          if (
            kind === "existing-branch" &&
            args[0] === "ls-remote" &&
            objects.has("seo-editorial/" + jobId + "/rejection-offer.json")
          )
            return { stdout: "exists" };
          return {
            stdout:
              command !== "git"
                ? ""
                : args[0] === "rev-parse"
                  ? args[1] === "HEAD" && runner.stage === "push"
                    ? publishHead
                    : publicationBase
                  : args[0] === "ls-files" && args[1] === "-z"
                    ? [path, ...guides].join("\0") + "\0"
                    : args[0] === "diff" &&
                        args[1] === "--name-only" &&
                        args[3] !== baseSha
                      ? path + "\0"
                      : "",
          };
        },
        fetch: async (url: string | URL, opts: RequestInit) => {
          if (new URL(url).hostname === "token.example.test")
            return Response.json({ value: "fixture" });
          if (new URL(url).pathname.endsWith("/research-reject")) {
            const pre = "seo-editorial/" + jobId + "/";
            if (kind === "missing-request")
              objects.delete(pre + "parallel-request.json");
            if (kind === "unrecorded-search")
              sql
                .prepare("DELETE FROM seo_v5_parallel_searches WHERE job_id=?")
                .run(jobId);
            if (kind === "wrong-session") {
              const key = pre + "parallel-search.json";
              const response = JSON.parse(objects.get(key)!);
              response.result.structuredContent.session_id = "wrong";
              const raw = JSON.stringify(response);
              objects.set(key, raw);
              sql
                .prepare(
                  "UPDATE seo_v5_parallel_searches SET response_sha256=? WHERE job_id=?",
                )
                .run(await sha256(raw), jobId);
            }
            if (kind === "unexpected-batch")
              objects.set(
                "seo-batch-results/" +
                  JSON.parse(objects.get(pre + "discovery-call.json")!).callId +
                  ".json",
                "{}",
              );
            if (kind === "tampered")
              objects.set(
                pre + "parallel-search.json",
                objects.get(pre + "parallel-search.json") + " ",
              );
            if (kind === "missing-plan") objects.delete(pre + "plan.json");
            if (kind === "unexpected-response")
              objects.set(
                "seo-responses/" +
                  JSON.parse(objects.get(pre + "discovery-call.json")!).callId +
                  ".json",
                "{}",
              );
            if (kind === "missing-budget")
              objects.delete(
                "seo-batch-results/" +
                  JSON.parse(objects.get(pre + "plan-call.json")!).callId +
                  ".json",
              );
            if (kind === "wrong-hash") {
              const offer = JSON.parse(
                objects.get(pre + "rejection-offer.json")!,
              );
              offer.calls[1].responseSha256 = "0".repeat(64);
              const testReceipt = JSON.stringify({
                ...offer,
                reason: "confirmed_insufficient",
                baseSha,
                githubRunId: "100",
              });
              expect(() =>
                sql
                  .prepare(
                    "INSERT INTO seo_research_rejections VALUES(?,?,?,?,?)",
                  )
                  .run(jobId, weekly, "a".repeat(64), testReceipt, now),
              ).toThrow("seo_rejection_state");
              refusedForgedReceipt = true;
              objects.set(pre + "rejection-offer.json", testReceipt);
            }
          }
          return handleSeoRunnerRequest(new Request(url, opts), env);
        },
      });
      vi.spyOn(runner, "github").mockImplementation(async (_path, method) => {
        if (method !== "POST") return [];
        drafts++;
        expect(await readFile(join(workspace, path), "utf8")).toContain(
          reference,
        );
        return {
          draft: true,
          state: "open",
          number: 999,
          html_url: prUrl,
          base: {
            sha: publicationBase,
            ref: "main",
            repo: { full_name: repository },
          },
          head: {
            sha: publishHead,
            ref: branch,
            repo: { full_name: repository },
          },
        };
      });
      result = await runner.executeJob();
      if (result.status !== "pending") break;
      phases.push(result.phase);
      now = Math.max(
        result.nextPollAfter,
        now + (attempt === 1 ? 86_400_000 : 60_000),
      );
    }
    const failure = [...objects.entries()].filter(([key]) =>
      key.endsWith("/failure.json"),
    );
    if (unsafe.includes(kind)) {
      if (kind === "wrong-hash") expect(refusedForgedReceipt).toBe(true);
      expect(result, JSON.stringify(failure)).toMatchObject({
        status: "unresolved",
      });
      expect(rejected).not.toHaveBeenCalled();
      expect(
        sql.prepare("SELECT count(*) n FROM seo_research_rejections").get()?.n,
      ).toBe(0);
      expect(requestedPhases).not.toContain("seo_generation");
      expect([parallelSearches, pushes, drafts]).toEqual([1, 0, 0]);
      return;
    }
    if (kind !== "success") {
      expect(result, JSON.stringify(failure)).toMatchObject({
        status: "research_rejected",
      });
      expect(rejected).toHaveBeenCalledTimes(1);
      const receipt = JSON.parse(
        String(
          sql.prepare("SELECT receipt_json FROM seo_research_rejections").get()
            ?.receipt_json,
        ),
      );
      expect(receipt.calls.at(-1).verdict).toBe("insufficient");
      const expected = kind === "body" ? 3 : kind === "selection" ? 2 : 1;
      expect(requestedPhases).toEqual(
        ["seo_plan", "seo_discovery", "seo_research"].slice(0, expected),
      );
      expect(
        sql.prepare("SELECT count(*) n FROM seo_budget_calls").get()?.n,
      ).toBe(expected);
      expect(parallelSearches).toBe(kind === "plan" ? 0 : 1);
      if (kind === "empty" || kind === "outside") {
        expect(receipt.calls[1].responseSha256).toBe(
          sql
            .prepare("SELECT response_sha256 FROM seo_v5_parallel_searches")
            .get()?.response_sha256,
        );
      }
      expect(sourceReads).toBe(kind === "body" ? 1 : 0);
      expect([pushes, drafts]).toEqual([0, 0]);
      expect((await editorialStatus(env, { runId: weekly })).status).toBe(
        "research_rejected",
      );
      return;
    }
    expect(
      result,
      JSON.stringify({
        failure,
        phases,
        requestedPhases,
        fetches: fetcher.mock.calls.map(([url]) =>
          typeof url === "string" ? url : url.url,
        ),
        checks: sql
          .prepare("SELECT phase,status FROM seo_editorial_checks")
          .all(),
        receipts: sql.prepare("SELECT status FROM seo_batch_receipts").all(),
      }),
    ).toEqual({
      status: "draft_pr",
      prUrl,
    });
    expect(phases).toEqual(
      expect.arrayContaining([
        "plan",
        "discovery",
        "research",
        "generation",
        "review",
      ]),
    );
    expect(requestedPhases).toEqual([
      "seo_plan",
      "seo_discovery",
      "seo_research",
      "seo_generation",
      "seo_review",
    ]);
    expect(listReads).toBe(provider === "legacy" ? 1 : 0);
    expect(calls.size).toBe(provider === "legacy" ? 0 : 5);
    expect(uploads.size).toBe(provider === "legacy" ? 5 : 0);
    expect(batches.size).toBe(uploads.size);
    expect(parallelSearches).toBe(1);
    expect(sourceReads).toBe(1);
    expect(pushes).toBe(1);
    expect(drafts).toBe(1);
    expect(mocks.infer).not.toHaveBeenCalled();
    expect((await editorialStatus(env, { runId: weekly })).status).toBe(
      "draft_pr",
    );
    expect(
      sql
        .prepare(
          "SELECT status,count(*) AS n FROM seo_batch_receipts GROUP BY status",
        )
        .all(),
    ).toEqual([{ status: "complete", n: 5 }]);
  } finally {
    if (!workspace.startsWith(join(cache, "seo-batch-runner-")))
      throw Error("fixture cleanup boundary");
    await rm(workspace, { recursive: true, force: true });
  }
}

describe("SEO durable editorial boundary", () => {
  it.each(["valid", "foreign", "abbreviated"])(
    "version2 pt transport %s preserves the raw proposal and original locale code",
    async (variant) => {
      for (const file of files)
        file.content +=
          "\n\n```ts\nconst message = " +
          JSON.stringify(file.path.includes("/pt/") ? "Português" : "日本語") +
          ";\n```\n";
      const jobId = await claimed();
      expect(
        sql
          .prepare(
            "SELECT code_preservation FROM seo_editorial_jobs WHERE id=?",
          )
          .get(jobId)!.code_preservation,
      ).toBe(2);
      let japanese = "";
      for (let step = 0; step <= 4; step++) {
        if (step === 4 && variant !== "valid") {
          const infer = mocks.infer.getMockImplementation()!;
          mocks.infer.mockImplementationOnce(async (...args) => {
            const result = await infer(...args);
            result.changes[0].content = result.changes[0].content.replace(
              "CMS_SEO_CODE_V1_F1_B0",
              variant === "foreign"
                ? "CMS_SEO_CODE_V1_F0_B0"
                : "CMS_SEO_CODE_V1_B0",
            );
            return result;
          });
        }
        const result = await request(jobId, "propose", {
          step,
          ...(step === 1 ? { japanese } : {}),
        });
        if (step === 4 && variant === "foreign") {
          expect(result.status).toBe("unresolved");
          expect(
            JSON.parse(objects.get("seo-editorial/" + jobId + "/failure.json")!)
              .code,
          ).toBe("seo_code_transport");
          expect(objects.has("seo-editorial/" + jobId + "/step-4.json")).toBe(
            false,
          );
        } else {
          expect(result.status).toBe("proposal_created");
          expect(result.file.content).not.toContain("CMS_SEO_CODE_V1_");
          if (step === 0) japanese = result.file.content;
          if (step === 4)
            expect(result.file.content).toContain(
              'const message = "Português";',
            );
        }
      }
      expect(mocks.infer).toHaveBeenCalledTimes(5);
      expect(
        sql
          .prepare(
            "SELECT COUNT(*) n FROM seo_budget_calls WHERE status='complete'",
          )
          .get()!.n,
      ).toBe(5);
      const raw = [...objects.entries()]
        .filter(([key]) => key.startsWith("seo-proposals/"))
        .at(-1)![1];
      expect(raw).toContain("CMS_SEO_CODE_V1_");
      if (variant === "abbreviated")
        expect(raw).toContain("CMS_SEO_CODE_V1_B0");
    },
  );

  it.each([
    "valid",
    "ja-valid",
    "ja-pass",
    "ja-lost-callback",
    "ja-missing-manifest",
    "ja-budget-unknown",
    "ja-source-changed",
    "ja-publication",
    "ja-bad-offer",
    "ja-pr-exists",
    "ja-malformed-review",
    "ja-receipt-store-failure",
    "ja-late",
    "wiki-pass",
    "muse-wiki-pass",
    "parallel-wiki-pass",
    "parallel-registry-wiki-pass",
    "wiki-valid",
    "wiki-lost-callback",
    "wiki-missing-manifest",
    "wiki-budget-unknown",
    "wiki-source-changed",
    "legacy-valid",
    "missing-manifest",
    "budget-unknown",
    "source-changed",
    "publication",
    "lost-callback",
    "late",
    "bad-offer",
    "pr-exists",
    "malformed-review",
    "receipt-store-failure",
  ])("review rejection receipt: %s", async (variant) => {
    if (variant.startsWith("ja-")) {
      japaneseOnly = true;
      variant = variant.slice(3);
      files = files.slice(0, 1);
    }
    if (japaneseOnly && variant === "pass") variant = "wiki-pass";
    const parallel =
      variant === "parallel-wiki-pass" ||
      variant === "parallel-registry-wiki-pass";
    const registry = variant === "parallel-registry-wiki-pass";
    const muse = variant === "muse-wiki-pass" || parallel;
    if (muse) {
      variant = "wiki-pass";
      deepseekProfile = true;
      env.SEO_AI_MODEL = "muse-ember-1.0";
      if (parallel) {
        env.SEO_SEARCH_PROVIDER = "parallel-free";
        env.SEO_AI_MODEL = registry ? "registry" : "old-worker-variable";
      }
      env.META_API_KEY_STORE = { get: async () => "fixture" };
      now = Date.parse("2026-11-03T01:00:00Z");
      clock.mockReturnValue(now);
    }
    const wiki = !japaneseOnly && variant.startsWith("wiki-");
    if (variant === "legacy-valid") {
      legacyReview = true;
      variant = "valid";
    }
    if (wiki && variant !== "wiki-pass") variant = variant.slice(5);
    env.SEO_RESEARCH_ENABLED = "true";
    env.OPENAI_API_KEY_STORE = { get: async () => "fixture-secret" };
    if (wiki) {
      files = [
        {
          path: "poc/astro-sveltia/src/content/wiki/example.md",
          content: files[0].content,
        },
      ];
      mocks.identity = {
        site: seoSite("wiki")!.site,
        repository: seoSite("wiki")!.site.repository,
        runId: "100",
        workflowSha: baseSha,
      };
    }
    const reference = parallel
      ? "https://geysermc.org/wiki/geyser/"
      : "https://docs.example.org/new-guide";
    const infer = mocks.infer.getMockImplementation()!;
    mocks.infer.mockImplementation(async (...args) => {
      const result = await infer(...args);
      result.changes[0].content += "\n[Reference](" + reference + ")\n";
      return result;
    });
    const fetchMock = vi.fn(async (_url, options) => {
      if (parallel && _url === "https://search.parallel.ai/mcp") {
        const request = JSON.parse(options.body);
        if (request.method === "initialize")
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }),
            {
              headers: {
                "content-type": "application/json",
                "mcp-session-id": "test-session",
              },
            },
          );
        if (request.method === "notifications/initialized")
          return new Response(null, { status: 202 });
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            result: {
              structuredContent: {
                search_id: "search_fixture",
                session_id: request.params.arguments.session_id,
                warnings: null,
                results: [
                  {
                    url: reference,
                    title: "Guide",
                    excerpts: ["Original article guide"],
                  },
                ],
              },
            },
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      if (parallel && _url === reference)
        return new Response(
          "<html><main><p>Primary source supporting the original article statement.</p></main></html>",
          { headers: { "content-type": "text/html" } },
        );
      const payload = JSON.parse(options.body);
      const meta = ["muse-ember-1.0", "muse-ember-1.1"].includes(payload.model);
      const input = JSON.parse(
        meta ? payload.messages[1].content : payload.input,
      );
      if (parallel && meta) {
        expect(payload.reasoning_effort).toBe(
          input.candidates
            ? "low"
            : input.text || input.claims
              ? "medium"
              : "max",
        );
      }
      if (payload.tools)
        expect(payload.tools[0].search_context_size).toBe(
          input.discovery ? "high" : "low",
        );
      const research = !!payload.tools;
      const value =
        parallel && input.candidates
          ? {
              verdict: "selected",
              selectedUrl: reference,
              reason: "Official documentation",
            }
          : parallel && input.text
            ? {
                verdict: "verified",
                assessment: "supports",
                claimId: input.plan.claimId,
                url: reference,
                title: "Guide",
                excerpt:
                  "Primary source supporting the original article statement.",
              }
            : input.claims
              ? {
                  verdict: "ready",
                  claimId: input.claims[0].id,
                  targetQuote: input.claims[0].contextParts.find(
                    (p: any) => p.selectable,
                  ).quote,
                  conditions: [
                    input.claims[0].contextParts.find((p: any) => p.selectable)
                      .quote,
                  ],
                  anchors: ["Original"],
                  queries: ["Original article guide"],
                }
              : research
                ? {
                    verdict: "verified",
                    sources: [
                      {
                        url: reference,
                        title: "Guide",
                        claimId: "claim-1",
                        excerpt:
                          "Primary source supporting the original article statement.",
                        assessment: "supports",
                      },
                    ],
                  }
                : {
                    verdict: variant === "wiki-pass" ? "pass" : "fail",
                    files: input.files.map((f: any) => ({
                      path: f.path,
                      meaningPreserved: true,
                      naturalLanguage: true,
                      referencesSupported: true,
                      ...(input.reviewScope === 2
                        ? { baselineIssues: [] }
                        : {}),
                      issues:
                        variant === "wiki-pass"
                          ? []
                          : input.reviewScope === 2
                            ? [scopeBlocker(input, f.path)]
                            : ["原文の条件が脱落"],
                    })),
                  };
      if (meta)
        return new Response(
          JSON.stringify({
            id: "chatcmpl-fixture",
            model: payload.model,
            usage: { prompt_tokens: 1000, completion_tokens: 200 },
            choices: [
              {
                finish_reason: "stop",
                message: { content: JSON.stringify(value) },
              },
            ],
          }),
        );
      return new Response(
        JSON.stringify({
          id: "resp_fixture",
          status: "completed",
          usage: { input_tokens: 1000, output_tokens: 200 },
          output: [
            ...(research
              ? [
                  {
                    type: "web_search_call",
                    status: "completed",
                    action: input.discovery
                      ? { type: "open_page", url: reference }
                      : {
                          type: "search",
                          queries: input.plan.queries,
                          sources: [{ type: "url", url: reference }],
                        },
                  },
                ]
              : []),
            {
              type: "message",
              status: "completed",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text:
                    research && !input.discovery
                      ? JSON.stringify({
                          verdict: "selected",
                          selectedUrl: reference,
                          fallbackUrl: null,
                          reason: "Synthetic relevant primary source candidate",
                        })
                      : research
                        ? "Verified claim [1].\n```json\n" +
                          JSON.stringify(
                            input.discovery?.retrievalUrls
                              ? {
                                  ...value,
                                  retrieval: [
                                    {
                                      url: input.discovery.retrievalUrls[0],
                                      outcome:
                                        value.verdict === "verified"
                                          ? "retrieved"
                                          : "unavailable",
                                    },
                                  ],
                                }
                              : value,
                          ) +
                          "\n```"
                        : JSON.stringify(
                            input.discovery?.retrievalUrls
                              ? {
                                  ...value,
                                  retrieval: [
                                    {
                                      url: input.discovery.retrievalUrls[0],
                                      outcome:
                                        value.verdict === "verified"
                                          ? "retrieved"
                                          : "unavailable",
                                    },
                                  ],
                                }
                              : value,
                          ),
                  annotations: research
                    ? [
                        {
                          type: "url_citation",
                          url: reference,
                          start_index: 15,
                          end_index: 18,
                        },
                      ]
                    : [],
                },
              ],
            },
          ],
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const rejectReview = vi.fn(async () => ({ status: "recorded" }));
    (env.SEO_COORDINATOR as any).rejectReview = rejectReview;
    if (variant === "lost-callback")
      rejectReview.mockResolvedValueOnce({ status: "denied" });
    let jobId: string;
    if (wiki) {
      const started = await start([
        {
          site: "wiki",
          url: "https://asv-wiki.acecore.net/article/example/",
          reason: candidate.reason,
        },
      ]);
      jobId = started.jobId!;
      await request(jobId);
      expect(
        (
          await request(jobId, "claim", {
            baseSha,
            files,
            ...(deepseekProfile ? { generationOutput: 2 } : {}),
            ...(japaneseOnly ? { editorialScope: 2 } : {}),
          })
        ).status,
      ).toBe("claimed");
    } else jobId = await claimed();
    const editorialModel = selection.features["seo.editorial"];
    const originalModel = editorialModel.api_model_id;
    if (parallel) {
      const saved = sql
        .prepare(
          "SELECT r.policy_revision,r.provider_model,m.text_model AS job_contract FROM seo_v5_registry_routes r JOIN seo_editorial_jobs j ON j.run_id=r.run_id JOIN seo_v5_job_models m ON m.job_id=j.id WHERE j.id=?",
        )
        .get(jobId);
      expect(saved).toEqual({
        policy_revision: selection.policy_revision,
        provider_model: originalModel,
        job_contract: "muse-ember-1.0",
      });
      expect(() =>
        sql
          .prepare(
            "UPDATE seo_v5_registry_routes SET policy_revision='2026-11-26.1'",
          )
          .run(),
      ).toThrow(/seo_v5_registry_route_immutable/);
      expect(() =>
        sql.prepare("DELETE FROM seo_v5_registry_routes").run(),
      ).toThrow(/seo_v5_registry_route_immutable/);
      editorialModel.api_model_id = "fixture-unsupported-after-admission";
    }
    const researchResult = await (async () => {
      try {
        return await request(jobId, "research", {});
      } finally {
        editorialModel.api_model_id = originalModel;
      }
    })();
    expect(
      researchResult.status,
      JSON.stringify(
        [...objects.entries()].filter(
          ([k]) => k.includes(jobId) && k.includes("failure"),
        ),
      ),
    ).toBe("researched");
    if (parallel) {
      const job = (await jobRow(env, jobId))!;
      expect(job.effort_policy).toBe(1);
      const run = (await runRow(env, job.run_id))!;
      const context = checkContext(job, run);
      const proofKeys = [
        "parallel-request.json",
        "parallel-search.json",
        "parallel-body.bin",
        "parallel-proof.json",
      ].map((name) => `seo-editorial/${jobId}/${name}`);
      for (const proofKey of proofKeys) {
        const saved = objects.get(proofKey)!;
        objects.set(proofKey, saved + "tamper");
        await expect(
          verifyParallelResearch(env, context, researchResult.evidence),
        ).rejects.toThrow();
        objects.set(proofKey, saved);
      }
      await expect(
        verifyParallelResearch(env, context, researchResult.evidence),
      ).resolves.toBeUndefined();
    }
    const finalFiles = [];
    let japanese = "";
    for (let step = 0; step < files.length; step++) {
      const result = await request(jobId, "propose", {
        step,
        ...(step === 1 ? { japanese } : {}),
      });
      if (parallel)
        expect(mocks.infer.mock.calls.at(-1)?.[9]?.reasoningEffort).toBe("max");
      expect(
        result.status,
        "step=" +
          step +
          " diagnostic=" +
          objects.get("seo-editorial/" + jobId + "/failure.json"),
      ).toBe("proposal_created");
      const file = {
        path: result.file.path,
        content: await format(result.file.content, portalFormat),
      };
      finalFiles.push(file);
      if (step === 0) japanese = file.content;
    }
    if (variant === "wiki-pass") {
      const reviewed = await request(jobId, "review", { files: finalFiles });
      expect(reviewed.status).toBe("reviewed");
      expect(mocks.infer).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(parallel ? 8 : 4);
      expect(
        sql.prepare("SELECT count(*) n FROM seo_budget_calls").get()!.n,
      ).toBe(5);
      const preflight = JSON.parse(
        objects.get("seo-editorial/" + jobId + "/eligibility-preflight.json")!,
      );
      if (muse) {
        const modelCalls = sql
          .prepare(
            `SELECT phase,model FROM ${parallel ? "seo_v5_model_calls" : "seo_muse_model_calls"} ORDER BY phase`,
          )
          .all();
        expect(modelCalls).toHaveLength(5);
        expect(
          modelCalls
            .filter(
              (c) => c.model === (parallel ? originalModel : "muse-ember-1.0"),
            )
            .map((c) => c.phase),
        ).toEqual(
          parallel
            ? ["discovery", "generation", "plan", "research", "review"]
            : ["generation", "plan", "review"],
        );
        expect(
          modelCalls
            .filter((c) => c.model === "gpt-6-luna")
            .map((c) => c.phase),
        ).toEqual(parallel ? [] : ["discovery", "research"]);
      }
      expect(preflight.allocationVersion).toBe(2);
      expect(preflight.generationAllocation).toHaveLength(1);
      expect(preflight.generationAllocation[0].maxBytes).toBe(58333);
      return;
    }
    if (variant === "missing-manifest")
      objects.delete("seo-editorial/" + jobId + "/step-0-call.json");
    if (variant === "budget-unknown")
      sql.exec(
        "UPDATE seo_budget_calls SET status='unresolved' WHERE id=(SELECT call_id FROM seo_editorial_checks WHERE phase='plan')",
      );
    if (variant === "source-changed")
      objects.set(
        "seo-editorial/" + jobId + "/source.json",
        JSON.stringify([]),
      );
    if (variant === "publication")
      sql.exec("UPDATE seo_editorial_jobs SET publication_started=1");
    if (variant === "malformed-review") {
      const normal = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (...args) => {
        const r = await normal(...args);
        const v = await r.json();
        v.output[0].content[0].text = JSON.stringify({
          verdict: "fail",
          files: [],
        });
        return Response.json(v);
      });
    }
    const review = await request(jobId, "review", { files: finalFiles });
    if (
      [
        "missing-manifest",
        "budget-unknown",
        "source-changed",
        "publication",
        "malformed-review",
      ].includes(variant)
    ) {
      expect(review.status).toBe("unresolved");
      expect(rejectReview).not.toHaveBeenCalled();
      return;
    }
    expect(review.status).toBe("review_failed");
    if (variant === "late") {
      clock.mockReturnValue(now + 31 * 60000);
      expect(Date.now()).toBeGreaterThan(now + 30 * 60000);
    }
    if (variant === "receipt-store-failure") {
      const normal = env.CMS_AI_IMAGES.put.bind(env.CMS_AI_IMAGES);
      env.CMS_AI_IMAGES.put = vi.fn(async (k: any, ...args: any[]) =>
        k.endsWith("/review-rejection.json") ? null : normal(k, ...args),
      ) as any;
    }
    const body = {
      baseSha,
      offerSha256:
        variant === "bad-offer" ? "e".repeat(64) : review.offerSha256,
      refs: [],
      pullRequests: variant === "pr-exists" ? [1] : [],
    };
    const result = await request(jobId, "review-reject", body);
    const safe = ["valid", "lost-callback"].includes(variant);
    expect(result.status).toBe(
      variant === "valid" ? "review_rejected" : "unresolved",
    );
    expect(
      sql
        .prepare(
          "SELECT count(*) n FROM (SELECT * FROM seo_all_review_rejections UNION ALL SELECT * FROM seo_japanese_review_rejections)",
        )
        .get()!.n,
    ).toBe(safe ? 1 : 0);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(mocks.infer).toHaveBeenCalledTimes(wiki || japaneseOnly ? 1 : 9);
    if (safe) {
      const storedReceipt = JSON.parse(
        objects.get("seo-editorial/" + jobId + "/review-rejection.json")!,
      );
      expect(storedReceipt.version).toBe(
        japaneseOnly ? 4 : legacyReview ? 2 : 3,
      );
      if (japaneseOnly) {
        expect(storedReceipt.calls).toHaveLength(5);
        expect(storedReceipt.files).toHaveLength(1);
        expect(storedReceipt).not.toHaveProperty("editorialScope");
      }
      if (japaneseOnly) {
        for (const statement of [
          "UPDATE seo_japanese_review_rejections SET receipt_json='{}'",
          "DELETE FROM seo_japanese_review_rejections",
          "UPDATE seo_editorial_runs SET status='pending'",
          "UPDATE seo_editorial_jobs SET publication_started=1",
          "UPDATE seo_discovery_checks SET status='complete'",
          "DELETE FROM seo_editorial_checks",
          "DELETE FROM seo_editorial_scope_contracts",
          "INSERT OR REPLACE INTO seo_japanese_review_rejections SELECT * FROM seo_japanese_review_rejections",
        ])
          expect(() => sql.exec(statement)).toThrow();
      }
      const budget = sql
        .prepare("SELECT * FROM seo_budget_calls ORDER BY id")
        .all();
      if (variant === "lost-callback") clock.mockReturnValue(now + 31 * 60000);
      expect(await editorialStatus(env, { runId })).toMatchObject({
        status: "review_rejected",
      });
      expect(await editorialReport(env, { runId })).toMatchObject({
        status: "review_rejected",
        phase: "review",
        reason: "confirmed_review_rejection",
        prUrl: null,
      });
      expect((await request(jobId, "review-reject", body)).status).toBe(
        "review_rejected",
      );
      expect(
        (
          await request(jobId, "publish", {
            filesSha256: await sha256(JSON.stringify(finalFiles)),
          })
        ).status,
      ).toBe("unresolved");
      expect(
        sql.prepare("SELECT * FROM seo_budget_calls ORDER BY id").all(),
      ).toEqual(budget);
      expect(
        sql
          .prepare(
            "SELECT next_step,publication_started FROM seo_editorial_jobs",
          )
          .get(),
      ).toEqual({
        next_step: wiki || japaneseOnly ? 1 : 9,
        publication_started: 0,
      });
      for (const query of [
        "DELETE FROM seo_all_review_rejections",
        "UPDATE seo_editorial_jobs SET next_step=0",
        "UPDATE seo_budget_calls SET status='reserved'",
      ])
        expect(() => sql.exec(query)).toThrow();
      expect(complete).not.toHaveBeenCalled();
    }
  });
  it("integrates fresh search, nine accepted files, final-byte AI review and publish under one durable budget/deadline", async () => {
    env.SEO_RESEARCH_ENABLED = "true";
    env.OPENAI_API_KEY_STORE = { get: async () => "fixture-secret" };
    const reference = "https://docs.example.org/new-guide";
    const infer = mocks.infer.getMockImplementation()!;
    mocks.infer.mockImplementation(async (...args) => {
      const result = await infer(...args);
      result.changes[0].content += "\n[Reference](" + reference + ")\n";
      return result;
    });
    const fetchMock = vi.fn(async (_url, options) => {
      const payload = JSON.parse(options.body);
      const input = JSON.parse(payload.input);
      const research = !!payload.tools;
      const value = input.claims
        ? {
            verdict: "ready",
            claimId: input.claims[0].id,
            targetQuote: input.claims[0].contextParts.find(
              (p: any) => p.selectable,
            ).quote,
            conditions: [
              input.claims[0].contextParts.find((p: any) => p.selectable).quote,
            ],
            anchors: ["Original"],
            queries: ["Original article guide"],
          }
        : research
          ? {
              verdict: "verified",
              sources: [
                {
                  url: reference,
                  title: "Guide",
                  claimId: "claim-1",
                  excerpt:
                    "Primary source supporting the original article statement.",
                  assessment: "supports",
                },
              ],
            }
          : {
              verdict: "pass",
              files: input.files.map((f: any) => ({
                path: f.path,
                meaningPreserved: true,
                naturalLanguage: true,
                referencesSupported: true,
                ...(input.reviewScope === 2 ? { baselineIssues: [] } : {}),
                issues: [],
              })),
            };
      return new Response(
        JSON.stringify({
          id: "resp_fixture",
          status: "completed",
          usage: { input_tokens: 1000, output_tokens: 200 },
          output: [
            ...(research
              ? [
                  {
                    type: "web_search_call",
                    status: "completed",
                    action: input.discovery
                      ? { type: "open_page", url: reference }
                      : {
                          type: "search",
                          queries: input.plan.queries,
                          sources: [{ type: "url", url: reference }],
                        },
                  },
                ]
              : []),
            {
              type: "message",
              status: "completed",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text:
                    research && !input.discovery
                      ? JSON.stringify({
                          verdict: "selected",
                          selectedUrl: reference,
                          fallbackUrl: null,
                          reason: "Synthetic relevant primary source candidate",
                        })
                      : research
                        ? "Verified claim [1].\n```json\n" +
                          JSON.stringify(
                            input.discovery?.retrievalUrls
                              ? {
                                  ...value,
                                  retrieval: [
                                    {
                                      url: input.discovery.retrievalUrls[0],
                                      outcome:
                                        value.verdict === "verified"
                                          ? "retrieved"
                                          : "unavailable",
                                    },
                                  ],
                                }
                              : value,
                          ) +
                          "\n```"
                        : JSON.stringify(
                            input.discovery?.retrievalUrls
                              ? {
                                  ...value,
                                  retrieval: [
                                    {
                                      url: input.discovery.retrievalUrls[0],
                                      outcome:
                                        value.verdict === "verified"
                                          ? "retrieved"
                                          : "unavailable",
                                    },
                                  ],
                                }
                              : value,
                          ),
                  annotations: research
                    ? [
                        {
                          type: "url_citation",
                          url: reference,
                          start_index: 15,
                          end_index: 18,
                        },
                      ]
                    : [],
                },
              ],
            },
          ],
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const jobId = await claimed();
    expect((await request(jobId, "research", {})).status).toBe("researched");
    const finalFiles = [];
    let japanese = "";
    for (let step = 0; step < 9; step++) {
      const result = await request(jobId, "propose", {
        step,
        ...(step === 1 ? { japanese } : {}),
      });
      expect(
        result.status,
        "step=" +
          step +
          " diagnostic=" +
          objects.get("seo-editorial/" + jobId + "/failure.json"),
      ).toBe("proposal_created");
      const file = {
        path: result.file.path,
        content: await format(result.file.content, portalFormat),
      };
      finalFiles.push(file);
      if (step === 0) japanese = file.content;
    }
    const review = await request(jobId, "review", { files: finalFiles });
    expect(review.status).toBe("reviewed");
    expect(review.receipt.filesSha256).toBe(
      await sha256(JSON.stringify(finalFiles)),
    );
    expect(
      (
        await request(jobId, "publish", {
          filesSha256: review.receipt.filesSha256,
        })
      ).status,
    ).toBe("publishing");
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(mocks.infer).toHaveBeenCalledTimes(9);
    expect(sql.prepare("SELECT count(*) n FROM seo_budget_runs").get()?.n).toBe(
      1,
    );
    expect(
      sql
        .prepare(
          "SELECT count(*) n FROM seo_budget_calls WHERE status='complete'",
        )
        .get()?.n,
    ).toBe(13);
    expect(
      Number(
        sql
          .prepare("SELECT sum(reserved_micros) cost FROM seo_budget_calls")
          .get()?.cost,
      ),
    ).toBeLessThan(1000000);
    expect(
      sql.prepare("SELECT deadline FROM seo_budget_runs").get()?.deadline,
    ).toBe(now + 20 * 60_000);
  });
  it.each([
    "success",
    "unrelated",
    "review-fail",
    "ja-success",
    "ja-review-fail",
    "ja-tamper-format",
    "ja-tamper-generation",
    "ja-tamper-review",
    "ja-tamper-publish",
    "tamper-generation",
    "tamper-review",
    "tamper-publish",
    "tamper-rejection",
  ])(
    "runs recovered evidence through real CMS and runner: %s",
    async (variant) => {
      if (variant.startsWith("ja-")) {
        japaneseOnly = true;
        variant = variant.slice(3);
      }
      env.SEO_RESEARCH_ENABLED = "true";
      env.OPENAI_API_KEY_STORE = { get: async () => "fixture-secret" };
      const reference = "https://geysermc.org/wiki/geyser/setup/";
      const old = reference + "self/proxy-servers/";
      const fallback = reference + "provider/proxy-servers/";
      const excerpt =
        "No other program can use the Geyser port, over either protocol. This includes programs that use UDP, such as voice chat mods or Query, and programs that use TCP, such as another server, a web map, or a website.";
      files = files.map((f) => ({
        ...f,
        content:
          f.content.replace(
            "Original body with",
            "Geyser port cannot be shared with UDP voice chat or Query. Original body with",
          ) +
          "\n[Existing setup](" +
          reference +
          ")\n",
      }));
      env.SEO_COORDINATOR!.rejectResearch = async () =>
        ({ status: "recorded" }) as any;
      env.SEO_COORDINATOR!.rejectReview = async () =>
        ({ status: "recorded" }) as any;
      const infer = mocks.infer.getMockImplementation()!;
      mocks.infer.mockImplementation(async (...args) => {
        const result = await infer(...args);
        result.changes[0].content += "\n[Reference](" + reference + ")\n";
        return result;
      });
      const fetchMock = vi.fn(async (_url, options) => {
        if (String(_url).startsWith("https://geysermc.org/")) {
          expect(options.redirect).toBe("manual");
          if (String(_url) === reference)
            return new Response(
              variant === "unrelated" ? "Unrelated navigation page" : excerpt,
              { headers: { "content-type": "text/html" } },
            );
          if (
            [
              old,
              fallback,
              reference + "self/",
              reference + "provider/",
            ].includes(String(_url))
          )
            return new Response(null, { status: 404 });
          throw new Error("unexpected public HTTP");
        }
        expect(_url).toBe("https://api.openai.com/v1/responses");
        const payload = JSON.parse(options.body);
        const input = JSON.parse(payload.input);
        if (input.discovery)
          expect(input.discovery.retrievalUrls).toEqual([reference]);
        const research = !!payload.tools;
        const value = input.claims
          ? {
              verdict: "ready",
              claimId: input.claims[0].id,
              targetQuote: input.claims[0].contextParts.find(
                (p: any) => p.selectable,
              ).quote,
              conditions: [
                input.claims[0].contextParts.find((p: any) => p.selectable)
                  .quote,
              ],
              anchors: ["Geyser"],
              queries: ["Geyser port official documentation"],
            }
          : research
            ? {
                verdict: variant === "unrelated" ? "insufficient" : "verified",
                sources:
                  variant === "unrelated"
                    ? []
                    : [
                        {
                          url: reference,
                          title: "Guide",
                          claimId: "claim-1",
                          excerpt: excerpt,
                          assessment: "supports",
                        },
                      ],
              }
            : {
                verdict: ["review-fail", "tamper-rejection"].includes(variant)
                  ? "fail"
                  : "pass",
                files: input.files.map((f: any) => ({
                  path: f.path,
                  meaningPreserved: true,
                  naturalLanguage: true,
                  referencesSupported: true,
                  ...(input.reviewScope === 2 ? { baselineIssues: [] } : {}),
                  issues: ["review-fail", "tamper-rejection"].includes(variant)
                    ? input.reviewScope === 2
                      ? [scopeBlocker(input, f.path)]
                      : ["Meaning not preserved"]
                    : [],
                })),
              };
        return new Response(
          JSON.stringify({
            id: "resp_fixture",
            status: "completed",
            usage: { input_tokens: 1000, output_tokens: 200 },
            output: [
              ...(research
                ? [
                    {
                      type: "web_search_call",
                      status: "completed",
                      action: input.discovery
                        ? { type: "open_page", url: reference }
                        : {
                            type: "search",
                            queries: input.plan.queries,
                            sources: [old, fallback].map((url) => ({
                              type: "url",
                              url,
                            })),
                          },
                    },
                  ]
                : []),
              {
                type: "message",
                status: "completed",
                role: "assistant",
                content: [
                  {
                    type: "output_text",
                    text:
                      research && !input.discovery
                        ? JSON.stringify({
                            verdict: "selected",
                            selectedUrl: old,
                            fallbackUrl: fallback,
                            reason:
                              "Synthetic relevant primary source candidate",
                          })
                        : research
                          ? "Verified claim [1].\n```json\n" +
                            JSON.stringify(
                              input.discovery?.retrievalUrls
                                ? {
                                    ...value,
                                    retrieval: [
                                      {
                                        url: input.discovery.retrievalUrls[0],
                                        outcome: "retrieved",
                                      },
                                    ],
                                  }
                                : value,
                            ) +
                            "\n```"
                          : JSON.stringify(
                              input.discovery?.retrievalUrls
                                ? {
                                    ...value,
                                    retrieval: [
                                      {
                                        url: input.discovery.retrievalUrls[0],
                                        outcome: "retrieved",
                                      },
                                    ],
                                  }
                                : value,
                            ),
                    annotations: research
                      ? [
                          {
                            type: "url_citation",
                            url: reference,
                            start_index: 15,
                            end_index: 18,
                          },
                        ]
                      : [],
                  },
                ],
              },
            ],
          }),
        );
      });
      vi.stubGlobal("fetch", fetchMock);
      const started = await start();
      const jobId = started.jobId!;
      const workspace = await mkdtemp(
        join(process.cwd(), ".source-recovery-test-"),
      );
      const spec = seoSite("portal")!;
      const contents = [
        ...files,
        ...(japaneseOnly
          ? [
              {
                path: spec.translationStaging!.script,
                content: "// synthetic staging fixture",
              },
            ]
          : []),
        { path: "AGENTS.md", content: "# Guidance\n" },
        ...spec.guidance.map((path) => ({
          path,
          content: "# Guide\nPreserve meaning.\n",
        })),
      ];
      for (const f of contents) {
        await mkdir(join(workspace, f.path, ".."), { recursive: true });
        await writeFile(join(workspace, f.path), f.content);
      }
      const execute = vi.fn(async (command: string, args: string[]) => {
        if (japaneseOnly && args[0] === spec.translationStaging!.script) {
          expect(args).toEqual([
            spec.translationStaging!.script,
            "--source",
            sourcePath,
            "--base-sha",
            baseSha,
          ]);
          await mkdir(join(workspace, "src/i18n"), { recursive: true });
          await writeFile(
            join(workspace, spec.translationStaging!.manifest),
            '{"fixture":true}\n',
          );
        }
        return {
          stdout:
            command === "git" && args[0] === "rev-parse"
              ? baseSha + "\n"
              : command === "git" && args[0] === "ls-files" && args[1] === "-z"
                ? contents.map((f) => f.path).join("\0") + "\0"
                : command === "git" &&
                    args[0] === "diff" &&
                    args[1] === "--name-only"
                  ? (japaneseOnly
                      ? [sourcePath]
                      : files.map((f) => f.path)
                    ).join("\0") + "\0"
                  : japaneseOnly &&
                      command === "git" &&
                      args[0] === "ls-files" &&
                      args.includes("--others")
                    ? spec.translationStaging!.manifest + "\0"
                    : "",
        };
      });
      const runner = new SeoRunner({
        workspace,
        now: () => now,
        execute,
        env: {
          SEO_JOB_ID: jobId,
          SEO_RUN_ID: runId,
          GITHUB_REPOSITORY: spec.site.repository,
          GITHUB_TOKEN: "fixture",
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture",
        },
      });
      const updateState = vi.spyOn(runner, "updateState");
      const operations: string[] = [];
      vi.spyOn(runner, "request").mockImplementation(
        async (operation = "", body?: any) => {
          operations.push(operation);
          const tamperAt = {
            "tamper-generation": "propose",
            "tamper-review": "review",
            "tamper-publish": "publish",
            "tamper-rejection": "review-reject",
          }[variant];
          if (operation === tamperAt)
            objects.set(
              "seo-editorial/" + jobId + "/source-recovery.json",
              "{}",
            );
          return request(jobId, operation, body);
        },
      );
      vi.spyOn(runner, "format").mockImplementation(async (paths: string[]) => {
        for (const path of paths) {
          const f = await runner.read(path);
          await runner.write(
            {
              path,
              content:
                (await format(f.content, portalFormat)) +
                (variant === "tamper-format" ? "\nInjected sentence.\n" : ""),
            },
            paths,
          );
        }
      });
      const github = vi
        .spyOn(runner, "github")
        .mockImplementation(
          async (_path: string, method?: string, body?: any) => {
            if (method !== "POST") return [];
            expect(body.draft).toBe(true);
            expect(operations).toContain("review");
            expect(operations).toContain("publish");
            return {
              draft: true,
              state: "open",
              number: 999,
              base: { sha: baseSha },
              head: { ref: "codex/seo-" + jobId },
              html_url:
                "https://github.com/" + spec.site.repository + "/pull/999",
            };
          },
        );
      try {
        const result = await runner.executeJob();
        expect(
          result,
          JSON.stringify({
            result,
            stage: runner.stage,
            failure: objects.get("seo-editorial/" + jobId + "/failure.json"),
          }),
        ).toMatchObject({
          status: variant.startsWith("tamper-")
            ? "unresolved"
            : variant === "success"
              ? "draft_pr"
              : variant === "unrelated"
                ? "research_rejected"
                : "review_rejected",
        });
        expect(operations.includes("publish")).toBe(
          ["success", "tamper-publish"].includes(variant),
        );
        expect(github.mock.calls.filter((c) => c[1] === "POST")).toHaveLength(
          variant === "success" ? 1 : 0,
        );
        expect(mocks.infer).toHaveBeenCalledTimes(
          ["unrelated", "tamper-generation"].includes(variant)
            ? 0
            : japaneseOnly
              ? 1
              : 9,
        );
        if (japaneseOnly) {
          expect(updateState).not.toHaveBeenCalled();
          for (const file of files.slice(1))
            expect((await runner.read(file.path)).content).toBe(file.content);
          if (variant === "success") {
            const add = execute.mock.calls.find(
              ([command, args]) => command === "git" && args[0] === "add",
            )!;
            expect(add[1]).toEqual([
              "add",
              "--",
              sourcePath,
              spec.translationStaging!.manifest,
            ]);
            expect(
              sql.prepare("SELECT count(*) n FROM seo_budget_calls").get()!.n,
            ).toBe(5);
            const preflight = JSON.parse(
              objects.get(
                "seo-editorial/" + jobId + "/eligibility-preflight.json",
              )!,
            );
            expect(preflight.editorialScope).toBe(2);
            expect(preflight.generationAllocation).toHaveLength(1);
          }
        }
        const proof = JSON.parse(
          objects.get("seo-editorial/" + jobId + "/source-recovery.json")!,
        );
        if (!variant.startsWith("tamper-"))
          expect(proof.chains.map((c: any) => c.selected)).toEqual([
            reference,
            reference,
          ]);
        expect(
          sql
            .prepare("SELECT count(*) n FROM seo_source_recovery_results")
            .get()!.n,
        ).toBe(1);
        const researchCalls = fetchMock.mock.calls.filter(
          (c: any) =>
            c[0] === "https://api.openai.com/v1/responses" &&
            JSON.parse(c[1].body).tools,
        );
        expect(researchCalls).toHaveLength(2);
        expect(JSON.parse(researchCalls[1][1].body).max_tool_calls).toBe(2);
        if (variant === "success") {
          const before = sql
            .prepare("SELECT * FROM seo_budget_calls ORDER BY id")
            .all();
          const again = await runner.executeJob();
          expect(again.status).toBe("unresolved");
          expect(github.mock.calls.filter((c) => c[1] === "POST")).toHaveLength(
            1,
          );
          expect(
            sql.prepare("SELECT * FROM seo_budget_calls ORDER BY id").all(),
          ).toEqual(before);
          expect(row().status).toBe("draft_pr");
        }
      } finally {
        if (
          !workspace.startsWith(join(process.cwd(), ".source-recovery-test-"))
        )
          throw Error("cleanup boundary");
        await rm(workspace, { recursive: true, force: true });
      }
    },
    30_000,
  );
  it("keeps new research disabled by default and restricts the canary to its exact editorial ID", async () => {
    env.SEO_RESEARCH_CANARY_RUN_ID =
      "editorial-00000000-0000-4000-8000-000000000002";
    await inspecting();
    expect(
      sql.prepare("SELECT protocol_version FROM seo_editorial_jobs").get()
        ?.protocol_version,
    ).toBe(1);
  });
  it.each(["flag", "canary"])(
    "requires research and review for a new %s v2 job before any generation/publish",
    async (kind) => {
      if (kind === "flag") env.SEO_RESEARCH_ENABLED = "true";
      else env.SEO_RESEARCH_CANARY_RUN_ID = runId;
      const jobId = await claimed();
      expect(
        sql.prepare("SELECT protocol_version FROM seo_editorial_jobs").get()
          ?.protocol_version,
      ).toBe(2);
      expect((await request(jobId, "propose", { step: 0 })).status).toBe(
        "unresolved",
      );
      expect(mocks.infer).not.toHaveBeenCalled();
      expect(claim).toHaveBeenCalledOnce();
      expect(complete).toHaveBeenCalledWith(
        expect.objectContaining({ status: "unresolved" }),
      );
    },
  );
  it("blocks a v2 publish even if all nine generation steps exist without a review receipt", async () => {
    env.SEO_RESEARCH_ENABLED = "true";
    const jobId = await claimed();
    sql
      .prepare(
        "UPDATE seo_editorial_jobs SET next_step=9,status='generated' WHERE id=?",
      )
      .run(jobId);
    expect(
      (await request(jobId, "publish", { filesSha256: "a".repeat(64) })).status,
    ).toBe("unresolved");
  });
  it("accepts the canary indentation defect after one paid call and preserves the original proposal", async () => {
    const jobId = await claimed();
    const infer = mocks.infer.getMockImplementation()!;
    mocks.infer.mockImplementationOnce(async (...args) => {
      const result = await infer(...args);
      result.changes[0].content = result.changes[0].content.replace(
        "\ndescription:",
        "\n description:",
      );
      return result;
    });
    const result = await request(jobId, "propose", { step: 0 });
    expect(result.status).toBe("proposal_created");
    expect(result.file.content).toContain("\ndescription: Revised description");
    expect(mocks.infer).toHaveBeenCalledTimes(1);
    expect(
      sql.prepare("SELECT status FROM seo_budget_calls").get()?.status,
    ).toBe("complete");
    expect(
      sql.prepare("SELECT next_step FROM seo_editorial_jobs").get()?.next_step,
    ).toBe(1);
    const raw = [...objects.entries()].find(([key]) =>
      key.startsWith("seo-proposals/"),
    )![1];
    expect(JSON.parse(raw).changes[0].content).toContain("\n description:");
    expect(objects.has("seo-editorial/" + jobId + "/step-0.json")).toBe(true);
    expect(complete).not.toHaveBeenCalled();
  });
  it.each([1, 2])(
    "records safe metadata rejection v%i without retrying or releasing the completed reservation",
    async (version) => {
      legacyMetadata = version === 1;
      const jobId = await claimed();
      const infer = mocks.infer.getMockImplementation()!;
      mocks.infer.mockImplementationOnce(async (...args) => {
        const result = await infer(...args);
        result.changes[0].content =
          version === 1
            ? result.changes[0].content.replace(
                "author: Gui",
                "author: Changed",
              )
            : result.changes[0].content.replace(
                "---\n",
                "---\nauthor: Changed\n",
              );
        return result;
      });
      expect(await request(jobId, "propose", { step: 0 })).toEqual({
        status: "unresolved",
      });
      const key = "seo-editorial/" + jobId + "/failure.json";
      const failure = {
        operation: "propose",
        step: 0,
        code:
          version === 1 ? "seo_immutable_metadata" : "seo_metadata_transport",
      };
      expect(JSON.parse(objects.get(key)!)).toEqual(failure);
      expect(
        sql.prepare("SELECT status FROM seo_budget_calls").get()?.status,
      ).toBe("complete");
      expect(
        sql.prepare("SELECT next_step FROM seo_editorial_jobs").get()
          ?.next_step,
      ).toBe(0);
      expect(objects.has("seo-editorial/" + jobId + "/step-0.json")).toBe(
        false,
      );
      expect(complete).toHaveBeenCalledWith({
        runId,
        articleKey: "portal:" + sourcePath,
        status: "unresolved",
      });
      await request(jobId, "propose", { step: 0 });
      expect(JSON.parse(objects.get(key)!)).toEqual(failure);
      expect(mocks.infer).toHaveBeenCalledTimes(1);
      expect(
        sql.prepare("SELECT COUNT(*) AS n FROM seo_budget_calls").get()?.n,
      ).toBe(1);
    },
  );
  it("never persists raw exceptions and still terminates if diagnostic storage fails", async () => {
    const jobId = await claimed();
    env.CMS_AI_IMAGES.get = vi.fn(async () => {
      throw new Error("private upstream diagnostic sentinel");
    });
    expect(await request(jobId, "propose", { step: 0 })).toEqual({
      status: "unresolved",
    });
    const key = "seo-editorial/" + jobId + "/failure.json";
    expect(JSON.parse(objects.get(key)!)).toEqual({
      operation: "propose",
      step: 0,
      code: "unexpected_error",
    });
    expect([...objects.values()].join()).not.toContain(
      "private upstream diagnostic sentinel",
    );
    env.CMS_AI_IMAGES.put = vi.fn(async () => {
      throw new Error("private storage diagnostic sentinel");
    });
    expect(await request(jobId, "propose", { step: 0 })).toEqual({
      status: "unresolved",
    });
    expect(row().status).toBe("unresolved");
    expect(complete).toHaveBeenCalledTimes(1);
    expect(mocks.infer).not.toHaveBeenCalled();
  });
  it("has no HTTP start route and cannot create jobs from an OIDC URL", async () => {
    for (const path of [
      "/seo-runner/start",
      "/seo-runner/status",
      "/seo-runner/jobs/new",
    ]) {
      const response = await handleSeoRunnerRequest(
        new Request("https://cms-ai.acecore.net" + path, {
          method: "POST",
          body: "{}",
        }),
        env,
      );
      expect(response.status).toBe(404);
    }
    expect(
      sql.prepare("SELECT COUNT(*) AS n FROM seo_editorial_runs").get()?.n,
    ).toBe(0);
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
  it("persists empty/non-article results without dispatch or callback", async () => {
    expect(await start([])).toMatchObject({ status: "started" });
    expect(await editorialStatus(env, { runId })).toEqual({
      status: "no_eligible_article",
    });
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });
  it("skips two non-article top results, dispatches only the third, and deduplicates concurrent starts", async () => {
    const candidates = [
      { site: "corporate", url: "https://acecore.net/en/" },
      { site: "portal", url: "https://asv.acecore.net/es/" },
      candidate,
    ];
    await Promise.all([start(candidates), start(candidates)]);
    expect(mocks.dispatch).toHaveBeenCalledTimes(1);
    expect(row().candidate_index).toBe(2);
    expect(row().budget_run_id).toMatch(/^seo-/);
    const previous = row().budget_run_id;
    await start(candidates);
    expect(row().budget_run_id).toBe(previous);
    expect(
      await startEditorial(env, {
        runId,
        deadline: now + 30 * 60_000,
        candidates,
      }),
    ).toEqual({ status: "unresolved" });
    expect(mocks.dispatch).toHaveBeenCalledTimes(1);
  });
  it("advances one candidate at a time only after explicit ineligibility", async () => {
    const result = await start([
      candidate,
      { site: "corporate", url: "https://acecore.net/blog/example/" },
    ]);
    expect(mocks.dispatch).toHaveBeenCalledTimes(1);
    await request(result.jobId!);
    await request(result.jobId!, "skip", {});
    expect(mocks.dispatch).toHaveBeenCalledTimes(2);
    expect(mocks.dispatch.mock.calls[1][1].id).toBe("acecore-net");
  });
  it("never retries unknown dispatch, keeping the external/internal run mapping", async () => {
    mocks.dispatch.mockRejectedValueOnce(new Error("transport"));
    expect(await start()).toMatchObject({ status: "unresolved" });
    expect(await editorialStatus(env, { runId })).toEqual({
      status: "unresolved",
    });
    await start();
    expect(mocks.dispatch).toHaveBeenCalledTimes(1);
  });
  it("binds a job to one GitHub run and denies another repository/run", async () => {
    const jobId = await inspecting();
    mocks.identity = {
      site: SITES[0],
      repository: SITES[0].repository,
      runId: "100",
      workflowSha: baseSha,
    };
    await expect(request(jobId)).rejects.toMatchObject({ status: 403 });
    mocks.identity = {
      site: seoSite("portal")!.site,
      repository: seoSite("portal")!.site.repository,
      runId: "101",
      workflowSha: baseSha,
    };
    await expect(request(jobId)).rejects.toMatchObject({ status: 403 });
    expect(mocks.infer).not.toHaveBeenCalled();
  });
  it("cannot generate without a coordinator claim or a current workflow source SHA", async () => {
    const jobId = await inspecting();
    expect(await request(jobId, "propose", { step: 0 })).toEqual({
      status: "unresolved",
    });
    expect(mocks.infer).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
  });
  it("preserves a lost claim outcome, does not generate or try a second article", async () => {
    const jobId = await inspecting();
    claim.mockRejectedValueOnce(new Error("lost response"));
    expect(
      await request(jobId, "claim", {
        baseSha,
        files,
        ...(deepseekProfile ? { generationOutput: 2 } : {}),
        ...(japaneseOnly ? { editorialScope: 2 } : {}),
      }),
    ).toEqual({
      status: "unresolved",
    });
    expect(mocks.infer).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledWith({
      runId,
      articleKey: "portal:" + sourcePath,
      status: "unresolved",
    });
    expect(mocks.dispatch).toHaveBeenCalledTimes(1);
  });
  it("formats Japanese tables, hands off all eight locales and passes final assertions under one deadline", async () => {
    const infer = mocks.infer.getMockImplementation()!;
    mocks.infer.mockImplementation(async (...args) => {
      const result = await infer(...args);
      // Canary: first translation rewrote the old timestamp's timezone suffix.
      if (result.changes[0].path !== sourcePath)
        result.changes[0].content = result.changes[0].content.replace(
          "lastUpdated: 2026-10-09T15:00:00+09:00",
          "lastUpdated: 2026-10-09T15:00:00Z",
        );
      return result;
    });
    files = files.map((file) => ({
      ...file,
      content: file.content + articleBody,
    }));
    const identity = sourceIdentity("portal", candidate.url, files, now)!;
    const jobId = await claimed();
    expect(claim).toHaveBeenCalledWith({
      runId,
      articleKey: "portal:" + sourcePath,
      sourceSha256: await sha256(files[0].content),
    });
    let japanese = "";
    const finalFiles = [];
    for (let step = 0; step < 9; step++) {
      const response = await request(jobId, "propose", {
        step,
        ...(step === 1 ? { japanese } : {}),
      });
      expect(response.status).toBe("proposal_created");
      const instruction = mocks.infer.mock.calls.at(-1)![2].instruction;
      expect(instruction).toContain("1 call = 1 file");
      expect(instruction).toContain(
        "成功時とエラー時など対になる確認は両方を残し",
      );
      expect(instruction).toContain("原文にない手順や目的は補わない");
      expect(instruction).toContain("後続の独立AI校閲が実際に判定する");
      expect(instruction).toContain(
        "第" +
          (step + 1) +
          "/9段階、locale=" +
          (step === 0 ? "ja" : SEO_LOCALES[step - 1]) +
          "、出力先=" +
          response.file.path +
          "のみ",
      );
      expect(instruction).toContain(
        "既存8 localeを1言語ずつ後続callへ割り当て",
      );
      expect(instruction).toContain("同一予算run ID・同一絶対deadline");
      expect(instruction).toContain(
        "全対象localeの実改訂・検証が揃うまでPRは作らず",
      );
      expect(instruction).toContain(
        "全locale反映・同一PR要件はcontrollerが工程全体で満たす",
      );
      expect(instruction).toContain(
        "判断材料が不足ならchangesを空にしてclarificationを返す",
      );
      if (step > 0) {
        expect(instruction).toContain("冠詞と名詞の性数、主語と動詞の一致");
        expect(instruction).toContain("文法を直すために意味を変えない");
        expect(instruction).toContain(
          "title・description・見出し・本文・リンク説明の通常語を担当言語へ訳し、日本語の断片を残さない",
        );
        expect(instruction).toContain(
          "韓国語の文中に日本語の『入口』などを混在させず",
        );
        expect(instruction).toContain(
          "zh-cnの正当な漢字表現は日本語残存と混同しない",
        );
        expect(instruction).toContain(
          "コード・コマンド・URL・製品名・固有名・引用を削除や改変しない",
        );
        expect(instruction).toContain(
          "保護対象と検証要件が両立しない場合はclarificationを返す",
        );
        expect(instruction).toContain(
          "見出しレベル・リンクの役割・コードtokenを対応させ",
        );
      } else {
        expect(instruction).not.toContain(
          "対象localeの既存content/i18n検証要件",
        );
      }
      const formatted = await format(response.file.content, portalFormat);
      finalFiles.push({ ...response.file, content: formatted });
      if (step === 0) {
        japanese = formatted;
        expect(response.file.content.replace(/\s/g, "")).not.toBe(
          japanese.replace(/\s/g, ""),
        );
      } else {
        expect(response.file.content).toContain(
          "sha256:" + (await sha256(japanese)),
        );
        // Step 1 and later snapshots must pass the exact formatted source to AI.
        expect(
          mocks.infer.mock.calls
            .at(-1)![3]
            .find((file: { path: string }) => file.path === sourcePath).content,
        ).toBe(
          prepareEditorialTransport(
            [{ path: sourcePath, content: japanese }],
            sourcePath,
            sourcePath,
            "",
            2,
            "",
            2,
            identity.target.spec.editableFields,
            2,
          ).files[0].content,
        );
      }
    }
    expect(
      JSON.parse(objects.get("seo-editorial/" + jobId + "/formatted-ja.json")!)
        .content,
    ).toBe(japanese);
    await expect(
      assertEditorialFiles(identity, files, finalFiles),
    ).resolves.toBeUndefined();
    expect(
      sql.prepare("SELECT COUNT(*) AS n FROM seo_budget_runs").get()?.n,
    ).toBe(1);
    expect(
      sql.prepare("SELECT COUNT(*) AS n FROM seo_budget_calls").get()?.n,
    ).toBe(9);
    expect(
      sql.prepare("SELECT deadline FROM seo_budget_runs").get()?.deadline,
    ).toBe(now + 20 * 60_000);
    expect(sql.prepare("SELECT id FROM seo_budget_runs").get()?.id).toBe(
      row().budget_run_id,
    );
    expect(await request(jobId, "publish", {})).toEqual({
      status: "publishing",
    });
    clock.mockReturnValue(now + 20 * 60_000 + 1);
    const prUrl =
      "https://github.com/acecore-systems/aceserver-portal/pull/999";
    expect(await request(jobId, "finish", { prUrl })).toEqual({
      status: "draft_pr",
      articleKey: "portal:" + sourcePath,
      prUrl,
    });
    expect(complete).toHaveBeenCalledWith({
      runId,
      articleKey: "portal:" + sourcePath,
      status: "draft_pr",
      prUrl,
    });
    await editorialStatus(env, { runId });
    expect(complete).toHaveBeenCalledTimes(1);
  });
  it("preserves a legitimate clarification without forcing generation or starting translations", async () => {
    const jobId = await claimed();
    const infer = mocks.infer.getMockImplementation()!;
    const clarification = "本文の根拠だけでは担当箇所の説明を判断できません。";
    mocks.infer.mockImplementationOnce(async (...args) => {
      await infer(...args);
      return { changes: [], summary: "根拠不足で停止", clarification };
    });
    expect(await request(jobId, "propose", { step: 0 })).toEqual({
      status: "unresolved",
    });
    expect(mocks.infer).toHaveBeenCalledTimes(1);
    expect(
      sql.prepare("SELECT next_step,status FROM seo_editorial_jobs").get(),
    ).toMatchObject({ next_step: 0, status: "unresolved" });
    const calls = sql
      .prepare("SELECT status,reserved_micros FROM seo_budget_calls")
      .all();
    expect(calls).toHaveLength(1);
    expect(calls[0].status).toBe("complete");
    expect(calls[0].reserved_micros).toBeGreaterThan(0);
    const proposal = [...objects.entries()].find(([key]) =>
      key.startsWith("seo-proposals/"),
    )![1];
    expect(JSON.parse(proposal)).toMatchObject({ changes: [], clarification });
    expect(objects.has("seo-editorial/" + jobId + "/step-0.json")).toBe(false);
    expect(complete).toHaveBeenCalledWith({
      runId,
      articleKey: "portal:" + sourcePath,
      status: "unresolved",
    });
    expect(await request(jobId, "publish", {})).toEqual({
      status: "unresolved",
    });
    expect(mocks.infer).toHaveBeenCalledTimes(1);
  });
  it("rejects altered formatted copy before any translation call and retains step 0 and its reservation", async () => {
    files = files.map((file) => ({
      ...file,
      content: file.content + articleBody,
    }));
    const jobId = await claimed();
    const accepted = await request(jobId, "propose", { step: 0 });
    const before = sql.prepare("SELECT * FROM seo_budget_calls").all();
    const japanese = (
      await format(accepted.file.content, portalFormat)
    ).replace("接続方法", "変更された文言");
    expect(await request(jobId, "propose", { step: 1, japanese })).toEqual({
      status: "unresolved",
    });
    expect(mocks.infer).toHaveBeenCalledTimes(1);
    expect(sql.prepare("SELECT * FROM seo_budget_calls").all()).toEqual(before);
    expect(
      sql.prepare("SELECT next_step,status FROM seo_editorial_jobs").get(),
    ).toMatchObject({ next_step: 1, status: "unresolved" });
    expect(
      JSON.parse(objects.get("seo-editorial/" + jobId + "/step-0.json")!),
    ).toEqual(accepted.file);
    expect(objects.has("seo-editorial/" + jobId + "/formatted-ja.json")).toBe(
      false,
    );
    expect(
      JSON.parse(objects.get("seo-editorial/" + jobId + "/failure.json")!),
    ).toEqual({ operation: "propose", step: 1, code: "format_source_changed" });
  });
  it("retains budget reservations on an unknown API outcome and retries only the idempotent callback", async () => {
    const jobId = await claimed();
    mocks.infer.mockImplementationOnce(
      async (_e, _s, _j, _f, _h, _v, beforeRequest) => {
        await beforeRequest("gpt-6-luna", {
          max_completion_tokens: 12000,
          service_tier: "default",
        });
        throw new Error("timeout");
      },
    );
    complete.mockRejectedValueOnce(new Error("lost callback"));
    expect(await request(jobId, "propose", { step: 0 })).toEqual({
      status: "unresolved",
    });
    expect(
      sql.prepare("SELECT status,reserved_micros FROM seo_budget_calls").get(),
    ).toMatchObject({ status: "unresolved" });
    expect(await editorialStatus(env, { runId })).toMatchObject({
      status: "unresolved",
    });
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls.every(([body]) => !("prUrl" in body))).toBe(
      true,
    );
    expect(mocks.infer).toHaveBeenCalledTimes(1);
  });
  it("stops expired runs and partial translations without publishing", async () => {
    const jobId = await claimed();
    expect((await request(jobId, "propose", { step: 0 })).status).toBe(
      "proposal_created",
    );
    clock.mockReturnValue(now + 20 * 60_000);
    expect(
      await request(jobId, "propose", { step: 1, japanese: files[0].content }),
    ).toEqual({ status: "unresolved" });
    expect(mocks.infer).toHaveBeenCalledTimes(1);
    expect(row().status).toBe("unresolved");
    expect(complete).toHaveBeenCalledWith({
      runId,
      articleKey: "portal:" + sourcePath,
      status: "unresolved",
    });
  });
  it("stops translation when the shared $1.25 run cap is exhausted", async () => {
    const jobId = await claimed();
    const normal = mocks.infer.getMockImplementation()!;
    mocks.infer.mockImplementation(async (...args) => {
      const reserve = args[6];
      args[6] = (model: string, payload: Record<string, unknown>) =>
        reserve(model, {
          ...payload,
          messages: [{ role: "user", content: "x".repeat(160_000) }],
        });
      return normal(...args);
    });
    let japanese = "",
      outcome = "";
    for (let step = 0; step < 9; step++) {
      const response = await request(jobId, "propose", {
        step,
        ...(step === 1 ? { japanese } : {}),
      });
      outcome = response.status;
      if (outcome !== "proposal_created") break;
      if (step === 0) japanese = response.file.content;
    }
    expect(outcome).toBe("unresolved");
    const ledger = sql
      .prepare(
        "SELECT SUM(reserved_micros) AS amount,COUNT(*) AS n FROM seo_budget_calls",
      )
      .get()!;
    expect(ledger.amount).toBeLessThanOrEqual(1_250_000);
    expect(ledger.n).toBeLessThan(9);
    expect(row().status).toBe("unresolved");
    expect(complete).toHaveBeenCalledWith({
      runId,
      articleKey: "portal:" + sourcePath,
      status: "unresolved",
    });
  });
});

async function insufficientOffer() {
  env.SEO_RESEARCH_ENABLED = "true";
  env.OPENAI_API_KEY_STORE = { get: async () => "fixture" };
  (env.SEO_COORDINATOR as any).rejectResearch = vi.fn(async () => ({
    status: "recorded",
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        id: "resp_insufficient",
        status: "completed",
        usage: { input_tokens: 100, output_tokens: 100 },
        output: [
          {
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  verdict: "insufficient",
                  claimId: "",
                  targetQuote: "",
                  conditions: [],
                  anchors: [],
                  queries: [],
                }),
                annotations: [],
              },
            ],
          },
        ],
      }),
    ),
  );
  const jobId = await claimed();
  const offer = await request(jobId, "research", {});
  expect(offer.status).toBe("research_insufficient");
  return {
    jobId,
    body: {
      baseSha,
      offerSha256: offer.offerSha256,
      refs: [],
      pullRequests: [],
    },
  };
}
it("terminalizes only a verified insufficient receipt, preserves paid evidence and replays without AI", async () => {
  const { jobId, body } = await insufficientOffer();
  const budget = sql.prepare("SELECT * FROM seo_budget_calls").all();
  const result = await request(jobId, "research-reject", body);
  expect(result.status).toBe("research_rejected");
  expect((await editorialStatus(env, { runId })).status).toBe(
    "research_rejected",
  );
  expect(await request(jobId, "research-reject", body)).toEqual(result);
  expect(sql.prepare("SELECT * FROM seo_budget_calls").all()).toEqual(budget);
  expect(mocks.infer).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await request(jobId, "propose", { step: 0 })).toEqual({
    status: "unresolved",
  });
  expect((await editorialStatus(env, { runId })).status).toBe(
    "research_rejected",
  );
  const receipt = sql.prepare("SELECT * FROM seo_research_rejections").get()!;
  for (const query of [
    "DELETE FROM seo_research_rejections",
    "DELETE FROM seo_budget_calls",
    "UPDATE seo_budget_calls SET reserved_micros=1",
    "DELETE FROM seo_editorial_checks",
    "UPDATE seo_research_rejections SET receipt_sha256='other'",
    "UPDATE seo_editorial_jobs SET status='publishing'",
    "UPDATE seo_editorial_runs SET deadline=deadline+1000",
    "UPDATE seo_editorial_jobs SET generation_started=1",
  ])
    expect(() => sql.exec(query)).toThrow();
  expect(sql.prepare("SELECT * FROM seo_research_rejections").get()).toEqual(
    receipt,
  );
});
it.each([
  "ref",
  "pr",
  "hash",
  "source",
  "generation",
  "publishing",
  "artifact",
  "unknown",
  "deadline",
  "old",
])("rejects unsafe terminal receipt: %s", async (kind) => {
  const { jobId, body } = await insufficientOffer();
  if (kind === "ref") body.refs.push("present" as never);
  if (kind === "pr") body.pullRequests.push(1 as never);
  if (kind === "hash") body.offerSha256 = "b".repeat(64);
  if (kind === "source")
    sql.exec("UPDATE seo_editorial_jobs SET source_sha256='wrong'");
  if (kind === "generation")
    sql.exec("UPDATE seo_editorial_jobs SET generation_started=1");
  if (kind === "publishing")
    sql.exec("UPDATE seo_editorial_jobs SET publication_started=1");
  if (kind === "artifact")
    objects.set("seo-editorial/" + jobId + "/step-0.json", "{}");
  if (kind === "unknown")
    sql.exec("UPDATE seo_budget_calls SET status='unresolved'");
  if (kind === "deadline") clock.mockReturnValue(now + 30 * 60000);
  if (kind === "old")
    sql.exec("UPDATE seo_editorial_jobs SET research_contract=1");
  expect((await request(jobId, "research-reject", body)).status).toBe(
    "unresolved",
  );
  expect(
    sql.prepare("SELECT count(*) n FROM seo_research_rejections").get()!.n,
  ).toBe(0);
  expect((env.SEO_COORDINATOR as any).rejectResearch).not.toHaveBeenCalled();
});
it("keeps terminal receipt if callback is lost and retries only that identical callback", async () => {
  const { jobId, body } = await insufficientOffer();
  (env.SEO_COORDINATOR as any).rejectResearch.mockResolvedValueOnce({
    status: "denied",
  });
  expect((await request(jobId, "research-reject", body)).status).toBe(
    "unresolved",
  );
  clock.mockReturnValue(now + 30 * 60000);
  expect((await editorialStatus(env, { runId })).status).toBe(
    "research_rejected",
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(
    sql.prepare("SELECT count(*) n FROM seo_research_rejections").get()!.n,
  ).toBe(1);
});

it("refuses raw-response mutation after offering a rejection", async () => {
  const { jobId, body } = await insufficientOffer();
  const call = sql.prepare("SELECT call_id FROM seo_editorial_checks").get()!
    .call_id;
  const raw = JSON.parse(objects.get("seo-responses/" + call + ".json")!);
  raw.usage.input_tokens = 101;
  objects.set("seo-responses/" + call + ".json", JSON.stringify(raw));
  expect((await request(jobId, "research-reject", body)).status).toBe(
    "unresolved",
  );
  expect(
    sql.prepare("SELECT count(*) n FROM seo_research_rejections").get()!.n,
  ).toBe(0);
});

it.each(["insufficient", "verified-empty", "contract-violation"])(
  "classifies three completed calls without confusing rejection and invalid output: %s",
  async (kind) => {
    env.SEO_RESEARCH_ENABLED = "true";
    env.OPENAI_API_KEY_STORE = { get: async () => "fixture" };
    (env.SEO_COORDINATOR as any).rejectResearch = vi.fn(async () => ({
      status: "recorded",
    }));
    const fetcher = vi.fn(async (_url, options) => {
      const input = JSON.parse(JSON.parse(options.body).input),
        planning = !!input.claims;
      const quote = planning
        ? input.claims[0].contextParts.find((p: any) => p.selectable).quote
        : "";
      const value = planning
        ? {
            verdict: "ready",
            claimId: input.claims[0].id,
            targetQuote: quote,
            conditions: [quote],
            anchors: ["Original"],
            queries: ["Original official documentation"],
          }
        : {
            verdict: kind === "verified-empty" ? "verified" : "insufficient",
            sources: [],
            ...(kind === "contract-violation" ? { extra: true } : {}),
          };
      return Response.json({
        id: "resp_fixture",
        status: "completed",
        usage: { input_tokens: 100, output_tokens: 100 },
        output: [
          ...(!planning
            ? [
                {
                  type: "web_search_call",
                  status: "completed",
                  action: input.discovery
                    ? {
                        type: "open_page",
                        url:
                          input.discovery.retrievalUrls?.[0] ||
                          input.discovery.selectedUrl,
                      }
                    : {
                        type: "search",
                        queries: input.plan.queries,
                        sources: [
                          {
                            type: "url",
                            url: "https://docs.example.org/new-guide",
                          },
                        ],
                      },
                },
              ]
            : []),
          {
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: planning
                  ? JSON.stringify(
                      input.discovery?.retrievalUrls
                        ? {
                            ...value,
                            retrieval: [
                              {
                                url: input.discovery.retrievalUrls[0],
                                outcome:
                                  value.verdict === "verified"
                                    ? "retrieved"
                                    : "unavailable",
                              },
                            ],
                          }
                        : value,
                    )
                  : !input.discovery
                    ? JSON.stringify({
                        verdict: "selected",
                        selectedUrl: "https://docs.example.org/new-guide",
                        fallbackUrl: null,
                        reason: "Synthetic candidate",
                      })
                    : "No suitable primary source was established.\n```json\n" +
                      JSON.stringify(
                        input.discovery?.retrievalUrls
                          ? {
                              ...value,
                              retrieval: [
                                {
                                  url: input.discovery.retrievalUrls[0],
                                  outcome:
                                    value.verdict === "verified"
                                      ? "retrieved"
                                      : "unavailable",
                                },
                              ],
                            }
                          : value,
                      ) +
                      "\n```",
                annotations: [],
              },
            ],
          },
        ],
      });
    });
    vi.stubGlobal("fetch", fetcher);
    const jobId = await claimed(),
      offer = await request(jobId, "research", {});
    expect(offer.status).toBe(
      kind === "insufficient" ? "research_insufficient" : "unresolved",
    );
    if (kind === "insufficient") {
      expect(
        (
          await request(jobId, "research-reject", {
            baseSha,
            offerSha256: offer.offerSha256,
            refs: [],
            pullRequests: [],
          })
        ).status,
      ).toBe("research_rejected");
      const receipt = JSON.parse(
        String(
          sql.prepare("SELECT receipt_json FROM seo_research_rejections").get()!
            .receipt_json,
        ),
      );
      expect(receipt.calls.map((c: any) => [c.phase, c.verdict])).toEqual([
        ["plan", "ready"],
        ["discovery", "ready"],
        ["research", "insufficient"],
      ]);
    }
    expect(
      sql
        .prepare("SELECT DISTINCT run_limit_micros n FROM seo_budget_runs")
        .all(),
    ).toEqual([{ n: 1250000 }]);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(mocks.infer).not.toHaveBeenCalled();
  },
);

describe("baseline eligibility before paid work", () => {
  beforeEach(() => {
    env.SEO_RESEARCH_ENABLED = "true";
  });
  it("skips a plan over cap without taking a lock or reserving an API call", async () => {
    const id = await inspecting();
    files[0].content +=
      "\n\n" +
      Array.from(
        { length: 200 },
        (_, i) =>
          `Fact number ${i} has enough original context to form a complete factual sentence.`,
      ).join("\n\n");
    expect(
      (
        await request(id, "claim", {
          baseSha,
          files,
          ...(deepseekProfile ? { generationOutput: 2 } : {}),
          ...(japaneseOnly ? { editorialScope: 2 } : {}),
        })
      ).status,
    ).toBe("skipped");
    expect(claim).not.toHaveBeenCalled();
    expect(
      sql.prepare("SELECT count(*) n FROM seo_budget_calls").get()!.n,
    ).toBe(0);
    expect(
      JSON.parse(objects.get(`seo-editorial/${id}/eligibility-preflight.json`)!)
        .reasons,
    ).toContain("plan_input_exceeded");
  });
  it("skips oversized original locales with no claim or API reservation and advances naturally", async () => {
    env.SEO_RESEARCH_ENABLED = "true";
    const started = await start([
      candidate,
      { ...candidate, url: "https://asv.acecore.net/en/stories/next/" },
    ]);
    const jobId = started.jobId!;
    await request(jobId);
    files[1].content += "Large translation. ".repeat(6000);
    files[2].content += "Another translation. ".repeat(5000);
    files[3].content += "Third translation. ".repeat(6000);
    files[4].content += "Fourth translation. ".repeat(6000);
    files[5].content += "Fifth translation. ".repeat(6000);
    expect(
      await request(jobId, "claim", {
        baseSha,
        files,
        ...(deepseekProfile ? { generationOutput: 2 } : {}),
        ...(japaneseOnly ? { editorialScope: 2 } : {}),
      }),
    ).toEqual({
      status: "skipped",
    });
    expect(claim).not.toHaveBeenCalled();
    expect(mocks.infer).not.toHaveBeenCalled();
    expect(
      sql.prepare("SELECT count(*) n FROM seo_budget_calls").get()!.n,
    ).toBe(0);
    expect(row().candidate_index).toBe(1);
    expect(row().job_id).not.toBe(jobId);
    const receipt = JSON.parse(
      objects.get(`seo-editorial/${jobId}/eligibility-preflight.json`)!,
    );
    expect(receipt.reasons).toContain("baseline_review_input_exceeded");
    expect(receipt.evidenceStatus).toBe("not_acquired_size_estimate_only");
    expect(receipt.reviewBytes).toBeGreaterThan(receipt.limits.review);
  });
  it("skips a known oversized single translation before claim even when shared review fits", async () => {
    const started = await start([
      candidate,
      { ...candidate, url: "https://asv.acecore.net/en/stories/next/" },
    ]);
    const id = started.jobId!;
    await request(id);
    sql.exec(
      "DROP TRIGGER seo_retrieval_contract_immutable; UPDATE seo_editorial_jobs SET retrieval_contract=1",
    );
    files[8].content += "Known large translation. ".repeat(2200);
    expect(
      (
        await request(id, "claim", {
          baseSha,
          files,
          ...(deepseekProfile ? { generationOutput: 2 } : {}),
          ...(japaneseOnly ? { editorialScope: 2 } : {}),
        })
      ).status,
    ).toBe("skipped");
    const receipt = JSON.parse(
      objects.get(`seo-editorial/${id}/eligibility-preflight.json`)!,
    );
    expect(receipt.reviewBytes).toBeLessThan(receipt.limits.review);
    expect(receipt.generationInputs).toHaveLength(9);
    expect(receipt.generationInputs[8].bytes).toBeGreaterThan(45000);
    expect(receipt.reasons).toEqual(["baseline_generation_input_exceeded"]);
    expect(receipt.evidenceStatus).toBe("not_acquired_size_estimate_only");
    expect(claim).not.toHaveBeenCalled();
    expect(mocks.infer).not.toHaveBeenCalled();
    expect(
      sql.prepare("SELECT count(*) n FROM seo_budget_calls").get()!.n,
    ).toBe(0);
    expect(row().candidate_index).toBe(1);
  });
  it("keeps fitting candidates and never calls the placeholder actual evidence", async () => {
    const id = await claimed();
    const receipt = JSON.parse(
      objects.get(`seo-editorial/${id}/eligibility-preflight.json`)!,
    );
    expect(receipt.status).toBe("baseline_fits_not_reviewed");
    expect(receipt.reasons).toEqual([]);
    expect(receipt.generationInputs).toHaveLength(9);
    expect(
      receipt.generationInputs.every((input: any) => input.bytes <= 45000),
    ).toBe(true);
    expect(claim).toHaveBeenCalledOnce();
  });
  it("does not change v1 eligibility", async () => {
    const id = await inspecting();
    sql.exec("UPDATE seo_editorial_jobs SET research_contract=1");
    files[1].content += "Large translation. ".repeat(6000);
    expect(
      (
        await request(id, "claim", {
          baseSha,
          files,
          ...(deepseekProfile ? { generationOutput: 2 } : {}),
          ...(japaneseOnly ? { editorialScope: 2 } : {}),
        })
      ).status,
    ).toBe("claimed");
    expect(objects.has(`seo-editorial/${id}/eligibility-preflight.json`)).toBe(
      false,
    );
  });
  it("stops before claim when private receipt persistence fails", async () => {
    const id = await inspecting();
    vi.spyOn(env.CMS_AI_IMAGES, "put").mockResolvedValueOnce(null);
    expect(
      (
        await request(id, "claim", {
          baseSha,
          files,
          ...(deepseekProfile ? { generationOutput: 2 } : {}),
          ...(japaneseOnly ? { editorialScope: 2 } : {}),
        })
      ).status,
    ).toBe("unresolved");
    expect(claim).not.toHaveBeenCalled();
    expect(
      sql.prepare("SELECT count(*) n FROM seo_budget_calls").get()!.n,
    ).toBe(0);
    expect(row().candidate_index).toBe(0);
  });
});

it.each([
  null,
  {
    version: 1 as const,
    checkedAt: "",
    sourceSha256: "a".repeat(64),
    responseId: "fixture",
    queries: [],
    sources: [],
  },
])(
  "keeps explicit fence preservation in researched and original-only instructions",
  (research) => {
    const instruction = buildEditorialInstruction({
      step: 0,
      paths: [sourcePath],
      translationCount: 8,
      reason: "copy",
      research,
    });
    expect(instruction).toContain("言語指定のない```へtext等を補完しない");
    expect(instruction).toContain(
      "完全保持と依頼が両立しなければclarification",
    );
  },
);
it.each([
  "empty",
  "self-selected",
  "unsafe-only",
  "existing-only",
  "incomplete",
  "malformed-source",
  "lost-callback",
])("discovery-only terminal boundary: %s", async (kind) => {
  env.SEO_RESEARCH_ENABLED = "true";
  env.OPENAI_API_KEY_STORE = { get: async () => "fixture" };
  files[0].content += "\n[Existing](https://docs.example.org/existing)\n";
  const callback = vi.fn(async () => ({ status: "recorded" }));
  if (kind === "lost-callback")
    callback.mockResolvedValueOnce({ status: "denied" });
  (env.SEO_COORDINATOR as any).rejectResearch = callback;
  const fetcher = vi.fn(async (_url, options) => {
    const input = JSON.parse(JSON.parse(options.body).input);
    const planning = !!input.claims;
    const quote = planning
      ? input.claims[0].contextParts.find((p: any) => p.selectable).quote
      : "";
    return Response.json({
      id: "resp_discovery_fixture",
      status: !planning && kind === "incomplete" ? "incomplete" : "completed",
      usage: { input_tokens: 100, output_tokens: 100 },
      output: planning
        ? [
            {
              type: "message",
              status: "completed",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  annotations: [],
                  text: JSON.stringify({
                    verdict: "ready",
                    claimId: input.claims[0].id,
                    targetQuote: quote,
                    conditions: [quote],
                    anchors: ["Original"],
                    queries: ["Original official documentation"],
                  }),
                },
              ],
            },
          ]
        : [
            {
              type: "web_search_call",
              status: "completed",
              action: {
                type: "search",
                queries: input.plan.queries,
                sources:
                  kind === "self-selected"
                    ? [{ type: "url", url: "https://asv.acecore.net/" }]
                    : kind === "unsafe-only"
                      ? [{ type: "url", url: "http://127.0.0.1/private" }]
                      : kind === "existing-only"
                        ? [
                            {
                              type: "url",
                              url: "https://docs.example.org/existing",
                            },
                          ]
                        : kind === "malformed-source"
                          ? [{ title: "Missing URL" }]
                          : [],
              },
            },
            {
              type: "message",
              status: "completed",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    verdict:
                      kind === "self-selected" ? "selected" : "insufficient",
                    fallbackUrl: null,
                    selectedUrl:
                      kind === "self-selected"
                        ? "https://asv.acecore.net/"
                        : null,
                    reason: "No suitable source in synthetic search",
                  }),
                  annotations: [],
                },
              ],
            },
          ],
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const id = await claimed();
  const result = await request(id, "research", {});
  const safe = !["incomplete", "malformed-source"].includes(kind);
  expect(result.status).toBe(safe ? "research_insufficient" : "unresolved");
  expect(
    sql
      .prepare(
        "SELECT count(*) n FROM seo_editorial_checks WHERE phase='research'",
      )
      .get()!.n,
  ).toBe(0);
  if (safe) {
    const body = {
      baseSha,
      offerSha256: result.offerSha256,
      refs: [],
      pullRequests: [],
    };
    expect((await request(id, "research-reject", body)).status).toBe(
      kind === "lost-callback" ? "unresolved" : "research_rejected",
    );
    const receipt = JSON.parse(
      String(
        sql.prepare("SELECT receipt_json FROM seo_research_rejections").get()!
          .receipt_json,
      ),
    );
    expect(receipt.version).toBe(2);
    expect(receipt.calls.map((c: any) => [c.phase, c.verdict])).toEqual([
      ["plan", "ready"],
      ["discovery", "insufficient"],
    ]);
    const budgets = sql
      .prepare("SELECT * FROM seo_budget_calls ORDER BY id")
      .all();
    clock.mockReturnValue(now + 31 * 60000);
    expect((await editorialStatus(env, { runId })).status).toBe(
      "research_rejected",
    );
    expect(
      sql.prepare("SELECT * FROM seo_budget_calls ORDER BY id").all(),
    ).toEqual(budgets);
    expect(
      sql
        .prepare(
          "SELECT callback_recorded,next_step,generation_started,publication_started FROM seo_editorial_jobs",
        )
        .get(),
    ).toEqual({
      callback_recorded: 1,
      next_step: 0,
      generation_started: 0,
      publication_started: 0,
    });
  } else expect(callback).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(mocks.infer).not.toHaveBeenCalled();
});

it("binds the fixed generation allocation to persisted bytes and rejects tampering before any generation", async () => {
  env.SEO_RESEARCH_ENABLED = "true";
  const id = await claimed();
  const path = `seo-editorial/${id}/eligibility-preflight.json`;
  const raw = objects.get(path)!;
  expect(
    sql.prepare("SELECT input_allocation_sha256 FROM seo_editorial_jobs").get()!
      .input_allocation_sha256,
  ).toBe(await sha256(raw));
  expect(() =>
    sql.exec("UPDATE seo_editorial_jobs SET input_allocation_sha256=NULL"),
  ).toThrow("immutable_input_allocation");
  const value = JSON.parse(raw);
  value.generationAllocation[0].maxBytes++;
  objects.set(path, JSON.stringify(value));
  expect((await request(id, "propose", { step: 0 })).status).toBe("unresolved");
  expect(mocks.infer).not.toHaveBeenCalled();
});

it("skips before claim when the complete new run would exceed remaining monthly budget", async () => {
  env.SEO_RESEARCH_ENABLED = "true";
  const id = await inspecting();
  for (let i = 0; i < 15; i++) {
    sql
      .prepare(
        "INSERT INTO seo_budget_runs(id,article_key,created_at,deadline) VALUES(?,'other',?,?)",
      )
      .run("other" + i, now, now + 60000);
    sql
      .prepare(
        "INSERT INTO seo_budget_calls(id,run_id,month_jst,request_sha256,reserved_micros,created_at,status) VALUES(?,?,'2026-10',?,900000,?,'complete')",
      )
      .run("other" + i, "other" + i, "b".repeat(64), now);
  }
  const before = sql.prepare("SELECT * FROM seo_budget_calls").all();
  expect(
    (
      await request(id, "claim", {
        baseSha,
        files,
        ...(deepseekProfile ? { generationOutput: 2 } : {}),
        ...(japaneseOnly ? { editorialScope: 2 } : {}),
      })
    ).status,
  ).toBe("skipped");
  expect(
    JSON.parse(objects.get(`seo-editorial/${id}/eligibility-preflight.json`)!)
      .reasons,
  ).toContain("monthly_budget_insufficient");
  expect(claim).not.toHaveBeenCalled();
  expect(sql.prepare("SELECT * FROM seo_budget_calls").all()).toEqual(before);
});

it("skips articles without external factual candidates before lock, budget or model and advances naturally", async () => {
  env.SEO_RESEARCH_ENABLED = "true";
  const started = await start([
    candidate,
    { ...candidate, url: "https://asv.acecore.net/stories/next/" },
  ]);
  const id = started.jobId!;
  await request(id);
  files[0].content = files[0].content.replace(
    "Original body with [reference](https://example.org/guide).",
    "エースサーバーはJava版・統合版のどちらでも遊べる公開サーバーです。",
  );
  expect(
    await request(id, "claim", {
      baseSha,
      files,
      ...(deepseekProfile ? { generationOutput: 2 } : {}),
      ...(japaneseOnly ? { editorialScope: 2 } : {}),
    }),
  ).toEqual({
    status: "skipped",
  });
  expect(claim).not.toHaveBeenCalled();
  expect(mocks.infer).not.toHaveBeenCalled();
  expect(sql.prepare("SELECT count(*) n FROM seo_budget_calls").get()!.n).toBe(
    0,
  );
  expect(row().candidate_index).toBe(1);
  const saved = JSON.parse(
    objects.get(`seo-editorial/${id}/eligibility-preflight.json`)!,
  );
  expect(saved.reasons).toContain("no_external_factual_claim");
  expect(saved.recovery).toBe(2);
  expect(saved.discoveryPolicy).toBe(5);
  expect(saved.limits.maximumMicros).toBe(1249533);
});

describe("read-only editorial report", () => {
  it("returns closed nullable fields for absent runs and rejects malformed IDs before reading", async () => {
    const missing = await editorialReport(env, { runId });
    expect(missing).toEqual({
      status: "not_found",
      phase: null,
      reason: null,
      reservedMicros: null,
      monthReservedMicros: null,
      monthLimitMicros: null,
      runLimitMicros: 1250000,
      articleKey: null,
      prUrl: null,
    });
    const prepare = vi.spyOn(env.CMS_AI_DB, "prepare");
    for (const input of [
      { runId: "secret/raw-error" },
      { runId, extra: true },
      [],
      null,
    ])
      expect(await editorialReport(env, input)).toEqual({
        ...missing,
        status: "unresolved",
        reason: "unknown",
      });
    expect(prepare).not.toHaveBeenCalled();
  });
  it("reads an expired pending run without expiration/callback mutation or invented run cost", async () => {
    await startEditorial(env, {
      runId,
      deadline: now + 60000,
      candidates: [candidate],
    });
    clock.mockReturnValue(now + 120000);
    const before = sql.prepare("SELECT * FROM seo_editorial_runs").get();
    const calls = complete.mock.calls.length;
    expect(await editorialReport(env, { runId })).toMatchObject({
      status: "pending",
      phase: null,
      reason: null,
      reservedMicros: null,
      monthReservedMicros: 0,
      monthLimitMicros: 14600000,
      runLimitMicros: 1250000,
    });
    expect(sql.prepare("SELECT * FROM seo_editorial_runs").get()).toEqual(
      before,
    );
    expect(complete.mock.calls.length).toBe(calls);
    expect(mocks.infer).not.toHaveBeenCalled();
  });
  it("reports confirmed insufficient from durable receipts and retains reservations without callbacks", async () => {
    const { jobId, body } = await insufficientOffer();
    await request(jobId, "research-reject", body);
    const before = sql.prepare("SELECT * FROM seo_budget_calls").all();
    const callbacks = complete.mock.calls.length;
    const calls = (fetch as any).mock.calls.length;
    const report = await editorialReport(env, { runId });
    expect(report).toMatchObject({
      status: "research_rejected",
      phase: "plan",
      reason: "confirmed_insufficient",
      reservedMicros: before.reduce(
        (sum, b) => sum + Number(b.reserved_micros),
        0,
      ),
      monthLimitMicros: 14600000,
      runLimitMicros: 1250000,
      prUrl: null,
    });
    expect(Object.keys(report).sort()).toEqual(
      [
        "status",
        "phase",
        "reason",
        "reservedMicros",
        "monthReservedMicros",
        "monthLimitMicros",
        "runLimitMicros",
        "articleKey",
        "prUrl",
      ].sort(),
    );
    expect(sql.prepare("SELECT * FROM seo_budget_calls").all()).toEqual(before);
    expect(complete.mock.calls.length).toBe(callbacks);
    expect((fetch as any).mock.calls.length).toBe(calls);
  });
  it("reports an ordinary failure as unknown without forwarding raw diagnostics", async () => {
    await startEditorial(env, {
      runId,
      deadline: now + 60000,
      candidates: [candidate],
    });
    sql.exec("UPDATE seo_editorial_runs SET status='unresolved'");
    expect(await editorialReport(env, { runId })).toMatchObject({
      status: "unresolved",
      reason: "unknown",
      phase: null,
      reservedMicros: null,
    });
    vi.spyOn(env.CMS_AI_DB, "prepare").mockImplementation(() => {
      throw Error("private credential diagnostic");
    });
    const failed = await editorialReport(env, { runId });
    expect(failed).toMatchObject({
      status: "unresolved",
      reason: "unknown",
      reservedMicros: null,
      monthReservedMicros: null,
      monthLimitMicros: null,
    });
    expect(JSON.stringify(failed)).not.toContain("private");
  });
});

it("report preserves legacy run ceiling, sums all reservation states and anchors month to the run", async () => {
  const created = Date.parse("2026-09-30T14:59:00Z");
  sql
    .prepare(
      "INSERT INTO seo_editorial_runs(run_id,budget_run_id,input_sha256,deadline,candidates_json,status,article_key,pr_url,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
    )
    .run(
      runId,
      "legacy-budget",
      "hash",
      created + 60000,
      "[]",
      "draft_pr",
      "portal:article.md",
      "https://github.com/acecore-systems/aceserver-portal/pull/999",
      created,
    );
  sql
    .prepare(
      "INSERT INTO seo_budget_runs(id,article_key,created_at,deadline,run_limit_micros) VALUES(?,?,?,?,?)",
    )
    .run(
      "legacy-budget",
      "portal:article.md",
      created,
      created + 60000,
      1000000,
    );
  for (const [i, status] of ["reserved", "complete", "unresolved"].entries())
    sql
      .prepare(
        "INSERT INTO seo_budget_calls(id,run_id,month_jst,request_sha256,reserved_micros,status,created_at) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        "call-" + i,
        "legacy-budget",
        "2026-09",
        "hash",
        100,
        status,
        created,
      );
  expect(await editorialReport(env, { runId })).toEqual({
    status: "draft_pr",
    phase: null,
    reason: null,
    reservedMicros: 300,
    monthReservedMicros: 300,
    monthLimitMicros: 7000000,
    runLimitMicros: 1000000,
    articleKey: "portal:article.md",
    prUrl: "https://github.com/acecore-systems/aceserver-portal/pull/999",
  });
});

describe("fallback coordinator protocol 1", () => {
  const trial = (ordinal = 1, previousReceiptSha256: string | null = null) => ({
    version: 1 as const,
    rootRunId: runId,
    ordinal,
    previousReceiptSha256,
  });
  const nextId = "editorial-00000000-0000-4000-8000-000000000002";
  async function firstRejected() {
    env.SEO_RESEARCH_ENABLED = "true";
    expect(
      (
        await startEditorial(
          env,
          { runId, deadline: now + 20 * 60000, candidates: [candidate] },
          trial(),
        )
      ).status,
    ).toBe("started");
    const { jobId, body } = await insufficientOffer();
    return request(jobId, "research-reject", body);
  }
  it("keeps the previous receipt/job/calls unchanged and starts one distinct single-language attempt", async () => {
    const rejected = await firstRejected();
    const before = {
      receipt: sql.prepare("SELECT * FROM seo_research_rejections").all(),
      jobs: sql.prepare("SELECT * FROM seo_editorial_jobs").all(),
      calls: sql.prepare("SELECT * FROM seo_budget_calls").all(),
    };
    const next = {
      runId: nextId,
      deadline: now + 20 * 60000,
      candidates: [
        {
          site: "wiki",
          url: "https://asv-wiki.acecore.net/article/example/",
          reason: "test",
        },
      ],
    };
    const started = await startEditorial(
      env,
      next,
      trial(2, rejected.receiptSha256),
    );
    expect(started.status).toBe("started");
    expect(
      await startEditorial(env, next, trial(2, rejected.receiptSha256)),
    ).toEqual(started);
    expect(mocks.dispatch).toHaveBeenCalledTimes(2);
    mocks.identity = {
      site: seoSite("wiki")!.site,
      repository: seoSite("wiki")!.site.repository,
      runId: "200",
      workflowSha: baseSha,
    };
    files = [
      {
        path: "poc/astro-sveltia/src/content/wiki/example.md",
        content: files[0].content,
      },
    ];
    await request(started.jobId!);
    expect(
      (
        await request(started.jobId!, "claim", {
          baseSha,
          files,
          ...(deepseekProfile ? { generationOutput: 2 } : {}),
          ...(japaneseOnly ? { editorialScope: 2 } : {}),
        })
      ).status,
    ).toBe("claimed");
    expect(
      sql
        .prepare(
          "SELECT maximum_micros FROM seo_fallback_preflights WHERE job_id=?",
        )
        .get(started.jobId!)!.maximum_micros,
    ).toBe(525330);
    expect(sql.prepare("SELECT * FROM seo_research_rejections").all()).toEqual(
      before.receipt,
    );
    expect(
      sql.prepare("SELECT * FROM seo_editorial_jobs WHERE run_id=?").all(runId),
    ).toEqual(before.jobs);
    expect(sql.prepare("SELECT * FROM seo_budget_calls").all()).toEqual(
      before.calls,
    );
    const budgetRun = String(
      sql
        .prepare("SELECT budget_run_id FROM seo_editorial_runs WHERE run_id=?")
        .get(nextId)!.budget_run_id,
    );
    const budget = new SeoBudget(env.CMS_AI_DB);
    await budget.reserve(
      budgetRun,
      "seo-00000000-0000-4000-8000-000000000080",
      "aceserver-wiki:" + files[0].path,
      "a".repeat(64),
      1000000,
      now,
      now + 20 * 60000,
      2,
    );
    await expect(
      budget.reserve(
        budgetRun,
        "seo-00000000-0000-4000-8000-000000000081",
        "aceserver-wiki:" + files[0].path,
        "a".repeat(64),
        250000,
        now,
        now + 20 * 60000,
        2,
      ),
    ).rejects.toThrow("seo_fallback_budget_exhausted");
    await expect(
      budget.reserve(
        budgetRun,
        "seo-00000000-0000-4000-8000-000000000082",
        "aceserver-wiki:" + files[0].path,
        "a".repeat(64),
        1,
        now + 20 * 60000,
        now + 21 * 60000,
        2,
      ),
    ).rejects.toThrow();
    expect(
      sql
        .prepare("SELECT count(*) n FROM seo_budget_calls WHERE run_id=?")
        .get(budgetRun)!.n,
    ).toBe(1);
  });
  it("skips a second nine-language article before claim or paid AI when the full bound no longer fits", async () => {
    const rejected = await firstRejected();
    const started = await startEditorial(
      env,
      {
        runId: nextId,
        deadline: now + 20 * 60000,
        candidates: [
          { ...candidate, url: candidate.url.replace("example", "second") },
        ],
      },
      trial(2, rejected.receiptSha256),
    );
    await request(started.jobId!);
    files = files.map((f) => ({
      ...f,
      path: f.path.replace("example", "second"),
      content: f.content.replace(
        "translationOf: example",
        "translationOf: second",
      ),
    }));
    expect(
      (
        await request(started.jobId!, "claim", {
          baseSha,
          files,
          ...(deepseekProfile ? { generationOutput: 2 } : {}),
          ...(japaneseOnly ? { editorialScope: 2 } : {}),
        })
      ).status,
    ).toBe("skipped");
    expect((await editorialStatus(env, { runId: nextId })).status).toBe(
      "no_eligible_article",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(
        objects.get(
          "seo-editorial/" + started.jobId + "/eligibility-preflight.json",
        )!,
      ).reasons,
    ).toContain("shared_budget_insufficient");
  });
  it.each(["unknown", "hash", "deadline", "duplicate-article", "old"])(
    "denies unsafe continuation: %s",
    async (kind) => {
      let receipt = "a".repeat(64);
      if (kind === "unknown") {
        env.SEO_RESEARCH_ENABLED = "true";
        await startEditorial(
          env,
          { runId, deadline: now + 20 * 60000, candidates: [candidate] },
          trial(),
        );
      } else if (kind === "old") {
        const offer = await insufficientOffer();
        receipt = (await request(offer.jobId, "research-reject", offer.body))
          .receiptSha256;
      } else receipt = (await firstRejected()).receiptSha256;
      const result = await startEditorial(
        env,
        {
          runId: nextId,
          deadline: now + (kind === "deadline" ? 21 : 20) * 60000,
          candidates: [
            {
              ...candidate,
              url:
                kind === "duplicate-article"
                  ? candidate.url.replace("/en/", "/fr/")
                  : candidate.url.replace("example", "second"),
            },
          ],
        },
        trial(2, kind === "hash" ? "b".repeat(64) : receipt),
      );
      expect(result.status).toBe("unresolved");
      expect(
        sql
          .prepare(
            "SELECT count(*) n FROM seo_fallback_attempts WHERE ordinal=2",
          )
          .get()!.n,
      ).toBe(0);
    },
  );
});

it("commits new claiming state before coordinator re-enters the CMS proof, then records claim without a model call", async () => {
  const { reconsiderationProof } =
    await import("../src/seo-reconsideration.ts");
  const offer = await insufficientOffer();
  expect(
    (await request(offer.jobId, "research-reject", offer.body)).status,
  ).toBe("research_rejected");
  // Build a historical v1 fixture snapshot, before testing the new request path.
  // No production UPDATE/DELETE path is used to downgrade a saved contract.
  const schema = sql
    .prepare(
      "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END",
    )
    .all() as any[];
  const records = schema
    .filter((x) => x.type === "table")
    .map((t) => ({
      name: t.name,
      rows: sql
        .prepare(`SELECT * FROM ${t.name}`)
        .all()
        .filter(
          (r) => t.name !== "seo_plan_contracts" || r.job_id !== offer.jobId,
        ),
    }));
  const historical = new DatabaseSync(":memory:");
  for (const item of schema.filter((x) => x.type !== "trigger"))
    historical.exec(item.sql);
  for (const t of records)
    for (const row of t.rows) {
      const keys = Object.keys(row);
      historical
        .prepare(
          `INSERT INTO ${t.name}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`,
        )
        .run(...Object.values(row));
    }
  for (const item of schema.filter((x) => x.type === "trigger"))
    historical.exec(item.sql);
  sql.close();
  sql = historical;
  const old = sql
    .prepare("SELECT * FROM seo_editorial_jobs WHERE id=?")
    .get(offer.jobId)!;
  const next = "editorial-00000000-0000-4000-8000-000000000099";
  const started = await startEditorial(env, {
    runId: next,
    deadline: now + 20 * 60000,
    candidates: [candidate],
  });
  await request(started.jobId!);
  const before = sql.prepare("SELECT * FROM seo_budget_calls").all();
  mocks.workflow.mockResolvedValue(true);
  claim.mockImplementationOnce(async (v: any) => {
    expect(v.runId).toBe(next);
    expect(
      sql
        .prepare(
          "SELECT status,claim_recorded FROM seo_editorial_jobs WHERE id=?",
        )
        .get(started.jobId!),
    ).toEqual({ status: "claiming", claim_recorded: 0 });
    expect(
      await reconsiderationProof(env, {
        runId,
        articleKey: v.articleKey,
        newRunId: next,
      }),
    ).toMatchObject({
      status: "eligible",
      fromPlan: 1,
      toPlan: 2,
      newRunId: next,
    });
    return { status: "claimed" };
  });
  expect(
    (
      await request(started.jobId!, "claim", {
        baseSha,
        files,
        ...(deepseekProfile ? { generationOutput: 2 } : {}),
        ...(japaneseOnly ? { editorialScope: 2 } : {}),
      })
    ).status,
  ).toBe("claimed");
  expect(
    sql
      .prepare(
        "SELECT status,claim_recorded FROM seo_editorial_jobs WHERE id=?",
      )
      .get(started.jobId!),
  ).toEqual({ status: "claimed", claim_recorded: 1 });
  expect(sql.prepare("SELECT * FROM seo_budget_calls").all()).toEqual(before);
  expect(
    sql.prepare("SELECT * FROM seo_editorial_jobs WHERE id=?").get(offer.jobId),
  ).toEqual(old);
  expect(mocks.infer).not.toHaveBeenCalled();
});

it("rejects an old runner before any AI for the new generation contract", async () => {
  deepseekProfile = true;
  env.SEO_AI_MODEL = "muse-ember-1.0";
  now = Date.parse("2026-11-03T01:00:00Z");
  clock.mockReturnValue(now);
  env.SEO_RESEARCH_ENABLED = "true";
  const id = await inspecting();
  expect((await request(id, "claim", { baseSha, files })).status).toBe(
    "unresolved",
  );
  expect(mocks.infer).not.toHaveBeenCalled();
  expect(claim).not.toHaveBeenCalled();
  expect(sql.prepare("SELECT count(*) n FROM seo_budget_calls").get()!.n).toBe(
    0,
  );
});
it("reports generation after research when output is unresolved without changing stored outcomes", async () => {
  const id = await inspecting();
  sql
    .prepare("UPDATE seo_editorial_jobs SET generation_started=1 WHERE id=?")
    .run(id);
  const before = sql.prepare("SELECT * FROM seo_editorial_jobs").all();
  expect(await editorialReport(env, { runId })).toMatchObject({
    phase: "generation",
  });
  expect(sql.prepare("SELECT * FROM seo_editorial_jobs").all()).toEqual(before);
});

it.each([undefined, 1, 3])(
  "Japanese scope refuses a missing or mismatched runner handshake: %s",
  async (scope) => {
    japaneseOnly = true;
    files = files.slice(0, 1);
    const jobId = await inspecting();
    expect((await request(jobId)).policy.editorialScope).toBe(2);
    expect(
      (
        await request(jobId, "claim", {
          baseSha,
          files,
          ...(scope === undefined ? {} : { editorialScope: scope }),
        })
      ).status,
    ).toBe("unresolved");
    expect(claim).not.toHaveBeenCalled();
    expect(mocks.infer).not.toHaveBeenCalled();
    expect(
      sql.prepare("SELECT count(*) n FROM seo_budget_calls").get()!.n,
    ).toBe(0);
  },
);
it("Japanese scope refuses locale material in a canonical-only claim", async () => {
  japaneseOnly = true;
  const jobId = await inspecting();
  expect(
    (await request(jobId, "claim", { baseSha, files, editorialScope: 2 }))
      .status,
  ).toBe("unresolved");
  expect(claim).not.toHaveBeenCalled();
  expect(mocks.infer).not.toHaveBeenCalled();
});
it("historical job cannot be claimed with the Japanese-only runner contract", async () => {
  const jobId = await inspecting();
  expect((await request(jobId)).policy.editorialScope).toBe(1);
  expect(
    (await request(jobId, "claim", { baseSha, files, editorialScope: 2 }))
      .status,
  ).toBe("unresolved");
  expect(claim).not.toHaveBeenCalled();
});

function scopeBlocker(input: any, path: string) {
  const before = expandSharedText({
    shared: input.shared,
    files: input.originals,
  }).find((f) => f.path === path)!;
  const after = expandSharedText({
    shared: input.shared,
    files: input.files,
  }).find((f) => f.path === path)!;
  return {
    kind: "uncertain",
    originalQuote: before.content.slice(0, 32),
    finalQuote: after.content.slice(0, 32),
    explanation: "条件保持を確認できないという模擬応答",
  };
}

it("keeps an existing v3 job readable and rejects every runner mutation without changing records or charging", async () => {
  const jobId = "00000000-0000-4000-8000-000000000003";
  const deadline = now + 20 * 60000;
  const digest = await sha256(
    JSON.stringify({ deadline, candidates: [candidate] }),
  );
  sql
    .prepare(
      "INSERT INTO seo_editorial_runs(run_id,budget_run_id,input_sha256,deadline,candidates_json,created_at) VALUES(?,?,?,?,?,?)",
    )
    .run(
      runId,
      "seo-00000000-0000-4000-8000-000000000005",
      digest,
      deadline,
      JSON.stringify([candidate]),
      now,
    );
  sql.exec("BEGIN");
  sql
    .prepare(
      "INSERT INTO seo_haiku_job_models VALUES(?,3,'claude-haiku-5-5','gpt-6-luna')",
    )
    .run(jobId);
  sql
    .prepare("INSERT INTO seo_generation_contracts VALUES(?,2,48000,'high')")
    .run(jobId);
  sql
    .prepare(
      "INSERT INTO seo_editorial_jobs(id,run_id,site_id,candidate_index,github_run_id,status) VALUES(?,?,?,0,?,'claimed')",
    )
    .run(jobId, runId, "aceserver-portal", "100");
  sql
    .prepare("UPDATE seo_editorial_runs SET job_id=? WHERE run_id=?")
    .run(jobId, runId);
  const budgetId = "seo-00000000-0000-4000-8000-000000000005";
  const oldCall = "seo-00000000-0000-4000-8000-000000000006";
  sql
    .prepare("UPDATE seo_editorial_jobs SET call_id=? WHERE id=?")
    .run(oldCall, jobId);
  sql
    .prepare(
      "INSERT INTO seo_budget_runs(id,article_key,created_at,deadline) VALUES(?,?,?,?)",
    )
    .run(budgetId, "portal:article", now, deadline);
  sql
    .prepare(
      "INSERT INTO seo_haiku_model_calls(call_id,job_id,phase,model,request_sha256,budget_run_id) VALUES(?,?,'generation','claude-haiku-5-5',?,?)",
    )
    .run(oldCall, jobId, "b".repeat(64), budgetId);
  sql
    .prepare(
      "INSERT INTO seo_budget_calls(id,run_id,month_jst,request_sha256,reserved_micros,created_at) VALUES(?,?,?,?,?,?)",
    )
    .run(oldCall, budgetId, "2026-10", "b".repeat(64), 10, now);
  sql.exec("COMMIT");
  const before = {
    job: sql.prepare("SELECT * FROM seo_editorial_jobs WHERE id=?").get(jobId),
    profile: sql
      .prepare("SELECT * FROM seo_haiku_job_models WHERE job_id=?")
      .get(jobId),
    run: sql
      .prepare("SELECT * FROM seo_editorial_runs WHERE run_id=?")
      .get(runId),
    calls: sql.prepare("SELECT * FROM seo_budget_calls").all(),
    audit: sql.prepare("SELECT * FROM seo_haiku_model_calls").all(),
  };
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  expect((await request(jobId)).job.id).toBe(jobId);
  for (const operation of [
    "claim",
    "research",
    "review",
    "propose",
    "publish",
    "finish",
    "skip",
    "unresolved",
  ]) {
    const result = await request(jobId, operation, {});
    expect(result).toEqual({ status: "retired", reason: "seo_haiku_retired" });
  }
  expect(
    await startEditorial(env, { runId, deadline, candidates: [candidate] }),
  ).toEqual({ status: "retired", reason: "seo_haiku_retired" });
  const { startReviewContinuation } = await import("../src/seo-editorial.ts");
  expect(
    await startReviewContinuation(env, {
      oldRunId: runId,
      runId: "editorial-00000000-0000-4000-8000-000000000099",
      deadline,
      manifestSha256: "a".repeat(64),
    }),
  ).toEqual({ status: "retired", reason: "seo_haiku_retired" });
  clock.mockReturnValue(deadline + 1);
  expect((await editorialStatus(env, { runId })).status).toBe("pending");
  expect(
    sql.prepare("SELECT * FROM seo_editorial_jobs WHERE id=?").get(jobId),
  ).toEqual(before.job);
  expect(
    sql.prepare("SELECT * FROM seo_haiku_job_models WHERE job_id=?").get(jobId),
  ).toEqual(before.profile);
  expect(
    sql.prepare("SELECT * FROM seo_editorial_runs WHERE run_id=?").get(runId),
  ).toEqual(before.run);
  expect(sql.prepare("SELECT * FROM seo_budget_calls").all()).toEqual(
    before.calls,
  );
  expect(sql.prepare("SELECT * FROM seo_haiku_model_calls").all()).toEqual(
    before.audit,
  );
  expect(fetcher).not.toHaveBeenCalled();
  expect(mocks.infer).not.toHaveBeenCalled();
});

it("fails closed before persisting or dispatching a new SEO run with an unsupported selection", async () => {
  env.SEO_SEARCH_PROVIDER = "parallel-free";
  const editorialModel = selection.features["seo.editorial"];
  const originalModel = editorialModel.api_model_id;
  try {
    editorialModel.api_model_id = "fixture-unsupported-model";
    expect(await start([candidate])).toEqual({ status: "unresolved" });
    expect(
      sql.prepare("SELECT COUNT(*) n FROM seo_editorial_runs").get()?.n,
    ).toBe(0);
    expect(
      sql.prepare("SELECT COUNT(*) n FROM seo_budget_calls").get()?.n,
    ).toBe(0);
    expect(mocks.workflow).not.toHaveBeenCalled();
  } finally {
    editorialModel.api_model_id = originalModel;
  }
});
