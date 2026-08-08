/**
 * 重建盲盒两张表。
 *
 * ⚠️ 会丢掉已有的盲盒行程。仅用于开发期 —— 这两张表是新加的，
 *    schema.ts 用的是 `create table if not exists`，加列不会自动生效。
 *    正式上线前需要一套真正的迁移机制，见 README。
 */
import { readFileSync } from "node:fs";
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0 && !line.trimStart().startsWith("#")) {
    process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
  }
}
const { all, run } = await import("@/lib/db");
const before = all("select count(*) n from mystery_trips")[0]?.n ?? 0;
run("drop table if exists mystery_boxes");
run("drop table if exists mystery_trips");
console.log(`已删除 ${before} 条盲盒行程；下次 getDb() 会按新 schema 重建`);
process.exit(0);
