#!/usr/bin/env node
/*
 * การอนุมัติตามคู่มือทดสอบ ส่วนที่ 4 (APV-*) รอบที่ 344
 *
 *   node --env-file=.env.local tools/qa/r344/approve-guide-e2e.mjs
 *
 * คู่มือส่วนที่ 4 ให้คนเดินทดสอบบนหน้าจอจริงด้วยบัญชีตัวอย่าง (ต้องมีรหัสผ่าน)
 * ชุดนี้ไล่เฉพาะข้อที่เป็น "กติกา" ซึ่งยิงที่ฐานข้อมูลได้ อ้างรหัสข้อของคู่มือกำกับทุกบรรทัด
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 *
 * ห้ามเอาไฟล์ไมเกรชันมารันในธุรกรรมนี้ — ไฟล์ไมเกรชันของโปรเจคห่อด้วย begin/commit
 * การรันในธุรกรรมจึง "ปิดธุรกรรม" ของชุดตรวจ แล้วข้อมูลทดสอบจะค้างบนฐานจริง
 * (เจอจริงตอนเขียนชุดนี้ 15 ธ.ค. 2569)
 */
import postgres from "postgres";

let bad = 0;
const ok = (id, name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${id.padEnd(11)} ${name.padEnd(52)}${got ? " " + got : ""}`);
};

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const uid = (k) => `00000000-0000-4000-8000-${String(944200000000 + k)}`;
const eid = (k) => `00000000-0000-4000-9000-${String(944200000000 + k)}`;
/* คีย์: 1 staff · 2 pm · 3 acc · 4 gm · 5 ceo (ไม่ผูกทะเบียน) · 6 hr · 7 ps */
const STAFF = 1, PM = 2, ACC = 3, GM = 4, CEO = 5, HR = 6, PS = 7;

try {
  await sql.begin(async (tx) => {
    const mk = async (k, role, pos, name, noEmp = false) => {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(k)}', 'authenticated', 'authenticated',
                'zz-apw-${k}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      if (!noEmp)
        await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
          values ('${eid(k)}', 'ZW${k}', 'ทดสอบ', '${name}', '${pos}', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(k)}', ${noEmp ? "null" : `'${eid(k)}'`}, 'zz-apw-${k}', array['${role}'], 'active', 'ทดสอบ ${name}')`);
    };
    await mk(STAFF, "staff", "staff", "พนักงาน");
    await mk(PM, "pm", "pm", "พีเอ็ม");
    await mk(ACC, "acc", "acc", "บัญชี");
    await mk(GM, "gm", "gm", "จีเอ็ม");
    await mk(CEO, "ceo", "", "ผู้บริหาร", true);
    await mk(HR, "hr", "hr", "บุคคล");
    await mk(PS, "ps", "ps", "ก่อนขาย");
    ok("เตรียม", "ตั้งผู้ยื่นและผู้อนุมัติ 7 บัญชี", true);

    const asUid = async (u, stmt) => {
      let rows, err = null;
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${u}","role":"authenticated"}', true)`);
          rows = await sp.unsafe(stmt);
          await sp.unsafe(`reset role`);
        });
      } catch (e) { err = e; rows = undefined; }
      return { rows, err };
    };
    const keep = async (u, stmt) => {
      await tx.unsafe(`set local role authenticated`);
      await tx.unsafe(`select set_config('request.jwt.claims', '{"sub":"${u}","role":"authenticated"}', true)`);
      let rows, err = null;
      try { rows = await tx.unsafe(stmt); } catch (e) { err = e; }
      await tx.unsafe(`reset role`);
      await tx.unsafe(`select set_config('request.jwt.claims', '', true)`);
      return { rows, err };
    };

    /* ── APV-ROU-01..08: ใบไปถึงผู้อนุมัติคนไหน (ด่านประทับเอง ไม่เชื่อค่าที่ส่งมา) ── */
    const route = async (kind, k) =>
      (await tx.unsafe(`select public.route_of('${kind}', '${eid(k)}') as r`))[0]?.r;
    ok("APV-ROU-01", "ใบลาของพนักงาน (ทีมงาน) ถึง GM", (await route("leave", STAFF)) === "gm");
    ok("APV-ROU-02", "โอทีของพนักงาน (ทีมงาน) ถึงผู้บริหาร", (await route("ot", STAFF)) === "ceo");
    ok("APV-ROU-03", "โอทีของ PM ถึง GM", (await route("ot", PM)) === "gm");
    ok("APV-ROU-04", "ใบลาของบัญชี ถึงผู้บริหาร", (await route("leave", ACC)) === "ceo");
    ok("APV-ROU-05", "ใบลาของ GM ถึงผู้บริหาร", (await route("leave", GM)) === "ceo");
    ok("APV-ROU-06", "ใบเบิกของ GM ถึงผู้บริหาร", (await route("expense", GM)) === "ceo");
    ok("APV-ROU-07", "ใบเบิกของก่อนการขาย ถึง GM", (await route("expense", PS)) === "gm");

    const iso = (t) =>
      `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
    /* วันทำงานถัดไป — ใบลาต้องมีวันทำงานอย่างน้อยหนึ่งวัน (ด่าน no_workday) */
    const d = (n) => {
      const t = new Date(Date.now() + n * 86400000);
      while (t.getDay() === 0 || t.getDay() === 6) t.setDate(t.getDate() + 1);
      return iso(t);
    };
    /* วันทำงานก่อนหน้า — ใช้กับใบที่ต้องตกอยู่ในรอบที่ปิดแล้ว */
    const back = (from) => {
      const t = new Date(`${from}T00:00:00`);
      while (t.getDay() === 0 || t.getDay() === 6) t.setDate(t.getDate() - 1);
      return iso(t);
    };
    const mkLeave = async (k, from, to, days = 1, type = "ลากิจ", route = "staff") => {
      const r = await keep(
        uid(k),
        `insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, filed_by)
         values ('${eid(k)}', '${type}', date '${from}', date '${to}', ${days}, 'ทดสอบ เหตุผลของผู้ยื่น', 'pending', '${route}', '${eid(k)}')
         returning id, no, approver_role`,
      );
      if (r.err) throw new Error(`ยื่นใบลาไม่สำเร็จ: ${r.err.message}`);
      return r.rows[0];
    };
    const lv1 = await mkLeave(STAFF, d(7), d(7));
    ok("APV-ROU-01", "ใบที่ยื่นเข้ามาถูกประทับสายอนุมัติเอง", lv1.approver_role === "gm",
      `ส่ง staff → ได้ ${lv1.approver_role}`);
    ok("APV-ROU-01", "ได้เลขที่ขึ้นต้น LV-", /^LV-\d{4}-\d{4}$/.test(lv1.no ?? ""), lv1.no);

    /* ── APV-GM-02 / APV-CEO-04: ไม่อนุมัติต้องระบุเหตุผล ── */
    const dec = (u, kind, id, okk, note = "", hours = "null") =>
      asUid(u, `select public.decide_request('${kind}', '${id}', ${okk}, '${note}', ${hours}) as r`);
    const r1 = await dec(uid(GM), "leave", lv1.id, false);
    ok("APV-GM-02", "ไม่อนุมัติโดยไม่ใส่เหตุผล ถูกปฏิเสธ", r1.rows?.[0]?.r?.reason === "need_reason",
      JSON.stringify(r1.rows?.[0]?.r ?? r1.err?.message));

    /* ── APV-ROU-05/06: ใบของตัวเองอนุมัติเองไม่ได้ ── */
    const lvGm = await mkLeave(GM, d(8), d(8));
    const r2 = await dec(uid(GM), "leave", lvGm.id, true);
    ok("APV-ROU-05", "อนุมัติใบของตัวเองไม่ได้", r2.rows?.[0]?.r?.reason === "own_request",
      JSON.stringify(r2.rows?.[0]?.r ?? r2.err?.message));

    /* ── ใบที่ไม่ได้ถึงบทบาทตัวเอง ตัดสินไม่ได้ (APV-NAV-04 รายการของฝ่ายบุคคลว่าง) ── */
    const r3 = await dec(uid(HR), "leave", lv1.id, true);
    ok("APV-NAV-04", "บทบาทที่ใบไม่ได้ถึง ตัดสินไม่ได้", r3.rows?.[0]?.r?.reason === "not_approver",
      JSON.stringify(r3.rows?.[0]?.r ?? r3.err?.message));

    /* ── APV-GM-03: อนุมัติแล้วสถานะเปลี่ยนทันที ── */
    const r4 = await keep(uid(GM), `select public.decide_request('leave', '${lv1.id}', true, '', null) as r`);
    ok("APV-GM-03", "GM อนุมัติใบลาสำเร็จ", r4.rows?.[0]?.r?.ok === true,
      JSON.stringify(r4.rows?.[0]?.r ?? r4.err?.message));
    const st1 = (await tx.unsafe(
      `select status, decided_by_name from public.leave_requests where id = '${lv1.id}'`))[0];
    ok("APV-GM-03", "สถานะเป็นอนุมัติแล้ว พร้อมชื่อผู้ตัดสิน",
      st1?.status === "approved" && /จีเอ็ม/.test(st1?.decided_by_name ?? ""),
      `${st1?.status} · ${st1?.decided_by_name}`);

    /* ── ตัดสินใบที่ตัดสินไปแล้วซ้ำ ไม่ได้ (APV-UND-07 แท็บค้าง) ── */
    const r5 = await dec(uid(GM), "leave", lv1.id, true);
    ok("APV-UND-07", "ตัดสินใบที่ไม่ได้รออนุมัติแล้ว ถูกปฏิเสธ", r5.rows?.[0]?.r?.reason === "not_pending",
      JSON.stringify(r5.rows?.[0]?.r ?? r5.err?.message));

    /* ── APV-UND-01: ย้อนการอนุมัติต้องมีเหตุผล และใบกลับไปรออนุมัติ ── */
    const u1 = await asUid(uid(GM), `select public.undo_decision('leave', '${lv1.id}', '') as r`);
    ok("APV-UND-01", "ย้อนการอนุมัติโดยไม่ใส่เหตุผล ถูกปฏิเสธ",
      u1.rows?.[0]?.r?.ok === false, JSON.stringify(u1.rows?.[0]?.r ?? u1.err?.message));
    const u2 = await keep(uid(GM), `select public.undo_decision('leave', '${lv1.id}', 'ทดสอบ ย้อนการอนุมัติ') as r`);
    const st2 = (await tx.unsafe(
      `select status, decided_by, undone_why from public.leave_requests where id = '${lv1.id}'`))[0];
    ok("APV-UND-01", "ย้อนแล้วใบกลับไปรออนุมัติ",
      u2.rows?.[0]?.r?.ok === true && st2?.status === "pending" && st2?.decided_by === null,
      `${st2?.status} · ${JSON.stringify(u2.rows?.[0]?.r ?? u2.err?.message)}`);
    ok("APV-UND-02", "เหตุผลที่ย้อนถูกเก็บไว้ให้ผู้ยื่นเห็น", /ย้อนการอนุมัติ/.test(st2?.undone_why ?? ""),
      st2?.undone_why);
    /* ย้อนซ้ำจากแท็บที่ไม่ได้รีเฟรช — ระบบไม่ยอม (APV-P12 บอกแค่ว่าข้อความไม่บอกเหตุ) */
    const u3 = await asUid(uid(GM), `select public.undo_decision('leave', '${lv1.id}', 'ทดสอบ ย้อนซ้ำ') as r`);
    ok("APV-UND-07", "ย้อนซ้ำใบเดิม ถูกปฏิเสธ", u3.rows?.[0]?.r?.ok === false,
      JSON.stringify(u3.rows?.[0]?.r ?? u3.err?.message));

    /* ── APV-GM-04: อนุมัติโอทีน้อยกว่าที่ขอได้ แต่เกินที่ขอหรือ 0 ไม่ได้ ── */
    const otDate = d(9);
    const otIns = await keep(
      uid(PM),
      `insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, approver_role, filed_by)
       values ('${eid(PM)}', date '${otDate}', ${19 * 60}, ${21 * 60 + 30},
               public.ot_net_hours('pm', ${19 * 60}, ${21 * 60 + 30}), 'ทดสอบ ติดตั้งระบบหน้างาน', 'gm', '${eid(PM)}')
       returning id, no, hours, approver_role`,
    );
    const ot1 = otIns.rows?.[0];
    ok("APV-ROU-03", "โอทีของ PM ขอ 2.50 ชม. และถึง GM",
      Number(ot1?.hours) === 2.5 && ot1?.approver_role === "gm", `${ot1?.hours} · ${ot1?.approver_role}`);
    const h1 = await dec(uid(GM), "ot", ot1.id, true, "", "3");
    ok("APV-GM-04", "อนุมัติโอทีเกินที่ขอ ถูกปฏิเสธ", h1.rows?.[0]?.r?.reason === "bad_hours",
      JSON.stringify(h1.rows?.[0]?.r ?? h1.err?.message));
    const h2 = await dec(uid(GM), "ot", ot1.id, true, "", "0");
    ok("APV-GM-04", "อนุมัติโอที 0 ชั่วโมง ถูกปฏิเสธ", h2.rows?.[0]?.r?.reason === "bad_hours",
      JSON.stringify(h2.rows?.[0]?.r ?? h2.err?.message));
    const h3 = await keep(uid(GM), `select public.decide_request('ot', '${ot1.id}', true, 'ปรับเป็น 1.50 ชม. จากที่ขอ 2.50 ชม.', 1.5) as r`);
    const otSt = (await tx.unsafe(
      `select status, hours, approved_hours from public.ot_requests where id = '${ot1.id}'`))[0];
    ok("APV-GM-04", "อนุมัติ 1.50 จากที่ขอ 2.50 เก็บทั้งสองค่า",
      h3.rows?.[0]?.r?.ok === true && Number(otSt?.hours) === 2.5 && Number(otSt?.approved_hours) === 1.5,
      `ขอ ${otSt?.hours} · อนุมัติ ${otSt?.approved_hours}`);
    /* APV-UND-05: ย้อนแล้วชั่วโมงที่อนุมัติถูกล้าง */
    await keep(uid(GM), `select public.undo_decision('ot', '${ot1.id}', 'ทดสอบ ย้อนโอทีเพื่อแก้ชั่วโมง') as r`);
    const otSt2 = (await tx.unsafe(
      `select status, approved_hours from public.ot_requests where id = '${ot1.id}'`))[0];
    ok("APV-UND-05", "ย้อนโอทีแล้วชั่วโมงที่อนุมัติถูกล้าง",
      otSt2?.status === "pending" && otSt2?.approved_hours === null,
      `${otSt2?.status} · ${otSt2?.approved_hours}`);

    /* ── APV-CEO-01: ผู้บริหาร (ไม่มีทะเบียนพนักงาน) ตัดสินใบที่ถึงตัวเองได้ ── */
    const otStaff = await keep(
      uid(STAFF),
      `insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, approver_role, filed_by)
       values ('${eid(STAFF)}', date '${d(10)}', ${19 * 60}, ${21 * 60},
               public.ot_net_hours('staff', ${19 * 60}, ${21 * 60}), 'ทดสอบ เตรียมงานนำเสนอ', 'staff', '${eid(STAFF)}')
       returning id, approver_role, hours`,
    );
    const ot2 = otStaff.rows?.[0];
    ok("APV-ROU-02", "โอทีของพนักงานถูกประทับถึงผู้บริหาร", ot2?.approver_role === "ceo", String(ot2?.approver_role));
    const c1 = await keep(uid(CEO), `select public.decide_request('ot', '${ot2.id}', true, '', null) as r`);
    const ot2St = (await tx.unsafe(
      `select status, approved_hours from public.ot_requests where id = '${ot2.id}'`))[0];
    ok("APV-CEO-01", "ผู้บริหารอนุมัติเต็มตามที่ขอ",
      c1.rows?.[0]?.r?.ok === true && Number(ot2St?.approved_hours) === Number(ot2?.hours),
      `${ot2St?.status} · ${ot2St?.approved_hours}`);
    /* GM ไปอนุมัติใบที่ถึงผู้บริหารไม่ได้ */
    await keep(uid(CEO), `select public.undo_decision('ot', '${ot2.id}', 'ทดสอบ คืนค่า') as r`);
    const x1 = await dec(uid(GM), "ot", ot2.id, true);
    ok("APV-ROU-09", "GM ตัดสินใบที่ถึงผู้บริหารไม่ได้", x1.rows?.[0]?.r?.reason === "not_approver",
      JSON.stringify(x1.rows?.[0]?.r ?? x1.err?.message));

    /* ── APV-RES-02: ใบลาเกินสิทธิ์ อนุมัติได้ (ส่วนเกินไปนับขาดงานในรอบเงินเดือน) ── */
    const lvBig = await mkLeave(STAFF, d(20), d(40), 15, "ลากิจ");
    const big = await keep(uid(GM), `select public.decide_request('leave', '${lvBig.id}', true, '', null) as r`);
    ok("APV-RES-02", "อนุมัติใบลาเกินสิทธิ์ได้ (ไม่มีด่านกั้น)", big.rows?.[0]?.r?.ok === true,
      JSON.stringify(big.rows?.[0]?.r ?? big.err?.message));

    /* ── APV-FOR-04/05: ฝ่ายบุคคลยื่นแทน แล้วตัดสินใบที่ตัวเองยื่นไม่ได้ ── */
    /* ยื่นแทนคนที่ "มีบัญชี" ไม่ได้ — ทุกคนที่ล็อกอินได้ต้องยื่นเอง (APV-FOR-01) */
    const forBad = await asUid(
      uid(HR),
      `insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, filed_by)
       values ('${eid(PM)}', 'ลากิจ', date '${d(11)}', date '${d(11)}', 1, 'ทดสอบ ยื่นแทนคนมีบัญชี', 'pending', 'gm', '${eid(HR)}')`,
    );
    ok("APV-FOR-01", "ยื่นแทนคนที่มีบัญชีเข้าระบบไม่ได้",
      /row-level security|policy/.test(forBad.err?.message ?? ""), forBad.err?.message ?? "ผ่านเข้าไปได้");

    /* คนที่ไม่มีบัญชีเข้าระบบ ฝ่ายบุคคลยื่นแทนได้ และใบไปตามตำแหน่งของเจ้าของใบ */
    const NOACC = 8;
    await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
      values ('${eid(NOACC)}', 'ZW8', 'ทดสอบ', 'ยื่นแทน', 'pm', 'graphic', 'intern', 'active', date '2026-01-01', true)`);
    const forIns = await keep(
      uid(HR),
      `insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, filed_by)
       values ('${eid(NOACC)}', 'ลากิจ', date '${d(11)}', date '${d(11)}', 1, 'ทดสอบ ยื่นแทน', 'pending', 'staff', '${eid(HR)}')
       returning id, approver_role`,
    );
    const lvFor = forIns.rows?.[0];
    ok("APV-FOR-04", "ใบที่ยื่นแทนถึงผู้อนุมัติตามตำแหน่งเจ้าของใบ", lvFor?.approver_role === "gm",
      String(lvFor?.approver_role ?? forIns.err?.message));
    const f1 = lvFor ? await dec(uid(HR), "leave", lvFor.id, true) : { rows: [{ r: { reason: "-" } }] };
    ok("APV-FOR-04", "คนที่ยื่นแทน ตัดสินใบนั้นเองไม่ได้",
      ["own_filing", "not_approver"].includes(f1.rows?.[0]?.r?.reason),
      JSON.stringify(f1.rows?.[0]?.r ?? f1.err?.message));

    /* ── APV-GM-08 / ME-P01: ใบที่วันอยู่ในรอบที่ปิดแล้ว ── */
    const lock = (await tx.unsafe(`select public.payroll_lock_for('${eid(PS)}') as d`))[0]?.d;
    if (!lock) {
      ok("APV-GM-08", "มีรอบเงินเดือนที่ปิดแล้วให้ทดสอบ", false, "ยังไม่มีรอบที่ปิด");
    } else {
      const day = back(iso(new Date(lock)));
      /* ยื่นใบที่ลงวันในรอบที่ปิดแล้วไม่ได้ตั้งแต่ต้นทาง — คู่มือ APV-GM-08 ยังบอกว่ายื่นได้ */
      const pre = await asUid(
        uid(PS),
        `insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, filed_by)
         values ('${eid(PS)}', 'ลาป่วย', date '${day}', date '${day}', 1, 'ทดสอบ รอบที่ปิดแล้ว', 'pending', 'gm', '${eid(PS)}')`,
      );
      ok("ME-P01", "ยื่นใบลาย้อนเข้ารอบที่ปิดแล้วไม่ได้ (ด่านต้นทาง)",
        /period_closed/.test(pre.err?.message ?? ""), pre.err?.message ?? "ยื่นเข้าไปได้");
      /* ใบเก่าที่ค้างอยู่ก่อนมีด่าน ยังต้องตัดสินได้ — ปิดด่านชั่วคราวเพื่อจำลองใบแบบนั้น */
      await tx.unsafe(`alter table public.leave_requests disable trigger leave_guard`);
      /* ด่านที่ปิดไว้คือตัวประทับสายอนุมัติด้วย จึงต้องใส่สายอนุมัติมาเองให้ตรงกับ route_of */
      const lvOld = await mkLeave(PS, day, day, 1, "ลาป่วย", "gm");
      await tx.unsafe(`alter table public.leave_requests enable trigger leave_guard`);
      const o1 = await dec(uid(GM), "leave", lvOld.id, true, "");
      ok("APV-GM-08", "อนุมัติใบในรอบที่ปิดแล้ว ถูกปฏิเสธ", o1.rows?.[0]?.r?.reason === "period_closed",
        JSON.stringify(o1.rows?.[0]?.r ?? o1.err?.message));
      const o2 = await dec(uid(GM), "leave", lvOld.id, false, "ทดสอบ ตีกลับใบในรอบที่ปิด");
      ok("ME-P01", "ตีกลับใบในรอบที่ปิดแล้ว (รอบที่ 342 แก้ให้ทำได้)",
        o2.rows?.[0]?.r?.ok === true, JSON.stringify(o2.rows?.[0]?.r ?? o2.err?.message));
    }

    throw new Error("rollback");
  });
} catch (e) {
  if (!/rollback/.test(e.message)) { console.error(e); bad += 1; }
}
await sql.end();
console.log(bad ? `\nไม่ผ่าน ${bad} ข้อ` : "\nผ่านทุกข้อ");
process.exit(bad ? 1 : 0);
