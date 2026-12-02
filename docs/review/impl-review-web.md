# 実装レビュー: 画面・E2E・CI/サプライチェーン

- 対象: `apps/web/**`、`e2e/**`、`.github/**`、`deploy/**`、`lefthook.yml`、`biome.jsonc`、ルートの `package.json` / `package-lock.json`、`scripts/**`（CI・ロックファイル・ビルド検査に関わるもの）、`packages/shared` のうち画面が使う関数
- レビュー日: 2026-11-30
- 方法: コードを読み、怪しい点はスクラッチパッドの小さなスクリプトで確かめた。`npx vitest run --project web --project shared` を実行した（16ファイル、316件すべて成功）。`npm run e2e` と `wrangler dev` は実行していない（他のエージェントとポートが競合するため）。E2E の結果は `e2e/test-results/.last-run.json`（passed）とスクリーンショットだけを見た
- 注記: `.github/workflows/deploy.yml`、`scripts/smoke.ts`、`scripts/lib/legal.ts` などは M8 として作業中に追加されたもので、途中の状態の可能性がある

## 総評: 修正後に可

XSS の入口は見つからなかった。`dangerouslySetInnerHTML`・`innerHTML`・`eval`・インラインスタイル・`localStorage` は使われておらず、外部由来の値はすべて React のテキストとして描画されている。CSP は設計（quality.md 7章）どおりで、`unsafe-inline`・ワイルドカード・`data:` はどれも許可していない。CI は権限が read で、Action は SHA で固定されている（4つとも tag と一致することを確認した）。`pull_request_target` は使っておらず、シークレットにも触れない。

ただし、公開前に直すべき「中」が4件ある。

1. API クライアント（Hono の `hc`）がパスの引数をエンコードしない。そのため URL 由来の値を使うと、クライアント側でのパストラバーサル（CSPT）が起きる。細工した `/users/..%2F..%2Fme` を開くと、閲覧者本人の**非公開を含む**記録と件数が「公開ページ」の見た目で表示される（W-01）。
2. ロックファイル検査は、パッケージ名と tarball の URL が一致しなくても通る。設計の目的（T-74）を果たしていない（W-02。実行して再現した）。
3. 公開設定のラジオボタンが選んだ瞬間に保存されるので、キーボードの矢印キーを1回押しただけで図書館が公開される（W-03）。
4. ハッシュの付かない `/assets/embed.css` に `immutable, max-age=1年` が付いている。いったん公開すると、閲覧者のブラウザから古い CSS を消せなくなる（W-04）。

W-01〜W-04 はどれも数行で直せる。「重大」は無かった。

---

## 指摘（重要度順）

### 中

#### W-01 API クライアントがパスの引数をエンコードしないため、クライアント側パストラバーサル（CSPT）が起きる

- 場所:
  - `apps/web/src/pages/PublicProfile.tsx:30`、`:92`（URL 由来の `username` を `param` に渡している）
  - `apps/web/src/pages/ReadingDetail.tsx:35`（URL 由来の `id`）
  - `apps/web/src/router/router.tsx:85`（`decodeURIComponent` で `%2F` が `/` に戻る）
  - 原因は `node_modules/hono/dist/client/utils.js:14` の `replaceUrlParam` で、値をそのまま連結している
- 問題: ルーターはパスを `/` で区切ってからパラメータをデコードする。そのため `/users/..%2F..%2Fme` の `username` は `../../me` になる。`hc` はこれをエンコードせずに URL に埋め込み、`fetch` がドットセグメントを正規化する。
- 実証: スクラッチパッドで `hc` に偽の `fetch` を渡し、実際の URL を記録した。
  - `public.users[":username"].$get({param:{username:"../../me"}})` → `GET /api/v1/me`
  - `...readings.$get(...)` → `GET /api/v1/me/readings?status=reading&limit=100`
  - `me.readings[":id"].$get({param:{id:"../../me"}})` → `GET /api/v1/me`
- 攻撃・失敗のシナリオ: 攻撃者が「あなたの図書館の公開ページです」と `https://libx.ngstk.jp/users/..%2F..%2Fme` を送る。ログイン中の被害者のブラウザは、同一オリジンの Cookie つきで `/api/v1/me` と `/api/v1/me/readings` を呼ぶ。`MeResponse` は `display_name`・`username`・`counts` を持ち、`/me/readings` の要素も `book.title` などを持つので、`PublicProfile` はそのまま描画できる。その結果、本人の**非公開の記録と非公開を含む件数**が「○○ の図書館」という公開ページの見た目で表示される。攻撃者はデータを読めないので直接の漏洩ではない。ただし「公開ページは第三者と同じ内容」という設計の約束（PublicProfile.tsx の冒頭コメント、architecture.md）が破れ、本人が「非公開の本が公開されている」と誤解したり、その画面のスクリーンショットを共有したりする誘導に使える。`/login?next=/users/..%2F..%2Fme` も `isSafeRedirectPath` を通るので、ログイン直後にこの画面へ連れていける（W-08）。
- 将来の危険: いまは URL 由来の値を使う呼び出しが GET だけなので、状態の変更には至らない（ReadingDetail の PATCH/DELETE はサーバー応答の `reading.id` を使っている）。しかし、URL 由来の値を DELETE・PATCH に渡す画面を1つ追加すると、`Origin` 検査を通る CSRF（CSPT2CSRF）になる。
- 副作用: `/readings/..%2F..%2Fme` では、応答の形が `Reading` と違うため `reading.book.publisher` で例外になる。ErrorBoundary が無いので、画面全体が白くなる。
- 確認の度合い: `hc` の URL 生成は実行して再現した。ブラウザでの描画はコードを読んで確実（実機では未確認）。
- 推奨:
  1. `api/client.ts` に、`param` の値をすべて `encodeURIComponent` するラッパーを置く。または、`hc` に渡す前に必ずエンコードする規則を lint（`check-forbidden.ts`）で強制する。
  2. 画面側でも、呼ぶ前に `checkUsername`（`/users/:username`）と `idSchema`（`/readings/:id`）で形を確かめ、合わなければ「表示できません」／「見つかりません」を出す。
  3. ErrorBoundary を1つ置き、描画時の例外で白い画面にならないようにする。
  4. 回帰テスト: `/users/..%2F..%2Fme` と `/readings/..%2F..%2Fme` を開いても `/api/v1/me` が呼ばれないことを、Testing Library で確かめる。

