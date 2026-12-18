import { expect, it, vi } from "vitest";
import { authenticateRunner } from "../src/oidc.ts";
import { getJob } from "../src/db.ts";
import { handleRunnerRequest } from "../src/runner.ts";
import { getSiteById } from "../src/sites.ts";

vi.mock("../src/oidc.ts", () => ({ authenticateRunner: vi.fn() }));
vi.mock("../src/db.ts", () => ({ getJob: vi.fn() }));

it.each([
  ["homepage-cherry", "editor", "?merge=pages", true],
  ["homepage-cherry", "admin", "?merge=pages", true],
  ["homepage-cherry", "chat", "?merge=pages", false],
  ["homepage-cherry", "editor", "", false],
  ["homepage-hatt", "admin", "?merge=pages", false],
])(
  "サイト・権限・workflow指定からマージ可否を決定する (%s %s %s)",
  async (siteId, role, query, expected) => {
    authenticateRunner.mockResolvedValue({ site: getSiteById(siteId) });
    getJob.mockResolvedValue({ siteId, requestedRole: role });
    const response = await handleRunnerRequest(
      new Request(
        "https://cms.test/runner/jobs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" +
          query,
      ),
      {},
    );
    expect((await response.json()).policy.autoMergeEnabled).toBe(expected);
  },
);
