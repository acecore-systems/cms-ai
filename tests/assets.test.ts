import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

describe("shared client and runner assets", () => {
  it("会話UIはURL入力なしで権限・画像添付を扱う", async () => {
    const source = await readFile(
      new URL("../client/cms-ai-panel.js", import.meta.url),
      "utf8",
    );
    expect(source).toMatch(/AIと相談/);
    expect(source).toMatch(/session\?\.role/);
    expect(source).not.toMatch(/reasoningEffort|考える深さ/);
    expect(source).toMatch(/\/messages/);
    expect(source).not.toMatch(/targetUrl|referenceImage|対象URL/);
    expect(source).toMatch(/type="file"/);
    expect(source).toMatch(/createObjectURL/);
    expect(source).toMatch(/revokeObjectURL/);
    expect(source).toMatch(/clipboardData/);
  });

  it("共有runnerはOIDC・path制限・固定検証を使い、自動マージは明示設定を必要とする", async () => {
    const [action, runner, workflow] = await Promise.all([
      readFile(new URL("../runner/action.yml", import.meta.url), "utf8"),
      readFile(new URL("../runner/index.mjs", import.meta.url), "utf8"),
      readFile(new URL("../integration/cms-ai.yml", import.meta.url), "utf8"),
    ]);
    expect(action).toMatch(/runner-audience/);
    expect(runner).toMatch(/ACTIONS_ID_TOKEN_REQUEST_URL/);
    expect(runner).toMatch(/isWritablePath/);
    expect(runner).toMatch(/allowedScripts/);
    expect(runner).toMatch(/assertNoPersistedGitHubCredential/);
    expect(runner).toMatch(/assertNoSymlinkPath/);
    expect(runner).toMatch(/cms-ai-validation-/);
    expect(runner).toMatch(/runSandboxCommand/);
    expect(runner).toMatch(/allowNetwork \? "bridge" : "none"/);
    expect(runner).not.toMatch(/runCommand\("npm"/);
    expect(action).toMatch(/merge-after-preview:[\s\S]*?default: "false"/);
    expect(workflow).toMatch(/workflow_dispatch:/);
    expect(workflow).not.toMatch(/repository_dispatch:/);
    expect(workflow).toMatch(/contents: write/);
    expect(workflow).toMatch(/id-token: write/);
    expect(workflow).toMatch(/pull-requests: write/);
    expect(workflow).toMatch(/actions\/checkout@v7/);
    expect(workflow).toMatch(/persist-credentials: false/);
    expect(workflow).toMatch(/actions\/setup-node@v7/);
    expect(workflow).toMatch(/acecore-systems\/cms-ai\/runner@v1/);
    expect(workflow).toMatch(/timeout-minutes: 45/);
  });

  it("Worker設定に新規受付と旧SEOを処理するbindingがある", async () => {
    const config = await readFile(
      new URL("../wrangler.jsonc", import.meta.url),
      "utf8",
    );
    expect(config).not.toContain('"CMS_AI_MODEL"');
    expect(config).toContain('"binding": "OPENAI_API_KEY_STORE"');
    expect(config).toContain('"binding": "META_API_KEY_STORE"');
    expect(config).toContain('"SEO_AI_MODEL": "registry"');
    expect(config).toContain('"SEO_SEARCH_PROVIDER": "parallel-free"');
    expect(config).toMatch(/CMS_AI_IMAGES/);
  });
});
