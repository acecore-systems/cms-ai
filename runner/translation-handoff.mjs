import { lstat, readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";

export function translationManifestFor(enabled, policy, paths) {
  if (!enabled) return null;
  if (
    !policy ||
    !/^src\/(?:[\w-]+\/)*[\w-]+\.json$/.test(policy.manifest) ||
    typeof policy.sourcePattern !== "string" ||
    !policy.sourcePattern.startsWith("^") ||
    !policy.sourcePattern.endsWith("$")
  ) {
    throw new Error("翻訳引き継ぎポリシーを確認できません。");
  }
  const source = new RegExp(policy.sourcePattern, "u");
  return paths.some((path) => source.test(path)) ? policy.manifest : null;
}

// The validation container has stopped before this read. Only import a bounded,
// ordinary JSON file within its workspace. Never copy an executable or follow links.
export async function readTranslationManifest(workspace, path) {
  const root = await realpath(workspace);
  const file = resolve(root, path);
  const info = await lstat(file);
  if (
    file !== (await realpath(file)) ||
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > 8_000_000
  ) {
    throw new Error("翻訳引き継ぎファイルの出力を確認できません。");
  }
  const content = await readFile(file, "utf8");
  JSON.parse(content);
  return content;
}
