# 実装レビュー（バックエンド）

- 対象: `apps/api/**`（src、migrations、test、wrangler.jsonc）、`packages/shared/**`、`scripts/**`
- 照合した設計: `docs/design/` の architecture.md、api.md、quality.md、implementation-plan.md（いずれも第2版）、verified-facts.md、`/SECURITY.md`（v0.2）
- レビュー日: 2026-11-30
- 方法: コードを読み、怪しい点は workerd 上で確かめた。既存の統合テスト（`npm run test:workers`）は 22 ファイル 571 件すべて合格。加えて、スクラッチパッドに検証用のテスト（既存の `apps/api/test/helpers` を使い、Worker の fetch ハンドラを HTTP レベルで呼ぶもの）を書いて実行した。local 環境用のバンドル（`wrangler deploy --dry-run --env local`）もスクラッチパッドに出力して調べた。プロジェクト内のファイルは変更していない
- 確認の度合いの表記: **再現** = 実行して再現した / **確実** = コードを読んで確実 / **疑い** = 未確認の懸念

## 総評: 修正後に可

認証・認可・公開範囲の中核は堅い。WebAuthn の検証パラメータ、フロー Cookie の署名・種別・期限、`consumed_challenges` を同じ batch に入れる方式、セッションの保存形式と失効、復旧セッションの許可リストと15分固定、`/me/*` の所有者条件、V9（他人の手入力本）、公開系の WHERE 句による可視性判定と非公開・不存在の同一応答、のいずれにも穴は見つからなかった。必須セキュリティテストも、名前だけではなく中身のある検査になっている。

ただし次の2件（中）は、設計が置いた対策が実装の上では効いていない状態なので、一般公開（告知）の前に直すことを勧める。

1. 表示名の禁止語（「libx」「運営」「公式」など）は、見えない文字を1つ挟むだけで通る（I-01）。
2. IP 単位の制限とカウンタのキーが IPv6 アドレス全体なので、/64 の中でアドレスを替えれば上限が効かない（I-02）。

あわせて、スタブ除去の検査のうち「目印文字列の grep」は検査として機能していない（I-03）。CI の `verify:build` はソースマップの検査で実際には検出できるが、SECURITY.md V-70 の P 段階の手順（デプロイしたバンドルを grep）は、スタブが混入していても OK と判定してしまう。

重大（リリースを止めるべきもの）は無い。

---

## 指摘一覧

| ID | 重要度 | 概要 | 確認 |
|---|---|---|---|
| I-01 | 中 | 表示名の禁止語を、見えない文字（ZWJ、U+034F、異体字セレクタ）で回避できる | 再現 |
| I-02 | 中 | IP 単位の制限のキーが IPv6 のアドレス全体。/64 内で替えれば制限が効かない | 再現 |
| I-03 | 中 | `verify:build` と V-70 の「スタブの目印文字列」検査が、スタブ入りのバンドルでも 0 件になる | 再現 |
| I-04 | 中（設計） | 通常セッションだけで、再認証なしにパスキーを追加できる（持続的な乗っ取りへの昇格） | 確実 |
| I-05 | 軽微 | 見た目が空の表示名、結合文字の大量付加、私用領域・非文字が通る | 再現 |
| I-06 | 軽微 | 入力検証・レート制限・セッション検査で verify が弾かれた場合、フロー Cookie が消されない | 再現 |
| I-07 | 軽微 | 規則上は正しい表示名（50書記素だが UTF-16 で 512 超）で、登録が必ず 401 になる | 再現 |
| I-08 | 軽微 | 登録で既存の credential ID と衝突すると 500 | 再現 |
| I-09 | 軽微 | 公開 API の `next_cursor` に内部の記録 ID（UUIDv7 = 作成時刻つき）が入っている（V4 と不一致） | 再現 |
| I-10 | 軽微 | 書誌検索・ISBN 取得は GET なのに D1 に書く。サイト外からの遷移で利用者の日次枠を消費させられる | 確実 |
| I-11 | 軽微 | 開始日・読了日の範囲に制限が無い（`0001-01-01`、`9999-12-31` が通る） | 再現 |
| I-12 | 軽微 | WebAuthn 検証失敗のログに、ライブラリの例外メッセージ（期待したチャレンジ、攻撃者が送ったオリジン）がそのまま出る | 確実 |
| I-13 | 軽微 | production で `TURNSTILE_EXPECTED_ACTION` が空でも実行時に検出しない | 確実 |
| I-14 | 軽微 | `PATCH /me`、パスキー名の変更、セッション失効などにレート制限が無い | 確実 |
| I-15 | 軽微 | 署名カウンタの更新が条件なしの上書き（同時ログインで値が戻りうる） | 確実 |
| I-16 | 軽微 | `/users/{name}/`（末尾スラッシュ）が JSON の 404 になる。SPA 側は末尾スラッシュを無視する前提 | 再現 |

