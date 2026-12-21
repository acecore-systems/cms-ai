import { expect, it } from "vitest";
import { SEO_SITES, seoSite } from "../src/sites.ts";
import { sourceIdentity } from "../src/seo-content.ts";
import {
  currentInputPreflightOptions,
  inputPreflight,
} from "../src/seo-input-preflight.ts";
import { buildEditorialInstruction } from "../src/seo-editorial-instruction.ts";
import { buildReviewRequest } from "../src/seo-checks.ts";
import {
  editorialGuidance,
  savedGuidance,
} from "../src/seo-editorial-guide.ts";
import policy from "../src/seo-writing-policy.json";

const evidence = {
  version: 1 as const,
  checkedAt: "",
  sourceSha256: "a".repeat(64),
  responseId: "not_acquired_size_estimate_only",
  queries: [],
  sources: [],
};

it.each(Object.keys(SEO_SITES))(
  "uses only %s guidance in Japanese generation and review",
  (id) => {
    const spec = seoSite(id)!;
    const [route, directory] = Object.entries(spec.collections)[0];
    const source = {
      path: directory + "/example.md",
      content:
        '---\ntitle: Example\nslug: example\ndate: "2026-01-01"\n---\nExample product supports message routing.\n',
    };
    const files = [
      source,
      ...spec.guidance.map((path) => ({ path, content: "Site instructions." })),
    ];
    const identity = sourceIdentity(
      id,
      new URL("/" + route + "/example/", spec.site.canonicalUrl).href,
      files,
      Date.now(),
      2,
    )!;
    const options = currentInputPreflightOptions(spec.site.id, 5);
    const estimate = (opts: typeof options) =>
      inputPreflight(
        spec.site,
        identity,
        files,
        evidence.sourceSha256,
        "",
        opts,
      );
    const preflight = estimate(options);
    const guidance = savedGuidance(
      JSON.parse(JSON.stringify(preflight.guidance)),
      spec.cmsId,
    )!;
    expect(
      estimate({
        ...options,
        model_version: 1,
        batchRoute: { model: "gpt-6.2-sol", effort: "medium" },
      }).guidance,
    ).toEqual(guidance);
    expect(estimate({ ...options, model_version: 2 }).guidance).toBeUndefined();
    expect(preflight.sizeReasons).toEqual([]);
    expect(guidance.text).toBe(policy.common + "\n" + policy.sites[spec.cmsId]);
    expect(Buffer.byteLength(guidance.text)).toBeLessThanOrEqual(900);
    const generation = buildEditorialInstruction({
      step: 0,
      paths: [source.path],
      translationCount: 0,
      reason: "",
      research: evidence,
      editorialScope: 2,
      guidance,
    });
    const review = buildReviewRequest(
      identity,
      files,
      [source],
      evidence,
      2,
      2,
      2,
      guidance,
    );
    for (const message of [generation, review.instructions]) {
      expect(message).toContain(guidance.text);
      expect(message).toContain("翻訳ファイルや翻訳state/hashを変更しない");
      for (const [site, text] of Object.entries(policy.sites))
        if (site !== spec.cmsId) expect(message).not.toContain(text);
    }
    expect(review.instructions).toContain("baselineIssues");
    expect(
      buildReviewRequest(identity, files, [source], evidence, 2, 2, 2)
        .instructions,
    ).not.toContain(policy.common);
  },
);

it("preserves stored guidance across releases and rejects malformed or misplaced data", () => {
  const guide = editorialGuidance("acecore-net");
  const old = { ...guide, text: "過去の確定済み要点" };
  expect(savedGuidance(old, guide.site)).toEqual(old);
  expect(savedGuidance(undefined, guide.site)).toBeUndefined();
  for (const value of [
    null,
    {},
    { ...guide, text: " " },
    { ...guide, text: "文".repeat(301) },
    editorialGuidance("homepage-hatt"),
  ])
    expect(() => savedGuidance(value, guide.site)).toThrow(
      "seo_check_evidence",
    );
});
