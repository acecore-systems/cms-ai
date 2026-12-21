# クラウド週次SEOのDraft PR経路

2026-10-23追加: 新規jobの予算版2は1.25 USD/run・7 USD/JST月。旧job/保存配分は版1のまま保持する。CMS0012を先に適用する手順と工程別上限は[費用上限](seo-budget.md)・[新規調査](seo-research.md)を参照。runner/OIDCとDraft終了契約は変更しない。

2026-10-20追加: 新規資料検索・取得・AI校閲のv2は[追加契約と段階配備](seo-research.md)を参照。初期無効・実API未確認であり、以下の既存v1の実受入と区別する。

通常CMSの`runner@v1`、ユーザーrole、会話、編集経路は維持する。SEOは独立したService Binding、OIDC audience、workflow、D1 state、actionを使い、確認済みDraft PRだけを結果として返す。実際の記事生成・dispatch・統合・公開は、この実装PRの受入後に別途確認する。

## 親SEOとの契約

CMSのnamed entrypointは`SeoEditorial`。HTTP fetchは404とし、Service Bindingでのみ開始・status照会できる。

```ts
start({
  runId: string, // editorial-UUID / manual-UUID / weekly-YYYY-MM-DD
  deadline: number, // UTC epoch milliseconds、受付から最大30分の絶対期限
  candidates: Array<{ site: string; url: string; reason?: string }>, // 0〜3件
});
// {status:'started'|'stopped'|'unresolved', jobId?:string}

status({ runId: string });
// {status:'pending'|'draft_pr'|'no_eligible_article'|'unresolved',
//  articleKey?:string, prUrl?:string}
```

`site`は`hatt/cherry/corporate/systems/portal/wiki`または対応する既存CMS site ID。同一runの入力は固定し、外部IDと一意な内部`seo-UUID`予算run IDをD1へ永続対応付けする。重複startはdispatchしない。候補0件・全件非記事は永続`no_eligible_article`となる。

CMSから親へのbindingは`SEO_COORDINATOR`、serviceは`acecore-seo-ops`、entrypointは`SeoCoordinator`。

```ts
claim({ runId, articleKey, sourceSha256 });
// {status:'claimed'|'denied'}
complete({ runId, articleKey, status: "draft_pr", prUrl });
complete({ runId, articleKey, status: "unresolved" });
// {status:'recorded'|'denied'}
```

articleKeyは必ず`site:日本語正本path`。`articleId`は変更しないmetadataでありlock keyに使わない。sourceSha256は改訂前の日本語全文をLF正規化した64桁hex。source・現在main SHA・open PRのfile overlapを検査してから、生成前にclaimする。claimの応答が不明なら別候補へ進まない。claim拒否・記事/locale不足・overlapは未編集の候補として次へ進め、最大3件まで順次検査する。

callbackは既存claimの結果記録だけに使う。`unresolved`にprUrlは付けず、`draft_pr`には必須。`no_eligible_article`にcallbackはない。callbackの応答不明時はstatus照会で同じ内容だけを再送する。dispatch、生成、PR作成の不明結果は自動再送しない。期限後は新しい編集を開始せず、既に作成して確認できたPRのfinish/callbackだけを受け付ける。

## 対象サイトのworkflow

[template](../integration/seo-content.yml)を各対象repoの`.github/workflows/seo-content.yml`へ設置する。workflow inputは必須stringの`run_id`と`job_id`のみ。mainをcheckoutし、Node 24、対象package directoryの`npm ci`を経て、`acecore-systems/cms-ai/seo-runner@40桁の検証済みcommit SHA`を呼ぶ。action inputは`run-id`と`job-id`。Wikiのpackage directoryは`poc/astro-sveltia`。

OIDC audienceとHTTP基点は`https://cms-ai.acecore.net/seo-runner`。登録済みrepository、`workflow_dispatch`、`refs/heads/main`、`seo-content.yml@refs/heads/main`、初回run attempt、workflow commit SHAを照合し、jobを最初のGitHub run IDへ束縛する。通常CMSのaudience・workflowはこの経路を使えない。

