import { expect, it, vi } from "vitest";
import { mergeAfterPagesPreview } from "../runner/merge-after-preview.mjs";

const repository = "example/site";
const sha = "a".repeat(40);
const branch = "ai/cms-example";
const repo = { full_name: repository };
const pr = {
  head: { repo, ref: branch, sha },
  base: { repo, ref: "main" },
  user: { login: "github-actions[bot]" },
  state: "open",
  draft: false,
  mergeable: true,
  mergeable_state: "unstable",
};
const pages = {
  name: "Cloudflare Pages",
  head_sha: sha,
  app: { id: 85455 },
  status: "completed",
  conclusion: "success",
};
const run = (api) =>
  mergeAfterPagesPreview({
    repository,
    prUrl: "https://github.com/example/site/pull/123",
    sha,
    branch,
    base: "main",
    api,
    wait: async () => {},
  });

it("検証したSHAのPages結果を待ち、そのSHAだけをマージする", async () => {
  const api = vi
    .fn()
    .mockResolvedValueOnce(pr)
    .mockResolvedValueOnce({ check_runs: [] })
    .mockResolvedValueOnce(pr)
    .mockResolvedValueOnce({ check_runs: [pages] })
    .mockResolvedValueOnce({ total_count: 0, state: "pending" })
    .mockResolvedValueOnce({ merged: true });
  expect(await run(api)).toEqual({ merged: true });
  expect(api.mock.calls.at(-1)).toEqual([
    "repos/example/site/pulls/123/merge",
    "--method",
    "PUT",
    "-f",
    "sha=" + sha,
    "-f",
    "merge_method=squash",
  ]);
});
it.each([
  [{ ...pr, head: { ...pr.head, sha: "b".repeat(40) } }, pages],
  [{ ...pr, base: { ...pr.base, ref: "other" } }, pages],
  [{ ...pr, draft: true }, pages],
  [{ ...pr, mergeable_state: "blocked" }, pages],
  [pr, { ...pages, app: { id: 7 } }],
  [pr, { ...pages, head_sha: "old" }],
  [pr, { ...pages, conclusion: "failure" }],
])("条件が一致しない場合はマージしない", async (pull, check) => {
  const api = vi.fn(async (path) =>
    path.includes("/check-runs") ? { check_runs: [check] } : pull,
  );
  expect((await run(api)).merged).toBe(false);
  expect(api.mock.calls.some(([path]) => path.endsWith("/merge"))).toBe(false);
});
it("応答が途切れた場合は書き込みを再送せず結果を確認する", async () => {
  const api = vi
    .fn()
    .mockResolvedValueOnce(pr)
    .mockResolvedValueOnce({ check_runs: [pages] })
    .mockResolvedValueOnce({ total_count: 1, state: "success" })
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce({ ...pr, merged: true });
  expect(await run(api)).toEqual({ merged: true });
  expect(
    api.mock.calls.filter(([path]) => path.endsWith("/merge")),
  ).toHaveLength(1);
});
