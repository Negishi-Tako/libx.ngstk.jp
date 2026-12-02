# libx runbook（運用手順とオーナー作業）

- 対象: オーナー（運営者）。本番（`libx.ngstk.jp`、Worker `libx`、D1 `libx-prod`）の操作手順をまとめる
- 前提となる設計: [architecture.md](./design/architecture.md) / [quality.md](./design/quality.md)。実測の記録は [verified-facts.md](./design/verified-facts.md)
- **【未確認】と書いた箇所は、ローカルでしか確かめていないか、公式ドキュメントで確認できていない。** 初回の作業時に結果を確かめ、この文書を直すこと

コマンドは、リポジトリのルートで `npm ci` を済ませたうえで `apps/api` から実行する（`npx wrangler ...`）。本番の D1 に対する操作には必ず `--remote` を付ける（付けないとローカルの D1 に対して実行される）。`--env=""` は「トップレベル（production）の設定を使う」の意味。

**本番の D1 の ID と Turnstile のサイトキーは、リポジトリに載せない**（オーナーの方針。GitHub のシークレットに置き、デプロイジョブが差し込む。1.3）。リポジトリの `apps/api/wrangler.jsonc` の D1 の ID はプレースホルダのままなので、**手元から本番の D1 を操作するコマンド（`wrangler d1 ...`）には、ID を差し込んだ写しを `-c wrangler.prod.jsonc` で渡す**（作り方は 1.7）。

---

## 1. デプロイ前のオーナー作業（チェックリスト）

上から順に行う。1〜9 は architecture.md 12章の作業に対応する。

### 1.1 アカウントの保護（最初に）

- [ ] Cloudflare、GitHub、ドメインのレジストラで、パスキーまたは TOTP の2要素認証を有効にする
- [ ] 各アカウントの復旧コードをオフラインで保管する
- [ ] Cloudflare アカウントのメンバーが自分1人であることを確かめる
- [ ] 共用の端末で `wrangler login` をしていないことを確かめる

### 1.2 Cloudflare

- [ ] `ngstk.jp` が Cloudflare のゾーンとして管理されていることを確かめる。されていなければ移管する（既存のホームページとメールへの影響を先に確かめる）。Workers のカスタムドメインは、Cloudflare 管理外のゾーンには付けられない
- [ ] **Workers Paid プラン**を契約する（月 $5）
- [ ] **請求通知（利用量アラート）**を設定する。Workers Paid には支出の上限が無い（通知が来たときの対応は 6.1）
- [ ] D1 データベースを作る: `npx wrangler d1 create libx-prod`。出力された `database_id` は、**`apps/api/wrangler.jsonc` には書かず**、1.3 で GitHub のシークレット `D1_DATABASE_ID` に登録する（`wrangler.jsonc` はプレースホルダ `REPLACE_WITH_D1_DATABASE_ID` のままにする。書き換えると `verify:build` が失敗する）
- [ ] Turnstile のウィジェットを作る（ホスト名 `libx.ngstk.jp`、モードは Managed）。**サイトキー**は、`wrangler.jsonc` には書かず、1.3 で GitHub のシークレット `TURNSTILE_SITE_KEY` に登録する。**シークレット**は 1.4 で登録する
- [ ] Rate Limiting binding（`wrangler.jsonc` の `ratelimits`）が契約中のプランで使えることを確かめる【未確認】。使えない場合はデプロイが失敗する
- [ ] WAF のレート制限ルールを1つ作る: `/api/v1/auth/*` を IP 単位で粗く制限する（例: 1分あたり 60 リクエストを超えたら 1分間ブロック）。使えるルール数はプランによる【未確認】
- [ ] `ngstk.jp` のゾーンで、`libx.ngstk.jp` に Cloudflare Access や別の Worker のルートが掛かっていないことを確かめる

### 1.3 GitHub

