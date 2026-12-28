import type { AppEnv } from "./env.ts";
import { assertStrictSchema } from "./seo-deepseek.ts";
import { textSchema } from "./seo-text-schema.ts";

type Payload = Record<string, unknown>;
const url = "https://api.openai.com/v1";
const fileId = /^file-[A-Za-z0-9_-]{1,120}$/;
const batchId = /^batch_[A-Za-z0-9_-]{1,120}$/;
const rowLimit = 2_000_000;

export class SeoBatchPending extends Error {
  constructor() {
    super("seo_batch_pending");
  }
}
export class SeoBatchTerminal extends Error {
  constructor() {
    super("seo_batch_invalid_or_failed");
  }
}

function record(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function seoBatchCostBound(bytes: number, output: number) {
  if (
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    bytes > 900000 ||
    !Number.isSafeInteger(output) ||
    output < 1 ||
    output > 48000
  )
    throw Error("seo_batch_bound");
  const input = bytes + 8192;
  // Sol Batch, micro-USD per token. Reserve uncached input, including the long-context premium.
  return input > 272000
    ? Math.ceil(input * 2 + output * 7.5)
    : input + output * 5;
}

export function seoBatchUpperCost(body: Payload) {
  if (
    !record(body.reasoning) ||
    !(body.model === "muse-ember-1.1"
      ? body.store === true &&
        body.background === true &&
        body.reasoning.effort === "max"
      : body.model === "gpt-6.2-sol" &&
        body.store === false &&
        body.reasoning.effort === "medium" &&
        (body.background === undefined || body.background === false)) ||
    Object.keys(body.reasoning).length !== 1 ||
    !record(body.text) ||
    !record(body.text.format) ||
    body.text.format.strict !== true ||
    (body.instructions !== undefined &&
      typeof body.instructions !== "string") ||
    !(
      typeof body.input === "string" ||
      (Array.isArray(body.input) &&
        body.input.length > 0 &&
        body.input.every(
          (msg: unknown) =>
            record(msg) &&
            ["system", "developer", "user", "assistant"].includes(msg.role) &&
            typeof msg.content === "string",
        ))
    ) ||
    Object.keys(body).some(
      (k) =>
        ![
          "model",
          "input",
          "instructions",
          "reasoning",
          "store",
          "text",
          "max_output_tokens",
          "truncation",
          "background",
        ].includes(k),
    ) ||
    (body.truncation !== undefined && body.truncation !== "disabled")
  )
    throw Error("seo_batch_bound");
  textSchema(body, true);
  const bytes = new TextEncoder().encode(JSON.stringify(body)).length;
  const limit = body.max_output_tokens as number;
  const sol = seoBatchCostBound(bytes, limit);
  return body.model === "muse-ember-1.1"
    ? Math.ceil(((bytes + 8192) * 7 + limit * 35) / 100)
    : sol;
}

async function readLimited(res: Response) {
  const reader = res.body?.getReader();
  if (!reader) throw new SeoBatchTerminal();
  const decoder = new TextDecoder();
  let bytes = 0,
    text = "";
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) return text + decoder.decode();
      bytes += item.value.length;
      if (bytes > rowLimit) {
        await reader.cancel();
        throw new SeoBatchTerminal();
      }
      text += decoder.decode(item.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

async function request(
  env: AppEnv,
  path: string,
  init: RequestInit = {},
  claim?: () => Promise<void>,
) {
  const meta = path === "/responses" || path.startsWith("/responses/");
  const stage = meta
    ? "background"
    : path === "/files"
      ? "upload"
      : path === "/batches"
        ? "submit"
        : path.startsWith("/batches")
          ? "batch_read"
          : "file_read";
  let key: string | undefined;
  try {
    key = (
      await (meta ? env.META_API_KEY_STORE : env.OPENAI_API_KEY_STORE)?.get()
    )?.trim();
    if (!key) throw Error();
  } catch {
    console.warn(
      JSON.stringify({
        event: "seo_batch_provider_unavailable",
        stage,
        code: "credentials",
      }),
    );
    throw Error("seo_batch_credentials_missing");
  }
  const headers = new Headers(init.headers);
  headers.set("Authorization", "Bearer " + key);
  const endpoint = (meta ? "https://api.meta.ai/v1" : url) + path;
  // Workers reject redirect: "error" before dispatch. Never forward credentials.
  const options: RequestInit = {
    ...init,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(25000),
  };
  // Validate the exact request before consuming the one-shot submission claim.
  const prepared = claim ? new Request(endpoint, options) : null;
  if (claim) await claim();
  let res: Response;
  try {
    res = prepared ? await fetch(prepared) : await fetch(endpoint, options);
  } catch {
    console.warn(
      JSON.stringify({
        event: "seo_batch_provider_unavailable",
        stage,
        code: "network",
      }),
    );
    throw new SeoBatchPending();
  }
  if (res.redirected || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel();
    throw new SeoBatchTerminal();
  }
  if (!res.ok) {
    await res.body?.cancel();
    console.warn(
      JSON.stringify({
        event: "seo_batch_provider_unavailable",
        stage,
        code:
          res.status === 429
            ? "rate_limit"
            : res.status >= 500
              ? "server"
              : [408, 409, 425].includes(res.status)
                ? "transient"
                : "rejected",
      }),
    );
    if ([408, 409, 425, 429].includes(res.status) || res.status >= 500)
      throw new SeoBatchPending();
    throw new SeoBatchTerminal();
  }
  return readLimited(res);
}

function parse(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    throw new SeoBatchTerminal();
  }
}

export async function uploadBatchInput(
  env: AppEnv,
  callId: string,
  body: Payload,
): Promise<string> {
  const data = new FormData();
  const line = {
    custom_id: callId,
    method: "POST",
    url: "/v1/responses",
    body,
  };
  data.set("purpose", "batch");
  data.set(
    "file",
    new Blob([JSON.stringify(line) + "\n"], { type: "application/jsonl" }),
    callId + ".jsonl",
  );
  data.set("expires_after[anchor]", "created_at");
  data.set("expires_after[seconds]", String(3 * 86400));
  const result = parse(
    await request(env, "/files", { method: "POST", body: data }),
  );
  if (!fileId.test(result?.id) || result.purpose !== "batch")
    throw new SeoBatchTerminal();
  return result.id;
}

function matches(obj: any, inputId: string, callId: string) {
  return (
    record(obj) &&
    batchId.test(obj.id) &&
    obj.endpoint === "/v1/responses" &&
    obj.input_file_id === inputId &&
    obj.metadata?.seo_call === callId
  );
}
export async function createBatch(
  env: AppEnv,
  inputId: string,
  callId: string,
): Promise<string> {
  if (!fileId.test(inputId)) throw new SeoBatchTerminal();
  const result = parse(
    await request(env, "/batches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input_file_id: inputId,
        endpoint: "/v1/responses",
        completion_window: "24h",
        metadata: { seo_call: callId },
      }),
    }),
  );
  if (!matches(result, inputId, callId))
    throw Error("seo_batch_create_unconfirmed");
  return result.id;
}

