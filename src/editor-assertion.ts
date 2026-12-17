import { HttpError } from "./http.ts";

// AD編集者の主体を、Cloudflare Access JWTとは別のサイト別HMAC署名で受け取る。
// 仕様は docs/ad-editor-assertion.md の「ヘッダー仕様」を正とする。
export const EDITOR_ASSERTION_HEADER = "X-Acecore-Cms-Editor-Assertion";
export const EDITOR_ASSERTION_REJECTED_MESSAGE =
  "CMS AIの編集者認証を確認できません。";

const SIGNATURE_CONTEXT = "cms-ai-editor-assertion.v1.";
const PROTOCOL_VERSION = 1;
const MAX_HEADER_LENGTH = 2048;
const MIN_SECRET_BYTES = 32;
const SIGNATURE_BYTES = 32;
const LIFETIME_SECONDS = 60;
const MAX_CLOCK_SKEW_SECONDS = 30;
const HEADER_PATTERN = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;
const SUBJECT_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
// payloadのキーはこの集合と完全一致する必要がある（ソート済み）。
const PAYLOAD_KEYS = ["exp", "iat", "m", "p", "site", "sub", "v"];

export function isEditorAssertionSecretUsable(
  secret: string | undefined,
): secret is string {
  return (
    typeof secret === "string" &&
    new TextEncoder().encode(secret).byteLength >= MIN_SECRET_BYTES
  );
}

// 検証に成功した場合は署名済みの sub（AD ユーザー名、大文字小文字は元のまま）を返す。
// 失敗理由は利用者へ返さず、ヘッダー値・秘密・署名をログへ出さない。
export async function verifyEditorAssertion(
  request: Request,
  secret: string,
  siteId: string,
  nowSeconds = currentUnixSeconds(),
): Promise<string> {
  const value = request.headers.get(EDITOR_ASSERTION_HEADER) || "";
  const match =
    value.length <= MAX_HEADER_LENGTH ? HEADER_PATTERN.exec(value) : null;

  if (!match) throw rejected();

  const [, payloadB64, signatureB64] = match;
  const signature = decodeBase64Url(signatureB64);

  if (!signature || signature.byteLength !== SIGNATURE_BYTES) throw rejected();

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    signature,
    new TextEncoder().encode(SIGNATURE_CONTEXT + payloadB64),
  );

  if (!valid) throw rejected();

  const payloadBytes = decodeBase64Url(payloadB64);

  if (!payloadBytes) throw rejected();

  let data: unknown;

  try {
    data = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        payloadBytes,
      ),
    );
  } catch {
    throw rejected();
  }

  const url = new URL(request.url);

  return parsePayload(data, {
    method: request.method,
    nowSeconds,
    pathAndQuery: url.pathname + url.search,
    siteId,
  });
}

function parsePayload(
  data: unknown,
  expected: {
    method: string;
    nowSeconds: number;
    pathAndQuery: string;
    siteId: string;
  },
): string {
  if (!isRecord(data)) throw rejected();

  const keys = Object.keys(data).sort();

  if (
    keys.length !== PAYLOAD_KEYS.length ||
    keys.some((key, index) => key !== PAYLOAD_KEYS[index])
  )
    throw rejected();

  const { v, site, sub, m, p, iat, exp } = data;

  if (
    v !== PROTOCOL_VERSION ||
    site !== expected.siteId ||
    typeof sub !== "string" ||
    !SUBJECT_PATTERN.test(sub) ||
    m !== expected.method ||
    p !== expected.pathAndQuery ||
    typeof iat !== "number" ||
    typeof exp !== "number" ||
    !Number.isSafeInteger(iat) ||
    !Number.isSafeInteger(exp) ||
    exp - iat !== LIFETIME_SECONDS ||
    iat > expected.nowSeconds + MAX_CLOCK_SKEW_SECONDS ||
    expected.nowSeconds >= exp
  )
    throw rejected();

  return sub;
}

function rejected() {
  return new HttpError(401, EDITOR_ASSERTION_REJECTED_MESSAGE);
}

function currentUnixSeconds() {
  return Math.floor(Date.now() / 1000);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function encodeBase64Url(bytes: Uint8Array) {
  let binary = "";

  for (const byte of bytes) binary += String.fromCharCode(byte);

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// 正規形（再エンコードして一致する）だけを受け入れ、末尾ビットの違う別表現の署名を拒否する。
function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (value.length % 4 === 1) return null;

  const base64 = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  let binary: string;

  try {
    binary = atob(base64);
  } catch {
    return null;
  }

  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));

  return encodeBase64Url(bytes) === value ? bytes : null;
}
