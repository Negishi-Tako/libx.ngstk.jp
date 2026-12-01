# 最終 E2E セキュリティレビュー（L 段階）

- 対象: 一般公開前の libx 一式（`apps/api`、`apps/web`、`packages/shared`、`scripts`、`e2e`、`.github`、`deploy`、`docs/legal`、`docs/runbook.md`）
- 照合した文書: `SECURITY.md` v0.3、`docs/design/`（architecture.md、api.md、verified-facts.md）、`docs/review/impl-review-api.md`（I-01〜I-16）、`docs/review/impl-review-web.md`（W-01〜W-16）、`docs/runbook.md`、`docs/legal/`
- 実施日: 2026-12-01
- 段階: **L（local の本番同等ビルド）**。P（production でしか確かめられない項目）は実行していない。初回デプロイ時の手順として SECURITY.md 5.8 に整理した
- 実施者: 最終 E2E レビュー担当（設計・実装・実装レビューとは別の担当）
- 環境: macOS、Node 26.13.0、npm 11.20.0、wrangler 4.169.1、Playwright 1.65.1（Chromium）
- 変更したファイル: `SECURITY.md`（v1.0 に更新）と本書だけ。アプリのコード・設計書・テストは変更していない

## 総評: 条件付きで公開可

L 段階で確かめられる範囲では、公開してよい状態にある。

- **公開範囲・認可・認証の中核に穴は見つからなかった。** 非公開プロフィール・非公開記録・削除済みユーザーは、公開 JSON・埋め込み・OGP・件数・カーソル・エラー応答・ヘッダのどこからも漏れなかった。非公開・不存在・削除済み・規則外の名前の応答は、ステータス・ヘッダ（`date` を除く）・本文がバイト単位で一致した。2人の利用者で全ルートの IDOR を試し、すべて 404 で、相手のデータは1バイトも変わらなかった。
- **実装レビューの指摘 32件（I-01〜I-16、W-01〜W-16）は、すべて修正（または対応）を確認した。** 挙動に関わる 24 件（I-01〜I-16、W-01〜W-04、W-08〜W-10、W-13）は、レビューが再現に使った入力で再試行し、修正後のあるべき挙動になった。I-04（通常セッションからのパスキー追加）は、ブラウザを通さず API を直接叩いて確かめた。I-15（カウンタの更新）は、コードの `max()` と、同時ログインで値が戻らないことの観測で確かめた（競合が実際に重なったかは制御できていない）。W-05・W-06 はテストのコードと E2E の合格で、W-11・W-12・W-14 はコードと YAML で、W-07・W-15 は文書化による対応で確認し、W-16 は残る挙動（非公開の記録の題名がタブの題名になる）を受容可と判断した（6章）。
- 全検証コマンドは合格した（下の表）。L 段階の検証項目（段階が L と L/P のもの）64件のうち、**NG は 2件**（V-89: runbook の手順の不足、V-91: 規約のプレースホルダが未置換）で、どちらもオーナーと実装担当の作業で解消でき、攻撃に使える穴ではない。残りの 62 件は OK（V-16、V-47、V-62 は軽微な残りや注記つき）。P のみの V-13 は、L で確かめられる部分（ローカルのログ）を確かめて OK。
- 新しく見つけた問題は **6件で、すべて「軽微」か「情報」**（中以上は無し）。最も影響が大きいのは F-15（1書記素として数えられる長い ZWJ 連鎖で、公開ページの見出しが横にはみ出す）。

**公開（告知）の条件:**

1. オーナーの作業を済ませる: 規約・ポリシーのプレースホルダの置換、D1 の ID と Turnstile のサイトキーの置換、Workers Secret の登録、Cloudflare と GitHub の設定（runbook 1章）。`npm run verify:build -- --release` が合格すること。
2. 初回デプロイの後、告知の前に、**SECURITY.md 5.8 の P 段階の手順**を実行し、すべて合格すること。特に、実機のパスキー（V-33）、本番の Cookie・ログ（V-13）、本物の Turnstile と書誌 API（V-51、V-55）、`CF-Connecting-IP` と IPv6 のキー（V-67、U-13）、ブランチ保護と Environment の設定（V-80〜V-83、V-90）。
3. オーナーの承認待ちの受容リスク（AR-03、AR-05、AR-10 の請求時の扱い、AR-11）に判断を出す。
4. 新規の軽微な所見（F-15〜F-18）は、告知の後に直してもよい。直さない場合は SECURITY.md 6.1 に受容として記録する（F-16 は受容の候補として記載済み）。

---

## 1. 実行した検証コマンド

すべて自分で実行した（2026-12-01 09:05〜09:07、E2E は 09:08）。

| コマンド | 結果 | 内容 |
|---|---|---|
| `npm run check` | 合格（exit 0） | 型の生成、Biome（257 ファイル）、`check-forbidden`（10 規則）、`check-lockfiles`（394 + 133 パッケージ）、`tsc -b --force` |
| `npm test` | 合格（exit 0） | 必須テスト ID の存在検査（25 ID）+ Vitest 21 ファイル 480 件 |
| `npm run test:workers` | 合格（exit 0） | workerd 内の統合テスト 23 ファイル 604 件 |
| `npm run build` | 合格（exit 0） | `_headers` と規約 HTML の生成、Web のビルド、Worker のバンドル（production の設定。バインディングと vars の表示を確認） |
| `npm run verify:build` | 合格（exit 0） | 16 項目すべて ok。「陽性対照: スタブを入れたビルド（--env local）には目印が残る」を含む。プレースホルダ 16 件の warn（`--release` では失敗する。V-91） |
| `npm run e2e` | 合格（exit 0） | Playwright 34 件すべて成功（35.4 秒）。SEC-E1〜E3 を含む |
| `npm run check:sec-tests -- --require-empty` | 合格（exit 0） | 25 ID すべてにテストがあり、保留 0 件 |

追加で実行したもの:

| コマンド | 結果 |
|---|---|
| `npx vitest run --reporter=verbose`（ルートと `apps/api`） | SEC-01〜SEC-22 のテストがすべて実行され、すべて成功（失敗・スキップ 0）。SEC-E1〜E3 は E2E のログで成功を確認。件数: SEC-01 40、SEC-07 115、SEC-20 221 など（V-90） |
| `npm audit --omit=dev`（ルート） | 0 件 |
| `npm audit`（ルート、開発依存を含む） | moderate 4 件。すべて `drizzle-kit` → `@esbuild-kit/*` → `esbuild` の開発サーバーの問題（GHSA-67mh-4wv8-2f99）。verified-facts.md 17 と同じで、増えていない |
| `npm audit`（`deploy/`） | 0 件 |
| `gitleaks dir`（コミット対象になる 283 ファイルの複製に対して） | no leaks found |
| `wrangler deploy --dry-run --env local --outdir <スクラッチパッド>` | スタブ入りバンドルの陽性対照（V-70） |

---

## 2. 方法

- **サーバー:** `scripts/e2e-server.ts` と同じ構成（`wrangler dev --env local`、外部サービスはスタブ、`.dev.vars.example` の値）を、ポート 8899 と専用の状態ディレクトリ（スクラッチパッド）で起動した。L 段階の Worker は `src/index.ts` をスタブ入りで組み直したもので、本番のバンドル（`apps/api/dist`）ではない（W-07）。本番のバンドルは V-70 で直接調べた。
- **API を直接叩く（攻撃者の立場）:** Node でソフトウェア WebAuthn 認証器（ES256、attestation `none`）と Cookie を持つクライアントを書き、登録・ログイン・再認証・パスキー追加をブラウザを通さずに実行した。改ざんした応答（他人の user handle、別オリジン、型違い、UV なし、署名の改ざん、リプレイ）もこれで作った。
- **ブラウザ:** Playwright の Chromium。ログイン状態は、API で得たセッション Cookie を入れるか、CDP の仮想認証器にソフトウェア認証器の鍵を取り込んで作った。Turnstile のスクリプトは Playwright の route で同じ URL にスタブを返し、外部へは通信していない。書影も route で 1×1 の画像を返した。
- **前提状態の作成:** ローカル D1 に直接書いた（`sessions.authenticated_at`、`users.readings_total`、`usage_counters`、`books` の行と `cover_url`）。アプリのコードにテスト用の分岐は足していない。
- **フロー Cookie の期限:** 実時間（options から 301 秒後）で確かめ、加えて local 専用の既知の鍵で期限切れ・期限超過のペイロードを署名して送った（正しい鍵で署名した「残り 299 秒」が通ることを陽性対照にした）。
- **復旧セッションの 15 分:** 実時間で確かめた（発行 10 分後に呼んでも期限が延びず、15 分 5 秒後に 401）。
- **外部通信:** ローカルのアプリと、`npm audit` の照会だけ。本物の openBD・NDL・Turnstile には接続していない。
- **後片付け:** 起動したサーバー（設定を変えた起動し直しを含め、すべて）は止めた。ポート 8787・8899 に待ち受けが残っていないことを確かめた。
- 検証用のスクリプトとログはスクラッチパッド（`/private/tmp/claude-501/-Users-yuton-Documents-libx/318e0e3c-b884-496a-9679-843f9bbb6242/scratchpad/`）に置いた。一時領域なので消えることがある。

