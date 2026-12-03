# Alexa スキル（ja-JP / Alexa-hosted）

Echo から育児記録を追加・照会します。独立した AWS アカウントは不要です。

## 認証の方式（Phase 0 の結論）

Alexa-hosted には独自の環境変数や Secrets を安全に設定する手段が公式に記載されておらず、コードは CodeCommit に履歴が残ります。そのため **Alexa 側には秘密を一切置かず**、Alexa アカウントリンク（OAuth2 Authorization Code Grant + PKCE）を使います。

```
Echo → Alexa → Alexa-hosted Lambda ──(Bearer: アカウントリンクのアクセストークン)──→ Worker → Firestore
                                         ↑ Alexa が保管・更新（/oauth/token）
```

- OAuth の client secret は Alexa Developer Console（Amazon が保管）と Worker Secret（ハッシュ）にのみ存在する。
- 連携時、Alexa アプリ内の連携画面（Worker の `/oauth/authorize`）で**連携コード**を入力する。連携コードは家庭ごとに発行し、Worker にはハッシュのみ保存。
- `lambda/config.js` には公開情報（skillId と Worker URL）だけを書く。未設定なら一切通信しない。
- skillId は ASK SDK の `withSkillId()` で検証する。
- 共用 Echo のため、記録の**実施者は「実施者未確認」**（`caregiverUid: null`）、入力者は連携を設定したメンバーとして保存する。発話者を本人とみなさない。

## ファイル

| パス | 内容 |
|---|---|
| `lambda/index.js` | ハンドラ（聞き返し、結果の読み上げ、未連携時の LinkAccount カード） |
| `lambda/api.js` | Worker 呼び出し（Node 標準 `https`、5xx/通信断は同じ冪等キーで1回だけ再送） |
| `lambda/config.js` | skillId と Worker URL（公開情報のみ） |
| `skill-package/interactionModels/custom/ja-JP.json` | 対話モデル（intent・スロット・聞き返しプロンプト） |
| `lambda/test/skill.test.js` | ハンドラのテスト（`npm test`） |

## 設定手順（ユーザー作業）

前提: Worker がデプロイ済み（`../README.md` の手順 3）。

1. https://developer.amazon.com/alexa/console/ask で「スキルの作成」
   - 言語: 日本語、モデル: カスタム、ホスティング: **Alexa-hosted (Node.js)**
2. 「ビルド」→「JSONエディター」に `skill-package/interactionModels/custom/ja-JP.json` を貼り付けて保存 →「モデルをビルド」
   - 呼び出し名 `育児記録` がエラーになったら、コンソールの指摘に従って変更する（2語以上など）。
3. 「ビルド」→「アカウントリンク」を開き、有効にする。画面下部の **Alexaのリダイレクト先URL**（通常 3 つ）を控える。
4. Mac で連携情報を発行（`<…>` は Firestore で確認した値。入力者 = 連携を設定するメンバーの uid）:
   ```bash
   cd kosodate-voice-handoff/workers
   node scripts/issue-credential.mjs alexa --id alexa-home --family <familyId> --child <childId> --recorder <uid> \
     --redirect <URL1> --redirect <URL2> --redirect <URL3>
   npx wrangler secret put VOICE_CLIENTS_JSON < voice-clients.local.json
   ```
   表示された「連携コード」「クライアントID」「クライアントシークレット」を控える（再表示できない）。
5. アカウントリンク画面に入力して保存:
   | 項目 | 値 |
   |---|---|
   | 認可グラント種別 | 認可コードグラント |
   | Web認証画面のURI | `https://<worker>/oauth/authorize` |
   | アクセストークンのURI | `https://<worker>/oauth/token` |
   | クライアントID / シークレット | 手順4の値 |
   | クライアント認証スキーム | HTTP Basic（推奨） |
   | スコープ | `voice`（任意の文字列。Worker は使わない） |
   | ドメインリスト | 空でよい（連携画面は外部リソースを読まない） |
6. 「コードエディタ」で `lambda/index.js`, `lambda/api.js`, `lambda/config.js`, `lambda/package.json` を置き換える。
   - `config.js` の `SKILL_ID`（コンソールのスキルID）と `WORKER_BASE_URL` を設定 →「デプロイ」
7. 「テスト」タブで「開発中」を有効にする。
8. スマホの Alexa アプリ →「スキル・ゲーム」→「有効なスキル」→「開発」タブ → スキルを有効化 → 連携画面で**連携コード**を入力。

## 発話例

- 「アレクサ、育児記録を開いて」→「ミルク120ミリ」→「ほかに記録はありますか？」→「おしまい」
- 「アレクサ、育児記録で、うんちのおむつを記録」（ワンショット）
- 「母乳 左10分 右5分」「母乳を記録」→「左は何分ですか？」→「10」→「右は何分ですか？」→「ゼロ」（片方だけ言った場合、もう片方は0分）
- 「搾母乳80ミリ」「搾乳60ミリ」（搾乳は哺乳量に加算されない。PWA と同じ）
- 「沐浴した」「浴槽で沐浴した」「吐いた」「少し吐いた」（種類・量は任意。聞き返さない）
- 「寝たよ」「起きたよ」「最後のミルクはいつ」「最後の搾乳はいつ」「最後の沐浴はいつ」「最後に吐いたのはいつ」「最後のおむつはいつ」「今寝てる？」
- 量がない/範囲外（1〜500 ミリ以外）→「ミルクは何ミリですか？」と聞き返す（2回まで）

## 失効・やり直し

- 連携を止める: `node scripts/issue-credential.mjs revoke-alexa --id alexa-home` → `wrangler secret put VOICE_CLIENTS_JSON …`。発行済みトークンがすべて無効になり、次回の更新で Alexa 側の連携も解除される。新しい連携コードが表示される。
- 連携コードが漏れた場合も同じ手順（コードは連携のたびに使えるため、漏えい時は必ず失効させる）。

## 未検証（実機・コンソールが必要）

- 呼び出し名がビルドを通るか、Echo で認識されるか
- Alexa アプリ内ブラウザで連携画面が表示・送信できるか（JavaScript・ポップアップは使っていない）
- workers.dev の証明書がアカウントリンクの要件（信頼された CA）を満たすか
- Alexa-hosted の Node.js ランタイムで `ask-sdk-core` が動くか（ローカルでは Node 22 でテスト済み）

公式資料:
- Alexa-hosted: https://developer.amazon.com/ja-JP/docs/alexa/hosted-skills/build-a-skill-end-to-end-using-an-alexa-hosted-skill.html
- アカウントリンクの要件: https://developer.amazon.com/en-US/docs/alexa/account-linking/requirements-account-linking.html
