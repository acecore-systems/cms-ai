# 週次SEOの記事処理

週次の集計は月曜9時（日本時間）に始まり、従来の30分枠で候補を保存します。運用Workerで週次Batchを有効にすると、新規候補の記事処理は別のジョブとして進みます。集計後すぐに完了した場合も、翌日以降に結果が揃った場合も、最終成果物はDraft PRです。各週の集計時刻から記事ジョブの期限までは14日です。

## モデルと予算

記事の調査計画、検索結果の選定・検証、日本語原稿の生成、校閲には、共通設定の `seo.editorial.batch` を使います。現在の値は `gpt-6.2-sol`、`medium`、`provider_batch` です。外部資料の検索は既存のParallel Search、記事・引用の検証は既存のチェックを使います。週次の成果物は日本語のDraft PRです。マージ後の翻訳は各サイトの既存ジョブが担当します。v5で受付済みのジョブは保存済みの契約で処理します。

各推論は `/v1/responses` 宛てのJSONLをFiles APIにアップロードし、OpenAIのBatch APIで受け付けます。1回あたりの処理枠は24時間です。次の工程は前の工程の承認済み出力を使います。D1で送信前に金額を予約し、既存の1実行1.25ドル、JSTの月あたり7ドルの上限を適用します。失敗・不明時も予約額を保持します。[Batch API](https://developers.openai.com/api/docs/guides/batch)・[GPT-6.2 Solの料金](https://developers.openai.com/api/docs/models/gpt-6.2-sol)

## 結果の回収

Workerはジョブ、工程、入力のハッシュ、アップロードしたファイルとBatchのIDを保存します。受付応答を失った場合は入力ファイルと工程IDを使って同じBatchを照合します。結果取得時はID、完了状態、実行モデル、使用量、出力形式を照合し、結果を非公開R2へ保存します。保留中にGitHub Actionsの実行を終了し、後続の確認で同じ実行を再開できます。

本番反映はCMSのD1マイグレーション0052・0053、CMS Worker、対象サイトのSEO Actionの固定コミット、週次運用Workerの順に進めます。運用Workerの `WEEKLY_EDITORIAL_BATCH_ENABLED` は新規週の受付設定で、進行中ジョブの選定はD1に保存されています。
