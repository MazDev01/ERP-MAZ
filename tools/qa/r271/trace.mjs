/* ไล่ import จากหน้าสาธารณะ แล้วเก็บชื่อ rpc ทั้งหมดที่เส้นทางนั้นเรียกได้ */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve("src");
const ENTRIES = ["components/client-review-page.tsx", "components/login-form.tsx", "components/set-password-page.tsx", "app/install/page.tsx", "app/offline/page.tsx"];
const seen = new Set();
const rpcs = new Map();

function resolveSpec(spec, from) {
  let p = spec.startsWith("@/") ? join(ROOT, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!p) return null;
  for (const c of [p, p + ".ts", p + ".tsx", join(p, "index.ts"), join(p, "index.tsx")])
    if (existsSync(c) && !c.endsWith("/")) { try { if (readFileSync(c)) return c; } catch {} }
  return null;
}
function walk(file) {
  if (seen.has(file)) return;
  seen.add(file);
  const src = readFileSync(file, "utf8");
  for (const m of src.matchAll(/\.rpc\(\s*["'`]([a-z0-9_]+)["'`]/g)) {
    if (!rpcs.has(m[1])) rpcs.set(m[1], []);
    rpcs.get(m[1]).push(file.split(String.fromCharCode(92)).join("/").replace(/.*\/src\//, "src/"));
  }
  for (const m of src.matchAll(/from\s+["']([^"']+)["']/g)) {
    const t = resolveSpec(m[1], file);
    if (t) walk(t);
  }
}
for (const e of ENTRIES) { const f = join(ROOT, e); if (existsSync(f)) walk(f); else console.log("ไม่เจอ " + e); }
console.log(`ไฟล์ที่เส้นทางสาธารณะแตะถึง ${seen.size} ไฟล์`);
console.log(`\nฟังก์ชัน rpc ที่เรียกได้จากหน้าสาธารณะ (${rpcs.size} ตัว):`);
for (const [k, v] of [...rpcs].sort()) console.log(`   ${k.padEnd(28)} ${[...new Set(v)].join(", ")}`);
