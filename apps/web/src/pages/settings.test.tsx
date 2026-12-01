import type { MeResponse } from "@libx/shared";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Routes } from "../test/harness";
import {
	apiError,
	createFakePasskeys,
	createMockApi,
	json,
	makeMe,
	noContent,
	renderApp,
} from "../test/harness";

const PASSKEY_A = {
	id: "0193a000-0000-7000-8000-0000000000b1",
	label: "Mac",
	created_at: "2026-11-01T00:00:00.000Z",
	last_used_at: "2026-11-30T00:00:00.000Z",
	backed_up: true,
};
const PASSKEY_B = { ...PASSKEY_A, id: "0193a000-0000-7000-8000-0000000000b2", label: "iPhone" };

const SESSION_CURRENT = {
	id: "0193a000-0000-7000-8000-0000000000c1",
	current: true,
	auth_method: "passkey",
	user_agent_summary: "Chrome / macOS",
	created_at: "2026-11-30T00:00:00.000Z",
	last_seen_at: "2026-11-30T01:00:00.000Z",
};
const SESSION_OTHER = {
	...SESSION_CURRENT,
	id: "0193a000-0000-7000-8000-0000000000c2",
	current: false,
	user_agent_summary: "Safari / iOS",
};

function settingsRoutes(me: () => MeResponse, extra: Routes = {}): Routes {
	return {
		"GET /api/v1/me": () => me(),
		"GET /api/v1/me/passkeys": { items: [PASSKEY_A, PASSKEY_B] },
		"GET /api/v1/me/sessions": { items: [SESSION_CURRENT, SESSION_OTHER] },
		...extra,
	};
}

describe("公開設定", () => {
	it("設計書の文言で説明する。選んだだけでは保存されず、「保存する」で PATCH して表示が変わる", async () => {
		let me = makeMe({ counts: { reading: 1, finished: 4, total: 5 } });
		const api = createMockApi(
			settingsRoutes(() => me, {
				"PATCH /api/v1/me": (call) => {
					me = { ...me, ...(call.body as Partial<MeResponse>) };
					return me;
				},
			}),
		);
		renderApp({ path: "/settings", api });

		const section = await screen.findByRole("region", { name: "公開設定" });
		expect(section.textContent).toContain(
			"非公開にすると、libx はただちに配信を止めます。直前に閲覧していた人の画面には最大60秒残ることがあります。すでに第三者（X のカード、埋め込み先、アーカイブ）が取得・保存したものは、libx からは消せません。",
		);
		expect(within(section).getByText("いまは非公開です。")).toBeDefined();
		const save = within(section).getByRole("button", { name: "公開設定を保存する" });
		expect(save.getAttribute("aria-disabled")).toBe("true");
		// 非公開のあいだ、埋め込みは表示できない旨を出す
		expect(
			within(screen.getByRole("region", { name: "自分のサイトに埋め込む" })).getByText(
				/「表示できません」と表示されます/,
			),
		).toBeDefined();

		// 選ぶ（キーボードの矢印キーでも同じ change が起きる）だけでは、公開されない
		fireEvent.click(within(section).getByRole("radio", { name: /公開する/ }));
		expect(api.callsTo("PATCH /api/v1/me")).toHaveLength(0);
		expect(within(section).getByText("いまは非公開です。")).toBeDefined();
		// 何が公開されるかを、保存の前に示す
		const warning = within(section).getByText("保存すると、次の内容が誰にでも見えるようになります");
		expect(warning.parentElement?.textContent).toContain(
			"表示名（テスト読者）とユーザーネーム（@test_reader）",
		);
		expect(warning.parentElement?.textContent).toContain("全部で 5 冊");
		// 保存中に選択肢を無効にしない（フォーカスを失わせない）
		expect(section.querySelector("fieldset")?.hasAttribute("disabled")).toBe(false);

		// 選び直せば、保存せずに取りやめられる
		fireEvent.click(within(section).getByRole("radio", { name: /非公開にする/ }));
		expect(save.getAttribute("aria-disabled")).toBe("true");
		expect(api.callsTo("PATCH /api/v1/me")).toHaveLength(0);

		fireEvent.click(within(section).getByRole("radio", { name: /公開する/ }));
		fireEvent.click(save);
		const link = await within(section).findByRole("link", { name: "公開ページを見る" });
		expect(link.getAttribute("href")).toBe("/users/test_reader");
		expect(api.callsTo("PATCH /api/v1/me")[0]?.body).toEqual({ profile_visibility: "public" });

		fireEvent.click(within(section).getByRole("radio", { name: /非公開にする/ }));
		expect(api.callsTo("PATCH /api/v1/me")).toHaveLength(1);
		fireEvent.click(within(section).getByRole("button", { name: "公開設定を保存する" }));
		expect(await within(section).findByText("いまは非公開です。")).toBeDefined();
		expect(api.callsTo("PATCH /api/v1/me")[1]?.body).toEqual({ profile_visibility: "private" });
	});
});

