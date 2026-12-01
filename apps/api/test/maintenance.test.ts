import {
	createExecutionContext,
	createScheduledController,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { consumedChallenges, sessions, usageCounters } from "../src/db/schema";
import type { Bindings } from "../src/env";
import worker from "../src/index";
import { clearDatabase, countRows, db } from "./helpers/db";
import { createSession, createUser } from "./helpers/fixtures";
import { call } from "./helpers/worker";

beforeEach(clearDatabase);

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);

describe("セッションのスライド", () => {
	it("通常セッションは、最終利用から1時間以上たつと last_seen_at と expires_at が更新される（1時間に1回まで）", async () => {
		const user = await createUser();
		const created = ago(3 * 3600);
		const session = await createSession(user.id, { createdAt: created });
		await call("/api/v1/me", { cookie: session.cookie });
		const first = await db().query.sessions.findFirst();
		expect((first?.lastSeenAt ?? "") > session.row.lastSeenAt).toBe(true);
		expect((first?.expiresAt ?? "") > session.row.expiresAt).toBe(true);
		expect(Date.parse(first?.expiresAt ?? "") - Date.parse(first?.lastSeenAt ?? "")).toBe(
			30 * 24 * 3600 * 1000,
		);
		expect(first?.absoluteExpiresAt).toBe(session.row.absoluteExpiresAt);
		expect(first?.authenticatedAt).toBe(session.row.authenticatedAt);

		// 直後のリクエストでは書き込まない
		await call("/api/v1/me", { cookie: session.cookie });
		expect(await db().query.sessions.findFirst()).toEqual(first);
	});

	it("スライドしても absolute_expires_at（発行から90日）は超えない", async () => {
		const user = await createUser();
		const created = ago(80 * 24 * 3600);
		const session = await createSession(user.id, {
			createdAt: created,
			expiresAt: new Date(Date.now() + 3600_000),
		});
		await call("/api/v1/me", { cookie: session.cookie });
		const row = await db().query.sessions.findFirst();
		expect(row?.expiresAt).toBe(session.row.absoluteExpiresAt);
	});
});

describe("Cron（期限切れ行の削除）", () => {
	async function runScheduled(overrides: Partial<Bindings> = {}) {
		const ctx = createExecutionContext();
		await worker.scheduled(
			createScheduledController({ scheduledTime: Date.now(), cron: "17 18 * * *" }),
			{ ...env, ...overrides } as Bindings,
			ctx,
		);
		await waitOnExecutionContext(ctx);
	}

	it("期限切れのセッション、過ぎた日のカウンタ、1日以上前に切れた使用済みチャレンジだけを消す", async () => {
		const user = await createUser();
		const valid = await createSession(user.id);
		await createSession(user.id, { createdAt: ago(7200), expiresAt: ago(10) });
		await createSession(user.id, {
			createdAt: ago(91 * 24 * 3600),
			expiresAt: new Date(Date.now() + 1000),
			absoluteExpiresAt: ago(10),
		});
		await createSession(user.id, { scope: "recovery", createdAt: ago(16 * 60) });

		const today = new Date().toISOString().slice(0, 10);
		const yesterday = ago(24 * 3600)
			.toISOString()
			.slice(0, 10);
		await db()
			.insert(usageCounters)
			.values([
				{ subject: "user:a", metric: "reading_write", windowStart: today, count: 3 },
				{ subject: "user:a", metric: "reading_write", windowStart: yesterday, count: 9 },
				{ subject: "ip:x", metric: "signup", windowStart: "2020-01-01", count: 1 },
			]);
		await db()
			.insert(consumedChallenges)
			.values([
				{ challengeHash: "fresh", expiresAt: new Date(Date.now() + 100_000).toISOString() },
				{ challengeHash: "expired-recently", expiresAt: ago(3600).toISOString() },
				{ challengeHash: "expired-23h", expiresAt: ago(23 * 3600).toISOString() },
				{ challengeHash: "expired-25h", expiresAt: ago(25 * 3600).toISOString() },
			]);

		await runScheduled();

		expect(await countRows()).toMatchObject({
			sessions: 1,
			usage_counters: 1,
			consumed_challenges: 3,
			users: 1,
		});
		expect((await db().select().from(sessions))[0]?.id).toBe(valid.row.id);
		expect((await db().select().from(usageCounters))[0]?.windowStart).toBe(today);
		expect(
			(await db().select().from(consumedChallenges)).map((row) => row.challengeHash).sort(),
		).toEqual(["expired-23h", "expired-recently", "fresh"]);
	});

	it("設定が不正なら何もしない", async () => {
		const user = await createUser();
		await createSession(user.id, { createdAt: ago(7200), expiresAt: ago(10) });
		await runScheduled({ ENVIRONMENT: "staging" });
		expect((await countRows()).sessions).toBe(1);
	});
});
