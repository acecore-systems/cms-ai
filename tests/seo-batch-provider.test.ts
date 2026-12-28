import { afterEach, describe, it, expect, vi } from "vitest";
import type { AppEnv } from "../src/env.ts";
import {
  collectBatch,
  createBatch,
  createSeoBackground,
  uploadBatchInput,
  findSubmittedBatch,
  seoBatchCostBound,
  seoBatchUpperCost,
  SeoBatchPending,
  SeoBatchTerminal,
  batchCanResume,
} from "../src/seo-batch-provider.ts";

const env = {
  OPENAI_API_KEY_STORE: { get: async () => "fixture" },
} as unknown as AppEnv;
const model = "gpt-6.2-sol",
  file = "file-input",
  id = "batch_test",
  call = "seo-test";
const body = {
  model,
  store: false,
  reasoning: { effort: "medium" },
  input: "fixture",
  instructions: "fixture",
  max_output_tokens: 3000,
  text: {
    format: {
      type: "json_schema",
      strict: true,
      name: "test",
      schema: {
        type: "object",
        properties: { result: { type: "boolean" } },
        required: ["result"],
        additionalProperties: false,
      },
    },
  },
};
const info = {
  id,
  input_file_id: file,
  endpoint: "/v1/responses",
  metadata: { seo_call: call },
  request_counts: { total: 1, failed: 0, completed: 1 },
  status: "completed",
  output_file_id: "file-output",
};
function result() {
  return {
    custom_id: call,
    error: null,
    response: {
      status_code: 200,
      body: {
        id: "resp_fixture",
        model: model + "-2026-12-01",
        status: "completed",
        usage: { input_tokens: 32, output_tokens: 20 },
        output: [
          {
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              { type: "output_text", text: JSON.stringify({ result: true }) },
            ],
          },
        ],
      },
    },
  };
}
afterEach(() => vi.unstubAllGlobals());
describe("SEO provider Batch", () => {
  it("rejects redirects without following them or forwarding credentials", async () => {
    const meta = {
      META_API_KEY_STORE: { get: async () => "fixture" },
    } as unknown as AppEnv;
    const claim = vi.fn(async () => {});
    const fetcher = vi.fn(async (request: Request) => {
      expect(claim).toHaveBeenCalledOnce();
      expect(request.redirect).toBe("manual");
      return Response.redirect("https://other.invalid/", 307);
    });
    vi.stubGlobal("fetch", fetcher);
    await expect(
      createSeoBackground(
        meta,
        call,
        "meta:test",
        { model: "muse-ember-1.1" },
        claim,
      ),
    ).rejects.toBeInstanceOf(SeoBatchTerminal);
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("submits a single medium Responses request via Files and Batches and reconciles a lost response by its receipt", async () => {
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/files")) {
        expect(init.redirect).toBe("manual");
        const form = init.body as FormData;
        const uploaded = form.get("file") as File;
        expect(form.get("purpose")).toBe("batch");
        expect(JSON.parse(await uploaded.text())).toEqual({
          custom_id: call,
          method: "POST",
          url: "/v1/responses",
          body,
        });
        return Response.json({ id: file, purpose: "batch" });
      }
      if (url.endsWith("/batches") && init.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          endpoint: "/v1/responses",
          completion_window: "24h",
          input_file_id: file,
          metadata: { seo_call: call },
        });
        return Response.json(info);
      }
      return Response.json({
        data: [{ ...info, input_file_id: "file-other" }, info],
        has_more: false,
      });
    });
    vi.stubGlobal("fetch", fetcher);
    expect(await uploadBatchInput(env, call, body)).toBe(file);
    expect(await createBatch(env, file, call)).toBe(id);
    expect(await findSubmittedBatch(env, file, call, Date.now())).toBe(id);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("waits across invocations then accepts only its completed response and schema", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...info, status: "in_progress" }))
      .mockResolvedValueOnce(Response.json({ ...info, status: "in_progress" }))
      .mockResolvedValueOnce(Response.json(info))
      .mockResolvedValueOnce(Response.json(info))
      .mockResolvedValueOnce(Response.json(result()));
    vi.stubGlobal("fetch", fetcher);
    expect(await batchCanResume(env, id, file, call)).toBe(false);
    await expect(
      collectBatch(env, id, file, call, body),
    ).rejects.toBeInstanceOf(SeoBatchPending);
    expect(await batchCanResume(env, id, file, call)).toBe(true);
    expect(await collectBatch(env, id, file, call, body)).toEqual(
      result().response.body,
    );
  });
  it.each([
    "wrong_id",
    "wrong_model",
    "over_budget",
    "schema",
    "failed_batch",
    "other_file",
    "partial",
    "multiline",
  ])("rejects %s", async (kind) => {
    const row = result();
    const batch = { ...info };
    if (kind === "wrong_id") row.custom_id = "seo-other";
    if (kind === "wrong_model") row.response.body.model = "other";
    if (kind === "over_budget") row.response.body.usage.output_tokens = 5000;
    if (kind === "schema") row.response.body.output[0].content[0].text = "{}";
    if (kind === "failed_batch") batch.status = "failed";
    if (kind === "other_file") batch.input_file_id = "file-other";
    if (kind === "partial")
      batch.request_counts = { total: 2, failed: 1, completed: 1 };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json(batch))
        .mockResolvedValueOnce(
          new Response(
            kind === "multiline"
              ? JSON.stringify(row) + "\n" + JSON.stringify(row)
              : JSON.stringify(row),
          ),
        ),
    );
    await expect(
      collectBatch(env, id, file, call, body),
    ).rejects.toBeInstanceOf(SeoBatchTerminal);
  });
  it("uses Batch prices, caps the envelope and rejects optional tools and changes to effort", () => {
    expect(seoBatchUpperCost(body)).toBe(
      new TextEncoder().encode(JSON.stringify(body)).length + 8192 + 15000,
    );
    expect(seoBatchCostBound(272001, 1000)).toBe((272001 + 8192) * 2 + 7500);
    expect(() => seoBatchUpperCost({ ...body, tools: [] })).toThrow();
    expect(() =>
      seoBatchUpperCost({ ...body, reasoning: { effort: "low" } }),
    ).toThrow();
  });
});

