import selection from "../config/ai-models.generated.json";
import type { AppEnv } from "./env.ts";
import { seoBatchCostBound } from "./seo-batch-provider.ts";
import { textSchema } from "./seo-text-schema.ts";

const output = {
  plan: 8000,
  discovery: 4000,
  research: 6000,
  generation: 12000,
  review: 16000,
} as const;
export type SeoBatchPhase = keyof typeof output;
export const seoBatchInputBytes: Readonly<Record<SeoBatchPhase, number>> = {
  plan: 32000,
  discovery: 8000,
  research: 8000,
  generation: 38000,
  review: 120000,
};
export function seoBatchMaximumBytes(
  phase: SeoBatchPhase,
  input = seoBatchInputBytes[phase],
) {
  // The capped envelopes are comfortably below the long-context tier even
  // after the executor's conservative input-token margin.
  return seoBatchCostBound(
    Math.min(input, seoBatchInputBytes[phase]),
    output[phase],
  );
}

export function readSeoBatchSelection() {
  const route = selection.features["seo.editorial.background"];
  if (
    selection.schema_version !== 1 ||
    !/^\d{4}-\d{2}-\d{2}\.[1-9]\d*$/u.test(selection.policy_revision) ||
    route.profile !== "text.background" ||
    route.provider !== "meta" ||
    route.api_model_id !== "muse-ember-1.1" ||
    route.execution_mode !== "realtime" ||
    route.reasoning_effort !== "max"
  )
    throw Error("seo_batch_policy");
  return {
    model: route.api_model_id,
    effort: route.reasoning_effort,
    policyRevision: selection.policy_revision,
  };
}

export async function loadSeoBatchPolicy(env: AppEnv, jobId: string) {
  return env.CMS_AI_DB.prepare(
    "SELECT COALESCE(r.background_model,r.text_model) AS model,COALESCE(r.background_effort,r.reasoning_effort) AS effort FROM seo_v6_runs r JOIN seo_v6_jobs j USING(run_id) WHERE j.job_id=?",
  )
    .bind(jobId)
    .first<{ model: string; effort: "medium" | "max" }>();
}

export function seoBatchPayload(
  route: { model: string; effort: "medium" | "max" },
  request: Record<string, unknown>,
  phase: SeoBatchPhase,
  enforceInputLimit = true,
) {
  const responses = phase !== "generation";
  const schema = textSchema(request, responses);
  const instructions = responses
    ? request.instructions
    : (request.messages as { content?: unknown }[])?.[0]?.content;
  const input = responses
    ? request.input
    : (request.messages as { content?: unknown }[])?.[1]?.content;
  if (typeof instructions !== "string" || typeof input !== "string")
    throw Error("seo_batch_input");
  const payload = {
    model: route.model,
    ...(route.model === "muse-ember-1.1"
      ? { store: true, background: true }
      : { store: false }),
    reasoning: { effort: route.effort },
    instructions,
    input,
    max_output_tokens: output[phase],
    text: {
      format: {
        type: "json_schema",
        name: "seo_" + phase,
        strict: true,
        schema,
      },
    },
  };
  if (
    enforceInputLimit &&
    new TextEncoder().encode(JSON.stringify(payload)).length >
      seoBatchInputBytes[phase]
  )
    throw Error("seo_stage_input_budget");
  return payload;
}

export async function putSeoBatchEvidence(
  env: AppEnv,
  key: string,
  content: string,
) {
  if (
    await env.CMS_AI_IMAGES.put(key, content, {
      onlyIf: { etagDoesNotMatch: "*" },
    })
  )
    return;
  const existing = await env.CMS_AI_IMAGES.get(key);
  if (!existing || (await existing.text()) !== content)
    throw Error("seo_batch_evidence");
}
