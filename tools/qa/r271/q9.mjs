/*
 * ข้อ 9 — หาความลับที่หลุดไปฝั่งเบราว์เซอร์
 *   ก. ไฟล์ JS ที่ build แล้วในเครื่อง (.next/static)
 *   ข. ไฟล์ JS ที่เว็บจริงส่งให้เบราว์เซอร์ (erp-maz.vercel.app)
 * เทียบกับค่าลับใน .env.local · พิมพ์แค่ว่าเจอหรือไม่เจอ ไม่พิมพ์ค่าลับออกมา
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const root = new URL("../../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const env = {};
for (const line of readFileSync(join(root, ".env.local"), "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
/* ค่าที่ "ต้องไม่หลุด" — ตัดค่าที่ตั้งใจให้เบราว์เซอร์เห็น (NEXT_PUBLIC_) ออก */
const SECRET = Object.entries(env).filter(([k]) => !k.startsWith("NEXT_PUBLIC_"));
const WORDS = ["service_role", "SUPABASE_SERVICE_ROLE_KEY", "VAPID_PRIVATE_KEY", "PUSH_HOOK_SECRET", "VERCEL_OIDC_TOKEN"];
const mask = (v) => `${v.slice(0, 4)}…(${v.length} ตัว, sha=${createHash("sha256").update(v).digest("hex").slice(0, 8)})`;

console.log("ค่าลับใน .env.local ที่ต้องไม่โผล่ฝั่งเบราว์เซอร์:");
for (const [k, v] of SECRET) console.log(`   ${k.padEnd(28)} ${mask(v)}`);
console.log(`\nคำที่ค้นด้วย: ${WORDS.join(", ")}\n`);

function scan(text, where, hits) {
  for (const [k, v] of SECRET) if (v.length > 12 && text.includes(v)) hits.push(`ค่าของ ${k} โผล่ใน ${where}`);
  for (const w of WORDS) if (text.includes(w)) hits.push(`คำว่า "${w}" โผล่ใน ${where}`);
}

/* ── ก. ในเครื่อง ── */
const dir = join(root, ".next", "static");
const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(js|mjs|json|map|css)$/.test(n)) files.push(p);
  }
})(dir);
const hitsLocal = [];
let bytes = 0;
for (const f of files) {
  const t = readFileSync(f, "utf8");
  bytes += t.length;
  scan(t, f.slice(root.length), hitsLocal);
}
console.log(`══ ก. .next/static ในเครื่อง — ${files.length} ไฟล์ ${(bytes / 1048576).toFixed(1)} MB`);
console.log(hitsLocal.length ? hitsLocal.map((h) => "   ! " + h).join("\n") : "   ไม่เจอความลับเลย");

/* ── ข. ของจริงบนเว็บ ── */
const BASE = process.env.BASE || "https://erp-maz.vercel.app";
console.log(`\n══ ข. ไฟล์ที่ ${BASE} ส่งให้เบราว์เซอร์`);
const html = await (await fetch(BASE + "/login")).text();
const urls = [...new Set([...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]))];
console.log(`   หน้า /login โหลดไฟล์ ${urls.length} ไฟล์`);
const hitsWeb = [];
let n = 0;
for (const u of urls) {
  const t = await (await fetch(BASE + u)).text();
  n += t.length;
  scan(t, u, hitsWeb);
}
console.log(`   อ่านรวม ${(n / 1024).toFixed(0)} KB`);
console.log(hitsWeb.length ? hitsWeb.map((h) => "   ! " + h).join("\n") : "   ไม่เจอความลับเลย");

/* ── ค. กวาดหลายหน้า เพราะแต่ละหน้าโหลด chunk ไม่เหมือนกัน ── */
const PAGES = ["/", "/login", "/install", "/offline", "/set-password", "/hr/people", "/hr/payroll",
  "/ceo/approvals", "/gm/dashboard", "/my-requests", "/expense", "/acc/receipts", "/pm/projects", "/settings"];
const seen = new Set(urls);
const hitsAll = [];
let files2 = 0, bytes2 = 0;
for (const p of PAGES) {
  let h = "";
  try { h = await (await fetch(BASE + p, { redirect: "follow" })).text(); } catch { continue; }
  for (const m of h.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+\.(?:js|css))"/g)) {
    const u = m[1];
    if (seen.has(u)) continue;
    seen.add(u);
    const t = await (await fetch(BASE + u)).text();
    files2 += 1; bytes2 += t.length;
    scan(t, `${u} (จากหน้า ${p})`, hitsAll);
  }
}
console.log(`\n══ ค. กวาดอีก ${PAGES.length} หน้า — ไฟล์ใหม่ ${files2} ไฟล์ ${(bytes2 / 1024).toFixed(0)} KB (รวมทั้งหมด ${seen.size} ไฟล์)`);
console.log(hitsAll.length ? hitsAll.map((h) => "   ! " + h).join("\n") : "   ไม่เจอความลับเลย");