- [ ] 公開リポジトリを作り、`main` にブランチ保護を設定する: 直接 push 禁止、PR 必須、force push と削除の禁止、線形履歴、必須チェック（`check`、`test`、`build`、`deploy-check`、`e2e`、`security`）がすべて成功していること、管理者にも適用
- [ ] secret scanning と push protection を有効にする
- [ ] Actions の設定: 外部の貢献者からのワークフロー実行に承認を要求する（対象は全ての外部協力者）。`GITHUB_TOKEN` の既定の権限を read にする
- [ ] Environment `production` を作る: **Required reviewers に自分**、**Deployment branches は `main` のみ**
- [ ] Cloudflare の API トークンを発行する（1.5）。Environment `production` の**シークレット** `CLOUDFLARE_API_TOKEN` に登録する（リポジトリ全体のシークレットにはしない）
- [ ] Environment `production` の**シークレット**に、次の2つも登録する（リポジトリ全体のシークレットにはしない。**前後に空白・改行・引用符を入れない**）
  - `D1_DATABASE_ID`: 本番の D1 `libx-prod` の ID（小文字の UUID）。`npx wrangler d1 list` か Cloudflare のダッシュボードで確かめられる
  - `TURNSTILE_SITE_KEY`: 本番の Turnstile ウィジェットのサイトキー
  - デプロイジョブは、wrangler を実行する前に、`D1_DATABASE_ID` を成果物の `wrangler.jsonc` に差し込み、`TURNSTILE_SITE_KEY` を Workers Secret としてデプロイと一緒に送る（`scripts/prepare-deploy.ts`、`wrangler deploy --secrets-file`）。どちらかが未設定・形式違い（UUID でない、テスト用のサイトキー、など）なら、「本番の値の差し込みと検査」のステップが、値を含まないメッセージで失敗し、本番には何も送られない
  - **この2つは、秘密にしないと危ない値ではない。** サイトキーは登録画面を開いた全員のブラウザに配られる公開値（`GET /api/v1/auth/config` が返す）で、D1 の ID も、それだけでは D1 にアクセスできない（Cloudflare の API トークンかログインが要る）。シークレットにしているのは「本番の値をリポジトリに載せない」というオーナーの方針のためで、ここを守りの境界として当てにしない
- [ ] Environment `production` の**変数**に `CLOUDFLARE_ACCOUNT_ID` を登録する。任意で `SMOKE_WORKERS_DEV_URL`（`https://libx.<アカウントのサブドメイン>.workers.dev`）と `SMOKE_USERNAME`（公開プロフィールを作った後の自分のユーザーネーム）

### 1.4 Workers Secret

手で登録するシークレットは3つ。値はどこにも書き残さない（紛失したら 5 の手順で作り直せばよい）。4つ目の Workers Secret `TURNSTILE_SITE_KEY` は、手では登録しない（デプロイジョブが、GitHub のシークレットからデプロイのたびに送る。1.3）。

```sh
cd apps/api
openssl rand -base64 32 | npx wrangler secret put FLOW_SIGNING_KEY --env=""
openssl rand -base64 32 | npx wrangler secret put IP_HASH_KEY --env=""
npx wrangler secret put TURNSTILE_SECRET --env=""    # Turnstile のウィジェットのシークレットを貼り付ける
```

- `FLOW_SIGNING_KEY` と `IP_HASH_KEY` は**別の値**にする（同じ値だと、Worker はすべてのリクエストに 500 を返す）。どちらも32文字以上
- Worker がまだ存在しない状態で `wrangler secret put` を実行すると、Worker を新しく作るか尋ねられる【未確認】。作れない場合は、先に 2 の初回デプロイを行い（シークレットが無いのでスモークテストは失敗する）、シークレットを登録してから、ワークフローを再実行する

### 1.5 Cloudflare API トークン（CI 用）

- 権限は最小にする: アカウントの **Workers Scripts: Edit** と **D1: Edit**、ゾーン `ngstk.jp` の **Workers Routes: Edit**（カスタムドメインの設定に必要【未確認】）。対象のアカウントとゾーンを1つずつに絞る
- **有効期限を付ける**（例: 90日）。期限の1週間前に 5.4 の手順で更新する。カレンダーに予定を入れておく
- トークンは CI 用の1本だけにする

### 1.6 規約と連絡

