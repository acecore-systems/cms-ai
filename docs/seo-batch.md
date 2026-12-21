# 週次SEOの記事処理

週次の集計は月曜9時（日本時間）に始まり、従来の30分枠で候補を保存します。運用Workerで週次Batchを有効にすると、新規候補の記事処理は別のジョブとして進みます。集計後すぐに完了した場合も、翌日以降に結果が揃った場合も、最終成果物はDraft PRです。各週の集計時刻から記事ジョブの期限までは14日です。

## モデルと予算

新しい週次処理では、調査計画、検索結果の選定、資料の検証、日本語原稿の生成、校閲の5工程で共通設定の seo.editorial.background を使います。モデルは muse-ember-1.1、reasoning.effort は max です。検索は Parallel Search を継続し、記事と引用の検証を通ったものだけを日本語の Draft PR にします。サイト別の翻訳は各サイトの別ジョブです。

[Meta Responses API](https://dev.meta.ai/docs/protocols/responses) に background と store を true にして送信します。入力と応答は提供元に保存されるため、公開対象の記事と検証資料以外の情報を追加しないでください。D1 は送信前に入力バイト数と余裕分、出力上限を用いて [Ember 1.1 の標準料金](https://dev.meta.ai/docs/pricing-rate-limits) で金額を予約します。従来の候補選定時の保守的な上限、1実行1.25ドルと日本時間で月7ドルの制限を維持します。失敗時も予約を取り消しません。

## 結果の回収

運用Workerからの provider_batch と WEEKLY_EDITORIAL_BATCH_ENABLED は週次非同期処理の互換用設定です。D1 の seo_v6_runs の既存列は旧契約の識別に残し、新規受付の実モデルと推論設定を background_model と background_effort に固定します。旧行の両列が NULL の場合は従来の Sol Batch で処理し、既存のファイル照合も維持します。

Meta では file_id に meta: で始まる工程別の入力識別子、batch_id に応答IDを記録します。送信権の確保後は二重にPOSTしません。応答IDを記録できなかった場合は自動再送も他社への切り替えもせず、期限で未解決にします。回収時は応答ID、工程と入力の識別子、実モデル、使用量、出力形式を照合してから非公開R2に保存します。

本番では既存の META_API_KEY_STORE と旧処理用の OPENAI_API_KEY_STORE を確認し、D1 0056 を適用してからWorkerを更新します。旧Workerは新しい列を読めないため、新規受付後の切り戻しでは先に処理を停止し、新規ジョブを旧Workerに引き継がせないでください。
