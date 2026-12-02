import type { Book, ErrorCode, MeResponse, Reading } from "@libx/shared";
import { buildErrorBody, ERROR_STATUS } from "@libx/shared";
import { cleanup, render } from "@testing-library/react";
import { afterEach } from "vitest";
import { App } from "../App";
import { createApiClient } from "../api/client";
import type { Services } from "../app/services";
import type { PasskeyClient } from "../auth/passkeys";
import type { TurnstileApi } from "../auth/turnstile";

/**
 * コンポーネントテストの土台。API クライアントの境界（fetch）で応答を差し替える。
 * アプリのコードにはテスト用の分岐を入れず、ここで本物の hc クライアントに偽の fetch を渡す。
 */

export interface RecordedCall {
	method: string;
	path: string;
	search: URLSearchParams;
	body: unknown;
	headers: Headers;
}

type Handler = (call: RecordedCall) => object | Promise<object>;

/** `"GET /api/v1/me"` のようなキーで応答を決める。値がオブジェクトなら 200 の JSON として返す。 */
export type Routes = Record<string, Handler | object>;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	});
}

export function apiError(code: ErrorCode, headers: Record<string, string> = {}): Response {
	return json(buildErrorBody(code), ERROR_STATUS[code], headers);
}

export function noContent(): Response {
	return new Response(null, { status: 204 });
}

export function createMockApi(routes: Routes) {
	const calls: RecordedCall[] = [];
	const table: Routes = { ...routes };

	const fetchImpl: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		const text = await request.text();
		const call: RecordedCall = {
			method: request.method,
			path: url.pathname,
			search: url.searchParams,
			body: text === "" ? undefined : JSON.parse(text),
			headers: request.headers,
		};
		calls.push(call);
		const handler = table[`${call.method} ${call.path}`];
		if (handler === undefined) return apiError("not_found");
		const result = await (typeof handler === "function" ? (handler as Handler)(call) : handler);
		return result instanceof Response ? result : json(result);
	};

	return {
		calls,
		client: createApiClient("http://localhost", fetchImpl),
		/** 途中で応答を差し替える。 */
		set(key: string, handler: Handler | object) {
			table[key] = handler;
		},
		callsTo(key: string): RecordedCall[] {
			return calls.filter((call) => `${call.method} ${call.path}` === key);
		},
	};
}

export type MockApi = ReturnType<typeof createMockApi>;

/** 偽の認証器。呼ばれた回数を数え、決まった応答を返す。 */
export function createFakePasskeys(overrides: Partial<PasskeyClient> = {}) {
	const state = { created: 0, got: 0 };
	const passkeys: PasskeyClient = {
		isSupported: () => true,
		create: async () => {
			state.created += 1;
			return {
				id: "Y3JlZA",
				rawId: "Y3JlZA",
				type: "public-key",
				response: { clientDataJSON: "e30", attestationObject: "o2M" },
				clientExtensionResults: {},
			};
		},
		get: async () => {
			state.got += 1;
			return {
				id: "Y3JlZA",
				rawId: "Y3JlZA",
				type: "public-key",
				response: { clientDataJSON: "e30", authenticatorData: "SZY", signature: "MEU" },
				clientExtensionResults: {},
			};
		},
		...overrides,
	};
	return { passkeys, state };
}

/** 偽の Turnstile。描画されたらすぐにトークンを返し、渡された設定を記録する。 */
export function createFakeTurnstile(token = "test-turnstile-token") {
	const rendered: Array<{ sitekey: string; action: string }> = [];
	const api: TurnstileApi = {
		render: (_container, options) => {
			rendered.push({ sitekey: options.sitekey, action: options.action });
			queueMicrotask(() => options.callback(token));
			return `widget-${rendered.length}`;
		},
		remove: () => {},
	};
	return { load: async () => api, rendered };
}

export function renderApp(options: {
	path?: string;
	state?: unknown;
	api: MockApi;
	passkeys?: PasskeyClient;
	loadTurnstile?: Services["loadTurnstile"];
}) {
	window.history.replaceState(options.state ?? null, "", options.path ?? "/");
	const services: Services = {
		api: options.api.client,
		passkeys: options.passkeys ?? createFakePasskeys().passkeys,
		loadTurnstile: options.loadTurnstile ?? createFakeTurnstile().load,
	};
	return render(<App services={services} />);
}

afterEach(() => {
	cleanup();
	window.history.replaceState(null, "", "/");
});

// テストデータ（ユーザーネームは test_ で始める）

export function makeMe(overrides: Partial<MeResponse> = {}): MeResponse {
	return {
		username: "test_reader",
		display_name: "テスト読者",
		profile_visibility: "private",
		session_scope: "full",
		passkey_count: 2,
		recovery_codes_remaining: 8,
		counts: { reading: 0, finished: 0, total: 0 },
		...overrides,
	};
}

export function makeBook(overrides: Partial<Book> = {}): Book {
	return {
		id: "0193a000-0000-7000-8000-000000000001",
		title: "手入力の本",
		authors: ["著者 一郎"],
		publisher: "",
		published_on: "",
		source: "manual",
		...overrides,
	};
}

export function makeReading(overrides: Partial<Reading> = {}): Reading {
	return {
		id: "0193a000-0000-7000-8000-0000000000aa",
		book: makeBook(),
		status: "reading",
		visibility: "public",
		started_on: "2026-11-01",
		created_at: "2026-11-01T00:00:00.000Z",
		updated_at: "2026-11-01T00:00:00.000Z",
		...overrides,
	};
}

export const ANONYMOUS: Routes = {
	"GET /api/v1/me": () => apiError("unauthenticated"),
};

/** `aria-describedby` で結ばれた説明の文字（支援技術が、その要素に続けて読み上げるもの）。 */
export function describedText(element: Element): string {
	return (element.getAttribute("aria-describedby") ?? "")
		.split(/\s+/)
		.filter((id) => id !== "")
		.map((id) => document.getElementById(id)?.textContent ?? "")
		.join(" ");
}
