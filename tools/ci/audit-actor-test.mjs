#!/usr/bin/env node
/*
 * ชุดทดสอบ "งานจัดการบัญชีและการส่งออกข้อมูลต้องรู้ว่าใครทำ" (รอบที่ 305 · #58)
 *
 *   node tools/ci/audit-actor-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: audit_log เขียนด้วยกุญแจระบบโดยไม่ใส่ actor จึงว่างทุกแถว และบางแถวใส่
 * รหัสพนักงาน (E05) ลงช่อง uuid ทำให้ insert ล้มเงียบ ๆ · /api/backup ส่งออกทุกตาราง
 * รวมเงินเดือนและเลขบัญชีโดยไม่มีบันทึกเลย
 *
 * ยิง route จริงในฐานะฝ่ายบุคคล ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน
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
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(16)} ต้องได้ ${want}`);
};

let load;
try {
  await sql.begin(async (tx) => {
    const fake = fakeSupabase(tx);
    load = loadTs({ stubs: fake.stubs });
    const accounts = await load("src/app/api/accounts/route.ts");
    const reset = (await load("src/app/api/accounts/reset/route.ts")).POST;
    const backup = (await load("src/app/api/backup/route.ts")).GET;

    const userOf = async (u) => (await tx`select user_id from public.user_accounts where username = ${u}`)[0].user_id;
    const hr = await userOf("qa-hr");
    const staff = await userOf("qa-website");
    /* พนักงานใหม่ที่ยังไม่มีบัญชี — เรียกด้วยรหัสพนักงานเหมือนหน้าจอ ไม่ใช่ uuid */
    const [emp] = await tx`insert into public.employees (emp_no, first_name, last_name, position, status, started_at)
      values ('QA305', 'ทดสอบ', 'บันทึก', 'staff', 'active', date '2026-01-01') returning id`;
    fake.session.userId = hr;

    const call = async (route, method, body) => (await route(new Request("http://app.test/api", {
      method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }))).status;
    const who = async (action) => {
      const rows = await tx`select actor, target from public.audit_log where action = ${action} order by id desc limit 1`;
      if (!rows.length) return "ไม่มีแถว";
      return `${rows[0].actor === hr ? "hr" : rows[0].actor ?? "ว่าง"}/${rows[0].target === emp.id ? "ถูกคน" : "ผิดคน"}`;
    };
    const body = { employeeId: "QA305" };

    check("สร้างบัญชี", await call(accounts.POST, "POST",
      { ...body, username: "qa305-new", roles: ["staff"], tempPassword: "Temp-Pass-305!" }), 200);
    check("บันทึกการสร้างบัญชี", await who("create_account"), "hr/ถูกคน");
    check("รีเซ็ตรหัส", await call(reset, "POST", { ...body, tempPassword: "Temp-Pass-306!" }), 200);
    check("บันทึกการรีเซ็ตรหัส", await who("reset_password"), "hr/ถูกคน");
    check("เปลี่ยนบทบาท", await call(accounts.PATCH, "PATCH", { ...body, roles: ["maid"] }), 200);
    check("บันทึกการเปลี่ยนบทบาท", await who("set_account_roles"), "hr/ถูกคน");
    check("ระงับบัญชี", await call(accounts.PATCH, "PATCH", { ...body, status: "suspended" }), 200);
    check("บันทึกการระงับ", await who("set_account_status"), "hr/ถูกคน");
    check("ลบบัญชี", await call(accounts.DELETE, "DELETE", body), 200);
    check("บันทึกการลบบัญชี", await who("delete_account"), "hr/ถูกคน");

    /* ── ส่งออกข้อมูล ── */
    const exports = async () =>
      (await tx`select actor, detail from public.audit_log where action = 'export_backup' order by id`);
    const get = async (userId) => {
      fake.session.userId = userId;
      const res = await backup(new Request("http://app.test/api/backup"));
      const out = await res.json();
      return { status: res.status, rows: out.rows, why: out.trouble ?? out.reason };
    };
    const denied = await get(staff);
    check("พนักงานส่งออกไม่ได้", denied.status, 403);
    check("และไม่มีบันทึกการส่งออก", (await exports()).length, 0);
    const done = await get(hr);
    if (done.status !== 200) console.log("       ", JSON.stringify(done.why));
    check("ฝ่ายบุคคลส่งออกได้", done.status, 200);
    const log = await exports();
    check("มีบันทึกการส่งออกหนึ่งแถว", log.length, 1);
    check("บันทึกว่าใครส่งออก", log[0]?.actor === hr, true);
    check("บันทึกจำนวนแถวที่ออกไป", log[0]?.detail?.rows, done.rows);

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
