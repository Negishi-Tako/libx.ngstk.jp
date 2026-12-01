import { describe, expect, it } from "vitest";
import { call, isApiError } from "./call";
import { createApiClient, encodePathParam, UnsafePathParamError } from "./client";

function recordingClient() {
	const urls: string[] = [];
	const client = createApiClient("http://localhost", async (input, init) => {
		// ブラウザの fetch と同じように URL を正規化して記録する（ドットセグメントの除去を含む）
		const request = new Request(input, init);
		urls.push(`${request.method} ${new URL(request.url).pathname}`);
		return new Response(JSON.stringify({ error: { code: "not_found", message: "x" } }), {
			status: 404,
			headers: { "Content-Type": "application/json" },
		});
	});
	return { client, urls };
}

// レビュー（W-01）で使われた入力。どれも、符号化しないと `/api/v1/me` 系の URL になる
const TRAVERSALS = [
	"../../me",
	"..",
	".",
	"../me/readings",
	"a/../../../me",
	"..\\..\\me",
	"%2e%2e",
];

describe("API クライアントのパスの引数", () => {
	it("公開ユーザーの取得: 引数に何を渡しても、/api/v1/public/users/ の外を呼ばない", async () => {
		for (const username of TRAVERSALS) {
			const { client, urls } = recordingClient();
			await client.api.v1.public.users[":username"].$get({ param: { username } }).catch(() => null);
			await client.api.v1.public.users[":username"].readings
				.$get({ param: { username }, query: { status: "reading", limit: "100" } })
				.catch(() => null);
			for (const url of urls) {
				expect(url, username).toMatch(/^GET \/api\/v1\/public\/users\/[^/]+(\/readings)?$/);
			}
		}
	});

	it("記録の取得・更新・削除: 引数に何を渡しても、/api/v1/me/readings/{1区間} の外を呼ばない", async () => {
		for (const id of TRAVERSALS) {
			const { client, urls } = recordingClient();
			const readings = client.api.v1.me.readings[":id"];
			await readings.$get({ param: { id } }).catch(() => null);
			await readings.$patch({ param: { id }, json: { visibility: "private" } }).catch(() => null);
			await readings.$delete({ param: { id } }).catch(() => null);
			await client.api.v1.me.passkeys[":id"].$delete({ param: { id } }).catch(() => null);
			await client.api.v1.me.sessions[":id"].$delete({ param: { id } }).catch(() => null);
			for (const url of urls) {
				expect(url, id).toMatch(/^[A-Z]+ \/api\/v1\/me\/(readings|passkeys|sessions)\/[^/]+$/);
			}
		}
	});

	it("`.` と `..` はリクエストを送らず、「見つかりません」として扱う", async () => {
		const { client, urls } = recordingClient();
		for (const username of [".", "..", "", "..."]) {
			const error = await call(
				client.api.v1.public.users[":username"].$get({ param: { username } }),
			).catch((caught: unknown) => caught);
			expect(isApiError(error, "not_found"), username).toBe(true);
		}
		expect(urls).toEqual([]);
	});

	it("区切り文字は符号化して、1つの区間として送る", async () => {
		const { client, urls } = recordingClient();
		await client.api.v1.public.users[":username"].$get({ param: { username: "../../me" } });
		expect(urls).toEqual(["GET /api/v1/public/users/..%2F..%2Fme"]);
		expect(encodePathParam("a b?c#d")).toBe("a%20b%3Fc%23d");
		expect(() => encodePathParam("..")).toThrow(UnsafePathParamError);
		expect(() => encodePathParam(undefined)).toThrow(UnsafePathParamError);
	});

	it("ふつうの値（UUID、ユーザーネーム）はそのまま送る。引数の無い呼び出しも変わらない", async () => {
		const { client, urls } = recordingClient();
		await client.api.v1.me.readings[":id"].$get({
			param: { id: "0193a000-0000-7000-8000-0000000000aa" },
		});
		await client.api.v1.public.users[":username"].$get({ param: { username: "test_reader" } });
		await client.api.v1.me.$get();
		await client.api.v1.auth.logout.$post();
		expect(urls).toEqual([
			"GET /api/v1/me/readings/0193a000-0000-7000-8000-0000000000aa",
			"GET /api/v1/public/users/test_reader",
			"GET /api/v1/me",
			"POST /api/v1/auth/logout",
		]);
	});
});
