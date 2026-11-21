# kosodate-hub

Node は `.nvmrc`（24.22.1）。各パッケージの `.npmrc` が `engine-strict=true` なので、合わない Node ではインストールが止まる。
ルートに package.json はない。コマンドは `npm --prefix <dir>` か各ディレクトリで実行する。gas と web のコマンドは各ディレクトリの AGENTS.md を見る。

## エミュレータを使うテスト

Firebase CLI と Java が必要。プロジェクトは `demo-kosodate-hub` で固定。

- `npm --prefix rules-tests test` — Firestore Rules のテスト
- `npm --prefix e2e test` — GAS dev-server（:8787 と回数制限用の :8788）を起動して結合スモークテスト。ログは `e2e/dev-server.log`
- `npm --prefix gas run test:emu` — GAS とエミュレータの結合テスト

これらはローカルポートの待ち受けと `~/.config` への書き込みが必要なので、サンドボックスの外で実行する必要がある。

## 変更の進め方

- `firestore.rules` を変えたら `rules-tests/` にテストを足して流す。
- 依存の更新や脆弱性対応では、変更前後のバージョンと確認したコマンドを `CHANGELOG.md` の「未リリース」に書く。
- リリースは `web/package.json` の `version` を上げ、`CHANGELOG.md` に節を足し、`vX.Y.Z` タグを付ける。機能追加や使い方の変更は `x`、修正だけなら `y`。
- `.env*` と認証情報（`.clasprc.json`、`.clasp.json`、サービスアカウント JSON）は読まない・コミットしない。
- コミットメッセージは Conventional Commits（`type(scope): summary`）。

## 完了の条件

- 変更したパッケージ（gas / web）で typecheck とテストが通る。web は `npm run build` も通る。
- `firestore.rules` や GAS と Firestore のやり取りを変えたら、エミュレータのテストも通す。実行できなかったときはそう報告する。
