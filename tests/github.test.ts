import { generateKeyPairSync } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppEnv } from "../src/env.ts";
import {
  dispatchCmsAiJob,
  seoRepositoryReader,
  seoPublicationAbsent,
} from "../src/github.ts";
import type { Job } from "../src/models.ts";
import { getSiteById } from "../src/sites.ts";

describe("GitHub App authentication", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the Store key when bound, even if the legacy key is invalid", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { format: "pem", type: "pkcs1" },
      publicKeyEncoding: { format: "pem", type: "spki" },
    });
    const get = vi.fn().mockResolvedValue(privateKey);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith("/access_tokens")
        ? Response.json({ token: "fixture" }, { status: 201 })
        : new Response(null, { status: 204 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await dispatchCmsAiJob(
      {
        CMS_AI_GITHUB_APP_CLIENT_ID: "test",
        CMS_AI_GITHUB_APP_INSTALLATION_ID: "123456",
        CMS_AI_GITHUB_APP_PRIVATE_KEY: "invalid legacy key",
        CMS_AI_GITHUB_APP_PRIVATE_KEY_STORE: { get },
      } as AppEnv,
      getSiteById("homepage-hatt")!,
      testJob,
    );
    expect(get).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(["empty", "failure"])(
    "fails closed without exposing Store %s",
    async (kind) => {
      const { privateKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: { format: "pem", type: "pkcs1" },
        publicKeyEncoding: { format: "pem", type: "spki" },
      });
      const get =
        kind === "empty"
          ? vi.fn().mockResolvedValue("   ")
          : vi.fn().mockRejectedValue(new Error("SENTINEL_PRIVATE"));
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      await expect(
        dispatchCmsAiJob(
          {
            CMS_AI_GITHUB_APP_CLIENT_ID: "test",
            CMS_AI_GITHUB_APP_INSTALLATION_ID: "123456",
            CMS_AI_GITHUB_APP_PRIVATE_KEY: privateKey,
            CMS_AI_GITHUB_APP_PRIVATE_KEY_STORE: { get },
          } as AppEnv,
          getSiteById("homepage-hatt")!,
          testJob,
        ),
      ).rejects.toMatchObject({
        status: 503,
        message: "CMS AI GitHub Appの設定を確認できません。",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("GitHubが配布するPKCS#1秘密鍵でworkflowを開始できる", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { format: "pem", type: "pkcs1" },
      publicKeyEncoding: { format: "pem", type: "spki" },
    });
    const site = getSiteById("homepage-hatt");
    if (!site) throw new Error("Test site is missing.");

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const authorization = new Headers(init?.headers).get("Authorization");

        if (url.endsWith("/app/installations/123456/access_tokens")) {
          expect(authorization).toMatch(/^Bearer eyJ/);
          const payload = JSON.parse(
            Buffer.from(authorization!.split(".")[1], "base64url").toString(
              "utf8",
            ),
          );
          expect(payload.iss).toBe("Iv-test-client-id");
          expect(JSON.parse(String(init?.body))).toEqual({
            permissions: { actions: "write" },
            repositories: ["homepage-hatt"],
          });
          return Response.json(
            { token: "installation-token" },
            { status: 201 },
          );
        }

        if (
          url.endsWith(
            "/repos/acecore-systems/homepage-hatt/actions/workflows/.github%2Fworkflows%2Fcms-ai.yml/dispatches",
          )
        ) {
          expect(authorization).toBe("Bearer installation-token");
          expect(JSON.parse(String(init?.body))).toEqual({
            inputs: {
              conversation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              job_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            },
            ref: "main",
          });
          return new Response(null, { status: 204 });
        }

        throw new Error(`Unexpected fetch: ${url}`);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await dispatchCmsAiJob(
      {
        CMS_AI_GITHUB_APP_CLIENT_ID: "Iv-test-client-id",
        CMS_AI_GITHUB_APP_INSTALLATION_ID: "123456",
        CMS_AI_GITHUB_APP_PRIVATE_KEY: privateKey,
      } as AppEnv,
      site,
      testJob,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

const testJob: Job = {
  assistantMessage: null,
  branchName: "ai/cms-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  changedPaths: [],
  clarification: null,
  conversationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  createdAt: "2026-08-31T00:00:00.000Z",
  errorMessage: null,
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  instruction: "テスト",
  prUrl: null,
  reasoningEffort: "medium",
  requestedBy: "admin@example.com",
  requestedRole: "admin",
  siteId: "homepage-hatt",
  status: "queued",
  summary: null,
  turnNumber: 1,
  updatedAt: "2026-08-31T00:00:00.000Z",
};

describe("SEO authenticated public repository reader", () => {
  afterEach(() => vi.unstubAllGlobals());
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { format: "pem", type: "pkcs1" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });
  const env = {
    CMS_AI_GITHUB_APP_CLIENT_ID: "test",
    CMS_AI_GITHUB_APP_INSTALLATION_ID: "123456",
    CMS_AI_GITHUB_APP_PRIVATE_KEY: privateKey,
  } as AppEnv;
  const site = getSiteById("homepage-hatt")!;
  const url =
    "https://api.github.com/repos/acecore-systems/homepage-hatt/commits/main";
  it("checks current refs and all-state PRs with read-only credentials, rejecting nonempty, unknown and paginated results", async () => {
    const job = "11111111-1111-4111-8111-111111111111";
    for (const kind of ["empty", "ref", "closed-pr", "unknown", "pages"]) {
      const requests: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const current = String(input);
          if (current.endsWith("/access_tokens")) {
            expect(JSON.parse(String(init?.body)).permissions).toEqual({
              contents: "read",
              pull_requests: "read",
            });
            return Response.json({
              token: "fixture",
              permissions: { contents: "read", pull_requests: "read" },
            });
          }
          requests.push(current);
          expect(init?.method).toBe("GET");
          const refs = current.includes("matching-refs");
          expect(
            refs
              ? current.endsWith("/git/matching-refs/heads/codex/seo-" + job)
              : new URL(current).searchParams.get("state") === "all",
          ).toBe(true);
          return Response.json(
            kind === "unknown"
              ? {}
              : (kind === "ref" && refs) || (kind === "closed-pr" && !refs)
                ? [{ state: "closed" }]
                : [],
            {
              headers: {
                "x-ratelimit-limit": "5000",
                "x-ratelimit-remaining": "4900",
                ...(kind === "pages"
                  ? { link: '<https://api.github.com/next>; rel="next"' }
                  : {}),
              },
            },
          );
        }),
      );
      expect(
        await seoPublicationAbsent(env, site, job, Date.now() + 60000),
      ).toBe(kind === "empty");
      expect(requests.length).toBeLessThanOrEqual(2);
    }
  });
  function mock(
    status = 200,
    remaining = "4900",
    limit = "5000",
    retryAfter = false,
  ) {
    const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/access_tokens")) {
        expect(JSON.parse(String(init?.body))).toEqual({
          permissions: { contents: "read", pull_requests: "read" },
          repositories: ["homepage-hatt"],
        });
        return Response.json({
          token: "fixture-token",
          permissions: {
            contents: "read",
            pull_requests: "read",
            metadata: "read",
          },
        });
      }
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer fixture-token",
      );
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("manual");
      return new Response("{}", {
        status,
        headers: {
          "x-ratelimit-limit": limit,
          "x-ratelimit-remaining": remaining,
          ...(retryAfter ? { "retry-after": "120" } : {}),
        },
      });
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }
  it("uses one scoped token, fixed authenticated GETs and the 100-read bound", async () => {
    const fn = mock(),
      read = seoRepositoryReader(env, site, Date.now() + 60000);
    for (let i = 0; i < 100; i++) await read(url);
    await expect(read(url)).rejects.toThrow("seo_eligibility_unknown");
    expect(fn).toHaveBeenCalledTimes(101);
  });
  it("rejects every redirect without following the destination", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const fn = mock(status);
      await expect(
        seoRepositoryReader(env, site, Date.now() + 60000)(url),
      ).rejects.toMatchObject({ code: "read_unavailable" });
      expect(fn).toHaveBeenCalledTimes(2);
      expect(fn.mock.calls[1][1]?.redirect).toBe("manual");
    }
  });
  it("rejects other hosts/repos and write routes before credential creation", async () => {
    const fn = mock(),
      read = seoRepositoryReader(env, site, Date.now() + 60000);
    for (const target of [
      "https://evil.example/",
      url.replace("homepage-hatt", "other"),
      url.replace("commits/main", "actions/workflows/a/dispatches"),
    ])
      await expect(read(target)).rejects.toThrow("seo_eligibility_unknown");
    await expect(read(url, { method: "POST" })).rejects.toThrow();
    expect(fn).not.toHaveBeenCalled();
  });
  it("does not fall back to anonymous on auth, rate or missing evidence failure", async () => {
    for (const [status, remaining, limit] of [
      [403, "4900", "5000"],
      [429, "4900", "5000"],
      [200, "605", "5000"],
      [200, "", "5000"],
      [200, "59", "60"],
    ] as const) {
      const fn = mock(status, remaining, limit),
        read = seoRepositoryReader(env, site, Date.now() + 60000);
      await expect(read(url)).rejects.toThrow("seo_eligibility_unknown");
      expect(fn).toHaveBeenCalledTimes(2);
    }
  });
  it("retains a denied token outcome without retry and never reads repository data", async () => {
    for (const status of [401, 403, 422, 500]) {
      const fn = vi.fn(async () =>
        Response.json(
          { message: "SENTINEL_PRIVATE", token: "SENTINEL_TOKEN" },
          { status },
        ),
      );
      vi.stubGlobal("fetch", fn);
      const read = seoRepositoryReader(env, site, Date.now() + 60000);
      const code =
        status === 401
          ? "token_authentication"
          : [403, 422].includes(status)
            ? "token_permission_denied"
            : "token_unavailable";
      await expect(read(url)).rejects.toMatchObject({
        message: "seo_eligibility_unknown",
        code,
      });
      await expect(read(url)).rejects.toMatchObject({
        message: "seo_eligibility_unknown",
        code,
      });
      expect(fn).toHaveBeenCalledTimes(1);
    }
  });
  it("rejects missing, write, or unrelated token permissions", async () => {
    for (const permissions of [
      undefined,
      { contents: "write", pull_requests: "read" },
      { contents: "read", pull_requests: "read", actions: "write" },
      { contents: "read" },
    ]) {
      const fn = vi.fn(async () =>
        Response.json({ token: "SENTINEL_TOKEN", permissions }),
      );
      vi.stubGlobal("fetch", fn);
      await expect(
        seoRepositoryReader(env, site, Date.now() + 60000)(url),
      ).rejects.toMatchObject({
        message: "seo_eligibility_unknown",
        code: "token_scope_mismatch",
      });
      expect(fn).toHaveBeenCalledTimes(1);
    }
  });
  it("reports only bounded 403 signals without paths, credentials or header values", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const [path, route, exhausted, retryAfter] of [
        ["commits/main", "main", false, false],
        ["git/trees/" + "a".repeat(40) + "?recursive=1", "tree", true, false],
        ["git/blobs/" + "b".repeat(40), "blob", false, true],
        [
          "git/matching-refs/heads/codex/seo-" + "c".repeat(36),
          "refs",
          false,
          false,
        ],
        ["pulls?head=private", "pulls", false, false],
        ["pulls/123", "pull", false, false],
        ["pulls/123/files?page=1", "pull_files", true, true],
      ] as const) {
        warn.mockClear();
        const fn = mock(403, exhausted ? "0" : "4900", "5000", retryAfter);
        await expect(
          seoRepositoryReader(
            env,
            site,
            Date.now() + 60000,
          )(url.replace("commits/main", path)),
        ).rejects.toMatchObject({ code: "read_forbidden" });
        expect(fn).toHaveBeenCalledTimes(2);
        expect(warn.mock.calls).toEqual([
          [
            JSON.stringify({
              event: "seo_repository_read_unavailable",
              stage: "repository_fetch",
              route,
              exhausted,
              retryAfter,
              code: "read_forbidden",
            }),
          ],
        ]);
      }
    } finally {
      warn.mockRestore();
    }
  });
  it("distinguishes fixed read permission and rate diagnostics without response values", async () => {
    for (const [status, remaining, limit, code] of [
      [401, "4900", "5000", "read_authentication"],
      [403, "4900", "5000", "read_forbidden"],
      [429, "4900", "5000", "rate_insufficient"],
      [200, "", "5000", "rate_evidence_missing"],
      [200, "605", "5000", "rate_insufficient"],
      [500, "4900", "5000", "read_unavailable"],
    ] as const) {
      mock(status, remaining, limit);
      await expect(
        seoRepositoryReader(env, site, Date.now() + 60000)(url),
      ).rejects.toMatchObject({ message: "seo_eligibility_unknown", code });
    }
  });
});