---

## 3. 検証項目ごとの結果（L 段階）

結果: OK = 実際に観測して期待どおり / NG = 期待と違う（4章） / 未実施 = 今回は実行していない（5章）。P のみの項目は 5 章にまとめた。

### 3.1 公開範囲

| ID | 結果 | どう確かめたか | 観測した事実 |
|---|---|---|---|
| V-01 | OK | 未ログインの HTTP で、B（非公開）の公開 JSON（プロフィール、一覧の reading/finished/limit=100）、埋め込み（3種）、`/users/B` を取得し、B の題名・著者・表示名を検索 | 8 経路すべて 404。B の文字列は 0 件 |
| V-02 | OK | A（公開。公開記録3件、非公開記録2件）の同じ 8 経路を取得し、非公開記録の題名・著者・ISBN を検索。`counts` と OGP の文面を確認 | 8 経路すべて 200 で、非公開の文字列は 0 件。`counts` は `{reading:1, finished:2}`（公開記録の数と一致）。OGP の説明は「読了 2 冊、読書中 1 冊」 |
| V-03 | OK | 同じ 8 経路を、A 本人の Cookie の有無で取得して比較。B 本人の Cookie つきで B の公開 JSON | 8 経路とも本文が完全一致。B 本人でも 404 |
| V-04 | OK | 応答のキー一覧を確認。A の `?limit=1` の `next_cursor` を base64url デコードし、D1 の全記録の ID・UUIDv7 の先頭と照合 | キーは `username, display_name, counts` と `book{title,authors,publisher,isbn13?,cover_url?}, status, started_on?, finished_on?` だけ。カーソルは `["2026-11-01",1]`（日付と件数）で、内部 ID・時刻は無い。公開 JSON に `id`・`visibility`・`created_at`・`updated_at` のキーも、内部 ID の値も無い |
| V-05 | OK | B・不存在・削除済み（削除前に公開していた D）・規則外（`a`）・予約語（`admin`）・B の大文字の 6 種で、8 経路の応答を、ステータス・ヘッダ（`date` を除く）・本文で比較。異常なクエリ（不正なカーソル、`limit=1000`、不正な `status`、有効なカーソル）、HEAD、OPTIONS でも比較 | すべてバイト一致（404、400、422 のいずれも）。削除済みと非公開の区別がつかない |
| V-06 | OK | `/users/B` の `<head>` と応答ヘッダ | 404、`X-Robots-Tag: noindex`、`<meta name="robots" content="noindex">`、`og:title` は `libx`（表示名・ユーザーネームなし）。`/users/A` も noindex |
| V-07 | OK | カーソルを書き換えて送信（未来の日付、旧形式の B の記録 ID、A の非公開記録 ID、負・3001・小数の件数、SQL 風の文字列、3 要素、空、201 文字）。`limit=1` のページ送り | 未来の日付は 200 で公開の 2 件だけ。旧形式・範囲外・SQL 風は 400 `invalid_cursor`、空と長すぎは 422。B のユーザーネームにカーソルを付けても 404。ページ送りで 2 件を重複なく取得 |
| V-08 | OK | (1) A を非公開にした直後に 8 経路を HTTP で取得。(2) 記録 1 件を非公開にした直後の一覧・件数・埋め込み。(3) 別ブラウザで `/users/A` と `/embed/users/A` を事前に表示 → 非公開化 → 直後と 61 秒後に同じタブで再読み込み・新しいタブ | (1) 直後から全経路 404。(2) 一覧から消え、`counts.reading` が 0 に。(3) 事前は表示、直後の再読み込みで既に 404、61 秒後も表示されない。公開 200 の `Cache-Control: public, max-age=60`、404 は `no-cache`（HTML）・`no-store`（JSON） |
| V-09 | OK | 設定画面と `/terms` の本文 | 設定: 「非公開にすると、libx はただちに配信を止めます。直前に閲覧していた人の画面には最大60秒残ることがあります。すでに第三者（X のカード、埋め込み先、アーカイブ）が取得・保存したものは、libx からは消せません。」規約 4 の 4 も同趣旨 |
| V-10 | OK | A の記録 5 件・パスキー・セッションの ID を A の API で取得し、C（再認証済み）のセッションで GET・PATCH（2 種）・DELETE を送信。前後で D1 の A の行を比較 | 23 リクエスト（記録 5 件 × 4、パスキー 1 件 × 2、セッション 1 件）すべて 404。C の一覧・エクスポートに A の ID は無い。A の記録・本・パスキー・セッション・プロフィールは不変 |
| V-11 | OK | C が A の手入力本 2 冊（公開・非公開の記録で使用中）と B の手入力本で `POST /me/readings`。別の利用者 G の手入力本を C が試した後、G がアカウント削除 | 3 件とも 404 で題名は漏れない。存在しない本と応答が同一。共有カタログの本は 201（陽性対照）。G の削除は 204 |
| V-12 | OK | `/me/export` の本文を、D1 の credential ID・公開鍵・復旧コードのハッシュ・セッションのハッシュ・user handle・Cookie の値で検索 | いずれも含まれない。非公開記録を含む本人のデータはある。`Cache-Control: no-store` |
| V-13 | OK（L の部分のみ） | 別オリジン・型違い・UV なし・カウンタ違いで検証を失敗させた後、`wrangler dev` の出力から、アプリが出したログ行を全件確認（5 回の起動分） | アプリのログは `{"event":"webauthn_authentication_rejected","reason":"origin_mismatch"}` などの分類コードだけ。チャレンジ、受信したオリジン（目印の文字列）、Cookie、ユーザーネーム、IP は 0 件。設定不備は `{"problem":"unknown_environment"}` などの理由コードだけ。本番のログは未確認（P） |
| V-14 | OK | ログイン中のブラウザで `/users/..%2F..%2Fme`、`/users/%2e%2e%2F%2e%2e%2Fme`、`/readings/..%2F..%2Fme`、`/users/..%2F..%2Fme%2Freadings`、`/readings/..%2F..%2Fme%3F`、`/users/%2E%2E%5C%2E%2E%5Cme`、`/users/me`、`/readings/..%252F..%252Fme` を開き、送られた API を記録。`/login?next=/users/..%2F..%2Fme` でログイン | どの URL でも送られたのはレイアウト用の `GET /api/v1/me` だけ。画面は「この図書館は表示できません」「この記録は見つかりませんでした」で、白い画面・非公開の題名は無い。`next` の値は拒否され、ログイン後は `/` |
| V-15 | OK | B（非公開）でログインし、設定の「非公開にする」にフォーカスして ↓。その時点で未ログインの公開 JSON。記録の詳細画面でも ↑↓ | 保存前は 404 のまま。フォーカスは「公開する」のラジオに残る。記録ごとの設定でも公開一覧は 0 件のまま（W-03 修正: 選択と保存が分かれた） |
| V-16 | OK（残り: F-17） | `/users/A/`、`/embed/users/A/`、`/users/A/?x=1`、`/Users/A`、`/USERS/A`、`/Embed/users/A`、`/users/{大文字}` などを取得 | 末尾スラッシュは 308 でスラッシュなしへ（クエリは保持）。`/Users/A`・`/Embed/users/A` は 308 で正しい表記へ。`/users/{大文字}` は 200（noindex）。ただし `/embed/Users/A` と `/users/A//` は JSON の 404（noindex つき）、`/%55sers/A` は `/usersrs/A` へ 308（F-17。情報漏洩なし、外部への遷移なし） |

### 3.2 認証

