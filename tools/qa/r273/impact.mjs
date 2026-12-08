/*
 * PR B เตรียมการ — นับจากข้อมูลจริงว่ามีใบเดิมกี่ใบที่จะผิดกฎใหม่
 * อ่านอย่างเดียว ไม่เขียนอะไรเลย · ใช้สิทธิ์ระบบเพื่อเห็นทุกใบ
 *
 * กฎใหม่ที่เจ้าของระบบสั่งใน PR B
 *   1. วันลาเกินสิทธิ์คงเหลือ → ห้ามยื่น (ให้ยื่นเป็นลาไม่รับค่าจ้างแทน)
 *   2. โอทีข้ามเที่ยงคืนยอมรับได้ แต่ไม่เกิน 12 ชม./ใบ
 *   3. โอทีเกิน 12 ชม./วัน → ปฏิเสธ ไม่ใช่ตัดยอด
 *   4. ยื่นย้อนหลังไม่เกิน 30 วัน และห้ามยื่นเข้ารอบเงินเดือนที่ปิดแล้ว
 *   5. pay_extras — ลบ policy ชุดเก่า ต้องพิสูจน์ว่าผลทุกบทบาทเหมือนเดิม
 */
import { sql, PAD } from "../r271/lib.mjs";

const line = (t, n, note = "") => console.log(`   ${PAD(t, 56)}${String(n).padStart(4)} ใบ  ${note}`);

