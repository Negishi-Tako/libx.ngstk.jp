import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	ANONYMOUS,
	apiError,
	createFakePasskeys,
	createMockApi,
	makeMe,
	noContent,
	renderApp,
} from "../test/harness";
import { nextPathFrom } from "./Login";

describe("ログイン後の遷移先", () => {
	it("サイト内のパスだけを使い、外部の URL は / にする", () => {
		expect(nextPathFrom("?next=%2Fsettings")).toBe("/settings");
		expect(nextPathFrom("?next=%2Freadings%2Fabc%3Fx%3D1")).toBe("/readings/abc?x=1");
		expect(nextPathFrom("?next=https%3A%2F%2Fevil.example")).toBe("/");
		expect(nextPathFrom("?next=%2F%2Fevil.example")).toBe("/");
		expect(nextPathFrom("?next=%2F%5Cevil.example")).toBe("/");
		expect(nextPathFrom("?next=javascript%3Aalert(1)")).toBe("/");
		expect(nextPathFrom("")).toBe("/");
	});
});

describe("未ログイン時の誘導", () => {
	it("ログインが要る画面を開くと、戻り先つきでログイン画面に移る", async () => {
		const api = createMockApi(ANONYMOUS);
		renderApp({ path: "/settings/data", api });
		expect(await screen.findByRole("heading", { name: "ログイン" })).toBeDefined();
		expect(window.location.pathname).toBe("/login");
		expect(new URLSearchParams(window.location.search).get("next")).toBe("/settings/data");
	});

	it("トップは未ログインでも表示され、フッターに規約と出典がある", async () => {
		const api = createMockApi(ANONYMOUS);
		renderApp({ path: "/", api });
		expect(await screen.findByRole("heading", { level: 1 })).toBeDefined();
		expect(screen.getByRole("link", { name: "利用規約" }).getAttribute("href")).toBe("/terms");
		expect(screen.getByRole("link", { name: "プライバシーポリシー" }).getAttribute("href")).toBe(
			"/privacy",
		);
		const ndl = screen.getByRole("link", { name: /国立国会図書館サーチ/ });
		expect(ndl.getAttribute("rel")).toBe("noopener noreferrer");
		expect(screen.getByRole("link", { name: /openBD/ }).getAttribute("rel")).toBe(
			"noopener noreferrer",
		);
	});

	it("存在しないパスは「見つかりません」", async () => {
		const api = createMockApi(ANONYMOUS);
		renderApp({ path: "/no/such/page", api });
		expect(await screen.findByRole("heading", { name: "ページが見つかりません" })).toBeDefined();
	});
});

