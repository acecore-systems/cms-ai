import { afterEach, describe, expect, it, vi } from "vitest";

import selection from "../config/ai-models.generated.json";
import type { AppEnv } from "../src/env.ts";
import {
  parseInferenceResponse,
  runInference,
  validateSourceFiles,
} from "../src/inference.ts";
import type { Job, Role } from "../src/models.ts";
import { getSiteById } from "../src/sites.ts";

const site = getSiteById("homepage-hatt")!;
const cmsModel = selection.features["cms.editor"].api_model_id;

const cmsEnv = {
  META_API_KEY_STORE: { get: async () => "fixture-key" },
  OPENAI_API_KEY_STORE: {
    get: async () => {
      throw Error("unexpected OpenAI call");
    },
  },
} as AppEnv;

afterEach(() => vi.unstubAllGlobals());

// Keep the existing proposal fixtures readable and send the real provider shape.
function mockCmsResponse(run: (request: any) => unknown) {
  const fetcher = vi.fn(async (url: string, options: RequestInit) => {
    expect(url).toBe("https://api.meta.ai/v1/responses");
    expect(options.redirect).toBe("manual");
    expect(options.headers).toMatchObject({
      Authorization: "Bearer fixture-key",
    });
    const fixture: any = await run(JSON.parse(String(options.body)));
    const choice = fixture.choices?.[0];
    const content = choice?.message?.content ?? fixture.response;
    const parts = choice?.message?.refusal
      ? [{ type: "refusal", refusal: choice.message.refusal }]
      : typeof content === "string" || content
        ? [
            {
              type: "output_text",
              text:
                typeof content === "string" ? content : JSON.stringify(content),
            },
          ]
        : [];
    const stop =
      !choice ||
      !Object.hasOwn(choice, "finish_reason") ||
      choice.finish_reason === "stop";
    const tool = ["tool_calls", "function_call"].includes(
      choice?.finish_reason,
    );
    return Response.json({
      model: fixture.model ?? cmsModel,
      status: stop || tool ? "completed" : "incomplete",
      incomplete_details:
        stop || tool
          ? null
          : {
              reason:
                choice.finish_reason === "length"
                  ? "max_output_tokens"
                  : choice.finish_reason,
            },
      output: tool
        ? [{ type: "function_call" }]
        : [
            {
              type: "message",
              role: "assistant",
              status: "completed",
              content: parts,
            },
          ],
    });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

it.each([
  ["acecore-net", "Japanese blog articles"],
  ["acecore-systems", "Japanese Insights articles"],
  ["aceserver-portal", "Japanese Stories"],
  ["homepage-hatt", null],
] as const)(
  "scopes automatic translation instructions for CMS edits on %s",
  async (id, scope) => {
    const target = getSiteById(id)!;
    const fetcher = mockCmsResponse((request) => {
      const system = request.input[0];
      expect(system.role).toBe("system");
      if (scope) {
        expect(system.content[0].text).toContain(scope);
        expect(system.content[0].text).toContain(
          "only the Japanese source change",
        );
        expect(system.content[0].text).toContain("only the requested locales");
      } else {
        expect(system.content[0].text).not.toContain(
          "automatically translates",
        );
      }
      return { response: { changes: [], clarification: "", summary: "確認" } };
    });
    await runInference(
      cmsEnv,
      target,
      job({ siteId: id }),
      [{ path: "src/pages/index.astro", content: "<main/>" }],
      [],
    );
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

it.each([
  { provider: "openai" },
  { profile: "text.fast" },
  { execution_mode: "batch" },
  { api_model_id: "" },
  { reasoning_effort: "high" },
])("fails closed for an incompatible CMS selection %j", async (override) => {
  const original = selection.features["cms.editor"];
  selection.features["cms.editor"] = { ...original, ...override };
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  try {
    await expect(
      runInference(
        cmsEnv,
        site,
        job(),
        [{ path: "src/pages/index.astro", content: "<main/>" }],
        [],
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    selection.features["cms.editor"] = original;
  }
});

it.each([
  ["fixture-editorial-model", true],
  ["fixture-editorial-model-2026-12-01", false],
  ["fixture-editorial-model-2026-12-01-other", false],
  ["unrelated-model-2026-12-01", false],
] as const)(
  "checks the CMS response model against the selected route: %s",
  async (returnedModel, allowed) => {
    const original = selection.features["cms.editor"];
    selection.features["cms.editor"] = {
      ...original,
      api_model_id: "fixture-editorial-model",
    };
    const fetcher = mockCmsResponse((request) => {
      expect(request.model).toBe("fixture-editorial-model");
      expect(request.reasoning).toEqual({ effort: "low" });
      expect(request.tools).toBeUndefined();
      expect(request.store).toBe(false);
      return {
        model: returnedModel,
        response: { changes: [], summary: "確認", clarification: "" },
      };
    });
    try {
      const promise = runInference(
        cmsEnv,
        site,
        job(),
        [{ path: "src/pages/index.astro", content: "<main/>" }],
        [],
      );
      if (allowed)
        await expect(promise).resolves.toMatchObject({ summary: "確認" });
      else await expect(promise).rejects.toMatchObject({ status: 502 });
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      selection.features["cms.editor"] = original;
    }
  },
);

describe("CMS inference", () => {
  it.each([
    ["活動記録", "写真説明", true],
    ["教室だより", "取材日", false],
  ] as const)(
    "編集者への案内は現在の設定 %s に基づく",
    async (collection, field, create) => {
      const cherry = getSiteById("homepage-cherry")!;
      const run = vi.fn().mockResolvedValue({
        choices: [
          {
            message: {
              content: JSON.stringify({
                changes: [],
                clarification: "確認しました。",
                summary: "",
              }),
            },
          },
        ],
      });
      mockCmsResponse(run);
      const yaml = JSON.stringify({
        backend: { token: "backend-only-marker" },
        collections: [
          {
            name: "blog",
            label: collection,
            create,
            fields: [{ name: "new-field", label: field, widget: "string" }],
          },
        ],
      });
      await runInference(
        cmsEnv,
        cherry,
        job({ siteId: cherry.id, instruction: "管理画面から記事を作るには？" }),
        Array.from({ length: 80 }, (_, i) => ({
          path: `src/pages/page-${i}.astro`,
          content: "<main/>",
        })),
        [],
        {
          editorConfig: {
            path: cherry.cmsEditor!.configPath,
            revision: "b".repeat(40),
            yaml,
          },
        },
      );
      const messages = run.mock.calls[0][0].input;
      expect(messages.at(-1).content[0].text).toContain(
        JSON.stringify({
          label: collection,
          create,
          fields: [{ label: field, widget: "string", required: true }],
        }),
      );
      expect(messages.at(-1).content[0].text).toContain("b".repeat(40));
      expect(messages[0].content[0].text).not.toContain(collection);
      expect(JSON.stringify(messages)).not.toContain("backend-only-marker");
    },
  );

  it.each([
    ["low", "low"],
    ["medium", "low"],
    ["high", "low"],
    ["max", "low"],
  ] as const)(
    "CMSの編集へ%sを%sとして送りschema付き応答を検証する",
    async (effort, mappedEffort) => {
      const change = {
        content: "<main>after</main>\n",
        path: "src/pages/index.astro",
        reason: "依頼された文言を更新します。",
      };
      const run = vi.fn().mockResolvedValue({
        choices: [
          {
            message: {
              content: JSON.stringify({
                changes: [change],
                clarification: "",
                summary: "トップページを更新しました。",
              }),
            },
          },
        ],
      });
      const getKey = vi.fn(async () => "fixture-key");
      mockCmsResponse(run);
      const result = await runInference(
        {
          SEO_AI_MODEL: "gpt-6-luna",
          META_API_KEY_STORE: { get: getKey },
        } as unknown as AppEnv,
        site,
        job({ reasoningEffort: effort }),
        [{ content: "<main>before</main>\n", path: change.path }],
        [],
        { validationFeedback: "見出しはmain内だけを修正してください。" },
      );
      expect(run).toHaveBeenCalledTimes(1);
      const [input] = run.mock.calls[0];
      expect(input.model).toBe(cmsModel);
      expect(input).toMatchObject({
        max_output_tokens: 12_000,
        reasoning: { effort: mappedEffort },
        store: false,
        text: {
          format: {
            type: "json_schema",
            strict: true,
            schema: { required: ["summary", "clarification", "changes"] },
          },
        },
      });
      expect(input.input.at(-1).content[0].text).toContain(
        "見出しはmain内だけを修正してください。",
      );
      expect(result.changes).toEqual([change]);
      expect(getKey).toHaveBeenCalledTimes(1);
    },
  );

  it("CMSでも許可範囲外の変更を拒否する", async () => {
    const run = vi.fn().mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              changes: [
                { content: "unsafe", path: "package.json", reason: "変更" },
              ],
              clarification: "",
              summary: "変更",
            }),
          },
        },
      ],
    });
    mockCmsResponse(run);
    await expect(
      runInference(
        cmsEnv,
        site,
        job(),
        [{ content: "<main/>\n", path: "src/pages/index.astro" }],
        [],
      ),
    ).rejects.toThrow(/許可された/);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("SEOの予算確保が失敗した場合はAPI呼出しとfallbackを行わない", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    try {
      await expect(
        runInference(
          {
            SEO_AI_MODEL: "gpt-6-luna",
            OPENAI_API_KEY_STORE: { get: async () => "fixture-key" },
          } as unknown as AppEnv,
          site,
          job(),
          [{ path: "src/pages/index.astro", content: "test" }],
          [],
          undefined,
          async () => {
            throw new Error("budget");
          },
          undefined,
          "seo",
        ),
      ).rejects.toThrow();
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("SEOの送信前guardに確定payloadを渡し、結果不明でも再試行しない", async () => {
    const order: string[] = [];
    const fetcher = vi.fn(async () => {
      order.push("request");
      throw new Error("unknown");
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      await expect(
        runInference(
          {
            SEO_AI_MODEL: "gpt-6-luna",
            OPENAI_API_KEY_STORE: { get: async () => "fixture-key" },
          } as unknown as AppEnv,
          site,
          job(),
          [{ path: "src/pages/index.astro", content: "test" }],
          [],
          undefined,
          async (model, request) => {
            expect(model).toBe("gpt-6-luna");
            expect(request.service_tier).toBe("default");
            expect(request.max_completion_tokens).toBe(12000);
            order.push("reserved");
          },
          undefined,
          "seo",
        ),
      ).rejects.toThrow();
      expect(order).toEqual(["reserved", "request"]);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("CMSはMetaの認証不備時にOpenAIを呼ばない", async () => {
    const fetcher = vi.fn();
    const getOpenAi = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await expect(
      runInference(
        {
          ...cmsEnv,
          META_API_KEY_STORE: { get: async () => " " },
          OPENAI_API_KEY_STORE: { get: getOpenAi },
        },
        site,
        job(),
        [{ path: "src/pages/index.astro", content: "<main/>" }],
        [],
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(getOpenAi).not.toHaveBeenCalled();
  });

  it("CMSはリダイレクトを追跡せずプロバイダーへ1回だけ送る", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(null, {
          status: 307,
          headers: { Location: "https://redirect.invalid/" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    await expect(
      runInference(
        cmsEnv,
        site,
        job(),
        [{ path: "src/pages/index.astro", content: "<main/>" }],
        [],
      ),
    ).rejects.toMatchObject({ status: 502, providerStatus: 307 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.meta.ai/v1/responses",
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("現在と過去の画像を元のuser turnに付けて渡す", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const attachment = {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      name: "reference.png",
      type: "image/png" as const,
      size: 3,
    };
    const run = vi.fn().mockResolvedValue({
      response: {
        changes: [],
        summary: "回答",
        clarification: "青い四角です",
      },
    });
    mockCmsResponse(run);
    const get = vi
      .fn()
      .mockResolvedValue({ size: 3, arrayBuffer: async () => bytes.buffer });
    const env = {
      ...cmsEnv,
      CMS_AI_IMAGES: { get },
    } as unknown as AppEnv;
    const previous = job({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      attachments: [attachment],
      turnNumber: 1,
      status: "responded",
    });
    const current = job({ attachments: [attachment], turnNumber: 2 });
    await runInference(
      env,
      site,
      current,
      [{ path: "src/pages/index.astro", content: "<main/>" }],
      [previous, current],
    );
    const input = run.mock.calls[0][0];
    expect(input.model).toBe(cmsModel);
    expect(input.reasoning.effort).toBe("low");
    expect(input.text.format.schema.required).toEqual([
      "summary",
      "clarification",
      "changes",
    ]);
    expect(input.input[1].content[1].image_url).toBe(
      "data:image/png;base64,AQID",
    );
    expect(input.input[3].content[1].image_url).toBe(
      "data:image/png;base64,AQID",
    );
    expect(get.mock.calls.map((call) => call[0])).toEqual([
      `attachments/${current.id}/${attachment.id}`,
      `attachments/${previous.id}/${attachment.id}`,
    ]);
  });

  it("推論失敗に含まれる画像データをログやエラーに出さない", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const run = vi.fn().mockRejectedValue(new Error("private-image-payload"));
      mockCmsResponse(run);
      await expect(
        runInference(
          cmsEnv,
          site,
          job(),
          [{ path: "src/pages/index.astro", content: "<main/>" }],
          [],
        ),
      ).rejects.toThrow(/AIの応答/);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(
        "private-image-payload",
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("添付のprivate URLや画像データを生成コードへ混入させない", () => {
    for (const content of [
      '<img src="data:image/png;base64,AQID">',
      '<img src="/admin/api/ai/jobs/123/images/456">',
    ]) {
      expect(() =>
        parseInferenceResponse(site, {
          response: {
            changes: [
              { content, path: "src/pages/index.astro", reason: "画像を追加" },
            ],
            summary: "変更",
            clarification: "",
          },
        }),
      ).toThrow(/許可された/);
    }
  });
  it("CMSでeffortと会話履歴を渡す", async () => {
    const calls: any[] = [];
    mockCmsResponse(async (input) => {
      calls.push(input);
      return {
        response: {
          changes: [
            {
              content: "<main>after</main>\n",
              path: "src/pages/index.astro",
              reason: "依頼された文言を更新します。",
            },
          ],
          clarification: "",
          summary: "トップページを更新しました。",
        },
      };
    });
    const previous = job({
      assistantMessage: "現在の見出しを確認しました。",
      instruction: "見出しを確認して",
      status: "responded",
      turnNumber: 1,
    });
    const current = job({
      instruction: "では、その見出しを短くして",
      reasoningEffort: "high",
      turnNumber: 2,
    });
    const result = await runInference(
      cmsEnv,
      site,
      current,
      [{ content: "<main>before</main>\n", path: "src/pages/index.astro" }],
      [previous, current],
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].model).toBe(cmsModel);
    expect(calls[0].reasoning.effort).toBe("low");
    expect(calls[0].text.format.type).toBe("json_schema");
    expect(calls[0].input.map((message: any) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(result.changes[0].path).toBe("src/pages/index.astro");
  });

  it("chat権限ではモデルが変更を返してもサーバー側で変更を空にする", async () => {
    mockCmsResponse(() => ({
      response: {
        changes: [
          {
            content: "<main>changed</main>",
            path: "src/pages/index.astro",
            reason: "変更案です。",
          },
        ],
        clarification: "",
        summary: "変更案を説明します。",
      },
    }));
    const result = await runInference(
      cmsEnv,
      site,
      job({ requestedRole: "chat" }),
      [{ content: "<main>before</main>", path: "src/pages/index.astro" }],
      [],
    );

    expect(result.changes).toEqual([]);
    expect(result.clarification).toBe("変更案を説明します。");
  });

  it("許可範囲外のモデル変更とsourceを拒否する", () => {
    expect(() =>
      parseInferenceResponse(site, {
        response: {
          changes: [
            {
              content: "name: unsafe",
              path: ".github/workflows/ci.yml",
              reason: "workflow変更",
            },
          ],
          clarification: "",
          summary: "workflowを変更します。",
        },
      }),
    ).toThrow(/許可された/);
    expect(() =>
      validateSourceFiles(site, [
        { content: "secret", path: "functions/admin/secret.ts" },
      ]),
    ).toThrow(/ソース範囲/);
  });

  it("fallbackのJSON code fenceも解析する", () => {
    expect(
      parseInferenceResponse(site, {
        response:
          '```json\n{"changes":[],"clarification":"確認します。","summary":"回答しました。"}\n```',
      }),
    ).toEqual({
      changes: [],
      clarification: "確認します。",
      summary: "回答しました。",
    });
  });

  it("会話回答があれば空のsummaryを安全に補完する", () => {
    expect(
      parseInferenceResponse(site, {
        response: {
          changes: [],
          clarification: "Cherry CMS AI canary OK",
          summary: "",
        },
      }),
    ).toEqual({
      changes: [],
      clarification: "Cherry CMS AI canary OK",
      summary: "Cherry CMS AI canary OK",
    });
  });

  it.each(["", " \n\t"])(
    "回答と変更案が両方空の場合は空文字%sでもエラーにする",
    (text) => {
      expect(() =>
        parseInferenceResponse(site, {
          response: { changes: [], clarification: text, summary: text },
        }),
      ).toThrow(/AIから回答または変更案/);
    },
  );
});

describe("inference response validation", () => {
  const change = {
    content: "<main>after</main>\n",
    path: "src/pages/index.astro",
    reason: "依頼された変更",
  };
  const proposal = {
    changes: [change],
    clarification: "",
    summary: "private-answer",
  };
  const completion = (value: unknown, extra: Record<string, unknown> = {}) => ({
    choices: [
      {
        finish_reason: "stop",
        message: { content: JSON.stringify(value) },
        ...extra,
      },
    ],
  });

  async function rejectsWithDiagnostic(
    value: unknown,
    phase: string,
    reason: string,
  ) {
    const run = vi.fn().mockResolvedValue(value);
    mockCmsResponse(run);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(
        runInference(
          cmsEnv,
          site,
          job({ instruction: "private-instruction" }),
          [{ path: change.path, content: "private-source" }],
          [],
        ),
      ).rejects.toMatchObject({ phase, reason });
      expect(run).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.parse(warn.mock.calls[0][0])).toEqual({
        event: "cms_ai_response_rejected",
        model: cmsModel,
        purpose: "cms",
        phase,
        reason,
      });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(
        /private-|index\.astro|data:image/,
      );
    } finally {
      warn.mockRestore();
    }
  }

  it.each([
    ["length", "length"],
    ["content_filter", "content_filter"],
    ["tool_calls", "tool_calls"],
    ["function_call", "tool_calls"],
    [null, "unknown_finish_reason"],
    ["private-finish-reason", "unknown_finish_reason"],
  ])(
    "完了しなかった%sは有効なJSON変更案でも受理しない",
    async (finishReason, reason) => {
      await rejectsWithDiagnostic(
        completion(proposal, { finish_reason: finishReason }),
        "completion",
        String(reason),
      );
    },
  );

  it("responseオブジェクトがあっても不完全なchoicesを迂回できない", () => {
    expect(() =>
      parseInferenceResponse(site, {
        response: proposal,
        ...completion(proposal, { finish_reason: "length" }),
      }),
    ).toThrow(/出力上限/);
  });

  it("refusal付き応答のJSONを受理せず拒否本文も記録しない", async () => {
    await rejectsWithDiagnostic(
      completion(proposal, {
        message: {
          content: JSON.stringify(proposal),
          refusal: "private-refusal",
        },
      }),
      "completion",
      "refusal",
    );
  });

  it.each([
    [
      { choices: [{ finish_reason: "stop", message: { content: null } }] },
      "envelope",
      "missing_content",
    ],
    [{ response: 'private-prefix {"changes":[]}' }, "json", "invalid_json"],
    [{ response: '{"changes":[' }, "json", "invalid_json"],
    [{ response: "[]" }, "shape", "invalid_result"],
    [completion({ summary: "private-answer" }), "shape", "changes_count"],
    [
      completion({ ...proposal, changes: [{ ...change, content: null }] }),
      "shape",
      "change_shape",
    ],
    [
      completion({ changes: [], summary: "", clarification: "" }),
      "shape",
      "missing_answer",
    ],
    [
      completion({
        ...proposal,
        changes: [{ ...change, path: "package.json" }],
      }),
      "policy",
      "disallowed_path",
    ],
    [
      completion({ ...proposal, changes: [change, change] }),
      "policy",
      "duplicate_path",
    ],
    [
      completion({ ...proposal, changes: [{ ...change, reason: "" }] }),
      "policy",
      "invalid_change_reason",
    ],
    [
      completion({ ...proposal, changes: [{ ...change, content: "" }] }),
      "policy",
      "change_size",
    ],
    [
      completion({
        ...proposal,
        changes: [{ ...change, content: "x".repeat(256 * 1024 + 1) }],
      }),
      "policy",
      "change_size",
    ],
    [
      completion({
        ...proposal,
        changes: [
          {
            ...change,
            content: '<img src="data:image/png;base64,private-image">',
          },
        ],
      }),
      "policy",
      "private_image_reference",
    ],
    [
      completion({
        ...proposal,
        changes: [{ ...change, content: "private-content\u0000" }],
      }),
      "policy",
      "null_character",
    ],
    [
      completion({
        ...proposal,
        changes: ["one", "two", "three"].map((name) => ({
          ...change,
          path: `src/pages/${name}.astro`,
          content: "x".repeat(180 * 1024),
        })),
      }),
      "policy",
      "total_change_size",
    ],
  ])(
    "不正応答の診断ケース%#は本文を記録せず区別する",
    async (value, phase, reason) => {
      await rejectsWithDiagnostic(value, String(phase), String(reason));
    },
  );

  it.each([
    { response: proposal },
    { response: JSON.stringify(proposal) },
    completion(proposal),
    { choices: [{ message: { content: JSON.stringify(proposal) } }] },
  ])("正常なChat Completionsと既存Workers AI形式を維持する", (value) => {
    expect(parseInferenceResponse(site, value).changes).toEqual([change]);
  });
});

function job(overrides: Partial<Job> = {}): Job {
  const now = new Date().toISOString();
  return {
    attachments: [],
    assistantMessage: null,
    branchName: "ai/cms-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    changedPaths: [],
    clarification: null,
    conversationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    createdAt: now,
    errorMessage: null,
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    instruction: "現在のページについて教えて",
    prUrl: null,
    reasoningEffort: "medium",
    requestedBy: "member@example.com",
    requestedRole: "editor" as Role,
    siteId: site.id,
    status: "queued",
    summary: null,
    turnNumber: 1,
    updatedAt: now,
    ...overrides,
  };
}
