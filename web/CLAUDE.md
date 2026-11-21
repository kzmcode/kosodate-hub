# web

- 型チェック: `npm run typecheck`
- テスト: `npm test`
- 1 ファイルだけ: `npx vitest run <ファイルパス>`、名前で絞るなら `-t "<テスト名>"`
- ビルド: `npm run build`（型チェックを含む。出力は `dist/`）
- ローカル起動: `npm run dev`（GAS 側は `gas` で `npm run dev`）

## 注意

- 開発用の値は `web/.env.development.local` に置く。本番ビルドにエミュレータ接続・`demo-` プロジェクト・ローカルの GAS が入るとビルドが止まる（`src/lib/buildCheck.ts` を `vite.config.ts` から呼ぶ）。このチェックは外さない。
- アプリ内の表示バージョンは `package.json` の `version` をビルド時に埋め込んでいる。リリース時はここを上げる。
