#!/usr/bin/env node
/*
 * ชุดทดสอบ "รอบปีการลา ยกยอดลาพักร้อน และใบลาคร่อมปี" (รอบที่ 300)
 *
 *   node tools/ci/leave-year-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: รอบสำรวจที่ 300
 *   - ค่าตั้งค่า rates.vacationCarryMax / rates.leaveYearStart หน้าเว็บคิดให้แล้ว
 *     แต่ฝั่งฐานข้อมูลไม่มีฟังก์ชันไหนอ่าน ตัวเลขบนจอกับที่หักเงินเดือนจึงคนละอย่าง
 *   - ใบลาคร่อมปี (30 ธ.ค. – 2 ม.ค.) ถูกหักจากสิทธิ์ปีของวันเริ่มลาทั้งใบ
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม และเขียวกับโค้ดใหม่
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน ไม่เหลืออะไรในฐานข้อมูล
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const iso = (d) => (d == null ? "ไม่มีค่า" : new Date(d).toISOString().slice(0, 10));
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(10)} ต้องได้ ${want}`);
};

const EMP = "00000000-0000-4000-9000-000000000009";
const U_EMP = "00000000-0000-4000-8000-000000000009";
const U_HR = "00000000-0000-4000-8000-000000000002";
const BY_ROLE = {
  hr: U_HR,
  ceo: "00000000-0000-4000-8000-0000000000ce",
  gm: "00000000-0000-4000-8000-000000000001",
};

try {
  await sql.begin(async (tx) => {
    /*
     * ตั้งฉากให้แน่นอน: รอบปี 1 ม.ค. · ยังไม่ยกยอด · 31 ธ.ค. เป็นวันหยุด · ปี 2570 ยังไม่มีวันหยุด
     * ฐานข้อมูลเปล่าใน CI ไม่มีคีย์ rates เลย jsonb_set จึงต้องสร้างแม่กุญแจให้ก่อน
     */
    const setRate = (k, v) => tx.unsafe(
      `update public.system_settings
          set data = jsonb_set(case when data ? 'rates' then data else data || '{"rates":{}}'::jsonb end,
                               '{rates,${k}}', '${v}'::jsonb, true)`);
    await setRate("leaveYearStart", '"01-01"');
    await setRate("vacationCarryMax", "0");
    /* วันหยุดปี 2570 ยังไม่มีใครลง — ลบเฉพาะของปีใหม่ ปีเก่าคงไว้ (31 ธ.ค. เป็นวันสิ้นปี) */
    await tx`delete from public.holidays where on_date >= '2027-01-01'`;
    await tx`insert into public.holidays (on_date, name) values ('2026-12-31', 'วันสิ้นปี')
             on conflict (on_date) do update set name = excluded.name`;
    await tx`delete from public.leave_requests where employee_id = ${EMP}`;
    await tx`delete from public.leave_entitlements where employee_id = ${EMP}`;
    await tx`update public.employees set started_at = '2026-01-10', emp_type = 'full' where id = ${EMP}`;

    const fn = await tx`select count(*)::int n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
                         where ns.nspname = 'public' and p.prokind = 'f'
                           and pg_get_functiondef(p.oid) ~ 'vacationCarryMax|leaveYearStart'`;
    check("มีฟังก์ชันในฐานข้อมูลที่อ่านค่ายกยอด/วันเริ่มรอบปี", fn[0].n > 0, true);

    /* ── รอบปีการลาต้องมาจากค่าตั้งค่า ── */
    let r = await tx`select public.leave_year_start() s, public.leave_year_from(2570) f,
                            public.leave_year_to(2570) t, public.leave_year_of('2027-01-01'::date) y`;
    check("วันเริ่มรอบปีจากค่าตั้งค่า", r[0].s, "01-01");
    check("รอบปี 2570 เริ่ม", iso(r[0].f), "2027-01-01");
    check("รอบปี 2570 จบ", iso(r[0].t), "2027-12-31");
    check("1 ม.ค. 2570 อยู่ในรอบปี", r[0].y, 2570);

    await setRate("leaveYearStart", '"04-01"');
    r = await tx`select public.leave_year_from(2570) f, public.leave_year_to(2570) t,
                        public.leave_year_of('2027-01-01'::date) y`;
    check("ตั้งรอบปีเป็น 1 เม.ย. แล้วรอบเริ่ม", iso(r[0].f), "2027-04-01");
    check("ตั้งรอบปีเป็น 1 เม.ย. แล้วรอบจบ", iso(r[0].t), "2028-03-31");
    check("1 ม.ค. 2570 ย้ายไปอยู่รอบปี 2569", r[0].y, 2569);
    await setRate("leaveYearStart", '"01-01"');

    /* ── ใบลาคร่อมปี 30 ธ.ค. 2569 – 2 ม.ค. 2570 ── */
    const ins = await tx`insert into public.leave_requests
      (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, created_by)
      values (${EMP}, 'ลาพักร้อน', '2026-12-30', '2027-01-02', 4, 'ลาข้ามปี', 'pending', 'gm', ${U_EMP})
      returning id, days, approver_role`;
    const id = ins[0].id;
    check("วันลาคิดเฉพาะวันทำการ (30 ธ.ค. กับ 1 ม.ค.)", Number(ins[0].days), 2);

    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${BY_ROLE[ins[0].approver_role]}","role":"authenticated"}', true)`);
      const d = await sp.unsafe(`select public.decide_request('leave', '${id}', true, '') r`);
      check("สายอนุมัติอนุมัติใบลาคร่อมปีได้", JSON.stringify(d[0].r), '{"ok":true}');
      await sp.unsafe(`reset role`);
    });

    /* หนึ่งวันตกปี 2569 อีกหนึ่งวันตกปี 2570 */
    r = await tx`select public.leave_days_in('2026-12-30'::date, '2027-01-02'::date, 2,
                        public.leave_year_from(2569), public.leave_year_to(2569)) d69,
                        public.leave_days_in('2026-12-30'::date, '2027-01-02'::date, 2,
                        public.leave_year_from(2570), public.leave_year_to(2570)) d70`;
    check("วันลาที่ตกรอบปี 2569", Number(r[0].d69), 1);
    check("วันลาที่ตกรอบปี 2570", Number(r[0].d70), 1);

    /* สิทธิ์: พักร้อน 6 (เริ่มงาน 10 ม.ค. 2569 พ้นทดลองงาน 10 เม.ย.) + ลากิจ 3 = กองละ 9 ในปี 2569
       ปี 2570 อายุงานครบปี → พักร้อน 7 + ลากิจ 3 = 10 */
    /* สิทธิ์ของคนอื่นอ่านได้เฉพาะเจ้าตัว/ฝ่ายบุคคล/CEO/หัวหน้า — อ่านในฐานะฝ่ายบุคคล */
    async function asHr(stmt) {
      let v = null;
      await tx.savepoint(async (sp) => {
        await sp.unsafe(`set local role authenticated`);
        await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${U_HR}","role":"authenticated"}', true)`);
        const got = await sp.unsafe(stmt);
        v = got.length ? Object.values(got[0])[0] : null;
        await sp.unsafe(`reset role`);
      });
      return v;
    }
    /* leave_balance ปิดจาก authenticated ตั้งแต่รอบที่ 176/277 — ถามในฐานะเจ้าของฐานข้อมูล */
    const bal = async (year) =>
      Number((await tx.unsafe(`select public.leave_balance('${EMP}', 'ลาพักร้อน', ${year}) b`))[0].b);
    const quo = async (year) => Number(await asHr(`select public.leave_quota('${EMP}', 'ลาพักร้อน', ${year}) q`));
    check("สิทธิ์พักร้อนปี 2569", await quo(2569), 6);
    check("สิทธิ์พักร้อนปี 2570", await quo(2570), 7);
    check("คงเหลือกองสิทธิ์ปี 2569 (9 − 1 วันที่ตกปีนี้)", await bal(2569), 8);
    check("คงเหลือกองสิทธิ์ปี 2570 (10 − 1 วันที่ตกปีนี้)", await bal(2570), 9);

    /* ── ยกยอดลาพักร้อน 5 วัน ── */
    await setRate("vacationCarryMax", "5");
    check("เพดานยกยอดที่ฐานข้อมูลอ่านได้", Number((await tx`select public.leave_carry_max() m`)[0].m), 5);
    /* ปี 2569 ใช้ไป 1 วัน เหลือ 5 วัน → ยกมาได้ 5 (ไม่เกินเพดาน) */
    check("วันที่ยกมาปี 2570", Number((await tx`select public.leave_carried(${EMP}, 'ลาพักร้อน', 2570) c`)[0].c), 5);
    check("สิทธิ์พักร้อนปี 2570 รวมที่ยกมา (7 + 5)", await quo(2570), 12);
    check("คงเหลือกองสิทธิ์ปี 2570 เปลี่ยนตามค่าที่ตั้ง", await bal(2570), 14);
    check("สิทธิ์ปี 2569 ไม่ถูกยกยอดย้อนหลัง (ปี 2568 ยังไม่มีสิทธิ์)", await quo(2569), 6);

    /* เพดานยกยอดน้อยกว่าวันที่เหลือ → ได้แค่เพดาน */
    await setRate("vacationCarryMax", "2");
    check("ตั้งเพดานยกยอด 2 วัน → ยกมา 2 วัน", Number((await tx`select public.leave_carried(${EMP}, 'ลาพักร้อน', 2570) c`)[0].c), 2);
    check("ยกยอดไม่ใช้กับลากิจ", Number((await tx`select public.leave_carried(${EMP}, 'ลากิจ', 2570) c`)[0].c), 0);

    /* ── วันลาเกินสิทธิ์ที่กลายเป็นขาดงาน ต้องแยกปีด้วย ── */
    await setRate("vacationCarryMax", "0");
    await tx`delete from public.leave_requests where employee_id = ${EMP}`;
    await tx`insert into public.leave_entitlements (employee_id, leave_type, year_be, days)
             values (${EMP}, 'ลาพักร้อน', 2569, 0), (${EMP}, 'ลากิจ', 2569, 0),
                    (${EMP}, 'ลาพักร้อน', 2570, 9), (${EMP}, 'ลากิจ', 2570, 0)`;
    const ins2 = await tx`insert into public.leave_requests
      (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, created_by)
      values (${EMP}, 'ลาพักร้อน', '2026-12-30', '2027-01-02', 4, 'ลาข้ามปี', 'pending', 'gm', ${U_EMP})
      returning id, approver_role`;
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${BY_ROLE[ins2[0].approver_role]}","role":"authenticated"}', true)`);
      await sp.unsafe(`select public.decide_request('leave', '${ins2[0].id}', true, '')`);
      await sp.unsafe(`reset role`);
    });
    /* สิทธิ์ปี 2569 = 0 → วันที่ตกปี 2569 (1 วัน) เป็นขาดงาน · ปี 2570 มีสิทธิ์ 9 → ไม่เป็นขาดงาน */
    const over = await tx`select coalesce((select days from public.leave_over_in('2026-12-26','2026-12-31')), 0) a,
                                 coalesce((select days from public.leave_over_in('2027-01-01','2027-01-25')), 0) b`;
    check("วันลาเกินสิทธิ์ที่ตกปี 2569 นับเป็นขาดงาน 1 วัน", Number(over[0].a), 1);
    check("วันลาที่ตกปี 2570 มีสิทธิ์อยู่ ไม่เป็นขาดงาน", Number(over[0].b), 0);

    throw new Error("ROLLBACK_ON_PURPOSE");
  });
} catch (e) {
  if (!String(e.message).includes("ROLLBACK_ON_PURPOSE")) {
    console.log("ไม่ผ่าน ชุดทดสอบล้ม →", String(e.message).slice(0, 200));
    failed += 1;
  }
}

console.log(failed === 0 ? "\nครบทุกข้อ · ถอยคืนธุรกรรมแล้ว" : `\nไม่ผ่าน ${failed} ข้อ · ถอยคืนธุรกรรมแล้ว`);
await sql.end();
process.exit(failed === 0 ? 0 : 1);