| ID | 結果 | どう確かめたか | 観測した事実 |
|---|---|---|---|
| V-20 | OK | `login/verify` の成功した要求（応答とフロー Cookie）を保存し、別のクライアントから再送。同じチャレンジに新しい署名も送信 | 1 回目 200、再送 401。同じチャレンジへの新しい署名も 401。セッション数は 3 → 4 → 4 |
| V-21 | OK | login・register・reauth・add のフロー Cookie を、別の種類の verify 8 通りに入れ替えて送信 | 8 通りすべて 401 `authentication_failed` |
| V-22 | OK | 本文 1 文字・署名 1 文字の変更、署名なし、空の署名、別の鍵、署名なしで exp を延長、期限切れ（正しい鍵で署名）、exp が 300 秒より先（正しい鍵で署名）、`v=2`、5000 文字。実時間で options から 301 秒後に verify（login・register） | すべて 401。改ざんしない Cookie と、正しい鍵で署名した残り 299 秒は 200（陽性対照） |
| V-23 | OK（L） | `Set-Cookie` を確認 | `__Host-libx_flow=…; Max-Age=300; Path=/; HttpOnly; Secure; SameSite=Strict`、`Domain` なし |
| V-24 | OK | 鍵の交換前にフロー Cookie と既存のセッションを保存 → `FLOW_SIGNING_KEY` を替えて再起動 | 保存したフロー Cookie の verify は 401。既存のセッションは 200。新しいフローでのログインは 200 |
| V-25 | OK | 自分の credential + 他人の userHandle、userHandle なし、`clientData.type` 違い、署名の改ざん | すべて 401 |
| V-26 | OK（L） | P のセッションで `reauth/options` の `allowCredentials` を D1 と照合。Q のパスキー、UV なし、同じ利用者の別セッションの reauth Cookie、Q の reauth Cookie と Q の署名で verify | `allowCredentials` は P のパスキーだけで `userVerification: "required"`。4 通りすべて 401。本人の再認証は 204 で、`/me` とセッション ID は不変 |
| V-27 | OK | 実時間: 復旧コードでログイン → 10 分後に `/me` → 15 分 5 秒後に `/me` とパスキー追加 | 発行時 `expires_at = absolute_expires_at = 発行 + 15 分`、Cookie は `Max-Age=900`。10 分後は 200 で期限は不変。15 分 5 秒後は 401（パスキー追加も 401） |
| V-28 | OK | 復旧セッションで 21 のルートを呼ぶ。同じコードを 2 回使う | `GET /me`、`GET /me/passkeys`、`POST /me/passkeys/options`、`POST /auth/logout` は成功（`/me/passkeys/verify` は V-34 で成功）。他の 17 ルート（再認証、書誌を含む）は 403 `recovery_scope`。2 回目のコードは 401。使用済み・誤り・形式違いの応答は同一 |
| V-29 | OK | 復旧画面のフォームを確認。同じ IP から誤ったコードを 25 回。別の IP から正しいコード | 入力欄は「復旧コード」だけ（「ユーザーネームの入力は要りません」）。25 回中 15 回が 429（`Retry-After: 60`）。別の IP からは 200。制限中の同じ IP からは正しいコードも 429 |
| V-30 | OK（L） | `Set-Cookie` を確認。ログインを 3 回してトークンを比較。ログアウト・個別失効・他の全端末のログアウト・アカウント削除の後に古いトークンを送信 | `__Host-libx_session=…; Max-Age=7776000; Path=/; HttpOnly; Secure; SameSite=Lax`、`Domain` なし。トークンは毎回異なる。どの操作の後も古いトークンは 401（他の全端末のログアウトでは自分は 200） |
| V-31 | OK | パスキーが 2 つの利用者で、2 つの `DELETE /me/passkeys/{id}` を同時に送信 | 204 と 409、残り 1 つ |
| V-32 | OK | ブラウザで `/login?next=` に `https://evil.example`、`//evil.example`、`/\evil.example`、`/.//evil.example`、`/%2F%2Fevil.example`、`javascript:alert(1)`、`/users/..%2F..%2Fme`、`%2F%2Fevil.example` を付けてログイン | すべてログイン後の場所は `http://localhost:8899/`（遷移先として拒否）。`/settings` は `/settings` へ（陽性対照） |
| V-34 | OK（L） | **API を直接**: `authenticated_at` を 11 分前にして `POST /me/passkeys/options`。9 分前で options を取った後、11 分前にしてから `/verify`。再認証の後に追加。復旧セッション（`authenticated_at` を 14 分前にした）から追加 | 11 分前は options が 403 `reauth_required` で、フロー Cookie を発行しない。options の後に期限を過ぎた verify も 403 `reauth_required`。再認証の後は 201。復旧セッションからは再認証なしで 201 になり、`session_scope: full` の新しいトークンに昇格し、古い復旧トークンは 401（I-04 修正） |
| V-35 | OK | `login/verify` に壊れた本文（422）・JSON でない本文（400）、`reauth/verify` と `me/passkeys/verify` をセッションなし（401）、`register/verify` に壊れた本文（422）、`login/verify` を 25 回（429） | すべての応答に `__Host-libx_flow=; Max-Age=0; …` がある（I-06 修正）。成功した verify も同じ |
| V-36 | OK | ブラウザで登録（Turnstile はスタブ）→ 復旧コードの画面で、ヘッダーの「設定」、ブラウザの「戻る」、再読み込み。URL・`history.state`・Web Storage・`document.cookie`・コンソールを検索 | ヘッダーのリンクと「戻る」で「この画面を離れると、復旧コードは二度と表示されません。…」の確認が出て、取り消すと画面に残る。再読み込みでは `beforeunload` の確認が出る。コードはどこにも出ない（W-10 修正） |

### 3.3 CSRF・ヘッダ・XSS・埋め込み

