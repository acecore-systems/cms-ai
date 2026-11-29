import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readEditorConfig } from "../runner/editor-config.mjs";
import { describeEditorConfig } from "../src/editor-config.ts";
import {
  getSiteById,
  isSiteSourcePath,
  isSiteWritablePath,
} from "../src/sites.ts";

const site = getSiteById("homepage-cherry");
const editor = site.cmsEditor;
const policy = {
  projectRoot: "",
  baseBranch: "main",
  editorConfigPath: editor.configPath,
};

it("参照は取得済みの基準ブランチに追随し、作業中の変更と非公開設定を含めない", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cms-editor-config-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "main");
    await mkdir(join(dir, "public/admin"), { recursive: true });
    for (const label of ["教室日誌", "週報"]) {
      await writeFile(
        join(dir, editor.configPath),
        JSON.stringify({
          backend: { secret: "backend-marker" },
          singletons: [
            {
              name: "home",
              label: "ホーム",
              fields: [{ name: "title", label }],
            },
          ],
        }),
      );
      git("add", "--", editor.configPath);
      git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-qm",
        "update CMS config",
      );
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      await writeFile(join(dir, editor.configPath), "working-copy-marker");
      const source = await readEditorConfig(dir, policy);
      const reference = describeEditorConfig(editor, source);
      expect(source.revision).toBe(git("rev-parse", "HEAD"));
      expect(reference).toContain(label);
      expect(reference).not.toMatch(/backend-marker|working-copy-marker/);
    }
    expect(
      await readEditorConfig(dir, {
        ...policy,
        editorConfigPath: "public/admin/other.yml",
      }),
    ).toBeNull();
    expect(isSiteWritablePath(site, editor.configPath)).toBe(false);
    expect(isSiteSourcePath(site, editor.configPath)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([
  undefined,
  { yaml: "[" },
  { yaml: "backend: {}" },
  { yaml: "collections: []", path: "other.yml" },
])("設定の欠落や破損は「未確認」として区別する", (value) => {
  const input = value && {
    path: editor.configPath,
    revision: "f".repeat(40),
    ...value,
  };
  const reference = describeEditorConfig(editor, input);
  expect(reference).toContain("Sveltia CMS");
  expect(reference).toContain("未確認");
  expect(reference).not.toContain("ブログ");
});
