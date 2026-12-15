#!/usr/bin/env node
/*
 * "ของฉัน" ตามคู่มือทดสอบ ส่วนที่ 3 (การลา · โอที · เบิกค่าใช้จ่าย · สลิป) รอบที่ 343
 *
 *   node --env-file=.env.local tools/qa/r343/me-guide-e2e.mjs
 *
 * คู่มือส่วนที่ 3 เขียนให้คนเดินทดสอบบนหน้าจอจริง (ต้องมีรหัสผ่านของบัญชีตัวอย่าง)
 * ชุดนี้ไล่เฉพาะข้อที่เป็น "กติกา" ซึ่งยิงที่สูตรในซอร์สและที่ฐานข้อมูลได้
 * อ้างรหัสข้อของคู่มือกำกับไว้ทุกบรรทัด
 *
 * ส่วนฐานข้อมูลอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { loadTs } from "../../ci/load-ts.mjs";

let bad = 0;
const ok = (id, name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${id.padEnd(11)} ${name.padEnd(54)}${got ? " " + got : ""}`);
};

/* ── สูตรในซอร์ส ─────────────────────────────────────────────────── */
const load = loadTs();
const ex = await load("src/lib/expense-data.ts");
const ot = await load("src/lib/ot-data.ts");

/* ME-EX-07 / ME-EX-09: รถยนต์ 5 บาท/กม. · มอเตอร์ไซค์ 2.5 บาท/กม. */
ok("ME-EX-07", "อัตราค่าน้ำมันรถยนต์ 5 บาท/กม.", ex.fuelRate("car") === 5, String(ex.fuelRate("car")));
ok("ME-EX-09", "อัตราค่าน้ำมันมอเตอร์ไซค์ 2.5 บาท/กม.", ex.fuelRate("bike") === 2.5, String(ex.fuelRate("bike")));
{
  const row = { date: "2026-12-01", place: "ก-ข", work: "งาน", km: 12.5, note: "" };
  const car = ex.fuelAmount(row, "car");
  const bike = ex.fuelAmount({ ...row, km: 18 }, "bike");
  ok("ME-EX-07", "12.5 กม. รถยนต์ = 62.50", car === 62.5, String(car));
  ok("ME-EX-09", "18 กม. มอเตอร์ไซค์ = 45.00", bike === 45, String(bike));
}

/* ME-EX-03: เพดานกันพิมพ์ผิด — ระยะทาง 500 กม./ครั้ง · เงิน 50,000 บาท/รายการ */
ok("ME-EX-03", "501 กม. เกินเพดาน", ex.fuelKmOver({ km: 501 }) === true);
ok("ME-EX-03", "500 กม. ไม่เกินเพดาน", ex.fuelKmOver({ km: 500 }) === false);
ok("ME-EX-03", "50,001 บาท/รายการ เกินเพดาน", ex.otherAmountOver({ amount: 50001 }) === true);
ok("ME-EX-03", "50,000 บาท/รายการ ไม่เกินเพดาน", ex.otherAmountOver({ amount: 50000 }) === false);
ok("ME-EX-03", "ข้อความเพดานระยะทางบอก 500 กม.", /500/.test(ex.kmOverWhy()), ex.kmOverWhy());

/* ME-EX-11: ค่ารับรองลูกค้าทำให้ทั้งใบส่งถึงผู้บริหาร · ME-EX-09: ค่าเดินทางยังอยู่สาย GM */
ok("ME-EX-11", "ค่ารับรองลูกค้า → ส่งถึงผู้บริหาร", ex.claimNeedsCeo([{ kind: "ค่ารับรองลูกค้า" }]) === true);
ok("ME-EX-09", "ค่าเดินทางอย่างเดียว → ไม่ถึงผู้บริหาร", ex.claimNeedsCeo([{ kind: "ค่าเดินทาง" }]) === false);

