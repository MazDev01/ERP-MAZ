/* ข้อ 7 เพิ่ม 3 — ด่านที่ anon ผ่าน (sees_money ฯลฯ) ถูกใช้ที่ไหน + สิทธิ์ execute ของ anon มาจากอะไร */
import { sql } from "./lib.mjs";

(async () => {
  for (const f of ["sees_money", "may_file", "can_see_perf", "can_see_sales", "can_see_pm", "can_see_doc"]) {
    const pol = await sql`select tablename, policyname, cmd from pg_policies
       where schemaname='public' and (coalesce(qual,'') like ${"%" + f + "%"} or coalesce(with_check,'') like ${"%" + f + "%"})`;
    const fns = await sql`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='public' and p.proname <> ${f} and p.prokind='f' and p.prorettype <> 0
         and pg_get_function_identity_arguments(p.oid) is not null
         and position(${f + "("} in coalesce(p.prosrc,'')) > 0 order by p.proname`;
    console.log(`\n── ${f}`);
    console.log(`   policy: ${pol.length ? pol.map((p) => `${p.tablename}.${p.policyname}(${p.cmd})`).join(", ") : "ไม่มี"}`);
    console.log(`   ฟังก์ชันที่เรียกต่อ: ${fns.length ? fns.map((x) => x.proname).join(", ") : "ไม่มี"}`);
  }
  console.log("\n── โค้ดของ sees_money() และ may_file()");
  for (const r of await sql`select proname, prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and proname in ('sees_money','may_file','commission_base')`)
    console.log(`\n== ${r.proname}\n${r.prosrc.slice(0, 900)}`);
  console.log("\n── สิทธิ์ execute: anon ได้มาจาก GRANT ตรง หรือจาก PUBLIC");
  const g = await sql`select p.proname, p.proacl::text acl from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname in ('sees_money','commission_base','setting_notices','deal_paid','bank_set','leave_quota')`;
  for (const r of g) console.log(`   ${r.proname.padEnd(20)} acl=${r.acl ?? "(ว่าง = ให้ PUBLIC ทั้งหมดตามค่าปริยาย)"}`);
  await sql.end();
})();