describe("SEO completed workflow read", () => {
  afterEach(() => vi.unstubAllGlobals());
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { format: "pem", type: "pkcs1" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });
  const env = {
    CMS_AI_GITHUB_APP_CLIENT_ID: "test",
    CMS_AI_GITHUB_APP_INSTALLATION_ID: "123456",
    CMS_AI_GITHUB_APP_PRIVATE_KEY: privateKey,
  } as AppEnv;
  const site = getSiteById("homepage-hatt")!;
  it.each([
    "success",
    "in_progress",
    "wrong_sha",
    "wrong_repo",
    "wrong_path",
    "wrong_id",
    "wrong_event",
    "wrong_branch",
    "failure",
    "expected-failure",
    "unexpected-success",
    "unavailable",
    "scope",
  ])(
    "fails closed unless pinned workflow completed successfully: %s",
    async (kind) => {
      const { seoWorkflowCompleted } = await import("../src/github.ts");
      const fetcher = vi.fn(async (url: any, init: any) => {
        if (String(url).endsWith("/access_tokens")) {
          expect(JSON.parse(init.body)).toEqual({
            permissions: { actions: "read" },
            repositories: ["homepage-hatt"],
          });
          return Response.json({
            token: "fixture",
            permissions: {
              actions: kind === "scope" ? "write" : "read",
              metadata: "read",
            },
          });
        }
        expect(String(url)).toBe(
          "https://api.github.com/repos/acecore-systems/homepage-hatt/actions/runs/123",
        );
        expect(init.method).toBe("GET");
        expect(init.redirect).toBe("manual");
        expect(init.signal).toBeDefined();
        if (kind === "unavailable") return new Response(null, { status: 503 });
        return Response.json({
          id: kind === "wrong_id" ? 124 : 123,
          status: kind === "in_progress" ? "in_progress" : "completed",
          conclusion: ["failure", "expected-failure"].includes(kind)
            ? "failure"
            : "success",
          event: kind === "wrong_event" ? "push" : "workflow_dispatch",
          path:
            kind === "wrong_path"
              ? "other"
              : ".github/workflows/seo-content.yml",
          head_branch: kind === "wrong_branch" ? "other" : "main",
          head_sha: kind === "wrong_sha" ? "b".repeat(40) : "a".repeat(40),
          repository: {
            full_name: kind === "wrong_repo" ? "other" : site.repository,
          },
        });
      });
      vi.stubGlobal("fetch", fetcher);
      const promise = seoWorkflowCompleted(
        env,
        site,
        "123",
        "a".repeat(40),
        Date.now() + 15000,
        ["expected-failure", "unexpected-success"].includes(kind)
          ? "failure"
          : "success",
      );
      if (kind === "scope") await expect(promise).rejects.toThrow();
      else
        expect(await promise).toBe(
          ["success", "expected-failure"].includes(kind),
        );
      expect(fetcher).toHaveBeenCalledTimes(kind === "scope" ? 1 : 2);
    },
  );
});