describe("表示名", () => {
	it("禁止語を含む表示名は送らない。正しければ PATCH する", async () => {
		let me = makeMe();
		const api = createMockApi(
			settingsRoutes(() => me, {
				"PATCH /api/v1/me": (call) => {
					me = { ...me, ...(call.body as Partial<MeResponse>) };
					return me;
				},
			}),
		);
		renderApp({ path: "/settings", api });
		const section = await screen.findByRole("region", { name: "プロフィール" });
		const input = within(section).getByLabelText("表示名");
		const save = within(section).getByRole("button", { name: "表示名を保存する" });

		fireEvent.change(input, { target: { value: "ｌｉｂｘ公式" } });
		expect(within(section).getByText(/使えない語/)).toBeDefined();
		expect(save.hasAttribute("disabled")).toBe(true);

		fireEvent.change(input, { target: { value: "  新しい名前  " } });
		fireEvent.click(save);
		expect(await within(section).findByText("保存しました")).toBeDefined();
		expect(api.callsTo("PATCH /api/v1/me")[0]?.body).toEqual({ display_name: "新しい名前" });
	});
});

describe("埋め込みコード", () => {
	it("view と limit を選ぶと、コードと推奨の高さが変わる", async () => {
		const api = createMockApi(settingsRoutes(() => makeMe({ profile_visibility: "public" })));
		renderApp({ path: "/settings", api });
		const section = await screen.findByRole("region", { name: "自分のサイトに埋め込む" });
		const code = within(section).getByLabelText("埋め込みコード") as HTMLTextAreaElement;
		expect(code.value).toContain(
			"/embed/users/test_reader?view=shelf&amp;limit=12&amp;theme=light",
		);
		const before = /height="(\d+)"/.exec(code.value)?.[1];

		fireEvent.change(within(section).getByLabelText("表示する内容"), {
			target: { value: "reading" },
		});
		fireEvent.change(within(section).getByLabelText("冊数"), { target: { value: "30" } });
		expect(code.value).toContain("view=reading&amp;limit=30");
		const after = /height="(\d+)"/.exec(code.value)?.[1];
		expect(Number(after)).toBeGreaterThan(Number(before));
		expect(within(section).getByText(new RegExp(`高さ ${after}px`))).toBeDefined();
	});
});

describe("パスキーの削除と再認証", () => {
	it("reauth_required が返ったら再認証を求め、再認証の後に同じ操作をやり直す", async () => {
		let reauthenticated = false;
		let items = [PASSKEY_A, PASSKEY_B];
		const api = createMockApi(
			settingsRoutes(() => makeMe(), {
				"GET /api/v1/me/passkeys": () => ({ items }),
				[`DELETE /api/v1/me/passkeys/${PASSKEY_B.id}`]: () => {
					if (!reauthenticated) return apiError("reauth_required");
					items = [PASSKEY_A];
					return noContent();
				},
				"POST /api/v1/auth/reauth/options": { challenge: "abc", userVerification: "required" },
				"POST /api/v1/auth/reauth/verify": () => {
					reauthenticated = true;
					return noContent();
				},
			}),
		);
		const { passkeys, state } = createFakePasskeys();
		renderApp({ path: "/settings", api, passkeys });

		fireEvent.click(await screen.findByRole("button", { name: "「iPhone」を削除する" }));
		const confirm = await screen.findByRole("button", { name: "パスキーで確認する" });
		expect(screen.getByRole("heading", { name: "本人確認" })).toBeDefined();
		fireEvent.click(confirm);

		await waitFor(() => expect(screen.queryByText("iPhone")).toBeNull());
		expect(state.got).toBe(1);
		expect(api.callsTo(`DELETE /api/v1/me/passkeys/${PASSKEY_B.id}`)).toHaveLength(2);
		expect(api.callsTo("POST /api/v1/auth/reauth/verify")).toHaveLength(1);
		// 最後の1つは削除できない
		expect(screen.getByRole("button", { name: "「Mac」を削除する" }).hasAttribute("disabled")).toBe(
			true,
		);
		expect(screen.getByText("最後の1つのパスキーは削除できません。")).toBeDefined();
	});

	it("再認証をやめたら、操作は実行されない", async () => {
		const api = createMockApi(
			settingsRoutes(() => makeMe(), {
				[`DELETE /api/v1/me/passkeys/${PASSKEY_B.id}`]: () => apiError("reauth_required"),
			}),
		);
		renderApp({ path: "/settings", api });
		fireEvent.click(await screen.findByRole("button", { name: "「iPhone」を削除する" }));
		fireEvent.click(await screen.findByRole("button", { name: "やめる" }));
		await waitFor(() => expect(screen.queryByRole("heading", { name: "本人確認" })).toBeNull());
		expect(api.callsTo(`DELETE /api/v1/me/passkeys/${PASSKEY_B.id}`)).toHaveLength(1);
		expect(screen.getByText("iPhone")).toBeDefined();
		expect(screen.queryByRole("alert")).toBeNull();
	});
});