CMS Appは既存の`actions:write`だけを使う。サイトsourceのread、PR一覧の完全なページング、branch push、Draft PR作成は対象Actionsの`GITHUB_TOKEN`で行う。checkoutの保存認証は無効にし、validation subprocessへGitHub token・OIDC取得tokenを渡さない。merge、ready、自動mergeの操作は実装していない。

## 記事・locale・検証

正本・route・localeは既存SEO Python catalogに合わせて`src/sites.ts`へ固定した。非記事URL、異なるhost、query、path traversalを許可しない。現段階はMarkdown `.md`だけを改訂対象にし、`.mdx`や正本・localeを一意に確認できない候補は編集しない。

| site      | 正本collection                           | locale     | 更新日時                              | 翻訳hash                                        |
| --------- | ---------------------------------------- | ---------- | ------------------------------------- | ----------------------------------------------- |
| hatt      | `src/content/blog`、公開slug fieldで対応 | ja         | `lastUpdated`                         | 対象外                                          |
| cherry    | `src/content/{blog,news,events,faq}`     | ja         | `updatedAt`                           | 対象外                                          |
| corporate | `src/content/blog`                       | ja + 8言語 | `lastUpdated`                         | 既存schemaへ新しいfieldを追加しない             |
| systems   | `src/content/insights`                   | ja + 8言語 | `lastUpdated`                         | 既存`translation-state.json`のglobal sourceHash |
| portal    | `src/content/stories`                    | ja + 8言語 | `lastUpdated`                         | 各locale frontmatterの`sourceHash`              |
| wiki      | `poc/astro-sveltia/src/content/wiki`     | ja         | unsupported、strict schemaにfieldなし | 対象外                                          |

対応する更新日時fieldが未設定でも、初回改訂で付与する。Wikiはfieldを捏造せず、PRへunsupportedを明記する。公開日・著者・画像・識別子・既存metadataを保護し、コード、外部URL、raw HTMLの追加・改変を拒否する。本文だけでなく翻訳のcopy変更を確認し、hashだけの更新を拒否する。

サイト契約の更新日時fieldはcontrollerが管理する。モデルがそのfieldを書き換えた場合は、metadata・copy検査前に元値（未設定なら未設定）へ戻し、検査後に日本語はcontrollerの現在時刻、翻訳は受入済み日本語の日時を設定する。モデルの日時やタイムゾーン変換を採用しない。公開日やそれ以外のimmutable fieldは従来どおり一致必須で、更新日時だけの変更もcopy改訂とは認めない。2026-10-19のPortal初回英語翻訳ではモデルが旧`lastUpdated`の`+09:00`を時刻を変えずに`Z`へ置換し、controllerの日時設定より前のimmutable検査で停止したため、この受入順序を明確にした。

### 執筆ガイドの反映と再現

