/** 本番のオリジン。共有 URL（Web Intent）の組み立てにだけ使う。認証の検査には使わない（サーバーは vars の値を使う）。 */
export const SERVICE_ORIGIN = "https://libx.ngstk.jp";

/** 現在の利用規約の版。docs/legal/terms.md の版と一致させる（M8 で確定）。 */
export const CURRENT_TERMS_VERSION = "1";

/** api.md 7章の上限値。 */
export const LIMITS = {
	readingsPerUser: 3000,
	manualBooksPerUser: 3000,
	writesPerDay: 300,
	bookSearchesPerDay: 300,
	signupsPerIpPerDay: 5,
	sessionsPerUser: 20,
	passkeysPerUser: 10,
	recoveryCodeCount: 8,
	requestBodyBytes: 16 * 1024,
	pageSizeDefault: 20,
	pageSizeMax: 100,
	embedLimitDefault: 12,
	embedLimitMax: 30,
	reauthWindowSeconds: 600,
	flowTtlSeconds: 300,
	bookTitleMax: 200,
	bookAuthorsMax: 10,
	bookAuthorMax: 100,
	displayNameMax: 50,
	/** 表示名とパスキーのラベルの、生の長さ（UTF-16 単位）の上限 */
	displayNameRawMax: 400,
	passkeyLabelMax: 50,
	searchQueryMax: 100,
} as const;

/** Cookie の名前。属性はサーバー側（apps/api）で付ける。 */
export const COOKIE_NAMES = {
	session: "__Host-libx_session",
	flow: "__Host-libx_flow",
} as const;
