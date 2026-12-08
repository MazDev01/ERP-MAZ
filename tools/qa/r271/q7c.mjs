/*
 * ข้อ 7 เพิ่ม 2 — ยิงผ่านเน็ตจริงด้วยกุญแจ anon (ไม่ login เลย) ว่าได้ข้อมูลกลับมาจริงไหม
 * และ sees_money() / may_file() ถูกใช้เป็นด่านที่ไหน
 */
import { readFileSync } from "node:fs";
import { sql } from "./lib.mjs";

const env = {};
for (const line of readFileSync(new URL("../../../.env.local", import.meta.url), "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const U = env.NEXT_PUBLIC_SUPABASE_URL;
const K = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

async function rpc(fn, body) {
  const r = await fetch(`${U}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: K, "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const t = await r.text();
  return { status: r.status, body: t.slice(0, 300) };
}

(async () => {
  const [d] = await sql`select id from public.deals limit 1`;
  const [e] = await sql`select id from public.employees where status='active' order by emp_no limit 1`;
  console.log("══ ยิง PostgREST ด้วยกุญแจ anon ตรง ๆ (ไม่มี Authorization header) ══");
  for (const [fn, body] of [
    ["commission_base", { p_month: "2026-11" }],
    ["setting_notices", { p_days: 30 }],
    ["deal_paid", { p_deal: d?.id }],
    ["leave_quota", { p_employee: e?.id, p_type: "ลากิจ", p_year_be: 2569 }],
    ["sees_money", {}],
    ["may_file", { p_kind: "leave", p_employee: e?.id }],
    ["bank_of", { p_emp: e?.id }],
    ["perf_attendance", { p_from: "2026-11-01", p_to: "2026-11-30" }],
  ]) {
    const r = await rpc(fn, body);
    console.log(`   ${fn.padEnd(20)} HTTP ${r.status}  ${r.body.replace(/\s+/g, " ").slice(0, 170)}`);
  }

  console.log("\n══ sees_money() / may_file() / can_see_perf() ถูกใช้เป็นด่านที่ไหน ══");
  for (const f of ["sees_money", "may_file", "can_see_perf", "can_see_sales", "can_see_pm"]) {
    const pol = await sql`select tablename, policyname, cmd from pg_policies
       where schemaname='public' and (coalesce(qual,'') like ${"%" + f + "%"} or coalesce(with_check,'') like ${"%" + f + "%"})`;
    const fns = await sql`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='public' and p.proname <> ${f} and p.prokind='f' and pg_get_functiondef(p.oid) like ${"%" + f + "(%"} order by p.proname`;
    console.log(`\n   ${f}:`);
    console.log(`      policy ที่ใช้: ${pol.length ? pol.map((p) => `${p.tablename}.${p.policyname}(${p.cmd})`).join(", ") : "ไม่มี"}`);
    console.log(`      ฟังก์ชันที่เรียก: ${fns.length ? fns.map((x) => x.proname).join(", ") : "ไม่มี"}`);
  }
  await sql.end();
})();
