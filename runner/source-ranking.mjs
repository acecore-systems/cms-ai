export function rankSourcePaths(paths, instruction = "") {
  const text = String(instruction).toLowerCase();
  const navigation =
    /メニュー|ナビゲーション|ヘッダー?|\b(?:menu|navigation|navbar|header)\b/.test(
      text,
    );
  const words = text.split(/[^a-z0-9_-]+/).filter((word) => word.length >= 3);
  return paths
    .map((path) => ({ path, score: scorePath(path, words, navigation) }))
    .sort(
      (left, right) =>
        right.score - left.score || left.path.localeCompare(right.path),
    )
    .map(({ path }) => path);
}

function scorePath(path, words, navigation) {
  const lower = path.toLowerCase();
  let score = 0;
  if (lower.includes("/pages/")) score += 20;
  if (lower.includes("/content/")) score += 15;
  if (lower.includes("/components/")) score += 8;
  if (lower.includes("/layouts/")) score += 8;
  if (lower.includes("/styles/")) score += 6;
  if (navigation) {
    const name = lower.split("/").pop();
    if (
      /^(?:[a-z-]*header|[a-z-]*nav(?:igation|bar|links)?|[a-z-]*menu)\./.test(
        name,
      )
    )
      score += 60;
    if (
      /\/(?:data|config)\/(?:site|navigation|menu|links)(?:[.-]|$)/.test(lower)
    )
      score += 60;
  }
  for (const word of words) if (lower.includes(word)) score += 10;
  return score;
}
