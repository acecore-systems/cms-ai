import { afterEach, expect, it } from "vitest";
import { link, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSiteById } from "../src/sites.ts";
import {
  readTranslationManifest,
  translationManifestFor,
} from "../runner/translation-handoff.mjs";

const policy = getSiteById("aceserver-portal")!.translationHandoff!;
const temp: string[] = [];
afterEach(async () => {
  for (const dir of temp.splice(0))
    await rm(dir, { recursive: true, force: true });
});

it("selects only the site's source files when the action opts in", () => {
  for (const path of [
    "stories/new-article.md",
    "site/navigation.json",
    "pages/about.json",
  ]) {
    expect(translationManifestFor(true, policy, ["src/content/" + path])).toBe(
      policy.manifest,
    );
  }
  for (const path of [
    "stories/en/new-article.md",
    "site/other.json",
    "pages/about.md",
  ]) {
    expect(
      translationManifestFor(true, policy, ["src/content/" + path]),
    ).toBeNull();
  }
  expect(
    translationManifestFor(false, policy, ["src/content/site/settings.json"]),
  ).toBeNull();
  expect(() => translationManifestFor(true, {}, [])).toThrow();
  expect(() =>
    translationManifestFor(true, { ...policy, manifest: "../secret.json" }, []),
  ).toThrow();
});

it("copies exactly the validated JSON and refuses malformed or linked results", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cms-handoff-"));
  temp.push(dir);
  await mkdir(join(dir, "src/i18n"), { recursive: true });
  const file = join(dir, policy.manifest);
  const content = '{"version":1,"stories":{},"fixed":null}\n';
  await writeFile(file, content);
  await expect(readTranslationManifest(dir, policy.manifest)).resolves.toBe(
    content,
  );
  await writeFile(file, "invalid");
  await expect(readTranslationManifest(dir, policy.manifest)).rejects.toThrow();
  await writeFile(file, content);
  await link(file, join(dir, "duplicate.json"));
  await expect(readTranslationManifest(dir, policy.manifest)).rejects.toThrow();
});