#### W-02 ロックファイル検査が、パッケージ名と tarball の取り違えを見逃す

- 場所: `scripts/check-lockfiles.ts:53-60`（`ci.yml:129`、`deploy.yml:39` から呼ばれる）
- 問題: 検査しているのは「`resolved` が `https://registry.npmjs.org/` で始まること」と「`integrity` が sha512 であること」だけ。`node_modules/<名前>` の名前・`version` と、`resolved` の tarball のパッケージ名・版が一致するかは見ていない。
- 実証: `package-lock.json` の `node_modules/react` の `resolved` を `https://registry.npmjs.org/evil-react-typo/-/evil-react-typo-19.3.1.tgz` に、`integrity` を別の値に書き換えたコピーで実行した。結果は `check-lockfiles: OK`（exit 0）。
- 攻撃シナリオ: 外部の PR（または依存更新を装った PR）が、数千行のロックファイル差分の中で、ある依存の `resolved` を、公式レジストリ上にある攻撃者のパッケージに差し替える。`integrity` もその tarball の値にする。`npm ci` は `integrity` が一致するので成功し、`node_modules/react` に攻撃者のコードが入る。PR の CI はシークレットを持たないが、マージされると本番のバンドル（`apps/web/dist` の JS）に入る。T-74 の「外部 PR がロックファイルで別の配布元を指すのを防ぐ」と同じ種類の攻撃を、配布元を変えずに実行できる。
- 確認の度合い: 実行して再現した。
- 推奨:
  1. `node_modules/` 以下のエントリごとに、キーの末尾のパッケージ名（スコープを含む）と `version` から期待する URL `https://registry.npmjs.org/<name>/-/<basename>-<version>.tgz` を組み立てて完全一致を求める。エイリアス（`npm:` 指定）を使う場合は、その名前を明示的に許可する。lockfile-lint の `validate-package-names` と同じ考え方。
  2. 可能なら、CI で `npm ci` の後に `npm ls --all` が通ることも確かめる。

#### W-03 公開設定のラジオボタンは選んだ瞬間に保存される。キーボードの矢印キー1回で図書館が公開される

- 場所:
  - `apps/web/src/components/ui.tsx:150-158`（`ChoiceGroup` の `onChange`）
  - `apps/web/src/pages/settings/VisibilitySection.tsx:34-39`（`onChange` → 即 `PATCH /me`、`disabled={change.pending}`）
  - `apps/web/src/pages/ReadingDetail.tsx:291-298`（記録ごとの公開設定も同じ形）
- 問題: ラジオボタンのグループでは、矢印キーでフォーカスを移すと選択も移り、`change` が発火する（ブラウザの標準の挙動）。この実装では、それがそのまま保存の API 呼び出しになる。加えて、保存中は `<fieldset disabled>` で中の入力が無効になる。フォーカスしていた要素が無効になると、フォーカスがページから外れる（ブラウザに依存する）。
- 失敗のシナリオ: キーボードやスクリーンリーダーの利用者が Tab で「公開設定」に入る。いまの値「非公開にする」にフォーカスが当たる。選択肢を読もうとして ↓ を押すと、その時点で `profile_visibility: "public"` が保存され、図書館・埋め込み・公開 API が誰にでも見えるようになる。直後にフォーカスが失われるので、利用者はすぐに元へ戻す操作もしにくい。記録ごとの設定でも同じで、非公開にしていた1冊が公開される。プライバシーに直結する設定なので、誤操作で公開側に倒れるのは避けたい。
- 確認の度合い: コードを読んで確実（矢印キーで `change` が発火するのは標準の挙動）。フォーカスが外れる点はブラウザに依存し、実機では未確認。
- 推奨: 公開設定は「選ぶ」と「保存する」を分ける（保存ボタンを置く）。最低でも、非公開から公開へ変えるときだけは確認ダイアログを挟む。保存中に `fieldset` を無効にせず、`aria-busy` と二重送信の防止（`useAction` が既にしている）で足りるようにする。登録直後の WelcomeStep は保存ボタン方式で、問題ない。

#### W-04 ハッシュの付かない `/assets/embed.css` に、1年の `immutable` キャッシュが付く

- 場所:
  - `packages/shared/src/security-headers.ts:119`、`:183-188`（`/assets/*` すべてに `public, max-age=31536000, immutable`）
  - `apps/web/public/assets/embed.css`（Vite のハッシュが付かない `public/` に置いている）
  - 参照元: `apps/api/src/public/embed.tsx:29`（`href="/assets/embed.css"` で、版のクエリが無い）
- 問題: `/assets/*` の長期キャッシュは「ファイル名にハッシュが付く」ことが前提だが、`embed.css` は固定名になっている。
- 失敗のシナリオ: 公開後に `embed.css` のレイアウトを変える（`packages/shared/src/embed.ts` のコメントが求めるとおり、`EMBED_LAYOUT` と一緒に変える）。一度でも埋め込みを表示した閲覧者のブラウザは、最長1年、古い CSS を再検証せずに使う。新しい HTML と古い CSS が組み合わさり、設定画面が示す推奨の高さと実際の表示が合わなくなる。`immutable` が付いたものはサーバー側から取り消せないので、**最初のリリースの前に直さないと、後から直せない**。
- 確認の度合い: コードを読んで確実。
- 推奨: 次のどれか。
  - `embed.css` を Vite のエントリに入れてハッシュつきにし、Worker がマニフェストからファイル名を引く。
  - `/assets/embed.css?v=<ビルドのハッシュ>` で参照する。
  - `_headers` で `/assets/embed.css` だけ `Cache-Control: public, max-age=60` などに上書きする。`verify:build` に「`/assets/` のハッシュの無いファイルは長期キャッシュにしない」検査を足す。

