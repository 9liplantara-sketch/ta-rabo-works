# みんなの発見（研究室内 URL / 動画共有）

本番 DB 適用・公開デプロイはユーザー確認後。この文書はローカル実装と手順用。

## 権限（確認結果）

| 操作 | student（承認済み） | admin | 未ログイン / 未承認 |
|---|---|---|---|
| みんなの発見 閲覧・投稿 | 可 | 可 | 不可（API `requireSession` + enrich） |
| 自分の発見の編集・共有取り消し | 可 | 可 | — |
| 他人の発見の編集 | 不可 | 可 | — |
| 既存 `knowledge_records` の書き込み | **不可のまま** | 可 | — |
| `visibility=admin` 記録の閲覧 | **不可のまま** | 可 | — |
| private 日報の知見フィード取り込み | **しない**（従来どおり） | 同左 | — |

投稿者はセッション（`enrichUserFromDb`）から決定。env 管理者（students 行なし）も admin として投稿可。

## データ

- 新テーブル: `knowledge_discoveries`（日報本文とは独立）
- migration: `db/migrations/2026-12-knowledge-discoveries.sql`
- `shared_at` は初回共有時刻。編集では進めない
- `client_item_key` で再試行・日報再保存の重複を防止
- 日報削除時は `daily_report_id` が SET NULL（共有投稿は残る）

## API（既存 `api/knowledge.js` に resource 追加・関数数増なし）

| パス | 内容 |
|---|---|
| `GET /api/knowledge-discoveries` | フィード（新着・絞り込み・ページング） |
| `GET /api/knowledge-discoveries?action=home-videos` | 最新動画最大4件 |
| `GET /api/knowledge-discoveries?daily_report_id=` | 日報編集用（published+revoked） |
| `POST /api/knowledge-discoveries` | 投稿 / 冪等 upsert |
| `PATCH /api/knowledge-discoveries?id=` | 更新 or status |
| `DELETE /api/knowledge-discoveries?id=` | 共有取り消し（revoked） |
| `POST /api/knowledge-link-preview` | URL プレビュー（SSRF 対策付き） |

## フロント

- `lab_manager.html` — ホーム最上部スロット、知見タブ「みんなの発見」、日報フォーム共有項目
- `assets/js/knowledge-discoveries-client.js`
- 確認用 URL（ローカル静的）: `http://127.0.0.1:8765/lab_manager.html`（ログイン後）

## 検証

```bash
npm run verify:knowledge-discoveries   # メモリ（実 Neon なし）
npm run verify:knowledge-k1            # 既存権限が壊れていないこと
```

Discord 連携コードは追加していない（プロフィールページの招待リンクのみ・本機能から未使用）。

## 本番反映前チェックリスト

1. Neon に `2026-12-knowledge-discoveries.sql` を適用（本番は確認後）
2. Preview で env 分離したうえで動作確認推奨
3. Production の `knowledge_records` 権限・既存データは変更しない
4. Google OAuth / 既存 API はそのまま
5. push / Production デプロイは別途承認後