/* ME-EX-04 / ME-EX-14: รายการค่าใช้จ่ายอื่นต้องครบ และวันที่ต้องอยู่ในเดือนของใบ */
{
  const M = "2026-12";
  const miss = (r) => ex.otherRowProblem(r, M);
  ok("ME-EX-04", "ยังไม่ได้เลือกประเภท", /ประเภท/.test(miss({ kind: "", date: "", amount: 0, note: "" })));
  ok("ME-EX-04", "ยังไม่ได้เลือกวันที่", /วันที่/.test(miss({ kind: "ค่าเดินทาง", date: "", amount: 0, note: "" })));
  ok("ME-EX-04", "ยังไม่ได้กรอกจำนวนเงิน", /จำนวนเงิน/.test(miss({ kind: "ค่าเดินทาง", date: "2026-12-01", amount: 0, note: "" })));
  ok("ME-EX-04", "ยังไม่ได้กรอกรายละเอียด", /รายละเอียด/.test(miss({ kind: "ค่าเดินทาง", date: "2026-12-01", amount: 250, note: "" })));
  ok("ME-EX-14", "วันที่นอกเดือนของใบถูกปฏิเสธ", /เดือน/.test(miss({ kind: "ค่าเดินทาง", date: "2026-11-30", amount: 85, note: "ทดสอบ" })));
  ok("ME-EX-04", "กรอกครบแล้วไม่มีปัญหา", miss({ kind: "ค่าเดินทาง", date: "2026-12-01", amount: 250, note: "ทดสอบ" }) === "");
}

/* ME-EX-02: แถวค่าน้ำมันต้องครบ วัน-สถานที่ต้นทางปลายทาง-งาน-ระยะทาง */
{
  const M = "2026-12";
  const p = (r) => ex.fuelRowProblem({ date: "", place: "", work: "", km: 0, note: "", ...r }, M);
  ok("ME-EX-02", "ค่าน้ำมัน: ยังไม่ได้เลือกวันที่", /วันที่/.test(p({ km: 12 })));
  ok("ME-EX-02", "เส้นทางต้องบอกต้นทางและปลายทาง", /ต้นทาง|ปลายทาง|→/.test(p({ km: 12, date: "2026-12-01", place: "ออฟฟิศ" })), p({ km: 12, date: "2026-12-01", place: "ออฟฟิศ" }));
  ok("ME-EX-02", "ยังไม่ได้กรอกงานที่ไปปฏิบัติ", /งาน/.test(p({ km: 12, date: "2026-12-01", place: "ออฟฟิศ - ลูกค้า ก" })));
}

/* ME-OT-xx: ชั่วโมงโอทีหักช่วงพัก (กติกาเดียวกับ ot_net_hours ในฐานข้อมูล) */
{
  const h19to22 = ot.otHours(19 * 60, 22 * 60);
  const h18to22 = ot.otHours(18 * 60, 22 * 60);
  ok("ME-OT-01", "19:00–22:00 = 3.00 ชั่วโมง", h19to22 === 3, String(h19to22));
  ok("ME-OT-09", "18:00–22:00 หักพักเย็น = 3.00 ชั่วโมง", h18to22 === 3, String(h18to22));
  const hol = ot.otHours(9 * 60, 18 * 60);
  ok("ME-OT-10", "วันหยุด 09:00–18:00 หักพักกลางวัน = 8.00", hol === 8, String(hol));
  const over = ot.otHours(22 * 60, 2 * 60);
  ok("ME-OT-14", "ข้ามเที่ยงคืน 22:00–02:00 = 4.00", over === 4, String(over));
}
load.cleanup();

/* ── กติกาที่ฐานข้อมูล ───────────────────────────────────────────── */
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const uid = (k) => `00000000-0000-4000-8000-${String(943100000000 + k)}`;
const eid = (k) => `00000000-0000-4000-9000-${String(943100000000 + k)}`;