### 軽微

#### W-05 E2E シナリオ9「同じユーザーネームで再登録できない」は、サーバーの拒否を確かめていない

- 場所: `e2e/tests/journey.spec.ts:486-497`、`apps/web/src/pages/Signup.tsx:188-194`
- 問題: 使用済みの名前では、クライアントの利用可否チェックが `usernameError` を出すので、`ready` が false になり、送信ボタンを押してもリクエストが送られない。テストはその後 `toHaveCount(0)`（今の時点で0なら即座に成功する）と、待たずに `countRows` で確かめている。サーバーが墓標の名前を受け付けてしまうように壊れても、このテストは成功する。
- 確認の度合い: コードを読んで確実。サーバー側は統合テスト SEC-11 が担保しているので、影響は小さい。
- 推奨: `page.request` で `register/options` を直接呼んで `409` か `422` を確かめる。または、利用可否チェックの応答を route で「使用可」に差し替えてから送信し、エラー表示を待つ。

#### W-06 SEC-E3（CSP 違反なし）の監視対象から漏れている画面がある

- 場所: `e2e/tests/support.ts:37-67`、`journey.spec.ts:344-353`、`journey.spec.ts:508-523`、`framing.spec.ts`、`app-shell.spec.ts:28-47`
- 問題: `watchProblems` を仕掛けているのは journey の2つのコンテキストと、テスト4の匿名コンテキストだけ。テスト5の匿名コンテキスト（非公開の公開ページ、404 の SPA）、最後の top-level テスト（WelcomeStep で公開 → AddBook）、未知のパス、`/recovery` 単独の画面は CSP 違反を集めていない。quality.md の「全画面」には届いていない。また、書影はスタブの URL（`cover.openbd.jp/9784062764131.jpg`）が実際には 404 なので、書影が表示される状態の CSP は E2E で一度も確かめていない（404 でも CSP の判定は先に行われるので、許可漏れは検出できる）。
- 確認の度合い: コードを読んで確実。
- 推奨: `test.beforeEach` やフィクスチャで、全コンテキストに `watchProblems` を自動で付け、`afterEach` で `expectClean()` を呼ぶ。スタブの書影には実在する openBD の URL か、Playwright の route で返す画像を使う。

#### W-07 E2E で動く Worker は本番のバンドルではない

- 場所: `scripts/e2e-server.ts:58-75`、`apps/api/wrangler.jsonc:6`、`:63`、`ci.yml:94-99`
- 問題: CI の `e2e` ジョブは build ジョブの成果物（`apps/api/dist` を含む）を取り込むが、`wrangler dev --env local` は `main: src/index.ts` を `__LIBX_STUBS__: true` で組み直して動かす。成果物のうち実際に使われるのは `apps/web/dist` だけになる。architecture.md 11.1 の「本番と同じビルド成果物を local の workerd で動かして検証」とは一致しない（スタブを入れる以上、ある程度は避けられない）。
- 確認の度合い: コードを読んで確実。
- 推奨: 設計書の記述を実態に合わせるか、最終 E2E レビューで `apps/api/dist/index.js` を `wrangler dev --no-bundle` で動かす手順を足す（外部サービスは本物か、手で用意した値で）。

#### W-08 遷移先の検証関数が、正規化していないパスをそのまま返す

- 場所: `packages/shared/src/redirect.ts:11-27`
- 問題: `/.//evil.example`、`/users/..%2F..%2Fme` が安全なパスとして通り、元の文字列のまま返る。`/.//evil.example` を `pushState` すると `location.pathname` は `//evil.example` になる。現状の使い方（`navigate` → `pushState`、同一オリジンに解決される）では外部への遷移は起きないことを確かめた。しかし、受け取った値を `new URL(..).pathname` で正規化してから `href` に使う実装が将来入ると、`//evil.example`（スキーム相対 URL）になる。
- 確認の度合い: `isSafeRedirectPath` を実行して確かめた（どちらも true）。外部へ遷移する経路は見つからなかった。
- 推奨: `url.pathname + url.search + url.hash` を返し、正規化後のパスが `//` で始まる場合は拒否する。`..` と `%2F`・`%5C` を含むものは拒否する（W-01 の誘導にも使えるため）。SEC-22 のテストにこれらのケースを足す。

#### W-09 結合文字を大量に重ねた表示名・題名（いわゆる Zalgo）が文字の規則を通る

- 場所: `packages/shared/src/text.ts:39-50`
- 問題: 長さは書記素単位で数えるので、「読」+ 結合文字 1,800個は1文字と数えられ、`checkDisplayName` を通る（実行して確認）。`overflow-wrap: anywhere` は縦方向のはみ出しを防がない。公開ページの見出し・埋め込み・OGP の題名で、上下の行やフッターのリンクに重なって表示を崩せる。
- 確認の度合い: 検証関数は実行して確認した。表示の崩れは疑い（描画は未確認）。
- 推奨: 1書記素あたりの結合文字（Mn/Me）の数に上限（例: 4）を置く。画面と埋め込みで、表示名と題名の要素に `overflow: hidden`（縦方向）を付ける。

#### W-10 復旧コードを表示している画面から、確認なしで離れられる

- 場所: `apps/web/src/pages/Signup.tsx:98-106`、`:155-157`、`apps/web/src/components/Layout.tsx:21-41`
- 問題: 登録の直後に `refresh()` するので、復旧コードの画面でもヘッダーに「本棚／本を追加／設定」が出る。押したり、ブラウザの「戻る」を使ったりすると、コードは破棄され、二度と表示されない。警告（`beforeunload` や確認ダイアログ）も無い。設定から再発行はできる（10分以内なら再認証も不要）が、利用者はそれを知らない。
- 補足（問題なしと確認した点）: コードは React の状態の中だけにあり、URL・`history.state`・ストレージ・ログには出ない。ダウンロード用の Blob URL は、画面を離れると `revokeObjectURL` される。「コピーする」は OS のクリップボード履歴やクラウド同期に残りうるので、注意書きに一言あってよい。
- 推奨: 「保管しました」にチェックが入るまでヘッダーのナビゲーションを隠すか、離れる前に確認する。