describe("パスキーの追加と再認証", () => {
	it("reauth_required が返ったら再認証を求め、再認証の後に追加をやり直す", async () => {
		let reauthenticated = false;
		let items = [PASSKEY_A];
		const api = createMockApi(
			settingsRoutes(() => makeMe(), {
				"GET /api/v1/me/passkeys": () => ({ items }),
				"POST /api/v1/me/passkeys/options": () =>
					reauthenticated ? { challenge: "abc" } : apiError("reauth_required"),
				"POST /api/v1/me/passkeys/verify": () => {
					items = [PASSKEY_A, PASSKEY_B];
					return json({ passkey: PASSKEY_B }, 201);
				},
				"POST /api/v1/auth/reauth/options": { challenge: "abc", userVerification: "required" },
				"POST /api/v1/auth/reauth/verify": () => {
					reauthenticated = true;
					return noContent();
				},
			}),
		);
		const { passkeys, state } = createFakePasskeys();
		renderApp({ path: "/settings", api, passkeys });

		const section = await screen.findByRole("region", { name: "パスキー" });
		fireEvent.change(within(section).getByLabelText("追加するパスキーの名前"), {
			target: { value: "iPhone" },
		});
		fireEvent.click(within(section).getByRole("button", { name: "パスキーを追加する" }));
		// 再認証が済むまで、認証器での作成は始まらない
		fireEvent.click(await screen.findByRole("button", { name: "パスキーで確認する" }));

		expect(await within(section).findByText("パスキーを追加しました")).toBeDefined();
		expect(state).toEqual({ created: 1, got: 1 });
		expect(api.callsTo("POST /api/v1/me/passkeys/options")).toHaveLength(2);
		expect(api.callsTo("POST /api/v1/me/passkeys/verify")[0]?.body).toMatchObject({
			label: "iPhone",
		});
		expect(await within(section).findByText("iPhone")).toBeDefined();
	});

	it("再認証をやめたら、パスキーは追加されず、エラーも出さない", async () => {
		const api = createMockApi(
			settingsRoutes(() => makeMe(), {
				"POST /api/v1/me/passkeys/options": () => apiError("reauth_required"),
			}),
		);
		const { passkeys, state } = createFakePasskeys();
		renderApp({ path: "/settings", api, passkeys });
		const section = await screen.findByRole("region", { name: "パスキー" });
		fireEvent.click(within(section).getByRole("button", { name: "パスキーを追加する" }));
		fireEvent.click(await screen.findByRole("button", { name: "やめる" }));
		await waitFor(() => expect(screen.queryByRole("heading", { name: "本人確認" })).toBeNull());
		expect(state.created).toBe(0);
		expect(screen.queryByRole("alert")).toBeNull();
	});
});