---

## 中

### I-01 表示名の禁止語を、見えない文字で回避できる

- 場所: `packages/shared/src/text.ts:17`、`:35-37`（`hasForbiddenCharacter`）、`:62-75`（`checkDisplayName`）
- 問題: 禁止語の判定は「NFKC + 小文字化したうえでの部分一致」。一方、文字の規則で拒否するのは一般カテゴリ Cc・Cf・Zl・Zp・Cs だけで、ZWJ（U+200D）は絵文字のために明示的に許可している。そのため、表示上は見えない文字を禁止語の途中に挟むと部分一致しなくなる。
  - U+200D（ZWJ。Cf だが例外として許可）
  - U+034F COMBINING GRAPHEME JOINER（Mn。拒否対象外）
  - U+FE0E/U+FE0F などの異体字セレクタ（Mn。拒否対象外）
  - NFKC はこれらを取り除かない
- シナリオ: 攻撃者が `PATCH /api/v1/me` に `{"display_name":"lib‍x 運‍営"}` を送る。200 で保存され、公開プロフィール、OGP（X のカード）、埋め込みに「libx 運営」と見える名前で表示される。T-36（なりすまし）の対策と V-47 の検査が想定どおりに働かない。V-47 の手順（「libx 運営」をそのまま入れて拒否を確かめる）では、この回避は見つからない。
- 確認: **再現**。検証用テストで `lib‍x 運‍営`、`l͏ibx 公͏式`、`a︎dmin` の3つとも `PATCH /me` が 200 で保存された。
- 推奨: 禁止語の比較用に「既定で無視される文字（Default_Ignorable_Code_Point。ZWJ、CGJ、異体字セレクタ、U+3164 などを含む）と結合文字（Mn/Me）を除いてから NFKC + 小文字化する」畳み込みを使う（保存する値は変えない）。あわせて、ZWJ は「絵文字（`\p{Extended_Pictographic}`）の間にある場合だけ」許可するように絞る。I-05 と同じ修正でまとめて直せる。回帰テストを SEC-20 に追加する。

### I-02 IP 単位の制限のキーが IPv6 のアドレス全体

- 場所: `apps/api/src/lib/client.ts:8-11`（`clientIp`）、`apps/api/src/middleware/rate-limit.ts:30-36`、`apps/api/src/routes/auth.ts:210`（登録数の日替わり HMAC）
- 問題: キーは `CF-Connecting-IP` の文字列そのもの。IPv6 では利用者1人（1回線）に通常 /64 以上が割り当てられ、その中のアドレスは自由に選べる。
- シナリオ:
  - 登録の成立 5件/日/IP（T-40 の主な量的対策）: /64 の中でアドレスを替えるだけで上限が無くなる。Turnstile は1件ごとに要るが、AR-14 のとおり有料の解決サービスで安く突破できるので、ユーザーネームの大量占拠の歯止めは実質 Turnstile だけになる。
  - 公開系 120回/分、ログイン 20回/分、復旧コード 10回/分、重複チェック 30回/分: 同様に回避できる。復旧コードは 128bit なので総当たりは成立しないが、T-53（費用）と T-50 の抑止は弱まる。
- 確認: **再現**。`GET /auth/username-available`（上限 30回/分）に、同じ /64 の中で末尾だけ違う 70 アドレスから1回ずつ送ると 429 は 0 回。同じアドレスから 70 回送ると 40 回が 429。
- 推奨: キーを作る関数を1つにし、IPv6 は /64（さらに強めるなら /56）に丸めてから使う。`rateLimitByIp` と登録数の HMAC の両方に適用する。IPv4 はそのまま。テストを SEC-17 に追加する（同じ /64 の別アドレスで 429 になること）。

### I-03 スタブの目印文字列の検査が機能していない

