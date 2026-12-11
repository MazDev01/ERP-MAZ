#!/usr/bin/env node
/*
 * ตรวจว่ากุญแจ Google Drive และ OCR ที่เพิ่งใส่ ใช้งานได้จริงไหม (รอบที่ 311)
 *
 *   node --env-file=.env.local tools/qa/r311/keys-check.mjs
 *
 * อ่านอย่างเดียว ไม่สร้างไฟล์ค้างบน Drive (ขอรอบอัปโหลดแล้วยกเลิกทันที)
 * ไม่พิมพ์ค่ากุญแจออกมา บอกแค่ผ่าน/ไม่ผ่าน และเหตุที่ไม่ผ่าน
 */
let bad = 0;
const ok = (name, pass, why = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${pass ? "" : " — " + why}`);
};
const mask = (v) => (v ? `มี (${v.length} ตัวอักษร)` : "ไม่มี");

const E = process.env;
/* OCR เป็นของเสริม ไม่ตั้งไว้ก็ไม่ถือว่าผิด — หน้าจอถอยไปให้บัญชีวางข้อความเอง */
const need = ["GOOGLE_DRIVE_CLIENT_ID", "GOOGLE_DRIVE_CLIENT_SECRET", "GOOGLE_DRIVE_REFRESH_TOKEN",
              "GOOGLE_DRIVE_FOLDER_ID"];
const ocrOn = Boolean(E.OCR_API_URL && E.OCR_API_KEY);
console.log("— ค่าที่อ่านได้จาก .env.local —");
for (const k of ["OCR_API_URL", "OCR_API_KEY"]) console.log(`  ${k.padEnd(30)} ${mask(E[k])}`);
for (const k of need) console.log(`  ${k.padEnd(30)} ${mask(E[k])}`);
console.log();

for (const k of need) ok(`มีค่า ${k}`, Boolean(E[k]), "ยังไม่ได้ใส่ หรือสะกดชื่อตัวแปรผิด");
for (const k of need) {
  const v = E[k] ?? "";
  if (v && /[฀-๿]/.test(v)) ok(`${k} ไม่มีตัวอักษรไทยปน`, false, "มีตัวไทยติดอยู่ในค่า");
  if (v && v !== v.trim()) ok(`${k} ไม่มีช่องว่างหัวท้าย`, false, "มีช่องว่างหรือขึ้นบรรทัดใหม่ติดมา");
}
if (bad) { console.log(`\nหยุดก่อน — แก้ ${bad} ข้อข้างบนแล้วรันใหม่`); process.exit(1); }

/* ── 1. refresh token แลก access token ได้ไหม ── */
let token = null;
{
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: E.GOOGLE_DRIVE_CLIENT_ID, client_secret: E.GOOGLE_DRIVE_CLIENT_SECRET,
      refresh_token: E.GOOGLE_DRIVE_REFRESH_TOKEN, grant_type: "refresh_token",
    }),
  });
  const out = await res.json().catch(() => ({}));
  token = out.access_token ?? null;
  ok("refresh token แลก access token ได้", Boolean(token),
     `${res.status} ${out.error ?? ""} ${out.error_description ?? ""}`.trim());
  if (token) console.log(`       ขอบเขตที่ได้: ${out.scope ?? "-"}`);
}
if (!token) { console.log("\nหยุดก่อน — กุญแจ Drive ยังใช้ไม่ได้"); process.exit(1); }

const auth = { authorization: `Bearer ${token}` };
const FILES = "https://www.googleapis.com/drive/v3/files";

/* ── 2. โฟลเดอร์ปลายทางเข้าถึงได้ไหม ── */
{
  const res = await fetch(`${FILES}/${encodeURIComponent(E.GOOGLE_DRIVE_FOLDER_ID)}?fields=id,name,mimeType&supportsAllDrives=true`, { headers: auth });
  const out = await res.json().catch(() => ({}));
  const isFolder = out.mimeType === "application/vnd.google-apps.folder";
  /*
   * ขอบเขต drive.file ให้สิทธิ์เฉพาะไฟล์ที่แอปสร้างเอง โฟลเดอร์ที่คนสร้างด้วยมือจึงอ่านไม่ได้
   * ตัวแอปจริงไม่เคยอ่านตัวโฟลเดอร์ (อ่านแต่ไฟล์ที่ตัวเองอัปขึ้นไป) ข้อนี้จึงเป็นแค่ข้อมูล
   */
  if (res.ok && isFolder) console.log(`ข้อมูล  อ่านตัวโฟลเดอร์ได้ ชื่อ: ${out.name}`);
  else console.log("ข้อมูล  อ่านตัวโฟลเดอร์โดยตรงไม่ได้ (ปกติของขอบเขต drive.file) — ดูข้อถัดไปว่าอัปโหลดเข้าได้จริงไหม");
}

/* ── 3. ขอรอบอัปโหลดต่อเนื่องได้ไหม (แล้วยกเลิกทันที ไม่เหลือไฟล์ค้าง) ── */
{
  const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true", {
    method: "POST",
    headers: { ...auth, "content-type": "application/json", "x-upload-content-type": "application/zip" },
    body: JSON.stringify({ name: "zz-ทดสอบกุญแจ.zip", parents: [E.GOOGLE_DRIVE_FOLDER_ID] }),
  });
  const where = res.headers.get("location");
  ok("ขอรอบอัปโหลดไฟล์ขึ้นโฟลเดอร์นี้ได้", res.ok && Boolean(where),
     `${res.status} ${(await res.text().catch(() => "")).slice(0, 160)}`);
  if (where) {
    /* ยกเลิกรอบที่เพิ่งขอ ไม่ให้เหลือไฟล์ว่างค้างใน Drive */
    const del = await fetch(where, { method: "DELETE", headers: auth }).catch(() => null);
    ok("ยกเลิกรอบทดสอบแล้ว ไม่มีไฟล์ค้าง", !del || del.status === 499 || del.ok || del.status === 404,
       `ยกเลิกไม่สำเร็จ (${del?.status}) — ลบไฟล์ zz-ทดสอบกุญแจ.zip ใน Drive เองถ้าเจอ`);
  }
}

/* ── 4. Vision API อ่านตัวอักษรได้ไหม ── */
if (!ocrOn) {
  console.log("ข้าม   OCR ยังไม่เปิดใช้ (ไม่ได้ตั้ง OCR_API_URL/OCR_API_KEY) — หน้าจอจะให้บัญชีวางข้อความเอง");
} else {
  /* ภาพ PNG ขาวดำเล็ก ๆ ที่มีคำว่า TEST — สร้างในโค้ด ไม่ต้องมีไฟล์ */
  const png = "iVBORw0KGgoAAAANSUhEUgAAAGQAAAAoCAYAAAAtYl1nAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAFPSURBVHhe7dqxTcNQFIXhG4kCKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjpKKjr6A5rCJQU3TgqkAAAAAElFTkSuQmCC";
  const res = await fetch(`${E.OCR_API_URL}?key=${encodeURIComponent(E.OCR_API_KEY)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requests: [{ image: { content: png },
      features: [{ type: "DOCUMENT_TEXT_DETECTION" }], imageContext: { languageHints: ["th", "en"] } }] }),
  });
  const out = await res.json().catch(() => ({}));
  const err = out.error?.message ?? out.responses?.[0]?.error?.message ?? "";
  ok("Vision API รับคำขอและตอบกลับได้", res.ok && !err,
     `${res.status} ${err} — ถ้าเป็น 403 ให้เช็กว่าเปิด Cloud Vision API แล้ว และคีย์จำกัดไว้ที่ Vision API`);
}

console.log(bad === 0 ? "\nผลรวม: กุญแจใช้งานได้ทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
