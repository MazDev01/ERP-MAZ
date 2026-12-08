/* หาว่าฟังก์ชันเป้าหมายถูกเรียกจากที่ไหนบ้าง (ในฐานข้อมูล) เพื่อไม่ให้ใส่ด่านแล้วของเดิมพัง */
import { sql } from "./lib.mjs";
const T = ["commission_base", "deal_paid", "invoice_no_of", "leave_quota", "leave_balance", "sees_money", "may_file", "pay_group_of", "setting_notices", "has_role"];
(async () => {
  for (const f of T) {
    const fns = await sql`select p.proname, p.prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='public' and p.proname <> ${f} and position(${f + "("} in coalesce(p.prosrc,'')) > 0 order by p.proname`;
    const pol = await sql`select tablename, policyname from pg_policies where schemaname='public'
       and (coalesce(qual,'') like ${"%" + f + "(%"} or coalesce(with_check,'') like ${"%" + f + "(%"})`;
    const def = await sql`select conrelid::regclass::text t, conname from pg_constraint where pg_get_constraintdef(oid) like ${"%" + f + "(%"}`;
    console.log(`\n── ${f}`);
    console.log(`   ฟังก์ชันที่เรียก: ${fns.length ? fns.map((x) => x.proname).join(", ") : "ไม่มี"}`);
    console.log(`   policy: ${pol.length ? pol.map((x) => x.tablename + "." + x.policyname).join(", ") : "ไม่มี"}`);
    console.log(`   constraint/default: ${def.length ? def.map((x) => x.t + "." + x.conname).join(", ") : "ไม่มี"}`);
  }
  await sql.end();
})();
