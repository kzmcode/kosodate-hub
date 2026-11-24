# 育児記録PWA 音声連携

既存の夫婦共有・Firebase ベース育児記録 PWA に、音声からの記録・照会を足す。月額 0 円（無料枠内）・クレジットカード登録不要・既存 PWA は作り直さない。

- iPhone: 「Hey Siri」→ Apple ショートカット → Cloudflare Workers
- 自宅: 「アレクサ」→ Alexa カスタムスキル（Alexa-hosted）→ Cloudflare Workers（開発中。このリポジトリにはまだ含めていない）
- 保存先: **既存の** Firebase Firestore（Spark）。PWA と同じ events ドキュメントとして保存するので、PWA にそのまま表示される

## 構成

```text
spec/
  openapi.yaml                  API 仕様（POST /v1/voice/events, GET /v1/voice/last, GET /healthz）
  voice_examples.json           発話とリクエストの例
workers/                        Worker API の実装・テスト・設定手順（workers/README.md）
siri/
  SHORTCUT_BUILD_GUIDE.md       ショートカットの作り方・トラブル対応・実機確認チェックリスト
  shortcut_request_examples.json
scripts/
  validate_package.py           ファイル構成・JSON・秘密の混入の静的チェック
```

## 状況

| 部分 | 状態 |
|---|---|
| Worker API（`workers/`） | デプロイ済み。単体・契約テストとエミュレータ結合テストあり |
| Siri（`siri/`） | 実機で記録できることを確認済み。未確認の項目はガイドのチェックリストを参照 |
| Alexa スキル | 開発中。Worker 側のアカウントリンク（`/oauth/*`）は実装済み |
| 既存 PWA / GAS / Rules / インデックス | 変更なし |

鍵・トークン・実ユーザー ID はリポジトリに含めない。秘密は `wrangler secret put` で Cloudflare に保存し、端末トークン等は `workers/scripts/issue-credential.mjs` で発行する（手元のファイル `voice-clients.local.json` にはハッシュのみ。`.gitignore` 済み）。
