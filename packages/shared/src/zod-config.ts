import { z } from "zod";

/**
 * zod の設定。スキーマを定義するモジュール（schemas/common.ts、errors.ts）が最初に import する。
 *
 * zod 4 は、オブジェクトの検証を速くするために `new Function` でコードを生成しようとし、
 * 使えるかどうかを実行時に試す。この試行は、ブラウザでは CSP（script-src に 'unsafe-eval' が無い）の
 * 違反として記録され、Workers でも例外になる。試行そのものをさせないよう jitless にする。
 */
z.config({ jitless: true });
