#!/usr/bin/env node
/*
 * ข้อ 4 รอบที่ 290 — LINE webhook ต้องตรวจลายเซ็น x-line-signature
 *
 *   APP_URL=http://127.0.0.1:3290 LINE_CHANNEL_SECRET=... node tools/qa/r290/line-signature.mjs
 *
 * ยิงเฉพาะเซิร์ฟเวอร์ในเครื่อง · ส่ง events ว่าง จึงไม่มีข้อความ LINE จริงออกไปไหน
 * ความลับอ่านจาก env ไม่ฝังในไฟล์
 */
import { createHmac } from "node:crypto";

const BASE = process.env.APP_URL ?? "http://127.0.0.1:3290";
if (!/^https?:\/\/(127\.0\.0\.1|localhost)/.test(BASE)) { console.error("เครื่องตัวเองเท่านั้น"); process.exit(2); }
const SECRET = process.env.LINE_CHANNEL_SECRET;
if (!SECRET) { console.error("ต้องตั้ง LINE_CHANNEL_SECRET ให้ตรงกับที่เซิร์ฟเวอร์ใช้"); process.exit(2); }

const body = JSON.stringify({ destination: "r290", events: [] });
const sign = (raw, secret) => createHmac("sha256", secret).update(raw).digest("base64");

const send = (headers) => fetch(BASE + "/api/line/webhook", { method: "POST", headers: { "content-type": "application/json", ...headers }, body });

let pass = 0, fail = 0;
const ok = (name, good, got) => { if (good) { pass++; console.log(`  ผ่าน  ${name}`); } else { fail++; console.log(`  ตก    ${name} · ได้ ${got}`); } };

const cases = [
  ["ไม่ส่งลายเซ็นเลย", {}, 401],
  ["ลายเซ็นเป็นค่าว่าง", { "x-line-signature": "" }, 401],
  ["ลายเซ็นมั่ว", { "x-line-signature": "cmFuZG9tLXdyb25nLXNpZ25hdHVyZQ==" }, 401],
  ["ลายเซ็นจากความลับผิด", { "x-line-signature": sign(body, SECRET + "-ผิด") }, 401],
  ["ลายเซ็นถูกแต่เนื้อถูกแก้ภายหลัง", { "x-line-signature": sign(body + " ", SECRET) }, 401],
  ["ลายเซ็นถูกต้องทุกอย่าง", { "x-line-signature": sign(body, SECRET) }, 200],
];

for (const [name, headers, want] of cases) {
  const r = await send(headers);
  let why = ""; try { why = JSON.stringify(await r.json()).slice(0, 90); } catch {}
  ok(`${name} → ควรได้ ${want}`, r.status === want, `${r.status} ${why}`);
}
console.log(`\nผ่าน ${pass} · ตก ${fail}`);
process.exit(fail ? 1 : 0);
