# VType 本番移行手順

この文書は準備用です。本番データベース変更、Vercel / Cloudflare の本番デプロイ、サイト更新、有料契約、Push は、実行前に確認します。

日常利用中の個人版 VType 0.1 は置き換えません。配布用は `com.looped.whisper.lab` です。

## 構成

```text
別Macの VType
  ├─ 初回だけ works.ta-rabo.com の既存Googleログインを引き継ぐ
  ├─ ta-rabo-works.vercel.app が VType 利用券を発行する
  └─ Cloudflare Workers が音声を Groq へ中継する

利用量・予算・利用可否: Neon
Groq APIキー: Workers Secrets のみ
音声・原文・整形文: 各 Mac のみ
```

Vercel の標準リクエスト上限は 4.5 MB のため、10分録音（約 19.2 MB）は Workers で受けます。Cloudflare D1 は使いません。

## 1. バックアップ

作業前に、既存の研究室データを退避します。

1. Neon Console で、作業直前の restore point / branch を作る
2. 可能なら `pg_dump` でスキーマとデータを保存する
3. 現行の Vercel Production デプロイ ID を控える
4. 現行サイトの Git commit を控える

既存テーブル `students` への変更は `vtype_enabled` 列の追加だけです。既存のログイン判定列は変えません。

## 2. Neon マイグレーション

ファイル: `db/migrations/2026-12-vtype-usage.sql`

確認してから SQL Editor で実行します。

- `students.vtype_enabled` を追加する。初期値は TRUE
- VType 用の利用券、上限、予算、利用量、エラー表を追加する
- 音声、本文、APIキーの列は作らない

実行後の確認:

```sql
SELECT column_name FROM information_schema.columns
 WHERE table_name = 'students' AND column_name = 'vtype_enabled';
SELECT key, value FROM vtype_settings;
```

ロールバック:

1. 追加した VType 表を削除する
2. 必要なら `students.vtype_enabled` を外す
3. 問題が既存機能に及んだ場合は、作業前の Neon branch / restore point に戻す

`login_enabled` や日報データは、このマイグレーションでは変更しません。

## 3. Vercel 認証・管理 API

追加される主な入口は `/api/vtype` です。既存の `/api/auth/*` とメンバー管理はそのまま使います。

必要な環境変数は既存のままです。

- `DATABASE_URL`
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI`
- `JWT_SECRET`
- `ADMIN_EMAILS`
- `FRONTEND_URL`

配布開始時だけ追加します。

- `VTYPE_DOWNLOAD_READY=1`
- `VTYPE_DMG_URL` … 認証後に渡す配布URL

VType 専用の Google OAuth クライアントは作りません。

デプロイ後の確認:

- 既存ログインができる
- メンバー管理でログイン許可を止められる
- `/api/vtype?action=handoff` が研究室セッションでのみ成功する
- ブラウザ用JWTを VType 利用券として使えない

ロールバック: Vercel の直前の Production デプロイへ戻す。

## 4. Cloudflare Workers

ローカル検証後、本番 Worker を作ります。有料プランへの変更は、無料枠の CPU 制限で 10分音声が失敗した場合だけ検討します。

設定:

- Worker 名: `vtype-relay`
- `LAB_API_BASE=https://ta-rabo-works.vercel.app`
- Secret `GROQ_API_KEY` … Groq で発行した「VType Relay」キー
- HTTPS の `*.workers.dev` または独自ドメイン

D1 は作りません。

ロールバック: 直前の Worker デプロイへ戻す。問題が続く場合は Worker を止め、配布アプリの利用を停止する。

## 5. Groq APIキー

1. Groq Console で「VType Relay」キーを発行する
2. ローカル検証では `relay/.dev.vars` にだけ書く
3. 本番では `wrangler secret put GROQ_API_KEY` で登録する
4. キーを HTML、アプリ、Git、ログへ書かない

## 6. HTTPS と認証連携

- サイト: `https://works.ta-rabo.com`
- 認証・管理API: `https://ta-rabo-works.vercel.app`
- 中継: Worker の HTTPS URL

配布アプリの `VTypeRelayBaseURL` に Worker の HTTPS URL を入れます。

初回だけブラウザで既存ログインを引き継ぎます。以降は Keychain の VType 利用券を使います。

## 7. 利用量と予算