describe("continuation read-token transient bound", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { format: "pem", type: "pkcs1" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });
  const env = {
    CMS_AI_GITHUB_APP_CLIENT_ID: "test",
    CMS_AI_GITHUB_APP_INSTALLATION_ID: "123456",
    CMS_AI_GITHUB_APP_PRIVATE_KEY: privateKey,
  } as AppEnv;
  const site = getSiteById("homepage-hatt")!;
  it.each([
    "522",
    "network",
    "401",
    "403",
    "422",
    "twice",
    "network-then-522",
    "expired",
    "opt-out",
  ])("bounds token requests for %s", async (kind) => {
    const { seoWorkflowCompleted } = await import("../src/github.ts");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    let tokens = 0,
      gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        if (String(url).endsWith("/access_tokens")) {
          tokens++;
          if (tokens === 1) {
            if (kind === "expired") clock.mockReturnValue(now + 60000);
            if (kind.startsWith("network"))
              throw new TypeError("private network error");
            return new Response(null, {
              status: ["401", "403", "422"].includes(kind) ? Number(kind) : 522,
            });
          }
          if (kind === "twice" || kind === "network-then-522")
            return new Response(null, { status: 522 });
          return Response.json({
            token: "fixture",
            permissions: { actions: "read" },
          });
        }
        gets++;
        return Response.json({
          id: 123,
          status: "completed",
          conclusion: "failure",
          event: "workflow_dispatch",
          path: ".github/workflows/seo-content.yml",
          head_branch: site.branch,
          head_sha: "a".repeat(40),
          repository: { full_name: site.repository },
        });
      }),
    );
    const call = seoWorkflowCompleted(
      env,
      site,
      "123",
      "a".repeat(40),
      now + 60000,
      "failure",
      kind !== "opt-out",
    );
    if (["522", "network"].includes(kind)) {
      expect(await call).toBe(true);
      expect(gets).toBe(1);
    } else {
      await expect(call).rejects.toThrow();
      expect(gets).toBe(0);
    }
    expect(tokens).toBe(
      ["401", "403", "422", "expired", "opt-out"].includes(kind) ? 1 : 2,
    );
  });
  it("does not retry a repository GET after obtaining a transient read token", async () => {
    const { seoPublicationAbsent } = await import("../src/github.ts");
    let tokens = 0,
      gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        if (String(url).endsWith("/access_tokens")) {
          tokens++;
          return tokens === 1
            ? new Response(null, { status: 522 })
            : Response.json({
                token: "fixture",
                permissions: { contents: "read", pull_requests: "read" },
              });
        }
        gets++;
        return new Response(null, { status: 522 });
      }),
    );
    await expect(
      seoPublicationAbsent(
        env,
        site,
        "12345678-1234-4234-8234-123456789abc",
        Date.now() + 60000,
        true,
      ),
    ).rejects.toThrow();
    expect(tokens).toBe(2);
    expect(gets).toBe(1);
  });
});

