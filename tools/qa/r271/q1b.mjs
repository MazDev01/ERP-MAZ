/* ยืนยันต้นเหตุข้อ 1 และทดสอบ undo_decision ของฝ่ายบุคคล — อ่านอย่างเดียว ถอยคืนทุกช่อง */
import { sql, actors, callAs } from "./lib.mjs";
(async () => {
  for (const f of ["decide_request", "undo_decision"]) {
    const [r] = await sql`select p.prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=${f}`;
    const m = r.prosrc.split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => /'hr'\s*=\s*any|not_approver/.test(l));
    console.log(`▸ ${f} — บรรทัดที่ตัดสินสิทธิ์`);
    for (const [i, l] of m) console.log(`   ${String(i).padStart(3)}: ${l.trim()}`);
  }
  const A = await actors();
  try {
    await sql.begin(async (tx) => {
      const wd = (await tx`select d::date d from public.workdays_in('2099-08-01','2099-08-20') d`).map((r) => r.d.toISOString().slice(0, 10));
      const as = async (n) => { await tx.unsafe(`set local role authenticated`);
        await tx.unsafe(`select set_config('request.jwt.claims','{"sub":"${A[n].user_id}","role":"authenticated"}',true)`); };
      await as("staff");
      const [lv] = await tx.unsafe(`insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status)
        values ('${A.staff.employee_id}','ลากิจ','${wd[0]}','${wd[0]}',1,'สำรวจรอบ 271','pending') returning id, approver_role`);
      await tx.unsafe(`reset role`);
      /* ผู้อนุมัติที่ถูกต้องอนุมัติจริงก่อน แล้วให้ฝ่ายบุคคลลองถอน */
      await as("gm");
      await tx.unsafe(`select public.decide_request('leave','${lv.id}', true, 'อนุมัติโดยผู้จัดการทั่วไป', null)`);
      await tx.unsafe(`reset role`);
      const r1 = await callAs(tx, A.hr.user_id, `public.undo_decision('leave','${lv.id}','hr ลองถอนการตัดสินของ gm')`);
      console.log(`\nฝ่ายบุคคลถอนการตัดสินที่ผู้จัดการทั่วไปทำไว้ → ${r1.did ? "ทำได้ (ช่องโหว่)" : r1.stopped ? "ถูกกัน " + r1.reason : "เทสต์พัง " + r1.code}`);
      const r2 = await callAs(tx, A.ceo.user_id, `public.undo_decision('leave','${lv.id}','ceo ลองถอนการตัดสินของ gm')`);
      console.log(`ผู้บริหารถอนการตัดสินที่ผู้จัดการทั่วไปทำไว้   → ${r2.did ? "ทำได้" : r2.stopped ? "ถูกกัน " + r2.reason : "เทสต์พัง " + r2.code}`);
      /* ฝ่ายบุคคลอนุมัติใบของตัวเองได้ไหม */
      await as("hr");
      const [lvH] = await tx.unsafe(`insert into public.leave_requests (employee_id,leave_type,from_date,to_date,days,reason,status)
        values ('${A.hr.employee_id}','ลากิจ','${wd[1]}','${wd[1]}',1,'สำรวจรอบ 271','pending') returning id, approver_role`);
      await tx.unsafe(`reset role`);
      const r3 = await callAs(tx, A.hr.user_id, `public.decide_request('leave','${lvH.id}', true, 'hr อนุมัติใบตัวเอง', null)`);
      console.log(`ฝ่ายบุคคลอนุมัติใบลาของตัวเอง (ประทับถึง ${lvH.approver_role}) → ${r3.did ? "ทำได้ (ช่องโหว่)" : r3.stopped ? "ถูกกัน " + r3.reason : "เทสต์พัง " + r3.code}`);
      throw new Error("__rollback__");
    });
  } catch (e) { if (e.message !== "__rollback__") console.error("พลาด:", e.code, e.message); }
  await sql.end();
})();
