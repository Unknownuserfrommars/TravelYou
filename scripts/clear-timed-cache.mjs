/** 清掉 timed_search 缓存，让 local 源的筛选规则改动立即生效。 */
import { readFileSync } from "node:fs";
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0 && !line.trimStart().startsWith("#")) {
    process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
  }
}
const { run } = await import("@/lib/db");
run("delete from place_cache where kind = 'timed_search'");
console.log("timed_search 缓存已清");
process.exit(0);
