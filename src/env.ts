export type SecretName =
  | "CMS_AI_ADMIN_ACCESS_AUD"
  | "CMS_AI_GITHUB_APP_CLIENT_ID"
  | "CMS_AI_GITHUB_APP_INSTALLATION_ID"
  | "CMS_AI_GITHUB_APP_PRIVATE_KEY";

// サイト別の編集者署名ヘッダーの秘密。サイトを追加するときはここと src/sites.ts へ同時に足す。
export type EditorAssertionSecretName =
  "CMS_AI_EDITOR_ASSERTION_SECRET_ACECORE_NET";

export type SeoCoordinatorBinding = {
  claim(input: {
    runId: string;
    articleKey: string;
    sourceSha256: string;
  }): Promise<{ status: "claimed" | "denied" }>;
  complete(input: {
    runId: string;
    articleKey: string;
    status: "draft_pr" | "unresolved";
    prUrl?: string;
  }): Promise<{ status: "recorded" | "denied" }>;
};
export type AppEnv = Omit<
  Cloudflare.Env,
  "SEO_COORDINATOR" | "SEO_SEARCH_PROVIDER"
> &
  Record<SecretName, string> &
  Partial<Record<EditorAssertionSecretName, string>> & {
    OPENAI_API_KEY_STORE?: { get(): Promise<string> };
    META_API_KEY_STORE?: { get(): Promise<string> };
    SEO_SEARCH_PROVIDER?: string;
    SEO_RESEARCH_ENABLED?: string;
    SEO_RESEARCH_CANARY_RUN_ID?: string;
    SEO_COORDINATOR?: SeoCoordinatorBinding;
  };