- 場所: `scripts/verify-build.ts:86-93`、`apps/api/src/external/stubs/index.ts:14`、`apps/api/src/external/stubs/turnstile.ts:5`、SECURITY.md V-70
- 問題: 目印 `__LIBX_STUB_MARKER__` は、(1) どこからも使われない `export const STUB_MARKER` と、(2) JSDoc コメント、の2か所にしか無い。esbuild はバンドル時に、使われない定数を除去し、通常のコメントも落とす。そのため、**スタブが丸ごとバンドルに入っていても、目印は1つも残らない。**
- シナリオ: `define.__LIBX_STUBS__` の誤設定や `--env local` のビルドを本番に出した場合でも、「目印文字列が無い」検査は合格する。CI の `verify:build` には別にソースマップの `sources` を見る検査（`verify-build.ts:95-114`）があり、こちらは検出できる。しかし SECURITY.md V-70 の P 段階の手順は「デプロイしたバンドルを grep する」なので、E2E レビューはスタブ入りの本番を OK と判定しうる。
- 確認: **再現**。`wrangler deploy --dry-run --env local` でスクラッチパッドに出力したバンドルは、`createStubTurnstileClient` を含む（`stub:` の文字列が 10 か所）が、`__LIBX_STUB_MARKER__` は 0 件。同じバンドルのソースマップには `external/stubs/*.ts` の5ファイルが載っており、ソースマップの検査は機能する。
- 推奨: 目印を実行時に使われる値にする（`__LIBX_SERVER_ONLY__` と同じく `globalThis` へ代入する、またはスタブの戻り値に入れる）。あるいは、検査する文字列を、スタブの実装に必ず残る文字列（`"stub:"` など）に替える。SECURITY.md V-70 の手順も合わせて直す。検査の陽性対照（local ビルドで検査が失敗すること）を `scripts/security-tests.test.ts` か CI に入れる。

### I-04 （設計）通常セッションだけで、再認証なしにパスキーを追加できる

- 場所: `apps/api/src/routes/me.ts:152-254`（`POST /me/passkeys/options`、`/verify` に `requireRecentAuth` が無い）。api.md 5.2 の表どおりの実装で、**設計との不一致ではない**。設計レビューの脅威表に無い経路なので、ここに挙げる
- 問題: 通常セッションは最終利用から30日スライドで有効。そのセッションを使える者は、再認証なしで自分のパスキーを追加できる。追加したパスキーで再認証すれば、10分以内に既存のパスキーの削除、復旧コードの再発行、アカウント削除まで進める。
- シナリオ: 共用端末や家族の端末でログインしたままのブラウザを第三者が操作し、自分の認証器でパスキーを追加して立ち去る。以後、本人が「他の全端末のログアウト」をしても、第三者は追加したパスキーでいつでもログインできる。さらに第三者は、追加したパスキーで再認証し、本人のパスキーを削除して締め出せる。T-17 は復旧セッションについて同じ問題を「15分固定」で抑えたが、30日有効な通常セッションには同等の歯止めが無い。T-22/AR-15（他の全端末のログアウト）は「本人はパスキーで再ログインできる」ことを受容の根拠にしているが、この経路ではその前提が崩れる。
- 確認: **確実**（コードと api.md 5.2）。
- 推奨: 通常セッションからのパスキー追加を「要(再)」にする。復旧セッションからの追加は発行から15分以内なので、現状のままでよい（復旧セッションの `authenticated_at` は発行時刻）。採らない場合は、受容リスクとして SECURITY.md 6.1 に明記し、パスキー追加の通知（設定画面での表示など）を検討する。

---

## 軽微

### I-05 見た目が空の表示名、結合文字の大量付加、私用領域・非文字が通る

- 場所: `packages/shared/src/text.ts:17`、`:39-50`
- 問題: 拒否するのは Cc/Cf/Zl/Zp/Cs だけ。見えない Lo/So の文字（U+3164 HANGUL FILLER、U+2800 BRAILLE PATTERN BLANK）、結合文字（Mn）の大量付加、私用領域（Co）、非文字（U+FFFE）は通る。長さは書記素単位なので、1書記素に結合文字を数百個付けても「1文字」と数えられる（上限は生の長さ 2000 だけ）。
- シナリオ: 表示名を「見えない1文字」にして、公開プロフィールや埋め込みで名前が空に見える状態を作る。結合文字を数百個重ねた名前で、埋め込み先や X のカードの表示を崩す。
- 確認: **再現**。`ㅤ`、`⠀`、`a` + U+0301 × 400、``、`￾` がすべて `PATCH /me` で 200。
- 推奨: 表示名・ラベル・題名・著者で、Default_Ignorable_Code_Point（ZWJ の絵文字内の用法を除く）、Co、Cn（非文字を含む）を拒否する。1書記素あたりの結合文字の数に上限（例: 4）を設ける。空判定は、見えない文字を除いたうえで行う。

### I-06 verify が手前で弾かれると、フロー Cookie が消されない