#### W-11 ログアウトの失敗が表示されない

- 場所: `apps/web/src/components/Layout.tsx:15-19`
- 問題: `logout.error` をどこにも描画していない。通信に失敗すると、ボタンを押しても何も起きないように見える（共用端末でログアウトしたつもりになる）。
- 推奨: エラーを表示する。または、失敗してもクライアントの状態を消したうえで、「サーバー側のログアウトに失敗した。設定の『ログイン中の端末』で確かめて」と案内する。

#### W-12 ISBN の無い検索結果を「選ぶ」だけで、手入力の本が作られる

- 場所: `apps/web/src/pages/AddBook.tsx:77-97`
- 問題: 選んだ時点で `POST /books` を呼ぶ。「別の本を選ぶ」で戻ったり、ページを離れたりしても、作った本は残る。使われない手入力の本が溜まり、1ユーザー3,000件の上限と、1日300回の変更回数を消費する。
- 推奨: 記録を登録するときにまとめて作るか（API の変更が要る）、選び直したときに作った本を削除する。

#### W-13 CI と Dependabot の、設計との小さな食い違い

- `ci.yml:9-12`: quality.md 5.2 の「npm audit（CI、週次スケジュール）」に当たる `schedule:` が無い。PR が無い週は監査が走らない。
- CodeQL（quality.md 5章、任意）が無い。
- `dependabot.yml`: `wrangler` を、ルートと `deploy/` で別々の PR として上げるので、2つの版がずれうる。`verify:build` か `check-lockfiles` に「両方の wrangler の版が一致すること」の検査を足すとよい。
- 推奨: `on.schedule`（週1回）で `security` ジョブを動かす。

#### W-14 デプロイ用ワークフロー（作業中の可能性あり）

- `deploy.yml:67-70`: `CLOUDFLARE_API_TOKEN` をジョブ全体の `env` に置いているので、`download-artifact`、`npm ci --ignore-scripts`（deploy/）、`node scripts/smoke.ts` の各ステップにも渡る。スモークテストに要るのは HTTP だけ。トークンは wrangler を呼ぶ4つのステップ（time-travel、migrations、deploy、rollback）の `env` にだけ渡すほうがよい。
- `deploy.yml:108`: `wrangler deploy dist/index.js --no-bundle` で、`wrangler deploy --dry-run --outdir dist` の出力を送る形。`dist` に `index.js` 以外のモジュール（チャンク・wasm）が出た場合の扱い、`assets.directory` と `define` の効き方を、実際のデプロイ前に確かめる必要がある（未確認）。
- 良い点: build と deploy が同じ実行の中にある。`workflow_run` を使わず、キャッシュも使っていない。`persist-credentials: false`。`${{ }}` を `run` に直接展開しているのは `github.run_id`（数値）だけで、注入の余地は無い。

#### W-15 lefthook の pre-commit は、ステージした内容ではなく作業ツリーを検査する

- 場所: `lefthook.yml:8`
- 問題: `{staged_files}` のパスに対して `biome check` を実行するので、部分的にステージした場合は、ステージしていない内容を見て判定する。CI の `biome ci` が最終的な防御になるので、影響は小さい。
- 推奨: lefthook の `stage_fixed` を使うか、`biome check --staged` に切り替える。

#### W-16 その他（表示・情報）

- `apps/web/src/lib/hooks.ts:99-103` と `ReadingDetail.tsx:36`: 非公開の記録の題名がタブの題名になり、ブラウザの履歴に残る。共用端末では、ログアウトした後も履歴から見える（一般的な挙動。プライバシーポリシーや注意書きで触れるかの判断だけ）。
- `packages/shared/src/cover.ts:7`: クライアントの書影の許可ホストがコードに固定で、サーバーは `vars` の `COVER_IMAGE_HOSTS`。片方だけ変えると、画面に書影が出なくなる（安全側に倒れる）。
- スクリーンショット `10-public-profile-mobile-dark.png`: 背表紙の著者名が文字の途中で切れている（「宮沢賢」「梶井基次」）。`clipText` の文字数と、背表紙の高さが合っていない。

---

## 確認して問題が無かった領域

