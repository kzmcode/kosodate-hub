# Kosodate Hub

新生児期の家族が、お世話の記録・予定・健康情報を共有するための PWA です。

## 概要

おむつ・授乳・睡眠などのお世話を数秒で記録し、「誰が何をしたか」と生活リズムを一目で共有できます。予定・ToDo・買い物・申し送り・健康情報もまとめ、家族間の引き継ぎを1つのアプリで完結させます。React + TypeScript と Firebaseで動き、サーバー処理は Google Apps Script（GAS）に置いています。

## 主な機能

- 6カテゴリ（おむつ・授乳/ミルク・吐いた・睡眠・沐浴・その他）を数秒で記録、実施者と入力者を区別
- 24時間の生活リズム表と7日比較、出来事の前後の記録を振り返る表示
- 記録の訂正・無効化（訂正履歴の保持）
- 予定（月カレンダー・日別一覧）・ToDo・買い物・家族間の申し送り
- 健康管理（体温・症状・成長・予防接種・受診メモ・薬、レポート）
- 服薬の担当取得と完了・スキップ（二重投与の防止）
- 招待リンクによる家族メンバーの参加、管理者の移譲、退出・除外
- FCM による Web プッシュ通知（申し送り・予定リマインド・授乳後のリマインド）
- Google ドライブへの自動バックアップと復元、データのエクスポート
- オフライン対応、信頼端末と共有端末の切り分け
- 音声での記録・照会（iPhone の Siri ショートカット、Alexa）。設定は下の「音声連携（Siri / Alexa）の設定」

## 構成

```mermaid
flowchart LR
  Web["Web (PWA)<br/>React + Vite"] -- "直接読み書き（Security Rules）" --> FS[(Firestore)]
  Web -- "fetch POST" --> GAS["GAS Web アプリ (doPost)"]
  GAS --> FS2["Firestore REST"]
  GAS --> FCM["FCM"]
  GAS --> IT["Identity Toolkit"]
  GAS --> Drive["Google Drive"]
  Trig["GAS 時間主導トリガー<br/>dispatchNotifications / dailyBackup"] --> GAS
  Voice["Siri / Alexa"] -- "Bearer" --> CW["Cloudflare Worker<br/>音声 API"]
  CW -- "Firestore REST" --> FS
```

- 通常の読み書きは Web から Firestore へ直接行い、`firestore.rules` で保護します。
- 更新・削除、招待、服薬の担当取得、通知、バックアップなどは GAS Web アプリ経由です。
- Firebase は Spark プランで運用します（Hosting / Firestore / Authentication）。サーバー処理は GAS が担います。
- 音声からの記録は Cloudflare Workers（Free）が受け、PWA と同じ形式で Firestore に保存します。Worker は権限を絞ったサービスアカウントを使い、家族・子ども・入力者は端末ごとの認証情報から決めます。

## ディレクトリ構成

| パス | 内容 |
| --- | --- |
| `web/` | React + TypeScript の PWA（`src/features/{records,plans,health,account}` に機能別画面） |
| `gas/` | GAS バックエンド（`core`, `family`, `documents`, `medication`, `account`, `notify`, `backup`, `shared`） |
| `firestore.rules` / `firestore.indexes.json` | Firestore のセキュリティルールとインデックス |
| `rules-tests/` | Firestore Rules のテスト（エミュレータ上で vitest） |
| `e2e/` | GAS dev-server とエミュレータによる結合スモークテスト |
| `docs/` | 設計・セットアップ・運用ドキュメント |
| `kosodate-voice-handoff/` | 音声連携（Cloudflare Worker・Siri ショートカット手順・Alexa スキル）。セットアップは同ディレクトリの README |

## 必要なもの

- Node.js: [.nvmrc](.nvmrc) のバージョン（`nvm use`）
- Java 21（Firestore エミュレータ用）
- Firebase CLI（`firebase`）
- clasp: `gas/` の devDependencies に含まれます（`npx clasp`）

詳しい導入手順は [docs/manual.md](docs/manual.md) の 2 章を参照してください。

## ローカル開発のクイックスタート

```bash
# 依存関係のインストール（初回のみ）
npm --prefix web install && npm --prefix gas install

# 環境変数: web/.env.example を参考に設定する
#   ローカル開発では VITE_USE_EMULATORS=true、VITE_GAS_ENDPOINT=http://localhost:8787 にする

# ターミナル1: エミュレータ（リポジトリルート）
firebase emulators:start --only auth,firestore --project demo-kosodate-hub

# ターミナル2: GAS ローカルサーバー（Node 上で GAS コアを動かす）
cd gas && npm run dev

# ターミナル3: Web 開発サーバー
cd web && npm run dev
```