export async function findSubmittedBatch(
  env: AppEnv,
  inputId: string,
  callId: string,
  createdAt: number,
): Promise<string | null> {
  if (inputId.startsWith("meta:")) return null; // no receipt, never repeat POST
  // Pagination starts at the newest batch. An absent result never permits a second create.
  let after = "";
  for (let page = 0; page < 20; page++) {
    const list = parse(
      await request(
        env,
        "/batches?limit=100" + (after ? "&after=" + after : ""),
      ),
    );
    if (!Array.isArray(list?.data)) throw new SeoBatchTerminal();
    const found = list.data.filter((item: unknown) =>
      matches(item, inputId, callId),
    );
    if (found.length > 1) throw new SeoBatchTerminal();
    if (found.length === 1) return found[0].id;
    const last = list.data.at(-1);
    if (
      !list.has_more ||
      (Number.isFinite(last?.created_at) &&
        last.created_at * 1000 < createdAt - 60000)
    )
      return null;
    if (!batchId.test(last?.id) || last.id === after)
      throw new SeoBatchTerminal();
    after = last.id;
  }
  return null;
}

export async function batchCanResume(
  env: AppEnv,
  id: string,
  inputId: string,
  callId: string,
) {
  if (inputId.startsWith("meta:")) {
    const info = await readMeta(env, id, inputId, callId);
    return !["queued", "in_progress"].includes(info.status);
  }
  if (!batchId.test(id) || !fileId.test(inputId)) throw new SeoBatchTerminal();
  const info = parse(await request(env, "/batches/" + id));
  if (info?.id !== id || !matches(info, inputId, callId))
    throw new SeoBatchTerminal();
  return !["validating", "in_progress", "finalizing", "cancelling"].includes(
    info.status,
  );
}
export async function collectBatch(
  env: AppEnv,
  id: string,
  inputId: string,
  callId: string,
  body: Payload,
): Promise<Record<string, unknown>> {
  if (body.model === "muse-ember-1.1") {
    const raw = await readMeta(env, id, inputId, callId);
    if (["queued", "in_progress"].includes(raw.status))
      throw new SeoBatchPending();
    return checkedResult(
      { custom_id: callId, response: { status_code: 200, body: raw } },
      callId,
      body,
    );
  }
  if (!batchId.test(id) || !fileId.test(inputId)) throw new SeoBatchTerminal();
  const info = parse(await request(env, "/batches/" + id));
  if (info?.id !== id || !matches(info, inputId, callId))
    throw new SeoBatchTerminal();
  if (
    ["validating", "in_progress", "finalizing", "cancelling"].includes(
      info.status,
    )
  )
    throw new SeoBatchPending();
  if (
    info.status !== "completed" ||
    !fileId.test(info.output_file_id) ||
    info.error_file_id ||
    info.request_counts?.total !== 1 ||
    info.request_counts.completed !== 1 ||
    info.request_counts.failed !== 0
  )
    throw new SeoBatchTerminal();
  const line = parse(
    (await request(env, "/files/" + info.output_file_id + "/content")).trim(),
  );
  return checkedResult(line, callId, body);
}