- 場所: `apps/api/src/lib/flow-cookie.ts:136-145`（`consumeFlowCookie`）は、ハンドラの中で呼ばれる。その手前の `rateLimitByIp`、`validate("json")`、`requireSession()`（reauth/verify と me/passkeys/verify）で応答が返ると、Cookie は消されない（`routes/auth.ts:172-179`、`:294-301`、`:382-391`、`routes/me.ts:184-191`）
- 問題: api.md 5章と architecture.md 7.2 は「verify の後は成否にかかわらず Cookie を消す」と定めている。SEC-16 のテストは、ハンドラまで届いた場合（署名不一致など）しか見ていない。
- シナリオ: 本文が不正な verify は 422 を返し、フロー Cookie は有効なまま残る（最大300秒）。チャレンジの再利用は `consumed_challenges` で防がれるので、実害は小さい。
- 確認: **再現**。`login/verify` に不正な本文を送ると 422 で、`Set-Cookie` に `__Host-libx_flow` の削除が無い。
- 推奨: 4つの verify ルートの先頭に「フロー Cookie を消す」ミドルウェアを置く（読み取りはハンドラで行う）か、設計書の文言を「検証に進んだ verify は」と実装に合わせる。

### I-07 規則上は正しい表示名で、登録が必ず失敗する

- 場所: `apps/api/src/lib/flow-cookie.ts:78-80`（`isString` の 512 文字の上限）、`:117-126`
- 問題: 表示名の上限は書記素で50、生の長さで2000（UTF-16）。一方、フロー Cookie の検証では `displayName` を 512（UTF-16）までしか受け付けない。
- シナリオ: 家族の絵文字（ZWJ でつないだ 11 単位）を 50 個並べた表示名（550 単位）は、`register/options` では 200 になり、認証器でパスキーが作られた後、`register/verify` が理由を示さない `401 authentication_failed` になる。端末には使えないパスキーが残る。結合文字を重ねた名前でも同じ。Cookie の値も 2000 バイト前後まで大きくなる。
- 確認: **再現**。options 200（フロー Cookie 2003 文字）→ verify 401。
- 推奨: 表示名の生の長さの上限を、フロー Cookie が保持できる長さ以下にそろえる（例: 表示名は UTF-16 で 400 以下を共有スキーマで検証）。I-05 の結合文字の上限を入れれば、実際の上限もずっと小さくなる。

### I-08 登録で既存の credential ID と衝突すると 500

- 場所: `apps/api/src/repo/registration.ts:193-202`（`classifyConstraintError` が `passkeys.credential_id` の UNIQUE 違反を扱わない）
- 問題: パスキー追加（`repo/auth-writes.ts:133-135`）は `duplicate_credential` として 401 にしているが、登録では想定外の失敗として投げ直し、500 になる。
- シナリオ: 既存の credential ID を（ソフトウェア認証器などで）指定して登録を試みると 500 と `unhandled_error` のログが出る。乗っ取りにはつながらない（UNIQUE 制約で全体が巻き戻る）。
- 確認: **再現**。同じ認証器で2回目の登録 → 500。ログに `UNIQUE constraint failed: passkeys.credential_id`。
- 推奨: 登録でも `authentication_failed` に分類する。

### I-09 公開 API の `next_cursor` に内部 ID と作成時刻が入っている

- 場所: `packages/shared/src/cursor.ts:21-23`、`apps/api/src/public/routes.tsx:101-106`
- 問題: カーソルは `base64url(JSON.stringify([sort_key, id]))` で、`id` は記録の内部 ID（UUIDv7）。UUIDv7 の先頭48ビットは作成時刻（ミリ秒）なので、カーソルを復号すると、その記録の内部 ID と作成日時がわかる。api.md 4.2 V4（「内部 ID、作成・更新時刻を持たない」）と食い違う。api.md 6章がこの形を指定しているので、設計書の内部の矛盾でもある。
- シナリオ: 第三者が公開 JSON を2件ずつ取得して `next_cursor` を復号すると、各記録を利用者がいつ登録したかがミリ秒単位でわかる（宣言された読了日とは別の、行動の時刻）。内部 ID は `/me/*` では所有者条件で守られているので、IDOR にはつながらない。
- 確認: **再現**。復号した ID が DB の記録 ID と一致し、ID から取り出した時刻が `created_at` と一致した。
- 推奨: カーソルの `id` を時刻を含まない値にする（公開用に別の乱数列を持つ、または `FLOW_SIGNING_KEY` とは別の鍵でカーソルを暗号化する）。少なくとも設計書（V4 と 6章）のどちらを正とするか決める。

