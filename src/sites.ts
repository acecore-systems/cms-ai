import type { EditorAssertionSecretName } from "./env.ts";
import type { Role } from "./models.ts";

export type CommandSpec = {
  args: readonly string[];
  command: string;
};

export type SiteConfig = {
  mergeAfterPagesPreview?: boolean;
  automatedTranslationScope?: string;
  translationHandoff?: { manifest: string; sourcePattern: string };
  branch: string;
  canonicalUrl: string;
  cmsEditor?: { product: string; entry: string; configPath: string };
  defaultAccessAudiences: readonly string[];
  displayName: string;
  // 設定があるサイトだけ、Access JWTの代わりに署名ヘッダーを受け付ける。
  editorAssertion?: {
    principalDomain: string;
    role: Role;
    secretName: EditorAssertionSecretName;
  };
  hostnames: readonly string[];
  id: string;
  packageDirectory: string;
  projectRoot: string;
  repository: string;
  sourcePrefixes: readonly string[];
  validationCommands: readonly CommandSpec[];
  workflowPath: string;
  writablePrefixes: readonly string[];
};

const standardValidation: CommandSpec[] = [
  { command: "npm", args: ["run", "format:check"] },
  { command: "npm", args: ["run", "validate:content"] },
  { command: "npm", args: ["run", "test:cms"] },
  { command: "npm", args: ["run", "typecheck:functions"] },
  { command: "npm", args: ["run", "build"] },
];

const ROOT_SOURCE_PREFIXES = ["src/", "public/", "docs/"];
const ROOT_WRITABLE_PREFIXES = ["src/", "public/", "docs/"];

