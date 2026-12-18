import { generateKeyPairSync } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/env.ts";
import { rerunSeoEditorialJob } from "../src/github.ts";
import { getSiteById } from "../src/sites.ts";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { format: "pem", type: "pkcs1" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});
const env = {
  CMS_AI_GITHUB_APP_CLIENT_ID: "test",
  CMS_AI_GITHUB_APP_INSTALLATION_ID: "123",
  CMS_AI_GITHUB_APP_PRIVATE_KEY: privateKey,
} as AppEnv;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ["success", 12, true, true],
  ["success", 13, true, false],
  ["success", 47, false, true],
  ["success", 48, false, false],
  ["failure", 1, false, false],
  ["startup_failure", 1, false, false],
  ["success", 0, false, false],
] as const)(
  "limits completed runs: %s attempt %s preparing=%s",
  async (conclusion, attempt, preparing, allowed) => {
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/access_tokens"))
          return Response.json({ token: "fixture" });
        if (init?.method === "POST") return new Response(null, { status: 201 });
        return Response.json({
          id: 1234,
          event: "workflow_dispatch",
          head_branch: "main",
          path: ".github/workflows/seo-content.yml",
          status: "completed",
          conclusion,
          run_attempt: attempt,
        });
      },
    );
    vi.stubGlobal("fetch", fetcher);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const testEnv = {
      ...env,
      CMS_AI_DB: {
        prepare: () => ({
          bind: () => ({
            run: async () => ({}),
            first: async () => ({ first_attempt: 11 }),
          }),
        }),
      },
    } as unknown as AppEnv;
    const promise = rerunSeoEditorialJob(
      testEnv,
      getSiteById("aceserver-portal")!,
      "1234",
      Date.now() + 60000,
      preparing ? "call" : undefined,
    );
    if (allowed) await expect(promise).resolves.toBe(true);
    else await expect(promise).rejects.toThrow("seo_batch_resume_stopped");
    expect(
      fetcher.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(allowed ? 2 : 1);
  },
);