[共通ガイド](https://github.com/acecore-systems/seo-content-ops/blob/main/docs/01-writing-guide.md)と[対象サイトの補足](https://github.com/acecore-systems/seo-content-ops/tree/main/docs/sites)は同じ版を確認する。新規の日本語改訂（取得契約2のモデル版4・5またはBatch）では、両方の指定段落を事前見積もり・生成・独立校閲で使う。対象サイト側のガイド、執筆範囲、外部資料の検証と予算上限は引き続き適用する。要点や非公開の参照先を記事に掲載しない。

1. Node 24で `node scripts/seo-guide.mjs --check ../seo-content-ops` を実行する。末尾にはレビュー対象のガイドの作業ツリーを指定する。別の非公開repoへのアクセス権は実行時のWorkerに与えない。
2. 差があればガイド本文と該当する要点を読み、非公開の記録、例文や不要な指示が入っていないか確認する。`node scripts/seo-guide.mjs --write ../seo-content-ops` で `src/seo-writing-policy.json` を再生成する。手でJSONを編集しない。要点の合計は共通と各サイトの組で900バイト以内に収める。入力全体の上限を超えた場合は既存の判定で停止する。
3. `--check` を再実行し、生成差分、参照したガイドの版、テスト結果をPRへ記録する。配布前はガイド側のmainで同じ結果を確認する。ガイド本文だけの変更で要点が変わらない場合、再生成は不要。

要点は事前見積もりの既存の保存先にジョブ単位で保存し、その記録のハッシュを照合して生成・校閲に渡す。配布をまたぐジョブは保存時の文面を使う。既存の要点なしの記録、旧版の再開・再校閲、翻訳を含む旧契約は従来の入力を使う。2026年10月19日時点の基本指示は過去の依頼を再現するため維持する。

### 旧契約の生成・翻訳手順

次の外部再調査なし・同一PR内の翻訳は旧契約の記録。現在の日本語限定ジョブでは既存の調査証跡に従い、日本語の改訂と校閲までを扱う。要点の追加によって新しい事実や参考URLを自由に追加できるようにはならない。

生成は既存本文に基づく構成・表現の改善に限定する。外部再調査やリンク先の今回確認は実施しない。新しい参考URL、変わりやすい仕様・料金、実測値、実績、非公開運用の推測を追加しない。Draft PR本文へ「外部再調査未実施、既存本文に基づく構成・表現改善」を明記する。

日本語を改訂・対象repoのformatterで整形してから、既存8言語を1言語ずつ翻訳する。Portalは整形後の日本語全文からhashを決定する。Systemsはpending記事を除外し、全8言語の実改訂後だけ既存hash関数でstateを更新し、他記事・他領域のpending状態を維持する。

整形後の日本語をCMSへ渡す際は、YAML値とGFM ASTの一致を検査する。ASTから除くのは入力位置（`position`）のみで、本文の空白や改行を一括除去しない。表の区切り行のハイフン数・paddingは構文表現として扱い、セルの内容・列揃え・リンク・画像・コード・HTML・ハード改行などは保持する。未知のMarkdown拡張を推測変換しない。解析上同一でも本文中のsoft改行やlistのspreadなどが異なる場合は保守的に停止する。この検査は最初の翻訳callの予約前に行い、不一致時は受入済みstep・予約を保持して`unresolved`とする。モデル提案の内容検査と最終`assertEditorialFiles`は変更しない。

2026-10-19の2回目のPortal canaryは、受入済み日本語のGFM表をPrettierが列幅に合わせて整形した際、区切り行のハイフン数が増え、従来の「空白だけ除去した文字列比較」が`propose / step=1 / format_source_changed`で停止した。保存source／step-0を読み取り、Prettier 3.9.6で再現し、metadataとGFM ASTの一致を確認した。既存runner `12924a64d956dcac89de02f0c22aefc78f6bf60e`の実体と修正CMSを組み合わせ、実記事形状・実formatter・ローカルSQLite/R2 fixture・翻訳応答fixtureで全9段階と旧runnerの最終assertionまで検証した。これは新しい翻訳の生成や実GitHub書込み、本番runの再開成功を示すものではない。

この修正はCMSの整形比較だけに新helperを使い、既存runnerが利用するexportの挙動とHTTP protocolを変えない。6siteのrunner pin更新は不要。診断に用いた非公開の原文・提案はリポジトリへ含めず、CIには同じ表・リスト・画像・コード構造の合成fixtureと改変拒否テストを置く。原因の根拠となる[GFM AST仕様](https://github.com/syntax-tree/mdast-util-gfm)と[Markdown parser](https://github.com/syntax-tree/mdast-util-from-markdown)の公開契約を使用する。

通常CMSのサイト別validation（format/content/CMS/Functions/build、Wikiはcheck/test/build）を再利用する。Portal/Systemsではi18n、Corporate/SystemsではSEO検証も行う。Corporateのblog freshnessはlocal commitの実SHAをbase/headへ指定して実行する。全差分は許可記事・locale・必要なSystems stateだけに限定し、validation後にmain SHAとopen PR overlapを再確認する。検証・全locale・差分制約が通るまでpush/PRへ進まない。

## 対象localeの検証とrunner診断

翻訳callには、担当localeの通常語（title・description・見出し・本文・リンク説明）へ日本語の断片を残さないこと、正当な中国語の漢字と区別することを明示する。コード・コマンド・URL・製品名・固有名・引用は検証を通すために削除・改変しない。見出しレベル・リンクの役割・コードtokenとlocale別内部リンクを既存サイト契約に合わせ、保護対象との両立や根拠に問題がある場合はclarificationで停止できる。既存の受入検査とサイトvalidatorは維持する。

2026-10-19のPortal第5回canaryでは、保存済み9成果を実行時のmainへ適用して再現したところ、韓国語本文の通常の案内語に日本語が残り、`npm run validate:content`内のi18n検査で停止した。固有名や引用ではなく翻訳漏れだった。保存原本を変えず、その語だけを韓国語にした派生成果は、正確なbaseのlockfileでformat/content/i18n、i18n/alpha/CMS tests、Functions型検査とbuildに合格した。これはローカル保存成果の検証であり、実ActionsのDraft PR完成やクラウド全工程の成功を示さない。

runnerの失敗結果は`{status:"unresolved",diagnostic:{stage,code}}`をActionsへ出力する。`stage`は検査・生成・整形・commit・push・Draft PR等の固定allowlist、`code`も固定allowlistとし、未知の値は`unknown`／`unexpected_error`へ置換する。コマンド失敗は例外全文・stdout/stderr・実引数を含めず`seo_command_failed`とする。例えばcontent検査失敗は`validate_content / seo_command_failed`であり、具体的な本文原因は保存成果を別途照合する。callback失敗でも最初の診断を維持し、既存のunresolved通知・予約保持・再送禁止は変更しない。

この診断はrunner実体の変更を含むため、CMS配置に加え、対象6siteの`seo-runner`参照をこの修正のcommit SHAへ更新する必要がある。診断追加前の実行へ後からActions診断を付与したとは扱わない。R2原本・派生成果・ローカル再現receiptは非公開で区別して保持し、本文や生ログをPRへ添付しない。

## 予算・期限・永続state

全モデル呼び出しは既存`generateSeo`と`SeoBudget`を使い、同一予算run ID・canonical article path・親の絶対deadlineを共有する。初回API呼び出しから30分に設定し直さない。1回1 USD、JST暦月7 USD、1記事、候補3件の範囲を超えない。全9言語が予算へ収まることは保証せず、上限到達時は部分翻訳PRを作らない。

失敗・不明APIの予約は保持する。モデルfallback、生成/翻訳の自動再送、期限延長はない。2026-11-04の利用者承認により料金設定は無期限（`RATE_VALID_UNTIL: null`）とし、日付による自動停止は行わない。単価はコードで管理する見積値であり、プロバイダーの将来の価格を保証しない。料金変更時は見積単価を更新する。実行・月額の予約上限は維持する。

`0005_seo_editorial.sql`が外部run・内部予算ID・候補順・job・GitHub run・claim・段階・callback結果をD1へ保存する。source snapshotと段階別受入結果は既存の非公開R2に保存し、public read endpointを設けない。期限到達はstatus照会でも永続`unresolved`へ移し、中央記事lockの保持を依頼する。unknownを理由にrun・予約・branchを削除しない。

## 生成後の構文検査と管理照合

2026-10-19のPortal canaryは、日本語提案の`description:`行に余分な半角スペースが1文字入り、直前の`title`と合わせてYAML mappingとして解析できず停止した。生成そのものは完了し、未受入の原提案はR2に保存されている。再生成せずその1文字だけを除くと既存の内容検査を通過した。

修復は元のYAMLが不正な場合だけ行う。既存の文字列fieldがそれぞれ独立した1行scalarとして解析でき、編集可能なfieldの前に余分な半角スペースが1文字あり、その前後がトップレベルfieldである場合（最後のfieldも可）に限定する。複数箇所、複数スペース、block scalarや複雑な構造の推測修復はしない。修復後も重複key、immutable metadata、URL・コード・数値・HTMLなど全検査を行う。正常なYAML、本文、保存済み原提案を書き換えない。

OIDC操作中の最初の例外は非公開R2の`seo-editorial/{jobId}/failure.json`へ`operation`、`step`、固定allowlistの`code`だけを保存する。未知の例外は`unexpected_error`に置換し、生の例外・本文・provider応答を保存・返却しない。診断保存失敗時も`unresolved`への遷移とcallbackを続行する。この診断追加前のrunについて、後から当時の診断を捏造しない。

今回の照合（2026-10-19 11:15 UTC時点）:

- run `editorial-c515d160-89b5-406a-b215-59aeba75a95c`、job `81312cc5-bf8f-4e8a-8bfe-9e66996e62dc`、[Actions run](https://github.com/acecore-systems/aceserver-portal/actions/runs/39240781522)は終了済み。
- D1は`unresolved`、`next_step=0`、claim/callback記録済み。該当予算runの呼出しは1件、`complete`、予約額58,678 micro USD（実請求額とは別）。期限は2026-10-19 11:23:51.845 UTCで変更していない。
- 原本SHA256は`22e7daa49d737d74089286ebf1a965d34c3ce62833a3a18b8ff4476d65a27414`でD1と一致。D1のcall IDから取得した原提案のSHA256は`482d71da1583660ca66616afce6807c89690e07d239304d9d0e20c255e2cbe1e`、1変更のpathは正本と一致。保存source snapshot全体のSHA256は`f9685fc6985fe13e77f4741b3c5713a616f154c4ef8d0e535ab4a79c108f8e14`。
- 固定時刻（当該予算callのcreated_at）で原提案をローカル再検査した結果は受入可能。新しい生成APIは呼ばず、クラウドへ書き戻していない。8言語は未生成であり、全工程の再開・完了を意味しない。
- publishには全9段階の完了が必要で、単調増加する`next_step=0`はpublish到達条件を満たしていない。対応branch `codex/seo-81312cc5-bf8f-4e8a-8bfe-9e66996e62dc`のref検索と同headの全状態PR検索はいずれも0件だった。これはコード上の到達条件と現在のGitHub存在照合であり、過去の全操作イベントを監査したという意味ではない。

管理復旧の提案は、この証拠と最新状態を再照合して「既知の生成検証失敗・GitHub未書込み」と確定し、旧run/job・原提案・予算予約・記事lockを監査保持したまま、別途承認した管理操作で中央のactive blockだけを解除すること。旧runの期限延長、予算の付替え、終端状態の巻戻し、workflow再実行は行わない。新試行の可否は記事lockを含め親側で判定し、解除と生成を一つの操作にしない。この修正は解除・再開機能を追加せず、台帳やクラウド状態も変更しない。

## 導入と未検証範囲

1. 親SEOの`SeoCoordinator`と中央D1 schemaを先に用意し、親のeditorial flagは無効でdeployする。
2. CMSのD1 migrationを親の受入後・CMS PRのmerge前に適用し、`SEO_COORDINATOR` binding、`SeoEditorial`、OIDC routeを導入する。利用者の導入手順に従い、このPRの`SEO_EDITORIAL_ENABLED`は`true`。CMSにはSEOのCron・自動start・HTTP startがなく、親のeditorial flagが無効な間は開始されない。
3. 各サイトのmainへSHA固定の`seo-content.yml`を導入し、CMSの配置を確認してから親のbinding・editorial flagを有効にする。最初は親のmanual editorialを1回だけ起動し、Cronは無効のまま受入確認する。
4. 親の受入後に実dispatch・実生成・Actions検証・Draft属性・実費/予約・callback・ポーリングを確認する。文章/翻訳の品質レビュー、統合、公開はそれぞれ別工程。

ローカルtestはSQLiteでの永続予算・同時start・重複抑止・絶対期限、署名付きOIDC境界、source/locale/hashの受入、filesystemを使うaction runtimeを検証する。ネットワークとGitHub副作用をfixtureへ置換したruntimeテストを、実際のActionsや有料生成の成功として扱わない。実際のtarget CI起動・required checksの充足も本番受入で確認する。