export const SITES = [
  {
    branch: "main",
    canonicalUrl: "https://hatt.acecore.net/",
    defaultAccessAudiences: [
      "044fc6624d4c84e5bcf78bc8a0ac1b505c9d2227cb6b1dba4dd6c4e10d4579d4",
    ],
    displayName: "Hatt",
    hostnames: [
      "hatt.acecore.net",
      "www.hatt.acecore.net",
      "homepage-hatt.pages.dev",
      "*.homepage-hatt.pages.dev",
    ],
    id: "homepage-hatt",
    packageDirectory: ".",
    projectRoot: "",
    repository: "acecore-systems/homepage-hatt",
    sourcePrefixes: ROOT_SOURCE_PREFIXES,
    validationCommands: standardValidation,
    workflowPath: ".github/workflows/cms-ai.yml",
    writablePrefixes: ROOT_WRITABLE_PREFIXES,
  },
  {
    branch: "main",
    canonicalUrl: "https://cherry.acecore.net/",
    mergeAfterPagesPreview: true,
    cmsEditor: {
      product: "Sveltia CMS",
      entry: "/admin/",
      configPath: "public/admin/config.yml",
    },
    defaultAccessAudiences: [
      "4bb38bad64a6d2b8825d8f7428c9f4432641afaa65308e168e2499a9ae61b523",
    ],
    displayName: "Cherry",
    hostnames: [
      "cherry.acecore.net",
      "homepage-cherry.pages.dev",
      "*.homepage-cherry.pages.dev",
    ],
    id: "homepage-cherry",
    packageDirectory: ".",
    projectRoot: "",
    repository: "acecore-systems/homepage-cherry",
    sourcePrefixes: ROOT_SOURCE_PREFIXES,
    validationCommands: standardValidation,
    workflowPath: ".github/workflows/cms-ai.yml",
    writablePrefixes: ROOT_WRITABLE_PREFIXES,
  },
  {
    branch: "main",
    canonicalUrl: "https://acecore.net/",
    defaultAccessAudiences: [],
    displayName: "Acecore",
    editorAssertion: {
      principalDomain: "ad.acecore.dev",
      role: "editor",
      secretName: "CMS_AI_EDITOR_ASSERTION_SECRET_ACECORE_NET",
    },
    hostnames: [
      "acecore.net",
      "www.acecore.net",
      "acecore-net.pages.dev",
      "*.acecore-net.pages.dev",
    ],
    automatedTranslationScope:
      "Japanese blog articles and the registered Japanese JSON sources under src/i18n/source/ja/",
    id: "acecore-net",
    packageDirectory: ".",
    projectRoot: "",
    repository: "acecore-systems/acecore-net",
    sourcePrefixes: ROOT_SOURCE_PREFIXES,
    validationCommands: standardValidation,
    workflowPath: ".github/workflows/cms-ai.yml",
    writablePrefixes: ROOT_WRITABLE_PREFIXES,
  },
  {
    branch: "main",
    canonicalUrl: "https://systems.acecore.net/",
    defaultAccessAudiences: [],
    displayName: "Acecore Systems",
    hostnames: [
      "systems.acecore.net",
      "acecore-systems.pages.dev",
      "*.acecore-systems.pages.dev",
    ],
    automatedTranslationScope:
      "Japanese Insights articles, existing translatable copy in registered site data, and the Japanese copy in src/i18n/ui.ts and src/i18n/contact-form.ts",
    id: "acecore-systems",
    packageDirectory: ".",
    projectRoot: "",
    repository: "acecore-systems/acecore-systems",
    sourcePrefixes: ROOT_SOURCE_PREFIXES,
    validationCommands: standardValidation,
    workflowPath: ".github/workflows/cms-ai.yml",
    writablePrefixes: ROOT_WRITABLE_PREFIXES,
  },
  {
    branch: "main",
    canonicalUrl: "https://asv.acecore.net/",
    defaultAccessAudiences: [],
    displayName: "Aceserver Portal",
    hostnames: [
      "asv.acecore.net",
      "aceserver-portal.pages.dev",
      "*.aceserver-portal.pages.dev",
    ],
    automatedTranslationScope:
      "Japanese Stories, page JSON content, and site settings, navigation, and announcements",
    translationHandoff: {
      manifest: "src/i18n/pending-translations.json",
      sourcePattern: String.raw`^src/content/(?:pages/[A-Za-z0-9._-]+\.json|site/(?:settings|navigation|announcements)\.json|stories/[A-Za-z0-9._-]+\.md)$`,
    },
    id: "aceserver-portal",
    packageDirectory: ".",
    projectRoot: "",
    repository: "acecore-systems/aceserver-portal",
    sourcePrefixes: ROOT_SOURCE_PREFIXES,
    validationCommands: standardValidation,
    workflowPath: ".github/workflows/cms-ai.yml",
    writablePrefixes: ROOT_WRITABLE_PREFIXES,
  },
  {
    branch: "main",
    canonicalUrl: "https://asv-wiki.acecore.net/",
    defaultAccessAudiences: [
      "54a3701fe2f2c8c6d40227451a19e966cacc2dd7407c48df15f1d7126654485d",
    ],
    displayName: "Aceserver Wiki",
    hostnames: [
      "asv-wiki.acecore.net",
      "aceserver-wiki-astro.pages.dev",
      "*.aceserver-wiki-astro.pages.dev",
    ],
    id: "aceserver-wiki",
    packageDirectory: "poc/astro-sveltia",
    projectRoot: "poc/astro-sveltia/",
    repository: "acecore-systems/aceserver-wiki",
    sourcePrefixes: [
      "poc/astro-sveltia/src/",
      "poc/astro-sveltia/public/",
      "poc/astro-sveltia/docs/",
    ],
    validationCommands: [
      { command: "npm", args: ["run", "check"] },
      { command: "npm", args: ["test"] },
      { command: "npm", args: ["run", "build"] },
    ],
    workflowPath: ".github/workflows/cms-ai.yml",
    writablePrefixes: [
      "poc/astro-sveltia/src/",
      "poc/astro-sveltia/public/",
      "poc/astro-sveltia/docs/",
    ],
  },
] as const satisfies readonly SiteConfig[];

export function getSiteById(siteId: string): SiteConfig | null {
  return SITES.find((site) => site.id === siteId) || null;
}

