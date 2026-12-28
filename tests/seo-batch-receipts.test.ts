import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { executeSeoBatch, SeoBatchPending } from "../src/seo-batch.ts";
import type { AppEnv } from "../src/env.ts";

afterEach(() => vi.unstubAllGlobals());
it.each(["legacy", "meta"])(
  "never resubmits or reserves twice after a lost %s acknowledgement",
  testReceipt,
);
async function testReceipt(provider: string) {
  const sql = new DatabaseSync(":memory:");
  try {
    sql.exec(
      readFileSync(
        new URL("../migrations/0004_seo_budget.sql", import.meta.url),
        "utf8",
      ),
    );
    sql.exec(
      "ALTER TABLE seo_budget_runs ADD run_limit_micros INTEGER; CREATE TABLE seo_v6_jobs(job_id TEXT PRIMARY KEY); CREATE TABLE seo_v5_model_calls(call_id TEXT PRIMARY KEY,job_id TEXT,phase TEXT,model TEXT,request_sha256 TEXT,budget_run_id TEXT); INSERT INTO seo_v6_jobs VALUES ('job')",
    );
    sql.exec(
      readFileSync(
        new URL("../migrations/0053_seo_batch_receipts.sql", import.meta.url),
        "utf8",
      ),
    );
    function prepare(query: string) {
      function bound(params: any[]) {
        return {
          bind: (...values: any[]) => bound(values),
          first: async () => sql.prepare(query).get(...params) ?? null,
          run: async () => ({
            meta: { changes: sql.prepare(query).run(...params).changes },
          }),
        };
      }
      return bound([]);
    }
    const entries = new Map<string, string>();
    const env = {
      CMS_AI_DB: {
        prepare,
        batch: async (stmts: { run: () => Promise<unknown> }[]) => {
          sql.exec("BEGIN");
          try {
            const out = [];
            for (const stmt of stmts) out.push(await stmt.run());
            sql.exec("COMMIT");
            return out;
          } catch (e) {
            sql.exec("ROLLBACK");
            throw e;
          }
        },
      },
      CMS_AI_IMAGES: {
        get: async (key: string) =>
          entries.has(key)
            ? {
                json: async () => JSON.parse(entries.get(key)!),
                text: async () => entries.get(key)!,
              }
            : null,
        put: async (key: string, value: string) => {
          if (entries.has(key)) return null;
          entries.set(key, value);
          return {};
        },
      },
      OPENAI_API_KEY_STORE: { get: async () => "fixture" },
    } as unknown as AppEnv;
    const args = {
      runId: "seo-00000000-0000-4000-a000-000000000001",
      jobId: "job",
      callId: "seo-00000000-0000-4000-a000-000000000002",
      phase: "plan" as const,
      articleKey: "site:path.md",
      deadline: Date.now() + 86400_000 * 3,
      budgetVersion: 2,
      payload: {
        model: "gpt-6.2-sol",
        store: false,
        reasoning: { effort: "medium" },
        input: "fixture",
        max_output_tokens: 2000,
        text: {
          format: {
            name: "p",
            type: "json_schema",
            strict: true,
            schema: {
              type: "object",
              properties: {},
              required: [],
              additionalProperties: false,
            },
          },
        },
      },
    };
    if (provider === "meta") {
      Object.assign(args.payload, {
        model: "muse-ember-1.1",
        reasoning: { effort: "max" },
        background: true,
        store: true,
      });
      env.META_API_KEY_STORE = { get: async () => "fixture" };
      const lost = vi.fn(async () => {
        throw Error("lost");
      });
      vi.stubGlobal("fetch", lost);
      const RequestImpl = Request;
      vi.stubGlobal(
        "Request",
        class extends RequestImpl {
          constructor() {
            throw new TypeError("invalid request");
          }
        },
      );
      await expect(executeSeoBatch(env, args)).rejects.toBeInstanceOf(
        SeoBatchPending,
      );
      expect(lost).not.toHaveBeenCalled();
      expect(
        sql.prepare("SELECT status FROM seo_batch_receipts").get(),
      ).toEqual({ status: "uploaded" });
      vi.stubGlobal("Request", RequestImpl);
      for (let i = 0; i < 3; i++)
        await expect(executeSeoBatch(env, args)).rejects.toBeInstanceOf(
          SeoBatchPending,
        );
      expect(lost).toHaveBeenCalledTimes(1);
      expect(
        sql.prepare("SELECT COUNT(*) AS n,status FROM seo_budget_calls").get(),
      ).toEqual({ n: 1, status: "reserved" });
      return;
    }
    const batch = {
      id: "batch_fixture",
      input_file_id: "file-input",
      endpoint: "/v1/responses",
      metadata: { seo_call: args.callId },
      status: "completed",
      request_counts: { total: 1, failed: 0, completed: 1 },
      output_file_id: "file-output",
    };
    const raw = {
      model: args.payload.model,
      status: "completed",
      usage: { input_tokens: 10, output_tokens: 3 },
      output: [
        {
          role: "assistant",
          type: "message",
          status: "completed",
          content: [{ type: "output_text", text: "{}" }],
        },
      ],
    };
    let creates = 0;
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/files"))
        return Response.json({ id: "file-input", purpose: "batch" });
      if (url.endsWith("/batches") && init.method === "POST") {
        creates++;
        throw Error("acknowledgement lost");
      }
      if (url.includes("/batches?"))
        return Response.json({ data: [batch], has_more: false });
      if (url.endsWith("/batches/batch_fixture")) return Response.json(batch);
      if (url.endsWith("/files/file-output/content"))
        return Response.json({
          custom_id: args.callId,
          error: null,
          response: { status_code: 200, body: raw },
        });
      throw Error("unexpected fixture path");
    });
    vi.stubGlobal("fetch", fetcher);
    await expect(executeSeoBatch(env, args)).rejects.toBeInstanceOf(
      SeoBatchPending,
    );
    expect(sql.prepare("SELECT status FROM seo_batch_receipts").get()).toEqual({
      status: "submitting",
    });
    await expect(executeSeoBatch(env, args)).rejects.toBeInstanceOf(
      SeoBatchPending,
    );
    expect(sql.prepare("SELECT status FROM seo_batch_receipts").get()).toEqual({
      status: "submitted",
    });
    await expect(executeSeoBatch(env, args)).resolves.toEqual(raw);
    const requests = fetcher.mock.calls.length;
    await expect(executeSeoBatch(env, args)).resolves.toEqual(raw);
    await expect(
      executeSeoBatch(env, {
        ...args,
        payload: { ...args.payload, input: "different" },
      }),
    ).rejects.toThrow("mismatch");
    await expect(
      executeSeoBatch(env, { ...args, deadline: args.deadline + 1000 }),
    ).rejects.toThrow("mismatch");
    expect(fetcher).toHaveBeenCalledTimes(requests);
    expect(creates).toBe(1);
    expect(
      sql.prepare("SELECT COUNT(*) AS n,status FROM seo_budget_calls").get(),
    ).toEqual({ n: 1, status: "complete" });
  } finally {
    sql.close();
  }
}