describe("ログイン", () => {
	it("パスキーでログインし、検証済みの戻り先へ移る", async () => {
		let loggedIn = false;
		const api = createMockApi({
			"GET /api/v1/me": () => (loggedIn ? makeMe() : apiError("unauthenticated")),
			"POST /api/v1/auth/passkey/login/options": { challenge: "abc", rpId: "localhost" },
			"POST /api/v1/auth/passkey/login/verify": () => {
				loggedIn = true;
				return { user: makeMe() };
			},
			"GET /api/v1/me/passkeys": { items: [] },
			"GET /api/v1/me/sessions": { items: [] },
		});
		const { passkeys, state } = createFakePasskeys();
		renderApp({ path: "/login?next=%2Fsettings", api, passkeys });

		fireEvent.click(await screen.findByRole("button", { name: /パスキーでログイン/ }));
		expect(await screen.findByRole("heading", { name: "設定" })).toBeDefined();
		expect(window.location.pathname).toBe("/settings/profile");
		expect(state.got).toBe(1);
		// 状態を変えるリクエストには Content-Type: application/json が付く
		const verify = api.callsTo("POST /api/v1/auth/passkey/login/verify")[0];
		expect(verify?.headers.get("Content-Type")).toBe("application/json");
		expect(verify?.body).toMatchObject({ response: { type: "public-key" } });
	});

	it("戻り先に細工したパス（/users/..%2F..%2Fme）を指定されても、本人の非公開の内容は表示されない", async () => {
		let loggedIn = false;
		const api = createMockApi({
			"GET /api/v1/me": () => (loggedIn ? makeMe() : apiError("unauthenticated")),
			"POST /api/v1/auth/passkey/login/options": { challenge: "abc" },
			"POST /api/v1/auth/passkey/login/verify": () => {
				loggedIn = true;
				return { user: makeMe() };
			},
			"GET /api/v1/me/readings": { items: [], next_cursor: null },
		});
		renderApp({ path: "/login?next=%2Fusers%2F..%252F..%252Fme", api });
		fireEvent.click(await screen.findByRole("button", { name: /パスキーでログイン/ }));
		// 遷移先の検証で弾かれて本棚（/）に移るか、公開ページの「表示できません」になる。
		// どちらでも、本人の内容が「公開ページ」の見た目で表示されることはない
		await waitFor(() => expect(window.location.pathname).not.toBe("/login"));
		if (window.location.pathname === "/") {
			expect(await screen.findByRole("heading", { name: "テスト読者 の図書館" })).toBeDefined();
		} else {
			expect(
				await screen.findByRole("heading", { name: "この図書館は表示できません" }),
			).toBeDefined();
			expect(api.callsTo("GET /api/v1/me/readings")).toHaveLength(0);
		}
	});

	it("外部の URL を戻り先に指定されても、サイト内（/）に移る", async () => {
		let loggedIn = false;
		const api = createMockApi({
			"GET /api/v1/me": () => (loggedIn ? makeMe() : apiError("unauthenticated")),
			"POST /api/v1/auth/passkey/login/options": { challenge: "abc" },
			"POST /api/v1/auth/passkey/login/verify": () => {
				loggedIn = true;
				return { user: makeMe() };
			},
			"GET /api/v1/me/readings": { items: [], next_cursor: null },
		});
		renderApp({ path: "/login?next=https%3A%2F%2Fevil.example%2F", api });
		fireEvent.click(await screen.findByRole("button", { name: /パスキーでログイン/ }));
		expect(await screen.findByRole("heading", { name: "テスト読者 の図書館" })).toBeDefined();
		expect(window.location.pathname).toBe("/");
	});

	it("認証に失敗したら、理由を区別しない文言を出す", async () => {
		const api = createMockApi({
			...ANONYMOUS,
			"POST /api/v1/auth/passkey/login/options": { challenge: "abc" },
			"POST /api/v1/auth/passkey/login/verify": () => apiError("authentication_failed"),
		});
		renderApp({ path: "/login", api });
		fireEvent.click(await screen.findByRole("button", { name: /パスキーでログイン/ }));
		expect((await screen.findByRole("alert")).textContent).toContain("認証に失敗しました");
	});

	it("認証器の操作を取りやめたら、その旨を出す（サーバーには送らない）", async () => {
		const api = createMockApi({
			...ANONYMOUS,
			"POST /api/v1/auth/passkey/login/options": { challenge: "abc" },
		});
		const { passkeys } = createFakePasskeys({
			get: async () => {
				const error = new Error("cancelled");
				error.name = "NotAllowedError";
				throw error;
			},
		});
		renderApp({ path: "/login", api, passkeys });
		fireEvent.click(await screen.findByRole("button", { name: /パスキーでログイン/ }));
		expect((await screen.findByRole("alert")).textContent).toContain("完了しませんでした");
		expect(api.callsTo("POST /api/v1/auth/passkey/login/verify")).toHaveLength(0);
	});
});

