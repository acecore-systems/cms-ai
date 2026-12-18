import { execFile } from "node:child_process";
import { promisify } from "node:util";

const git = promisify(execFile);

export async function readEditorConfig(workspace, policy) {
  const path = policy.editorConfigPath;
  if (!path || path !== policy.projectRoot + "public/admin/config.yml")
    return null;
  const options = { cwd: workspace, maxBuffer: 128 * 1024, windowsHide: true };
  try {
    // Read the fetched base commit, even when a conversation branch is checked out.
    const ref = "refs/remotes/origin/" + policy.baseBranch + "^{commit}";
    const { stdout } = await git(
      "git",
      ["rev-parse", "--verify", ref],
      options,
    );
    const revision = stdout.trim();
    if (!/^[0-9a-f]{40}$/.test(revision)) return null;
    const { stdout: yaml } = await git(
      "git",
      ["cat-file", "blob", revision + ":" + path],
      options,
    );
    return { path, revision, yaml };
  } catch {
    // An unreadable or oversized reference must not prevent ordinary CMS jobs.
    return null;
  }
}