// SEO collection/locale contracts mirror seo-content-ops/seo_ops/model.py.
// These are separate from the interactive CMS writable prefixes.
export const SEO_WORKFLOW_PATH = ".github/workflows/seo-content.yml";
export const SEO_RUNNER_AUDIENCE = "https://cms-ai.acecore.net/seo-runner";
export const SEO_LOCALES = [
  "en",
  "zh-cn",
  "es",
  "pt",
  "fr",
  "ko",
  "de",
  "ru",
] as const;
export const SEO_SITES = {
  hatt: {
    cmsId: "homepage-hatt",
    collections: { "blog/article": "src/content/blog" },
    locales: [],
    slugField: "slug",
    statePath: null,
    translationHash: "none",
    updateField: "lastUpdated",
    editableFields: ["title", "description"],
    guidance: [],
  },
  cherry: {
    cmsId: "homepage-cherry",
    collections: {
      blog: "src/content/blog",
      news: "src/content/news",
      events: "src/content/events",
      faq: "src/content/faq",
    },
    locales: [],
    slugField: null,
    statePath: null,
    translationHash: "none",
    updateField: "updatedAt",
    editableFields: ["title", "description", "updatedAt", "answer"],
    guidance: [],
  },
  corporate: {
    cmsId: "acecore-net",
    collections: { blog: "src/content/blog" },
    locales: SEO_LOCALES,
    slugField: null,
    statePath: null,
    translationHash: "none",
    updateField: "lastUpdated",
    editableFields: ["title", "description", "lastUpdated", "imageAlt"],
    guidance: [],
  },
  systems: {
    cmsId: "acecore-systems",
    collections: { insights: "src/content/insights" },
    locales: SEO_LOCALES,
    slugField: null,
    statePath: "src/i18n/translation-state.json",
    translationHash: "state",
    updateField: "lastUpdated",
    editableFields: ["title", "description", "lastUpdated", "imageAlt"],
    guidance: ["docs/04_運用設計/03_技術記事の執筆・参考リンク・公開方針.md"],
  },
  portal: {
    cmsId: "aceserver-portal",
    collections: { stories: "src/content/stories" },
    locales: SEO_LOCALES,
    slugField: null,
    statePath: null,
    translationHash: "frontmatter",
    updateField: "lastUpdated",
    editableFields: ["title", "description", "lastUpdated", "imageAlt"],
    guidance: [
      "docs/04_運用設計/05_読みものの執筆・参考リンク・公開方針.md",
      "docs/04_運用設計/02_多言語コンテンツ運用.md",
    ],
  },
  wiki: {
    cmsId: "aceserver-wiki",
    collections: { article: "poc/astro-sveltia/src/content/wiki" },
    locales: [],
    slugField: null,
    statePath: null,
    translationHash: "none",
    updateField: null,
    editableFields: ["title", "description", "seoTitle"],
    guidance: [],
  },
} as const;
export type SeoSiteId = keyof typeof SEO_SITES;
export const SEO_TRANSLATION_STAGING: Partial<
  Record<SeoSiteId, { script: string; manifest: string }>
> = {
  portal: {
    script: "scripts/stage-seo-translation.mjs",
    manifest: "src/i18n/pending-seo-revisions.json",
  },
  systems: {
    script: "scripts/stage-seo-translation.mjs",
    manifest: "src/i18n/pending-seo-revisions.json",
  },
};

// Editorial scope decisions: owned declarations are not third-party factual research.
export const SEO_RESEARCH_EXCLUSIONS: Partial<
  Record<keyof typeof SEO_SITES, readonly string[]>
> = {
  wiki: ["poc/astro-sveltia/src/content/wiki/rinen.md"],
};