| ID | 結果 | どう確かめたか | 観測した事実 |
|---|---|---|---|
| V-40 | OK（L） | `PATCH /me`、`DELETE /me/sessions`、`POST /auth/logout`、`POST /me/readings` に、Origin 8 種（無し、別サイト、`evil.localhost`、`null`、前方一致、ポート違い、大文字、末尾スラッシュ）と Content-Type 7 種（`text/plain`、フォーム、multipart、空、`application/json-patch+json`、`text/plain; charset=application/json`、`application/jsonp`）。16KB 超の本文と、Content-Length の無い 40KB の本文。OPTIONS | Origin はすべて 403 `origin_mismatch`、Content-Type はすべて 415。`application/json; charset=utf-8` は通る（陽性対照）。16KB 超・chunked とも 413。拒否の後に状態は不変。OPTIONS に CORS の許可は無い |
| V-41 | OK（L） | `/`、`/settings`、`/signup`、`/login`、`/recovery`、`/terms`、`/privacy`、未知のパス、`/users/A`、`/users/B`、`/index.html`（307）、`/favicon.ico`、`/og/default.png`、埋め込み 3 種、API 10 種のヘッダ。別オリジン（127.0.0.1 の実サーバー）のページに 5 つの iframe | HTML にはアプリ用 CSP（`frame-ancestors 'none'`）、`X-Frame-Options: DENY`、HSTS、`nosniff`、`Referrer-Policy`、`Permissions-Policy`、COOP。埋め込みは `default-src 'none'; …; frame-ancestors *` で XFO なし・`<script>` なし。API は `default-src 'none'; frame-ancestors 'none'`。iframe は `/settings`・`/users/A`・`/terms`・`/` の 4 つが `ERR_BLOCKED_BY_RESPONSE`、埋め込みだけ表示。例外: `/API/v1/me`（大文字）の JSON 404 にはアプリ用 CSP が付く（F-17。無害） |
| V-42 | OK | 表示名に `<script>alert(1)</script>`、`"><img src=x onerror=alert(1)>&amp;`、`</title><script>alert(1)</script>` を順に設定。題名・著者に 7 種（上の 3 つ、`javascript:alert(1)`、`<a href="javascript:…">`、テンプレート構文 2 種）、パスキーのラベルに `<img src=x onerror=…>`。公開ページの HTML、埋め込み、SPA（本棚、公開ページ、設定、記録の詳細 3 件）、Intent の URL | HTML・埋め込みに生のタグ・イベント属性は無い。SPA の 6 画面で、注入された `<img>`・インラインスクリプト・`javascript:` のリンクは 0、ダイアログは出ない。Intent は `text=『T0<script>…』を読み終わりました #libx&url=…` のように文面の中の文字列として URL エンコードされる |
| V-43 | OK（L） | CSP 違反・スクリプトのエラー・コンソールのエラーを集めながら、未ログイン 9 画面（非公開の公開ページ、404 の SPA、`/recovery` 単独、未知のパスを含む）、ログイン 6 画面、登録 → 復旧コード → 公開して「最初の本を追加する」、書影が表示される状態 | すべて 0 件。書影は `referrerpolicy="no-referrer"` つきで表示された。本物の Turnstile のウィジェットは未確認（P） |
| V-44 | OK | 上の 3 つの表示名で `/users/X` の `<head>` を確認 | `<title>&lt;script&gt;…</title>`、`content="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&amp;amp; の図書館 \| libx"` のように、属性からも `<title>` からも抜け出さない。`&` は 1 回だけエスケープ |
| V-45 | OK | D1 の `books.cover_url` を許可外の 9 種（別ホスト、http、`cover.openbd.jp.evil.example`、ユーザー情報つき、ポートつき、`javascript:`、スキーム相対、属性破り、`data:`）に書き換え、公開 JSON・埋め込み・SPA（本棚、記録、公開ページ）を表示 | 公開 JSON・埋め込み・SPA のどこにも出ない（`<img>` にならない）。許可ホストの書影は出力され `referrerpolicy="no-referrer"`。なお本人用の `/me/readings` は D1 の値をそのまま返す（F-19。画面は表示しない） |
| V-46 | OK（L） | `/assets/` の JS・CSS（4 ファイル）、存在しないアセット、`/_headers`。`apps/web/dist` を一覧 | 実在するアセットに `nosniff`、`default-src 'none'; img-src 'self'; style-src 'self'; sandbox`、`CORP: same-origin`。存在しないアセットは本文なしの 404。`/_headers` は SPA の HTML（ファイル自体は配信されない）。`dist/assets/` に HTML・SVG は無い |
| V-47 | OK（残り: F-15、F-16） | `PATCH /me` で拒否されるべき 44 種と、受理されるべき 9 種。ラベル・題名・著者でも 4 種 | 拒否: U+202E、U+200B、改行、タブ、`libx 運営`、`公式`、`サポート`、`Admin`、`OFFICIAL`、`lib‍x 運‍営`、`l͏ibx`、`a︎dmin`、全角 `ｌｉｂｘ`、`𝐥𝐢𝐛𝐱`、`ｻﾎﾟｰﾄ`、**空白を挟んだ `l i b x` と `運　営`**、NBSP・U+2800・結合文字・ソフトハイフンを挟んだもの、`Ⅼibx`、U+3164、U+2800、U+115F、U+FFA0、U+E000、U+FFFE、U+10FFFF、タグ文字、LRI、U+180E、U+2028、`a`+U+0301×400、`読`+結合×1,800、結合文字 5 個、単独の ZWJ、文字の後の異体字セレクタ、仮名の後の IVS、家族の絵文字×50（UTF-16 550）、51 書記素、空、空白だけ → すべて 422。受理: 家族の絵文字、`❤️`、`1️⃣`、IVS つきの漢字、結合文字 4 個、50 書記素、肌色、国旗、`<>"'&` → すべて 200。ラベル・題名・著者も同じ文字の規則（語の制限は題名・著者に無い）。残る回避は F-15・F-16 |
| V-48 | OK | `/api/v1/xxx`（GET・POST・PUT・DELETE）、`/api`、`/api/`、`/api/v2/me`、`/API/v1/me` | すべて JSON の 404（`index.html` ではない） |
| V-49 | OK（L） | `Origin: https://evil.example` で公開 JSON（200 と 404）、`/api/v1/me`、`/api/v1/auth/config`、埋め込み | 公開 JSON は 200・404 とも `Access-Control-Allow-Origin: *` で `Allow-Credentials` なし。他は CORS ヘッダなし |

### 3.4 濫用・なりすまし

| ID | 結果 | どう確かめたか | 観測した事実 |
|---|---|---|---|
| V-50 | OK | `username-available` に 24 種、`register/options` に 3 種 | `admin`・`libx`・`api`・`embed`・`security`・`root`・`support`・`users`・`twitter`・`official`・`Admin`・`ADMIN` は reserved、`12345`・`___`・`_abc`・`me`・`x`・`ab`・21 文字・空白入り・全角・ZWSP 入りは invalid。登録も 422。使用中と削除済みの応答は同一 |
| V-51 | OK（L） | `turnstile_token` に `stub:fail`・`hostname=evil.example`・`timeout`・`http-error`・`internal-error`・未知の値、トークン無し・空・5000 文字。規約の版違い。`TURNSTILE_EXPECTED_ACTION=register` で起動し直し、`stub:action=login`・`stub:action=`・action なし・`stub:action=Register`・`stub:action=register`。I-13 は production 相当の設定で起動し直して確認（V-70 の行） | 失敗系はすべて 422（`turnstile_failed`）でフロー Cookie を発行しない。版違いは 422 `outdated`。期待アクションが `register` のとき、`login`・空・action なし・大文字違いは 422、`register` だけ 200。local の既定（期待アクションが空）では `stub:action=login` も 200（設計どおり照合を省略）。`TURNSTILE_EXPECTED_ACTION` が空の production 設定では全リクエストが 500（理由 `missing_TURNSTILE_EXPECTED_ACTION`）、期待ホスト名が `example.com` でも 500 |
| V-52 | OK（L） | アプリの削除（`DELETE /me`）と runbook の削除 SQL の後に、D1 の全表を元のユーザー ID で検索。同じ名前で再登録 | users・passkeys・sessions・recovery_codes・readings・手入力本・`user:` のカウンタは 0 行。`retired_usernames` の列は `username` だけ。共有カタログの本は残る。再登録は 409。残るのは `ip:`（日替わり HMAC）のカウンタと `consumed_challenges`（ユーザーに結び付かない） |
| V-53 | OK | 同じ名前の同時登録 5 件 × 3 回、削除と同名の登録の同時実行 × 3 回。統合テスト SEC-11（11 件）の成功を確認 | 同時登録は毎回 201 が 1 件だけ（他は 409）。削除と同名登録は毎回 204 / 409 で、同名のユーザーは 0 |
| V-54 | OK | local の D1 に runbook 6.2 の SELECT → UPDATE（公開停止）と、削除の SQL を `wrangler d1 execute` で実行 | 公開停止の後、6 経路すべて 404 で、本人は設定から公開に戻せる。削除の後も 6 経路 404、古いセッションは 401、持ち主のいない行は 0、墓標に入り再取得できない |

### 3.5 費用・可用性

| ID | 結果 | どう確かめたか | 観測した事実 |
|---|---|---|---|
| V-60 | OK | 全表の内容（行数だけでなく全列）を前後で比較。間に `login/options`×5、`register/options`（不合格・合格）、失敗する `login/verify`×3（未知の credential、別オリジン、他人の userHandle）、失敗する `register/verify`、誤った復旧コード×2、セッションなしの reauth・logout、重複チェック、config、公開系・HTML・`/og`・`/readyz` の 14 経路、偽のセッション Cookie で `/me` と書誌 | 全表が完全に不変 |
| V-61 | OK | 登録 + ログイン 21 回 | 有効なセッションは 20（D1 も 20）、登録時のセッションは 401 |
| V-62 | OK（注記: F-20） | `readings_total` を 3,000 / 2,999 にして作成。手入力本を D1 に 3,000 行入れて作成。`reading_write` を 300 にして作成・更新・削除。パスキーを 11 個追加。公開一覧の `EXPLAIN QUERY PLAN`。統合テストの rows_read（verified-facts 23・34） | 3,000 で 409 `reading_limit_reached`、2,999 で 201（件数は数え直される）。手入力本 409 `book_limit_reached`。日次は 3 操作とも 429（`Retry-After` は次の UTC 0 時まで）。パスキー 11 個目は 409。公開一覧は `readings_public` インデックスで引き、一時 B-tree なし |
| V-65 | OK | 同じ利用者で検索を 40 回/分。日次カウンタを 299 にして 2 回、続けて ISBN 取得 | 31 回目から 429（10 回、`Retry-After: 60`）。300 回目 200、301 回目 429、ISBN 取得も 429（枠が共通） |
| V-66 | OK（L の範囲） | スタブの失敗（`stub:error`、`9780000000019`）と 0 件（`stub:empty`）。`fetch-limited.ts` を読む | 検索・ISBN とも 502、0 件は 200。`AbortSignal.timeout(5000)`、1MB、`redirect: "manual"` をコードで確認。遅延・巨大・実体参照は統合テストと単体テストの成功で確認（実時間の 5 秒は未再現） |
| V-67 | OK（L） | `CF-Connecting-IP` 固定で `X-Forwarded-For`・`X-Real-IP`・`True-Client-IP` を毎回変えて 70 回。同じ /64 の中で末尾を変えて 70 回、インタフェース ID 全体を変えて 70 回、表記揺れ（大文字・0 埋め）、IPv4 と IPv4 射影。別の /64 から 70 回（陽性対照）。同じ /64 の別アドレスから 7 件登録 | 429 はそれぞれ 40・40・40・40・40 回。別の /64 からは 0 回。登録は 5 件成功、6・7 件目は 429（I-02 修正）。なお `CF-Connecting-IP` が無いと全員が同じキー `unknown` を共有する（本番で必ず付くかは P、U-13） |
| V-68 | OK | (1) `Sec-Fetch-Site: cross-site` と `same-site` で書誌 2 種・`/me`・`/me/export`・`/auth/config`・`/auth/username-available`。HEAD も。(2) ブラウザで、別サイト（127.0.0.1）のページのリンクから lookup・search へ遷移 | (1) 12 通りと HEAD すべて 403 `origin_mismatch`。`same-origin`・`none`・ヘッダなしは 200。公開 JSON は cross-site でも 200。(2) 2 回とも 403。前後で日次枠と `books` の行数は不変。アドレスバーから直接は 200（I-10 修正） |
| V-69 | OK | 同じセッションで `PATCH /me`、`PATCH /me/passkeys/{id}`、`POST /me/passkeys/options`、`DELETE /me/sessions`、`DELETE /me/sessions/{id}` を各 45 回 | 各ルートとも 21 回目から 429（25 回、`Retry-After: 60`）（I-14 修正） |