- 変数の意味は [web/.env.example](web/.env.example) を参照してください。値は Firebase Console で確認します。
- アプリは http://localhost:5173、Emulator UI は http://localhost:4000 です。
- dev-server の既定プロジェクトは `demo-kosodate-hub` なので、エミュレータも同じプロジェクトで起動します。
- 手順の詳細と招待フローの確認方法は [docs/manual.md](docs/manual.md) の 8 章を参照してください。

## テスト

| コマンド | 内容 |
| --- | --- |
| `npm --prefix web test` | Web の純粋関数・ロジックの単体テスト（vitest） |
| `npm --prefix web run typecheck` | Web の型チェック |
| `npm --prefix gas test` | GAS コアと各機能の単体テスト（エミュレータ不要） |
| `npm --prefix gas run typecheck` | GAS の型チェック |
| `npm --prefix gas run test:emu` | GAS と Firestore / Auth エミュレータの結合テスト |
| `npm --prefix rules-tests test` | Firestore Rules のテスト（エミュレータを自動起動） |
| `npm --prefix e2e test` | dev-server とエミュレータによる結合スモークテスト |
| `npm --prefix kosodate-voice-handoff/workers test` | 音声 API の単体・契約テスト（`test:emu` でエミュレータ結合） |
| `npm --prefix kosodate-voice-handoff/alexa/lambda test` | Alexa スキルのハンドラのテスト |

エミュレータを使うテストは Java 21 が必要で、`demo-kosodate-hub` プロジェクトを使うため本番には接続しません。詳細は [docs/manual.md](docs/manual.md) の 9 章を参照してください。

## デプロイ・運用

詳細は [docs/manual.md](docs/manual.md)（7・10・13 章）と [docs/gas/README.md](docs/gas/README.md) にあります。要点は次のとおりです。

- **Rules / Indexes**: `firebase deploy --only firestore:rules,firestore:indexes`
- **Hosting**: `npm --prefix web run build` の後に `firebase deploy --only hosting`（開発用の値は `web/.env.development.local` に置く。本番ビルドにエミュレータ接続・`demo-` プロジェクト・ローカルの GAS が入るとビルドが止まる）
- **バージョン**: `web/package.json` の `version`・Git のタグ（`vX.Y.Z`）・[CHANGELOG.md](CHANGELOG.md) をそろえて上げる。新機能は `0.x`、修正だけなら `0.x.y`。アプリの「設定 → アプリ情報」に表示される
- **GAS**: `cd gas && npm run push`（build と `clasp push`）。更新は Apps Script エディタの「デプロイを管理」で既存デプロイを新バージョンにし、`/exec` の URL を固定します。`clasp deploy` / `npm run deploy` は新しいデプロイを作るため初回のみ使います。
- **トリガー**: 初回にエディタで `setupTriggers` を実行して権限を承認し、`dispatchNotifications`（5分毎）と `dailyBackup` を作成します。
- 順序は GAS、Rules / Indexes、Hosting の順です。
- **音声 API**: `npm --prefix kosodate-voice-handoff/workers run deploy`。PWA のデプロイとは独立しています（下の「音声連携」を参照）。

## 音声連携（Siri / Alexa）の設定

声で「ミルク100ミリ」「母乳 左10分 右5分」「おむつ」「寝た」「最後のミルクはいつ」などを記録・照会できます。どれも無料プランで足り、クレジットカードの登録は不要です。詳しい手順とトラブル対応は [kosodate-voice-handoff/README.md](kosodate-voice-handoff/README.md) にあります。

```text
Siri ショートカット ─┐
                     ├─(Bearer)→ Cloudflare Worker → Firestore（PWA と同じ events）
Alexa スキル ────────┘
```

