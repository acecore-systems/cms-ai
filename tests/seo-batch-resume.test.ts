import { afterEach, expect, it, vi } from "vitest";
import { resumeEditorialAttempt } from "../src/seo-editorial.ts";
import type { AppEnv } from "../src/env.ts";

const { rerun, canResume, findSubmitted } = vi.hoisted(() => ({
  rerun: vi.fn(),
  canResume: vi.fn(),
  findSubmitted: vi.fn(),
}));
vi.mock("../src/github.ts", async (original) => ({
  ...(await original<typeof import("../src/github.ts")>()),
  rerunSeoEditorialJob: rerun,
}));
vi.mock("../src/seo-batch-provider.ts", async (original) => ({
  ...(await original<typeof import("../src/seo-batch-provider.ts")>()),
  batchCanResume: canResume,
  findSubmittedBatch: findSubmitted,
}));
afterEach(() => vi.restoreAllMocks());

it("polls the durable provider receipt and reruns the same GitHub run only when it can proceed", async () => {
  const runId = "editorial-00000000-0000-4000-8000-000000000001";
  let now = Date.UTC(2026, 11, 6),
    next: number | null = null;
  const deadline = now + 14 * 86_400_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const job = {
    id: "job",
    batch: 1,
    github_run_id: "1234",
    candidate_index: 0,
    site_id: "aceserver-portal",
  };
  const run = {
    status: "pending",
    job_id: job.id,
    deadline,
    candidates_json: JSON.stringify([{ site: "portal" }]),
  };
  const receipt = {
    call_id: "seo-call",
    file_id: "file-123",
    batch_id: "batch_123",
    status: "submitted",
  };
  const env = {
    SEO_EDITORIAL_ENABLED: "true",
    SEO_GENERATION_ENABLED: "true",
    SEO_COORDINATOR: {},
    CMS_AI_DB: {
      prepare(query: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async first() {
                if (query.includes("FROM seo_editorial_runs")) return run;
                if (query.includes("FROM seo_editorial_jobs")) return job;
                if (query.includes("FROM seo_v6_resume_polls"))
                  return next === null ? null : { next_poll_after: next };
                if (query.includes("FROM seo_batch_receipts")) return receipt;
                throw Error("unexpected select");
              },
              async run() {
                if (!query.includes("INSERT INTO seo_v6_resume_polls"))
                  throw Error("unexpected write");
                if (next !== null && next > Number(args[2]))
                  return { meta: { changes: 0 } };
                next = Number(args[1]);
                return { meta: { changes: 1 } };
              },
            };
          },
        };
      },
    },
  } as unknown as AppEnv;

  canResume.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  rerun.mockResolvedValue(true);
  const waiting = await resumeEditorialAttempt(env, { runId });
  expect(waiting).toEqual({
    status: "pending",
    nextPollAfter: now + 15 * 60_000,
  });
  expect(canResume).toHaveBeenCalledExactlyOnceWith(
    env,
    "batch_123",
    "file-123",
    "seo-call",
  );
  expect(rerun).not.toHaveBeenCalled();

  await expect(resumeEditorialAttempt(env, { runId })).resolves.toMatchObject({
    status: "pending",
  });
  expect(canResume).toHaveBeenCalledTimes(1);
  now += 15 * 60_000;
  const concurrent = await Promise.all([
    resumeEditorialAttempt(env, { runId }),
    resumeEditorialAttempt(env, { runId }),
  ]);
  expect(concurrent.map((response) => response.status).sort()).toEqual([
    "pending",
    "resumed",
  ]);
  expect(rerun).toHaveBeenCalledExactlyOnceWith(
    env,
    expect.objectContaining({ repository: "acecore-systems/aceserver-portal" }),
    "1234",
    deadline,
    undefined,
  );

  now += 15 * 60_000;
  receipt.status = "submitting";
  receipt.batch_id = null as unknown as string;
  findSubmitted.mockResolvedValueOnce(null);
  await expect(resumeEditorialAttempt(env, { runId })).resolves.toMatchObject({
    status: "pending",
  });
  expect(rerun).toHaveBeenCalledTimes(1);
});