### 3.6 スタブ・ビルド

| ID | 結果 | どう確かめたか | 観測した事実 |
|---|---|---|---|
| V-70 | OK（L。手順を訂正） | (1) 設定を変えて起動し直す: `ENVIRONMENT` を `staging`・`Local`・空文字、production で http の許可オリジン、production で期待アクションが空・期待ホスト名が `example.com`、鍵の共有・短い鍵、正しい production 設定（陽性対照）。(2) `apps/api/dist/index.js` と `.map` を検査。(3) `wrangler deploy --dry-run --env local` の出力に同じ検査（陽性対照） | (1) 不備はすべて全リクエスト 500 で、ログに理由コード（`unknown_environment` など）。正しい production 設定は 200。(2) production: `__LIBX_STUB_MARKER__` 0、`stub:` 0、`function createStub` 0、ソースマップの `sources` に `external/stubs/` 0。**ただし `createStub` の文字列は 1 件ある**（`if (false) { … return createStubExternalServices(env); }` の呼び出しだけが残る。定義は無い）。(3) local: 目印 1、`stub:` 10、`function createStub` 4、`sources` にスタブ 5 ファイル → 検出できる。v0.3 の「`createStub` で始まる関数名が無いこと」は production でも 1 件ヒットするので、手順を「`function createStub` の定義が無いこと」に直した |
| V-71 | OK | `apps/api/src` を `test`・`stub`・`bypass`・`fake`・`mock`・`debug`・`e2e`・`process.env`・特定ヘッダで検索し、該当箇所を読む | 条件分岐は `resolve.ts` の `__LIBX_STUBS__ && ENVIRONMENT === "local" && EXTERNAL_STUBS === "1"` だけ。他の一致は正規表現の `.test(` とコメント。`apps/web/src` も同様（テスト用ハーネスはテストからだけ） |
| V-72 | OK | `__LIBX_SERVER_ONLY__` を数える。Web のバンドルをサーバーの語で検索 | Web 0 件、Worker 1 件（陽性対照）。Web にある `recovery_codes` などは共有スキーマのキー名で、サーバーのコードではない |
| V-73 | OK（L） | `dist/assets` のハッシュの無いファイルを一覧し、`Cache-Control` と参照元を確認 | ハッシュの無いのは `embed.css` と `legal.css`。どちらもファイル自体は `immutable` のまま、参照は `?v=<内容の SHA-256 の先頭12桁>`（埋め込み `/assets/embed.css?v=fdd6d50d46ef`、規約 `/assets/legal.css?v=fa59d9b70caa`）。`verify:build` も版と内容の一致を検査している（W-04 修正） |

### 3.7 CI/CD・運営者（L で確かめられる部分）

| ID | 結果 | どう確かめたか | 観測した事実 |
|---|---|---|---|
| V-84 | OK | `check-lockfiles.ts` をスクラッチパッドに複製し、`package-lock.json` の `node_modules/react` を 4 通りに改ざんしたコピーで実行 | 改ざんなしは合格。名前の差し替え（`evil-react-typo`）、版違い、別のレジストリ、sha1 の integrity はすべて失敗（W-02 修正）。ルートと `deploy/` の wrangler の版の一致も検査している（W-13） |
| V-85 | OK（L） | `package.json`、ロックファイル、`npm audit`、ワークフロー、Dependabot を読む | 主要な依存は完全一致で固定（hono 4.13.23、@simplewebauthn/server 14.1.0、fast-xml-parser 5.12.1、drizzle-orm 0.45.4、zod 4.6.7、@hono/zod-validator 0.9.1）。本番依存の既知の脆弱性 0。CI に週次の `schedule`（月曜）があり、CodeQL も追加された。Dependabot は hono・@simplewebauthn・drizzle・wrangler・zod をグループから外している。wrangler はルートと `deploy/` で 4.169.1 |
| V-86 | OK（L） | `git ls-files --others --exclude-standard`（283 ファイル）を複製して `gitleaks dir`。秘密の形・ローカルパス・メールアドレスで grep。無視されているファイルを一覧 | gitleaks は no leaks。grep の該当は Action の SHA と、コメント中の `/Users/alice` などの例だけ。`.dev.vars` は存在せず Git 管理外の設定。`e2e/.state/`・`screenshots/`・生成物は無視されている。コミット履歴は 0 件なので全履歴の検査は P |
| V-89 | **NG（F-18）** | runbook 6.2・6.4・6.5 の SQL を local の D1 に実行し、効果を API で確認 | SQL はすべて意図どおりに効いた（公開停止、削除、全セッション失効でパスキーは残り再ログイン可、書影の削除で ISBN 取得でも戻らない）。ただし 6.5（書影の削除）に実行前の `SELECT` が無い。また local の `wrangler d1 execute` の出力には影響行数が出ない |
| V-90 | OK（L） | 詳細表示で全テストを実行し、SEC-xx を数える | SEC-01〜SEC-22（ルートと workerd）と SEC-E1〜E3（E2E）がすべて実行され成功。失敗・スキップ 0 |
| V-91 | **NG（オーナー作業待ち）** | 規約・プライバシーポリシーを読み、実機で観測した Cookie・保存データ・削除後に残るもの・外部送信先・上限と照合 | 内容は実装と一致した（Cookie は 2 つだけで属性・期限も記載どおり、Web Storage 未使用、外部ホストは登録画面の Turnstile と書影だけ、X は押したときだけ、利用回数は利用者ごと・登録は IP の日替わり HMAC、削除後は墓標だけ、上限 3,000・3,000・300・300・20・10）。**ただしプレースホルダ（`{{OPERATOR_NAME}}`、`{{CONTACT_EMAIL}}`、`{{EFFECTIVE_DATE}}`、`{{JURISDICTION_COURT}}`）が未置換** |

---

## 4. 見つけた問題（重要度順）

中以上の問題は無かった。番号は SECURITY.md 7章の F-15 以降に対応する。

### F-15（軽微、新規）1 書記素に数えられる長い ZWJ 連鎖・Mc の連続で、長さの上限が見た目に効かず、公開ページの見出しが横にはみ出す

- 場所: `packages/shared/src/text.ts`（長さは書記素で数え、生の長さは表示名 400・題名 2,000）、公開ページの見出しの CSS
- 再現:
  1. `PATCH /api/v1/me` に `{"display_name": "👨" を ZWJ（U+200D）で 130 個つないだ文字列, "profile_visibility": "public"}`（UTF-16 で 389 単位、1 書記素）→ 200
  2. `/users/{名前}` を幅 1280 と 390 で表示する → `h1` の幅が 4,421px / 3,120px になり、ページ全体に横スクロールが出る（`document.documentElement.scrollWidth` 4,565 / 3,136）
  3. 題名でも `ा` + U+0BBE（Mc）× 1,990（1 書記素）や、結合文字 4 個 × 200 書記素が 201 で保存できる
