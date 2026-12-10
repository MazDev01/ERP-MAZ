#!/usr/bin/env node
/*
 * ข้อ 6 รอบที่ 290 — ถังไฟล์: ตรวจชนิดและขนาดไหม อัป .html/.svg ได้ไหม ลิงก์อยู่ได้นานแค่ไหน
 *
 *   node tools/qa/r290/upload.mjs
 *
 * ใช้สแตกในเครื่อง (อ่านที่อยู่และกุญแจจาก supabase status) ลบไฟล์ทดสอบทุกไฟล์ตอนจบ
 * ไม่ฝังกุญแจไว้ในไฟล์
 */
import { localStack } from "../r277/local-stack.mjs";

const { api, service } = localStack();
let pass = 0, fail = 0;
const ok = (name, good, got) => { if (good) { pass++; console.log(`  ผ่าน  ${name}`); } else { fail++; console.log(`  ตก    ${name} · ${got}`); } };
const head = (t) => console.log(`\n── ${t} ──`);

const put = (bucket, path, body, type) =>
  fetch(`${api}/storage/v1/object/${bucket}/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${service}`, "content-type": type, "x-upsert": "true" },
    body,
  });
const del = (bucket, path) =>
  fetch(`${api}/storage/v1/object/${bucket}/${path}`, { method: "DELETE", headers: { authorization: `Bearer ${service}` } });
const sign = (bucket, path, sec) =>
  fetch(`${api}/storage/v1/object/sign/${bucket}/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${service}`, "content-type": "application/json" },
    body: JSON.stringify({ expiresIn: sec }),
  });

const made = [];
try {
  head("ก. ชนิดไฟล์ที่ถังปฏิเสธ");
  const cases = [
    ["review", "r290/x.html", "<h1>สวัสดี</h1>", "text/html", false],
    ["review", "r290/x.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>', "image/svg+xml", false],
    ["review", "r290/x.js", "alert(1)", "application/javascript", false],
    ["docs",   "r290/x.html", "<h1>hi</h1>", "text/html", false],
    ["review", "r290/x.png", "\x89PNG\r\n\x1a\n", "image/png", true],
  ];
  for (const [bucket, path, body, type, want] of cases) {
    const r = await put(bucket, path, body, type);
    if (r.ok) made.push([bucket, path]);
    ok(`${bucket}/${path.split("/").pop()} เป็น ${type} → ควร${want ? "ได้" : "ถูกปฏิเสธ"}`, r.ok === want, `${r.status}`);
  }

  head("ข. เนื้อ HTML แต่แจ้งชนิดว่าเป็นรูป");
  const sneaky = await put("review", "r290/sneaky.png", '<img src=x onerror="alert(1)">', "image/png");
  if (sneaky.ok) made.push(["review", "r290/sneaky.png"]);
  console.log(`  อัปได้ไหม: ${sneaky.ok ? "ได้ (ถังตรวจแต่ชนิดที่แจ้ง ไม่ได้ตรวจเนื้อไฟล์)" : "ไม่ได้"}`);
  if (sneaky.ok) {
    const s = await sign("review", "r290/sneaky.png", 60);
    const u = (await s.json()).signedURL ?? (await s.json?.() ?? {}).signedUrl;
    const got = await fetch(api + "/storage/v1" + String(u));
    const ct = got.headers.get("content-type") ?? "";
    ok(`เปิดลิงก์แล้วเบราว์เซอร์ได้ content-type ที่ไม่ใช่ html (ได้ ${ct})`, !/text\/html/i.test(ct), ct);
  }

  head("ค. ขนาดสูงสุดของแต่ละถัง");
  const big = "x".repeat(3 * 1024 * 1024);
  const rBig = await put("avatars", "r290/big.png", big, "image/png");
  if (rBig.ok) made.push(["avatars", "r290/big.png"]);
  ok("ไฟล์ 3 MB ขึ้นถังรูปโปรไฟล์ (เพดาน 2 MB) ไม่ได้", !rBig.ok, rBig.status);

  head("ง. อายุลิงก์");
  const day = await sign("review", "r290/x.png", 60 * 60 * 24 * 30);
  const j = await day.json();
  ok("ขอลิงก์อายุ 30 วันได้จริง (ฉะนั้นอายุลิงก์ขึ้นกับโค้ดที่เรียก ไม่ใช่ถัง)", day.ok, JSON.stringify(j).slice(0, 80));
  console.log("  อายุที่โค้ดจริงขอ: ไฟล์แนบ/บิล/เทมเพลต 300 วินาที · รูปพนักงาน 3600 · ลิงก์ตรวจงาน ไม่เกิน 3600 (ตัดตามวันหมดอายุ)");
} finally {
  for (const [b, p] of made) await del(b, p).catch(() => {});
  console.log("\nลบไฟล์ทดสอบแล้ว");
}
console.log(`ผ่าน ${pass} · ตก ${fail}`);
process.exit(fail ? 1 : 0);