- [ ] `docs/legal/terms.md` と `docs/legal/privacy.md` のプレースホルダを置き換える: `{{OPERATOR_NAME}}`（運営者名）、`{{CONTACT_EMAIL}}`（連絡先）、`{{EFFECTIVE_DATE}}`（施行日）、`{{JURISDICTION_COURT}}`（管轄裁判所。例: 「東京地方裁判所」）。未置換のままでは、デプロイ用ワークフローのビルド（`verify:build -- --release`）が失敗する
- [ ] 規約とポリシーの本文を読み、8 の「専門家に確認する点」を確かめる
- [ ] 国立国会図書館サーチ API の利用について、フォームから連絡する（継続的にアクセスする場合は、申請の要否にかかわらず連絡が求められている）
- [ ] 他人に取られたくないユーザーネーム（別名義のハンドルなど）があれば、`packages/shared/src/username.ts` の予約語に足す（api.md 3.1 も合わせて直す）。**自分が使うユーザーネームは予約語に入れない**（誰も取れなくなる）。告知の前に自分で登録して確保する

### 1.7 手元から本番の D1 を操作するための設定（必要になったときに）

リポジトリの `apps/api/wrangler.jsonc` は D1 の ID がプレースホルダなので、そのままでは `wrangler d1 execute libx-prod --remote` などが失敗する（wrangler は、設定にある ID をそのまま使う）。手元で、ID を差し込んだ写し `apps/api/wrangler.prod.jsonc` を作って使う。このファイルは `.gitignore` に入っている（コミットしない）。

```sh
# リポジトリのルートで。ID は `cd apps/api && npx wrangler d1 list` かダッシュボードで確かめる
read -r -s D1_DATABASE_ID && export D1_DATABASE_ID     # 貼り付けて Enter（画面と履歴に残さない）
node scripts/prepare-deploy.ts --config apps/api/wrangler.jsonc --output apps/api/wrangler.prod.jsonc
unset D1_DATABASE_ID
```

- この文書の `wrangler d1 ...` のコマンドは、`apps/api` で `-c wrangler.prod.jsonc` を付けて実行する形で書いてある
- `apps/api/wrangler.jsonc` を変更したら（バインディングの追加など）、写しを作り直す
- この写しで `wrangler deploy` はしない（デプロイは 2 のワークフローだけで行う）
- `wrangler secret put`、`wrangler deployments list`、`wrangler rollback` は D1 の ID を使わないので、写しは要らない（`--env=""` だけでよい）【未確認: 本番では未実行】

---

## 2. デプロイ

### 2.1 通常の流れ

1. PR を `main` にマージする
2. GitHub Actions の `Deploy` ワークフローが始まり、`build` ジョブが lint・テスト・ビルド・成果物の検査（`--release`）を行う。`build` ジョブはシークレットを使わない（D1 の ID とサイトキーは、ここでは求めない）
3. `deploy` ジョブが Environment `production` の承認待ちで止まる。**マイグレーション（`apps/api/migrations/`）に追加があるときは、SQL を読んでから承認する**（3.1）
4. 承認すると、次の順に実行される: 本番の値の差し込みと検査（D1 の ID、Turnstile のサイトキー。1.3）→ Time Travel の復元点を記録（実行結果の Summary に出る）→ マイグレーション適用 → デプロイ（ビルド済みのバンドルをそのまま送る。サイトキーも一緒に送る）→ スモークテスト
5. スモークテストが失敗すると、コードは自動で1つ前のバージョンに戻る（`wrangler rollback`）。**DB は戻らない**

### 2.2 初回のデプロイ

