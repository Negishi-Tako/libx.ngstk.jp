import { env } from "cloudflare:workers";
import { COOKIE_NAMES } from "@libx/shared";
import { beforeEach, describe, expect, it } from "vitest";
import type { FlowPayload } from "../src/lib/flow-cookie";
import { signFlow, unixSeconds } from "../src/lib/flow-cookie";
import { flowCookie, loginOptions, register, registerOptions } from "./helpers/auth-flow";
import { SoftAuthenticator } from "./helpers/authenticator";
import { clearDatabase, countRows, db } from "./helpers/db";
import { call, errorCode, setCookies } from "./helpers/worker";

beforeEach(clearDatabase);

const KEY = env.FLOW_SIGNING_KEY;
const now = () => unixSeconds(new Date());

const VERIFY = {
	register: "/api/v1/auth/passkey/register/verify",
	login: "/api/v1/auth/passkey/login/verify",
	reauth: "/api/v1/auth/reauth/verify",
	add: "/api/v1/me/passkeys/verify",
} as const;

/** ログインの verify を、指定したフロー Cookie で呼ぶ（認証器の応答は正しいもの）。 */
async function loginWith(
	flow: string | undefined,
	challenge: string,
	account: Awaited<ReturnType<typeof register>>,
) {
	return call(VERIFY.login, {
		method: "POST",
		...(flow === undefined ? {} : { cookie: flowCookie(flow) }),
		body: { response: await account.authenticator.authenticate({ challenge }) },
	});
}

async function expectRejected(response: Response): Promise<void> {
	expect(response.status).toBe(401);
	expect(await errorCode(response)).toBe("authentication_failed");
	expect(setCookies(response)[COOKIE_NAMES.session]).toBeUndefined();
}