- 月額上限の初期値は 1,000円
- 処理前に概算料金を予約し、成功後に実績で確定する
- 失敗時は予約を戻す
- 管理者は研究室マネージャーの「ソフトウェア管理」で上限、利用者別上限、利用可否を変える

## 8. ログ

残してよいもの: request id、path、status、error code、利用秒数、トークン数、概算料金

残してはいけないもの: 音声、認識原文、整形文、個人辞書、セッションJWT、VType利用券、Groq APIキー

Workers の observability は query string を redact します。Vercel 側も本文を記録しません。

## 9. サイト掲載

「道具」→「研究室で使うソフトウェア」→ `vtype.html`

紹介ページは公開してよいです。ダウンロードボタンは、配布ファイルと `VTYPE_DOWNLOAD_READY` が揃ってから有効になります。

サイトの本番更新は、確認後に行います。

## 10. 配布と署名

1. `WHISPER_LAB=1` で `build/VTypeLab.app` を作る
2. `scripts/make-lab-dmg.sh` で DMG を作る
3. 別の Apple Silicon Mac で、ダウンロード、インストール、認証、権限、Fn入力、再起動後の利用を確認する

現在このMacにある署名 identity は Apple Development だけです。Developer ID Application 証明書と notarytool の認証情報は未設定です。公証には Apple Developer Program の Developer ID が必要です。証明書作成と公証は、実行前に確認します。

## 実施順

1. ローカルで Groq 実接続を確認する
2. バックアップを取る
3. Neon マイグレーション
4. Vercel へ `/api/vtype` を載せる
5. Workers と Groq Secret を載せる
6. 配布アプリへ HTTPS の中継URLを入れる
7. 別Macで一連の操作を確認する
8. サイトのダウンロードボタンを有効にする
9. 必要なら Developer ID 署名と公証を行う

## ローカル実接続の結果

2026-12-20 に、ローカル中継と「VType Relay」キーで確認した。音声本文、利用券、APIキーは記録していない。

- 短時間認識と整形: 成功
- 10分音声（約 19.2 MB）の送信と認識: 成功。認識 2661 文字、約 5.3 秒
- 番号付きの長文整形: 内容量を維持
- 不正音声のあと予約は 0 に戻り、再試行できた
- 月額上限 1 円で 429、上限を 1000 円へ戻すと再開
- 利用券は処理後も有効
- 10分認識の中継追加待ち時間は約 0.5 秒

同じ文の繰り返しだけの 10分サンプルでは、整形が重複を1回分にまとめた。アプリ側は長文が短くなりすぎた場合、認識原文を使う。

## DMG の置き場

配布ファイルは約 5.3 MB です。Vercel の関数経由では配らず、配布専用の公開リポジトリ `vtype-releases` の GitHub Releases に置きます。ソースコードはこの配布リポジトリへ置きません。ダウンロード URL は、ログイン後の `download-status` だけが返します。`VTYPE_DOWNLOAD_READY=1` と `VTYPE_DMG_URL` が揃うまで、ボタンは出しません。

`vtype-releases` の作成と GitHub Releases への配置は承認済みです。サイトの本番更新とダウンロードボタンの有効化は、変更範囲と既存機能への影響を報告してから行います。アプリ本体の入手制限ではなく、利用券のない共通 API 呼び出しを拒否することが防御の本体です。

GitHub Pages は `origin/main` を公開します。Vercel も同じ main を本番へ載せます。サイトを main へ載せるときは、VType API と研究チェックリストを同じ commit に含めます。含めないと、Pages 更新で本番 API が戻ります。公開前に `node scripts/guard-vtype-production-api.mjs` を実行します。Hobby プランの関数上限のため、`api/vtype.js` はデプロイせず、`/api/vtype` は `api/students.js` へ書き換えます。

## 利用者が行う操作

本番変更の前に、次をまとめて確認します。

1. Neon Console で restore point / branch を作る
2. Cloudflare へ `wrangler login` する
3. このMac、または別Macで VType のマイク、アクセシビリティ、入力監視を許可する
4. 別の Apple Silicon Mac を用意する
5. Developer ID 証明書の作成と公証を行うかを決める
6. 本番データベース変更、Vercel / Workers のデプロイ、サイト更新、ダウンロード公開を許可する

キーの値はチャットへ貼りません。本番の Groq キーは Workers Secrets にだけ登録します。
