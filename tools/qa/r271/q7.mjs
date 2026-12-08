/*
 * ข้อ 7 — ฟังก์ชัน security definer ทั้งหมด: ตัวไหนไม่ตั้ง search_path และตัวไหน anon เรียกได้
 * อ่านอย่างเดียว
 */
import { sql, PAD } from "./lib.mjs";

(async () => {
  const fns = await sql`
    select p.proname, pg_get_function_identity_arguments(p.oid) args,
           p.prosecdef, coalesce(array_to_string(p.proconfig, ' | '), '') cfg,
           has_function_privilege('anon', p.oid, 'execute') anon_ok,
           has_function_privilege('authenticated', p.oid, 'execute') auth_ok,
           pg_get_userbyid(p.proowner) owner
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
     order by p.prosecdef desc, p.proname`;
  const sd = fns.filter((f) => f.prosecdef);
  console.log(`ฟังก์ชันใน public ${fns.length} ตัว · security definer ${sd.length} ตัว`);

  const noPath = sd.filter((f) => !/search_path/.test(f.cfg));
  console.log(`\n══ ก. security definer ที่ไม่ตั้ง search_path (${noPath.length} ตัว) ══`);
  for (const f of noPath) console.log(`   ! ${PAD(f.proname, 34)} (${f.args.slice(0, 50)}) เจ้าของ ${f.owner} · anon เรียกได้ ${f.anon_ok ? "ใช่" : "ไม่"}`);
  if (!noPath.length) console.log("   ไม่มี — ตั้ง search_path ครบทุกตัว");

  const paths = [...new Set(sd.map((f) => f.cfg))].filter(Boolean);
  console.log(`\n   ค่า search_path ที่ใช้: ${paths.join("  ·  ")}`);

  console.log(`\n══ ข. ฟังก์ชันที่ anon เรียกได้ (${fns.filter((f) => f.anon_ok).length} ตัว) ══`);
  for (const f of fns.filter((f) => f.anon_ok))
    console.log(`   ${f.prosecdef ? "!" : " "} ${PAD(f.proname, 34)} (${f.args.slice(0, 60)}) ${f.prosecdef ? "security definer" : "invoker"}`);

  console.log(`\n══ ค. security definer ที่ anon เรียกได้ — ตัวที่น่าห่วงที่สุด ══`);
  const risk = sd.filter((f) => f.anon_ok);
  console.log(risk.length ? risk.map((f) => `   ! ${f.proname}(${f.args})`).join("\n") : "   ไม่มี");
  await sql.end();
})();
