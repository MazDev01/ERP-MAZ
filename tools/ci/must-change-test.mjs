#!/usr/bin/env node
/*
 * ชุดทดสอบ "บังคับเปลี่ยนรหัสครั้งแรก/หลังรีเซ็ต ต้องบังคับที่ฝั่งเซิร์ฟเวอร์" (รอบที่ 305 · #57)
 *
 *   node tools/ci/must-change-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: proxy อ่านธงจาก app_metadata ซึ่งไม่มีใครเขียนลงไป จึงไม่เคย redirect เลย
 * และ /api/accounts/password ข้ามการตรวจรหัสเดิมเมื่อไม่ได้ส่งรหัสเดิมมา
 *
 * ยิง proxy กับ route จริง ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน
 */
import postgres from "postgres";
import { createRequire } from "node:module";
import { loadTs } from "./load-ts.mjs";
import { fakeSupabase } from "./fake-supabase.mjs";

const { NextRequest } = createRequire(import.meta.url)("next/server");
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(16)} ต้องได้ ${want}`);
};

process.env.NEXT_PUBLIC_AUTH_BACKEND = "1";
const OLD = "Old-Pass-305!";
const NEW = "New-Pass-305!";

let load;
try {
  await sql.begin(async (tx) => {
    const fake = fakeSupabase(tx);
    load = loadTs({ stubs: fake.stubs });
    const { proxy } = await load("src/proxy.ts");
    const { POST } = await load("src/app/api/accounts/password/route.ts");

    const userOf = async (u) => (await tx`select user_id from public.user_accounts where username = ${u}`)[0].user_id;
    const fresh = await userOf("qa-intern");
    const old = await userOf("qa-website");
    await tx`update public.user_accounts set must_change_password = (user_id = ${fresh})
              where user_id in (${fresh}, ${old})`;
    await tx`update auth.users set encrypted_password = extensions.crypt(${OLD}, extensions.gen_salt('bf', 4))
              where id in (${fresh}, ${old})`;

    /** ปลายทางที่ proxy ส่งไป — "ผ่าน" คือปล่อยให้เปิดหน้าได้ */
    const open = async (userId, path) => {
      fake.session.userId = userId;
      const res = await proxy(new NextRequest("http://app.test" + path));
      const to = res.headers.get("location");
      return to ? new URL(to).pathname : "ผ่าน";
    };
    check("ต้องเปลี่ยนรหัส เปิดหน้าแรก", await open(fresh, "/"), "/set-password");
    check("ต้องเปลี่ยนรหัส เปิดหน้าอื่น", await open(fresh, "/leave"), "/set-password");
    check("ต้องเปลี่ยนรหัส เปิดหน้าตั้งรหัสได้", await open(fresh, "/set-password"), "ผ่าน");
    check("บัญชีปกติเปิดหน้าแรกได้", await open(old, "/"), "ผ่าน");
    check("ยังไม่ล็อกอินไปหน้าเข้าระบบ", await open(null, "/"), "/login");

    const change = async (userId, body) => {
      fake.session.userId = userId;
      const res = await POST(new Request("http://app.test/api/accounts/password", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
      return (await res.json()).reason ?? "ok";
    };
    const stillOld = async (userId) => (await tx`select encrypted_password = extensions.crypt(${OLD}, encrypted_password) as v
       from auth.users where id = ${userId}`)[0].v;

    check("บัญชีปกติ ไม่ส่งรหัสเดิม", await change(old, { password: NEW }), "need_current");
    check("รหัสเดิมยังใช้อยู่ (ไม่ถูกเปลี่ยน)", await stillOld(old), true);
    check("บัญชีปกติ ส่งรหัสเดิมผิด", await change(old, { password: NEW, current: "no-" + OLD }), "bad_current");
    check("บัญชีปกติ ส่งรหัสเดิมถูก", await change(old, { password: NEW, current: OLD }), "ok");

    check("ตั้งรหัสครั้งแรกไม่ต้องส่งรหัสเดิม", await change(fresh, { password: NEW }), "ok");
    check("ตั้งแล้วเปิดหน้าแรกได้", await open(fresh, "/"), "ผ่าน");
    check("ตั้งแล้วเปลี่ยนอีกต้องส่งรหัสเดิม", await change(fresh, { password: OLD }), "need_current");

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