| 領域 | 確かめたこと |
|---|---|
| XSS・DOM 注入 | `apps/web/src` を grep して、`dangerouslySetInnerHTML`・`innerHTML`・`insertAdjacentHTML`・`eval`・`new Function`・`style=`・`window.open`・`postMessage`・`localStorage`・`sessionStorage`・`document.cookie`・`location.href` への代入が無いことを確かめた。題名・著者・表示名・ユーザーネーム・パスキー名・UA の要約は、すべて JSX のテキストとして描画されている。`href` に入るのは固定の文字列、`/users/${me.username}`（サーバーで検証済み）、`buildShareIntent` の `https://x.com/intent/tweet?...`、Blob URL だけ。ビルド済みバンドル（`dist/assets/index-*.js`）に `new Function`・`eval(`・`__LIBX_SERVER_ONLY__` が無いこと、zod の `jitless` が効いていることも確かめた |
| 外部リンク | `target="_blank"` はすべて `rel="noopener noreferrer"` つき（規約・NDL・openBD・X・埋め込みのプレビュー）。書影の `<img>` は `referrerPolicy="no-referrer"`、`loading="lazy"`、`safeCoverUrl`（https・許可ホスト・ユーザー情報やポート無し）を通している |
| CSP | `security-headers.ts` の値が quality.md 7章と一致する。CSS に `url()`・`data:` が無く、`img-src` に `data:` が要らない。Turnstile は動的に追加する `<script src>` だけで、CSP の許可と一致する。`cover.openbd.jp` の書影は、リダイレクトせずに 200 の画像を返す（curl で確認）。`/assets/*` の `_headers` の生成結果を `dist/_headers` で確かめた |
| 自作ルーター | `navigate` は `pushState` だけで、外部オリジンへは遷移しない（`pushState` は別オリジンの URL を拒否する）。`Link` の `to` はコードに書いた値かサーバーで検証済みの値だけ。`?next=` は `safeRedirectPath` を通している（例外は W-08）。ハッシュ（`/settings#passkeys`）は ID の許可リストと照合してから `scrollIntoView` している |
| 認証 UI | 再認証は `403 reauth_required` のときだけダイアログを出し、取り消しは `ReauthCancelledError` で区別している。401 `unauthenticated` を受けると、どの API でもセッションの状態を消してログイン画面へ戻す（復旧セッションの15分切れも同じ経路）。ログアウト・アカウント削除の後、前のユーザーのデータはモジュールのレベルでは保持されていない（`useLoad` の状態はコンポーネントと一緒に破棄される）。ログイン・復旧の失敗は「認証に失敗しました」の1種類の文言で、存在の有無を区別しない。公開ページは、非公開と不存在（`not_found`・`validation_failed`）を同じ文言にしている |
| 共有ボタン | `buildShareIntent` は、記録が非公開なら null、プロフィールが非公開なら URL なしにする。本文には題名と固定の文言だけが入る（表示名・ユーザーネーム・日付・他の本は入らない）。ReadingDetail は記録の可視性に PATCH の応答の値を使っている |
| 埋め込みコード | `buildEmbedCode` に入るのは、`encodeURIComponent` したユーザーネームと、クランプした数値と列挙値だけ。表示名などの自由な文字列は入らない。`&` は `&amp;` にしている |
| 二重送信 | `useAction` が実行中の再実行を止めている。登録・記録の追加・削除・再発行・ログアウトはすべてこれを通っている |
| E2E のテスト用の仕掛け | `e2e/tests/db.ts` が書き換えるのは `sessions.authenticated_at`（TEXT 型で、アプリと同じ ISO 形式）と行数の読み取りだけ。`apps/web/src`・`apps/api/src` に、E2E やテスト用の分岐が無いことを grep で確かめた（`test/harness.tsx` はテストからだけ import されている） |
| SEC-E1・SEC-E2 | ヘッダの期待値を `securityHeadersFor` から作っていて、定義とずれない。SEC-E2 は `requestfailed` の `ERR_BLOCKED_BY_RESPONSE` がちょうど2件であることを確かめていて、空振りしない（`page.goto` は子フレームの読み込みを待つ） |
| CI の権限と固定 | 既定の権限は `contents: read`。`pull_request_target`・`workflow_run`・`actions/cache`・`setup-node` のキャッシュを使っていない。`persist-credentials: false`。Action の4つの SHA が tag（checkout v7.0.1、setup-node v7.1.0、upload-artifact v7.0.2、download-artifact v8.0.2）と一致することを `git ls-remote` で確かめた。`run` への `${{ }}` の展開は無い（`MIGRATIONS_BASE_REF` は `env` 経由）。gitleaks のバイナリは sha256 で照合している。インストールはすべて `npm ci --ignore-scripts` |
| 公開されるファイル | `git ls-files --others --exclude-standard`（154件）を `/Users/`・個人名・メールアドレス・鍵の形で grep して、該当が無いことを確かめた。`.dev.vars.example` は local 用のダミーと、Turnstile の公式テスト用シークレットだけ。`e2e/.state`（ローカル D1）・`screenshots/`・`dist/`・`.wrangler/`・`apps/web/public/_headers` は ignore されている。`og/default.png` にテキストや EXIF のチャンクが無い |
| 単体テスト | `npx vitest run --project web --project shared`（316件すべて成功） |

**未確認の領域:** E2E とブラウザでの実際の描画（W-01、W-03、W-09 の実機での再現）。Turnstile の本番のサイトキーでの CSP。`deploy.yml` の実際のデプロイ。`npm audit` の現在の結果。`scripts/verify-build.ts` の後半（規約ページの検査。M8 で作業中）。`apps/api` のサーバー側の検証（対象外）。

---

## SECURITY.md に追記すべき実装固有の所見（E2E レビューで実機確認する項目）

1. **CSPT（W-01）:** ログイン中のブラウザで `/users/..%2F..%2Fme`、`/users/%2e%2e%2F%2e%2e%2Fme`、`/readings/..%2F..%2Fme`、`/login?next=/users/..%2F..%2Fme` を開く。ネットワークタブで `/api/v1/me*` が呼ばれず、画面が「表示できません」／「見つかりません」になり、白い画面にならないことを確かめる。T-xx として「クライアントがパスの引数をエンコードせずに API の URL を組み立てる（CSPT）」を脅威に加え、「URL 由来の値を API のパスに入れる前に、エンコードと形式の検証をする」を不変条件（4章）に加える。
2. **ロックファイル（W-02、T-74 / V-84 の強化）:** V-84 の確認内容に「`resolved` の tarball のパッケージ名と版が、エントリの名前・`version` と一致する」を加え、名前を取り違えたロックファイルで `check:lockfiles` が失敗することを確かめる。
3. **公開設定の誤操作（W-03）:** キーボードだけで設定画面の「公開設定」に入り、矢印キーで選択肢を移しても、保存の操作をするまで公開 API の応答が 404 のままであることを確かめる。保存中にフォーカスが失われないことも見る。
4. **`/assets/embed.css` のキャッシュ（W-04）:** 本番の応答ヘッダで、ハッシュの無いファイルに `immutable` が付いていないこと（または版つきの URL で参照されていること）を確かめる。
5. **表示崩れ（W-09）:** 結合文字を大量に含む表示名・手入力の題名で、公開ページ・埋め込み・OGP カードの表示が、隣の要素や libx のリンクに重ならないことを確かめる。
6. **復旧コードの画面（W-10）:** 登録直後にコードを表示している間、ヘッダーのリンクや「戻る」で離れたときに警告が出ること。コードが URL・`history.state`・Web Storage・コンソールに出ないこと（DevTools の Application タブで確かめる）。
7. **デプロイ（W-14）:** 初回デプロイで、`--no-bundle` で送ったバンドルが静的アセット・`define`・D1 のバインディングを正しく持つことを、スモークテストと `wrangler deployments` で確かめる。`CLOUDFLARE_API_TOKEN` が、スモークテストのステップの環境に無いことをログで確かめる。
8. **CSP（SEC-E3 の補い、W-06）:** 本番のサイトキーで登録画面を開き、Turnstile の実際のウィジェットで CSP 違反が出ないこと。書影が実際に表示される本で `img-src` の違反が出ないこと。

