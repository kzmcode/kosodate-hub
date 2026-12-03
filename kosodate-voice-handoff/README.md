# 育児記録PWA 音声連携（Siri / Alexa）

既存の夫婦共有・育児記録 PWA（Kosodate Hub）に、声で記録・照会する機能を足します。月額 0 円（無料枠内）で、クレジットカードの登録は不要です。既存の PWA は作り直しません。

```text
iPhone「Hey Siri、ミルク」 → ショートカット ─┐
                                              ├─(Bearer)→ Cloudflare Worker → Firestore（既存の events）→ PWA に表示
Echo「アレクサ、育児記録でミルク100ミリ」→ Alexa-hosted スキル ─┘
```

- 音声の記録は、PWA と同じ形式の events ドキュメントとして保存します。PWA でそのまま表示・訂正・無効化できます。ドキュメント ID は `voice_` で始まります。
- Siri は夫婦それぞれの端末トークンで、入力者を区別します。共用の Echo は、実施者を「未確認」として保存します。
- 記録できるもの: ミルク、母乳（左右の分）、搾母乳、搾乳、おむつ、沐浴、吐いた、寝た・起きた。それぞれ「最後の〇〇はいつ」と照会もできます。

## 構成

| パス | 内容 |
|---|---|
| `workers/` | Worker API の実装とテスト。設定と運用は [workers/README.md](workers/README.md) |
| `siri/SHORTCUT_BUILD_GUIDE.md` | ショートカットの作り方、トラブル対応、実機確認のチェックリスト |
| `alexa/` | Alexa スキル（Lambda と ja-JP の対話モデル）。詳細は [alexa/README.md](alexa/README.md) |
| `spec/` | API 仕様（`openapi.yaml`）と発話の例 |
| `scripts/validate_package.py` | ファイル構成、JSON、秘密の混入を確認する静的チェック |

## セットアップ手順（別の人が一から行う場合）

順に進めてください。合計で 2〜3 時間ほどかかります。**画面で支払い方法の登録が必須と出たら、そこで中止してください。** どの手順も無料プランで足ります。

### 0. 準備

- Mac、Node.js（リポジトリの `.nvmrc` の版）、iPhone、Echo（または Alexa アプリ）を用意します。
- アカウントを用意します: Google（Firebase と Google Cloud）、Cloudflare（無料）、Amazon（Alexa を使うのと同じアカウント）。
- 次の値を手元に控えます。個人の情報なので、Git やチャットには書かないでください。

| 値 | 調べ方 |
|---|---|
| Firebase プロジェクト ID | Firebase Console の「プロジェクトの設定」 |
| `familyId` / `childId` | Firestore の `families/{familyId}`、`families/{familyId}/children/{childId}` |
| 夫婦それぞれの `uid` | Firestore の `families/{familyId}/members/{uid}` |

### 1. PWA を公開する（まだ公開していない場合）

[リポジトリ直下の README](../README.md) の「デプロイ・運用」と `docs/manual.md` に沿って、GAS、Rules / Indexes、Hosting の順に公開します。音声連携のために、PWA や Rules を変える必要はありません。PWA で記録・表示ができることを確認してから次へ進んでください。

### 2. Firestore 用のサービスアカウント（Google Cloud）

1. Google Cloud の「IAM と管理」→「サービスアカウント」で、Firebase と同じプロジェクトを選び、`kosodate-voice-worker` を作ります。
2. ロールは **Cloud Datastore ユーザー** だけを付けます。「アクセス権を持つプリンシパル」は空のままにします。既存の `firebase-adminsdk` の鍵は流用しないでください。
3. 作ったアカウントの「鍵」→「新しい鍵を作成」→ JSON を選び、鍵をダウンロードします。この鍵は手順 3 で使い、使い終わったら削除します。

### 3. Cloudflare Worker をデプロイする

Secret の一覧や運用コマンドは [workers/README.md](workers/README.md) にあります。

```bash
cd kosodate-voice-handoff/workers
npm install && npm run check && npm test
npx wrangler login     # ブラウザで、Worker を置く Cloudflare アカウントにログインして許可する
```

1. `wrangler.jsonc` を自分の環境に合わせます。
   - `account_id`: `npx wrangler whoami` に表示されるアカウント ID に書き換えます（今の値は現在の運用アカウントのもの）。指定しておくと、別アカウントへの誤デプロイを防げます。
   - `vars.FIREBASE_PROJECT_ID`: Firebase のプロジェクト ID を書きます。
