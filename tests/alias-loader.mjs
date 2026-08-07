// 让 node --test / 脚本能解析 tsconfig 的 "@/*" 别名和无扩展名的相对导入
// （Node 24 原生剥离 TS 类型，但不做 TS 风格的扩展名解析）。
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = process.cwd();
const SUFFIXES = [".ts", ".tsx", "/index.ts", "/index.tsx"];

function firstExisting(basePath) {
  for (const suffix of SUFFIXES) {
    const candidate = basePath + suffix;
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export async function resolve(specifier, context, next) {
  // "@/..." → <root>/src/...
  if (specifier.startsWith("@/")) {
    const resolved = firstExisting(path.join(ROOT, "src", specifier.slice(2)));
    if (resolved) return next(pathToFileURL(resolved).href, context);
  }

  // "./x" / "../x" 无扩展名 → 补 .ts / .tsx / /index.ts
  if (specifier.startsWith(".") && !path.extname(specifier)) {
    const parentPath = context.parentURL?.startsWith("file:")
      ? path.dirname(fileURLToPath(context.parentURL))
      : ROOT;
    const resolved = firstExisting(path.resolve(parentPath, specifier));
    if (resolved) return next(pathToFileURL(resolved).href, context);
  }

  return next(specifier, context);
}
