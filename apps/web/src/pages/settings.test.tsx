import type { MeResponse } from "@libx/shared";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Routes } from "../test/harness";
import {
	apiError,
	createFakePasskeys,
	createMockApi,
	describedText,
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

const VISIBILITY_NOTE_TEXT =
	"非公開にすると、libx はただちに配信を止めます。直前に閲覧していた人の画面には最大60秒残ることがあります。すでに第三者（X のカード、埋め込み先、アーカイブ）が取得・保存したものは、libx からは消せません。";

function settingsRoutes(me: () => MeResponse, extra: Routes = {}): Routes {
	return {
		"GET /api/v1/me": () => me(),
		"GET /api/v1/me/passkeys": { items: [PASSKEY_A, PASSKEY_B] },
		"GET /api/v1/me/sessions": { items: [SESSION_CURRENT, SESSION_OTHER] },
		...extra,
	};
}

describe("公開設定", () => {
	it("選んだだけでは保存されず、「保存する」で PATCH する。告知は、選んだ時点（保存の直前）に設計書の文言で出す", async () => {
		let me = makeMe({ counts: { reading: 1, finished: 4, total: 5 } });
		const api = createMockApi(
			settingsRoutes(() => me, {
				"PATCH /api/v1/me": (call) => {
					me = { ...me, ...(call.body as Partial<MeResponse>) };
					return me;
				},
			}),
		);
		renderApp({ path: "/settings/sharing", api });

		const section = await screen.findByRole("region", { name: "公開設定" });
		// ふだんは、いまの状態を1行で示すだけ
		expect(within(section).getByText("いまは非公開です。")).toBeDefined();
		expect(within(section).queryByRole("radio")).toBeNull();
		expect(section.textContent).not.toContain("最大60秒");

		fireEvent.click(within(section).getByRole("button", { name: "変更" }));
		const save = within(section).getByRole("button", { name: "公開設定を保存する" });
		expect(save.getAttribute("aria-disabled")).toBe("true");

		// 選ぶ（キーボードの矢印キーでも同じ change が起きる）だけでは、公開されない
		fireEvent.click(within(section).getByRole("radio", { name: /公開する/ }));
		expect(api.callsTo("PATCH /api/v1/me")).toHaveLength(0);
		expect(within(section).getByText("いまは非公開です。")).toBeDefined();
		// 何が公開されるか・非公開にしても消せないものを、保存の前に示す
		const warning = within(section).getByText("保存すると、次の内容が誰にでも見えるようになります");
		expect(warning.parentElement?.textContent).toContain(
			"表示名（テスト読者）とユーザーネーム（@test_reader）",
		);
		expect(warning.parentElement?.textContent).toContain("全部で 5 冊");
		expect(warning.parentElement?.textContent).toContain(VISIBILITY_NOTE_TEXT);
		// 告知は、表示された時点で読み上げられ（role="status"）、保存ボタンの説明にもなっている
		// （Tab で保存ボタンへ進んだときに、告知を聞かずに保存できない）
		expect(warning.parentElement?.getAttribute("role")).toBe("status");
		expect(describedText(save)).toContain("次の内容が誰にでも見えるようになります");
		expect(describedText(save)).toContain(VISIBILITY_NOTE_TEXT);
		// 保存中に選択肢を無効にしない（フォーカスを失わせない）
		expect(section.querySelector("fieldset")?.hasAttribute("disabled")).toBe(false);

		// 選び直せば、保存せずに取りやめられる
		fireEvent.click(within(section).getByRole("radio", { name: /非公開にする/ }));
		expect(save.getAttribute("aria-disabled")).toBe("true");
		expect(describedText(save)).toBe("");
		expect(api.callsTo("PATCH /api/v1/me")).toHaveLength(0);

		fireEvent.click(within(section).getByRole("radio", { name: /公開する/ }));
		fireEvent.click(save);
		const link = await within(section).findByRole("link", { name: "/users/test_reader" });
		expect(link.getAttribute("href")).toBe("/users/test_reader");
		expect(within(section).getByText("公開中です。")).toBeDefined();
		expect(api.callsTo("PATCH /api/v1/me")[0]?.body).toEqual({ profile_visibility: "public" });

		// 公開 → 非公開: 設計書の文言（60秒、第三者が保存済みのものは消せない）を、選んだ時点で出す
		fireEvent.click(within(section).getByRole("button", { name: "変更" }));
		fireEvent.click(within(section).getByRole("radio", { name: /非公開にする/ }));
		expect(section.textContent).toContain(VISIBILITY_NOTE_TEXT);
		expect(
			describedText(within(section).getByRole("button", { name: "公開設定を保存する" })),
		).toContain(VISIBILITY_NOTE_TEXT);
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
		renderApp({ path: "/settings/profile", api });
		const section = await screen.findByRole("region", { name: "プロフィール" });
		fireEvent.click(within(section).getByRole("button", { name: "変更" }));
		const input = within(section).getByLabelText("新しい表示名");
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
		renderApp({ path: "/settings/sharing", api });
		const section = await screen.findByRole("region", { name: "埋め込み" });
		fireEvent.click(within(section).getByRole("button", { name: "コードを作る" }));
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
		renderApp({ path: "/settings/security", api, passkeys });

		const trigger = await screen.findByRole("button", { name: "「iPhone」を削除する" });
		// 一覧の「削除」は危険な操作の見た目で、押すとまず確認を求める（すぐには削除しない）
		expect(trigger.className).toContain("button--danger-quiet");
		fireEvent.click(trigger);
		const sure = screen.getByRole("dialog", { name: "パスキーを削除しますか" });
		expect(describedText(sure)).toContain("「iPhone」を削除します。元に戻せません。");
		expect(describedText(sure)).toContain("このパスキーでログインできなくなります");
		expect(api.callsTo(`DELETE /api/v1/me/passkeys/${PASSKEY_B.id}`)).toHaveLength(0);
		fireEvent.click(within(sure).getByRole("button", { name: "削除する" }));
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
		expect(screen.getByText(/最後の1つは削除できません/)).toBeDefined();
	});

	it("再認証をやめたら、操作は実行されない", async () => {
		const api = createMockApi(
			settingsRoutes(() => makeMe(), {
				[`DELETE /api/v1/me/passkeys/${PASSKEY_B.id}`]: () => apiError("reauth_required"),
			}),
		);
		renderApp({ path: "/settings/security", api });
		fireEvent.click(await screen.findByRole("button", { name: "「iPhone」を削除する" }));
		fireEvent.click(
			within(screen.getByRole("dialog", { name: "パスキーを削除しますか" })).getByRole("button", {
				name: "削除する",
			}),
		);
		const reauth = await screen.findByRole("dialog", { name: "本人確認" });
		expect(describedText(reauth)).toContain("パスキーでもう一度本人確認をしてください");
		fireEvent.click(within(reauth).getByRole("button", { name: "やめる" }));
		await waitFor(() => expect(screen.queryByRole("heading", { name: "本人確認" })).toBeNull());
		expect(api.callsTo(`DELETE /api/v1/me/passkeys/${PASSKEY_B.id}`)).toHaveLength(1);
		expect(screen.getByText("iPhone")).toBeDefined();
		expect(screen.queryByRole("alert")).toBeNull();
	});
});

describe("パスキーの削除の確認", () => {
	it("確認で「やめる」を選べば、何も送らない", async () => {
		const api = createMockApi(settingsRoutes(() => makeMe()));
		renderApp({ path: "/settings/security", api });
		fireEvent.click(await screen.findByRole("button", { name: "「iPhone」を削除する" }));
		const sure = screen.getByRole("dialog", { name: "パスキーを削除しますか" });
		fireEvent.click(within(sure).getByRole("button", { name: "やめる" }));
		expect(screen.queryByRole("dialog", { name: "パスキーを削除しますか" })).toBeNull();
		expect(api.calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
		expect(screen.getByText("iPhone")).toBeDefined();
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
		renderApp({ path: "/settings/security", api, passkeys });

		const section = await screen.findByRole("region", { name: "パスキー" });
		fireEvent.click(await within(section).findByRole("button", { name: "パスキーを追加" }));
		fireEvent.change(within(section).getByLabelText("追加するパスキーの名前"), {
			target: { value: "iPhone" },
		});
		fireEvent.click(within(section).getByRole("button", { name: "この端末に追加する" }));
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
		renderApp({ path: "/settings/security", api, passkeys });
		const section = await screen.findByRole("region", { name: "パスキー" });
		fireEvent.click(await within(section).findByRole("button", { name: "パスキーを追加" }));
		fireEvent.click(within(section).getByRole("button", { name: "この端末に追加する" }));
		const dialog = await screen.findByRole("dialog", { name: "本人確認" });
		fireEvent.click(within(dialog).getByRole("button", { name: "やめる" }));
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
		renderApp({ path: "/settings/security", api });
		const section = await screen.findByRole("region", { name: "復旧コード" });
		expect(within(section).getByText("3 個")).toBeDefined();
		// 再発行の告知は、実行の直前（確認ダイアログ）に出す
		fireEvent.click(within(section).getByRole("button", { name: "再発行" }));
		const dialog = screen.getByRole("dialog", { name: "復旧コードを再発行しますか" });
		// 告知はダイアログの説明として結ばれていて、開いたときに読み上げられる
		expect(describedText(dialog)).toContain("いま持っている復旧コードはすべて使えなくなります");
		expect(describedText(dialog)).toContain("両方失うと、アカウントは復旧できません");
		expect(api.callsTo("POST /api/v1/me/recovery-codes")).toHaveLength(0);
		fireEvent.click(within(dialog).getByRole("button", { name: "再発行する" }));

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
			expect(window.location.pathname).toBe("/settings/security");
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
		renderApp({ path: "/settings/security", api });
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
	it("告知は確認ダイアログに出し、ユーザーネームを入力するまで実行できない。削除後は未ログインのトップに戻る", async () => {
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
		renderApp({ path: "/settings/data", api });
		const section = await screen.findByRole("region", { name: "アカウントの削除" });
		fireEvent.click(within(section).getByRole("button", { name: "削除する…" }));
		const dialog = screen.getByRole("dialog", { name: "アカウントを削除しますか" });
		// 告知はダイアログの説明として結ばれていて、開いたときに読み上げられる
		// （フォーカスは確認の入力欄に移るので、結ばれていないと告知を聞かずに削除できてしまう）
		const told = describedText(dialog);
		expect(told).toContain(
			"ユーザーネーム @test_reader は、あなたを含め誰も二度と使えなくなります",
		);
		expect(told).toContain("すでに X に投稿した内容は、libx からは消せません");
		expect(told).toContain("元に戻せません");

		const button = within(dialog).getByRole("button", { name: "アカウントを削除する" });
		expect(button.hasAttribute("disabled")).toBe(true);
		fireEvent.change(within(dialog).getByLabelText(/確認のため/), {
			target: { value: "test_other" },
		});
		expect(button.hasAttribute("disabled")).toBe(true);
		fireEvent.change(within(dialog).getByLabelText(/確認のため/), {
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

describe("設定の区分", () => {
	it("/settings は最初の区分へ移る。区分ごとに URL で直接開ける", async () => {
		const api = createMockApi(settingsRoutes(() => makeMe()));
		renderApp({ path: "/settings", api });
		expect(await screen.findByRole("region", { name: "プロフィール" })).toBeDefined();
		expect(window.location.pathname).toBe("/settings/profile");
		const nav = screen.getByRole("navigation", { name: "設定の区分" });
		expect(
			within(nav).getByRole("link", { name: "プロフィール" }).getAttribute("aria-current"),
		).toBe("page");

		fireEvent.click(within(nav).getByRole("link", { name: "ログインと安全" }));
		expect(await screen.findByRole("region", { name: "パスキー" })).toBeDefined();
		expect(window.location.pathname).toBe("/settings/security");
		expect(screen.queryByRole("region", { name: "プロフィール" })).toBeNull();
	});

	it("知らない区分は、最初の区分へ移る", async () => {
		const api = createMockApi(settingsRoutes(() => makeMe()));
		renderApp({ path: "/settings/unknown", api });
		expect(await screen.findByRole("region", { name: "プロフィール" })).toBeDefined();
		expect(window.location.pathname).toBe("/settings/profile");
	});

	it("パスキーが1つだけのときの注意は、設定の「パスキー」に控えめに出す", async () => {
		const api = createMockApi(
			settingsRoutes(() => makeMe({ passkey_count: 1 }), {
				"GET /api/v1/me/passkeys": { items: [PASSKEY_A] },
			}),
		);
		renderApp({ path: "/settings/security", api });
		const section = await screen.findByRole("region", { name: "パスキー" });
		expect(await within(section).findByText(/パスキーが1つだけです/)).toBeDefined();
	});
});
