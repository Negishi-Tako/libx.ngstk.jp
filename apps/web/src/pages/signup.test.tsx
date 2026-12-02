import type { MeResponse } from "@libx/shared";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Routes } from "../test/harness";
import {
	apiError,
	createFakePasskeys,
	createFakeTurnstile,
	createMockApi,
	json,
	makeMe,
	renderApp,
} from "../test/harness";

const CODES = Array.from({ length: 8 }, (_, index) => `rc-${index}-0123456789abcdef`);

function signupRoutes(extra: Routes = {}) {
	let me: MeResponse | null = null;
	const routes: Routes = {
		"GET /api/v1/me": () => me ?? apiError("unauthenticated"),
		"GET /api/v1/auth/config": { turnstile_site_key: "test-site-key", terms_version: "7" },
		"GET /api/v1/auth/username-available": (call) => {
			const username = call.search.get("username");
			return username === "test_taken"
				? { available: false, reason: "unavailable" }
				: { available: true };
		},
		"POST /api/v1/auth/passkey/register/options": { challenge: "abc", rp: { name: "libx" } },
		"POST /api/v1/auth/passkey/register/verify": () => {
			me = makeMe({ username: "test_new", display_name: "新しい人", passkey_count: 1 });
			return json(
				{
					user: {
						username: "test_new",
						display_name: "新しい人",
						profile_visibility: "private",
						session_scope: "full",
					},
					recovery_codes: CODES,
				},
				201,
			);
		},
		"PATCH /api/v1/me": (call) => {
			me = { ...makeMe(), ...me, ...(call.body as Partial<MeResponse>) };
			return me;
		},
		"GET /api/v1/me/readings": { items: [], next_cursor: null },
		...extra,
	};
	return routes;
}

async function fillForm(username: string, displayName: string) {
	fireEvent.change(await screen.findByLabelText("ユーザーネーム"), { target: { value: username } });
	fireEvent.change(screen.getByLabelText("表示名"), { target: { value: displayName } });
}

