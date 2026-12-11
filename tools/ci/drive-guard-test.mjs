#!/usr/bin/env node
/*
 * ชุดทดสอบ "ใครก็ได้ที่ล็อกอินทำให้ไฟล์ Drive ของบริษัทเปิดสาธารณะไม่ได้" (รอบที่ 305 · #48)
 *
 *   node tools/ci/drive-guard-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: /api/drive/link เช็คแค่ว่าล็อกอิน แล้วใช้กุญแจของบริษัทเปิด "ใครมีลิงก์ก็อ่านได้"
 * ให้ fileId ใดก็ได้ ส่วน /api/drive/session รับโฟลเดอร์ปลายทางจากหน้าจอ
 *
 * ยิง route จริงกับฐานทดสอบ ฝั่ง Google จำลองด้วย fetch ปลอม ถอยคืนทั้งธุรกรรม
 */
import postgres from "postgres";
import { loadTs } from "./load-ts.mjs";
import { fakeSupabase } from "./fake-supabase.mjs";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(12)} ต้องได้ ${want}`);
};

Object.assign(process.env, {
  GOOGLE_DRIVE_CLIENT_ID: "id", GOOGLE_DRIVE_CLIENT_SECRET: "secret",
  GOOGLE_DRIVE_REFRESH_TOKEN: "refresh", GOOGLE_DRIVE_FOLDER_ID: "FOLDER-OURS",
});

/* Google จำลอง: จดว่าถูกสั่งเปิดสิทธิ์ไฟล์ไหน และอัปโหลดลงโฟลเดอร์ไหน */
const PARENTS = { "file-ours": ["FOLDER-OURS"], "file-else": ["FOLDER-PAYROLL"] };
const shared = [];
const uploaded = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.includes("oauth2.googleapis.com")) return Response.json({ access_token: "t" });
  if (u.includes("/upload/drive/")) {
    uploaded.push(JSON.parse(init.body));
    return new Response(null, { status: 200, headers: { location: "https://upload.test/1" } });
  }
  const id = decodeURIComponent(/files\/([^/?]+)/.exec(u)?.[1] ?? "");
  if (u.includes("/permissions")) { shared.push(id); return Response.json({}); }
  if (!PARENTS[id]) return new Response(null, { status: 404 });
  return Response.json({ id, name: id + ".zip", size: "1", webViewLink: "https://drive.test/" + id, parents: PARENTS[id] });
};

let load;
try {
  await sql.begin(async (tx) => {
    const fake = fakeSupabase(tx);
    load = loadTs({ stubs: fake.stubs });
    const link = (await load("src/app/api/drive/link/route.ts")).POST;
    const session = (await load("src/app/api/drive/session/route.ts")).POST;

    const idOf = async (u) => (await tx`select user_id from public.user_accounts where username = ${u}`)[0].user_id;
    const pm = await idOf("qa-pm");
    const staff = await idOf("qa-graphic");
    const [outsider] = await tx`insert into auth.users (id, email)
      values (gen_random_uuid(), 'outsider-305@local.test') returning id`;

    const post = async (route, userId, body) => {
      fake.session.userId = userId;
      const res = await route(new Request("http://app.test/api/drive", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
      return res.status;
    };
    const audits = async () =>
      (await tx`select count(*)::int n from public.audit_log where action = 'drive_share' and actor = ${pm}`)[0].n;

    check("คนที่ไม่ใช่พนักงานขอเปิดลิงก์", await post(link, outsider.id, { fileId: "file-ours" }), 403);
    check("พนักงานที่แนบเอกสารโปรเจคไม่ได้ ขอเปิดลิงก์", await post(link, staff, { fileId: "file-ours" }), 403);
    check("คนที่ไม่ใช่พนักงานขอเริ่มอัปโหลด", await post(session, outsider.id, { name: "a.zip" }), 403);
    check("ไฟล์นอกโฟลเดอร์ของระบบ", await post(link, pm, { fileId: "file-else" }), 403);
    check("ไม่มีไฟล์ไหนถูกเปิดสาธารณะ", shared.length, 0);

    check("PM เปิดลิงก์ไฟล์ในโฟลเดอร์ของระบบได้", await post(link, pm, { fileId: "file-ours" }), 200);
    check("ไฟล์ที่ถูกเปิดคือไฟล์นั้นไฟล์เดียว", shared.join(","), "file-ours");
    check("มีบันทึกว่าใครเปิด", await audits(), 1);

    check("PM เริ่มอัปโหลดได้", await post(session, pm, { name: "a.zip", folder: "FOLDER-PAYROLL" }), 200);
    check("หน้าจอเลือกโฟลเดอร์ปลายทางเองไม่ได้", uploaded.at(-1)?.parents?.join(","), "FOLDER-OURS");

    delete process.env.GOOGLE_DRIVE_FOLDER_ID;
    shared.length = 0;
    check("ไม่ได้ตั้งโฟลเดอร์ = ไม่เปิดลิงก์ให้ใคร", await post(link, pm, { fileId: "file-ours" }), 503);
    check("และไม่มีไฟล์ถูกเปิด", shared.length, 0);

    throw new Error("ROLLBACK");
  });
} catch (e) {
  if (e.message !== "ROLLBACK") { failed += 1; console.log("ไม่ผ่าน ชุดทดสอบล้มกลางคัน →", e.message); }
} finally {
  load?.cleanup();
  await sql.end();
}
console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
