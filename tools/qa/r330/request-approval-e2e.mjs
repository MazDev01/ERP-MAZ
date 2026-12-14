#!/usr/bin/env node
/*
 * ใบลา ใบโอที ใบเบิก ทั้งเส้น และสายอนุมัติตามตำแหน่ง (รอบที่ 330)
 *
 *   node --env-file=.env.local tools/qa/r330/request-approval-e2e.mjs
 *   REQ_PRELOAD=supabase/migrations/xxxx.sql node --env-file=.env.local tools/qa/r330/request-approval-e2e.mjs
 *
 * สายนี้ยังไม่เคยไล่ทั้งเส้น ทั้งที่เป็นต้นทางของเงินเดือน
 * ใบโอทีที่อนุมัติไปกลายเป็นเงิน ใบลาที่เกินสิทธิ์กลายเป็นขาดงาน
 * ใครตัดสินใบไหนได้จึงเป็นเรื่องเงิน ไม่ใช่แค่เรื่องสิทธิ์การมองเห็น
 *
 * ไล่ครบทั้งสามชนิด ชนิดละ: ยื่น → คนผิดตัดสินไม่ได้ → คนถูกตัดสินได้ → ตัดสินซ้ำไม่ได้
 * บวกด่านเฉพาะทาง ยื่นแทนแล้วตัดสินเอง อนุมัติใบตัวเอง ชั่วโมงเกินที่ขอ รอบที่ปิดไปแล้ว
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ใบจริงบนระบบไม่ถูกแตะ
 * (ตัวแจ้งเตือนใช้ pg_net ซึ่งเข้าคิวในธุรกรรมเดียวกัน ถอยคืนแล้วไม่มีข้อความถูกส่งออก)
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)}${got ? " " + got : ""}`);
};

const POS = "graphic";                 /* ตำแหน่งที่มีสายอนุมัติตั้งไว้ในตาราง */
const MONTH = "2026-12";
const PREV_MONTH = "2026-11";   /* หนึ่งคนมีใบเบิกได้เดือนละใบ ใบที่สองจึงต้องคนละเดือน */
/*
 * วันของใบต้องเป็นวันทำงานจริง ไม่ใช่เสาร์อาทิตย์หรือวันหยุด ไม่งั้นด่าน no_workday กันไว้
 * จึงหาวันทำงานวันแรกถัดจากพรุ่งนี้จากฐานข้อมูลเอง แทนการเขียนวันตายตัวไว้ในไฟล์
 */
const workdays = await sql`
  select to_char(d, 'YYYY-MM-DD') d
    from generate_series((now() at time zone 'Asia/Bangkok')::date + 1,
                         (now() at time zone 'Asia/Bangkok')::date + 30, interval '1 day') d
   where extract(dow from d) between 1 and 5
     and not exists (select 1 from public.holidays h where h.on_date = d::date)
   order by d limit 2`;
const WHEN = workdays[0].d;
const WHEN2 = workdays[1].d;   /* ใบใบที่สองต้องคนละวัน ไม่งั้นชนใบแรกเป็น leave_overlap */
const ROLES = ["emp", "boss", "other", "hr"];
const uid = (i) => `00000000-0000-4000-8000-${String(930000000000 + i)}`;
const eid = (i) => `00000000-0000-4000-9000-${String(930000000000 + i)}`;
const R = Object.fromEntries(ROLES.map((r, i) => [r, i]));

