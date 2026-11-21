# gas

- 型チェック: `npm run typecheck`
- 単体テスト（エミュレータ不要）: `npm test`
- 1 ファイルだけ: `npx vitest run core/auth.test.ts`、名前で絞るなら `-t "<テスト名>"`
- ビルド: `npm run build`（esbuild で `dist/Code.js` 1 ファイルにまとめる）
- ローカル起動: `npm run dev`（`core/dev-server.ts`）

## 注意

- `package-lock.json` が `package.json` とずれていて `npm ci` は失敗する（lightningcss の optional 依存が lockfile にない）。lockfile を変えずに入れるなら `npm install --no-package-lock`。
- `build.mjs` の footer が GAS から呼ばれる公開関数の一覧。トリガーや Web アプリの入口を足すときはここにも足す。
- `vendor/braces` は上流の braces に手を入れたもの。npm 版で置き換えたり上書き更新したりしない。
- デプロイは `npm run push` を使い、Apps Script エディタで既存デプロイを新バージョンにする。`npm run deploy` は新しいデプロイ（URL）を作るので初回だけ。