2. Secret を入れます。値は対話で入力するので、シェルの履歴には残りません。
   ```bash
   node -e 'process.stdout.write(require("crypto").randomBytes(48).toString("base64url"))' | npx wrangler secret put TOKEN_SIGNING_KEY   # 画面に出さずに生成して保存
   npx wrangler secret put GOOGLE_CLIENT_EMAIL         # 鍵 JSON の client_email
   node -e 'process.stdout.write(require(process.argv[1]).private_key)' /path/to/key.json | npx wrangler secret put GOOGLE_PRIVATE_KEY
   ```
   `GOOGLE_PRIVATE_KEY` は、手で貼ると改行が崩れて `BACKEND_CONFIG` エラーになります。上のように JSON から直接流し込んでください。終わったら、鍵 JSON を削除してください（ゴミ箱も空にします）。
3. 夫婦それぞれの Siri 用トークンを発行して、Worker に反映します。
   ```bash
   node scripts/issue-credential.mjs siri --id siri-papa --family <familyId> --child <childId> --recorder <パパのuid>
   node scripts/issue-credential.mjs siri --id siri-mama --family <familyId> --child <childId> --recorder <ママのuid>
   npx wrangler secret put VOICE_CLIENTS_JSON < voice-clients.local.json
   ```
   表示されたトークン（`kvs_…`）は 1 回しか表示されません。それぞれの iPhone に渡すまで、安全な場所に控えてください。`voice-clients.local.json` にはハッシュだけが入っています（`.gitignore` 済み）。失効や追加のときに使うので、Mac に残しておきます。
4. `npm run deploy` を実行し、表示された `https://kosodate-voice-api.<サブドメイン>.workers.dev` を控えます。
5. 確認します。`/healthz` は `{"ok":true,"status":"up"}` を、`/v1/voice/last?type=feeding` は 401 を返せば正常です。

### 4. Siri ショートカット（夫婦それぞれの iPhone）

[siri/SHORTCUT_BUILD_GUIDE.md](siri/SHORTCUT_BUILD_GUIDE.md) に沿って作ります。Apple Developer Program は不要です。

- 先に「ミルク」のショートカットを 1 つ作り、記録できることを確認します。ほかのショートカットは、その**複製**から作ります。URL やヘッダーを手で打ち直すと、見えない文字が混ざって `Bad Request` になりやすいためです。
- トークンは、本人の iPhone のショートカットにだけ入れてください。

### 5. Alexa スキル

詳しい内容は [alexa/README.md](alexa/README.md) にあります。独立した AWS アカウントは作りません。Skills Store に公開する必要もありません。開発中のスキルのまま、同じ Amazon アカウントの Echo とアプリで使えます。

1. **スキルを作る**（https://developer.amazon.com/alexa/console/ask）
   | 項目 | 選ぶもの |
   |---|---|
   | 言語 | 日本語 |
   | エクスペリエンスのタイプ | その他 |
   | モデル | カスタム |
   | ホスティング | Alexa-hosted (Node.js)（「自分でホスト」は AWS アカウントが必要なので選ばない） |
   | ホスト地域 | 米国西部（オレゴン） |
   | テンプレート | 最初から作成 |
   本人確認の画面が出た場合、スキップできるならスキップして構いません。
2. **対話モデル**: 「JSON エディター」に `alexa/skill-package/interactionModels/custom/ja-JP.json` を全部貼って保存し、「スキルをビルド」を押します。
3. **アカウントリンク**を有効にして、画面下の「Alexa のリダイレクト先 URL」（3 つ）を控えます。
4. **連携情報を発行**します。`--recorder` には、Echo からの記録の入力者として扱う人の uid を指定します。
   ```bash
   cd kosodate-voice-handoff/workers
   node scripts/issue-credential.mjs alexa --id alexa-home --family <familyId> --child <childId> --recorder <uid> \
     --redirect <URL1> --redirect <URL2> --redirect <URL3>
   npx wrangler secret put VOICE_CLIENTS_JSON < voice-clients.local.json
   ```
   このコマンドは、**普通のターミナルで実行してください**。AI チャットの中など、出力が記録に残る場所では実行しないでください。表示される連携コード、クライアント ID、クライアントシークレットは再表示できません。
5. **アカウントリンクの画面に入力**して保存します。
   | 項目 | 値 |
   |---|---|
   | 認証付与タイプ | 認証コード付与 |
   | Web 認証画面の URI | `https://<worker>/oauth/authorize` |
   | アクセストークンの URI | `https://<worker>/oauth/token` |
   | クライアント ID / シークレット | 手順 4 で表示された値 |
   | 認証スキーム | HTTP Basic |
   | スコープ | `voice`（自分で入力して「＋」） |
   | PKCE | オン |
   | ドメインリスト | 空のまま |