it.each([1, 2, undefined])(
  "continuation retry requires GitHub run_attempt 1: %s",
  async (attempt) => {
    const { seoWorkflowCompleted } = await import("../src/github.ts");
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { format: "pem", type: "pkcs1" },
      publicKeyEncoding: { format: "pem", type: "spki" },
    });
    const env = {
      CMS_AI_GITHUB_APP_CLIENT_ID: "test",
      CMS_AI_GITHUB_APP_INSTALLATION_ID: "123456",
      CMS_AI_GITHUB_APP_PRIVATE_KEY: privateKey,
    } as AppEnv;
    const site = getSiteById("homepage-hatt")!;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) =>
        String(url).endsWith("/access_tokens")
          ? Response.json({
              token: "fixture",
              permissions: { actions: "read" },
            })
          : Response.json({
              id: 123,
              run_attempt: attempt,
              status: "completed",
              conclusion: "failure",
              event: "workflow_dispatch",
              path: ".github/workflows/seo-content.yml",
              head_branch: site.branch,
              head_sha: "a".repeat(40),
              repository: { full_name: site.repository },
            }),
      ),
    );
    try {
      expect(
        await seoWorkflowCompleted(
          env,
          site,
          "123",
          "a".repeat(40),
          Date.now() + 60000,
          "failure",
          true,
          1,
        ),
      ).toBe(attempt === 1);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