1. 1章のチェックリストをすべて済ませる
2. 2.1 のとおりにデプロイする。初回は「1つ前のバージョン」が無いので、スモークテストが失敗してもロールバックはできない（原因を直して再実行する）
3. 初回は、シークレットの渡り方を確かめる（本番でしか確かめられない点。verified-facts.md 44・45）
   - 「本番の値の差し込みと検査」のステップが成功している。実行ログと Summary に、D1 の ID とサイトキーの値が出ていない（GitHub が `***` に伏せているか、そもそも出ていない）【未確認】
   - `cd apps/api && npx wrangler secret list --env=""` に、`FLOW_SIGNING_KEY`、`IP_HASH_KEY`、`TURNSTILE_SECRET`、`TURNSTILE_SITE_KEY` の4つがある（デプロイで、手で登録した3つが消えていない）【未確認】
   - `curl -s https://libx.ngstk.jp/api/v1/auth/config` の `turnstile_site_key` が、本番のウィジェットのサイトキーになっている（スモークテストも確かめている）
   - もし「デプロイ」のステップが、サイトキーの名前の衝突（同じ名前の var がある、など）で失敗したら、Cloudflare のダッシュボードで Worker `libx` の変数に `TURNSTILE_SITE_KEY` が残っていないかを見る（残っていれば消してから再実行する）【未確認】
4. デプロイ後、告知の前に、最終 E2E レビュー (b)（quality.md 8.5）を行う。少なくとも次を確かめる
   - `curl -I https://libx.ngstk.jp/` にセキュリティヘッダがある
   - `https://libx.<サブドメイン>.workers.dev/` に到達できない
   - 実機のパスキー（iOS Safari、デスクトップ Chrome）で登録・ログイン・再認証ができる
   - 別のサイトのページから `/embed/users/{自分}` を iframe で表示できる。`/settings` は表示できない
   - 非公開にした直後に、`curl https://libx.ngstk.jp/api/v1/public/users/{自分}` が 404 を返す
   - 書誌の検索と ISBN からの取得が、本番から動く（国立国会図書館サーチは、短い間隔で続けて呼ぶと 429 を返す。verified-facts.md 39）
   - Cloudflare のダッシュボードのログに Cookie の値が出ていない。URL のクエリ（検索語）が記録されているかを確かめる（プライバシーポリシーには「含まれることがあります」と書いてある）
5. 自分のユーザーネームを登録する。テスト用のアカウント（`e2e_` で始まる名前）を削除する
6. 告知する

### 2.2.1 スモークテストが「未実施」になったとき

ゾーン `ngstk.jp` で Bot Fight Mode が有効だと、GitHub のランナー（データセンターの IP）からのリクエストに、Cloudflare のエッジがチャレンジ（403、`cf-mitigated: challenge`）を返す。Worker には届かないので、スモークテストはアプリの状態を確かめられない（2026-12-02 の初回デプロイで発生。セキュリティ イベントのサービス名は「Bot Fight モード」）。

- このときワークフローは、スモークテストを失敗として扱わず（ロールバックしない）、警告と Summary に「未実施」と出す。**デプロイは検査されないまま残る**ので、手元から `node scripts/smoke.ts https://libx.ngstk.jp` を実行して確かめる。問題があれば 4.1 の手順で戻す
- ランナーから検査できるようにするには、ゾーンの Bot Fight Mode を切る必要がある（Free プランでは、ルールで一部だけ除外することができない【未確認】）。同じゾーンの他のサイトにも影響するので、オーナーが判断する
- 2026-12-03 に、オーナーの判断でゾーン `ngstk.jp` の Bot Fight Mode をオフにした（セキュリティ → 設定 → Bot Fight モード）。再びオンにすると、上の状態に戻る
- 初回デプロイに限り、戻り先が `wrangler secret put` で作られた中身の無い Worker になる（戻すと全リクエストが 500）。初回の失敗は、戻さずに原因を直して再デプロイする

### 2.3 手元から確かめる（本番に触れない）

```sh
npm run build && npm run verify:build -- --release      # 本番に出せる状態か（規約のプレースホルダなど。D1 の ID とサイトキーは対象外）
cd apps/api
npx wrangler deploy dist/index.js --no-bundle --env="" --dry-run   # 設定とバンドルの確認だけ（D1 の ID がプレースホルダのままでも動く）
node ../../scripts/smoke.ts https://libx.ngstk.jp                  # スモークテスト（読み取りだけ）
```

---

## 3. マイグレーション

### 3.1 規則と注意