function checkedResult(line: any, callId: string, body: Payload) {
  const raw = line?.response?.body;
  const model = String(body.model);
  if (
    line?.custom_id !== callId ||
    line.error ||
    line.response?.status_code !== 200 ||
    !record(raw) ||
    raw.status !== "completed" ||
    raw.error ||
    raw.incomplete_details ||
    !(
      raw.model === model ||
      (typeof raw.model === "string" &&
        raw.model.startsWith(model + "-") &&
        /^\d{4}-\d{2}-\d{2}$/.test(raw.model.slice(model.length + 1)))
    ) ||
    !Array.isArray(raw.output) ||
    raw.output.some(
      (x: unknown) => !record(x) || !["reasoning", "message"].includes(x.type),
    )
  )
    throw new SeoBatchTerminal();
  const messages = raw.output.filter((x: any) => x.type === "message");
  const msg = messages[0],
    content = msg?.content;
  if (
    messages.length !== 1 ||
    msg.role !== "assistant" ||
    msg.status !== "completed" ||
    !Array.isArray(content) ||
    content.length !== 1 ||
    content[0]?.type !== "output_text" ||
    typeof content[0].text !== "string"
  )
    throw new SeoBatchTerminal();
  const bytes = new TextEncoder().encode(JSON.stringify(body)).length;
  if (
    !Number.isSafeInteger(raw.usage?.input_tokens) ||
    !Number.isSafeInteger(raw.usage?.output_tokens) ||
    raw.usage.input_tokens < 0 ||
    raw.usage.output_tokens < 0 ||
    raw.usage.input_tokens > bytes + 8192 ||
    raw.usage.output_tokens > Number(body.max_output_tokens)
  )
    throw new SeoBatchTerminal();
  try {
    assertStrictSchema(parse(content[0].text), textSchema(body, true));
  } catch {
    throw new SeoBatchTerminal();
  }
  return raw;
}

const responseId = /^resp_[A-Za-z0-9_-]{1,180}$/u;
export async function createSeoBackground(
  env: AppEnv,
  callId: string,
  inputId: string,
  payload: Payload,
  claim: () => Promise<void>,
) {
  if (!inputId.startsWith("meta:") || payload.model !== "muse-ember-1.1")
    throw new SeoBatchTerminal();
  const response = parse(
    await request(
      env,
      "/responses",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payload,
          metadata: { seo_call: callId, seo_input: inputId },
        }),
      },
      claim,
    ),
  );
  if (
    !responseId.test(response?.id) ||
    response.background !== true ||
    (response.model && response.model !== payload.model)
  )
    throw new SeoBatchTerminal();
  return String(response.id);
}

async function readMeta(
  env: AppEnv,
  id: string,
  inputId: string,
  callId: string,
) {
  if (!responseId.test(id) || !inputId.startsWith("meta:"))
    throw new SeoBatchTerminal();
  const info = parse(await request(env, "/responses/" + id));
  if (
    info?.id !== id ||
    info.model !== "muse-ember-1.1" ||
    info.metadata?.seo_call !== callId ||
    info.metadata?.seo_input !== inputId
  )
    throw new SeoBatchTerminal();
  return info;
}
