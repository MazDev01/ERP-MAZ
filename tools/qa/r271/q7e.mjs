/*
 * ข้อ 7 เพิ่ม 4 — กวาดทุกฟังก์ชันที่ anon เรียกได้และไม่ต้องใส่ค่า (ศูนย์อาร์กิวเมนต์)
 * ดูว่าตัวไหนคืนข้อมูลจริงกลับมาให้คนที่ไม่ได้ login
 * ทุกช่องอยู่ใน savepoint · ธุรกรรมเดียวแล้วถอยคืนหมด
 */
import { sql, PAD } from "./lib.mjs";

(async () => {
  const fns = await sql`
    select p.proname, p.prorettype::regtype::text ret, p.provolatile
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.prokind='f' and p.pronargs=0
       and has_function_privilege('anon', p.oid, 'execute')
       and p.prorettype <> 'trigger'::regtype
     order by p.proname`;
  console.log(`ฟังก์ชันศูนย์อาร์กิวเมนต์ที่ anon เรียกได้: ${fns.length} ตัว\n`);
  const leak = [];
  try {
    await sql.begin(async (tx) => {
      for (const f of fns) {
        let got = "", code = "";
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role anon`);
            const r = await sp.unsafe(`select public.${f.proname}() v`);
            const v = r[0]?.v ?? null;
            got = JSON.stringify(v ?? null);
            await sp.unsafe(`reset role`);
            throw new Error("__undo__");
          });
        } catch (e) {
          if (!String(e.message).includes("__undo__")) { code = e.code || "-"; got = String(e.message).split("\n")[0].slice(0, 50); }
        }
        const empty = code || got === "null" || got === "[]" || got === "{}" || got === "0" || got === '"0"';
        if (!empty) leak.push({ ...f, got });
        console.log(`   ${empty ? " " : "!"} ${PAD(f.proname, 26)} ${PAD(f.ret, 16)} ${code ? "กัน " + code + " " : ""}${got.slice(0, 80)}`);
      }
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }
  console.log(`\n── ตัวที่คืนข้อมูลให้คนไม่ได้ login (${leak.length} ตัว) ──`);
  for (const f of leak) console.log(`   ! ${PAD(f.proname, 26)} → ${f.got.slice(0, 110)}`);
  await sql.end();
})();