it("checks Meta pricing, poll correlation, model and response format", async () => {
  const payload = {
    ...body,
    model: "muse-ember-1.1",
    background: true,
    store: true,
    reasoning: { effort: "max" },
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload)).length;
  expect(seoBatchUpperCost(payload)).toBe(
    Math.ceil(((bytes + 8192) * 7 + payload.max_output_tokens * 35) / 100),
  );
  expect(() =>
    seoBatchUpperCost({ ...payload, reasoning: { effort: "medium" } }),
  ).toThrow();
  expect(() => seoBatchUpperCost({ ...payload, store: false })).toThrow();
  const meta = {
    META_API_KEY_STORE: { get: async () => "fixture" },
  } as unknown as AppEnv;
  const raw = {
    ...result().response.body,
    model: payload.model,
    metadata: { seo_call: call, seo_input: "meta:test" },
  };
  const fetcher = vi.fn(async () => Response.json(raw));
  vi.stubGlobal("fetch", fetcher);
  await expect(
    collectBatch(meta, raw.id, "meta:test", call, payload),
  ).resolves.toEqual(raw);
  await expect(
    collectBatch(meta, raw.id, "meta:test", "wrong", payload),
  ).rejects.toBeInstanceOf(SeoBatchTerminal);
  await expect(
    collectBatch(meta, raw.id, "meta:different", call, payload),
  ).rejects.toBeInstanceOf(SeoBatchTerminal);
  await expect(
    collectBatch(meta, "resp_other", "meta:test", call, payload),
  ).rejects.toBeInstanceOf(SeoBatchTerminal);
  raw.model = "gpt-6.2-sol";
  await expect(
    collectBatch(meta, raw.id, "meta:test", call, payload),
  ).rejects.toBeInstanceOf(SeoBatchTerminal);
  vi.unstubAllGlobals();
});