export function seoSite(id: string) {
  const entry = Object.entries(SEO_SITES).find(
    ([key, spec]) => key === id || spec.cmsId === id,
  );
  if (!entry) return null;
  const [key, spec] = entry;
  return {
    key: key as SeoSiteId,
    ...spec,
    translationStaging: SEO_TRANSLATION_STAGING[key as SeoSiteId] ?? null,
    site: getSiteById(spec.cmsId)!,
  };
}
export function seoArticleUrl(siteId: string, value: string) {
  const spec = seoSite(siteId);
  if (!spec) return null;
  try {
    const url = new URL(value);
    if (
      url.origin !== new URL(spec.site.canonicalUrl).origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      /[\\\s]/u.test(value)
    )
      return null;
    let path = decodeURIComponent(url.pathname)
      .replace(/^\//, "")
      .replace(/\/$/, "");
    const locale = path.split("/")[0];
    if ((spec.locales as readonly string[]).includes(locale))
      path = path.slice(locale.length + 1);
    for (const [route, directory] of Object.entries(spec.collections)) {
      if (!path.startsWith(route + "/")) continue;
      const slug = path.slice(route.length + 1);
      if (
        slug.length > 200 ||
        slug !== slug.normalize("NFC") ||
        !/^[\p{L}\p{N}][\p{L}\p{N}-]*$/u.test(slug) ||
        (spec.key !== "wiki" && !/^[a-z0-9][a-z0-9-]*$/.test(slug))
      )
        return null;
      return { spec, slug, directory, route };
    }
  } catch {
    /* Untrusted candidate URL. */
  }
  return null;
}

export function getSiteByRepository(repository: string): SiteConfig | null {
  return SITES.find((site) => site.repository === repository) || null;
}

export function getSiteByHostname(hostname: string): SiteConfig | null {
  const normalizedHostname = hostname.trim().toLowerCase();

  return (
    SITES.find((site) =>
      site.hostnames.some((pattern) =>
        hostnameMatches(pattern, normalizedHostname),
      ),
    ) || null
  );
}

export function getSiteAudiences(site: SiteConfig, value: string | undefined) {
  const configured = parseAudienceMap(value)[site.id] || [];
  return Array.from(new Set([...site.defaultAccessAudiences, ...configured]));
}

export function isSiteWritablePath(site: SiteConfig, value: string) {
  const path = normalizeRepositoryPath(value);

  if (
    !path ||
    !site.writablePrefixes.some((prefix) => path.startsWith(prefix))
  ) {
    return false;
  }

  const relativePath = site.projectRoot
    ? path.slice(site.projectRoot.length)
    : path;

  if (
    !relativePath ||
    !hasAllowedTextExtension(relativePath) ||
    isSensitivePath(relativePath)
  )
    return false;

  return ![
    ".github/",
    "functions/",
    "migrations/",
    "scripts/",
    "tests/",
    "public/admin/",
    "public/uploads/",
    "src/pages/api/",
  ].some((prefix) => relativePath.startsWith(prefix));
}

export function isSiteSourcePath(site: SiteConfig, value: string) {
  const path = normalizeRepositoryPath(value);

  if (!path || !site.sourcePrefixes.some((prefix) => path.startsWith(prefix))) {
    return false;
  }

  const relativePath = site.projectRoot
    ? path.slice(site.projectRoot.length)
    : path;

  return (
    hasAllowedTextExtension(relativePath) &&
    !isSensitivePath(relativePath) &&
    ![
      ".github/",
      "functions/",
      "migrations/",
      "scripts/",
      "tests/",
      "public/admin/",
      "public/uploads/",
    ].some((prefix) => relativePath.startsWith(prefix))
  );
}

function isSensitivePath(path: string) {
  return (
    /^src\/middleware(?:\.|\/)/i.test(path) ||
    /^src\/env\.d\.ts$/i.test(path) ||
    /(^|\/)(auth|checkout|oauth|payments?|secrets?|stripe|webhook)([._/-]|$)/i.test(
      path,
    )
  );
}

export function normalizeRepositoryPath(value: string) {
  const path = value.replace(/\\/g, "/").replace(/^\/+/, "");

  if (
    !path ||
    path.length > 240 ||
    /[\u0000-\u001f\u007f]/.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    return null;
  }

  return path;
}

function hostnameMatches(pattern: string, hostname: string) {
  const normalizedPattern = pattern.trim().toLowerCase();

  return normalizedPattern.startsWith("*.")
    ? hostname.endsWith(normalizedPattern.slice(1))
    : normalizedPattern === hostname;
}

function hasAllowedTextExtension(path: string) {
  return /\.(astro|css|js|json|md|mjs|ts|tsx)$/i.test(path);
}

function parseAudienceMap(value: string | undefined): Record<string, string[]> {
  if (!value) return {};

  try {
    const parsed: unknown = JSON.parse(value);

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};

    const result: Record<string, string[]> = {};

    for (const [siteId, audiences] of Object.entries(parsed)) {
      if (!Array.isArray(audiences)) continue;

      result[siteId] = audiences
        .filter((audience): audience is string => typeof audience === "string")
        .map((audience) => audience.trim())
        .filter((audience) => /^[0-9a-f]{64}$/i.test(audience));
    }

    return result;
  } catch {
    return {};
  }
}