6. **コード**: `alexa/lambda/config.js` の `SKILL_ID` を、このスキルの ID（`amzn1.ask.skill.…`）に書き換えます。`WORKER_BASE_URL` は、自分の Worker の URL にします。「コードエディタ」で `index.js`・`package.json` を貼り替え、`api.js`・`config.js` を `lambda/` に新しく作って貼ります。保存したら「デプロイ」を押します。
7. 「テスト」タブで「**開発中**」を選びます。
8. Alexa アプリで「スキル・ゲーム」→「あなたのスキル」→「開発」タブを開き、スキルを有効にします。「アカウントをリンク」で**連携コード**を入力します（ハイフンはあってもなくても構いません）。
9. 確認します。「アレクサ、育児記録を開いて」「アレクサ、育児記録でミルク100ミリ」「育児記録で母乳 左10分 右5分」と話しかけ、PWA に記録が出れば完了です。試しに付けた記録は、PWA で無効化します。

## つまずきやすい点

| 症状 | 原因と対応 |
|---|---|
| `BACKEND_CONFIG` | `GOOGLE_PRIVATE_KEY` の改行が崩れています。手順 3 のコマンドで入れ直してください |
| ショートカットが `UNAUTHORIZED` | ヘッダーの値を `Bearer kvs_…` の形にします。トークンを取り違えていないかも確認します |
| ショートカットが HTML の `Bad Request` | URL やヘッダーに見えない文字が入っています。動いているショートカットを複製して作り直してください |
| 「辞書にリッチテキストを追加できない」 | メニューの結果を「テキスト」型に変えます |
| Alexa が「お役に立てません」 | 呼び出し名の表記が、音声の書き起こしと一致していません。ひらがなの名前は、音声が漢字で書き起こされると起動しません。呼び出し名は漢字の `育児記録` にします（確認済み） |
| Alexa が「メモを記録しました」 | 言葉がスキルではなく、Alexa のメモ機能に届いています。「育児記録で〜」と呼び出し名を付けて話してください |
| 量を何度も聞き返される | 対話モデルが古いままです。量と時間は、`AMOUNT_TEXT` / `MINUTES_TEXT` 型で受け取るのが正しい状態です（Alexa 標準の数値型では値が入りません） |
| アカウントリンクの保存でクライアントシークレットを求められたが、控えがない | `node scripts/issue-credential.mjs rotate-alexa-secret --id alexa-home` で発行し直し、`wrangler secret put VOICE_CLIENTS_JSON` で反映します。クライアント ID と連携コードはそのまま使えます |
| wrangler が意図しないアカウントを操作する | 環境変数 `CLOUDFLARE_API_TOKEN` が `wrangler login` より優先されます。`npx wrangler whoami` で確認し、不要ならシェルの設定から消します |
| 連携コードが正しくないと出る | 古いコードを入力しているか、クライアント ID が一致していないか、`wrangler secret put VOICE_CLIENTS_JSON` を忘れています |
| 「アカウント連携が必要です」と出る | 「テスト」タブを一度「無効」にすると、連携がリセットされます。アプリで連携コードを入れ直してください |
| 定型アクションにスキルが出てこない | 開発中のスキルは一覧に出ません。「育児記録で〜」と話して使ってください |

## 運用

[workers/README.md](workers/README.md) の「運用」にまとめています（iPhone の紛失、Alexa 連携の停止、鍵の入れ替え、使用量の確認、全体の停止）。

## 状況（2026-12-03）

| 部分 | 状態 |
|---|---|
| Worker API | 個人の Cloudflare アカウントにデプロイ済み（2026-12-03 に移行）。単体・契約テストと、エミュレータでの結合テストがあります |
| Siri | 実機で記録と照会ができることを確認済み |
| Alexa | スマホのアプリと Echo で、記録と照会ができることを確認済み |
| 既存 PWA / GAS / Rules / インデックス | 変更していません |

未確認: Workers 本番の CPU 時間（Cloudflare の Metrics で確認できる）、Siri のロック画面からの実行。Siri の確認項目は [siri/SHORTCUT_BUILD_GUIDE.md](siri/SHORTCUT_BUILD_GUIDE.md) のチェックリストにあります。

## 秘密の扱い

鍵、トークン、実際のユーザー ID はリポジトリに含めません。秘密は `wrangler secret put` で Cloudflare に保存し、トークン類は `workers/scripts/issue-credential.mjs` で発行・失効します。`alexa/lambda/config.js` には、公開して問題のない値（スキル ID と Worker の URL）だけを書きます。
