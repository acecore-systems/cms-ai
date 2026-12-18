import { executeSeoBatch } from "./seo-batch.ts";
import {
  loadSeoBatchPolicy,
  putSeoBatchEvidence,
  seoBatchPayload,
} from "./seo-batch-policy.ts";
import { assertStrictSchema } from "./seo-deepseek.ts";
import { loadSeoV5TextModel } from "./seo-model-policy.ts";
import { loadSeoMuseEffort } from "./seo-muse-effort.ts";
import type { AppEnv } from "./env.ts";
import { callMeta, MUSE_MODEL } from "./meta.ts";
import {
  musePayload,
  museUpperCost,
  validateMuseResponse,
} from "./seo-muse.ts";
import { textSchema } from "./seo-text-schema.ts";
import { SeoBudget, sha256 } from "./seo-budget.ts";
import { assertStageInput } from "./seo-stage-budget.ts";
import { assertPlanOutputPreflight } from "./seo-plan-output.ts";
import { SEO_LONG_TEXT_MS } from "./seo-time-bounds.ts";

export async function seoMuseTextResponse(
  env: AppEnv,
  args: {
    runId: string;
    jobId: string;
    callId: string;
    articleKey: string;
    deadline: number;
    request: Record<string, unknown>;
    phase: "plan" | "review" | "discovery" | "research";
    modelVersion?: 4 | 5;
    batch?: boolean;
    budgetVersion?: number;
    recovery?: number;
    reviewOutput?: number;
  },
) {
  if (args.batch) {
    const route = await loadSeoBatchPolicy(env, args.jobId);
    if (args.modelVersion !== 5 || !route) throw Error("seo_batch_policy");
    const payload = seoBatchPayload(route, args.request, args.phase);
    assertStageInput(
      args.phase === "discovery" ? "research" : args.phase,
      payload,
      args.budgetVersion,
      args.recovery,
      args.reviewOutput,
    );
    const raw = (await executeSeoBatch(env, {
      ...args,
      payload,
      budgetVersion: args.budgetVersion ?? 1,
    })) as {
      id: string;
      status: string;
      output: {
        type: string;
        role?: string;
        status?: string;
        content?: { type: string; text?: string }[];
      }[];
    };
    const messages = raw.output?.filter((item) => item.type === "message");
    const text = messages?.[0]?.content?.[0]?.text;
    if (
      raw.status !== "completed" ||
      messages?.length !== 1 ||
      messages[0].role !== "assistant" ||
      messages[0].status !== "completed" ||
      messages[0].content?.length !== 1 ||
      messages[0].content[0]?.type !== "output_text" ||
      typeof text !== "string"
    )
      throw Error("seo_batch_text");
    assertStrictSchema(JSON.parse(text), textSchema(args.request, true));
    await putSeoBatchEvidence(
      env,
      "seo-responses/" + args.callId + ".json",
      JSON.stringify(raw),
    );
    return raw;
  }
  const budget = new SeoBudget(env.CMS_AI_DB);
  let reserved = false;
  try {
    const request = args.request;
    const model =
      args.modelVersion === 5
        ? await loadSeoV5TextModel(env, args.jobId)
        : MUSE_MODEL;
    const schema = textSchema(request, true),
      payload = musePayload(
        request,
        true,
        await loadSeoMuseEffort(env, args.jobId, args.phase),
        model,
      );
    assertStageInput(
      args.phase === "discovery" ? "research" : args.phase,
      payload,
      args.budgetVersion,
      args.recovery,
      args.reviewOutput,
    );
    if (args.phase === "plan")
      await assertPlanOutputPreflight(
        env,
        args.jobId,
        args.runId,
        payload,
        args.modelVersion ?? 4,
      );
    const amount = museUpperCost(payload);
    const raw = await callMeta(
      env,
      payload,
      args.deadline,
      async () => {
        await budget.reserve(
          args.runId,
          args.callId,
          args.articleKey,
          await sha256(JSON.stringify(payload)),
          amount,
          Date.now(),
          args.deadline,
          args.budgetVersion,
          {
            jobId: args.jobId,
            phase: args.phase,
            model,
            modelVersion: args.modelVersion ?? 4,
          },
        );
        reserved = true;
      },
      async (value) => {
        if (
          !(await env.CMS_AI_IMAGES.put(
            "seo-provider-responses/" + args.callId + ".json",
            JSON.stringify(value),
            { onlyIf: { etagDoesNotMatch: "*" } },
          ))
        )
          throw Error("seo_response_storage");
      },
      SEO_LONG_TEXT_MS,
    );
    const text = validateMuseResponse(raw, payload, schema, args.deadline);
    const result = {
      adapterVersion: 1,
      provider: "meta",
      model,
      id: raw.id,
      status: "completed",
      usage: {
        input_tokens: raw.usage.prompt_tokens,
        output_tokens: raw.usage.completion_tokens,
      },
      output: [
        {
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text, annotations: [] }],
        },
      ],
    };
    if (
      !(await env.CMS_AI_IMAGES.put(
        "seo-responses/" + args.callId + ".json",
        JSON.stringify(result),
        { onlyIf: { etagDoesNotMatch: "*" } },
      ))
    )
      throw Error("seo_response_storage");
    if (Date.now() >= args.deadline) throw Error("seo_deadline");
    await budget.finish(args.callId, "complete");
    return result;
  } catch {
    if (reserved)
      await budget.finish(args.callId, "unresolved").catch(() => {});
    throw Error("seo_research_call");
  }
}