- 影響: 表示の崩れだけ。ナビゲーションやフッターの libx のリンクには重ならなかった。埋め込みは要素ごとに切り詰められ、はみ出さなかった。情報の漏洩・スクリプトの実行は無い。「表示名は 50 文字まで」という規則が、見た目の長さとしては効かない。
- 推奨: 1 書記素あたりのコードポイント数（または UTF-16 単位数）に上限を置く（例: 絵文字の ZWJ 連鎖でも実在の最長は 10 前後）。Mc（Spacing Mark）も結合文字の数に含める。あわせて、公開ページの見出しに `overflow-wrap: anywhere` が効かない場合の切り詰め（`overflow: hidden` と `text-overflow`）を入れる。

### F-16（軽微、新規。受容の候補）表示名の禁止語は、見える区切り・同形異字・旧字で回避できる

- 再現: `PATCH /api/v1/me` の `display_name` に `lіbx`（キリル文字 і U+0456）、`libх`（キリル文字 х）、`運・営`、`l.i.b.x`、`運營`（旧字）を入れる → すべて 200
- 影響: 「libx 運営」に見える名前で、OGP・公開ページ・埋め込みに表示できる（T-36）。api.md 3.2 の規則が対象にしているのは「見えない文字・結合文字・空白を挟んだ回避」で、これは設計の範囲外。I-01・I-05 の修正は効いている（V-47）。
- 推奨: 受容するなら AR-06（ASCII 内の紛らわしいユーザーネーム）と同じ扱いで 6.1 に記録する（SECURITY.md では AR-17 として受容候補に記載した）。対策するなら、UTS #39 の confusables による骨格（skeleton）で比較する、区切りに使われやすい記号（`・`、`.`、`-`、`_`）を禁止語の照合の前に取り除く、旧字・異体字を禁止語に足す。

### F-17（情報、新規）公開ページのパスの揺れが一部残る

- 再現（すべて未ログインの GET）:
  - `/embed/Users/{名前}` → JSON の 404（`X-Robots-Tag: noindex` つき）。`/Embed/users/…` と `/EMBED/Users/…` は 308 で直る
  - `/users/{名前}//` → JSON の 404
  - `/%55sers/{名前}` → 308 で `/usersrs/{名前}` へ（`pageHandler` が、デコード後のパスの長さで元のパスを切っている）。行き先は自分のオリジンの `/users…` で始まるので、外部への遷移にはならない
  - `/API/v1/me` → JSON の 404 だが、CSP はアプリ用（API 用ではない）
- 影響: 情報の漏洩・noindex の欠落は無い。I-16 の主な経路（末尾スラッシュ、`/Users/…`）は直っている。
- 推奨: 直すなら、`/embed/*` の未定義パスも大文字小文字を畳んで 308 にする。`pageHandler` のリダイレクト先は `c.req.path`（デコード後）から作る。

### F-18（軽微、新規。V-89 NG）runbook の書影の削除の手順に、実行前の確認が無い

- 場所: `docs/runbook.md` 6.5
- 内容: 6.2 は `SELECT` で対象を確かめてから `UPDATE` するが、6.5 は `UPDATE books … WHERE isbn13 = '978...'` だけで、ISBN を打ち間違えても気づけない。また、local の `wrangler d1 execute` の出力には影響行数（`changes`）が出ない（本番の `--remote` で出るかは未確認）。
- 推奨: 6.5 の前に `SELECT id, title, cover_url FROM books WHERE isbn13 = '…'` を置く。6.4 にも `SELECT count(*) FROM sessions` を置き、実行後に同じ `SELECT` で結果を確かめる手順にする。

### F-19（情報、新規）本人用の記録の API は、D1 の書影 URL を検証せずに返す

- 再現: D1 の `books.cover_url` を `https://evil.example/x.png` などに書き換え、`GET /api/v1/me/readings/{id}` → `cover_url` がそのまま返る。公開 JSON・埋め込み・SPA の表示では除かれる（V-45 は OK）。
- 影響: D1 を直接書き換えられる者にしか作れない状態で、画面は `safeCoverUrl` で表示しないので、実害は無い。
- 推奨: 多層防御として、`/me/*` の応答を組み立てるときにも `safeCoverUrl` を通す。

### F-20（情報、新規）公開 API のカーソルは OFFSET 方式なので、細工したカーソルで 1 回の読み取り行数が増える

- 内容: I-09 の修正で、公開 API のカーソルは `[sort_key, その日付で読み飛ばす件数]` になり、SQL は `OFFSET`。件数は 0〜3,000 を受け付けるので、同じ日付の公開記録が多い利用者に対して大きな件数のカーソルを送ると、1 回で最大「件数 + limit」行（約 3,100 行）を読む。
- 影響: 上限は記録数の上限（3,000）で抑えられ、IP 単位の 120 回/分の制限もある。V-62 の「1 回の表示で limit 程度」は、通常の表示では成り立つが、細工したカーソルでは成り立たない。
- 推奨: 直す必要は薄い。受容するなら V-62 の注記のままでよい。

---

## 5. 未実施の項目と理由

| 項目 | 理由 |
|---|---|
| P のみの項目: V-33、V-55、V-63、V-64、V-80、V-81、V-82、V-83、V-87、V-88、V-92 | production でしか確かめられない（今回の対象外）。SECURITY.md 5.8 に初回デプロイ時の手順として整理した |
| L/P の項目の P の部分: V-01、V-02、V-05、V-06、V-08、V-13、V-16、V-23、V-26、V-30、V-34、V-40、V-41、V-43、V-46、V-49、V-51、V-52、V-67、V-73、V-85、V-86、V-90、V-91 | 同上 |
| V-66 の実時間の 5 秒タイムアウト、巨大な応答、実体参照 | スタブで再現できない。統合テスト（`apps/api/test/books.test.ts`）と単体テスト（`books-parse.test.ts`）の成功と、コードの `AbortSignal.timeout(5000)` で確認した |
| I-15 の競合の再現 | 2 つのログインを同時に送ったが、処理が実際に重なったかは制御できない。4 回の試行で保存値が小さい値に戻ることは無く、コードは `max(counter, ?)` |
| V-70 の「`EXTERNAL_STUBS=0` で本物の外部サービスになること」 | 本物の openBD・NDL・Turnstile に通信してしまうため実行しなかった。コード（`resolve.ts`）と、production 設定で起動した Worker がスタブを使わない作りであることの確認にとどめた |

---

## 6. 実装レビュー指摘の修正確認

32 件すべて、修正または対応を確認した。挙動を実機で再試行したのは 24 件（I-01〜I-16、W-01〜W-04、W-08〜W-10、W-13。I-15 は観測とコード）。W-05・W-06 はテストのコードと E2E の合格（W-06 は V-43 を手でも確認）、W-11・W-12・W-14 はコードと YAML、W-07・W-15 は文書化による対応、W-16 は確認のみ。

