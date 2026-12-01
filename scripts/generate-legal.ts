/**
 * 規約・プライバシーポリシーの静的 HTML を生成する（architecture.md 10.1）。
 *   docs/legal/terms.md   → apps/web/public/terms.html   （/terms で配信）
 *   docs/legal/privacy.md → apps/web/public/privacy.html （/privacy で配信）
 * 生成物は Git 管理外。プレースホルダ（{{OPERATOR_NAME}} など）の置換はしない: 原本を直接書き換える。
 * 未置換のままだと `npm run verify:build -- --release` が失敗する。
 */
import fs from "node:fs";
import { contentVersion, renderLegalPage } from "./lib/legal";
import { fromRoot } from "./lib/paths";

const cssVersion = contentVersion(fs.readFileSync(fromRoot("apps/web/public/assets/legal.css")));

for (const name of ["terms", "privacy"]) {
	const source = fs.readFileSync(fromRoot(`docs/legal/${name}.md`), "utf8");
	const target = fromRoot(`apps/web/public/${name}.html`);
	fs.writeFileSync(target, renderLegalPage(source, cssVersion));
	console.log(`generated ${target}`);
}
