/*
 * ข้อ 6 — ถังเก็บไฟล์: ถังไหนเปิดสาธารณะ และ staff A เปิดไฟล์แนบของ staff B ได้ไหม
 * อ่านอย่างเดียว · ส่วนที่ลองสิทธิ์อยู่ใน savepoint ทั้งหมด
 */
import { sql, actors, PAD } from "./lib.mjs";

(async () => {
  console.log("══ ก. รายชื่อถัง ══");
  for (const b of await sql`select id, name, public, file_size_limit, allowed_mime_types from storage.buckets order by id`)
    console.log(`   ${PAD(b.id, 22)} ${b.public ? "! สาธารณะ" : "  ส่วนตัว "} จำกัดขนาด ${b.file_size_limit ?? "-"} ชนิดไฟล์ ${b.allowed_mime_types ?? "-"}`);

  console.log("\n══ ข. กติกาแถวของ storage.objects ══");
  for (const p of await sql`select policyname, cmd, roles, qual, with_check from pg_policies
      where schemaname='storage' and tablename='objects' order by cmd, policyname`)
    console.log(`   ${PAD(p.policyname, 30)} ${PAD(p.cmd, 7)} ${JSON.stringify(p.roles)}\n       using=${String(p.qual).slice(0, 220)}\n       check=${String(p.with_check).slice(0, 180)}`);

  console.log("\n══ ค. ไฟล์ในถังแยกตามถังและโฟลเดอร์ชั้นแรก ══");
  for (const r of await sql`select bucket_id, split_part(name,'/',1) f, count(*)::int c
      from storage.objects group by bucket_id, f order by bucket_id, f limit 40`)
    console.log(`   ${PAD(r.bucket_id, 18)} ${PAD(r.f, 42)} ${r.c} ไฟล์`);

  console.log("\n══ ง. ลองจริง: ใครเห็นชื่อไฟล์ในถังได้บ้าง ══");
  const A = await actors();
  const WHO = [["ไม่ login (anon)", null], ["staff", "staff"], ["staff คนอื่น", "staff2"],
    ["sales", "sales"], ["gm", "gm"], ["hr", "hr"], ["ceo", "ceo"]];
  const buckets = (await sql`select id from storage.buckets order by id`).map((r) => r.id);
  try {
    await sql.begin(async (tx) => {
      for (const [label, who] of WHO) {
        const line = [];
        for (const b of buckets) {
          let txt = "?";
          try {
            await tx.savepoint(async (sp) => {
              if (who) {
                await sp.unsafe(`set local role authenticated`);
                await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${A[who].user_id}","role":"authenticated"}',true)`);
              } else await sp.unsafe(`set local role anon`);
              const r = await sp.unsafe(`select count(*)::int c from storage.objects where bucket_id='${b}'`);
              txt = String(r[0].c);
              await sp.unsafe(`reset role`);
              throw new Error("__undo__");
            });
          } catch (e) {
            if (!String(e.message).includes("__undo__")) txt = "กัน:" + (e.code || "-");
          }
          line.push(`${b}=${txt}`);
        }
        console.log(`   ${PAD(label, 18)} ${line.join("  ")}`);
      }
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }
  console.log("\n   (ตัวเลข = จำนวนไฟล์ที่บทบาทนั้นมองเห็นในถังนั้น · ทั้งหมดคือจำนวนจริงจากข้อ ค.)");
  await sql.end();
})();
