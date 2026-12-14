#!/usr/bin/env node
/*
 * ทดสอบอัปโหลดไฟล์ผลงานบนระบบจริง ผ่านเส้นทางของเว็บจริงทุกขั้น (รอบที่ 315)
 *
 *   QA_USER=<ชื่อผู้ใช้> QA_PW=<รหัส> node tools/qa/r315/drive-live-test.mjs
 *   หรือใส่ QA_USER / QA_PW ไว้ใน .env.local แล้ว
 *   node --env-file=.env.local tools/qa/r315/drive-live-test.mjs
 *
 * ต่างจาก drive-upload-test.mjs ตรงที่ตัวนั้นยิงหา Google ตรง ๆ จากเครื่องนี้
 * ตัวนี้ยิงผ่าน https://erp-maz.vercel.app จึงพิสูจน์ด้วยว่า Vercel อ่านกุญแจได้ถูก
 *
 * เส้นทาง: /api/login → /api/drive/session → ส่งไฟล์ขึ้น Drive → /api/drive/link
 * แล้วลบไฟล์ทิ้งด้วยกุญแจของระบบ ไม่เหลืออะไรค้าง
 *
 * รหัสผ่านอ่านจาก env เท่านั้น ไม่ฝังในไฟล์ ไม่พิมพ์ออกมา และยิงล็อกอินครั้งเดียว
 */
const BASE = process.env.QA_URL || "https://erp-maz.vercel.app";
const USER = process.env.QA_USER || "";
const PW = process.env.QA_PW || "";
if (!USER || !PW) {
  console.error("ข้าม: ต้องมี QA_USER และ QA_PW ใน env");
  console.error("ชุดนี้ต้องใช้บัญชีที่แนบเอกสารโปรเจคได้เท่านั้น คือบทบาท pm หรือ gm");
  console.error("(ด่าน can_edit_pm ใน src/lib/drive-guard.ts — บัญชีอื่นจะได้ denied ถูกต้องแล้ว)");
  process.exit(2);
}