### I-10 GET なのに D1 に書くルートがある（サイト外から日次枠を消費させられる）

- 場所: `apps/api/src/routes/books.ts:28-57`（`GET /books/search`、`GET /books/lookup` に `dailyLimit` があり、lookup はさらに `books` を INSERT/UPDATE する）
- 問題: Origin の検査は GET/HEAD を対象外にしている（`middleware/request-guard.ts:7`、`:25-28`）。セッション Cookie は `SameSite=Lax` なので、他サイトからのトップレベル遷移でも付く。兄弟サブドメイン（同一サイト）からなら `<img>` でも付く。
- シナリオ: 悪意あるページが、ログイン中の利用者のブラウザに `GET /api/v1/books/lookup?isbn=...` を繰り返し送らせ、その利用者の書誌検索の日次枠（300回）を使い切らせる。同時に libx から openBD・NDL への要求も発生する（T-55）。応答は読めないので情報は漏れない。
- 確認: **確実**（コード）。
- 推奨: 優先度は低い。直すなら、`/api/v1/books/*` の GET に `Sec-Fetch-Site` が `same-origin`（または欠落）であることを求める。

### I-11 開始日・読了日の範囲に制限が無い

- 場所: `packages/shared/src/schemas/common.ts:64`、`schemas/readings.ts:43-81`
- 問題: `z.iso.date()` は実在する日付なら年の範囲を問わない。
- シナリオ: `finished_on: "9999-12-31"` の記録は、`sort_key` の降順で公開の本棚の先頭に固定される。`0001-01-01` も通る。
- 確認: **再現**（どちらも 201）。
- 推奨: 例えば 1900-01-01 〜（今日 + 1日）に制限する（タイムゾーンの差を見込んで +1日）。

### I-12 WebAuthn 検証失敗のログにライブラリの例外メッセージがそのまま出る

- 場所: `apps/api/src/services/webauthn.ts:58`、`:101`。`@simplewebauthn/server` 14.1.0 の例外メッセージは、たとえば `Unexpected authentication response challenge "<受信値>", expected "<期待値>"`、`Unexpected ... origin "<受信値>"` の形
- 問題: 期待したチャレンジ（フロー Cookie の中身）と、攻撃者が任意に送れる文字列（最大 200 文字）が `info` ログに出る。quality.md 6.3 の「Cookie を出さない」の趣旨に反する（使用済み・期限切れのチャレンジなので、実害は小さい）。
- 確認: **確実**（ライブラリの `esm/authentication/verifyAuthenticationResponse.js:73` などを読んだ）。
- 推奨: ログには固定の分類（`challenge_mismatch`、`origin_mismatch` など）か、例外メッセージの先頭の定型部分だけを出す。

### I-13 production で Turnstile の期待アクションが空でも、実行時に検出しない

- 場所: `apps/api/src/middleware/environment.ts:11-27`、`apps/api/src/services/turnstile.ts:46`
- 問題: `TURNSTILE_EXPECTED_ACTION` が空文字だと action の照合を省略する（local 用の設計）。production の値は `verify:build` が `wrangler.jsonc` を検査するだけで、ダッシュボードでの変更などで空になった場合、実行時には気づけない。
- 確認: **確実**。なお、テスト用シークレットの誤設定は hostname の照合（`example.com` ≠ `libx.ngstk.jp`）で不合格になり、fail closed になることも確かめた（コード）。
- 推奨: `findConfigurationProblem` で、`ENVIRONMENT === "production"` のときは `TURNSTILE_EXPECTED_ACTION` が空でないこと、`TURNSTILE_EXPECTED_HOSTNAME` が `example.com` でないことも検査する。

### I-14 一部の書き込みルートにレート制限が無い

- 場所: `apps/api/src/routes/me.ts:103`（`PATCH /me`）、`:256`（`PATCH /me/passkeys/:id`）、`:152`（`POST /me/passkeys/options`）、`:319`、`:324`（セッションの失効）
- 問題: 認証済みの利用者は、これらを上限なく呼べ、毎回 D1 に書く（T-51 と同じ種類の濫用）。
- 推奨: `rateLimitByUser("RL_WRITE")` を付ける。

### I-15 署名カウンタの更新が条件なしの上書き

- 場所: `apps/api/src/repo/passkeys.ts:87-89`
- 問題: 同じ credential で2つのログインが並行すると、後から終わった batch が小さいほうのカウンタで上書きしうる。カウンタはクローン検出のためのもので、値が戻ると検出が1回遅れるだけ。
- 推奨: `SET counter = max(counter, ?)` にする。

