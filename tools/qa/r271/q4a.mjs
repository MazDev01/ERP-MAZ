/* ข้อ 4 ส่วนแรก — ดูสิทธิ์คอลัมน์และกติกาแถวของตารางข้อมูลอ่อนไหว (อ่านอย่างเดียว) */
import { sql } from "./lib.mjs";

const T = ["employees", "salary_steps", "payslips", "payslip_lines", "pay_adjusts", "pay_extras", "pay_approvals", "payruns"];
(async () => {
  for (const t of T) {
    console.log("\n══ " + t);
    const g = await sql`select grantee, privilege_type, string_agg(column_name, ', ' order by column_name) cols
        from information_schema.column_privileges
       where table_schema='public' and table_name=${t} and grantee in ('anon','authenticated')
       group by grantee, privilege_type order by grantee, privilege_type`;
    for (const x of g) console.log(`   สิทธิ์ ${x.grantee} ${x.privilege_type}: ${x.cols}`);
    const p = await sql`select policyname, cmd, roles, qual, with_check from pg_policies
       where schemaname='public' and tablename=${t} order by cmd, policyname`;
    for (const x of p)
      console.log(`   policy ${x.policyname} ${x.cmd} ${JSON.stringify(x.roles)}\n       using=${String(x.qual).slice(0, 200)}\n       check=${String(x.with_check).slice(0, 160)}`);
  }
  await sql.end();
})();
