/**
 * `_headers`（Workers Static Assets 用）を packages/shared の定数から生成する。
 * 出力先は apps/web/public/_headers（Git 管理外）。vite build が dist にコピーする。
 */
import fs from "node:fs";
import { buildHeadersFile } from "@libx/shared";
import { fromRoot } from "./lib/paths";

const target = fromRoot("apps/web/public/_headers");
fs.mkdirSync(fromRoot("apps/web/public"), { recursive: true });
fs.writeFileSync(target, buildHeadersFile());
console.log(`generated ${target}`);