describe("復旧コード", () => {
	it("コードでログインすると、15分以内のパスキー追加を求める画面に移り、追加すると通常の画面に入れる", async () => {
		let scope: "none" | "recovery" | "full" = "none";
		const api = createMockApi({
			"GET /api/v1/me": () =>
				scope === "none"
					? apiError("unauthenticated")
					: makeMe({ session_scope: scope, recovery_codes_remaining: 7, passkey_count: 1 }),
			"POST /api/v1/auth/recovery": () => {
				scope = "recovery";
				return { user: makeMe({ session_scope: "recovery" }) };
			},
			"POST /api/v1/me/passkeys/options": { challenge: "abc" },
			"POST /api/v1/me/passkeys/verify": () => {
				scope = "full";
				return new Response(
					JSON.stringify({
						passkey: {
							id: "0193a000-0000-7000-8000-0000000000bb",
							label: "Mac",
							created_at: "2026-11-30T00:00:00.000Z",
							last_used_at: null,
							backed_up: false,
						},
					}),
					{ status: 201, headers: { "Content-Type": "application/json" } },
				);
			},
			"GET /api/v1/me/passkeys": { items: [] },
			"GET /api/v1/me/sessions": { items: [] },
		});
		renderApp({ path: "/recovery", api });

		fireEvent.change(await screen.findByLabelText("復旧コード"), {
			target: { value: "  code-1234  " },
		});
		fireEvent.click(screen.getByRole("button", { name: "ログインする" }));

		expect(
			await screen.findByRole("heading", { name: "新しいパスキーを追加してください" }),
		).toBeDefined();
		expect(api.callsTo("POST /api/v1/auth/recovery")[0]?.body).toEqual({
			recovery_code: "code-1234",
		});
		expect(screen.getByText("15分以内にパスキーを追加してください")).toBeDefined();
		expect(screen.getByText(/復旧コードを入力してから15分で切れます/)).toBeDefined();
		// 復旧用のログイン中は、メニューに本棚や設定を出さない
		expect(screen.queryByRole("link", { name: "設定" })).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "この端末にパスキーを追加する" }));
		expect(await screen.findByRole("heading", { name: "設定" })).toBeDefined();
		expect(screen.getByText("パスキーを追加しました")).toBeDefined();
		expect(api.callsTo("POST /api/v1/me/passkeys/verify")[0]?.body).toMatchObject({
			response: { type: "public-key" },
		});
	});

	it("復旧用のログイン中に他の画面を開くと、パスキーの追加画面に戻される", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe({ session_scope: "recovery" }),
		});
		renderApp({ path: "/settings", api });
		expect(
			await screen.findByRole("heading", { name: "新しいパスキーを追加してください" }),
		).toBeDefined();
		expect(window.location.pathname).toBe("/recovery/passkey");
	});

	it("コードが違うときは、理由を区別しない文言を出す", async () => {
		const api = createMockApi({
			...ANONYMOUS,
			"POST /api/v1/auth/recovery": () => apiError("authentication_failed"),
		});
		renderApp({ path: "/recovery", api });
		fireEvent.change(await screen.findByLabelText("復旧コード"), { target: { value: "wrong" } });
		fireEvent.click(screen.getByRole("button", { name: "ログインする" }));
		expect((await screen.findByRole("alert")).textContent).toContain("認証に失敗しました");
	});
});

describe("ログアウト", () => {
	it("ログアウトに失敗したら、その旨を表示し、ログインしたままであることを伝える", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/me/readings": { items: [], next_cursor: null },
			"POST /api/v1/auth/logout": () => apiError("internal"),
		});
		renderApp({ path: "/", api });
		fireEvent.click(await screen.findByRole("button", { name: "ログアウト" }));
		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("ログアウトできませんでした");
		expect(alert.textContent).toContain("この端末はまだログインしたままです");
		expect(screen.getByRole("button", { name: "ログアウト" })).toBeDefined();
	});

	it("ログアウトすると未ログインのトップに戻る", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/me/readings": { items: [], next_cursor: null },
			"POST /api/v1/auth/logout": () => noContent(),
		});
		renderApp({ path: "/", api });
		fireEvent.click(await screen.findByRole("button", { name: "ログアウト" }));
		await waitFor(() =>
			expect(screen.getAllByRole("link", { name: "ログイン" }).length).toBeGreaterThan(0),
		);
		expect(screen.queryByRole("button", { name: "ログアウト" })).toBeNull();
		expect(api.callsTo("POST /api/v1/auth/logout")[0]?.headers.get("Content-Type")).toBe(
			"application/json",
		);
	});
});
