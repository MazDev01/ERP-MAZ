/*
 * ข้อ 6 เพิ่ม — staff A เปิดไฟล์แนบของ staff B ได้ไหม (ลองจริง)
 *
 * ยังไม่มีไฟล์แนบของใบลา/ใบเบิกในถังจริง จึงสร้างไฟล์ทดสอบในธุรกรรมเดียว
 * แล้วถอยคืนทั้งหมด (__rollback__) · ทุกช่องลองอยู่ใน savepoint
 */
import { sql, actors, PAD } from "./lib.mjs";

const rows = [];
(async () => {
  const A = await actors();
  try {
    await sql.begin(async (tx) => {
      const as = async (uid) => {
        await tx.unsafe(`set local role authenticated`);
        await tx.unsafe(`select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true)`);
      };
      /* ใบลาของพนักงานทั่วไป + ไฟล์แนบของใบนั้น (สร้างด้วยสิทธิ์ระบบ เพื่อให้มีของให้ลองอ่าน) */
      const wd = (await tx`select d::date d from public.workdays_in('2099-10-01','2099-10-10') d`).map((r) => r.d.toISOString().slice(0, 10));
      const [lv] = await tx.unsafe(`insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status)
        values ('${A.staff.employee_id}','ลากิจ','${wd[0]}','${wd[0]}',1,'สำรวจ 271','pending') returning id,no`);
      const path = `leave/${lv.id}/ใบรับรองแพทย์.pdf`;
      const [obj] = await tx.unsafe(`insert into storage.objects (bucket_id,name,owner,metadata)
        values ('docs','${path}', null, '{"size":1}'::jsonb) returning id`);
      await tx.unsafe(`insert into public.attachments (owner_kind,owner_id,path,name,size_bytes,mime,uploaded_by)
        values ('leave','${lv.id}','${path}','ใบรับรองแพทย์.pdf',1,'application/pdf','${A.staff.employee_id}')`);
      console.log(`ไฟล์ทดสอบ: ${path}\n   ใบลา ${lv.no} ของพนักงานทั่วไป (staff) · object ${obj.id}\n`);

      for (const [label, who] of [["เจ้าของไฟล์ (พนักงานทั่วไป)", "staff"],
        ["staff คนอื่น", "staff2"], ["sales", "sales"], ["pm", "pm"],
        ["acc", "acc"], ["maid", "maid"], ["gm (ผู้อนุมัติใบลา)", "gm"],
        ["hr", "hr"], ["ceo", "ceo"]]) {
        let got = "?";
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role authenticated`);
            await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${A[who].user_id}","role":"authenticated"}',true)`);
            const r = await sp.unsafe(`select count(*)::int c from storage.objects where bucket_id='docs' and name='${path}'`);
            got = r[0].c > 0 ? "เปิดได้" : "ไม่เห็นไฟล์";
            await sp.unsafe(`reset role`);
            throw new Error("__undo__");
          });
        } catch (e) {
          if (!String(e.message).includes("__undo__")) got = "เทสต์พัง " + (e.code || "-");
        }
        rows.push({ label, got });
      }
      /* และลองลบไฟล์ของเพื่อน */
      let del = "?";
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${A.staff2.user_id}","role":"authenticated"}',true)`);
          const r = await sp.unsafe(`delete from storage.objects where bucket_id='docs' and name='${path}'`);
          del = r.count > 0 ? "ลบได้" : "ลบไม่ได้ (ไม่มีแถวให้ลบ)";
          await sp.unsafe(`reset role`);
          throw new Error("__undo__");
        });
      } catch (e) {
        if (!String(e.message).includes("__undo__")) del = "ถูกกัน " + (e.code || "-");
      }
      rows.push({ label: "staff คนอื่น ลบไฟล์ของเพื่อน", got: del });
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }
  for (const r of rows) console.log(`   ${PAD(r.label, 34)} ${r.got}`);
  await sql.end();
})();
