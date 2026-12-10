#!/usr/bin/env node
/*
 * ชั่วโมงโอทีในฐานข้อมูลต้องหักเวลาพักเหมือนหน้าเว็บ (รอบที่ 302 · #47)
 *
 *   node tools/ci/ot-break-hours-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * กติกาเดียวกับ otHours() ใน src/lib/ot-data.ts
 *   พักกลางวัน 12:00–13:00 และพักเย็น (เลิกงาน → เวลาเริ่มนับโอที) ไม่นับ
 * ตัวเลขคาดหวังคิดมือจากกติกานี้ ไม่ได้คำนวณจากฐานข้อมูล
 */
import { run, U, E } from "./as-user.mjs";

await run(async ({ tx, as, rpc, check }) => {
  const days = (await tx`select to_char(d, 'YYYY-MM-DD') d from generate_series(current_date + 20, current_date + 140, '1 day') d
      where extract(dow from d) = 0 limit 14`).map((r) => r.d);
  let i = 0;
  const file = async (emp, start, end) => {
    const day = days[i++];
    try {
      let row;
      await tx.savepoint(async (sp) => {
        [row] = await sp`insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, status)
            values (${emp}, ${day}, ${start}, ${end}, 99, 'ฉาก', 'pending') returning id, hours`;
      });
      return { id: row.id, hours: Number(row.hours) };
    } catch (e) {
      return { hours: e.message };
    }
  };
  const t = (h, m = 0) => h * 60 + m;

  const sunday = await file(E.staff, t(10), t(20));
  check("10:00–20:00 หักพักเที่ยงและพักเย็น", sunday.hours, 8);
  check("18:00–22:00 หักพักเย็น", (await file(E.staff, t(18), t(22))).hours, 3);
  check("19:00–21:00 ไม่คาบช่วงพัก", (await file(E.staff, t(19), t(21))).hours, 2);
  check("12:30–13:45 หักเฉพาะส่วนที่คาบ", (await file(E.staff, t(12, 30), t(13, 45))).hours, 0.75);
  check("ข้ามเที่ยงคืน 22:00–02:00", (await file(E.staff, t(22), t(2))).hours, 4);
  check("แม่บ้านเลิก 17:00 พักเย็นถึง 18:00", (await file(E.maid, t(17), t(20))).hours, 2);
  check("ช่วงที่อยู่ในเวลาพักล้วน ยื่นไม่ได้", (await file(E.staff, t(12), t(13))).hours, "bad_hours");
  check("เพดานยังคิดจากช่วงเวลาที่กรอก", (await file(E.staff, t(8), t(21))).hours, "ot_too_long");

  /* อนุมัติโดยไม่แก้ชั่วโมง ต้องจ่ายตามชั่วโมงสุทธิ */
  check("อนุมัติโดยไม่แก้ชั่วโมง", await rpc(U.ceo, `decide_request('ot','${sunday.id}',true,'อนุมัติ')`), "ok");
  const [done] = await tx`select approved_hours from public.ot_requests where id = ${sunday.id}`;
  check("ชั่วโมงที่อนุมัติ", Number(done.approved_hours), 8);
  check("อนุมัติเกินชั่วโมงสุทธิไม่ได้",
    await rpc(U.ceo, `decide_request('ot','${(await file(E.staff, t(10), t(20))).id}',true,'อนุมัติ',10)`), "bad_hours");

  /* ช่วงพักอ่านจากตั้งค่าระบบ ไม่ใช่ตัวเลขตายตัว */
  await tx`update public.system_settings set data = data || ${tx.json({
    schedule: { start: "09:00", end: "18:00", lunchStart: "11:30", lunchEnd: "13:00", otStart: "18:30" },
  })}`;
  check("ตั้งพักเที่ยง 1.5 ชม. และเริ่มโอที 18:30", (await file(E.staff, t(10), t(20))).hours, 8);
  check("18:00–22:00 กับพักเย็นครึ่งชั่วโมง", (await file(E.staff, t(18), t(22))).hours, 3.5);

  /* ผ่านกติกาแถวจริง ผู้ยื่นได้ตัวเลขเดียวกัน */
  const mine = await as(U.staff, `insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, status)
      values ('${E.staff}', '${days[i++]}', ${t(10)}, ${t(14)}, 4, 'ฉาก', 'pending') returning hours`);
  check("พนักงานยื่นเอง 10:00–14:00", mine.error ?? Number(mine.rows[0].hours), 2.5);
});