| 指摘 | 結果 | 確認した検証項目・方法 |
|---|---|---|
| I-01 禁止語の見えない文字による回避 | 修正を確認 | V-47（`lib‍x 運‍営`、`l͏ibx`、`a︎dmin` が 422） |
| I-02 IPv6 /64 | 修正を確認 | V-67（/64 内 70 回で 429 が 40 回、登録 6 件目から 429） |
| I-03 スタブの目印 | 修正を確認 | V-70（local バンドルに目印 1 件、`verify:build` の陽性対照が ok） |
| I-04 通常セッションからのパスキー追加 | 修正を確認 | V-34（API を直接叩いて、options・verify とも 403 `reauth_required`） |
| I-05 空に見える名前・結合文字・私用領域・非文字 | 修正を確認（残り F-15） | V-47 |
| I-06 手前で弾かれた verify のフロー Cookie | 修正を確認 | V-35（422・400・401・429 のすべてで削除） |
| I-07 UTF-16 400 超の表示名 | 修正を確認 | 家族の絵文字×37（UTF-16 407）は `register/options` で 422、×36（396）は登録まで 201 |
| I-08 既存の credential ID での登録が 500 | 修正を確認 | 同じ鍵で 2 回目の登録 → 401（500 にならない。`unhandled_error` のログも無い） |
| I-09 公開カーソルの内部 ID | 修正を確認（注記 F-20） | V-04、V-07 |
| I-10 書誌の GET の他サイトからの呼び出し | 修正を確認 | V-68（ヘッダとブラウザの両方） |
| I-11 日付の範囲 | 修正を確認 | `0001-01-01`、`1899-12-31`、`9999-12-31`、明後日 → 422。`1900-01-01`、明日 → 201。`started_on=0001-01-01` → 422 |
| I-12 WebAuthn の例外メッセージのログ | 修正を確認 | V-13（L）（分類コードだけ） |
| I-13 production で期待アクションが空 | 修正を確認 | V-51・V-70（全リクエスト 500） |
| I-14 書き込みルートのレート制限 | 修正を確認 | V-69 |
| I-15 カウンタの上書き | 修正を確認（コードと観測） | `repo/passkeys.ts` が `max(counter, ?)`。同時ログイン 4 回で値は戻らない |
| I-16 末尾スラッシュ・大文字 | 修正を確認（残り F-17） | V-16 |
| W-01 CSPT | 修正を確認 | V-14 |
| W-02 ロックファイルの名前の取り違え | 修正を確認 | V-84 |
| W-03 公開設定の即時保存 | 修正を確認 | V-15 |
| W-04 `embed.css` の immutable | 修正を確認 | V-73 |
| W-05 E2E シナリオ 9 がサーバーの拒否を見ていない | 修正を確認 | `e2e/tests/journey.spec.ts` が `register/options` を直接呼んで 409 `username_unavailable` を確かめている（E2E 合格） |
| W-06 SEC-E3 の監視漏れ | 修正を確認 | `e2e/tests/fixtures.ts` が全コンテキストに自動で監視を付け、書影も route で返す。加えて V-43 を手で確認 |
| W-07 E2E の Worker が本番のバンドルでない | 対応を確認（文書化） | quality.md に実態を明記。本番のバンドルは `verify:build` と CI の `deploy-check`（`--no-bundle --dry-run`）で検査。V-70 で直接調べた |
| W-08 正規化していない遷移先 | 修正を確認 | V-32（`/.//evil.example` などは拒否され `/` へ） |
| W-09 Zalgo | 修正を確認（残り F-15） | V-47（結合文字 5 個以上は 422） |
| W-10 復旧コードの画面から離れられる | 修正を確認 | V-36 |
| W-11 ログアウトの失敗が表示されない | 修正を確認（コード） | `Layout.tsx` が `onLogoutError` で表示する（通信失敗の実機確認はしていない） |
| W-12 ISBN の無い候補を選ぶだけで手入力本ができる | 修正を確認（コード） | `AddBook.tsx` は「下書き」を作り、記録の登録時に `POST /books` する |
| W-13 週次の監査・CodeQL・wrangler の版 | 修正を確認 | V-85（`schedule`、`codeql.yml`、版の一致の検査） |
| W-14 デプロイのトークンの渡し方 | 修正を確認（YAML） | `deploy.yml` はトークンを wrangler を呼ぶ 4 つのステップの `env` にだけ置き、スモークテストには渡さない。実際の実行ログは P（V-92） |
| W-15 lefthook がステージしていない内容を見る | 対応を確認 | `biome check --staged` に変更。作業ツリーを読む点はコメントで明記し、CI を最終の防御とした |
| W-16 その他（タブの題名、許可ホストの二重定義、背表紙） | 確認のみ | 非公開の記録の題名がタブの題名になる挙動は残っている（一般的な挙動で、受容可） |

---

## 7. 公開前にオーナーが判断・作業すべきこと

1. **作業（必須）:** runbook 1 章のチェックリスト。特に、規約・ポリシーのプレースホルダ 4 種の置換（V-91）、D1 の ID と Turnstile のサイトキーの置換、Workers Secret 3 つ（別の値、32 文字以上）、Cloudflare の請求通知と WAF ルール、GitHub のブランチ保護・Environment・secret scanning。`npm run verify:build -- --release` が合格すること。
2. **初回デプロイ後・告知前（必須）:** SECURITY.md 5.8 の P 段階の手順を上から実行し、結果を 5 章に記入する。
3. **判断（必須）:** オーナー承認待ちの受容リスク AR-03（CI トークン）、AR-05（復旧コードの盗難）、AR-10 の請求時の扱い、AR-11（支出の上限が無い）。
4. **判断（任意）:** F-16（同形異字による禁止語の回避）を受容するか、対策を依頼するか。F-15・F-17〜F-20 を告知前に直すか、後に回すか（いずれも軽微か情報）。
5. **runbook の修正の依頼:** F-18（6.5 に事前の `SELECT` を足す）。

---

## 8. 再確認（F-15・F-17・F-18・F-19 の修正、2026-12-01）

実装担当が F-15・F-17・F-18・F-19 を修正した（F-16・F-20 は受容候補のまま未対応）。報告を鵜呑みにせず、最終のツリーで全検証コマンドを実行し直し、4 件の修正を実機で確かめた。あわせて、前回の主な HTTP の検証一式を流し直して退行を調べた。アプリのコード・設計書・テストは変更していない。コミット・push・デプロイはしていない（依頼の中に「デプロイ」という語があったが、指示は「デプロイしない」で、オーナー作業も未了のため行っていない）。起動したサーバーはすべて止めた。

### 8.1 総評: 条件付きで公開可（変わらず）

- 4 件の修正は、前回の入力での再試行と、修正が作りうる新しい穴の確認の両方で、効いていることを確かめた。新しい穴は見つからなかった。
- L 段階の集計は **64 件中 OK 63、NG 1**（V-91 規約のプレースホルダ未置換。オーナー作業）。V-89 は OK になった。
- 新しい所見は F-21（情報。E2E のテスト環境を同時に2つ動かすと壊れる。アプリの欠陥ではない）だけ。
- 公開の条件（7章）は、4 と 5 が片付いたことを除いて変わらない。プレースホルダなどのオーナー作業、5.8 の P 段階の検証、承認待ちの受容リスクと受容候補（AR-17・AR-18）の判断が残る。

### 8.2 検証コマンド

| コマンド | 結果 |
|---|---|
| `npm run check` | 合格 |
| `npm test` | 合格（480 → 489 件） |
| `npm run test:workers` | 合格（604 → 611 件） |
| `npm run build` | 合格 |
| `npm run verify:build` | 合格（16 項目 ok、プレースホルダの warn は前回と同じ） |
| `npm run check:sec-tests -- --require-empty` | 合格（25 ID、保留 0） |
| `npm run e2e`（単独で 3 回続けて実行） | **3 回とも 35 件すべて成功**（25.9 秒・25.8 秒・25.6 秒） |

### 8.3 E2E の不安定さの調査

実装担当の報告: 最初の 2 回が失敗し、3・4 回目で通った（`ERR_NETWORK_IO_SUSPENDED`、Turnstile のトークン取得失敗、`register/options` の 500（workerd の `internal error`）、トレースファイルの ENOENT）。

1. **単独では再現しない。** 3 回続けて全件成功した。
2. **2 つを同時に動かすと再現する。** `E2E_PORT=8787` と `8788` で 12 秒ずらして同時に実行すると、先に動いていた側で `{"event":"unhandled_error","error_message":"internal error; reference = …"}` の 500（`POST /api/v1/auth/recovery`、`GET /api/v1/auth/username-available`）が出て 2 件失敗した。両方の実行で、トレースファイルの ENOENT（`e2e/test-results/.playwright-artifacts-0/traces/…`）も出た。
3. **原因を切り分けた。** 自前の 2 台のサーバーで同じ流れを再現した。
   - 動いているサーバーの状態ディレクトリを消すだけでは、読み書きとも成功した。
   - 2 台目が状態ディレクトリを作り直してマイグレーションを当て、同じディレクトリで workerd を起動するだけでも、1 台目は成功した。
   - **2 台目が D1 に書き込んだ後、1 台目の書き込みは `500, 401, 500, 401, 500, 401`**（登録の verify が 500、ログに同じ `internal error`）になった。
   - したがって原因は、`scripts/e2e-server.ts` が固定の `e2e/.state` を毎回消して作り直すことと、Playwright の `outputDir`（`e2e/test-results`）が固定であること。2 つの実行が同じディレクトリを共有して壊し合う。
