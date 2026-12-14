#!/usr/bin/env node
/*
 * กวาดเปิดทุกหน้าบนเว็บจริง หาหน้าที่พังหรือตายเงียบ (รอบที่ 316)
 *
 *   node --env-file=.env.local tools/qa/r316/live-sweep.mjs
 *   เพิ่ม --anon เพื่อกวาดแบบยังไม่ได้เข้าสู่ระบบ
 *
 * อ่านอย่างเดียวทั้งหมด — ไม่กดปุ่ม ไม่ส่งฟอร์ม ไม่เขียนอะไรลงฐานข้อมูลจริง
 * เข้าสู่ระบบครั้งเดียวต่อการรัน รหัสอ่านจาก env ไม่พิมพ์ออกมา
 *
 * ดูสามอย่าง
 *   1. ทุกหน้าตอบ 200 ไม่มี 404 หรือ 500
 *   2. หน้าไม่ได้ส่ง HTML ว่างเปล่า (ตายเงียบหลังโหลด)
 *   3. ไม่มีข้อความ error ของ Next.js หลุดออกมาให้ผู้ใช้เห็น
 */
import { readFileSync } from "node:fs";

const BASE = process.env.QA_URL || "https://erp-maz.vercel.app";
const ANON = process.argv.includes("--anon");
const routes = readFileSync("tools/out/_routes.txt", "utf8").split(/\r?\n/).filter(Boolean);

let jar = "";
const keep = (res) => {
  const set = res.headers.getSetCookie?.() ?? [];
  const now = new Map(jar ? jar.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const line of set) { const f = line.split(";")[0]; now.set(f.split("=")[0], f); }
  jar = [...now.values()].join("; ");
};

if (!ANON) {
  const u = process.env.QA_USER ?? "", p = process.env.QA_PW ?? "";
  if (!u || !p) { console.error("ต้องมี QA_USER และ QA_PW ใน env (หรือใส่ --anon)"); process.exit(2); }
  const res = await fetch(`${BASE}/api/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: u, password: p }),
  });
  keep(res);
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.ok === false) {
    console.error(`เข้าสู่ระบบไม่ผ่าน (${res.status} ${out.reason ?? ""}) — หยุด ไม่ลองซ้ำ`);
    process.exit(1);
  }
  console.log(`เข้าสู่ระบบแล้ว · กวาด ${routes.length} หน้าบน ${BASE}\n`);
} else {
  console.log(`ยังไม่เข้าสู่ระบบ · กวาด ${routes.length} หน้าบน ${BASE}\n`);
}

const bad = [];
const slow = [];
for (const r of routes) {
  const t0 = Date.now();
  let res, html = "";
  try {
    res = await fetch(`${BASE}${r}`, { headers: { cookie: jar }, redirect: "manual" });
    html = await res.text();
  } catch (e) {
    bad.push([r, "ต่อไม่ได้", String(e.message).slice(0, 60)]);
    continue;
  }
  const ms = Date.now() - t0;
  if (ms > 5000) slow.push([r, ms]);

  const code = res.status;
  const to = res.headers.get("location") ?? "";
  /*
   * โหมดยังไม่เข้าสู่ระบบกลายเป็นด่านความปลอดภัย
   * หน้าที่ต้องล็อกอินต้องเด้งไปหน้าเข้าสู่ระบบ ไม่ใช่วาดเนื้อหาออกมาให้คนนอกอ่าน
   * ส่วนหน้าที่เปิดได้โดยไม่ต้องล็อกอินต้องเปิดได้จริง ไม่ใช่เด้งจนใช้ไม่ได้
   */
  if (ANON) {
    const open = ["/login", "/install", "/offline", "/set-password"].includes(r);
    if (code >= 500) bad.push([r, code, "เซิร์ฟเวอร์พัง"]);
    else if (open && code !== 200) bad.push([r, code, "หน้าที่ควรเปิดได้โดยไม่ต้องล็อกอิน กลับเปิดไม่ได้"]);
    else if (!open && code === 200 && html.length > 800)
      bad.push([r, code, "คนที่ยังไม่ล็อกอินเห็นเนื้อหาหน้านี้ได้"]);
    else if (!open && code >= 300 && code < 400 && !/\/login/.test(to))
      bad.push([r, code, `เด้งไปที่ ${to} ไม่ใช่หน้าเข้าสู่ระบบ`]);
    process.stdout.write(bad.some(([x]) => x === r) ? "x" : ".");
    continue;
  }

  if (code >= 500) bad.push([r, code, "เซิร์ฟเวอร์พัง"]);
  else if (code === 404) bad.push([r, code, "ไม่มีหน้านี้"]);
  else if (code >= 400 && code !== 401 && code !== 403) bad.push([r, code, "ตอบผิดปกติ"]);
  else if (/Application error: a (client|server)-side exception/.test(html))
    bad.push([r, code, "หน้าพังฝั่งเบราว์เซอร์"]);
  /*
   * ห้ามตรวจด้วยข้อความ "This page could not be found" — Next แนบคอมโพเนนต์ 404
   * ไปกับ payload ของทุกหน้าอยู่แล้ว แม้แต่หน้าที่ใช้งานได้ปกติ (เจอตอนรันครั้งแรก)
   * ดูที่ชื่อหน้าใน <title> แทน หน้าที่หาไม่เจอจริงจะไม่มีชื่อหน้าของระบบ
   */
  else if (/<title>404/.test(html)) bad.push([r, code, "หน้า 404 จริง"]);
  else if (html.length < 800) bad.push([r, code, `HTML สั้นผิดปกติ ${html.length} ตัวอักษร`]);
  process.stdout.write(bad.some(([x]) => x === r) ? "x" : ".");
}
console.log("\n");

if (slow.length) {
  console.log(`ช้ากว่า 5 วินาที ${slow.length} หน้า`);
  for (const [r, ms] of slow.sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  ${String(ms).padStart(6)} ms  ${r}`);
  console.log();
}

if (!bad.length) {
  console.log(`ผลรวม: เปิดได้ครบทั้ง ${routes.length} หน้า ไม่มีหน้าไหนพัง`);
  process.exit(0);
}
console.log(`ผลรวม: มีปัญหา ${bad.length} จาก ${routes.length} หน้า`);
for (const [r, code, why] of bad) console.log(`  ${String(code).padEnd(12)} ${r.padEnd(34)} ${why}`);
process.exit(1);
