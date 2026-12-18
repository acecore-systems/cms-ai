import { setTimeout as delay } from "node:timers/promises";

// Only poll the PR created by this job, for the commit the runner validated.
export async function mergeAfterPagesPreview({
  repository,
  prUrl,
  sha,
  branch,
  base,
  api,
  wait = delay,
}) {
  const prefix = "https://github.com/" + repository + "/pull/";
  const number = prUrl.slice(prefix.length);
  if (
    !prUrl.startsWith(prefix) ||
    !/^[1-9]\d*$/.test(number) ||
    !/^[a-f0-9]{40}$/.test(sha)
  ) {
    throw new Error("検証済みのコミットまたはPull Requestを特定できません。");
  }
  const repo = "repos/" + repository;
  const pull = repo + "/pulls/" + number;
  const matches = (pr) =>
    pr.head?.repo?.full_name === repository &&
    pr.head.ref === branch &&
    pr.head.sha === sha &&
    pr.base?.repo?.full_name === repository &&
    pr.base.ref === base &&
    pr.user?.login === "github-actions[bot]";
  for (let attempt = 0; attempt < 60; attempt++) {
    if (attempt) await wait(10000);
    const pr = await api(pull);
    if (!matches(pr))
      return {
        merged: false,
        message: "PRの対象が検証時から変わったため、自動マージを停止しました。",
      };
    if (pr.merged) return { merged: true };
    if (pr.state !== "open" || pr.draft || pr.mergeable === false)
      return {
        merged: false,
        message: "PRの状態または競合を確認してください。",
      };

    const checks = await api(
      repo + "/commits/" + sha + "/check-runs?filter=latest&per_page=100",
    );
    const pages = checks.check_runs.filter(
      (run) =>
        run.head_sha === sha &&
        run.name === "Cloudflare Pages" &&
        run.app?.id === 85455,
    );
    if (
      !pages.length ||
      checks.total_count > checks.check_runs.length ||
      checks.check_runs.some((run) => run.status !== "completed")
    )
      continue;
    if (pages.some((run) => run.conclusion !== "success"))
      return {
        merged: false,
        message:
          "Pagesプレビューが成功しなかったため、自動マージを停止しました。",
      };
    if (
      checks.check_runs.some(
        (run) => !["success", "neutral", "skipped"].includes(run.conclusion),
      )
    ) {
      return {
        merged: false,
        message: "GitHubのチェックが失敗しました。PRを確認してください。",
      };
    }
    if (
      pr.mergeable !== true ||
      !["clean", "unstable"].includes(pr.mergeable_state)
    )
      continue;
    const statuses = await api(repo + "/commits/" + sha + "/status");
    if (statuses.total_count !== 0 && statuses.state !== "success") continue;

    try {
      const result = await api(
        pull + "/merge",
        "--method",
        "PUT",
        "-f",
        "sha=" + sha,
        "-f",
        "merge_method=squash",
      );
      if (result.merged === true) return { merged: true };
    } catch {
      // A successful write can lose its response. Reconcile before reporting.
    }
    const current = await api(pull);
    if (matches(current) && current.merged) return { merged: true };
    return {
      merged: false,
      message:
        "GitHubで自動マージが完了していません。PRのチェックとマージ条件を確認してください。",
    };
  }
  return {
    merged: false,
    message:
      "プレビューまたはマージ条件の確認が時間内に完了しませんでした。PRを確認してください。",
  };
}