1. **Time Travel での復元は最後の手段。** 復元すると、復元点より後の**全利用者の書き込みが失われる**
2. 1つのマイグレーションファイルには1つの変更だけを入れる。`CREATE`・`ALTER ... ADD` 以外（`UPDATE`・`DELETE`・表の作り直し）を含むものは、**SQL を読んでから**承認する。データを書き換えるものは、承認の前に対象の行数を確かめる:
   ```sh
   npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" --command "SELECT count(*) FROM users WHERE ..."
   ```
3. マイグレーションは「1つ前のコードでも動く」変更に限る（列・表の追加、NULL 可または既定値つき）。壊す変更は2回のリリースに分ける。**ロールバックしたコードが、新しいコードが書いた値を読めること**を、リリースの前に確かめる
4. 適用済みのファイルは変更しない（CI が検査する）
5. `wrangler d1 migrations apply` は、ローカルでは1ファイルを原子的に適用した（途中の文が失敗すると、そのファイルの変更は全部巻き戻り、適用済みとして記録されない。verified-facts.md 36）。**本番（`--remote`）でも同じかは未確認**なので、途中で失敗しても壊れない単位に分けておく

### 3.2 手で適用する（ワークフローが使えないとき）

```sh
cd apps/api
npx wrangler d1 time-travel info libx-prod -c wrangler.prod.jsonc --env=""            # 復元点（bookmark）を控える
npx wrangler d1 migrations list libx-prod -c wrangler.prod.jsonc --remote --env=""    # 未適用のものを確かめる
npx wrangler d1 migrations apply libx-prod -c wrangler.prod.jsonc --remote --env=""
```

### 3.3 マイグレーションを作る

1. `apps/api/src/db/schema.ts` を変える
2. `npm run db:generate -w @libx/api -- --name <名前>` で SQL を生成する
3. 生成された SQL を読み、**表を作る文には `STRICT`（必要なら `WITHOUT ROWID`）を手で追記する**（drizzle-kit は出力しない）
4. `npm run test:workers` で適用を確かめる

---

## 4. ロールバックと復元

### 4.1 コードを戻す

```sh
cd apps/api
npx wrangler deployments list --env=""      # バージョンの一覧
npx wrangler rollback --env=""              # 1つ前に戻す。特定の版に戻すなら version-id を付ける
node ../../scripts/smoke.ts https://libx.ngstk.jp
```

コードを戻しても DB は戻らない。直前のリリースでマイグレーションを適用していた場合は、戻したコードが新しいスキーマで動くことを確かめる（3.1 の 3）。

### 4.2 DB の復元（Time Travel。最後の手段）

復元点より後の、全利用者の書き込みが失われる。先に 6.3 の手順で公開を止め、原因を取り除いてから行う。

```sh
cd apps/api
npx wrangler d1 time-travel info libx-prod -c wrangler.prod.jsonc --env=""                                # 現在の bookmark を控える（やり直し用）
npx wrangler d1 time-travel restore libx-prod -c wrangler.prod.jsonc --env="" --bookmark=<復元点の bookmark>
# または時刻で: --timestamp=2026-12-01T03:00:00Z
node ../../scripts/smoke.ts https://libx.ngstk.jp
```

- 復元点は、デプロイ用ワークフローの実行結果（Summary）に記録されている。Time Travel で戻せるのは過去30日（Workers Paid）
- 復元後、復元点より後に登録した利用者のアカウントは無くなる。告知する

---

## 5. 鍵とトークンの更新

### 5.1 `FLOW_SIGNING_KEY`（認証フロー Cookie の署名鍵）

```sh
openssl rand -base64 32 | npx wrangler secret put FLOW_SIGNING_KEY --env=""
```

影響: 進行中の登録・ログイン・再認証の手続き（最長5分）が失敗する。やり直せば通る。ログイン状態（セッション）には影響しない。漏れた疑いがあるときは、すぐに更新する。

### 5.2 `IP_HASH_KEY` と `TURNSTILE_SECRET`

```sh
openssl rand -base64 32 | npx wrangler secret put IP_HASH_KEY --env=""
npx wrangler secret put TURNSTILE_SECRET --env=""
```

