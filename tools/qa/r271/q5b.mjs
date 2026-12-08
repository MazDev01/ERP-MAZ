/*
 * ข้อ 5 เพิ่ม — ลองจริงด้วยบทบาท anon (กุญแจสาธารณะ) ว่าอ่านตารางไหนได้บ้าง
 * ทุกช่องอยู่ใน savepoint · ธุรกรรมเดียวแล้วถอยคืนหมด · ไม่เขียนอะไรเลย
 */
import { sql, PAD } from "./lib.mjs";

const out = [];
(async () => {
  const tables = (await sql`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind='r' order by c.relname`).map((r) => r.relname);
  try {
    await sql.begin(async (tx) => {
      for (const t of tables) {
        let res = null;
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role anon`);
            const r = await sp.unsafe(`select count(*)::int c from public.${t}`);
            res = { n: r[0].c };
            await sp.unsafe(`reset role`);
            throw new Error("__undo__");
          });
        } catch (e) {
          if (!String(e.message).includes("__undo__"))
            res = { code: e.code || "-", msg: String(e.message).split("\n")[0].slice(0, 60) };
        }
        out.push({ t, ...res });
      }
      /* ลองเขียนด้วย anon สองสามตารางที่ให้สิทธิ์ไว้ */
      for (const stmt of [
        `insert into public.system_settings (key,value) values ('zz_probe','1')`,
        `insert into public.announcements (title,detail) values ('probe','probe')`,
        `update public.work_hours set start_min = 1 where true`,
        `delete from public.holidays where true`,
      ]) {
        let r = null;
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role anon`);
            const q = await sp.unsafe(stmt);
            r = { n: typeof q.count === "number" ? q.count : 0 };
            await sp.unsafe(`reset role`);
            throw new Error("__undo__");
          });
        } catch (e) {
          if (!String(e.message).includes("__undo__"))
            r = { code: e.code || "-", msg: String(e.message).split("\n")[0].slice(0, 60) };
        }
        console.log(`anon เขียน: ${PAD(stmt.slice(0, 62), 64)} ${r.code ? "ถูกกัน " + r.code : "ทำได้ " + r.n + " แถว"}`);
      }
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }
  const can = out.filter((r) => r.n > 0);
  const zero = out.filter((r) => r.n === 0);
  const blocked = out.filter((r) => r.code);
  console.log(`\nตารางทั้งหมด ${out.length} · anon อ่านได้มีข้อมูล ${can.length} · อ่านได้แต่ว่าง(กติกาแถวกรองหมด) ${zero.length} · ถูกกัน ${blocked.length}`);
  for (const r of can) console.log(`   ! ${PAD(r.t, 28)} อ่านได้ ${r.n} แถว`);
  console.log(`\n   โค้ดที่กัน: ${[...new Set(blocked.map((r) => r.code))].join(", ")}`);
  await sql.end();
})();
