/**
 * サーバーのコードがブラウザのバンドルに入っていないことを確かめるための目印
 * （scripts/verify-build.ts が apps/web/dist に `__LIBX_SERVER_ONLY__` が無いことを検査する）。
 *
 * エントリ（src/index.ts）と、`@libx/api` の型の入口（src/app.ts）の両方が、このモジュールを
 * 副作用つきで import する。どちらかがブラウザのバンドルに入れば、下の代入文ごと目印の文字列が残る。
 * 値そのものは実行時に使わない。
 */
const SERVER_ONLY_MARKER = "__LIBX_SERVER_ONLY__";

(globalThis as Record<string, unknown>)[SERVER_ONLY_MARKER] = true;

export {};