- `IP_HASH_KEY`: 当日の「接続元ごとの登録数」の数え直しになる（5件/日の制限が、その日だけ緩む）。`FLOW_SIGNING_KEY` と同じ値にしない
- `TURNSTILE_SECRET`: Cloudflare のダッシュボードでウィジェットのシークレットを作り直してから登録する。入れ替えの間、新規登録が失敗する

### 5.3 Turnstile のサイトキーと D1 の ID（GitHub のシークレット）

- **サイトキー**（ウィジェットを作り直したときなど）: GitHub の Environment `production` のシークレット `TURNSTILE_SITE_KEY` を差し替え、`Deploy` ワークフローを実行し直す（最新の実行の「Re-run all jobs」、または `main` への次のマージ）。デプロイと一緒に新しい値が送られる。`TURNSTILE_SECRET`（5.2）も同じウィジェットのものに替える。**2つの入れ替えの間は、新規登録が失敗する**ので、続けて行う
  - 急ぐときは、手で `npx wrangler secret put TURNSTILE_SITE_KEY --env=""` でも替えられる【未確認: 本番では未実行】。その場合も、GitHub のシークレットを同じ値に直しておく（直さないと、次のデプロイで古い値に戻る）
- **D1 の ID**: データベースを作り直さない限り変わらない。作り直したときは、シークレット `D1_DATABASE_ID` を差し替え、手元の `wrangler.prod.jsonc` を作り直す（1.7）

### 5.4 Cloudflare API トークン（CI 用）

1. 期限の前に、同じ権限・新しい期限で新しいトークンを発行する（1.5）
2. GitHub の Environment `production` のシークレット `CLOUDFLARE_API_TOKEN` を差し替える
3. 古いトークンを Cloudflare で失効させる
4. 次のデプロイで通ることを確かめる

漏れた疑いがあるときは、先に 3 を行う。そのうえで、`npx wrangler deployments list --env=""` で身に覚えのないデプロイが無いか、D1 に身に覚えのない変更が無いかを確かめる。

---

## 6. 緊急時の手順

### 6.1 請求の通知が届いた・アクセスが急増した

1. Cloudflare のダッシュボードで、Worker のリクエスト数・CPU 時間・D1 の読み書き行数を見て、どのパスに集中しているかを確かめる
2. 集中しているパスを WAF で絞る（優先順）
   - 特定の IP・AS・国からなら、その条件でブロックする
   - `/embed/*`、`/api/v1/public/*`、`/users/*`（匿名で呼べる）に集中しているなら、レート制限ルールを厳しくするか、一時的にブロックする（6.3）
   - `/api/v1/auth/*` なら、1.2 のレート制限ルールを厳しくする
3. 収まったら、ルールを戻す

アプリ自体にも制限がある（公開系は IP あたり 120回/分、登録は IP あたり 5件/日など。api.md 7章）。匿名のリクエストは D1 に書き込まない。

### 6.2 規約違反の公開プロフィールを止める

専用の機能は無い。D1 を直接操作する。**対象のユーザーネームを打ち間違えないこと**（先に SELECT で確かめる）。

```sh
cd apps/api
npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" \
  --command "SELECT username, display_name, profile_visibility FROM users WHERE username = 'ここにユーザーネーム'"
npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" \
  --command "UPDATE users SET profile_visibility = 'private' WHERE username = 'ここにユーザーネーム'"
```

実行後に、同じ SELECT で `profile_visibility` が `private` になったことと、`curl -i https://libx.ngstk.jp/api/v1/public/users/ここにユーザーネーム` が 404 を返すことを確かめる。`wrangler d1 execute` の出力に、変更した行数が出るとは限らない（ローカルでは出なかった。本番は【未確認】）ので、結果は必ず SELECT で確かめる。