---

## UI 作り直しの再レビュー（2026-12-02）

- 対象: 作業ツリーの未コミットの差分（`git diff HEAD` と未追跡ファイル。HEAD は `bae476a`）。apps/web 全般、`apps/api/src/public/embed.tsx`、`apps/web/public/assets/embed.css`、`packages/shared/src/{spine,isbn-ranges,embed}.ts`、テスト、e2e
- 方法: 差分と変更後のファイルを読んだ。次の2つを実行した。
  - `npx vitest run --project web --project shared`（18ファイル、499件すべて成功）
  - `apps/api` で `npx vitest run test/public.test.ts -t "エスケープ|陽性対照|SEC-12"`（workerd 内で 18件成功）
- 実行していないもの: E2E と `wrangler dev`（指示どおり）。全体の `test:workers`
- コードは変更していない

### 総評

設計上の後退は見つからなかった。

- 確認なしで不可逆な操作（アカウント削除、記録の削除、復旧コードの再発行）を実行する経路は無い。いずれも API の呼び出しは確認ダイアログの中にしか無い。
- 公開設定（図書館・1冊ごと）は「選ぶ」と「保存する」が分かれたままで、W-03 の対応は維持されている。
- W-01（URL 由来の値の形を確かめる）、W-04（`embed.css?v=`。版の値 `7cd9e408b301` が現在の `embed.css` の SHA-256 の先頭12桁と一致することを確かめた）、W-12（手入力の本は記録の登録時に作る）、W-16（非公開の記録の題名をタブに出さない）は、作り直し後も維持されている。

一方で、告知を「操作の直前」に移したことで、スクリーンリーダーの利用者には告知が読み上げられないまま操作できる形になった（W-17、中）。ほかに軽微が5件ある。SEC-12 の検査の書き換えは、弱くなっていないと判断した。

### 指摘

#### W-17（中）操作の直前に出す告知が、支援技術に伝わらない

- 場所:
  - `apps/web/src/pages/settings/VisibilitySection.tsx:98-125`（「公開する」を選ぶと出る「次の内容が誰にでも見えるようになります」と 60秒の告知）
  - `apps/web/src/pages/ReadingDetail.tsx:333-356`（1冊ごとの公開設定の告知）
  - `apps/web/src/components/Dialog.tsx`（`aria-labelledby` だけで `aria-describedby` が無い。今回の差分の対象外のファイル）
  - それを使う確認ダイアログ: `AccountSections.tsx:114-150`、`ReadingDetail.tsx:383-402`、`RecoveryCodesSection.tsx:64-80`
- 問題:
  - 公開設定の告知は、ラジオボタンを選んだときに `role` も `aria-live` も無い要素として現れ、「公開設定を保存する」ボタンとも `aria-describedby` で結ばれていない。スクリーンリーダーの利用者が「公開する」を選んで Tab で保存ボタンへ進むと、告知はフォーカスの通り道に無いので読み上げられない。
  - 確認ダイアログは `showModal()` で開くと、最初にフォーカスできる要素にフォーカスが移る。
    - アカウント削除では確認入力欄に移るので、読み上げられるのは「アカウントを削除しますか」と入力欄のラベルだけで、その上の「ユーザーネームは誰も二度と使えない」「X の投稿は消せない」は読み上げられない。
    - 記録の削除と復旧コードの再発行では「やめる」に移るので、「元に戻せません」「いまのコードはすべて使えなくなります」が読み上げられない。
  - 以前はこれらの告知が画面の流れの中に常に出ていて、読み上げで順に読めた。今回の作り直しは「告知は操作の直前に出す」という方針だが、支援技術の利用者にはその「直前の告知」が届かない。
- 到達できない、という意味ではない。仮想カーソルで読めば読める。しかし、Tab だけで操作すると、告知を一度も聞かずに公開・削除・再発行ができる。
- 確認の度合い: コードを読んで確実。実際のスクリーンリーダー（VoiceOver・NVDA）での挙動は未確認。
- 推奨:
  1. `Dialog` に `description` を渡せるようにし、告知の部分に `id` を付けて `aria-describedby` で結ぶ。多くのスクリーンリーダーは、ダイアログが開いたときに説明も読み上げる。
  2. 公開設定の告知は、保存ボタンの `aria-describedby` に告知の `id` を入れる（選んだときに `role="status"` で短く知らせてもよい）。
  3. E2E に、ダイアログの accessible description（`toHaveAccessibleDescription`）に「元に戻せません」などが含まれることを確かめる検査を足す。

#### W-18（軽微）本棚から「公開中／非公開」の表示と「パスキーが1つだけ」の案内が消えた

