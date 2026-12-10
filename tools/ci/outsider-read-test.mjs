#!/usr/bin/env node
/*
 * ชุดทดสอบ "บัญชีที่ไม่ใช่คนของบริษัทอ่านการตั้งค่าไม่ได้ และพนักงานปลอมประกาศไม่ได้" (รอบที่ 305 · #49)
 *
 *   node tools/ci/outsider-read-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: โปรเจคจริงเปิดสมัครด้วยอีเมล ผู้ใช้ที่ไม่มีแถว user_accounts อ่านตั้งค่าทั้งก้อน
 * (รวมอัตราเงิน) พิกัดบริษัท สายอนุมัติ ฯลฯ ได้ และพนักงานคนไหนก็เรียก log_setting
 * เขียน "ประกาศการเปลี่ยนตั้งค่า" ที่เด้งถึงทุกคนได้
 *
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน
 */
import postgres from "postgres";
import { readFileSync } from "node:fs";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};

async function as(tx, userId, stmt) {
  let out;
  try {
    await tx.savepoint(async (sp) => {
      await sp.unsafe("set local role authenticated");
      await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
      out = [...(await sp.unsafe(stmt))];
      await sp.unsafe("reset role");
      await sp`select set_config('request.jwt.claims', '', true)`;
    });
    return { rows: out };
  } catch (e) {
    return { rows: [], code: e.code };
  }
}
const count = async (tx, userId, from) => {
  const r = await as(tx, userId, `select count(*)::int n from ${from}`);
  return r.code ? "ถูกกัน:" + r.code : r.rows[0].n;
};

