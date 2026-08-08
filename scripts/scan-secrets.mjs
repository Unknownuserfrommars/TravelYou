/**
 * 提交前扫描：暂存的内容里有没有真实密钥。
 *
 * ★ 为什么写成脚本而不是每次手敲一行：
 *   之前用的是 `node -e "..." | grep -v warning && git commit`，
 *   **管道让退出码变成 grep 的**，扫描报「中止」而提交照样跑 ——
 *   闸门整个是坏的。写成文件 + 直接退出码，就没有这个洞了。
 *
 * ★ 只把「像密钥」的东西当密钥：长度 ≥ 20、且不是 http(s) 开头。
 *   之前把 DEEPSEEK_BASE_URL=https://api.deepseek.com 也收进去，
 *   于是 .env.example 里一句公开的 API 地址就触发误报。
 *   误报多了就会被无视，那比没有闸门更危险。
 *
 *   node scripts/scan-secrets.mjs          扫暂存区
 *   node scripts/scan-secrets.mjs --remote 扫远端某个 ref
 */
import { execSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

const MIN_SECRET_LENGTH = 20;
const KEY_DIR = "D:/Pyworks";

/** 收集所有已知的真实密钥值。绝不打印它们本身。 */
function collectSecrets() {
  const found = [];
  const push = (source, raw) => {
    const value = String(raw ?? "").trim().split(/\s+/)[0];
    // http 开头的是公开地址，不是密钥 —— 收进来只会制造误报
    if (value.length >= MIN_SECRET_LENGTH && !/^https?:\/\//i.test(value)) {
      found.push({ source, value });
    }
  };

  try {
    for (const file of readdirSync(KEY_DIR)) {
      if (!/\.txt$/i.test(file)) continue;
      try { push(file, readFileSync(`${KEY_DIR}/${file}`, "utf8")); } catch { /* 读不了就跳过 */ }
    }
  } catch { /* 目录不在就只扫 .env.local */ }

  try {
    for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
      if (line.trimStart().startsWith("#")) continue;
      const i = line.indexOf("=");
      if (i > 0) push(`.env.local:${line.slice(0, i).trim()}`, line.slice(i + 1));
    }
  } catch { /* 没有 .env.local 也正常 */ }

  return found;
}

const remoteRef = process.argv.includes("--remote")
  ? process.argv[process.argv.indexOf("--remote") + 1]
  : null;

const secrets = collectSecrets();
const files = execSync(
  remoteRef ? `git ls-tree -r --name-only ${remoteRef}` : "git diff --cached --name-only",
  { encoding: "utf8" },
).split("\n").filter(Boolean);

let leaks = 0;
for (const file of files) {
  let blob;
  try {
    blob = execSync(
      remoteRef ? `git show ${remoteRef}:"${file}"` : `git show :"${file}"`,
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
  } catch { continue; } // 二进制或已删除
  for (const { source, value } of secrets) {
    if (blob.includes(value)) {
      console.error(`✗ 泄漏：${file} 含有来自 ${source} 的密钥`);
      leaks++;
    }
  }
}

console.log(
  leaks
    ? `✗ 发现 ${leaks} 处泄漏，已中止`
    : `✓ ${files.length} 个文件、比对 ${secrets.length} 个已知密钥，未发现泄漏`,
);
process.exit(leaks ? 1 : 0);
