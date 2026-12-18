import type { AppEnv } from "./env.ts";
import { readRegistryMetaSelection } from "./cms-model.ts";
import { MUSE_EMBER_MODEL, MUSE_MODEL } from "./meta.ts";

// This is the compatibility boundary of the v5 Muse adapter and reservation contract.
export function selectSeoEditorialModel() {
  const selection = readRegistryMetaSelection("seo.editorial");
  if (selection.model !== MUSE_EMBER_MODEL)
    throw Error("seo_model_not_allowed");
  return selection;
}

export async function loadSeoV5TextModel(env: AppEnv, jobId: string) {
  const row = await env.CMS_AI_DB.prepare(
    "SELECT COALESCE(r.provider_model,m.text_model) AS text_model FROM seo_v5_job_models m JOIN seo_editorial_jobs j ON j.id=m.job_id LEFT JOIN seo_v5_registry_routes r ON r.run_id=j.run_id WHERE m.job_id=? AND m.version=5 AND m.search_model='parallel-free'",
  )
    .bind(jobId)
    .first<{ text_model: string }>();
  if (row?.text_model !== MUSE_MODEL && row?.text_model !== MUSE_EMBER_MODEL)
    throw Error("seo_model_not_allowed");
  return row.text_model;
}