try {
  await sql.begin(async (tx) => {
    const idOf = async (u) => (await tx`select user_id from public.user_accounts where username = ${u}`)[0].user_id;
    const staff = await idOf("qa-website");
    const hr = await idOf("qa-hr");
    const ceo = await idOf("qa-ceo");
    const [out] = await tx`insert into auth.users (id, email)
      values (gen_random_uuid(), 'outsider-305b@local.test') returning id`;

    /* ใส่ของให้ครบทุกตาราง ไม่งั้น "อ่านได้ 0 แถว" ผ่านเพราะตารางว่าง */
    await tx`insert into public.holidays (on_date, name) values (date '2099-01-01', 'ทดสอบ') on conflict do nothing`;
    /* เปิดใช้ได้ทีละจุด — มีอยู่แล้วก็ใช้ของเดิม */
    await tx`insert into public.work_areas (name, lat, lng, radius_m)
      select 'ทดสอบ', 13.7, 100.5, 100 where not exists (select 1 from public.work_areas)`;
    await tx`insert into public.announcements (title, detail) values ('ทดสอบ', 'ทดสอบ')`;
    await tx`insert into public.pay_periods (month, pay_group) values ('2099-01', 'month') on conflict do nothing`;
    await tx`insert into public.payslips (month, pay_group) values ('2099-01', 'month') on conflict do nothing`;
    await tx`insert into storage.objects (bucket_id, name) values ('avatars', 'ทดสอบ/a.png')`;

    /* ตั้งค่าในฐานเปล่าเป็นก้อนว่าง ต้องมีของข้างในก่อนจึงจะรู้ว่าใครอ่านได้ */
    await tx`update public.system_settings set data = data || '{"rates":{"vat":7}}'::jsonb`;

    /* ทุกตารางที่เคยเปิดให้ "ใครก็ได้ที่ล็อกอิน" */
    const TABLES = [
      "public.system_settings", "public.work_areas", "public.approval_routes", "public.approval_routes_pos",
      "public.request_rights", "public.holidays", "public.pay_periods", "public.ss_wage_bands",
      "public.leave_types", "public.announcements", "public.work_hours", "public.expense_kind_routes",
      "public.payslips", "storage.objects",
    ];
    for (const t of TABLES) {
      const has = (await tx.unsafe(`select count(*)::int n from ${t}`))[0].n;
      if (!has) continue;
      check(`คนนอกอ่าน ${t}`, await count(tx, out.id, t), 0);
      check(`พนักงานยังอ่าน ${t} ได้`, (await count(tx, staff, t)) > 0, true);
    }
    check("ผู้บริหาร (ไม่มีแถวพนักงาน) ยังอ่านตั้งค่าได้", await count(tx, ceo, "public.system_settings"), 1);

    /* ฟังก์ชันที่ข้าม RLS ให้ */
    const pay = async (u) => Object.keys((await as(tx, u, "select public.pay_settings() v")).rows[0].v).length > 0;
    check("คนนอกเรียก pay_settings ได้ค่าว่าง", await pay(out.id), false);
    check("พนักงานเรียก pay_settings ได้ตามเดิม", await pay(staff), true);
    check("งานฝั่งระบบ (ไม่มีผู้ใช้) ยังอ่านตั้งค่าได้",
      Object.keys((await tx`select public.pay_settings() v`)[0].v).length > 0, true);
    await tx`update public.employees set photo_path = 'x/y.png' where emp_no = 'QA01'`;
    check("คนนอกเรียก photo_list", await count(tx, out.id, "public.photo_list()"), 0);
    check("พนักงานยังเรียก photo_list ได้", await count(tx, staff, "public.photo_list()"), 1);

    /* ── log_setting ── */
    const log = async (u, area) =>
      (await as(tx, u, `select public.log_setting('${area}', 'ชุดทดสอบ 305', 'x')`)).code ?? "ลงได้";
    /* หมวดที่เป็นประกาศถึงทุกคน — อ่านรายชื่อจากฟังก์ชันตัวจริง ไม่คัดลอกมาเอง */
    const def = (await tx`select pg_get_functiondef('public.setting_notices(integer)'::regprocedure) d`)[0].d;
    const loud = [.../l\.area (?:in|= any)([^;]*?)order by/is.exec(def)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    check("อ่านรายชื่อหมวดประกาศได้", loud.length >= 5, true);
    for (const area of [...loud, "บัญชีผู้ใช้", "การเชื่อมต่อ", "ข้อมูลตัวอย่าง"]) {
      check(`พนักงานลงประวัติหมวด ${area}`, await log(staff, area), "42501");
    }
    check("คนนอกลงประวัติ", await log(out.id, "คำขออนุมัติ"), "42501");
    check("พนักงานยังลงหมวดคำขออนุมัติได้", await log(staff, "คำขออนุมัติ"), "ลงได้");
    check("พนักงานยังลงหมวดตัวเลือกในรายการได้", await log(staff, "ตัวเลือกในรายการ"), "ลงได้");
    check("ฝ่ายบุคคลลงประกาศได้", await log(hr, "บทบาทและสิทธิ์"), "ลงได้");
    check("ผู้บริหารลงประกาศได้", await log(ceo, "ข้อมูลบริษัท"), "ลงได้");
    check("พนักงานยังเห็นประกาศ", (await count(tx, staff, "public.setting_notices(7)")) >= 2, true);
    check("คนนอกไม่เห็นประกาศ", await count(tx, out.id, "public.setting_notices(7)"), 0);

    throw new Error("ROLLBACK");
  });
} catch (e) {
  if (e.message !== "ROLLBACK") { failed += 1; console.log("ไม่ผ่าน ชุดทดสอบล้มกลางคัน →", e.message); }
} finally {
  await sql.end();
}

/* ── ตั้งค่าในโค้ด: ปิดสมัครเอง (บนโปรเจคจริงต้องปิดใน Dashboard ด้วยมือ) ── */
const toml = readFileSync(new URL("../../supabase/config.toml", import.meta.url), "utf8");
const auth = toml.slice(toml.indexOf("\n[auth]"), toml.indexOf("\n[auth.rate_limit]"));
check("config.toml ปิดสมัครเอง", /^enable_signup\s*=\s*false/m.test(auth), true);
check("config.toml รหัสขั้นต่ำเท่ากติกาของระบบ", /^minimum_password_length\s*=\s*8\b/m.test(auth), true);

console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