try {
  await sql.begin(async (tx) => {
    const mk = async (k, role, pos, name) => {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(k)}', 'authenticated', 'authenticated',
                'zz-me-${k}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(k)}', 'ZM${k}', 'ทดสอบ', '${name}', '${pos}', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(k)}', '${eid(k)}', 'zz-me-${k}', array['${role}'], 'active', 'ทดสอบ ${name}')`);
    };
    await mk(1, "sales", "sales", "ขาย");
    await mk(2, "acc", "acc", "บัญชี");
    ok("เตรียม", "ตั้งพนักงานทดสอบ 2 คน", true);

    const asUid = async (u, stmt, params = []) => {
      let out, err = null;
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(
            `select set_config('request.jwt.claims', '{"sub":"${u}","role":"authenticated"}', true)`,
          );
          out = await sp.unsafe(stmt, params);
          await sp.unsafe(`reset role`);
        });
      } catch (e) {
        err = e;
        out = undefined;
      }
      return { rows: out, err };
    };
    /* ยิงแล้วให้ผลคงอยู่ในธุรกรรม (ไม่ถอย savepoint) */
    const asUidKeep = async (u, stmt, params = []) => {
      await tx.unsafe(`set local role authenticated`);
      await tx.unsafe(`select set_config('request.jwt.claims', '{"sub":"${u}","role":"authenticated"}', true)`);
      let rows, err = null;
      try { rows = await tx.unsafe(stmt, params); } catch (e) { err = e; }
      await tx.unsafe(`reset role`);
      await tx.unsafe(`select set_config('request.jwt.claims', '', true)`);
      return { rows, err };
    };

    const month = new Date().toISOString().slice(0, 7);

    /* ME-EX-07: ยื่นใบเบิกค่าน้ำมันรถยนต์ 12.5 + 30 กม. ได้เลขที่ EX- */
    const fuel = JSON.stringify([
      { date: `${month}-01`, place: "ออฟฟิศ - ทดสอบ ลูกค้า ก", work: "ทดสอบ นำเสนองาน", km: 12.5, note: "" },
      { date: `${month}-02`, place: "ทดสอบ ลูกค้า ก - ออฟฟิศ", work: "ทดสอบ กลับออฟฟิศ", km: 30, note: "" },
    ]);
    const q = (j) => `'${j.replace(/'/g, "''")}'::jsonb`;
    const f1 = await asUidKeep(
      uid(1),
      `select public.file_claim('${month}', 'ทดสอบ 1กก 1234', ${q(fuel)}, '[]'::jsonb, '[]'::jsonb) as r`,
    );
    const r1 = f1.rows?.[0]?.r;
    ok("ME-EX-07", "ยื่นใบเบิกค่าน้ำมันสำเร็จ", r1?.ok === true, JSON.stringify(r1 ?? f1.err?.message));
    const claim = (await tx.unsafe(
      `select no, status, approver_role from public.expense_claims where employee_id = '${eid(1)}' and month = '${month}'`,
    ))[0];
    ok("ME-EX-07", "ได้เลขที่ขึ้นต้น EX- และสถานะรออนุมัติ",
      /^EX-\d{4}-\d{4}$/.test(claim?.no ?? "") && claim?.status === "pending",
      `${claim?.no} ${claim?.status}`);
    ok("ME-EX-07", "ฝ่ายขายยื่นถึง GM", claim?.approver_role === "gm", String(claim?.approver_role));
    const sum = (await tx.unsafe(
      `select coalesce(sum(km),0) as km from public.expense_fuel_rows where claim_id =
         (select id from public.expense_claims where employee_id = '${eid(1)}' and month = '${month}')`,
    ))[0];
    ok("ME-EX-07", "เก็บระยะทางครบ 42.5 กม.", Number(sum?.km) === 42.5, String(sum?.km));

    /* ME-EX-15: เดือนหนึ่งยื่นได้ใบเดียว — ยื่นซ้ำต้องถูกปฏิเสธ */
    const f2 = await asUid(
      uid(1),
      `select public.file_claim('${month}', 'ทดสอบ 1กก 1234', ${q(fuel)}, '[]'::jsonb, '[]'::jsonb) as r`,
    );
    ok("ME-EX-15", "ใบของเดือนนี้ยื่นไปแล้ว ยื่นซ้ำไม่ได้",
      f2.rows?.[0]?.r?.ok === false && f2.rows?.[0]?.r?.reason === "locked",
      JSON.stringify(f2.rows?.[0]?.r ?? f2.err?.message));

    /* ME-EX-08: "ขอแก้ไข" ดึงกลับเป็นร่าง แล้วยื่นใหม่ได้เลขที่เดิม */
    const w = await asUidKeep(uid(1), `select public.withdraw_claim('${month}') as r`);
    ok("ME-EX-08", "ขอแก้ไขแล้วกลับเป็นร่าง", w.rows?.[0]?.r?.ok === true, JSON.stringify(w.rows?.[0]?.r ?? w.err?.message));
    const f3 = await asUidKeep(
      uid(1),
      `select public.file_claim('${month}', 'ทดสอบ 1กก 1234', ${q(fuel)}, '[]'::jsonb, '[]'::jsonb) as r`,
    );
    const again = (await tx.unsafe(
      `select no from public.expense_claims where employee_id = '${eid(1)}' and month = '${month}'`,
    ))[0];
    ok("ME-EX-08", "ยื่นใหม่ได้เลขที่เดิม",
      f3.rows?.[0]?.r?.ok === true && again?.no === claim?.no, `${claim?.no} → ${again?.no}`);

    /* ME-EX-11: ใบที่มีค่าใช้จ่ายอื่นนอกสาย GM ต้องส่งถึงผู้บริหาร */
    const other = JSON.stringify([
      { date: `${month}-01`, kind: "ค่ารับรองลูกค้า", amount: 350.75, note: "ทดสอบ ค่ารับรองลูกค้า ก" },
    ]);
    const f4 = await asUidKeep(
      uid(2),
      `select public.file_claim('${month}', '', '[]'::jsonb, ${q(other)}, '[]'::jsonb) as r`,
    );
    const c2 = (await tx.unsafe(
      `select id, no, approver_role from public.expense_claims where employee_id = '${eid(2)}' and month = '${month}'`,
    ))[0];
    ok("ME-EX-11", "ใบค่ารับรองลูกค้ายื่นได้โดยไม่ต้องมีป้ายทะเบียน", f4.rows?.[0]?.r?.ok === true,
      JSON.stringify(f4.rows?.[0]?.r ?? f4.err?.message));
    ok("ME-EX-11", "ทั้งใบส่งถึงผู้บริหาร", c2?.approver_role === "ceo", String(c2?.approver_role));
    ok("ME-EX-11", "claim_route ของใบนี้คิดได้ว่าเป็นผู้บริหาร",
      (await tx.unsafe(`select public.claim_route('${c2?.id ?? null}', 'gm') as r`))[0]?.r === "ceo",
      String((await tx.unsafe(`select public.claim_route('${c2?.id ?? null}', 'gm') as r`))[0]?.r));

    /* ลงไมเกรชันรอบที่ 343 ในธุรกรรมเดียวกัน แล้วดูว่าสายอนุมัติถูกต้องไหม */
    await tx.unsafe(readFileSync("supabase/migrations/20261215110001_round343_claim_kind_route.sql", "utf8"));
    await tx.unsafe(`update public.expense_claims set approver_role = 'gm' where id = '${c2?.id}'`);
    const c3 = (await tx.unsafe(`select approver_role from public.expense_claims where id = '${c2?.id}'`))[0];
    ok("ME-EX-11", "หลังลงไมเกรชันรอบที่ 343 ใบถึงผู้บริหาร", c3?.approver_role === "ceo", String(c3?.approver_role));

    /* ME-EX-14: ฝ่ายบุคคล/คนอื่นต้องไม่เห็นใบของคนอื่นผ่าน RLS */
    const seen = await asUid(uid(2), `select count(*)::int as n from public.expense_claims`);
    const mineOnly = await tx.unsafe(
      `select count(*)::int as n from public.expense_claims where employee_id = '${eid(2)}'`,
    );
    ok("ME-EX-14", "บัญชีเห็นใบเบิกเฉพาะของตัวเอง",
      Number(seen.rows?.[0]?.n) === Number(mineOnly[0]?.n),
      `เห็น ${seen.rows?.[0]?.n} · ของตัวเอง ${mineOnly[0]?.n}`);

    /* ME-EX-14: เดือนผิดรูปแบบ / ล่วงหน้าเกินเดือนถัดไป ถูกปฏิเสธ */
    const fbad = await asUid(uid(2), `select public.file_claim('2026-1', '', ${q(fuel)}, '[]'::jsonb, '[]'::jsonb) as r`);
    ok("ME-EX-14", "เดือนผิดรูปแบบถูกปฏิเสธ", fbad.rows?.[0]?.r?.reason === "bad_month",
      JSON.stringify(fbad.rows?.[0]?.r ?? fbad.err?.message));

    /* ME-OT-xx: ใบโอทีเกินเพดานชั่วโมง และช่วงเวลาซ้อนทับ ถูกปฏิเสธที่ฐานข้อมูล */
    const otDate = `${month}-15`;
    const ins = (u, e, a, b) => asUidKeep(
      u,
      `insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, approver_role, filed_by)
       values ('${e}', date '${otDate}', ${a}, ${b}, public.ot_net_hours('sales', ${a}, ${b}), 'ทดสอบ โอที', 'gm', '${e}') returning no`,
    );
    const o1 = await ins(uid(1), eid(1), 19 * 60, 22 * 60);
    ok("ME-OT-01", "ยื่นโอที 19:00–22:00 สำเร็จ", !o1.err && /^OT-\d{4}-\d{4}$/.test(o1.rows?.[0]?.no ?? ""),
      o1.rows?.[0]?.no ?? o1.err?.message);
    const o2 = await asUid(
      uid(1),
      `insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, approver_role, filed_by)
       values ('${eid(1)}', date '${otDate}', ${20 * 60}, ${23 * 60}, 3, 'ทดสอบ ซ้อน', 'gm', '${eid(1)}')`,
    );
    ok("ME-OT-07", "ช่วงเวลาโอทีซ้อนกับใบเดิมถูกปฏิเสธ", /ot_overlap/.test(o2.err?.message ?? ""),
      o2.err?.message ?? "ผ่านเข้าไปได้");
    const o3 = await asUid(
      uid(2),
      `insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, approver_role, filed_by)
       values ('${eid(2)}', date '${otDate}', ${8 * 60}, ${23 * 60 + 59}, 14, 'ทดสอบ ยาวเกิน', 'exec', '${eid(2)}')`,
    );
    ok("ME-OT-05", "โอทียาวเกินเพดานถูกปฏิเสธ", /ot_too_long/.test(o3.err?.message ?? ""),
      o3.err?.message ?? "ผ่านเข้าไปได้");
    const o4 = await asUid(
      uid(2),
      `insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, approver_role, filed_by)
       values ('${eid(2)}', date '${otDate}', ${20 * 60}, ${20 * 60}, 0, 'ทดสอบ ศูนย์', 'exec', '${eid(2)}')`,
    );
    ok("ME-OT-06", "โอทีเวลาเลิก = เวลาเริ่ม ถูกปฏิเสธ", /bad_hours/.test(o4.err?.message ?? ""),
      o4.err?.message ?? "ผ่านเข้าไปได้");

    /* ME-LV-xx: ใบลาซ้อนวันกับใบที่รออนุมัติถูกปฏิเสธ · ใบที่ยกเลิกแล้วไม่กัน */
    const lv = (u, e, from, to, days, status = "pending") => asUidKeep(
      u,
      `insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, filed_by)
       values ('${e}', 'ลาพักร้อน', date '${from}', date '${to}', ${days}, 'ทดสอบ', '${status}', 'gm', '${e}') returning id`,
    );
    const l1 = await lv(uid(1), eid(1), `${month}-20`, `${month}-21`, 2);
    ok("ME-LV-01", "ยื่นใบลาพักร้อน 2 วันสำเร็จ", !l1.err, l1.err?.message ?? "ok");
    const l2 = await asUid(
      uid(1),
      `insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, filed_by)
       values ('${eid(1)}', 'ลากิจ', date '${month}-21', date '${month}-22', 2, 'ทดสอบ ซ้อน', 'pending', 'gm', '${eid(1)}')`,
    );
    ok("ME-LV-12", "วันลาซ้อนกับใบที่รออนุมัติถูกปฏิเสธ", /leave_overlap/.test(l2.err?.message ?? ""),
      l2.err?.message ?? "ผ่านเข้าไปได้");
    await tx.unsafe(`update public.leave_requests set status = 'cancelled' where employee_id = '${eid(1)}'`);
    const l3 = await asUid(
      uid(1),
      `insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, filed_by)
       values ('${eid(1)}', 'ลากิจ', date '${month}-21', date '${month}-22', 2, 'ทดสอบ หลังยกเลิก', 'pending', 'gm', '${eid(1)}')`,
    );
    ok("ME-LV-13", "ใบที่ยกเลิกแล้วไม่กันวันซ้อน", !l3.err, l3.err?.message ?? "ok");

    /* ME-LV-xx: วันลาก่อนวันเริ่มงาน และล่วงหน้าเกินหนึ่งปี ถูกปฏิเสธ */
    const l4 = await asUid(
      uid(2),
      `insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, filed_by)
       values ('${eid(2)}', 'ลากิจ', date '2025-06-01', date '2025-06-01', 1, 'ทดสอบ', 'pending', 'exec', '${eid(2)}')`,
    );
    ok("ME-LV-20", "วันลาก่อนวันเริ่มงานถูกปฏิเสธ", /before_hire/.test(l4.err?.message ?? ""),
      l4.err?.message ?? "ผ่านเข้าไปได้");
    const l5 = await asUid(
      uid(2),
      `insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, filed_by)
       values ('${eid(2)}', 'ลากิจ', (current_date + 400), (current_date + 400), 1, 'ทดสอบ', 'pending', 'exec', '${eid(2)}')`,
    );
    ok("ME-LV-21", "วันลาล่วงหน้าเกินหนึ่งปีถูกปฏิเสธ", /too_far/.test(l5.err?.message ?? ""),
      l5.err?.message ?? "ผ่านเข้าไปได้");

    /* ME-SLP-01: ยังไม่มีรอบไหนเผยแพร่สลิป และบรรทัดสลิปอ่านได้เฉพาะของตัวเองหลังเผยแพร่ */
    const pub = await asUid(uid(1), `select count(*)::int as n from public.payslips where published`);
    ok("ME-SLP-01", "ยังไม่มีสลิปที่เผยแพร่", Number(pub.rows?.[0]?.n) === 0,
      `${pub.rows?.[0]?.n ?? pub.err?.message}`);
    const line = await asUid(uid(1), `select count(*)::int as n from public.payslip_lines`);
    ok("ME-SLP-01", "บัญชีอ่านบรรทัดสลิปของคนอื่นไม่ได้", Number(line.rows?.[0]?.n) === 0,
      `${line.rows?.[0]?.n ?? line.err?.message}`);

    throw new Error("rollback");
  });
} catch (e) {
  if (!/rollback/.test(e.message)) {
    console.error(e);
    bad += 1;
  }
}
await sql.end();
console.log(bad ? `\nไม่ผ่าน ${bad} ข้อ` : "\nผ่านทุกข้อ");
process.exit(bad ? 1 : 0);