- 場所: `apps/web/src/pages/Library.tsx:143-158`（HEAD では、見出しの下に「公開中」／鍵アイコンつきの「非公開」の札があり、`passkey_count < 2` のときに案内が出ていた）
- 問題: 図書館が公開中かどうかは、いまは「公開ページ」のリンクがあるかどうかでしか分からない。公開にしたことを忘れている利用者が、本棚を見ても気づきにくい。パスキーが1つだけという案内は、設定の「ログインと安全」を開いたときだけになった。登録直後の WelcomeStep の案内は残っているが、その後は設定を開かない限り目に入らない（architecture.md 7.4 の「2つ目の追加を案内する」は登録直後の1回で満たしてはいる）。
- 推奨: 本棚の見出しの近くに「公開中」の短い表示を戻す（非公開のときは何も出さないのでもよい）。パスキーの案内は、本棚の目立たない1行か、設定の入口に残す。

#### W-19（軽微）パスキーの削除に確認が無く、危険な操作の見た目でもなくなった

- 場所: `apps/web/src/pages/settings/PasskeysSection.tsx:74-82`（差分で `variant="danger"` が外れた）
- 問題: 認証から10分以内なら（ログインやパスキーの追加の直後など）、再認証のダイアログも出ず、「削除」を1回押すだけで削除される。以前から確認は無かったが、今回の差分で「名前を変える」と同じ見た目になったので、押し間違えやすくなった。最後の1つは削除できないので、アカウントを失うことは無い。それでも、別の端末のパスキーを誤って消すと、その端末では次からログインできない。
- 推奨: 記録の削除と同じ確認ダイアログ（「この端末ではログインできなくなります」）を挟む。少なくとも、危険な操作の見た目は戻す。

#### W-20（軽微）ISBN の無い検索結果を選んだとき、題名と著者を検証しておらず、保存されない出版社名も表示する

- 場所: `apps/web/src/pages/AddBook.tsx` の `pick`（`kind: "draft"` を作る箇所）と `AddBook` の `register`
- 問題:
  - 外部（NDL）の候補の題名・著者は、書記素単位で切り詰めるだけで、`checkBookTitle` / `checkBookAuthor` を通していない。サーバーが拒否する文字（制御文字など）を含む候補を選ぶと、日付と公開設定を入れて登録を押した時点で、初めて汎用の検証エラーになる。「選び直す」しか手が無く、どの文字が悪いかも分からない。
  - 選んだ本の要約には `publisher` と `published_on` を出しているが、`POST /books` には題名と著者しか送らないので、登録後の画面では消える。
  - 画面に出す失敗の文言は `errorMessage`（エラーコードに対応する固定の文言）と、画面側で用意した文言だけ。外部サービスのエラー文言をそのまま出す箇所は無い。
- 推奨: 選んだ時点で検証する。通らなければ、手入力の画面に題名と著者を入れた状態で切り替える。保存しない項目は要約に出さないか、API で受け付ける。

#### W-21（軽微）案内文が、設定の分割に追いついていない

- 場所: `apps/web/src/pages/Signup.tsx`（WelcomeStep の「設定の『パスキー』から追加できます」と、`/settings` への「設定を開く」）
- 問題: パスキーは「ログインと安全」（`/settings/security`）に移ったが、リンクは `/settings`（→ `/settings/profile`）を開く。
- 推奨: 文言を「設定の『ログインと安全』」にし、リンク先を `/settings/security` にする。

### 重点項目ごとの確認結果

| 重点 | 確認したこと | 結果 |
|---|---|---|
| 1. 告知の移動 | **図書館の公開設定:** 「変更」→ 選ぶ →「保存する」の3段で、選んだ時点で、公開なら「何が見えるようになるか」と 60秒の告知、非公開なら「表示できません」と 60秒の告知を出す。矢印キーで選択が動いても保存されない。保存中も `fieldset` を無効にしない（`aria-disabled` のボタン）。<br>**1冊ごとの公開設定:** 同じ形で「編集」（`<details>`）の中にある。図書館が非公開のときは「保存しても他の人には見えない」と出す。<br>**記録の削除:** 確認ダイアログの中でだけ API を呼び、公開中の本なら 60秒の告知も出す。<br>**アカウント削除:** ダイアログの中にある、ユーザーネームを入力しないと押せない送信ボタンでだけ API を呼ぶ。Enter での送信も `matches` で止まる。<br>**復旧コードの再発行:** ダイアログの「再発行する」からだけ API を呼ぶ。<br>**埋め込み:** 「コードを作る」で開く欄の先頭に「非公開のあいだは表示できません」を出し、コードより先に読める。<br>**パスキーが1つだけ:** 設定の「ログインと安全」に出る（本棚からは消えた。W-18） | 確認なしの経路、ダイアログを経ずに API を呼ぶ経路は無い。支援技術への伝わり方は W-17 |
| 1. W-01〜W-16 の後退 | 一覧を下にまとめた | 後退なし |
| 2. SEC-12 の書き換え | 下に詳しく書いた | 弱くなっていない |
| 2. ほかの必須セキュリティテスト | `git diff HEAD` で `SEC-` を含む行の追加・削除が0件。`apps/api/test` で変わったのは `public.test.ts` だけ。e2e は、セレクタと画面の構成の変更に合わせた書き換えだけ。framing の「イベント属性なし」は、文字列の検索から、埋め込みのフレームの DOM で属性名を数える形に替わった（`script`・`on*`・`[style]` が0件）。60秒の告知の検査は「選ぶ前は出ず、選ぶと出る」に強まった。アカウント削除の告知の検査は、ダイアログの中で確かめる形に移った | 緩められていない |
| 3. spine.ts / isbn-ranges.ts | 下に詳しく書いた | 注入の余地なし |
| 3. 検索の失敗の表示 | `LookupFailure` は、レート制限・上流の障害・通信失敗を、画面で用意した文言で出し、それ以外は `errorMessage`（コードに対応する固定の文言）を出す。外部の応答の文字列は出さない | 問題なし |
| 3. 「この題名で手入力する」 | 引き継ぐのは利用者自身が入れた検索語（`last.q` / `shown.query`）。ISBN の画面からは空文字。手入力の画面で `checkBookTitle` を通し、エラーはその場で出る | 問題なし（外部の候補を下書きにする経路は W-20） |
| 4. `hidden` と CSS | `hidden` 属性を使っているのは、`VisibilitySection` と `ProfileSection` の「変更」ボタンだけで、`.button[hidden] { display: none }`（`components.css:81`）が `.button` の `display: inline-flex` に勝つ。ボタンに `display` を指定するほかの規則は無い。閉じた `<dialog>` は中身を描画しない（`open` が false なら null）。`.dialog` に `display` の指定は無い。`<details>` の中身は、子要素の `display: grid` に関係なく閉じている間は描画されない（E2E でも「編集」を開く前は見えない前提で書かれている） | 問題なし |
| 4. 設定の分割と認可 | `/settings/:area` の `area` は、`SETTINGS_AREAS` の許可リストと照合するだけで、API のパスにも DOM にも入らない。4画面とも `RequireAuth` の内側で、復旧セッションは `/recovery/passkey` へ戻される。パスキーの追加は `withReauth` で包まれたまま、削除と復旧コードの再発行・アカウント削除も `withReauth` のまま。復旧後の案内は `/settings/security`（復旧コードの欄がある画面）へ移る。`Redirect` は `location.state` を引き継ぐので、案内は消えない | 問題なし |