(async () => {
  console.log("══ จำนวนใบทั้งหมดในระบบ ══");
  for (const t of ["leave_requests", "ot_requests", "expense_claims"]) {
    const r = await sql.unsafe(`select status, count(*)::int c from public.${t} group by status order by status`);
    console.log(`   ${PAD(t, 20)} ${r.map((x) => `${x.status}=${x.c}`).join(" · ")}`);
  }

  console.log("\n══ กฎ 1: วันลาเกินสิทธิ์คงเหลือ ══");
  /* เทียบใบทีละใบ: สิทธิ์ทั้งกอง (pool) ของปีนั้น เทียบกับที่ใช้ไปก่อนหน้าใบนี้ */
  const over = await sql`
    with req as (
      select l.id, l.no, l.employee_id, l.leave_type, l.from_date, l.days, l.status,
             coalesce(t.pool, l.leave_type) pool,
             extract(year from l.from_date)::int + 543 year_be
        from public.leave_requests l
        join public.leave_types t on t.code = l.leave_type
       where l.status in ('pending', 'approved') and t.paid = true
    ),
    cum as (
      select r.*, sum(r.days) over (partition by r.employee_id, r.pool, r.year_be
                                    order by r.from_date, r.id
                                    rows between unbounded preceding and current row) used
        from req r
    )
    select c.*, (select coalesce(sum(public.leave_quota(c.employee_id, k, c.year_be)), 0)
                   from public.leave_pool_types(c.leave_type) k) quota
      from cum c
     order by c.from_date`;
  const bad1 = over.filter((r) => Number(r.used) > Number(r.quota));
  line("ใบลาที่รออนุมัติหรืออนุมัติแล้ว ตรวจทั้งหมด", over.length);
  line("ที่ยอดสะสมเกินสิทธิ์คงเหลือ (กฎใหม่จะกัน)", bad1.length);
  for (const r of bad1)
    console.log(`      ! ${r.no} ${r.leave_type} ${String(r.from_date).slice(0, 10)} ${r.days} วัน · ใช้ไปสะสม ${r.used} จากสิทธิ์ ${r.quota} · สถานะ ${r.status}`);

  console.log("\n══ กฎ 2 และ 3: โอที ══");
  const ot = await sql`select id, no, employee_id, work_date, start_min, end_min, hours, approved_hours, status, submitted_at
      from public.ot_requests where status in ('pending','approved') order by work_date`;
  const perDoc = ot.filter((r) => Number(r.hours) > 12);
  const cross = ot.filter((r) => Number(r.end_min) < Number(r.start_min));
  line("ใบโอทีที่รออนุมัติหรืออนุมัติแล้ว", ot.length);
  line("ใบที่เกิน 12 ชม./ใบ (กฎใหม่จะปฏิเสธ)", perDoc.length);
  for (const r of perDoc) console.log(`      ! ${r.no} ${String(r.work_date).slice(0, 10)} ${r.hours} ชม. สถานะ ${r.status}`);
  line("ใบที่เวลาเลิกน้อยกว่าเวลาเริ่ม (ข้ามเที่ยงคืน)", cross.length);
  for (const r of cross) console.log(`      · ${r.no} ${String(r.work_date).slice(0, 10)} ${r.start_min}→${r.end_min} น. ${r.hours} ชม.`);
  const byDay = new Map();
  for (const r of ot) {
    const k = `${r.employee_id}|${String(r.work_date).slice(0, 10)}`;
    byDay.set(k, (byDay.get(k) ?? 0) + Number(r.approved_hours ?? r.hours));
  }
  const overDay = [...byDay.entries()].filter(([, h]) => h > 12);
  line("วัน-คน ที่โอทีรวมเกิน 12 ชม./วัน", overDay.length);
  for (const [k, h] of overDay) console.log(`      ! ${k} รวม ${h} ชม.`);

  console.log("\n══ กฎ 4: ยื่นย้อนหลัง ══");
  const back = await sql`
    select 'ใบลา' kind, no, from_date d, submitted_at, status,
           (submitted_at::date - from_date) late
      from public.leave_requests where submitted_at is not null
    union all
    select 'โอที', no, work_date, submitted_at, status,
           (submitted_at::date - work_date)
      from public.ot_requests where submitted_at is not null
     order by late desc`;
  line("ใบที่มีเวลายื่นบันทึกไว้ ตรวจทั้งหมด", back.length);
  const bad4 = back.filter((r) => Number(r.late) > 30);
  line("ที่ยื่นย้อนหลังเกิน 30 วัน (กฎใหม่จะกัน)", bad4.length);
  for (const r of bad4) console.log(`      ! ${r.kind} ${r.no} วันของใบ ${String(r.d).slice(0, 10)} ยื่น ${String(r.submitted_at).slice(0, 10)} ช้า ${r.late} วัน · ${r.status}`);
  const spread = back.map((r) => Number(r.late)).sort((a, b) => b - a).slice(0, 8);
  console.log(`      ช้าที่สุด 8 อันดับ (วัน): ${spread.join(", ")}`);
  const future = back.filter((r) => Number(r.late) < -365);
  line("ใบที่วันของใบล่วงหน้าเกินหนึ่งปี", future.length);

  console.log("\n══ กฎ 4 (ต่อ): ใบที่ตกอยู่ในรอบเงินเดือนที่ปิดแล้ว ══");
  const locked = await sql`
    select 'ใบลา' kind, l.no, l.from_date d, l.status, public.payroll_lock_for(l.employee_id) lock
      from public.leave_requests l
    union all
    select 'โอที', o.no, o.work_date, o.status, public.payroll_lock_for(o.employee_id)
      from public.ot_requests o`;
  const bad5 = locked.filter((r) => r.lock && new Date(r.d) <= new Date(r.lock));
  line("ใบที่วันของใบอยู่ในรอบที่ปิดจ่ายแล้ว", bad5.length);
  for (const r of bad5) console.log(`      ! ${r.kind} ${r.no} ${String(r.d).slice(0, 10)} (ล็อกถึง ${String(r.lock).slice(0, 10)}) · ${r.status}`);

  console.log("\n══ กฎ 5: policy ซ้ำของ pay_extras ══");
  for (const p of await sql`select policyname, cmd, qual, with_check from pg_policies
      where schemaname='public' and tablename='pay_extras' order by policyname`)
    console.log(`   ${PAD(p.policyname, 16)} ${PAD(p.cmd, 7)} using=${String(p.qual ?? "-").slice(0, 80)}`);
  const n = await sql`select count(*)::int c from public.pay_extras`;
  console.log(`   แถวใน pay_extras ${n[0].c} แถว`);

  await sql.end();
})();
