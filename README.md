# ウクレレ練習

## ローカルで起動

```sh
npm install
npm run dev      # http://localhost:5173/
```

| コマンド | 内容 |
|---|---|
| `npm run dev` | 開発サーバー |
| `npm run build` | 型チェック + ビルド |
| `npm test` | 楽譜・タイムライン・採点・チューナーのテスト |
| `npm run score` | `songs/` の楽譜が全部読めるか確かめる |

開くとすぐマイクにつなぐ。マイクは HTTPS か localhost でしか使えない。

練習中はスペースで一時停止と再開、← → でコードを1つずつ移動できる。位置のバーをつまんで動かしてもいい。
再開とシークのあとは、4拍のカウントインを挟んでから弾き直しになる。
右上の「設定」にチューナーと、タイミング補正・検出感度を置いてある。

コード進行の繰り返しのほか、`songs/*.json` に置いた曲をタイトルで選んで通して練習できる。
ストロークを書くと1打ごとに採点する。
原曲を聴いて耳コピするときは [ukulele-by-ear](.agents/skills/ukulele-by-ear/SKILL.md)、
コード譜を転記するときは [ukulele-score](.claude/skills/ukulele-score/SKILL.md) を使う。

`main` に push すると GitHub Pages へ自動デプロイされる。

## 中身

- 楽譜 (コード譜) の JSON の書き方: [docs/score-format.md](docs/score-format.md)
- 設計と、PoC からの移行の判断: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- PoC 時点の設計メモ: [docs/notes.md](docs/notes.md)
- 移行前の単一HTML: [docs/legacy-poc.html](docs/legacy-poc.html)
