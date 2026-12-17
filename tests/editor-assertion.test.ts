import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { authenticateSiteRequest } from "../src/auth.ts";
import type { AppEnv } from "../src/env.ts";

const HEADER = "X-Acecore-Cms-Editor-Assertion";
const SECRET = "cms-ai-editor-assertion-test-vector-secret-0123456789";
const OTHER_SECRET = "another-cms-ai-editor-assertion-secret-0123456789";
const SIGNING_CONTEXT = "cms-ai-editor-assertion.v1.";
const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

// 両リポジトリで同一の固定ベクタ（acecore-net の tests/cms-proxy.test.mjs と一致させる）
const VECTOR_PAYLOAD =
  '{"v":1,"site":"acecore-net","sub":"Taro.Yamada","m":"POST","p":"/admin/api/ai/jobs?x=1","iat":1800000000,"exp":1800000060}';
const VECTOR_HEADER =
  "eyJ2IjoxLCJzaXRlIjoiYWNlY29yZS1uZXQiLCJzdWIiOiJUYXJvLllhbWFkYSIsIm0iOiJQT1NUIiwicCI6Ii9hZG1pbi9hcGkvYWkvam9icz94PTEiLCJpYXQiOjE4MDAwMDAwMDAsImV4cCI6MTgwMDAwMDA2MH0.V6oeLyMVBmM57f32i4L850ayCJl6D5rl2XkTXTGZw0A";
const VECTOR_NOW_SECONDS = 1800000010;

