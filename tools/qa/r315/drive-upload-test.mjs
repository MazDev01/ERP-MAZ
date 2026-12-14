#!/usr/bin/env node
/*
 * อัปโหลดไฟล์จริงขึ้น Google Drive แล้วลบทิ้ง (รอบที่ 315)
 *
 *   node --env-file=.env.local tools/qa/r315/drive-upload-test.mjs
 *
 * เดินเส้นทางเดียวกับที่ /api/drive/session และ /api/drive/link ใช้
 *   ขอโทเคนจาก refresh token → ขอรอบอัปโหลดต่อเนื่อง → ส่งไฟล์ขึ้นจริง
 *   → อ่านข้อมูลไฟล์กลับมาตรวจว่าเข้าโฟลเดอร์ถูกและขนาดตรง → ขอลิงก์เปิดดู → ลบทิ้ง
 *
 * ไม่ทิ้งอะไรไว้บน Drive และไม่พิมพ์ค่ากุญแจออกมา
 */
const E = process.env;
let failed = 0;
const ok = (name, pass, why = "") => {
  if (!pass) failed += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${pass ? "" : " — " + why}`);
};

for (const k of ["GOOGLE_DRIVE_CLIENT_ID", "GOOGLE_DRIVE_CLIENT_SECRET", "GOOGLE_DRIVE_REFRESH_TOKEN", "GOOGLE_DRIVE_FOLDER_ID"]) {
  if (!E[k]) { console.error(`ไม่มี ${k} ใน env`); process.exit(2); }
}

/* ── โทเคนระยะสั้น ── */
const tok = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    client_id: E.GOOGLE_DRIVE_CLIENT_ID, client_secret: E.GOOGLE_DRIVE_CLIENT_SECRET,
    refresh_token: E.GOOGLE_DRIVE_REFRESH_TOKEN, grant_type: "refresh_token",
  }),
}).then((r) => r.json()).catch(() => ({}));
ok("ขอโทเคนจาก refresh token ได้", Boolean(tok.access_token), tok.error_description ?? tok.error ?? "");
if (!tok.access_token) process.exit(1);
const auth = { authorization: `Bearer ${tok.access_token}` };

/* ── ไฟล์ทดสอบ 256 กิโลไบต์ ── */
const body = Buffer.alloc(256 * 1024, "ERP MAZ ทดสอบอัปโหลด ");
const name = `zz-ทดสอบอัปโหลด-${new Date().toISOString().replace(/[:.]/g, "-")}.bin`;

/* ── ขอรอบอัปโหลดต่อเนื่อง (เหมือน /api/drive/session) ── */
const start = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true", {
  method: "POST",
  headers: { ...auth, "content-type": "application/json", "x-upload-content-type": "application/octet-stream" },
  body: JSON.stringify({ name, parents: [E.GOOGLE_DRIVE_FOLDER_ID] }),
});
const where = start.headers.get("location");
ok("ขอรอบอัปโหลดได้", start.ok && Boolean(where), `${start.status}`);
if (!where) process.exit(1);

/* ── ส่งไฟล์ขึ้นจริง (เบราว์เซอร์ของผู้ใช้ทำขั้นนี้เอง) ── */
const put = await fetch(where, {
  method: "PUT",
  headers: { "content-length": String(body.length), "content-type": "application/octet-stream" },
  body,
});
const file = await put.json().catch(() => ({}));
ok("ส่งไฟล์ขึ้น Drive สำเร็จ", put.ok && Boolean(file.id), `${put.status}`);
if (!file.id) process.exit(1);

/* ── ตรวจว่าไฟล์เข้าโฟลเดอร์ถูกและขนาดตรง (เหมือน /api/drive/link) ── */
const meta = await fetch(
  `https://www.googleapis.com/drive/v3/files/${file.id}?fields=id,name,size,webViewLink,parents&supportsAllDrives=true`,
  { headers: auth },
).then((r) => r.json()).catch(() => ({}));
ok("อ่านข้อมูลไฟล์กลับมาได้", Boolean(meta.id), "");
ok("ชื่อไฟล์ตรงกับที่ส่งขึ้นไป", meta.name === name, `ได้ ${meta.name}`);
ok("ขนาดไฟล์ครบ ไม่ขาดไม่เกิน", Number(meta.size) === body.length, `ได้ ${meta.size} ต้องได้ ${body.length}`);
ok("อยู่ในโฟลเดอร์ปลายทางที่ตั้งไว้", (meta.parents ?? []).includes(E.GOOGLE_DRIVE_FOLDER_ID),
   "ไฟล์ไปอยู่คนละโฟลเดอร์");
ok("มีลิงก์เปิดดูไฟล์", Boolean(meta.webViewLink), "ไม่มี webViewLink หน้าจอจะเปิดไฟล์ให้ไม่ได้");

/* ── เก็บกวาด ── */
const del = await fetch(`https://www.googleapis.com/drive/v3/files/${file.id}?supportsAllDrives=true`, {
  method: "DELETE", headers: auth,
});
ok("ลบไฟล์ทดสอบออกจาก Drive แล้ว", del.ok || del.status === 204, `${del.status}`);
const gone = await fetch(`https://www.googleapis.com/drive/v3/files/${file.id}?fields=id&supportsAllDrives=true`, { headers: auth });
ok("ยืนยันว่าไม่เหลือไฟล์ค้าง", gone.status === 404, `ยังเปิดไฟล์ได้ (${gone.status})`);

console.log(failed === 0 ? "\nผลรวม: อัปโหลดขึ้น Drive ได้จริงทั้งเส้นทาง" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
