import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bindings } from "../src/env";
import { createTurnstileClient, TURNSTILE_SITEVERIFY_URL } from "../src/external/turnstile";
import { verifyTurnstile } from "../src/services/turnstile";
import { registerOptions } from "./helpers/auth-flow";

// 本物の siteverify クライアント（external/turnstile.ts）を、外向きの fetch を差し替えて確かめる。
// スタブは使わない（EXTERNAL_STUBS を外す）。

const bindings = env as unknown as Bindings;
const expected = {
	TURNSTILE_EXPECTED_HOSTNAME: "libx.ngstk.jp",
	TURNSTILE_EXPECTED_ACTION: "register",
};

afterEach(() => {
	vi.restoreAllMocks();
});

function mockFetch(handler: (request: Request) => Response | Promise<Response>) {
	const calls: Array<{ url: string; body: URLSearchParams; signal: AbortSignal | null }> = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const request = new Request(input as RequestInfo, init);
		calls.push({
			url: request.url,
			body: new URLSearchParams(await request.clone().text()),
			signal: (init?.signal as AbortSignal | undefined) ?? null,
		});
		return handler(request);
	});
	return calls;
}

const ok = (body: unknown) => () => Response.json(body);
const verify = (token = "tok") =>
	verifyTurnstile(expected, createTurnstileClient(bindings), token, "203.0.113.5");

describe("Turnstile の検証（本物のクライアント）", () => {
	it("siteverify にシークレット・トークン・IP・idempotency_key を送り、タイムアウトを付ける", async () => {
		const calls = mockFetch(ok({ success: true, hostname: "libx.ngstk.jp", action: "register" }));
		expect(await verify("the-token")).toBe(true);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe(TURNSTILE_SITEVERIFY_URL);
		expect(calls[0]?.body.get("secret")).toBe(bindings.TURNSTILE_SECRET);
		expect(calls[0]?.body.get("response")).toBe("the-token");
		expect(calls[0]?.body.get("remoteip")).toBe("203.0.113.5");
		expect(calls[0]?.body.get("idempotency_key")).toMatch(/^[A-Za-z0-9_-]{16,}$/);
		expect(calls[0]?.signal).not.toBeNull();
	});

	it.each([
		[
			"success が false",
			{
				success: false,
				hostname: "libx.ngstk.jp",
				action: "register",
				"error-codes": ["invalid-input-response"],
			},
		],
		["hostname 違い", { success: true, hostname: "evil.example", action: "register" }],
		["hostname なし", { success: true, action: "register" }],
		["テスト用キーの応答（example.com）", { success: true, hostname: "example.com" }],
		["action 違い", { success: true, hostname: "libx.ngstk.jp", action: "login" }],
		["action なし", { success: true, hostname: "libx.ngstk.jp" }],
		["success が文字列", { success: "true", hostname: "libx.ngstk.jp", action: "register" }],
		["配列", [true]],
		["null", null],
	])("[SEC-15] %s は不合格", async (_label, body) => {
		mockFetch(ok(body));
		expect(await verify()).toBe(false);
	});

	it("[SEC-15] siteverify の 500 は不合格。同じ idempotency_key で1回だけ再試行する", async () => {
		const calls = mockFetch(() => new Response("error", { status: 500 }));
		expect(await verify()).toBe(false);
		expect(calls).toHaveLength(2);
		expect(calls[0]?.body.get("idempotency_key")).toBe(calls[1]?.body.get("idempotency_key"));
	});

	it("[SEC-15] タイムアウト・通信失敗・JSON でない応答は不合格（fail closed）", async () => {
		for (const handler of [
			() => Promise.reject(new DOMException("The operation timed out", "TimeoutError")),
			() => Promise.reject(new TypeError("network error")),
			() => new Response("<html>not json</html>", { status: 200 }),
			() => new Response("", { status: 200 }),
		]) {
			const calls = mockFetch(handler);
			expect(await verify()).toBe(false);
			expect(calls).toHaveLength(2);
			vi.restoreAllMocks();
		}
	});

	it("[SEC-15] internal-error は1回だけ再試行し、2回目が合格なら合格。2回とも失敗なら不合格", async () => {
		let count = 0;
		const calls = mockFetch(() => {
			count += 1;
			return count === 1
				? Response.json({ success: false, "error-codes": ["internal-error"] })
				: Response.json({ success: true, hostname: "libx.ngstk.jp", action: "register" });
		});
		expect(await verify()).toBe(true);
		expect(calls).toHaveLength(2);

		vi.restoreAllMocks();
		const again = mockFetch(ok({ success: false, "error-codes": ["internal-error"] }));
		expect(await verify()).toBe(false);
		expect(again).toHaveLength(2);
	});

	it("[SEC-15] 期待アクションが空文字のときだけ action の照合を省略する。hostname は省略しない", async () => {
		const local = { TURNSTILE_EXPECTED_HOSTNAME: "example.com", TURNSTILE_EXPECTED_ACTION: "" };
		const client = createTurnstileClient(bindings);
		mockFetch(ok({ success: true, hostname: "example.com" }));
		expect(await verifyTurnstile(local, client, "t", null)).toBe(true);
		vi.restoreAllMocks();
		mockFetch(ok({ success: true, hostname: "libx.ngstk.jp" }));
		expect(await verifyTurnstile(local, client, "t", null)).toBe(false);
	});

	it("[SEC-15] スタブを使わない設定（EXTERNAL_STUBS なし）では、register/options が本物の siteverify の結果に従う", async () => {
		const calls = mockFetch(ok({ success: false, "error-codes": ["invalid-input-response"] }));
		const rejected = await registerOptions({}, { env: { EXTERNAL_STUBS: "0" } });
		expect(rejected.response.status).toBe(422);
		expect(rejected.flow).toBeUndefined();
		expect(calls.length).toBeGreaterThan(0);

		vi.restoreAllMocks();
		mockFetch(ok({ success: true, hostname: "example.com" }));
		const accepted = await registerOptions({}, { env: { EXTERNAL_STUBS: "0" } });
		expect(accepted.response.status).toBe(200);
		expect(accepted.flow).toBeDefined();

		// 通信できなければ拒否（fail closed）
		vi.restoreAllMocks();
		mockFetch(() => Promise.reject(new TypeError("network error")));
		const failed = await registerOptions({}, { env: { EXTERNAL_STUBS: "0" } });
		expect(failed.response.status).toBe(422);
		expect(failed.flow).toBeUndefined();
	});
});