### I-16 末尾スラッシュつきの公開ページが JSON の 404 になる

- 場所: `apps/api/src/public/routes.tsx:116`、`:137`、`:176-178`。Hono は既定で末尾スラッシュを区別する
- 問題: `/users/alice/` と `/embed/users/alice/` は、HTML ではなく JSON の `404 not_found` を返す。SPA のルーター（`apps/web/src/router/router.tsx` の `matchPath`）は末尾スラッシュを無視する前提で書かれているので、両者の挙動が食い違う。`/Users/alice`（大文字）は pageHandler に流れて SPA の HTML が 200 で返り、`X-Robots-Tag` が付かない（meta の robots も `all` のまま）。どちらも情報の漏洩は無い。
- 確認: **再現**。
- 推奨: 公開ページのルートだけ末尾スラッシュを取り除いてリダイレクトするか、同じ汎用の 404 HTML を返す。

---

## 確認して問題が無かった領域

確認の方法を括弧内に書く。

### 認証
- WebAuthn の検証パラメータ: `expectedOrigin` と `expectedRPID` は vars の固定値で、Host から導出しない。`requireUserVerification` は登録・ログイン・追加で `false`、再認証で `true` を毎回明示し、再認証は結果の `userVerified` も重ねて確かめている（`services/webauthn.ts`。テスト SEC-04/05 を読んだ）。クロスオリジンの応答（iframe 内からの WebAuthn）は、`expectedTopOrigin` を指定していないのでライブラリが拒否する（ライブラリのコード）。
- ログインの credential の所有者照合: credential ID でパスキーと所有者を引き、応答の `userHandle` が所有者の user handle と一致することを確かめてから署名を検証している（`routes/auth.ts:305-313`、SEC-04 のテスト）。
- 再認証: `allowCredentials` は本人のパスキーだけ。verify は `user_id` つきでパスキーを引くので、別人のパスキーは見つからない。フロー Cookie のユーザー ID・セッション ID を現在のセッションと照合する。更新するのは現在のセッション（トークンのハッシュ、`scope='full'`）の `authenticated_at` だけ（`repo/auth-writes.ts:58-84`）。
- フロー Cookie: HMAC-SHA256 を `crypto.subtle.verify`（定数時間）で検証。`v`、`kind`、`exp > now`、`exp - now <= 300`、種別ごとの必須値を検査。属性は `__Host-libx_flow; HttpOnly; Secure; SameSite=Strict; Path=/`。登録では Cookie 内のユーザーネームと表示名を使い、verify でも規則を再検査している（`lib/flow-cookie.ts`、`routes/auth.ts:181-195`、SEC-16）。
- チャレンジの使い切り: 登録・ログイン・再認証・パスキー追加のすべてで、`consumed_challenges` の INSERT が結果の書き込みと同じ batch に入っている（`repo/registration.ts`、`repo/auth-writes.ts`）。
- セッション: 32バイトの乱数、SHA-256 のみ保存、形の違うトークンは DB を引かずに拒否。`expires_at` と `absolute_expires_at` の両方を見る。スライドは通常セッションだけ・1時間に1回・絶対期限を超えない。復旧セッションは `expires_at = absolute_expires_at = 発行 + 15分` でスライドしない。ログインのたびに新しいトークン。上限20は発行と同じ batch で古いものを消す（`middleware/session.ts`、`services/session-issue.ts`、`repo/sessions.ts`、SEC-06/09）。
- 復旧コード: `crypto.getRandomValues` の16バイト × 8、ハッシュのみ保存、使用（`used_at IS NULL` の条件つき UPDATE）とセッション発行が同じ batch。存在しない・使用済み・形式違いは同一の 401（`repo/auth-writes.ts:144-190`、SEC-06）。
- 復旧セッションの許可リスト: `allowRecovery: true` は `GET /me`、`GET /me/passkeys`、`POST /me/passkeys/options`、`POST /me/passkeys/verify`、`POST /auth/logout` の5つだけ（grep で確認）。再認証は `requireSession()`（復旧不可）で弾かれる。
- Turnstile: `success`・`hostname`・`action` を照合。通信失敗・タイムアウト・JSON 不正・`internal-error` は不合格（1回だけ同じ `idempotency_key` で再試行）。不合格ならフロー Cookie を発行しない（`services/turnstile.ts`、`external/turnstile.ts`、SEC-15）。

