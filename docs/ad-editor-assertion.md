# CMS AI の編集者署名ヘッダー

状態: 実装済み、本番未切替。本番切替は acecore-net の `docs/cms-ad-login.md` の「本番切替手順」と「受け入れ確認」を満たすまで行わない。

## 方式

- AD で認証された編集者の主体は、Cloudflare Access JWT ではなく、呼び出し元 Pages Function が付ける署名ヘッダーで cms-ai に渡す。
- 署名は、サイト別の秘密（32 バイト以上）による HMAC-SHA256。対象は `src/sites.ts` の `editorAssertion` を設定したサイトだけで、現在は `acecore-net` のみ。
- 署名ヘッダーがないリクエストは従来どおり Access JWT で判定する。
- D1 の membership は参照しない。AD 編集者は、サイト設定の role（`editor`）を一律に持つ。

## ヘッダー仕様

- ヘッダー名: `X-Acecore-Cms-Editor-Assertion`
- 値: `<payloadB64url>.<sigB64url>`（base64url、パディングなし）。値は 2048 文字以下。
- payload: UTF-8 JSON。キーは次の 7 つだけで、集合が完全一致しなければ拒否する。
  - `v`: 1
  - `site`: サイト ID（`acecore-net`）
  - `sub`: AD ユーザー名（`^[A-Za-z0-9._-]{1,64}$`、大文字小文字は元のまま）
  - `m`: HTTP メソッド（大文字）
  - `p`: `pathname + search`
  - `iat` / `exp`: Unix 秒。`exp - iat` は 60 秒。
- 署名: key は秘密の UTF-8 バイト列、message は `"cms-ai-editor-assertion.v1." + payloadB64url` の UTF-8 バイト列。HMAC-SHA256 の 32 バイトを base64url で付ける。base64url の正規形だけを受け付け、末尾の未使用 bit だけが異なる別表現は拒否する。
- 検証（cms-ai）: 正規表現に一致し、署名は `crypto.subtle.verify` で照合する。JSON は厳密な UTF-8 として解析する。`site` はリクエストのサイト ID、`m` と `p` はリクエストの method と pathname + search と一致させる。`iat` は現在時刻 + 30 秒以内、`now < exp`。
- 検証に失敗した場合は 401 `CMS AIの編集者認証を確認できません。` を返す。値・秘密・署名はログに出さない。
- 秘密が未設定、または 32 バイト未満の場合は 503 `このサイトのCMS AI認証は準備中です。` を返す。Access 経路へは戻さない。
- 署名ヘッダーがあるのに、そのサイトに `editorAssertion` 設定がない場合も 401 を返す。Access 経路へは戻さない。
- 署名ヘッダーがある場合、`Cf-Access-Jwt-Assertion` は見ない。

## 主体と権限

- `email` は `<sub を小文字にしたもの>@ad.acecore.dev`。
- role は `editor`。会話の所有者（`requested_by`）はこの主体になる。
- Access 時代の会話は所有者のメールが異なるため、この方式では引き継がれない。

## 秘密の設定

| 設定先                                 | 名前                                         | 値           |
| -------------------------------------- | -------------------------------------------- | ------------ |
| cms-ai Worker の secret                | `CMS_AI_EDITOR_ASSERTION_SECRET_ACECORE_NET` | 下記と同じ値 |
| acecore-net Pages の production secret | `CMS_AI_EDITOR_ASSERTION_SECRET`             | 上記と同じ値 |

- 値は 32 バイト以上のランダム値にする。repository・ログ・チャットへ書かない。
- 両側は同じ値でなければならない。不一致の場合、cms-ai は 401 を返す。
- ローテーションは両側を続けて更新する。更新の間は AI 利用が 401 になる。

## 切替順序

acecore-net の `docs/cms-ad-login.md` の「cms-ai 連携」と同じ順序で行う。途中の確認が通らない場合は次へ進まない。

1. (a) cms-ai に secret を設定し、cms-ai を配信する。acecore-net は Access 経路のままなので、AI は従来どおり動く。
2. (b) acecore-net の Pages production に secret を設定し、Pages を配信する。
3. (c) `/admin/` の AI パネルで、送信と会話履歴を確認する。
4. (d) acecore-net 向けの Cloudflare Access application を外す。
5. (e) `wrangler.jsonc` の `CMS_AI_SITE_AUDIENCES` から `acecore-net` の audience を外し、cms-ai を再配信する。この変更は別の PR で行う。

## ロールバック

- (d) より前: acecore-net を署名なし版へ戻す。Access 経路が残っているため、AI は従来どおり動く。cms-ai 側の設定は残してよい。
- (d) より後: Access application を戻し、`CMS_AI_SITE_AUDIENCES` に `acecore-net` の audience を戻して cms-ai を再配信する。続けて acecore-net を署名なし版へ戻す。
- 署名方式を止める場合は、cms-ai の `editorAssertion` 設定を外して再配信する（コードの revert）。この場合、署名ヘッダーを送るリクエストは 401 になる。

## Access 方式サイトへの影響

- 署名ヘッダーを送らないサイト（Hatt、Cherry、acecore-systems、aceserver-portal、aceserver-wiki）は、従来の Access JWT 判定をそのまま使う。
- 署名方式の分岐は、署名ヘッダーがあるときだけ動く。

## 既知の制約

- `integration/pages-function.ts` はリクエストを素通しし、署名ヘッダーを付けない。署名方式を使うサイトは、このテンプレートのままでは認証されない。署名方式で接続するサイトは、acecore-net の `functions/admin/api/_cms-ai-assertion.ts` と同じ仕様で署名を付ける Pages Function が必要。
- サイトを追加するときは、`src/env.ts` の secret 名と `src/sites.ts` の `editorAssertion` を同時に設定する。

## 検証範囲

- 単体テスト `tests/editor-assertion.test.ts` で、固定ベクタ（Web Crypto での再計算を含む）、境界値、改ざん、署名の非正規形、秘密の長さ、ログ非出力を確認する。
- 本番の署名ヘッダー経路の確認は未実施。
