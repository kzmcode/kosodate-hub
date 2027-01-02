# 変更履歴

バージョンは `0.x.y` で管理します。新しい機能や使い方が変わる変更では `x`、不具合の修正だけなら `y` を上げます。
各バージョンには Git のタグ（`vX.Y.Z`）を付け、`web/package.json` の `version` をそろえます。
アプリの「設定 → アプリ情報」に、`web/package.json` のバージョンが表示されます。

## 未リリース

- 授乳後のリマインドを追加した（web・GAS・Rules。音声 API は変更なし）
  - 「設定 → 通知」でオンにすると、最後の授乳から指定した時間（1〜6 時間、30 分刻み、初期値 3 時間）がたったときに通知する。設定は利用者ごとで、初期値はオフ
  - 母乳・ミルク・搾母乳が対象（搾乳は含まない）。次の授乳を記録すると数え直す。Siri・Alexa からの記録も対象
  - 静穏時間中は終了時刻まで保留する。「静穏時間中も通知する」を選ぶと夜間も届く
  - 反映は Rules → GAS → Web の順に行う（Rules が古いと設定を保存できない）
- 確認: gas（157 件）と web（167 件）の typecheck・test・build、`rules-tests`（76 件）、`e2e`（54 件）、`gas run test:emu`（52 件）すべて合格。実機での通知は未確認

## v0.5.0（2027-01-02）

- 音声での記録・照会を追加した（`kosodate-voice-handoff/`。PWA・GAS・Rules は変更なし）
  - Cloudflare Workers（Free）の音声 API。PWA と同じ形式で Firestore に保存し、記録者と実施者を区別する
  - iPhone の Siri ショートカット: ミルク、母乳（左右の分）、搾母乳、搾乳、おむつ、沐浴、吐いた、寝た・起きた、直近の記録の照会
  - Alexa スキル（呼び出し名「育児記録」）。アカウントリンクで連携し、共用の Echo からの記録は実施者を「未確認」として保存する
- 確認: Worker の単体・契約テスト 32 件、エミュレータ結合テスト 20 件、Alexa スキルのテスト 16 件すべて合格。Siri と Alexa（アプリ・Echo）の実機で記録・照会を確認
- 依存パッケージの脆弱性を修正した（2026-12-05・12-12 の監査分）
  - PR #2 を取り込み: gas の lockfile 更新（hono、fast-uri、qs、body-parser、ip-address）と `zod` ^4.6.6・`gaxios` ^7.3.1 の overrides、web の re2js・fast-uri・serialize-javascript 更新と `glob` ^14.0.7 の override
  - `websocket-driver` 0.7.5 → 0.8.3（web、e2e、rules-tests。GHSA-c4gv-fww2-jp3r ほか 8 件）
  - `cross-spawn` 7.0.6 → 7.1.2（gas。GHSA-ghv9-86vm-4v8m ほか 3 件）
  - `terser` 5.51.2 → 5.51.4（web。GHSA-6jpm-p5cq-9q44）
  - `wrangler` 4.160.1 → 4.173.1、`miniflare` 5.20261110.1-beta → 5.20261208.1、`ws` 8.21.0 → 8.23.1（kosodate-voice-handoff/workers。GHSA-37g9-w4hg-h9qr）
- 確認: 各パッケージで `npm audit` 0 件。gas と web の typecheck・test・build、workers の `check`・`test`・`wrangler deploy --dry-run`、`rules-tests`（75 件）、`e2e`（52 件）、`gas run test:emu`（48 件）すべて合格
- 依存パッケージの脆弱性を修正した（2026-12-21 の監査分）
  - `vite` 8.3.3 → 8.4.4（e2e、gas、rules-tests。GHSA-p4f5-76q4-ffq7、critical）。e2e と rules-tests は範囲を ^8.4.4 に変更、gas は lockfile の再解決
  - `semver` 7.8.5 → 7.8.6（gas）、6.3.1 → 6.3.2（web）（GHSA-rfgr-cjwv-66j6、moderate）。lockfile の再解決