- 次のリクエストから、公開 JSON・埋め込み・`/users/*` は 404 になる（閲覧者のブラウザには最大60秒残る）
- 本人は設定画面から公開に戻せる。繰り返す場合は、アカウントを削除する（規約 7）:
  ```sh
  # 順序を守る: 記録 → 手入力本 → ユーザー（パスキー・セッション・復旧コードは自動で消える）→ カウンタ → 墓標
  npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" --command "
    DELETE FROM readings WHERE user_id = (SELECT id FROM users WHERE username = 'ここにユーザーネーム');
    DELETE FROM books WHERE created_by = (SELECT id FROM users WHERE username = 'ここにユーザーネーム');
    DELETE FROM usage_counters WHERE subject = 'user:' || (SELECT id FROM users WHERE username = 'ここにユーザーネーム');
    DELETE FROM users WHERE username = 'ここにユーザーネーム';
    INSERT OR IGNORE INTO retired_usernames (username) VALUES ('ここにユーザーネーム');"
  ```
  実行前に、消える件数を確かめる（`SELECT (SELECT count(*) FROM readings WHERE user_id = u.id) AS readings, (SELECT count(*) FROM books WHERE created_by = u.id) AS manual_books FROM users u WHERE u.username = 'ここにユーザーネーム'`）。実行後は、`SELECT count(*) FROM users WHERE username = 'ここにユーザーネーム'` が 0、`SELECT username FROM retired_usernames WHERE username = 'ここにユーザーネーム'` が1行であることを確かめる。
  複数の文を1回の `--command` で渡した場合に、まとめて1つのトランザクションになるかは【未確認】。途中で失敗したら、同じコマンドをもう一度実行すればよい（どの文も、やり直して害が無い）

### 6.3 公開系を丸ごと止める

Cloudflare の WAF で、`libx.ngstk.jp` の次のパスをブロックするルールを足す: `/users/*`、`/embed/*`、`/api/v1/public/*`。ログイン済みの利用者の操作（`/api/v1/me/*`）は止まらない。サービス全体を止めるなら、ホスト名全体をブロックする。

### 6.4 全員をログアウトさせる

セッションの漏洩が疑われるときなど。

```sh
# 実行前: 何件のセッションが消えるかを確かめる
npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" --command "SELECT count(*) AS sessions FROM sessions"
npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" --command "DELETE FROM sessions"
# 実行後: 0 件になったことを確かめる
npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" --command "SELECT count(*) AS sessions FROM sessions"
```

パスキーと復旧コードは残るので、利用者はログインし直せる。

### 6.5 書影の削除要請（権利者から）

**ISBN を打ち間違えないこと。** 先に SELECT で対象の本（題名と現在の書影 URL）を確かめ、1行だけが出ることを見てから UPDATE する。

```sh
# 実行前: 対象を確かめる（1行だけ出ること。題名が要請の本と合っていること）
npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" \
  --command "SELECT id, isbn13, title, cover_url, fetched_at FROM books WHERE isbn13 = '978...'"
npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" \
  --command "UPDATE books SET cover_url = '', fetched_at = '2099-01-01T00:00:00.000Z' WHERE isbn13 = '978...'"
# 実行後: 同じ SELECT で、cover_url が空になったことを確かめる
npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" \
  --command "SELECT id, isbn13, title, cover_url, fetched_at FROM books WHERE isbn13 = '978...'"
```

`fetched_at` を先の日付にしておくと、30日後の再取得で書影が戻らない。書誌情報ごと表示を止める場合は、該当の本を使っている記録の扱いを本人と相談する（本の行は、記録から参照されている間は消せない）。

### 6.6 削除済みユーザーネームの記録を消す（本人からの請求）

プライバシーポリシー 7・8 に基づく請求。メールアドレスを持たないので、本人であることの確かめ方を請求者と相談する（例: そのユーザーネームで過去に公開していた内容を、本人しか知らない範囲で尋ねる）。

```sh
npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" \
  --command "SELECT username FROM retired_usernames WHERE username = 'ここにユーザーネーム'"
npx wrangler d1 execute libx-prod -c wrangler.prod.jsonc --remote --env="" \
  --command "DELETE FROM retired_usernames WHERE username = 'ここにユーザーネーム'"
```

実行後に、同じ SELECT が0行を返すことを確かめる。