describe("復旧コードの再発行", () => {
	it("再発行したコードを、保管の注意つきで表示する", async () => {
		const codes = Array.from({ length: 8 }, (_, index) => `code-${index}-abcdefgh`);
		const api = createMockApi(
			settingsRoutes(() => makeMe({ recovery_codes_remaining: 3 }), {
				"POST /api/v1/me/recovery-codes": { recovery_codes: codes },
			}),
		);
		renderApp({ path: "/settings", api });
		const section = await screen.findByRole("region", { name: "復旧コード" });
		expect(within(section).getByText("3 個")).toBeDefined();
		fireEvent.click(within(section).getByRole("button", { name: "復旧コードを再発行する" }));

		const list = await within(section).findByRole("list", { name: "復旧コード" });
		expect(within(list).getAllByRole("listitem")).toHaveLength(8);
		expect(section.textContent).toContain("パスワードと同等以上に厳重に保管してください");
		expect(section.textContent).toContain("復旧コードを盗まれると、アカウントを奪われます");
		expect(section.textContent).toContain(
			"パスキーと復旧コードを両方失うと、アカウントは復旧できません",
		);

		// コードを表示しているあいだは、画面を離れる前に確認する
		const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
		try {
			fireEvent.click(screen.getByRole("link", { name: "本棚" }));
			expect(confirm).toHaveBeenCalledTimes(1);
			expect(confirm.mock.calls[0]?.[0]).toContain("復旧コードは二度と表示されません");
			expect(window.location.pathname).toBe("/settings");
			expect(within(section).getByRole("list", { name: "復旧コード" })).toBeDefined();
			// 再読み込み・タブを閉じる操作には、ブラウザの警告を出す
			const unload = new Event("beforeunload", { cancelable: true });
			window.dispatchEvent(unload);
			expect(unload.defaultPrevented).toBe(true);

			// 閉じた後は、確認なしで移動できる
			fireEvent.click(within(section).getByRole("button", { name: "保管したので閉じる" }));
			const after = new Event("beforeunload", { cancelable: true });
			window.dispatchEvent(after);
			expect(after.defaultPrevented).toBe(false);
		} finally {
			confirm.mockRestore();
		}
	});
});

describe("ログイン中の端末", () => {
	it("他の端末を個別にログアウトさせられる。この端末には失効ボタンを出さない", async () => {
		let items = [SESSION_CURRENT, SESSION_OTHER];
		const api = createMockApi(
			settingsRoutes(() => makeMe(), {
				"GET /api/v1/me/sessions": () => ({ items }),
				[`DELETE /api/v1/me/sessions/${SESSION_OTHER.id}`]: () => {
					items = [SESSION_CURRENT];
					return noContent();
				},
			}),
		);
		renderApp({ path: "/settings", api });
		const section = await screen.findByRole("region", { name: "ログイン中の端末" });
		expect(await within(section).findByText("この端末")).toBeDefined();
		const buttons = within(section).getAllByRole("button", { name: /をログアウトさせる$/ });
		expect(buttons).toHaveLength(1);
		const [revoke] = buttons;
		if (!revoke) throw new Error("ボタンがありません");
		fireEvent.click(revoke);
		await waitFor(() => expect(within(section).queryByText("Safari / iOS")).toBeNull());
	});
});

describe("アカウント削除", () => {
	it("注意を表示し、ユーザーネームを入力するまで実行できない。削除後は未ログインのトップに戻る", async () => {
		let deleted = false;
		const api = createMockApi(
			settingsRoutes(() => makeMe(), {
				"GET /api/v1/me": () => (deleted ? apiError("unauthenticated") : makeMe()),
				"DELETE /api/v1/me": () => {
					deleted = true;
					return noContent();
				},
			}),
		);
		renderApp({ path: "/settings", api });
		const section = await screen.findByRole("region", { name: "アカウントを削除する" });
		expect(section.textContent).toContain(
			"ユーザーネーム @test_reader は、あなたを含め誰も二度と使えなくなります",
		);
		expect(section.textContent).toContain("すでに X に投稿した内容は、libx からは消せません");

		const button = within(section).getByRole("button", { name: "アカウントを削除する" });
		expect(button.hasAttribute("disabled")).toBe(true);
		fireEvent.change(within(section).getByLabelText(/確認のため/), {
			target: { value: "test_other" },
		});
		expect(button.hasAttribute("disabled")).toBe(true);
		fireEvent.change(within(section).getByLabelText(/確認のため/), {
			target: { value: "test_reader" },
		});
		fireEvent.click(button);

		expect(await screen.findByText("アカウントを削除しました")).toBeDefined();
		expect(window.location.pathname).toBe("/");
		expect(api.callsTo("DELETE /api/v1/me")[0]?.body).toEqual({
			confirm_username: "test_reader",
		});
		expect(screen.queryByRole("button", { name: "ログアウト" })).toBeNull();
	});
});