### SEC-12 の検査の書き換え（`apps/api/test/public.test.ts`）について

結論として、検査は弱くなっていない。むしろ広くなった。

- **陽性対照がある。** 属性から抜け出した HTML（`title="x" onmouseover="alert(1)"` と `<script>`）では、`parseHtml` が `onmouseover` と `script` を返す。正しくエスケープされた HTML では `["class","title"]` だけを返す。どちらも検査している。検査が空振りしていないことを、同じ関数で確かめている。
- **生の文字列での検査も残っている。** `<script`・`<svg`・`<b>`・`javascript:`・`\sstyle\s*=` は、生の文字列の正規表現のまま残っている。どの payload でも、属性のエスケープが壊れれば、生の `<script` か、パースした結果の `on*` 属性のどちらかに現れる。
- **引用符で抜け出していないことを2つの面から確かめている。** 背の `title` 属性については、`<li class="embed-item" title="[^"]*">` の一致を見ている。また、payload をエスケープした文字列（`&quot;`・`&#39;` を含む）がそのまま出力に含まれることも見ている。
- **新しく増えた検査:** 全要素の属性名（`style`・`srcdoc` を含む）、`img` の数、`href`/`src` の行き先（`http(s)://` か `/` で始まる）。
- **パーサの差について:** HTMLRewriter（lol-html）は HTML 仕様の字句解析に従うので、ブラウザと解釈がずれる心配は小さい。
- **出力側のエスケープ:** `embed.tsx` は `hono/jsx` の属性として `title={...}` を渡していて、`"` `'` `&` `<` `>` は文字参照になる（上の「エスケープされた形が含まれる」検査が通っていることで確認した）。
- 任意の提案: 背の `<li title=...>` の数が、出力した記録の数と一致することも確かめると、抜け出しで要素が増えた場合をさらに直接に捉えられる。

### spine.ts / isbn-ranges.ts について

- `isbnPublisherKey` は、まず `ISBN13_PATTERN`（`/^97[89][0-9]{10}$/`）で形を確かめる。そのため、範囲表を引くキーは数字と `-` だけになり、`__proto__` などのプロトタイプのキーにはならない。
- `spineTone` は 0〜5 の整数か null を返す。クラス名には `tone-${数値}` としてしか入らない。`BookSpine` の `tone` 引数は、Landing の固定値だけが使う。
- 題名と著者は `spineText` で畳んで切り詰めた文字列として、React または `hono/jsx` のテキストとしてだけ出力している。
- `style=`、`.style`、`setProperty`、CSS の `attr()` と `url()` は、web・embed のどちらにも無い（grep で確認）。CSP の `style-src 'self'` に反するインラインスタイルは無い。
- `tone-0`〜`tone-5` が `books.css` と `embed.css` の両方にあり、`SPINE_TONE_COUNT = 6` と一致する。

### 前回の指摘の、作り直し後の状態

| ID | 状態 |
|---|---|
| W-01 | 維持。`PublicProfile` は `checkUsername`、`ReadingDetail` は `idSchema` で確かめてから API を呼ぶ |
| W-03 | 維持。図書館・1冊ごとの公開設定とも「保存する」で確定する。保存ボタンは `inactive`（`aria-disabled`）で、フォーカスを失わない |
| W-04 | 維持。`EMBED_CSS_VERSION` が新しい `embed.css` のハッシュに更新されている |
| W-09 | 維持（`text.ts` に結合文字の数の上限がある。今回の差分の対象外）。背は `overflow: hidden` で切る |
| W-10 | 維持（`useConfirmLeave` が Layout のログアウトに残っている） |
| W-11 | 維持（ログアウトの失敗は `onLogoutError` で表示する） |
| W-12 | 維持。手入力の本は、記録を登録するときに作る。失敗してやり直すときに、同じ本を作り直さない |
| W-16 | 維持。非公開の記録はタブの題名を「記録」にする |
| そのほか（W-02、W-05〜W-08、W-13〜W-15） | 今回の差分の対象外のファイルなので、変化なし |

### SECURITY.md への追記候補（E2E レビューで実機確認）

1. **W-17:** VoiceOver（macOS / iOS）と NVDA で、次の4つの操作を Tab だけで行い、告知が読み上げられることを確かめる: 図書館を公開に変えて保存する、記録を削除する、復旧コードを再発行する、アカウントを削除する。
2. **公開設定の段階:** キーボードだけで「変更」→ 矢印キー → Esc（または「やめる」）と操作したとき、公開 API の応答が変わらないこと。「変更」のボタンにフォーカスが戻ること。
3. **埋め込みの背の `title`:** 題名に引用符・`<`・`&` を含む本を、実際のブラウザの iframe で表示し、ツールチップに元の文字列が出て、要素が増えていないこと。