**消すと、その名前は他の人が登録できるようになる。** 過去に共有されたリンクや埋め込みが、別人のページを指すようになりうることを、請求者に伝えてから行う。

---

## 7. 定期的に行うこと

| 頻度 | 作業 |
|---|---|
| 毎月 | **エクスポート（任意）**: `npx wrangler d1 export libx-prod -c wrangler.prod.jsonc --remote --env="" --output=libx-$(date +%Y%m).sql`。出力は利用者の個人情報を含む。暗号化して手元に保管し、**GitHub やクラウドのフォルダに置かない**。古いものは消す。障害からの復旧は Time Travel（30日）だけに頼る設計なので、これは任意の上乗せ |
| 毎月 | Cloudflare の請求と利用量（Worker のリクエスト数、D1 の行数）を見る |
| 毎週 | Dependabot の PR を見る。`hono`、`@simplewebauthn/*`、`drizzle-orm`、`drizzle-kit`、`wrangler`、`zod` はリリースノートを読んでから上げる。依存を足したら `npm run fix:lockfiles`（README） |
| 期限の1週間前 | Cloudflare API トークンの更新（5.4） |
| 規約を変えるとき | `docs/legal/*.md` の版と施行日を上げ、`packages/shared/src/constants.ts` の `CURRENT_TERMS_VERSION` を同じ値にする（`verify:build` が一致を検査する）。既存の利用者の同意の取り直しは実装していない |

毎日1回（UTC 18:17）、期限切れのセッション・前日までの利用回数・古い認証の記録を消す定期処理（Cron Trigger）が動く。動いているかは、ダッシュボードの Worker のログで `cleanup_done` を探す。

---

## 8. 専門家に確認する点（規約・プライバシーポリシー）

本文は設計と実装に合わせて書いてあるが、次の点は法的な判断を含む。公開の前に、必要に応じて専門家に確認すること。

1. **免責と賠償の上限（規約 13）**: 「故意または重大な過失を除き責任を負わない」「軽過失は直接の損害に限り1万円を上限」という定めが、消費者契約法のもとで有効か。無償の個人運営サービスとして妥当な書き方か
2. **規約の変更（規約 15）**: 「変更後に利用した場合は同意したものとみなす」という定めが、民法の定型約款の変更の要件（周知の方法と時期、変更の合理性）を満たすか
3. **運営者による措置（規約 7）**: 事前の通知なくアカウントを削除できるとする定めの妥当性。連絡手段（メールアドレス）を持たないので、通知そのものができない
4. **未成年の利用（ポリシー 10）**: 「法定代理人の同意を得たうえで」とだけ書いている。年齢の下限を設けるか
5. **国外での取扱い（ポリシー 4）**: Cloudflare（米国）の設備での保存・処理を、個人情報保護法の「外国にある第三者への提供」として扱う必要があるか、委託として整理できるか。必要な場合の記載事項（国名、制度、相手方の措置）
6. **外部への送信（ポリシー 5）**: 電気通信事業法の外部送信規律の対象になるか。対象になる場合に、いまの記載（送信先、送られる情報、目的）で足りるか
7. **削除済みユーザーネームの無期限の保持（ポリシー 7）**: ユーザーネームの文字列が個人情報に当たる場合（本名など）の、利用目的と保存期間の説明として足りるか。請求に応じる際の本人確認の方法
8. **運営者の表示（規約 16、ポリシー 1）**: 個人運営で、氏名や住所をどこまで表示する必要があるか（無償・非営利のため特定商取引法の表示は不要と考えているが、確認する）
9. **サービス終了の告知（規約 12）**: 「可能な限り30日前までに告知」という約束を置いている。守れる範囲か
10. **書誌情報と書影（規約 9）**: openBD と国立国会図書館サーチの利用条件（販促・紹介目的、出典の明記、削除要請への対応）を、画面の表示と合わせて満たしているか
11. **アクセスログの保持期間（ポリシー 7）**: 「Cloudflare の定める期間」と書いている。実際の期間を確かめ、書けるなら具体的に書く