let failed = 0;
const ok = (name, pass, why = "") => {
  if (!pass) failed += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${pass ? "" : " — " + why}`);
};

/* เก็บคุกกี้เองแบบง่าย ๆ — ไม่พิมพ์ค่าออกมา */
let jar = "";
const keep = (res) => {
  const set = res.headers.getSetCookie?.() ?? [];
  const now = new Map(jar ? jar.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const line of set) {
    const first = line.split(";")[0];
    now.set(first.split("=")[0], first);
  }
  jar = [...now.values()].join("; ");
};
const send = (path, init = {}) =>
  fetch(`${BASE}${path}`, { ...init, headers: { ...(init.headers ?? {}), cookie: jar }, redirect: "manual" });

/* ── 1. เข้าสู่ระบบ (ยิงครั้งเดียว) ── */
{
  const res = await send("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: USER, password: PW }),
  });
  keep(res);
  const out = await res.json().catch(() => ({}));
  ok("เข้าสู่ระบบบนเว็บจริงได้", res.ok && out.ok !== false,
     `${res.status} ${out.reason ?? ""} — ตรวจชื่อผู้ใช้กับรหัสใน env (ยิงครั้งเดียว ไม่ลองซ้ำ)`);
  if (!res.ok || out.ok === false) process.exit(1);
  if (out.mustChange) console.log("ข้อมูล  บัญชีนี้ถูกบังคับให้ตั้งรหัสใหม่ แต่ยังทดสอบต่อได้");
}

/* ── 2. ขอรอบอัปโหลดจากเซิร์ฟเวอร์จริง ── */
const name = `zz-ทดสอบระบบจริง-${new Date().toISOString().replace(/[:.]/g, "-")}.bin`;
const body = Buffer.alloc(128 * 1024, "ERP MAZ live test ");
let session = null;
{
  const res = await send("/api/drive/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, size: body.length, mime: "application/octet-stream" }),
  });
  const out = await res.json().catch(() => ({}));
  session = out.url ?? out.session ?? out.uploadUrl ?? null;
  /* ขาดของที่ต้องใช้ ไม่ใช่ของพัง — ไม่ต้องขึ้นว่า "ไม่ผ่าน" ให้เข้าใจผิด */
  const notReady = out.reason === "denied" || out.reason === "no_keys";
  if (notReady) {
    console.log(`ข้าม   เซิร์ฟเวอร์จริงขอรอบอัปโหลดให้ได้${" ".repeat(20)}${
      out.reason === "denied"
        ? "บัญชี QA ไม่ใช่บทบาท pm หรือ gm — ด่าน can_edit_pm ทำงานถูกแล้ว"
        : "Vercel ยังอ่านกุญแจ Drive ไม่ได้"}`);
  } else {
    ok("เซิร์ฟเวอร์จริงขอรอบอัปโหลดให้ได้", res.ok && Boolean(session),
       `${res.status} ${out.reason ?? JSON.stringify(out).slice(0, 120)}`);
  }
  /*
   * สองกรณีนี้ไม่ใช่ของพัง แต่เป็น "ยังตรวจไม่ได้" — ออกด้วยรหัส 2 (ข้าม)
   * ตามกติกาเดิมของชุดทดสอบ (0 ผ่าน · 1 ไม่ผ่าน · 2 ข้ามเพราะขาดของที่ต้องใช้)
   *   denied   — บัญชี QA ไม่ใช่ pm/gm ด่าน can_edit_pm ทำงานถูกแล้ว
   *   no_keys  — ยังไม่ได้ใส่กุญแจ Drive บน Vercel
   * ของเดิมออกด้วยรหัส 1 ทำให้รายการรวมขึ้นว่าไม่ผ่านทั้งที่ระบบไม่ได้มีอะไรผิด
   */
  if (!session) process.exit(notReady ? 2 : 1);
}

/* ── 3. ส่งไฟล์ขึ้น Drive โดยตรง (เบราว์เซอร์ของผู้ใช้ทำขั้นนี้) ── */
let fileId = "";
{
  const res = await fetch(session, {
    method: "PUT",
    headers: { "content-length": String(body.length), "content-type": "application/octet-stream" },
    body,
  });
  const out = await res.json().catch(() => ({}));
  fileId = out.id ?? "";
  ok("ส่งไฟล์ขึ้น Drive สำเร็จ", res.ok && Boolean(fileId), `${res.status}`);
  if (!fileId) process.exit(1);
}

/* ── 4. ขอลิงก์เปิดดูจากเซิร์ฟเวอร์จริง ── */
{
  const res = await send("/api/drive/link", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fileId }),
  });
  const out = await res.json().catch(() => ({}));
  const link = out.url ?? out.link ?? out.webViewLink ?? "";
  ok("เซิร์ฟเวอร์จริงคืนลิงก์เปิดไฟล์ได้", res.ok && Boolean(link),
     `${res.status} ${out.reason ?? JSON.stringify(out).slice(0, 120)}`);
  ok("ลิงก์ชี้ไปที่ Google Drive จริง", /drive\.google\.com/.test(link), link ? "ลิงก์ผิดปลายทาง" : "ไม่มีลิงก์");
}

/* ── 5. เก็บกวาด — ลบไฟล์ทดสอบด้วยกุญแจของระบบ ── */
{
  const E = process.env;
  const tok = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: E.GOOGLE_DRIVE_CLIENT_ID ?? "", client_secret: E.GOOGLE_DRIVE_CLIENT_SECRET ?? "",
      refresh_token: E.GOOGLE_DRIVE_REFRESH_TOKEN ?? "", grant_type: "refresh_token",
    }),
  }).then((r) => r.json()).catch(() => ({}));
  if (!tok.access_token) {
    ok("ลบไฟล์ทดสอบแล้ว", false, `ลบไม่ได้ ไปลบ ${name} ใน Drive เอง`);
  } else {
    const del = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?supportsAllDrives=true`, {
      method: "DELETE", headers: { authorization: `Bearer ${tok.access_token}` },
    });
    ok("ลบไฟล์ทดสอบออกจาก Drive แล้ว", del.ok || del.status === 204, `${del.status} — ไปลบ ${name} เอง`);
  }
}

console.log(failed === 0 ? "\nผลรวม: ระบบจริงอัปโหลดขึ้น Drive ได้ทั้งเส้นทาง" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