describe("登録フォーム", () => {
	it("規則に合わないユーザーネーム・予約語・使用中の名前を、その場で伝える", async () => {
		const api = createMockApi(signupRoutes());
		renderApp({ path: "/signup", api });

		await fillForm("ab", "名前");
		expect(screen.getByText(/3〜20 文字の半角英数字とアンダースコア/)).toBeDefined();
		// 規則に合わない名前はサーバーに尋ねない
		expect(api.callsTo("GET /api/v1/auth/username-available")).toHaveLength(0);

		fireEvent.change(screen.getByLabelText("ユーザーネーム"), { target: { value: "admin" } });
		expect(screen.getByText("このユーザーネームは使用できません")).toBeDefined();
		expect(api.callsTo("GET /api/v1/auth/username-available")).toHaveLength(0);

		fireEvent.change(screen.getByLabelText("ユーザーネーム"), { target: { value: "Test_Taken" } });
		expect(await screen.findByText("このユーザーネームは使用できません")).toBeDefined();
		// 小文字に正規化して尋ねる
		expect(api.callsTo("GET /api/v1/auth/username-available")[0]?.search.get("username")).toBe(
			"test_taken",
		);

		fireEvent.change(screen.getByLabelText("ユーザーネーム"), { target: { value: "test_new" } });
		expect(await screen.findByText("このユーザーネームは使用できます")).toBeDefined();
	});

	it("同意が無い・表示名が規則に合わないときは、登録を始めない", async () => {
		const api = createMockApi(signupRoutes());
		renderApp({ path: "/signup", api });
		await fillForm("test_new", "公式アカウント");
		expect(screen.getByText(/使えない語/)).toBeDefined();
		fireEvent.change(screen.getByLabelText("表示名"), { target: { value: "新しい人" } });
		await screen.findByText("このユーザーネームは使用できます");

		fireEvent.click(screen.getByRole("button", { name: "パスキーを作成して登録する" }));
		expect(await screen.findByText("登録するには同意が必要です")).toBeDefined();
		expect(api.callsTo("POST /api/v1/auth/passkey/register/options")).toHaveLength(0);
	});

	it("Turnstile に action: register を設定し、登録 → 復旧コードの表示 → 公開設定の選択まで進む", async () => {
		const api = createMockApi(signupRoutes());
		const turnstile = createFakeTurnstile("turnstile-token-1");
		const { passkeys, state } = createFakePasskeys();
		renderApp({ path: "/signup", api, passkeys, loadTurnstile: turnstile.load });

		await fillForm("Test_New", "  新しい人  ");
		await screen.findByText("このユーザーネームは使用できます");
		fireEvent.click(screen.getByLabelText("利用規約とプライバシーポリシーに同意します"));
		await waitFor(() => expect(turnstile.rendered).toHaveLength(1));
		expect(turnstile.rendered[0]).toEqual({ sitekey: "test-site-key", action: "register" });
		// 規約とポリシーは新しいタブで開く
		const terms = within(screen.getByRole("main")).getByRole("link", { name: /^利用規約/ });
		expect(terms.getAttribute("href")).toBe("/terms");
		expect(terms.getAttribute("target")).toBe("_blank");

		await submitWhenReady(turnstile);
		await waitFor(() =>
			expect(api.callsTo("POST /api/v1/auth/passkey/register/options")).toHaveLength(1),
		);

		// 復旧コードの画面: 8個のコードと、保管の注意
		expect(
			await screen.findByRole("heading", { name: "復旧コードを保管してください" }),
		).toBeDefined();
		expect(api.callsTo("POST /api/v1/auth/passkey/register/options")[0]?.body).toEqual({
			username: "test_new",
			display_name: "新しい人",
			terms_version: "7",
			turnstile_token: "turnstile-token-1",
		});
		// verify の本文には、認証器の応答だけを入れる（ユーザーネームは送らない）
		expect(
			Object.keys(api.callsTo("POST /api/v1/auth/passkey/register/verify")[0]?.body ?? {}),
		).toEqual(["response"]);
		expect(state.created).toBe(1);
		for (const code of CODES) expect(screen.getByText(code)).toBeDefined();
		const main = screen.getByRole("main").textContent ?? "";
		expect(main).toContain("パスワードと同等以上に厳重に保管してください");
		expect(main).toContain("復旧コードを盗まれると、アカウントを奪われます");
		expect(main).toContain("パスキーと復旧コードを両方失うと、アカウントは復旧できません");

		// 保管を確かめるまで進めない
		const next = screen.getByRole("button", { name: "次へ進む" });
		expect(next.hasAttribute("disabled")).toBe(true);
		fireEvent.click(screen.getByLabelText("復旧コードを安全な場所に保管しました"));
		fireEvent.click(next);

		// 登録直後に公開を選べる（既定は非公開）
		expect(await screen.findByRole("heading", { name: "ようこそ" })).toBeDefined();
		expect(
			(screen.getByRole("radio", { name: /非公開のままにする/ }) as HTMLInputElement).checked,
		).toBe(true);
		expect(screen.queryByText(codeText())).toBeNull();
		// 2つ目のパスキーの案内は、いまの設定の構成（ログインと安全）を指す
		expect(screen.getByText(/設定の「ログインと安全」から追加できます/)).toBeDefined();
		expect(screen.getByRole("link", { name: "パスキーを追加する" }).getAttribute("href")).toBe(
			"/settings/security",
		);
		fireEvent.click(screen.getByRole("radio", { name: /公開する/ }));
		fireEvent.click(screen.getByRole("button", { name: "本棚を見る" }));
		expect(await screen.findByRole("heading", { name: "新しい人 の図書館" })).toBeDefined();
		expect(api.callsTo("PATCH /api/v1/me")[0]?.body).toEqual({ profile_visibility: "public" });
	});

	it("Turnstile が不合格などで登録を始められなかったら、エラーを出してウィジェットを作り直す", async () => {
		const api = createMockApi(
			signupRoutes({
				"POST /api/v1/auth/passkey/register/options": () => apiError("authentication_failed"),
			}),
		);
		const turnstile = createFakeTurnstile();
		const { passkeys, state } = createFakePasskeys();
		renderApp({ path: "/signup", api, passkeys, loadTurnstile: turnstile.load });
		await fillForm("test_new", "新しい人");
		await screen.findByText("このユーザーネームは使用できます");
		fireEvent.click(screen.getByLabelText("利用規約とプライバシーポリシーに同意します"));
		await submitWhenReady(turnstile);
		await waitFor(() =>
			expect(api.callsTo("POST /api/v1/auth/passkey/register/options")).toHaveLength(1),
		);
		expect((await screen.findByRole("alert")).textContent).toContain("認証に失敗しました");
		expect(state.created).toBe(0);
		// トークンは1回しか使えないので、新しいウィジェットを描画する
		await waitFor(() => expect(turnstile.rendered.length).toBeGreaterThanOrEqual(2));
	});

	it("Turnstile の検証に失敗したら（422 turnstile_token）、その旨を伝え、認証器は呼ばない", async () => {
		const api = createMockApi(
			signupRoutes({
				"POST /api/v1/auth/passkey/register/options": () =>
					json(
						{
							error: {
								code: "validation_failed",
								message: "入力内容に誤りがあります",
								fields: [{ path: "turnstile_token", code: "turnstile_failed" }],
							},
						},
						422,
					),
			}),
		);
		const turnstile = createFakeTurnstile();
		const { passkeys, state } = createFakePasskeys();
		renderApp({ path: "/signup", api, passkeys, loadTurnstile: turnstile.load });
		await fillForm("test_new", "新しい人");
		await screen.findByText("このユーザーネームは使用できます");
		fireEvent.click(screen.getByLabelText("利用規約とプライバシーポリシーに同意します"));
		await submitWhenReady(turnstile);
		expect((await screen.findByRole("alert")).textContent).toContain(
			"自動登録を防ぐための確認に失敗しました",
		);
		expect(state.created).toBe(0);
	});

	it("登録の成立時に名前が取られていたら（409）、ユーザーネームの欄に伝える", async () => {
		const api = createMockApi(
			signupRoutes({
				"POST /api/v1/auth/passkey/register/verify": () => apiError("username_unavailable"),
			}),
		);
		const turnstile = createFakeTurnstile();
		renderApp({ path: "/signup", api, loadTurnstile: turnstile.load });
		await fillForm("test_new", "新しい人");
		await screen.findByText("このユーザーネームは使用できます");
		fireEvent.click(screen.getByLabelText("利用規約とプライバシーポリシーに同意します"));
		await submitWhenReady(turnstile);
		await waitFor(() =>
			expect(api.callsTo("POST /api/v1/auth/passkey/register/verify")).toHaveLength(1),
		);
		await waitFor(() =>
			expect(screen.getAllByText("このユーザーネームは使用できません").length).toBeGreaterThan(0),
		);
		expect(screen.queryByRole("heading", { name: "復旧コードを保管してください" })).toBeNull();
	});
});

/** Turnstile がトークンを返すのを待ってから、登録ボタンを1回押す。 */
async function submitWhenReady(turnstile: ReturnType<typeof createFakeTurnstile>) {
	await waitFor(() => expect(turnstile.rendered.length).toBeGreaterThan(0));
	await act(async () => {
		await Promise.resolve();
	});
	fireEvent.click(screen.getByRole("button", { name: "パスキーを作成して登録する" }));
}

function codeText(): string {
	return CODES[0] ?? "";
}
