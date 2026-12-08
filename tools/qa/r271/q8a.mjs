/* ข้อ 8 เตรียม — หาชื่อฟังก์ชันยื่นใบ และกฎ check/trigger ของตารางใบ */
import { sql } from "./lib.mjs";
(async () => {
  const f = await sql`select p.proname, pg_get_function_identity_arguments(p.oid) a from pg_proc p
     join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
      and (p.proname like 'file_%' or p.proname like '%_file' or p.proname like 'leave_%' or p.proname like 'ot_%' or p.proname like 'claim_%')
     order by p.proname`;
  for (const x of f) console.log(`   ${x.proname}(${x.a})`);
  console.log("\n── กฎ check ของตารางใบ");
  for (const t of ["leave_requests", "ot_requests", "expense_claims", "expense_other_rows", "expense_fuel_rows", "expense_income_rows"]) {
    const c = await sql`select conname, pg_get_constraintdef(oid) d from pg_constraint
       where conrelid = ${"public." + t}::regclass and contype='c'`;
    const tg = await sql`select tgname, p.proname from pg_trigger g join pg_proc p on p.oid=g.tgfoid
       where g.tgrelid = ${"public." + t}::regclass and not g.tgisinternal`;
    console.log(`\n   ${t}: ` + (c.map((x) => x.conname + " = " + x.d).join(" · ") || "ไม่มี check"));
    console.log(`      trigger: ` + (tg.map((x) => x.tgname + "→" + x.proname).join(", ") || "ไม่มี"));
  }
  await sql.end();
})();
