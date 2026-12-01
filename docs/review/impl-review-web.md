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
