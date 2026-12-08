/*
 * ข้อ 5 — ทั้ง schema public
 *   ก. ตารางที่ปิดกติกาแถว (RLS) ไว้
 *   ข. ตารางที่กุญแจ anon อ่านได้ (ดูจากสิทธิ์ที่ให้ไว้ บวกกติกาแถวที่เปิดให้ anon)
 *   ค. policy ที่เขียน using (true)
 * อ่านอย่างเดียว ไม่เขียนอะไรเลย
 */
import { sql, PAD } from "./lib.mjs";

(async () => {
  console.log("══ ก. ตารางใน public ที่ปิดกติกาแถว ══");
  const off = await sql`
    select c.relname, c.relrowsecurity, c.relforcerowsecurity,
           (select count(*)::int from pg_policies p where p.schemaname='public' and p.tablename=c.relname) pols,
           coalesce((select count(*)::int from pg_class c2 where false), 0) z
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relkind='r'
     order by c.relrowsecurity, c.relname`;
  const rlsOff = off.filter((r) => !r.relrowsecurity);
  console.log(`   ตารางทั้งหมด ${off.length} ตาราง · ปิด RLS ${rlsOff.length} ตาราง`);
  for (const r of rlsOff) {
    const g = await sql`select grantee, string_agg(distinct privilege_type, ',' order by privilege_type) p
        from information_schema.role_table_grants
       where table_schema='public' and table_name=${r.relname} and grantee in ('anon','authenticated')
       group by grantee order by grantee`;
    const txt = g.length ? g.map((x) => `${x.grantee}:${x.p}`).join(" · ") : "ไม่ได้ให้สิทธิ์ anon/authenticated";
    console.log(`   ! ${PAD(r.relname, 30)} ${txt}`);
  }
  if (!rlsOff.length) console.log("   ไม่มี — เปิด RLS ครบทุกตาราง");

  console.log("\n══ ข. ตารางที่ให้สิทธิ์กุญแจ anon ══");
  const anon = await sql`
    select g.table_name, string_agg(distinct g.privilege_type, ',' order by g.privilege_type) p,
           c.relrowsecurity rls
      from information_schema.role_table_grants g
      join pg_class c on c.relname = g.table_name
      join pg_namespace n on n.oid = c.relnamespace and n.nspname='public'
     where g.table_schema='public' and g.grantee='anon'
     group by g.table_name, c.relrowsecurity order by g.table_name`;
  if (!anon.length) console.log("   ไม่มีตารางไหนให้สิทธิ์ anon เลย");
  for (const r of anon) {
    const pol = await sql`select policyname, cmd, roles, qual from pg_policies
       where schemaname='public' and tablename=${r.table_name}
         and ('anon' = any(roles) or 'public' = any(roles))`;
    const risky = !r.rls || pol.some((x) => String(x.qual).trim() === "true");
    console.log(`   ${risky ? "!" : " "} ${PAD(r.table_name, 28)} สิทธิ์ ${PAD(r.p, 28)} RLS ${r.rls ? "เปิด" : "ปิด"} · policy ที่ครอบ anon ${pol.length}`);
    for (const x of pol) console.log(`       ${x.policyname} ${x.cmd} roles=${JSON.stringify(x.roles)} using=${String(x.qual ?? "").slice(0, 70)}`);
  }

  console.log("\n══ ค. policy ที่เปิดกว้าง using (true) หรือ with check (true) ══");
  const open = await sql`select tablename, policyname, cmd, roles, qual, with_check from pg_policies
     where schemaname='public' and (btrim(coalesce(qual,'')) = 'true' or btrim(coalesce(with_check,'')) = 'true')
     order by tablename, policyname`;
  console.log(`   เจอ ${open.length} policy`);
  for (const r of open) {
    const g = await sql`select string_agg(distinct privilege_type, ',' order by privilege_type) p
        from information_schema.role_table_grants
       where table_schema='public' and table_name=${r.tablename} and grantee='anon'`;
    const anonCan = g[0]?.p ?? "";
    console.log(
      `   ${anonCan ? "!" : " "} ${PAD(r.tablename, 24)} ${PAD(r.policyname, 26)} ${PAD(r.cmd, 7)} ` +
        `roles=${PAD(JSON.stringify(r.roles), 18)} using=${PAD(String(r.qual ?? "-"), 6)} check=${PAD(String(r.with_check ?? "-"), 6)}` +
        (anonCan ? ` · anon มีสิทธิ์ ${anonCan}` : ""),
    );
  }

  console.log("\n══ เพิ่ม: ตารางที่เปิด RLS แต่ไม่มี policy เลย (authenticated อ่านไม่ได้ อาจพลาดตั้ง) ══");
  const none = off.filter((r) => r.relrowsecurity && r.pols === 0);
  console.log(none.length ? none.map((r) => "   " + r.relname).join("\n") : "   ไม่มี");

  console.log("\n══ เพิ่ม: view ใน public ที่ไม่ได้ตั้ง security_invoker (ข้าม RLS ของตารางเบื้องหลังได้) ══");
  const views = await sql`
    select c.relname, coalesce(array_to_string(c.reloptions, ','), '') opts,
           (select string_agg(distinct privilege_type, ',' order by privilege_type)
              from information_schema.role_table_grants g
             where g.table_schema='public' and g.table_name=c.relname and g.grantee in ('anon','authenticated')) grants
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relkind='v' order by c.relname`;
  if (!views.length) console.log("   ไม่มี view ใน public");
  for (const v of views) {
    const inv = /security_invoker=(on|true)/i.test(v.opts);
    console.log(`   ${inv ? " " : "!"} ${PAD(v.relname, 30)} security_invoker ${inv ? "เปิด" : "ปิด"} · สิทธิ์ ${v.grants ?? "ไม่มี"}`);
  }

  await sql.end();
})();
