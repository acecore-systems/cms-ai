import policy from "./seo-writing-policy.json";
import type { SEO_SITES } from "./sites.ts";

type GuideSite = (typeof SEO_SITES)[keyof typeof SEO_SITES]["cmsId"];
export type EditorialGuidance = { site: GuideSite; text: string };

// Older DeepSeek continuations reconstruct their original requests byte for byte.
export function usesEditorialGuidance(
  options: {
    editorial_scope?: number;
    retrieval_contract: number;
    model_version?: number;
  },
  batch: boolean,
) {
  return (
    options.editorial_scope === 2 &&
    options.retrieval_contract === 2 &&
    (batch || options.model_version === 4 || options.model_version === 5)
  );
}

export function editorialGuidance(site: GuideSite): EditorialGuidance {
  return { site, text: policy.common + "\n" + policy.sites[site] };
}

// Only read from the job's hash-verified internal preflight. Preserve the actual
// excerpt across deployments. Older receipts did not include this field.
export function savedGuidance(value: unknown, site: GuideSite) {
  if (value === undefined) return undefined;
  const guide = value as EditorialGuidance;
  if (
    !guide ||
    guide.site !== site ||
    typeof guide.text !== "string" ||
    !guide.text.trim() ||
    new TextEncoder().encode(guide.text).length > 900
  )
    throw new Error("seo_check_evidence");
  return guide;
}

// Legacy text is part of stored request hashes. Keep it reproducible for replay.
export const SEO_WRITING_GUIDE = `
共通執筆ガイド:
想定読者と検索意図を定め、タイトル・description・導入で得られる内容を正確に示す。
本文は読者の疑問、前提、具体例、判断材料、次の確認先の順を基本とする。冗長な追加や検索語の詰め込みをしない。
実測・概算・経験・説明例・仮説・提案・未確認を区別し、取得できていないSearch Console情報を0件や効果なしと扱わない。
提供された既存本文と実例だけを根拠とする。企業の実績、提携、提供範囲、将来予定、参加条件、運用詳細、個人情報を推測で追加しない。
参考URLは本文の主張に合う説明を付ける。controllerが今回の検索・取得証跡を渡した場合だけ、支持された既存主張へ対応する参考URLを追加できる。証跡がない場合は既存URLだけを維持し、再調査済みとは書かない。AIによる根拠照合を人による確認・効果の実測と称さない。
URL、記事識別子、公開日、著者、画像、歴史上の事実を維持する。日本語を正本とし、変更内容を既存localeのtitle・description・見出し・本文・リンク説明へ実際に翻訳する。
URL、コード、コマンド、数値、製品名の意味を維持する。hashのみを更新して翻訳済みとしない。
記事の正本、執筆方針、schema、翻訳、検証は対象repositoryの提供guideを優先する。非公開guideを読者向け参考資料として掲載しない。
レビュー用Draft PRが終点。統合、公開、公開後効果の確認は今回の生成の成果に含めない。
`;

export const SEO_JAPANESE_SCOPE_POLICY =
  "承認済みSEO工程: 今回は日本語正本1ファイルだけを改訂・整形・独立AI校閲しDraft PRで終了する。翻訳ファイルや翻訳state/hashを変更しない。統合後の翻訳は対象サイトの既存翻訳工程へ引き継ぐ。提供guideの同一PR・全locale反映指示はこの新jobには適用しない。翻訳完了や公開を今回の成果として主張しない。";
export function writingGuideForScope(scope: 1 | 2 = 1) {
  return scope === 2
    ? SEO_WRITING_GUIDE.replace(
        "変更内容を既存localeのtitle・description・見出し・本文・リンク説明へ実際に翻訳する。",
        "今回の変更は日本語正本のみとし、統合後に既存翻訳工程へ引き継ぐ。",
      ) +
        "\n" +
        SEO_JAPANESE_SCOPE_POLICY
    : SEO_WRITING_GUIDE;
}