describe("フロー Cookie", () => {
	it("[SEC-16] 属性は __Host-libx_flow; HttpOnly; Secure; SameSite=Strict; Path=/", async () => {
		const account = await register();
		const responses = [
			(await registerOptions()).response,
			(await loginOptions()).response,
			await call("/api/v1/auth/reauth/options", {
				method: "POST",
				body: {},
				cookie: account.cookie,
			}),
			await call("/api/v1/me/passkeys/options", {
				method: "POST",
				body: {},
				cookie: account.cookie,
			}),
		];
		for (const response of responses) {
			expect(response.status).toBe(200);
			const lines = response.headers.getSetCookie();
			expect(lines).toHaveLength(1);
			const line = lines[0] ?? "";
			expect(line.startsWith("__Host-libx_flow=")).toBe(true);
			const attributes = line
				.split(";")
				.slice(1)
				.map((part) => part.trim());
			expect(attributes).toContain("HttpOnly");
			expect(attributes).toContain("Secure");
			expect(attributes).toContain("SameSite=Strict");
			expect(attributes).toContain("Path=/");
			expect(attributes.some((attribute) => /^Domain=/i.test(attribute))).toBe(false);
		}
	});

	it("[SEC-16] 正しい Cookie なら通り、verify の後は成否にかかわらず Cookie が消される", async () => {
		const account = await register();
		const started = await loginOptions();
		const ok = await loginWith(started.flow, started.options.challenge, account);
		expect(ok.status).toBe(200);
		expect(setCookies(ok)[COOKIE_NAMES.flow]?.value).toBe("");

		const failed = await loginWith("garbage", "x", account);
		await expectRejected(failed);
		expect(setCookies(failed)[COOKIE_NAMES.flow]?.value).toBe("");
		expect(setCookies(failed)[COOKIE_NAMES.flow]?.attributes).toMatch(/Max-Age=0/);
	});

	it("[SEC-16] Cookie が無ければ 401（4つの verify すべて）", async () => {
		const account = await register();
		const authenticator = account.authenticator;
		const assertion = await authenticator.authenticate({ challenge: "Y2hhbGxlbmdl" });
		const attestation = await (await SoftAuthenticator.create()).register({
			challenge: "Y2hhbGxlbmdl",
			user: { id: "dXNlcg" },
		});
		const before = await countRows();
		await expectRejected(
			await call(VERIFY.register, { method: "POST", body: { response: attestation } }),
		);
		await expectRejected(
			await call(VERIFY.login, { method: "POST", body: { response: assertion } }),
		);
		const reauth = await call(VERIFY.reauth, {
			method: "POST",
			cookie: account.cookie,
			body: { response: assertion },
		});
		expect(reauth.status).toBe(401);
		expect(await errorCode(reauth)).toBe("authentication_failed");
		const add = await call(VERIFY.add, {
			method: "POST",
			cookie: account.cookie,
			body: { label: "x", response: attestation },
		});
		expect(add.status).toBe(401);
		expect(await errorCode(add)).toBe("authentication_failed");
		expect(await countRows()).toEqual(before);
	});

	it("[SEC-16] 署名の不一致（別の鍵、署名の書き換え、署名なし）は 401", async () => {
		const account = await register();
		const payload: FlowPayload = {
			v: 1,
			kind: "login",
			challenge: "Y2hhbGxlbmdlLTE",
			exp: now() + 300,
		};
		const valid = await signFlow(payload, KEY);
		const [body = "", signature = ""] = valid.split(".");
		const candidates = [
			await signFlow(payload, "another-key"),
			`${body}.${signature.slice(0, -2)}AA`,
			`${body}.`,
			body,
			`${body}.${signature}.extra`,
			`.${signature}`,
			"",
		];
		for (const candidate of candidates) {
			await expectRejected(await loginWith(candidate, payload.challenge, account));
		}
		// 対照: 正しい署名なら通る
		expect((await loginWith(valid, payload.challenge, account)).status).toBe(200);
	});

	it("[SEC-16] ペイロードの改変（署名はそのまま）は 401", async () => {
		const account = await register();
		const started = await loginOptions();
		const [body = "", signature = ""] = (started.flow ?? "").split(".");
		const decoded = JSON.parse(atob(body.replaceAll("-", "+").replaceAll("_", "/"))) as Record<
			string,
			unknown
		>;
		const encode = (value: unknown) =>
			btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
		const tampered = [
			{ ...decoded, exp: (decoded.exp as number) + 1 },
			{ ...decoded, challenge: "b3RoZXI" },
			{ ...decoded, kind: "reauth" },
			{ ...decoded, extra: true },
		];
		for (const value of tampered) {
			await expectRejected(
				await loginWith(`${encode(value)}.${signature}`, started.options.challenge, account),
			);
		}
	});

	it("[SEC-16] 期限切れは 401", async () => {
		const account = await register();
		for (const exp of [now(), now() - 1, now() - 3600, 0]) {
			const flow = await signFlow({ v: 1, kind: "login", challenge: "Y2hhbGxlbmdlLTI", exp }, KEY);
			await expectRejected(await loginWith(flow, "Y2hhbGxlbmdlLTI", account));
		}
	});

	it("[SEC-16] 期限を300秒より先に延ばしたものは、正しい鍵で署名しても 401", async () => {
		const account = await register();
		for (const exp of [now() + 400, now() + 3600, now() + 365 * 24 * 3600]) {
			const flow = await signFlow({ v: 1, kind: "login", challenge: "Y2hhbGxlbmdlLTM", exp }, KEY);
			await expectRejected(await loginWith(flow, "Y2hhbGxlbmdlLTM", account));
		}
		// 対照: 300秒以内なら通る
		const flow = await signFlow(
			{ v: 1, kind: "login", challenge: "Y2hhbGxlbmdlLTM", exp: now() + 290 },
			KEY,
		);
		expect((await loginWith(flow, "Y2hhbGxlbmdlLTM", account)).status).toBe(200);
	});

	it("[SEC-16] 形の違うペイロード（v 違い、exp が数値でない、必須の値が無い）は 401", async () => {
		const account = await register();
		const challenge = "Y2hhbGxlbmdlLTQ";
		const invalid = [
			{ v: 2, kind: "login", challenge, exp: now() + 100 },
			{ kind: "login", challenge, exp: now() + 100 },
			{ v: 1, kind: "login", challenge, exp: String(now() + 100) },
			{ v: 1, kind: "login", challenge, exp: now() + 100.5 },
			{ v: 1, kind: "login", exp: now() + 100 },
			{ v: 1, kind: "login", challenge: "", exp: now() + 100 },
			{ v: 1, challenge, exp: now() + 100 },
			[1, "login"],
			"login",
			null,
		];
		for (const payload of invalid) {
			const flow = await signFlow(payload as unknown as FlowPayload, KEY);
			await expectRejected(await loginWith(flow, challenge, account));
		}
	});

	it("[SEC-16] 種別の取り違え: ある種別の Cookie を別の verify に使うと 401", async () => {
		const account = await register();
		const me = await call("/api/v1/me/sessions", { cookie: account.cookie });
		const sessionId = ((await me.json()) as { items: Array<{ id: string }> }).items[0]?.id ?? "";
		const userId = (await db().query.users.findFirst())?.id ?? "";
		const challenge = "Y2hhbGxlbmdlLTU";
		const exp = now() + 200;
		const flows = {
			register: await signFlow(
				{
					v: 1,
					kind: "register",
					challenge,
					exp,
					username: "test_other",
					displayName: "x",
					userHandle: "a".repeat(43),
					termsVersion: "1",
				},
				KEY,
			),
			login: await signFlow({ v: 1, kind: "login", challenge, exp }, KEY),
			reauth: await signFlow({ v: 1, kind: "reauth", challenge, exp, userId, sessionId }, KEY),
			add: await signFlow({ v: 1, kind: "add", challenge, exp, userId, sessionId }, KEY),
		};
		const assertion = () => account.authenticator.authenticate({ challenge });
		const attestation = async () =>
			(await SoftAuthenticator.create()).register({ challenge, user: { id: "dXNlcg" } });

		const before = await countRows();
		for (const [kind, flow] of Object.entries(flows) as Array<[keyof typeof flows, string]>) {
			for (const target of Object.keys(VERIFY) as Array<keyof typeof VERIFY>) {
				if (target === kind) continue;
				const usesAttestation = target === "register" || target === "add";
				const response = await call(VERIFY[target], {
					method: "POST",
					cookie: `${account.cookie}; ${flowCookie(flow)}`,
					body: {
						label: "x",
						response: usesAttestation ? await attestation() : await assertion(),
					},
				});
				expect(response.status, `${kind} の Cookie を ${target} に`).toBe(401);
				expect(await errorCode(response), `${kind} → ${target}`).toBe("authentication_failed");
			}
		}
		expect(await countRows()).toEqual(before);

		// 対照: 種別が合っていれば通る
		expect((await loginWith(flows.login, challenge, account)).status).toBe(200);
	});

	it("[SEC-16] フロー Cookie は verify 以外のルートでは読まれない（付けても応答が変わらない）", async () => {
		const account = await register();
		const flow = await signFlow({ v: 1, kind: "login", challenge: "eA", exp: now() + 100 }, KEY);
		const without = await call("/api/v1/me", { cookie: account.cookie });
		const withFlow = await call("/api/v1/me", { cookie: `${account.cookie}; ${flowCookie(flow)}` });
		expect(await withFlow.text()).toBe(await without.text());
		expect(withFlow.headers.getSetCookie()).toEqual([]);
		// フロー Cookie だけではログイン扱いにならない
		expect((await call("/api/v1/me", { cookie: flowCookie(flow) })).status).toBe(401);
	});
});
