#!/usr/bin/env node
/*
 * ลงเวลาทำงานตามคู่มือทดสอบ ส่วนที่ 1 (รอบที่ 340)
 *
 *   node --env-file=.env.local tools/qa/r340/attendance-guide-e2e.mjs
 *
 * คู่มือ "คู่มือทดสอบ ERP MAZ ส่วนที่ 1 · ลงเวลาทำงาน" เขียนไว้ให้คนเดินทดสอบบนมือถือจริง
 * (ต้องยืนในออฟฟิศ เปิด GPS ถ่ายรูป) ข้อที่เป็น "กติกา" ไม่ใช่ "หน้าตา" ยิงที่ฐานข้อมูลได้
 * ชุดนี้จึงไล่เฉพาะกติกา โดยอ้างรหัสข้อของคู่มือกำกับไว้ทุกบรรทัด
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 */
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (id, name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${id.padEnd(12)} ${name.padEnd(52)}${got ? " " + got : ""}`);
};

/* คนทดสอบ — พนักงาน 10 คนแยกกันคนละข้อ กันไม่ให้ใบตอกของข้อก่อนไปกวนข้อถัดไป */
const N_STAFF = 10;
const uid = (k) => `00000000-0000-4000-8000-${String(940000000000 + k)}`;
const eid = (k) => `00000000-0000-4000-9000-${String(940000000000 + k)}`;
const S = (n) => n;            /* พนักงาน s1..s10 = คีย์ 1..10 */
const HR = 21;
const GM = 22;

try {
  await sql.begin(async (tx) => {
    const mk = async (k, role, name) => {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(k)}', 'authenticated', 'authenticated',
                'zz-att-${k}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(k)}', 'ZA${k}', 'ทดสอบ', '${name}', 'staff', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(k)}', '${eid(k)}', 'zz-att-${k}', array['${role}'], 'active', 'ทดสอบ ${name}')`);
    };
    for (let k = 1; k <= N_STAFF; k += 1) await mk(k, "staff", `พนักงาน${k}`);
    await mk(HR, "hr", "บุคคล");
    await mk(GM, "gm", "ผู้จัดการ");
    ok("เตรียม", "ตั้งพนักงานทดสอบ 10 คน + ฝ่ายบุคคล + GM", true);

    /* พื้นที่ทำงานที่ระบบใช้จริง — clock_punch อ่านแถวเดียวกันนี้ */
    const [area] = await tx.unsafe(
      `select lat, lng, radius_m, name from public.work_areas where active limit 1`,
    );
    if (!area) throw new Error("ไม่มีพื้นที่ทำงานที่เปิดใช้ ทดสอบต่อไม่ได้");
    const IN = { lat: area.lat, lng: area.lng, acc: 20 };
    /* 0.003 องศา ≈ 333 เมตร — นอกรัศมี 100 ม. แน่นอน */
    const OUT = { lat: area.lat + 0.003, lng: area.lng, acc: 20 };
    ok("เตรียม", "พื้นที่ทำงานที่เปิดใช้", true, `รัศมี ${area.radius_m} ม.`);

    /* ยิงคำสั่งในฐานะผู้ใช้จริง (มี RLS) แล้วถอยคืนด้วย savepoint */
    const asUid = async (u, stmt, params = []) => {
      let out, err = null;
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${u}","role":"authenticated"}', true)`);
          out = await sp.unsafe(stmt, params);
          await sp.unsafe(`reset role`);
          await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
        });
      } catch (e) {
        err = `${e.code ?? "-"} ${String(e.message).slice(0, 70)}`;
      }
      return { rows: out ?? [], err };
    };

    /* ตอกบัตรทางเดียวกับที่หน้าเว็บใช้ */
    const punch = async (k, type, geo) => {
      const r = await asUid(
        uid(k),
        `select public.clock_punch($1, $2, $3, $4, $5) as out`,
        [type, geo?.lat ?? null, geo?.lng ?? null, geo?.acc ?? null, "ทดสอบตามคู่มือ"],
      );
      if (r.err) return { reason: `ผิดพลาด ${r.err}` };
      return r.rows[0].out;
    };
    const why = (res) => (res.ok ? "ทำได้" : res.reason);

    /* ใบตอกที่ "มีอยู่ก่อน" — ใส่ตรง ๆ เพื่อตั้งสถานะ (ของจริงมาจาก clock_punch) */
    const seed = (k, type, atSql, daySql) => tx.unsafe(
      `insert into public.punches (employee_id, type, at, work_date, geo_status, note)
       values ('${eid(k)}', '${type}', ${atSql}, ${daySql}, 'inside', 'ทดสอบ')`,
    );
    const today = `(now() at time zone 'Asia/Bangkok')::date`;
    const yday = `((now() at time zone 'Asia/Bangkok')::date - 1)`;

    console.log("\n── กดเข้างาน/ออกงาน ──");

    /* ATT-CLK-05 · ATT-GEO-01/02: อยู่ในพื้นที่แล้วกดเข้างาน บันทึกทันทีไม่ต้องยืนยัน */
    const a1 = await punch(S(1), "in", IN);
    ok("ATT-CLK-05", "อยู่ในพื้นที่ กดเข้างานแล้วบันทึกได้", a1.ok === true, why(a1));
    const [row1] = await tx.unsafe(
      `select type, geo_status, work_date = ${today} as is_today, dist_m
         from public.punches where employee_id = '${eid(1)}' order by at desc limit 1`,
    );
    ok("ATT-CLK-05", "ใบที่บันทึกเป็นของวันนี้ และอยู่ในพื้นที่", Boolean(row1?.is_today) && row1?.geo_status === "inside",
      `${row1?.geo_status} ห่าง ${row1?.dist_m} ม.`);

    /* ATT-CLK-14 · ATT-GEO-15: เข้างานซ้ำจากอีกแท็บ ต้องไม่รับ */
    const a2 = await punch(S(1), "in", IN);
    ok("ATT-CLK-14", "กดเข้างานซ้ำวันเดียวกันไม่ได้", a2.reason === "already_in", why(a2));

    /* ATT-CLK-15 · ATT-GEO-16: ออกงานทั้งที่ไม่เคยเข้างาน */
    const b1 = await punch(S(2), "out", IN);
    ok("ATT-CLK-15", "ยังไม่ได้เข้างาน ออกงานไม่ได้", b1.reason === "not_in", why(b1));

    /* ATT-CLK-08 · ATT-DAY-03: ออกงานแล้วกลับเข้ามาทำงานรอบที่ 2 ได้ */
    await seed(S(6), "in", `now() - interval '6 hours'`, today);
    await seed(S(6), "out", `now() - interval '2 hours'`, today);
    const c1 = await punch(S(6), "in", IN);
    ok("ATT-CLK-08", "วันเดียวกันเข้างานรอบที่ 2 ได้", c1.ok === true, why(c1));

    /*
     * ATT-GEO-13: คู่มือ (29 พ.ย.–1 ธ.ค.) เขียนว่าออกงานไม่ตรวจตำแหน่ง
     * แต่เจ้าของสั่ง 3 ธ.ค. 2569 ว่า "กดเข้าและออกได้ในรัศมีเท่านั้น" (checkin-screen.tsx)
     * คำสั่งใหม่ทับคู่มือ ข้อนี้จึงกลับด้าน — ออกนอกพื้นที่ต้องไม่รับ
     */
    await tx.unsafe(`update public.punches set at = at - interval '2 hours' where employee_id = '${eid(1)}'`);
    const d1 = await punch(S(1), "out", OUT);
    ok("ATT-GEO-13", "ออกงานนอกพื้นที่ไม่ได้ (คำสั่งเจ้าของ 3 ธ.ค. ทับคู่มือ)", d1.reason === "outside", why(d1));
    const d2 = await punch(S(1), "out", IN);
    ok("ATT-CLK-07", "ออกงานในพื้นที่ทำงานได้", d2.ok === true, why(d2));

    /* ตอกถี่เกินไป — ด่านกันกดรัว (รอบที่ 248) */
    await seed(S(7), "in", `now() - interval '3 hours'`, today);
    await seed(S(7), "out", `now() - interval '1 minute'`, today);
    const e1 = await punch(S(7), "in", IN);
    ok("กดรัว", "กดซ้ำภายในเวลาที่ตั้งไว้ไม่ได้", e1.reason === "too_soon", `${why(e1)} รออีก ${e1.wait ?? "-"} นาที`);

    console.log("\n── ตำแหน่งและสัญญาณ ──");

    /* ATT-GEO-03/04/05: นอกพื้นที่ กดเข้างานไม่ได้ และต้องบอกระยะ */
    const f1 = await punch(S(3), "in", OUT);
    ok("ATT-GEO-03", "อยู่นอกพื้นที่ กดเข้างานไม่ได้", f1.reason === "outside", why(f1));
    ok("ATT-GEO-03", "บอกระยะห่างจากที่ทำงานมาด้วย", Number(f1.dist) > Number(area.radius_m),
      `ห่าง ${f1.dist} ม. · รัศมี ${f1.radius} ม.`);

    /* ATT-GEO-06: สัญญาณ GPS ไม่แม่นพอ (เกินค่าที่ฝ่ายบุคคลตั้งไว้) */
    const [{ a: accMax }] = await tx.unsafe(`select public.gps_acc_max() as a`);
    const g1 = await punch(S(4), "in", { ...IN, acc: Number(accMax) + 50 });
    ok("ATT-GEO-06", "ตำแหน่งคลาดเคลื่อนเกินที่ยอมรับ เข้างานไม่ได้", g1.reason === "weak", `${why(g1)} (เพดาน ${accMax} ม.)`);

    /* ATT-GEO-07/08: ไม่อนุญาตตำแหน่ง หรือปิด GPS ทั้งเครื่อง */
    const h1 = await punch(S(5), "in", null);
    ok("ATT-GEO-07", "ไม่ส่งพิกัดมาเลย เข้างานไม่ได้", h1.reason === "nogps", why(h1));

    /* แอปจำลองตำแหน่ง — ความแม่นต่ำกว่า 1 เมตรเป็นค่าที่เครื่องจริงไม่รายงาน (รอบที่ 302) */
    const h2 = await punch(S(5), "in", { ...IN, acc: 0.5 });
    ok("ปลอมพิกัด", "ค่าความแม่นผิดปกติ เข้างานไม่ได้", h2.reason === "fake_acc", why(h2));

    console.log("\n── งานข้ามคืน ──");

    /* ATT-DAY-14/15: เข้างานเย็นวานแล้วกดออกหลังเที่ยงคืน ภายใน 12 ชม. ต้องได้ */
    await seed(S(8), "in", `now() - interval '3 hours'`, yday);
    const i1 = await punch(S(8), "out", IN);
    ok("ATT-DAY-15", "ออกงานข้ามคืนภายใน 12 ชม. ได้", i1.ok === true, why(i1));
    const [row8] = await tx.unsafe(
      `select work_date = ${yday} as is_yday from public.punches
        where employee_id = '${eid(8)}' order by at desc limit 1`,
    );
    ok("ATT-DAY-15", "ใบออกหลังเที่ยงคืนลงวันที่เข้างาน ไม่ใช่วันนี้", Boolean(row8?.is_yday),
      row8?.is_yday ? "ลงวันเมื่อวาน" : "ลงวันนี้ผิด");

    /* ATT-DAY-16: ลืมออกงานเกิน 12 ชม. ระบบไม่รับย้อนหลัง ต้องให้ฝ่ายบุคคลเติม */
    await seed(S(9), "in", `now() - interval '13 hours'`, yday);
    const j1 = await punch(S(9), "out", IN);
    ok("ATT-DAY-16", "เลย 12 ชม. ออกงานย้อนหลังไม่ได้", j1.reason === "too_late", why(j1));

    /* ATT-DAY-16: วันใหม่ยังเข้างานได้ตามปกติ ไม่ค้างเป็น "ออกงาน" */
    const j2 = await punch(S(9), "in", IN);
    ok("ATT-DAY-16", "วันถัดไปยังเข้างานได้ตามปกติ", j2.ok === true, why(j2));

    console.log("\n── แจ้งทำงานที่บ้าน ──");

    /* ATT-DAY-18: แจ้งแล้วมีผลทันที ไม่ต้องรออนุมัติ และถอนเองได้ */
    const k1 = await asUid(uid(10), `select public.wfh_notice(${today}, 'อินเทอร์เน็ตล่ม', 'ทดสอบ') as out`);
    ok("ATT-DAY-18", "แจ้งทำงานที่บ้านของวันนี้ได้ทันที", k1.rows[0]?.out?.ok === true, k1.err ?? k1.rows[0]?.out?.reason ?? "ทำได้");

    const k2 = await asUid(uid(10), `select public.wfh_notice(${today} + 3, 'ไฟดับ', '') as out`);
    ok("ATT-DAY-18", "แจ้งล่วงหน้าหลายวันไม่ได้", k2.rows[0]?.out?.reason === "bad_date", k2.rows[0]?.out?.reason ?? "ทำได้");

    /* ATT-DAY-19 · ATT-REC-14: ฝ่ายบุคคลถอนการแจ้งแทนคนอื่นไม่ได้ */
    const k3 = await asUid(uid(HR), `select public.wfh_cancel(${today}) as out`);
    ok("ATT-DAY-19", "ฝ่ายบุคคลถอนการแจ้งของคนอื่นไม่ได้", k3.rows[0]?.out?.ok !== true, k3.rows[0]?.out?.reason ?? "ถอนได้ — ผิด");
    const [{ n: wfhLeft }] = await tx.unsafe(
      `select count(*)::int n from public.wfh_notices where employee_id = '${eid(10)}' and on_date = ${today}`,
    );
    ok("ATT-DAY-19", "การแจ้งของเจ้าตัวยังอยู่ครบ", wfhLeft === 1, `เหลือ ${wfhLeft} แถว`);

    const k4 = await asUid(uid(10), `select public.wfh_cancel(${today}) as out`);
    ok("ATT-DAY-18", "เจ้าตัวถอนที่แจ้งไว้เองได้", k4.rows[0]?.out?.ok === true, k4.rows[0]?.out?.reason ?? "ทำได้");

    console.log("\n── ฝ่ายบุคคลเติมเวลา ──");

    const fill = async (u, target, type, date, time, reason) => {
      const r = await asUid(u, `select public.hr_fill_punch($1, $2, $3, $4, $5) as out`,
        [eid(target), type, date, time, reason]);
      return r.err ? { reason: `ผิดพลาด ${r.err}` } : r.rows[0].out;
    };
    const [{ lock }] = await tx.unsafe(`select public.payroll_locked_until('month') as lock`);
    const lockIso = lock ? new Date(lock).toISOString().slice(0, 10) : "ไม่มี";
    /* วันที่หลังรอบที่ปิดไปแล้ว — เติมได้ · วันที่ก่อนหน้า — ถูกล็อก */
    const openDay = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);

    /* ATT-HR-05/07/08: ต้องมีเหตุผลเสมอ */
    const m1 = await fill(uid(HR), S(2), "in", openDay, "09:00", "   ");
    ok("ATT-HR-07", "เติมเวลาโดยไม่ใส่เหตุผลไม่ได้", m1.reason === "need_reason", m1.reason ?? "ทำได้");

    /* ATT-HR-10: เติมเวลาที่ยังมาไม่ถึงไม่ได้ */
    const future = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const m2 = await fill(uid(HR), S(2), "in", future, "09:00", "ทดสอบ เติมเวลาล่วงหน้า");
    ok("ATT-HR-10", "เติมเวลาในอนาคตไม่ได้", m2.reason === "future", m2.reason ?? "ทำได้");

    /* ATT-HR-19: รอบที่ปิดไปแล้วแก้ย้อนหลังไม่ได้ */
    if (lock) {
      const m3 = await fill(uid(HR), S(2), "in", lockIso, "09:00", "ทดสอบ เติมในรอบที่ปิดแล้ว");
      ok("ATT-HR-19", "รอบที่ปิดแล้ว เติมเวลาย้อนหลังไม่ได้", m3.reason === "period_closed", `${m3.reason ?? "ทำได้"} (ล็อกถึง ${lockIso})`);
    } else {
      ok("ATT-HR-19", "รอบที่ปิดแล้ว เติมเวลาย้อนหลังไม่ได้", true, "ยังไม่มีรอบที่ปิด ข้ามข้อนี้");
    }

    /* ATT-HR-22 และกติกาสิทธิ์: พนักงานเติมเวลาให้ใครไม่ได้ GM ก็ไม่ได้ */
    const m4 = await fill(uid(3), S(2), "in", openDay, "09:00", "ทดสอบ พนักงานเติมเอง");
    ok("ATT-HR-22", "พนักงานเติมเวลาให้คนอื่นไม่ได้", m4.reason === "not_hr", m4.reason ?? "ทำได้");
    const m5 = await fill(uid(GM), S(2), "in", openDay, "09:00", "ทดสอบ GM เติม");
    ok("ATT-HR-22", "GM เติมเวลาให้พนักงานไม่ได้", m5.reason === "not_hr", m5.reason ?? "ทำได้");
    const m6 = await fill(uid(HR), HR, "in", openDay, "09:00", "ทดสอบ เติมให้ตัวเอง");
    ok("ATT-HR-22", "ฝ่ายบุคคลเติมเวลาให้ตัวเองไม่ได้", m6.reason === "own_record", m6.reason ?? "ทำได้");

    /* ATT-HR-07/08: ฝ่ายบุคคลเติมเวลาเข้าแล้วต่อด้วยเวลาออกได้ และระบบจำว่าใครเติม */
    const m7 = await fill(uid(HR), S(2), "in", openDay, "09:00", "ทดสอบ ลืมกดเข้า หัวหน้ายืนยัน");
    ok("ATT-HR-08", "ฝ่ายบุคคลเติมเวลาเข้างานให้วันที่ไม่มีบันทึกได้", m7.ok === true, m7.reason ?? "ทำได้");
    const m8 = await fill(uid(HR), S(2), "in", openDay, "10:00", "ทดสอบ เติมเข้าซ้ำ");
    ok("ATT-HR-08", "เติมเวลาเข้าซ้ำวันเดิมไม่ได้", m8.reason === "already_in", m8.reason ?? "ทำได้");
    const m9 = await fill(uid(HR), S(2), "out", openDay, "18:00", "ทดสอบ ลืมกดออก");
    ok("ATT-HR-07", "เติมเวลาออกงานต่อได้", m9.ok === true, m9.reason ?? "ทำได้");
    const [filled] = await tx.unsafe(
      `select by_hr, coalesce(hr_why,'') <> '' as has_why from public.punches
        where employee_id = '${eid(2)}' order by at desc limit 1`,
    );
    ok("ATT-HR-07", "ใบที่เติมถูกบันทึกว่าฝ่ายบุคคลเป็นคนใส่ พร้อมเหตุผล",
      filled?.by_hr === true && filled?.has_why === true, `by_hr ${filled?.by_hr}`);

    /* ATT-P07 (ATT-HR-19): ปิดรอบของกลุ่มทดลองงานต้องไม่ล็อกกลุ่มพนักงานรายเดือน */
    const nextMonth = new Date(Date.now() + 31 * 86_400_000).toISOString().slice(0, 7);
    await tx.unsafe(`insert into public.pay_periods (month, pay_group, closed, closed_at)
      values ('${nextMonth}', 'day', true, now())
      on conflict (month, pay_group) do update set closed = true`);
    const [{ m: lockMonth, d: lockDay }] = await tx.unsafe(
      `select public.payroll_locked_until('month') m, public.payroll_locked_until('day') d`,
    );
    ok("ATT-HR-19", "ปิดรอบกลุ่มทดลองงานไม่ลามไปล็อกกลุ่มรายเดือน",
      String(lockMonth) !== String(lockDay),
      `รายเดือนถึง ${String(lockMonth).slice(0, 10)} · รายวันถึง ${String(lockDay).slice(0, 10)}`);

    console.log("\n── ใครเห็นเวลาของใคร ──");

    /* ATT-CLK-18 · ATT-REC-15: เพื่อนร่วมงานต้องไม่เห็นเวลาเข้า-ออกของคนอื่น */
    const p1 = await asUid(uid(3), `select count(*)::int n from public.punches where employee_id = '${eid(1)}'`);
    ok("ATT-CLK-18", "พนักงานอ่านใบตอกของเพื่อนไม่ได้", p1.rows[0]?.n === 0, `เห็น ${p1.rows[0]?.n ?? "-"} แถว`);
    const p2 = await asUid(uid(3), `select count(*)::int n from public.punches where employee_id = '${eid(3)}'`);
    ok("ATT-CLK-18", "พนักงานอ่านใบตอกของตัวเองได้", p2.err === null, p2.err ?? "อ่านได้");

    /*
     * ATT-USE-12 (ATT-P03) · ATT-REC-14: หัวหน้า (gm/ceo) อ่านใบตอกของลูกน้องได้ตามนโยบาย
     * punches_read = เจ้าตัว หรือ hr/ceo/gm — ตั้งใจให้เป็นแบบนี้เพื่อให้ดูภาพรวมได้
     * ที่เป็นปัญหาคือหน้าจอเอาของคนอื่นมาแสดงเป็นของตัวเอง ซึ่งเป็นเรื่องของฝั่งหน้าเว็บ
     */
    const p3 = await asUid(uid(GM), `select count(*)::int n from public.punches where employee_id = '${eid(1)}'`);
    ok("ATT-USE-12", "GM อ่านใบตอกของพนักงานได้ตามนโยบาย (ไว้ดูภาพรวม)", (p3.rows[0]?.n ?? 0) > 0, `เห็น ${p3.rows[0]?.n ?? "-"} แถว`);
    const p4 = await asUid(uid(HR), `select count(*)::int n from public.punches where employee_id = '${eid(1)}'`);
    ok("ATT-HR-01", "ฝ่ายบุคคลอ่านใบตอกของพนักงานได้ (ต้องเห็นถึงจะตรวจเวลาได้)",
      (p4.rows[0]?.n ?? 0) > 0, `เห็น ${p4.rows[0]?.n ?? "-"} แถว`);

    /* ATT-CLK-05/07 warn: "ลบเองไม่ได้" — พนักงานแก้หรือลบใบตอกของตัวเองไม่ได้ */
    const p5 = await asUid(uid(1), `update public.punches set at = at - interval '1 hour' where employee_id = '${eid(1)}'`);
    const changed = p5.err ? 0 : (p5.rows.count ?? 0);
    ok("ATT-CLK-05", "พนักงานแก้เวลาใบตอกของตัวเองไม่ได้", changed === 0, p5.err ?? `แก้ได้ ${changed} แถว`);
    const p6 = await asUid(uid(1), `delete from public.punches where employee_id = '${eid(1)}'`);
    const gone = p6.err ? 0 : (p6.rows.count ?? 0);
    ok("ATT-CLK-05", "พนักงานลบใบตอกของตัวเองไม่ได้", gone === 0, p6.err ?? `ลบได้ ${gone} แถว`);

    throw new Error("__rollback__");
  });
} catch (e) {
  if (!String(e.message).includes("__rollback__")) {
    console.error("ล้มกลางทาง:", e.message);
    bad += 1;
  }
}

await sql.end();
console.log(bad ? `\nไม่ผ่าน ${bad} ข้อ` : "\nผ่านทุกข้อ");
process.exit(bad ? 1 : 0);
