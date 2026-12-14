#!/usr/bin/env node
/**
 * 重复文件一致性检查。
 *
 * 三个扩展目录之间有一批文件是逐字节副本（历史上手动拼装的产物）。
 * 改了一处忘了另一处，就表现为"傻瓜版好了、模块版还是坏的"这种最难查的问题。
 * 这个脚本把"必须一致"的文件列成一张表，逐个比对 sha256，不一致就报错退出。
 *
 * 用法：node scripts/check-sync.mjs
 */

import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(ROOT, "extensions");

/** 文件 → 必须与它逐字节一致的目录列表 */
const SHARED = {
  // 匹配逻辑：模块版和傻瓜版共用
  "matcher.js": ["match", "suite"],
  "url-normalizer.js": ["match", "suite"],
  "article-import.js": ["match", "suite"],
  "exporter.js": ["match", "suite"],
  // 采集逻辑：模块版和傻瓜版共用
  "shared.js": ["collect", "suite"],
  "selectors.js": ["collect", "suite"],
  "extractor.js": ["collect", "suite"],
  "content.js": ["collect", "suite"],
  "page-hook.js": ["collect", "suite"],
  "offscreen.html": ["collect", "suite"],
  "offscreen.js": ["collect", "suite"],
};

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

let failed = 0;
const seen = [];

for (const [file, dirs] of Object.entries(SHARED)) {
  const hashes = new Map();
  for (const dir of dirs) {
    const full = join(EXT, dir, file);
    if (!existsSync(full)) {
      console.error(`✗ 缺失：extensions/${dir}/${file}`);
      failed += 1;
      continue;
    }
    const hash = sha256(full);
    if (!hashes.has(hash)) hashes.set(hash, []);
    hashes.get(hash).push(dir);
  }
  if (hashes.size <= 1) {
    seen.push(file);
    continue;
  }
  failed += 1;
  console.error(`✗ 内容不一致：${file}`);
  for (const [hash, dirsWithHash] of hashes) {
    console.error(`    ${hash.slice(0, 12)}  ← ${dirsWithHash.map((d) => `extensions/${d}/${file}`).join(", ")}`);
  }
}

if (failed) {
  console.error(`\n同步检查失败：${failed} 处。这些文件必须逐字节相同，改一处就要同步另一处。`);
  process.exit(1);
}

console.log(`✓ 同步检查通过：${seen.length} 个共享文件在 ${[...new Set(Object.values(SHARED).flat())].length} 个目录间完全一致`);