**1. 音声 API（Cloudflare Worker）を用意する**（[手順 2・3](kosodate-voice-handoff/README.md#2-firestore-用のサービスアカウントgoogle-cloud)）

1. Google Cloud で、Firebase と同じプロジェクトにサービスアカウント `kosodate-voice-worker` を作ります。ロールは「Cloud Datastore ユーザー」だけにし、JSON の鍵を発行します。
2. `kosodate-voice-handoff/workers` で `npm install`、`npx wrangler login` を実行します。`wrangler.jsonc` の `account_id` と `FIREBASE_PROJECT_ID` を、自分の環境の値に書き換えます。
3. Secret を 4 つ入れます（`TOKEN_SIGNING_KEY`、`GOOGLE_CLIENT_EMAIL`、`GOOGLE_PRIVATE_KEY`、`VOICE_CLIENTS_JSON`）。入れたら鍵の JSON を削除します。
4. `npm run deploy` でデプロイし、`/healthz` が `{"ok":true,...}` を返すことを確認します。

**2. Siri（夫婦それぞれの iPhone）**（[siri/SHORTCUT_BUILD_GUIDE.md](kosodate-voice-handoff/siri/SHORTCUT_BUILD_GUIDE.md)）

1. Mac で、端末ごとのトークンを発行して Worker に反映します。
   ```bash
   node scripts/issue-credential.mjs siri --id siri-papa --family <familyId> --child <childId> --recorder <uid>
   npx wrangler secret put VOICE_CLIENTS_JSON < voice-clients.local.json
   ```
2. iPhone のショートカットアプリで、「ミルク」のショートカットを作ります。「URL の内容を取得」で Worker に POST し、`Authorization: Bearer <トークン>` を付けます。
3. ほかの記録（母乳、搾乳、おむつ、沐浴、吐いた、寝た・起きた、照会）は、動いたショートカットを**複製**して作ります。
4. 「Hey Siri、〈ショートカット名〉」で実行できます。

**3. Alexa（Echo）**（[alexa/README.md](kosodate-voice-handoff/alexa/README.md)）

1. Alexa Developer Console でスキルを作ります（日本語、カスタム、Alexa-hosted (Node.js)、米国西部）。
2. 対話モデルに `alexa/skill-package/interactionModels/custom/ja-JP.json` を貼り、ビルドします。呼び出し名は **`育児記録`**（漢字）です。ひらがなの名前は、音声が漢字で書き起こされるため起動しません。
3. アカウントリンクを有効にし、`issue-credential.mjs alexa …` で発行したクライアント ID・シークレットと、Worker の `/oauth/authorize`・`/oauth/token` を設定します（PKCE はオン、スコープは `voice`）。
4. コードエディタに `alexa/lambda/` の 4 ファイルを入れ、`config.js` のスキル ID と Worker の URL を設定してデプロイします。
5. 「テスト」タブを「開発中」にします。Alexa アプリでスキルを有効にして、連携コードを入力します。
6. 「アレクサ、育児記録でミルク100ミリ」のように、呼び出し名を付けて話します。

**記録の扱い**: 音声の記録は PWA にそのまま表示され、訂正・無効化もできます（ドキュメント ID は `voice_` で始まります）。共用の Echo からの記録は、実施者を「未確認」として保存します。トークン・鍵・連携コードは Git に入れず、`wrangler secret put` で Cloudflare に保存します。

## ドキュメント

| ファイル | 内容 |
| --- | --- |
| [docs/manual.md](docs/manual.md) | 手作業セットアップ・運用マニュアル（既知の制限、トラブルシューティング含む） |
| [docs/gas/README.md](docs/gas/README.md) | GAS バックエンドのセットアップ・デプロイ・回数制限 |
| [docs/gas/architecture.md](docs/gas/architecture.md) | GAS 版の設計（開発契約） |
| [docs/gas/notify/README.md](docs/gas/notify/README.md) | 通知（FCM）の設定と仕様 |
| [docs/gas/backup/README.md](docs/gas/backup/README.md) | バックアップと復元 |
| [kosodate-voice-handoff/README.md](kosodate-voice-handoff/README.md) | 音声連携（Siri / Alexa）のセットアップ・トラブル対応 |

その他の機能別 README は `docs/gas/{core,family,documents,medication,account}/` にあります。

## セキュリティ

- Firestore は `firestore.rules` で家族メンバーの役割に応じて保護し、`rules-tests/` で検証しています。
- 更新・削除など権限の確認が必要な操作は GAS 側で ID トークンを検証し、トランザクション内で所属と役割を再確認します。API には uid 単位の回数制限があります。
- Hosting は CSP・HSTS・X-Frame-Options などのセキュリティヘッダを付与します（`firebase.json`）。
- 共有端末では認証とキャッシュを永続化せず、プッシュ通知も信頼端末のみです。
- GAS は所有者アカウントの権限で動くため、そのアカウントの 2 段階認証を必ず有効にしてください。
- 詳細: [docs/manual.md](docs/manual.md) の 12・15 章
- 脆弱性を見つけた場合は、公開の Issue ではなく、GitHub の **Security** タブの「Report a vulnerability」から非公開で報告してください。

## ライセンス

[MIT License](LICENSE) © 2026 kzmcode

`gas/vendor/braces` は上流の braces（MIT License）に修正を加えたもので、同梱の LICENSE に従います。

発育曲線のデータ（`web/src/features/health/logic/growthCurveData.ts`）は、「[令和5年乳幼児身体発育調査](https://www.cfa.go.jp/policies/boshihoken/r5-nyuuyoujityousa)」（こども家庭庁）を加工して作成したものです（[公共データ利用規約 第1.0版](https://www.digital.go.jp/resources/open_data/public_data_license_v1.0)）。
