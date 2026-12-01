import type { ExternalServices } from "./external";

/**
 * Worker のバインディングと設定値。
 * 値の置き場所は architecture.md 11.2（vars は wrangler.jsonc、シークレットは Workers Secret / .dev.vars）。
 * `ENVIRONMENT` は検査の対象なので、あえて string 型にしている（middleware/environment.ts）。
 */
export interface Bindings {
	DB: D1Database;
	ASSETS: Fetcher;

	// Rate Limiting binding（api.md 7章の層2）。middleware/rate-limit.ts 経由で使う
	RL_REGISTER: RateLimit;
	RL_LOGIN: RateLimit;
	RL_RECOVERY: RateLimit;
	RL_USERNAME: RateLimit;
	RL_BOOKS: RateLimit;
	RL_WRITE: RateLimit;
	RL_PUBLIC: RateLimit;

	// vars
	ENVIRONMENT: string;
	/** local でのみ意味を持つ。"1" のとき外部サービスをスタブにする */
	EXTERNAL_STUBS?: string;
	RP_ID: string;
	RP_NAME: string;
	/** 許可オリジン。リクエストの Host から導出しない */
	ALLOWED_ORIGIN: string;
	TURNSTILE_EXPECTED_HOSTNAME: string;
	TURNSTILE_EXPECTED_ACTION: string;
	/** 書影の許可ホスト（カンマ区切り） */
	COVER_IMAGE_HOSTS: string;

	// secrets（production では Workers Secret。local は .dev.vars）
	/** 認証フロー Cookie の HMAC 鍵。この用途にだけ使う */
	FLOW_SIGNING_KEY: string;
	/** usage_counters に入れる IP の日替わり HMAC の鍵。FLOW_SIGNING_KEY と共用しない */
	IP_HASH_KEY: string;
	TURNSTILE_SECRET: string;
	/**
	 * Turnstile のサイトキー。ブラウザに配る公開値（GET /api/v1/auth/config）だが、本番の値は
	 * リポジトリに載せない方針なので、production では Workers Secret として持つ
	 * （local は wrangler.jsonc の env.local.vars の公式テスト用キー）。
	 */
	TURNSTILE_SITE_KEY: string;
}

export interface Variables {
	/** 外部サービス（本物かスタブか）。external/resolve.ts の差し替え箇所で決まる */
	external: ExternalServices;
}

export type AppEnv = { Bindings: Bindings; Variables: Variables };

/** 公開系（publicApp）用。セッションに関する値を持たない */
export type PublicEnv = { Bindings: Bindings };

declare global {
	/** スタブを含めるかどうかのビルド時定数。production のバンドルでは false（wrangler.jsonc の define） */
	const __LIBX_STUBS__: boolean;
}
