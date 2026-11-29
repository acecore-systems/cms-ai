import { expect, it } from "vitest";
import { rankSourcePaths } from "../runner/source-ranking.mjs";

it("日本語のメニュー依頼ではページが80件を超えても表示側と定義側を候補に含める", () => {
  const pages = Array.from(
    { length: 90 },
    (_, i) => `src/pages/page-${i}.astro`,
  );
  const menu = ["src/components/Header.astro", "src/data/site.ts"];
  const paths = [...pages, ...menu];
  expect(
    rankSourcePaths(paths, "トップ画面のメニューの並びを変更して").slice(0, 2),
  ).toEqual(menu);
  expect(
    rankSourcePaths(paths, "ページの見出しを変更して").slice(0, 80),
  ).not.toContain(menu[1]);
});