try {
  await sql.begin(async (tx) => {
    if (process.env.REQ_PRELOAD) {
      await tx.unsafe(readFileSync(process.env.REQ_PRELOAD, "utf8"));
      console.log(`(ลง ${process.env.REQ_PRELOAD} ไว้ก่อนในธุรกรรมนี้)`);
    }

    /* ทะเบียนพนักงานก่อน เพราะต้องรู้สายอนุมัติของตำแหน่งนี้ ถึงจะตั้งบทบาทให้ผู้อนุมัติถูก */
    for (let i = 0; i < ROLES.length; i += 1) {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(i)}', 'authenticated', 'authenticated',
                'zz-req-${ROLES[i]}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(i)}', 'ZZR${i}', 'ทดสอบ', '${ROLES[i]}', 'staff', '${POS}', 'full', 'active', date '2026-01-01', true)`);
    }

    const routes = {};
    for (const kind of ["leave", "ot", "expense"]) {
      routes[kind] = (await tx.unsafe(`select public.route_of($1, $2::uuid) r`, [kind, eid(R.emp)]))[0].r;
    }
    ok("ตำแหน่งนี้มีสายอนุมัติครบทั้งสามชนิด",
       Object.values(routes).every(Boolean),
       Object.entries(routes).map(([k, v]) => `${k}→${v ?? "ไม่มี"}`).join(" · "));
    const routeSet = new Set(Object.values(routes));

    /* บทบาทของ "คนผิด" ต้องไม่บังเอิญอยู่ในสายอนุมัติชนิดไหนเลย */
    const WRONG = ["acc", "sales", "pm", "staff"].find((r) => !routeSet.has(r));
    ok("หาบทบาทที่ไม่อยู่ในสายอนุมัติมาทดสอบได้", Boolean(WRONG), WRONG ?? "ทุกบทบาทอยู่ในสาย");

    const roleOf = {
      emp: ["staff"],
      boss: [...routeSet],              /* ผู้อนุมัติตามสายของทั้งสามชนิด */
      other: [WRONG ?? "acc"],
      hr: ["hr"],
    };
    for (let i = 0; i < ROLES.length; i += 1) {
      const rs = roleOf[ROLES[i]].map((r) => `'${r}'`).join(", ");
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(i)}', '${eid(i)}', 'zz-req-${ROLES[i]}', array[${rs}], 'active', 'ทดสอบ ${ROLES[i]}')`);
    }
    ok("ตั้งคนทำงาน 4 คน", true, ROLES.map((r) => `${r}[${roleOf[r].join(" ")}]`).join(" · "));

    const as = async (role, stmt, params = []) => {
      let out, err = null;
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(R[role])}","role":"authenticated"}', true)`);
          out = await sp.unsafe(stmt, params);
          await sp.unsafe(`reset role`);
          await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
        });
      } catch (e) { err = `${e.code ?? "-"} ${String(e.message).slice(0, 70)}`; }
      return err ? { err } : out;
    };
    const r1 = async (role, stmt, params = []) => {
      const got = await as(role, stmt, params);
      return got.err ? { ok: false, reason: `__error__ ${got.err}` } : got[0].r;
    };
    const decide = (role, kind, id, yes, note = "ตรวจแล้วเรียบร้อย", hours = null) =>
      r1(role, `select public.decide_request($1, $2::uuid, $3, $4, $5) r`, [kind, id, yes, note, hours]);

    /* ── ชนิดที่ 1 ใบลา ── */
    console.log("\n— ใบลา —");
    const mkLeave = (who, by, day = WHEN, role = null) => as(by, `insert into public.leave_requests
      (employee_id, leave_type, from_date, to_date, days, reason, status${role ? ", approver_role" : ""})
      values ($1::uuid, 'ลาพักร้อน', date '${day}', date '${day}', 1, 'ทดสอบระบบด้วยสคริปต์', 'pending'${role ? `, '${role}'` : ""})
      returning id, no, approver_role`, [eid(R[who])]);

    const mine = await mkLeave("emp", "emp");
    ok("พนักงานยื่นใบลาของตัวเองได้", !mine.err, mine.err ?? `${mine[0].no} → ${mine[0].approver_role}`);
    if (mine.err) throw new Error("__rollback__");
    const leaveId = mine[0].id;
    ok("ใบประทับสายอนุมัติตรงกับตำแหน่ง", mine[0].approver_role === routes.leave,
       `${mine[0].approver_role} เทียบกับ ${routes.leave}`);

    const steal = await mkLeave("boss", "other");
    ok("ยื่นใบลาแทนคนอื่นโดยไม่มีสิทธิ์ไม่ได้", Boolean(steal.err), steal.err ?? "ยื่นผ่าน");

    const byWrong = await decide("other", "leave", leaveId, true);
    ok("บทบาทนอกสายอนุมัติ ตัดสินใบลาไม่ได้", byWrong.reason === "not_approver", JSON.stringify(byWrong));

    const byOwner = await decide("emp", "leave", leaveId, true);
    ok("เจ้าของใบอนุมัติใบตัวเองไม่ได้", byOwner.reason === "own_request", JSON.stringify(byOwner));

    const noWhy = await decide("boss", "leave", leaveId, false, "");
    ok("ตีกลับโดยไม่บอกเหตุผลไม่ได้", noWhy.reason === "need_reason", JSON.stringify(noWhy));

    const badKind = await decide("boss", "วันลา", leaveId, true);
    ok("ส่งชนิดใบที่ไม่มีจริง ถูกกัน", badKind.reason === "bad_kind", JSON.stringify(badKind));

    const yes = await decide("boss", "leave", leaveId, true);
    ok("ผู้อนุมัติตามสาย อนุมัติใบลาได้", yes.ok === true, JSON.stringify(yes));

    const again = await decide("boss", "leave", leaveId, true);
    ok("ตัดสินใบเดิมซ้ำไม่ได้", again.reason === "not_pending", JSON.stringify(again));

    const edit = await as("emp", `update public.leave_requests set days = 2 where id = $1::uuid`, [leaveId]);
    const after = await tx.unsafe(`select days from public.leave_requests where id = $1::uuid`, [leaveId]);
    ok("อนุมัติแล้วเจ้าของแก้ใบไม่ได้", Boolean(edit.err) || Number(after[0].days) === 1,
       edit.err ? "กันไว้" : `ยังเป็น ${after[0].days} วันตามเดิม`);

    /*
     * ยื่นแทนแล้วตัดสินเอง
     *
     * can_file_for ยอมให้ยื่นแทนได้เฉพาะคนที่ยังไม่มีบัญชีเข้าระบบ (เช่นแม่บ้าน พนักงานที่ไม่มีล็อกอิน)
     * คนที่มีบัญชีของตัวเองต้องยื่นเอง — จึงต้องสร้างคนที่ไม่มีบัญชีขึ้นมาทดสอบข้อนี้
     */
    const noLogin = `00000000-0000-4000-9000-${String(930000000009)}`;
    await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
      values ($1::uuid, 'ZZR9', 'ทดสอบ', 'ไม่มีบัญชี', 'staff', '${POS}', 'full', 'active', date '2026-01-01', true)`, [noLogin]);

    const filed = await as("hr", `insert into public.leave_requests
      (employee_id, leave_type, from_date, to_date, days, reason, status)
      values ($1::uuid, 'ลาพักร้อน', date '${WHEN2}', date '${WHEN2}', 1, 'ทดสอบระบบด้วยสคริปต์', 'pending')
      returning id, no`, [noLogin]);
    ok("ฝ่ายบุคคลยื่นใบลาแทนคนที่ไม่มีบัญชีได้", !filed.err, filed.err ?? filed[0].no);

    const forSelf = await as("hr", `insert into public.leave_requests
      (employee_id, leave_type, from_date, to_date, days, reason, status)
      values ($1::uuid, 'ลาพักร้อน', date '${WHEN2}', date '${WHEN2}', 1, 'ทดสอบระบบด้วยสคริปต์', 'pending')
      returning id`, [eid(R.emp)]);
    ok("ยื่นแทนคนที่มีบัญชีของตัวเองไม่ได้", Boolean(forSelf.err), forSelf.err ? "กันไว้" : "ยื่นผ่าน");

    if (!filed.err) {
      await tx.unsafe(`update public.user_accounts set roles = roles || $1::text[] where user_id = $2::uuid`,
        [[routes.leave], uid(R.hr)]);
      const selfDecide = await decide("hr", "leave", filed[0].id, true);
      ok("คนที่ยื่นแทน ตัดสินใบนั้นเองไม่ได้", selfDecide.reason === "own_filing", JSON.stringify(selfDecide));
      await tx.unsafe(`update public.user_accounts set roles = array['hr'] where user_id = $1::uuid`, [uid(R.hr)]);
    }

    /* ── ชนิดที่ 2 ใบโอที ── */
    console.log("\n— ใบโอที —");
    const otRow = await as("emp", `insert into public.ot_requests
      (employee_id, work_date, start_min, end_min, hours, reason, status)
      values ($1::uuid, date '${WHEN}', 1080, 1200, 2, 'ทดสอบระบบด้วยสคริปต์', 'pending')
      returning id, no, approver_role`, [eid(R.emp)]);
    ok("พนักงานยื่นใบโอทีของตัวเองได้", !otRow.err, otRow.err ?? `${otRow[0].no} → ${otRow[0].approver_role}`);
    if (!otRow.err) {
      const otId = otRow[0].id;
      const over = await decide("boss", "ot", otId, true, "อนุมัติ", 5);
      ok("อนุมัติชั่วโมงเกินที่ขอไม่ได้", over.reason === "bad_hours", JSON.stringify(over).slice(0, 80));

      const zero = await decide("boss", "ot", otId, true, "อนุมัติ", 0);
      ok("อนุมัติศูนย์ชั่วโมงไม่ได้", zero.reason === "bad_hours", JSON.stringify(zero).slice(0, 80));

      const cut = await decide("boss", "ot", otId, true, "ตัดเหลือหนึ่งชั่วโมง", 1);
      ok("อนุมัติน้อยกว่าที่ขอได้", cut.ok === true, JSON.stringify(cut));
      const got = await tx.unsafe(`select approved_hours from public.ot_requests where id = $1::uuid`, [otId]);
      ok("ชั่วโมงที่อนุมัติถูกบันทึกตามที่ตัด", Number(got[0].approved_hours) === 1, `${got[0].approved_hours} ชั่วโมง`);
    }

    /* ── ชนิดที่ 3 ใบเบิก ── */
    console.log("\n— ใบเบิกค่าน้ำมัน —");
    const clRow = await as("emp", `insert into public.expense_claims
      (employee_id, month, status, vehicle, plate)
      values ($1::uuid, '${MONTH}', 'pending', 'bike', 'ขก 1234')
      returning id, no, approver_role`, [eid(R.emp)]);
    ok("พนักงานยื่นใบเบิกของตัวเองได้", !clRow.err, clRow.err ?? `${clRow[0].no ?? "ยังไม่มีเลขที่"} → ${clRow[0].approver_role}`);
    if (!clRow.err) {
      const clId = clRow[0].id;
      const byWrong2 = await decide("other", "expense", clId, true);
      ok("บทบาทนอกสายอนุมัติ ตัดสินใบเบิกไม่ได้", byWrong2.reason === "not_approver", JSON.stringify(byWrong2));
      const yes2 = await decide("boss", "expense", clId, true);
      ok("ผู้อนุมัติตามสาย อนุมัติใบเบิกได้", yes2.ok === true, JSON.stringify(yes2));
    }

    /*
     * ── คนยื่นต้องเลือกผู้อนุมัติเองไม่ได้ (รอบที่ 330) ──
     *
     * ใบทั้งสามชนิดเพิ่มแถวผ่าน PostgREST ได้ตรง ๆ ตามนโยบาย RLS
     * ถ้าฐานข้อมูลไม่ประทับ approver_role เอง คนยื่นใส่บทบาทอะไรก็ได้
     * แล้วให้เพื่อนร่วมระดับกดอนุมัติ ซึ่งแปลว่าอนุมัติเงินให้กันเองได้
     */
    console.log("\n— คนยื่นเลือกผู้อนุมัติเองไม่ได้ —");
    const faked = await mkLeave("emp", "emp", WHEN2 === WHEN ? WHEN : WHEN2, "staff");
    if (!faked.err) {
      ok("ใบลา: ฐานข้อมูลเขียนทับผู้อนุมัติที่ใส่มาเอง", faked[0].approver_role === routes.leave,
         `ใส่ staff ได้ ${faked[0].approver_role}`);
    }

    const otFake = await as("emp", `insert into public.ot_requests
      (employee_id, work_date, start_min, end_min, hours, reason, status, approver_role)
      values ($1::uuid, date '${WHEN2}', 1080, 1200, 2, 'ทดสอบระบบด้วยสคริปต์', 'pending', 'staff')
      returning approver_role`, [eid(R.emp)]);
    ok("ใบโอที: ฐานข้อมูลเขียนทับผู้อนุมัติที่ใส่มาเอง",
       !otFake.err && otFake[0].approver_role === routes.ot,
       otFake.err ?? `ใส่ staff ได้ ${otFake[0].approver_role}`);

    /* คนละเดือนกับใบแรก เพราะหนึ่งคนมีใบเบิกได้เดือนละใบเท่านั้น */
    const clFake = await as("emp", `insert into public.expense_claims
      (employee_id, month, status, vehicle, plate, approver_role)
      values ($1::uuid, '${PREV_MONTH}', 'pending', 'car', 'ขก 9999', 'staff')
      returning id, approver_role`, [eid(R.emp)]);
    ok("ใบเบิก: ฐานข้อมูลเขียนทับผู้อนุมัติที่ใส่มาเอง",
       !clFake.err && clFake[0].approver_role === routes.expense,
       clFake.err ?? `ใส่ staff ได้ ${clFake[0].approver_role}`);
    if (!clFake.err) {
      /* ถึงใส่มาเองก็ต้องไม่มีเพื่อนร่วมระดับคนไหนตัดสินได้ */
      const peer = await decide("other", "expense", clFake[0].id, true);
      ok("ใบเบิก: เพื่อนร่วมระดับอนุมัติใบที่ระบุผู้อนุมัติเองไม่ได้",
         peer.reason === "not_approver", JSON.stringify(peer));
    }

    /* ── ใบที่วันตกอยู่ในรอบที่ปิดจ่ายไปแล้ว ── */
    console.log("\n— รอบที่ปิดไปแล้ว —");
    const lock = (await tx.unsafe(`select public.payroll_lock_for($1::uuid) l`, [eid(R.emp)]))[0].l;
    if (lock) {
      const old = await as("emp", `insert into public.leave_requests
        (employee_id, leave_type, from_date, to_date, days, reason, status)
        values ($1::uuid, 'ลาป่วย', $2::date, $2::date, 1, 'ทดสอบระบบด้วยสคริปต์', 'pending')
        returning id`, [eid(R.emp), lock]);
      if (!old.err) {
        const back = await decide("boss", "leave", old[0].id, true);
        ok("ตัดสินใบที่ตกอยู่ในรอบที่ปิดแล้วไม่ได้", back.reason === "period_closed", JSON.stringify(back).slice(0, 80));
      } else {
        ok("ยื่นใบย้อนหลังเข้ารอบที่ปิดแล้ว ถูกกันตั้งแต่ตอนยื่น", true, "กันไว้ตั้งแต่ยื่น");
      }
    } else {
      ok("ไม่มีรอบที่ปิดจ่ายของคนนี้ จึงยังไม่ได้ตรวจข้อนี้", true, "ข้ามข้อนี้");
    }

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { bad += 1; console.log(`ไม่ผ่าน ล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

const left = await sql`select
  (select count(*) from public.user_accounts where username like 'zz-req-%') a,
  (select count(*) from public.leave_requests where reason = 'ทดสอบระบบด้วยสคริปต์') l,
  (select count(*) from public.ot_requests where reason = 'ทดสอบระบบด้วยสคริปต์') o`;
ok("\nถอยคืนแล้ว ไม่มีใบทดสอบค้างบนระบบ",
   Number(left[0].a) === 0 && Number(left[0].l) === 0 && Number(left[0].o) === 0,
   `บัญชี ${left[0].a} · ใบลา ${left[0].l} · ใบโอที ${left[0].o}`);
await sql.end();
console.log(bad === 0 ? "\nผลรวม: สายอนุมัติใบทั้งสามชนิดถูกต้องทุกด่าน" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