### 認可と公開範囲
- `/me/*` のすべてのクエリ（記録、パスキー、セッション、復旧コード、エクスポート）に `user_id` の条件がある（repo の全関数を読んだ）。記録の INSERT は「共有カタログか自分の手入力本」を SQL の条件に持ち、上限到達時の 409 と他人の手入力本の 404 の判定でも存在を漏らさない（`repo/readings.ts:52-94`、`routes/readings.ts:122-126`）。
- 公開系: セッションのミドルウェアを持たず、データアクセスは `publicQueries.ts` の2関数だけ（Biome の制限と import を確認）。可視性は WHERE 句。非公開・不存在・規則外の名前は同じコードパスで同じ応答。`/users/*` の ASSETS 取得に Cookie を渡さない。404 の本文にリクエストごとの値が無い。件数は公開記録だけの非正規化値で、作成・更新・削除と同じ batch で数え直す（SEC-01/02/03/19 のテストを読んだ）。
- 公開 JSON の出力は `.strict()` のスキーマで検証している。エクスポートも `.strict()` で、ハッシュ・公開鍵・credential ID を含まない。
- カーソルの改ざん: 形式を厳密に検査し、認可は毎回 WHERE 句なので、書き換えても範囲は広がらない（I-09 の情報露出は別）。
- アカウント削除: 1つの batch で記録 → 手入力本 → ユーザー（CASCADE でパスキー・セッション・復旧コード）→ ユーザーのカウンタ → 墓標（ユーザーネームのみ）。他の表に残るのは `consumed_challenges`（ハッシュ）と IP の日替わり HMAC のカウンタだけで、ユーザーに結び付かない（`repo/account.ts`）。

### 入力・出力
- すべてのルートの本文・クエリ・パスが zod で検証されている（ルート定義を全件読んだ）。パスの ID の形式違いは 404。不正な JSON は 400。検証エラーの `fields` は最大20件、コードは固定の語だけ。
- Origin・Content-Type・16KB の検査は privateApp 全体に1か所で掛かり、ルートの取りこぼしは無い。OPTIONS も検査される（403 を確認）。HEAD は GET と同じ扱い。公開系に状態を変えるルートは無い。パスの大文字小文字や末尾スラッシュの違いで privateApp の検査を迂回する経路は無い（Hono のルーティングで一致しないものは JSON 404）。
- SQL: 生 SQL は `sql` タグの引数束縛だけで、文字列連結は無い（`sql` を使う箇所を全件読んだ）。
- 埋め込み HTML は `hono/jsx` の既定のエスケープ、`<script>` とイベント属性なし、書影は出力の直前に許可ホストで再検証。OGP は `&` `<` `>` を先にエスケープしてから `setAttribute`（`"` は HTMLRewriter が処理）、`<title>` は `setInnerContent` の既定（SEC-12）。
- 外部呼び出し: 接続先は固定ホストだけで、利用者の値はクエリ引数として `URLSearchParams` で組み立てる。5秒のタイムアウト、1MB の打ち切り、リダイレクトを追わない。NDL の XML は DOCTYPE/ENTITY を含むと拒否し、`processEntities: false`。外部の文字列は制御文字の除去・NFC・長さの切り詰めを通してから保存し、書影 URL は https かつ許可ホストのみ（`lib/fetch-limited.ts`、`services/ndl-parse.ts`、`services/book-normalize.ts`）。
- セキュリティヘッダ: エラー応答・404・500 を含め全応答に付く。`/embed/*` だけ `frame-ancestors *` で `X-Frame-Options` なし。CORS は `/api/v1/public/*` だけ `*` で資格情報なし（SEC-13/14）。

### 競合・上限
- 上限つきの INSERT（記録 3,000、手入力本 3,000、パスキー 10、登録 5件/日）はすべて条件つきの単文か同じ batch の中で数えており、同時実行でも超えない（テストの並行ケースを読んだ）。最後のパスキーの削除は条件つきの単文。
- 匿名の経路は、認証器の署名か有効な復旧コードを確かめるまで D1 に書かない（SEC-10 は全テーブルの行数と内容を比べており、陽性対照もある）。

### 設定・スタブ
- スタブの有効条件は `__LIBX_STUBS__`（ビルド時定数）かつ `ENVIRONMENT === "local" && EXTERNAL_STUBS === "1"`。production のバンドル（`apps/api/dist/index.js`）にスタブの実装は無く、ソースマップにも無い（grep で確認）。アプリにテスト用の認証迂回の分岐は無い（`apps/api/src` を読んだ）。
- 未知の `ENVIRONMENT`、鍵の欠落・短すぎ・使い回しは全リクエスト 500（`middleware/environment.ts`、SEC-21）。

