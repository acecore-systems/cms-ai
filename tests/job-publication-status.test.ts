import { expect, it } from "vitest";
import type { Job } from "../src/models.ts";
import { serializeJob } from "../src/user.ts";

const job: Job = {
  attachments: [],
  assistantMessage: "メニューを変更しました。",
  branchName: "ai/cms-example",
  changedPaths: ["src/data/site.ts"],
  clarification: null,
  conversationId: "example",
  createdAt: "",
  errorMessage: null,
  id: "example",
  instruction: "メニューを並べ替えて",
  prUrl: null,
  reasoningEffort: "medium",
  requestedBy: "editor@example.com",
  requestedRole: "editor",
  siteId: "homepage-cherry",
  status: "running",
  summary: "メニューを変更しました。",
  turnNumber: 1,
  updatedAt: "",
};

it.each(["running", "validating"] as const)(
  "%s の間は保存済みの完了文を表示しない",
  (status) => {
    const result = serializeJob({ ...job, status });
    expect(result.assistantMessage).toBeNull();
    expect(result.summary).toContain(status === "running" ? "処理" : "検証");
    expect(result.summary).not.toContain(job.summary);
  },
);

it("PR作成時は変更内容と公開に必要な手順を表示する", () => {
  const prUrl = "https://github.com/example/site/pull/1";
  const result = serializeJob({ ...job, prUrl, status: "pr_created" });
  expect(result.assistantMessage).toContain("公開にはマージとデプロイが必要");
  expect(result.assistantMessage).toContain(job.assistantMessage);
  expect(result.prUrl).toBe(prUrl);
});

it("通常の質問への回答はそのまま表示する", () => {
  const result = serializeJob({ ...job, status: "responded" });
  expect(result.assistantMessage).toBe(job.assistantMessage);
  expect(result.summary).toBe(job.summary);
});
