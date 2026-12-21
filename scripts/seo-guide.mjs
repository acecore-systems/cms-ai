// Read only the reviewed paragraphs. Never import or execute code from the other checkout.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SEO_SITES } from "../src/sites.ts";

const [mode, root] = process.argv.slice(2);
if (
  !root ||
  !["--check", "--write"].includes(mode) ||
  process.argv.length !== 4
)
  throw Error("node scripts/seo-guide.mjs --check|--write <seo-content-ops>");

function paragraph(path) {
  const text = readFileSync(join(root, "docs", path), "utf8").replaceAll(
    "\r\n",
    "\n",
  );
  const start = "<!-- cms-editorial:start -->";
  const end = "<!-- cms-editorial:end -->";
  const parts = text.split(start);
  const value = parts[1]?.split(end)[0].trim();
  if (
    parts.length !== 2 ||
    text.split(end).length !== 2 ||
    text.indexOf(start) > text.indexOf(end) ||
    !value ||
    /[\r\n<>]|https?:\/\//i.test(value)
  )
    throw Error("要点は開始・終了の間に一段落だけ記載してください " + path);
  return value;
}

const common = paragraph("01-writing-guide.md");
const sites = {};
for (const { cmsId } of Object.values(SEO_SITES)) {
  const rule = paragraph("sites/" + cmsId + ".md");
  if (Buffer.byteLength(common + "\n" + rule) > 900)
    throw Error("共通とサイトの要点が900バイトを超えています " + cmsId);
  sites[cmsId] = rule;
}
const dest = new URL("../src/seo-writing-policy.json", import.meta.url);
const expected = JSON.stringify({ common, sites }, null, 2) + "\n";
if (mode === "--write") writeFileSync(dest, expected);
else if (readFileSync(dest, "utf8").replaceAll("\r\n", "\n") !== expected)
  throw Error("執筆ガイドの要点に差があります。変更内容を確認してください。");
console.log("執筆ガイド", mode, Object.keys(sites).length, "サイト");