### 検査スクリプト
- `scripts/check-security-tests.ts`: テスト名（`it`/`test` の第1引数）に書かれた ID だけを数え、`.skip`・`.todo`・条件つき skip・`describe.skip` を拒否する。名前の検査なので内容は保証しないが、主要な ID（SEC-01/03/04/05/06/10/11/16）のテストの中身を読み、陽性対照を含む意味のある検査であることを確かめた。
- `scripts/verify-build.ts`: I-03 以外の検査（define/vars、Turnstile と RP の期待値、`run_worker_first`、`/assets/` の HTML・SVG、OGP の meta、プレースホルダ）は、検査対象を正しく見ている。

## 確認できなかった領域

- Cloudflare の本番環境に依存すること: `CF-Connecting-IP` が必ず付くこと、Rate Limiting binding の実際の振る舞い（拠点ごとの近似）、Workers Logs に Cookie や URL のクエリが残るか（V-13）。
- 本物の openBD・NDL・Turnstile の応答（テストはスタブと固定の応答）。
- `fast-xml-parser` 5.12.1、`hono` 4.13.23、`@simplewebauthn/server` 14.1.0 の既知の脆弱性の有無（オンラインのアドバイザリは引いていない。verified-facts.md 17 の `npm audit` の結果を信頼した）。
- 実ブラウザ・実機の認証器での挙動、`_headers` と Static Assets の実際の応答（E2E の担当）。
- CI で `npm run test:workers` と E2E が必須チェックとして実行されているか。`npm test` はルートの Vitest だけを実行し、`apps/api/test` は別コマンド。`check:sec-tests` は存在だけを見るので、統合テストと E2E が CI で実行されていなければ SEC-xx は検査されない（CI/CD は対象外のため未確認）。
- 規約・デプロイ手順（M8。並行作業中で対象外）。

---

## SECURITY.md に追記すべき所見（E2E レビューで実機確認すべき項目）

7章の発見事項として、次を追記することを勧める（本レビューでは SECURITY.md を変更していない）。

| 提案 ID | 重大度 | 内容 | E2E で確かめること |
|---|---|---|---|
| F-API-01（I-01、I-05） | 中 | 表示名の禁止語と「空に見える名前」が、ZWJ・U+034F・異体字セレクタ・U+3164 などで回避できる。T-36 の備考に追記 | V-47 の入力例に `lib‍x 運‍営`、`l͏ibx`、`a︎dmin`、`ㅤ` を足し、拒否されることを確かめる |
| F-API-02（I-02） | 中 | IP 単位の制限のキーが IPv6 アドレス全体。T-40、T-53、T-57 の備考に追記 | V-67 に「同じ /64 の別アドレスから送っても制限を回避できない」を足す（P 段階で IPv6 回線から確認） |
| F-API-03（I-03） | 中 | スタブの目印は esbuild で消えるので、バンドルの grep では検出できない。T-60 の備考に追記 | V-70 の P 段階の手順を「ソースマップの `sources` に `external/stubs/` が無いこと」または修正後の目印で確かめる形に替える。local ビルドで検査が失敗すること（陽性対照）も確かめる |
| F-API-04（I-04） | 中（設計） | 通常セッションだけで再認証なしにパスキーを追加でき、持続的な乗っ取りに昇格できる。新しい脅威 ID として追加するか、AR-15 の前提に注記 | 修正した場合: 認証から10分を過ぎた通常セッションでパスキーの追加が 403 `reauth_required` になること。復旧セッションからの追加はそのまま通ること |
| F-API-05（I-09） | 軽微 | 公開 API の `next_cursor` に内部 ID（作成時刻入りの UUIDv7）が入る。T-03 または V-04 の備考に追記 | V-04 に「`next_cursor` を復号しても内部 ID・時刻が出ない」を足す |
| F-API-06（I-06） | 軽微 | 入力検証などで弾かれた verify はフロー Cookie を消さない | V-21〜V-23 のついでに、不正な本文の verify の `Set-Cookie` を見る |
| F-API-07（I-10） | 軽微 | GET の書誌検索・ISBN 取得が D1 に書き、Origin 検査の対象外 | 別オリジンのテストページからトップレベル遷移で `lookup` を開かせ、日次カウンタが増えるかを記録する |
| F-API-08（I-12） | 軽微 | WebAuthn 検証失敗のログに期待したチャレンジと受信したオリジンが出る | V-13 でログを検索するときに、`webauthn_*_rejected` の行の内容も確かめる |