4. **`ERR_NETWORK_IO_SUSPENDED` は OS のスリープで説明できる。** 電源ログ（`pmset -g log`）によると、この端末は 10:57〜11:00、11:09〜11:15、11:22〜11:28（JST）に蓋を閉じたスリープに入っていた。Chrome はスリープ中にネットワークの入出力を止め、このエラーを出す。E2E は Turnstile のテスト用ウィジェットを `challenges.cloudflare.com` から実際に読み込むので、スリープや回線の状態でトークンの取得にも失敗しうる（今回は再現していない）。
5. **アプリが本番で 500 を返しうるか:** この 500 は、ローカルの D1 のファイルを 2 つの workerd が共有したときにだけ起きた。アプリは例外を捕まえて `unhandled_error` を記録し、汎用の 500 を返している（詳細は漏らしていない）。本番の D1 はこの形で共有されないので、アプリの欠陥とは判断しない。
6. 所見 F-21（情報）として記録した。直すなら、状態ディレクトリと `outputDir` を実行ごとに分ける（`E2E_PORT` や乱数を名前に入れる）か、二重起動を検出して止める。それまでは E2E を同時に動かさない。

**私の再確認の中でも、スリープが結果に影響した例があった。** 回帰の実行中（11:38〜11:53 JST）に端末がスリープしたため、`t-headers` の V-69 で、`POST /me/passkeys/options` が 45 回すべて 403 になった（429 が 0 回）。サーバーのリクエストログで 403 の連続を確認した。D1 で見た利用者の認証時刻は 02:37:32（UTC）で、スリープをはさんで 10 分を超えてから呼んだので、`403 reauth_required` は正しい挙動。同じ順序（前の 2 ルートを 45 回ずつ、各 61 秒の待ち）で取り直すと、20 回成功・25 回 429 で、制限は効いていた。

### 8.4 修正の確認

| 所見 | 結果 | どう確かめたか | 観測した事実 |
|---|---|---|---|
| F-15 | **修正を確認** | `PATCH /me`（表示名）と `POST /books`（題名）で 39 種を送信。上限を超える値を D1 に直接入れ、公開ページ・埋め込み・本棚・記録の詳細 2 件・設定を、幅 1280 と 390 のブラウザで表示 | ZWJ 130 連結と `ा` + U+0BBE × 1,990 は 422。境界: `👨🏻` を ZWJ で 5 個（UTF-16 24）は 200、6 個（29）は 422。`👨` 8 個（23）は 200、9 個（26）は 422。Mn 4 は 200・5 は 422。Mn 4 + Mc 4 は 201・Mc 5 で 422。Mc 8 は 201・9 は 422。Me 5 は 422。通るべきもの（すべて 200/201）: 濁点の結合文字（NFD）、半角カナの濁点、ハングル（通常・NFD・古ハングルの字母）、ヒンディー、サンスクリットの結合（virama 4）、タミル、ベンガル、タイ、チベット、ミャンマー、アラビア（母音記号）、ヘブライ（点つき）、ベトナム語（NFD）、家族（肌色なし・肌色 4 つで 19 単位）、キス（肌色 2 つ）、握手、手をつなぐ人、国旗、虹とトランスジェンダーの旗、キーキャップ、肌色、IVS つき漢字。50 書記素は 200・51 は 422。既存の上限超えデータ: 12 画面とも横スクロールなし。見出しは 2 行目以降を切り詰め、題名は省略記号になり、他の要素に重ならない |
| F-17 | **修正を確認** | 前回の入力に加えて、生のパスを送れるクライアント（Node の `http`、`nc`）で 29 種の攻撃パスを送信。公開・非公開・不存在の名前で、5 種の揺れの 308 の応答を、名前を置き換えて比較 | `/embed/Users/x` は `/embed/users/x` へ、`/users/x//` は `/users/x` へ、`/EMBED/USERS/x/?view=reading` は `/embed/users/x?view=reading` へ 308（クエリは保持）。`/%55sers/x` は JSON の 404（誤った行き先へ送らない）。`/API/v1/me` は JSON の 404 で `default-src 'none'; frame-ancestors 'none'`。`/Users`（名前なし）・`/Embed`・`/embed/Users` は 404。`//evil.example/`、`/\evil.example/`、`/Users//evil.example`、`/Users/\evil.example`、`/Users/%2F%2Fevil.example`、`/Users/%5C%5Cevil.example`、`/users/x//evil.example`、`/Users/x/..//evil.example`、`/Users/https:%2F%2Fevil.example`、`/Users/@evil.example` ほか: `Location` は常に `/users/` か `/embed/users/` で始まる同一オリジンのパスか、404。`/Users/x%0d%0aSet-Cookie:%20a=b` は `Location: /users/x%0d%0aSet-Cookie:%20a=b`（エンコードされたまま。生の応答で `Set-Cookie` などのヘッダは増えない）。308 は存在を引かずに返すので、公開・非公開・不存在で応答は名前を除いて同一。参考: `/%55sers/x` と `/Users` の JSON 404 にはアプリ用 CSP が付く（無害） |
| F-18 | **修正を確認** | runbook 6.2（SELECT → UPDATE → SELECT と公開 JSON の 404、削除前の件数 → 削除 → 件数 0 と墓標 1 行）、6.4（件数 → 削除 → 0）、6.5（SELECT → UPDATE → SELECT）、6.6（SELECT → 削除 → 0 行）を、local の D1 に `wrangler d1 execute --json` で順に実行 | どの手順も、書いてあるとおりの結果が SELECT で確かめられた（例: 6.2 の削除前は `{"readings":1,"manual_books":1}`、6.4 は 17 → 0、6.5 は書影ありの 1 行 → `cover_url` が空・`fetched_at` が 2099 年） |
| F-19 | **修正を確認** | D1 の `books.cover_url` を許可外の 17 種に書き換え、本人用の一覧・詳細・更新・作成、ISBN 照会、エクスポート、公開 JSON、埋め込みを確認。作成・更新は書き込みの制限に当たらないよう、別の利用者で 5 種を取り直した | 許可外（別ホスト、`http:`、`cover.openbd.jp.evil.example`、ユーザー情報・ポートつき、`javascript:`、`JAVASCRIPT:`、先頭に空白のある `javascript:`、`data:` 2 種、スキーム相対、`cover.openbd.jp@evil.example`、`vbscript:`、`file:`）は、どの応答にも出ない。許可ホスト上の 3 種（`"` を含む、大文字のホスト、`..` を含む）は、`new URL()` で正規化された `https://cover.openbd.jp/…` として出る（`"` は `%22`。埋め込みの属性からは抜け出さない）。エクスポートには書影の項目自体が無い。許可ホストの書影は返る（陽性対照） |

### 8.5 退行の確認

前回の検証一式を、新しい状態のサーバーで流し直した（アカウント A・B・C は作り直し）。

| 検証 | OK | NG | NG の内容 |
|---|---|---|---|
| 公開範囲（V-01〜V-08、V-16） | 69 | 0 | — |
| 認可（V-10〜V-12） | 31 + 4 | 2 | 攻撃者役 C が書き込みの 20 回/分に当たった（前回と同じ）。窓を空けて取り直した V-11 の 4 件は OK |
| 認証（V-20〜V-35） | 80 | 0 | — |
| 文字の規則・I-07・I-08・I-11・I-15 | 68 | 0 | — |
| 注入（V-42、V-44、V-45） | 32 | 3 | 埋め込みのフッターの固定リンク（`/terms`、`/privacy`）を判定式が許していなかった（前回と同じ） |
| ヘッダ・CSRF・CORS・V-68・V-69 | 126 | 2 | `/_headers` が SPA の HTML を返す点の判定式の誤り（前回と同じ）と、V-69 の `passkeys/options`（端末のスリープによる `reauth_required`。8.3 の末尾。取り直しで OK） |
| 削除・上限（V-11・V-52・V-62） | 13 | 0 | — |

文字の規則の参考の入力（同形異字・見える区切り・旧字）は、前回と同じく 200 だった（F-16、受容候補のまま）。

### 8.6 残っているもの

- **NG:** V-91（規約・ポリシーのプレースホルダ 4 種が未置換。オーナー作業）。
- **受容候補（オーナー判断待ち）:** F-16 / AR-17（同形異字などによる禁止語の回避）、F-20 / AR-18（公開カーソルの OFFSET）。
- **承認待ちの受容リスク:** AR-03、AR-05、AR-10 の請求時の扱い、AR-11。
- **P 段階:** SECURITY.md 5.8 の P-01〜P-19 は未実施。
- **情報:** F-21（E2E を同時に動かすと壊れる）。参考として、イングランドなどのサブディビジョンの旗（タグ文字を使う絵文字）は、以前から表示名で 422 になる（タグ文字は Cf として拒否される。セキュリティ上の問題ではない）。