const NOW = 1800000010;
const JOBS_URL = "https://acecore.net/admin/api/ai/jobs?x=1";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setNow(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("CMS AI 編集者署名ヘッダー", () => {
  it("正しい署名のAD編集者を小文字の主体とeditor roleとして解決し、D1を参照しない", async () => {
    const identity = await authenticateSiteRequest(
      jobsRequest(assertionFor(claims(NOW))),
      createEnv(),
    );

    expect(identity.email).toBe("taro.yamada@ad.acecore.dev");
    expect(identity.site.id).toBe("acecore-net");
    expect(identity.membership).toEqual({
      createdAt: "1970-01-01T00:00:00.000Z",
      createdBy: "directory:acecore-net",
      enabled: true,
      principalEmail: "taro.yamada@ad.acecore.dev",
      role: "editor",
      siteId: "acecore-net",
      updatedAt: "1970-01-01T00:00:00.000Z",
    });
  });

  it("固定ベクタを検証に成功させ、Web Cryptoで再計算しても同じヘッダー値になる", async () => {
    setNow(VECTOR_NOW_SECONDS);

    const identity = await authenticateSiteRequest(
      jobsRequest(VECTOR_HEADER),
      createEnv(),
    );

    expect(identity.email).toBe("taro.yamada@ad.acecore.dev");

    const payloadB64 = Buffer.from(VECTOR_PAYLOAD, "utf8").toString(
      "base64url",
    );
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(SIGNING_CONTEXT + payloadB64),
    );

    expect(
      payloadB64 + "." + Buffer.from(signature).toString("base64url"),
    ).toBe(VECTOR_HEADER);
  });

  it("iat+30秒の境界と、exp-1秒の境界は受け入れる", async () => {
    await expect(
      authenticateSiteRequest(
        jobsRequest(assertionFor(claims(NOW + 30))),
        createEnv(),
      ),
    ).resolves.toMatchObject({ email: "taro.yamada@ad.acecore.dev" });

    await expect(
      authenticateSiteRequest(
        jobsRequest(assertionFor(claims(NOW - 59))),
        createEnv(),
      ),
    ).resolves.toMatchObject({ email: "taro.yamada@ad.acecore.dev" });
  });

  it("署名ヘッダーがあればAccess JWTは見ない", async () => {
    const request = new Request(JOBS_URL, {
      method: "POST",
      headers: {
        [HEADER]: assertionFor(claims(NOW)),
        "Cf-Access-Jwt-Assertion": "not-a-valid-access-jwt",
      },
    });

    await expect(
      authenticateSiteRequest(request, createEnv()),
    ).resolves.toMatchObject({
      email: "taro.yamada@ad.acecore.dev",
    });
  });

  it("ヘッダーなしのacecore-netは従来のAccess経路のままで、audience未設定なら503", async () => {
    await expectRejected(
      new Request("https://acecore.net/admin/api/ai/session"),
      createEnv(),
      503,
    );
  });

  it("ヘッダーなしのHattは従来のAccess経路のままで、JWTがなければ401", async () => {
    await expectRejected(
      new Request("https://hatt.acecore.net/admin/api/ai/session"),
      createEnv(),
      401,
    );
  });

  it("署名設定のないサイトへの署名ヘッダーは有効な署名でもAccessへ戻さず401", async () => {
    const request = new Request(
      "https://hatt.acecore.net/admin/api/ai/session",
      {
        headers: {
          [HEADER]: assertionFor(
            claims(NOW, { site: "homepage-hatt", p: "/admin/api/ai/session" }),
          ),
        },
      },
    );

    await expectRejected(request, createEnv(), 401);
  });

  it.each([
    [
      "別の秘密で署名した値",
      () => jobsRequest(assertionFor(claims(NOW), OTHER_SECRET)),
    ],
    [
      "payloadを改ざんした値（署名は元のまま）",
      () => {
        const [, signature] = validHeader().split(".");
        const forged = encodePayload(claims(NOW, { sub: "attacker" }));
        return jobsRequest(forged + "." + signature);
      },
    ],
    [
      "別サイトのsiteを正しく署名した値",
      () => jobsRequest(assertionFor(claims(NOW, { site: "homepage-hatt" }))),
    ],
    [
      "期限ちょうど（now=exp）",
      () => jobsRequest(assertionFor(claims(NOW - 60))),
    ],
    ["期限切れ（exp超過）", () => jobsRequest(assertionFor(claims(NOW - 120)))],
    ["iatが31秒先", () => jobsRequest(assertionFor(claims(NOW + 31)))],
    [
      "exp-iatが61秒",
      () => jobsRequest(assertionFor(claims(NOW, { exp: NOW + 61 }))),
    ],
    [
      "exp-iatが59秒",
      () => jobsRequest(assertionFor(claims(NOW, { exp: NOW + 59 }))),
    ],
    [
      "methodがGET（署名はPOST）",
      () => jobsRequest(validHeader(), { method: "GET" }),
    ],
    [
      "pathが違う",
      () =>
        jobsRequest(validHeader(), {
          url: "https://acecore.net/admin/api/ai/jobs",
        }),
    ],
    [
      "queryが違う",
      () =>
        jobsRequest(validHeader(), {
          url: "https://acecore.net/admin/api/ai/jobs?x=2",
        }),
    ],
    [
      "余分なキーを含む",
      () => jobsRequest(assertionFor(claims(NOW, { extra: 1 }))),
    ],
    [
      "expキーがない",
      () =>
        jobsRequest(
          assertionFor(
            Object.fromEntries(
              Object.entries(claims(NOW)).filter(([key]) => key !== "exp"),
            ),
          ),
        ),
    ],
    ["subが空", () => jobsRequest(assertionFor(claims(NOW, { sub: "" })))],
    [
      "subに空白を含む",
      () => jobsRequest(assertionFor(claims(NOW, { sub: "Taro Yamada" }))),
    ],
    [
      "subが65文字",
      () => jobsRequest(assertionFor(claims(NOW, { sub: "a".repeat(65) }))),
    ],
    [
      "subに日本語を含む",
      () => jobsRequest(assertionFor(claims(NOW, { sub: "太郎" }))),
    ],
    ["vが2", () => jobsRequest(assertionFor(claims(NOW, { v: 2 })))],
    [
      "iatが文字列",
      () => jobsRequest(assertionFor(claims(NOW, { iat: String(NOW) }))),
    ],
    [
      "iatが整数でない",
      () =>
        jobsRequest(
          assertionFor(claims(NOW, { iat: NOW + 0.5, exp: NOW + 60.5 })),
        ),
    ],
    [
      "iatが安全な整数の範囲外",
      () =>
        jobsRequest(
          assertionFor(claims(NOW, { iat: 2 ** 53, exp: 2 ** 53 + 60 })),
        ),
    ],
    [
      "payloadがJSONでない",
      () => jobsRequest(signedRawPayload(Buffer.from("not json", "utf8"))),
    ],
    [
      "payloadがJSON配列",
      () => jobsRequest(signedRawPayload(Buffer.from("[1]", "utf8"))),
    ],
    [
      "payloadの先頭にBOMがある",
      () =>
        jobsRequest(
          signedRawPayload(
            Buffer.concat([
              Buffer.from([0xef, 0xbb, 0xbf]),
              Buffer.from(JSON.stringify(claims(NOW)), "utf8"),
            ]),
          ),
        ),
    ],
    [
      "payloadが不正なUTF-8",
      () =>
        jobsRequest(
          signedRawPayload(
            Buffer.concat([
              Buffer.from('{"v":1,"site":"', "utf8"),
              Buffer.from([0xff]),
              Buffer.from('"}', "utf8"),
            ]),
          ),
        ),
    ],
    [
      "署名が31バイト",
      () =>
        jobsRequest(
          validPayloadB64() + "." + Buffer.alloc(31).toString("base64url"),
        ),
    ],
    [
      "署名が33バイト",
      () =>
        jobsRequest(
          validPayloadB64() + "." + Buffer.alloc(33).toString("base64url"),
        ),
    ],
    [
      "署名の末尾の未使用bitだけ変えた非正規形（同じバイト列にデコードされる）",
      () => {
        const [payloadB64, signature] = validHeader().split(".");
        const index = BASE64URL_ALPHABET.indexOf(signature.at(-1)!);
        expect(index % 4).toBe(0);
        const nonCanonical =
          signature.slice(0, -1) + BASE64URL_ALPHABET[index + 1];
        return jobsRequest(payloadB64 + "." + nonCanonical);
      },
    ],
    [
      "ヘッダー値が2048文字を超える",
      () => jobsRequest("a".repeat(2049) + "." + "b".repeat(43)),
    ],
    ["base64urlにパディングを含む", () => jobsRequest(validHeader() + "=")],
    ["ドット区切りが2つでない", () => jobsRequest("abc")],
    [
      "同名ヘッダーが2つある",
      () => {
        const value = validHeader();
        return new Request(JOBS_URL, {
          method: "POST",
          headers: new Headers([
            [HEADER, value],
            [HEADER, value],
          ]),
        });
      },
    ],
  ])("%s は401で拒否する", async (_name, build) => {
    await expectRejected(build(), createEnv(), 401);
  });

  it("署名の秘密が未設定なら、署名が正しくても503で拒否しAccessへ戻さない", async () => {
    await expectRejected(
      jobsRequest(assertionFor(claims(NOW))),
      createEnv({ CMS_AI_EDITOR_ASSERTION_SECRET_ACECORE_NET: undefined }),
      503,
    );
  });

  it("秘密が32バイト未満なら503で拒否する", async () => {
    await expectRejected(
      jobsRequest(assertionFor(claims(NOW), "x".repeat(31))),
      createEnv({ CMS_AI_EDITOR_ASSERTION_SECRET_ACECORE_NET: "x".repeat(31) }),
      503,
    );
  });

  it("秘密の長さはUTF-8バイト数で判定し、33バイトは受け入れ30バイトは拒否する", async () => {
    const accepted = "あ".repeat(11);
    await expect(
      authenticateSiteRequest(
        jobsRequest(assertionFor(claims(NOW), accepted)),
        createEnv({ CMS_AI_EDITOR_ASSERTION_SECRET_ACECORE_NET: accepted }),
      ),
    ).resolves.toMatchObject({ email: "taro.yamada@ad.acecore.dev" });

    const rejected = "あ".repeat(10);
    await expectRejected(
      jobsRequest(assertionFor(claims(NOW), rejected)),
      createEnv({ CMS_AI_EDITOR_ASSERTION_SECRET_ACECORE_NET: rejected }),
      503,
    );
  });

  it("ちょうど32バイトの秘密は受け入れる", async () => {
    const secret = "y".repeat(32);
    await expect(
      authenticateSiteRequest(
        jobsRequest(assertionFor(claims(NOW), secret)),
        createEnv({ CMS_AI_EDITOR_ASSERTION_SECRET_ACECORE_NET: secret }),
      ),
    ).resolves.toMatchObject({ email: "taro.yamada@ad.acecore.dev" });
  });

  it("拒否時にヘッダー値・秘密・署名をログへ出さない", async () => {
    const consoleSpies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
    ];

    await expectRejected(
      jobsRequest(assertionFor(claims(NOW), OTHER_SECRET)),
      createEnv(),
      401,
    );
    await expectRejected(
      jobsRequest(validHeader(), { method: "GET" }),
      createEnv(),
      401,
    );

    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});

function setNow(seconds: number) {
  vi.setSystemTime(seconds * 1000);
}

function createEnv(overrides: Record<string, unknown> = {}) {
  return {
    CMS_AI_ACCESS_TEAM_DOMAIN: "https://access.cms-ai.test",
    CMS_AI_DB: {
      prepare() {
        throw new Error("編集者署名の認証でD1を参照してはいけません");
      },
    },
    CMS_AI_EDITOR_ASSERTION_SECRET_ACECORE_NET: SECRET,
    CMS_AI_SITE_AUDIENCES: "{}",
    ...overrides,
  } as unknown as AppEnv;
}

function claims(now: number, overrides: Record<string, unknown> = {}) {
  return {
    v: 1,
    site: "acecore-net",
    sub: "Taro.Yamada",
    m: "POST",
    p: "/admin/api/ai/jobs?x=1",
    iat: now,
    exp: now + 60,
    ...overrides,
  };
}

function encodePayload(value: unknown) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function sign(payloadB64: string, secret = SECRET) {
  return createHmac("sha256", Buffer.from(secret, "utf8"))
    .update(SIGNING_CONTEXT + payloadB64, "utf8")
    .digest("base64url");
}

function assertionFor(value: unknown, secret = SECRET) {
  const payloadB64 = encodePayload(value);
  return payloadB64 + "." + sign(payloadB64, secret);
}

function validHeader() {
  return assertionFor(claims(NOW));
}

function validPayloadB64() {
  return validHeader().split(".")[0];
}

// 生のバイト列を署名する。JSONや文字コードの検証を署名の後段で確認するため。
function signedRawPayload(bytes: Buffer) {
  const payloadB64 = bytes.toString("base64url");
  return payloadB64 + "." + sign(payloadB64);
}

function jobsRequest(
  value: string,
  init: { method?: string; url?: string } = {},
) {
  return new Request(init.url ?? JOBS_URL, {
    method: init.method ?? "POST",
    headers: { [HEADER]: value },
  });
}

async function expectRejected(request: Request, env: AppEnv, status: number) {
  await expect(authenticateSiteRequest(request, env)).rejects.toMatchObject({
    status,
  });
}