- 確認: `npm audit` は e2e 3→0、gas 8→0、rules-tests 3→0、web 78→0 件。gas と web の typecheck・test・build、`rules-tests`（75 件）、`e2e`（52 件）、`gas run test:emu`（48 件）すべて合格
- 依存パッケージの脆弱性を修正した（2026-12-26 の監査分）
  - `hono` 4.13.23 → 4.13.28（gas。GHSA-fchq-xxfc-3c5m、low）。`npm update hono` で lockfile を再解決
- 確認: gas の `npm audit` 4→0 件。gas の typecheck・test（153 件）・build 合格
- 身長・体重の画面を拡張した（web・GAS。Rules は変更なし）
  - 記録した身長・体重・場所・測定日時の修正と、記録の削除ができるようにした（削除は無効化として保存し、直後に元に戻せる）
  - グラフの目盛りをきりのよい値にし、体重の4桁のラベルがはみ出る問題を修正した。横軸は生まれてからの日数・月数（出生日が未登録なら最初の測定から）
  - 体重と身長のグラフに発育曲線（3〜97 パーセンタイル）を常に重ねて表示するようにした。データは「令和5年乳幼児身体発育調査」（こども家庭庁、PDL1.0）を加工したもの。男の子用・女の子用は、「設定 → 子ども」に追加した性別（GAS の `updateDoc` の `child.sex`）で決まる
  - 1日あたりの体重変動（g/日）を、前回の測定からと、指定した期間で表示するようにした。間隔が 12 時間未満の測定どうしは比べない
- 確認: web の typecheck・test（166 件）・build、gas の typecheck・test（153 件）、`e2e`（53 件。身長・体重の修正・削除・復元と性別の保存を追加）、`gas run test:emu`（48 件）すべて合格

## v0.4.1（2026-11-21）

- 依存パッケージの脆弱性を修正した（web）
  - `vite` 8.3.3 → 8.3.8（GHSA-p4f5-76q4-ffq7）
  - `react-router` / `react-router-dom` 7.18.4 → 7.18.6（2026-11-18 公開の React Router の勧告）
  - `protobufjs` は 7.6.6 で修正済みのため変更なし
- 確認: `npm run build`（型チェックを含む）成功、`npm test` 21 ファイル 158 件すべて合格

## v0.4.0（2026-11-15）

- 記録の集計に、母乳の授乳時間（合計と左右）を追加した。時間未入力の母乳は合計に含めず件数を表示する
- 記録の集計で、ミルクと搾母乳の量を分けて表示するようにした（7 日表示にも母乳の時間・搾母乳の量を表示）
- 「設定 → アプリ情報」のバージョンを `web/package.json` から自動で表示するようにした

## v0.3.0（2026-11-04）

- 睡眠の記録を、「寝た」「起きた」の時刻順で解釈するように変更した。訂正で前後が入れ替わっても「確認待ち」にならず、利用者に訂正を求めない（30 分以内の重複記録は 1 件として扱う）
- 記録の一覧と詳細で、「起きた」を太陽のアイコンで表示するようにした
- 記録シートで、最初の登録からメモを入力できるようにした

## v0.2.1（2026-11-03）

- Google アプリなどのアプリ内ブラウザでは Google ログインを試さず、Safari / Chrome で開く案内とリンクのコピーを表示するようにした
- 招待から来た人がログイン後に「はじめての設定」へ進み、別の家族を作ってしまう問題を修正した

## v0.2.0（2026-11-02）

- PWA のアイコンを新しいデザインにした
- ログイン画面に「この端末でログインを保持する」を追加した（ホーム画面のアプリでは既定でオン）
- ホーム画面のアプリで、アカウント削除などの Google 本人確認ができない問題を修正した
- 通知用の Service Worker がアプリ本体を上書きし、「更新する」が効かなくなる問題を修正した
- 本番ビルドに開発用の設定（エミュレータ・ローカルの GAS）が入らないよう、ビルド時に確認するようにした

## v0.1.0（2026-10-27）

- 最初の版。記録（授乳・おむつ・睡眠など）、予定・ToDo・申し送り、健康情報、家族の招待、通知、データ出力、バックアップ
- アプリ名を Kosodate Hub に変更し、Firebase プロジェクト `kosodate-hub-kzm` に移行した
