# Cloudflare Workers — 音声連携 API

`spec/openapi.yaml` の実装。Siri ショートカットと Alexa スキルから受けた記録を、既存 PWA と同じ形式で Firestore に保存する。

## 構成

| ファイル | 役割 |
|---|---|
| `src/index.ts` | ルーティング、エラー応答、安全なログ |
| `src/auth.ts` | Bearer 認証（Siri: 端末トークンの SHA-256 照合、Alexa: 署名付きアクセストークン） |
| `src/oauth.ts` | Alexa アカウントリンク用 OAuth2（`/oauth/authorize`, `/oauth/token`） |
| `src/config.ts` | `VOICE_CLIENTS_JSON`（認証主体 → 家庭/子ども/入力者/実施者）の検証 |
| `src/adapter.ts` | Rules 相当の認可確認と、DailyEvent への写像・冪等な保存・直近照会 |
| `src/sleep.ts` | PWA と同じ睡眠の対応付け |
| `src/firestore.ts` / `src/google.ts` | Firestore REST とサービスアカウント（RS256 JWT）認証 |
| `scripts/issue-credential.mjs` | 端末トークン・連携コード・OAuth クライアント・署名鍵の発行/失効 |

## Secret / 設定

| 名前 | 種類 | 内容 |
|---|---|---|
| `FIREBASE_PROJECT_ID` | var（`wrangler.jsonc`） | Firebase のプロジェクト ID |
| `GOOGLE_CLIENT_EMAIL` / `GOOGLE_PRIVATE_KEY` | Secret | `roles/datastore.user` のみの専用サービスアカウント |
| `TOKEN_SIGNING_KEY` | Secret | Alexa 用トークンの HMAC 鍵（32文字以上） |
| `VOICE_CLIENTS_JSON` | Secret | `voice-clients.local.json` の内容（トークン等はハッシュのみ） |

どれかが欠けると保護 API は 401/503 を返し、保存しない。

## コマンド

```bash
npm install
npm run check      # 型チェック
npm test           # 単体・契約テスト
npm run test:emu   # Firestore エミュレータ結合テスト（Java と firebase のエミュレータ jar が必要）
npm run bench      # 署名の CPU 目安
npm run deploy     # 本番デプロイ（下の「初回の設定」の後に）
```

## 初回の設定（有料プラン・支払い方法の登録は不要）

1. **Firestore 用サービスアカウント**：Google Cloud の IAM で Firebase と同じプロジェクトに `kosodate-voice-worker` を作り、ロールは **Cloud Datastore ユーザー**（`roles/datastore.user`）だけにする。既存の `firebase-adminsdk` の鍵は流用しない。鍵（JSON）を作り、手順 3 で Secret に入れたら JSON ファイルは削除する。
2. **Cloudflare**：無料アカウントで `npx wrangler login`。`wrangler.jsonc` の `account_id`（`npx wrangler whoami` で確認）と `vars.FIREBASE_PROJECT_ID` を書く（どちらも秘密ではない）。
3. **Secret**（値は対話入力。シェル履歴に残らない）:
   ```bash
   node -e 'process.stdout.write(require("crypto").randomBytes(48).toString("base64url"))' | npx wrangler secret put TOKEN_SIGNING_KEY
   npx wrangler secret put GOOGLE_CLIENT_EMAIL    # JSON の client_email
   node -e 'process.stdout.write(require(process.argv[1]).private_key)' key.json | npx wrangler secret put GOOGLE_PRIVATE_KEY
   ```
4. **端末トークン**（夫婦それぞれ。`../siri/SHORTCUT_BUILD_GUIDE.md` の 0 章）:
   ```bash
   node scripts/issue-credential.mjs siri --id siri-papa --family <familyId> --child <childId> --recorder <uid>
   npx wrangler secret put VOICE_CLIENTS_JSON < voice-clients.local.json
   ```
   `voice-clients.local.json` はハッシュのみを含み `.gitignore` 済み。失効・追加に使うので Mac に保管する。
5. `npm run deploy` のあと確認する:
   ```bash
   curl https://<worker>/healthz                          # {"ok":true,"status":"up"}
   curl -i 'https://<worker>/v1/voice/last?type=feeding'  # 401
   ```

## 運用

| 作業 | 方法 |
|---|---|
| 使用量の確認 | Cloudflare の Workers Metrics（Free は 100,000 リクエスト/日、CPU 10ms/リクエスト）と Firestore の使用量（PWA と合算） |
| Alexa のクライアントシークレットを再発行 | `node scripts/issue-credential.mjs rotate-alexa-secret --id alexa-home` → `VOICE_CLIENTS_JSON` を反映 → Developer Console のアカウントリンクに新しい値を入れる |
| Alexa 連携を止める | `node scripts/issue-credential.mjs revoke-alexa --id alexa-home` → `VOICE_CLIENTS_JSON` を反映（再連携は表示された新しい連携コードで） |
| Cloudflare アカウントを移す | 新アカウントで `wrangler login` → `account_id` を変更 → `npm run deploy` → Secret 4 つを入れ直す（`TOKEN_SIGNING_KEY` は新規生成、Google の鍵は新しく発行、`VOICE_CLIENTS_JSON` は手元のファイル）→ ショートカットの URL、`alexa/lambda/config.js`、アカウントリンクの URI を変更 → Alexa を再連携 → 古い Worker と鍵を削除。Siri のトークンはそのまま使える |
| iPhone を紛失した | `node scripts/issue-credential.mjs rotate-siri --id …`、または該当エントリに `"disabled": true` → `npx wrangler secret put VOICE_CLIENTS_JSON < voice-clients.local.json` |
| サービスアカウント鍵の入れ替え（年 1 回目安・漏えい時は即時） | 新しい鍵を作成 → `GOOGLE_PRIVATE_KEY` / `GOOGLE_CLIENT_EMAIL` を入れ直す → 動作確認 → 古い鍵を Google Cloud で削除 |
| 音声で作った記録 | PWA の通常の記録として表示・訂正・無効化できる。ドキュメント ID は `voice_` で始まる |
| 止めたい | `VOICE_CLIENTS_JSON` を `{"clients":[]}` にする、または Worker を削除する |
| リクエストが届いているか見る | `npx wrangler tail` |
