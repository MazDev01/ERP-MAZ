#!/usr/bin/env node
/*
 * สายเงินเดือนทั้งเส้น และลำดับขั้นที่ห้ามข้าม (รอบที่ 327)
 *
 *   node --env-file=.env.local tools/qa/r327/payroll-e2e.mjs
 *   PAY_PRELOAD=supabase/migrations/xxxx.sql node --env-file=.env.local tools/qa/r327/payroll-e2e.mjs
 *
 * รอบที่ 324 ไล่สายขาย→บัญชี→PM ไปแล้ว รอบนี้ไล่สายที่เหลือ คือฝ่ายบุคคล→CEO→สลิป
 * ซึ่งเป็นสายที่ย้อนไม่ได้ ปิดแล้วเปิดใหม่ต้องมีเหตุผล และยอดต้องตรงกันทุกชั้น
 *
 * ปิดรอบเวลา → ส่งให้ CEO → CEO อนุมัติ → ปิดรอบเงินเดือน → เผยแพร่สลิป
 * แล้วลองข้ามขั้นทุกแบบว่าถูกกันจริงไหม
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน รอบเดือน พ.ย. ของจริงไม่ถูกแตะ
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)}${got ? " " + got : ""}`);
};

const MONTH = "2026-11";        /* รอบเวลาเดือนนี้ฝ่ายบุคคลปิดไว้แล้วบนฐานจริง */
const OPEN_MONTH = "2026-10";   /* รอบเวลาเดือนนี้ยังไม่ปิด ใช้ลองข้ามขั้นแรก */
const GROUP = "month";

const ROLES = ["hr", "ceo", "staff", "sales"];
const uid = (i) => `00000000-0000-4000-8000-${String(927000000000 + i)}`;
const eid = (i) => `00000000-0000-4000-9000-${String(927000000000 + i)}`;
const R = Object.fromEntries(ROLES.map((r, i) => [r, i]));

try {
  await sql.begin(async (tx) => {
    /* ลองฟังก์ชันที่ยังไม่ได้ลงจริงได้ ใส่ชื่อไฟล์ migration ไว้ใน PAY_PRELOAD (ใช้ตรวจก่อน merge) */
    if (process.env.PAY_PRELOAD) {
      await tx.unsafe(readFileSync(process.env.PAY_PRELOAD, "utf8"));
      console.log(`(ลง ${process.env.PAY_PRELOAD} ไว้ก่อนในธุรกรรมนี้)`);
    }

    for (let i = 0; i < ROLES.length; i += 1) {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(i)}', 'authenticated', 'authenticated',
                'zz-pay-${ROLES[i]}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(i)}', 'ZZP${i}', 'ทดสอบ', '${ROLES[i]}', '${ROLES[i]}', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(i)}', '${eid(i)}', 'zz-pay-${ROLES[i]}', array['${ROLES[i]}'], 'active', 'ทดสอบ ${ROLES[i]}')`);
    }
    ok("ตั้งคนทำงาน 4 บทบาท", true, ROLES.join(" "));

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
      } catch (e) { err = `${e.code ?? "-"} ${String(e.message).slice(0, 60)}`; }
      return err ? { err } : out;
    };
    const r1 = async (role, stmt, params = []) => {
      const got = await as(role, stmt, params);
      return got.err ? { ok: false, reason: `__error__ ${got.err}` } : got[0].r;
    };
    /*
     * payroll_rows ไม่ได้เปิดให้ authenticated เรียกตรง (ตั้งใจ)
     * จึงอ่านด้วยสิทธิ์ของสคริปต์ แต่สวมสิทธิ์ JWT ของคนนั้นไว้ เพื่อให้ได้ผลชุดเดียวกับที่หน้าเว็บเห็น
     */
    const rowsOf = async (role, month = MONTH) => {
      await tx.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(R[role])}","role":"authenticated"}', true)`);
      const r = (await tx.unsafe(`select public.payroll_rows($1, $2, '{}'::jsonb) r`, [month, GROUP]))[0].r;
      await tx.unsafe(`select set_config('request.jwt.claims', '', true)`);
      return Array.isArray(r) ? r : [];
    };

    /* ── กลุ่ม ก. ลำดับขั้นที่ห้ามข้าม ── */
    console.log("\n— ก. ข้ามขั้นต้องถูกกัน —");
    const stillOpen = await tx.unsafe(`select count(*) n from public.pay_periods
      where month = $1 and pay_group = $2 and closed`, [OPEN_MONTH, GROUP]);
    ok("เดือนที่ใช้ลองข้ามขั้น รอบเวลายังไม่ปิดจริง", Number(stillOpen[0].n) === 0, `ปิดอยู่ ${stillOpen[0].n}`);

    const skip1 = await r1("hr", `select public.send_payroll($1, $2, 0, 0, 0) r`, [OPEN_MONTH, GROUP]);
    ok("ส่งให้ CEO ก่อนปิดรอบเวลา ถูกกัน", skip1.reason === "period_open", JSON.stringify(skip1));

    const skip2 = await r1("hr", `select public.close_payrun($1, $2, '{}'::jsonb, '[]'::jsonb) r`, [OPEN_MONTH, GROUP]);
    ok("ปิดรอบเงินเดือนก่อนปิดรอบเวลา ถูกกัน", skip2.reason === "period_open", JSON.stringify(skip2));

    const skip3 = await r1("hr", `select public.publish_slips($1, $2) r`, [MONTH, GROUP]);
    ok("เผยแพร่สลิปก่อนปิดรอบเงินเดือน ถูกกัน", skip3.reason === "payrun_open", JSON.stringify(skip3));

    /* ── กลุ่ม ข. เดินตามลำดับ ── */
    console.log("\n— ข. เดินตามลำดับทีละขั้น —");
    const c1b = await r1("hr", `select public.close_period($1, $2, '{}'::jsonb) r`, [MONTH, GROUP]);
    ok("1 รอบเวลาเดือนนี้ปิดแล้ว ปิดซ้ำไม่ได้", c1b.reason === "already_closed", JSON.stringify(c1b));

    const tot = (await as("hr", `select * from public.payroll_total($1, $2, '{}'::jsonb, '{}'::jsonb)`, [MONTH, GROUP]))[0];
    ok("อ่านยอดรวมของรอบได้", Number(tot.people) > 0, `${tot.people} คน · สุทธิ ${tot.net} · สปส. ${tot.ss}`);

    const sendBad = await r1("hr", `select public.send_payroll($1, $2, ${tot.people}, 1, ${tot.ss}) r`, [MONTH, GROUP]);
    ok("2 ส่งยอดไม่ตรงกับที่ระบบคิด ถูกกัน", sendBad.reason === "sum_mismatch", JSON.stringify(sendBad).slice(0, 90));

    const send = await r1("hr", `select public.send_payroll($1, $2, ${tot.people}, ${tot.net}, ${tot.ss}) r`, [MONTH, GROUP]);
    ok("  ส่งยอดที่ตรงกัน ผ่าน", send.ok === true, JSON.stringify(send));

    /* ── ยอดที่ CEO คิด ต้องเท่ากับที่ฝ่ายบุคคลส่ง ไม่งั้นอนุมัติไม่ได้ (รอบที่ 327) ── */
    const netOf = (rows) => Object.fromEntries(rows.map((x) => [x.emp_no ?? x.employee_id, String(x.net)]));
    const byHrNet = netOf(await rowsOf("hr"));
    const byCeoNet = netOf(await rowsOf("ceo"));
    const off = Object.keys(byHrNet).filter((k) => byHrNet[k] !== byCeoNet[k]);
    ok("ยอดสุทธิรายคนที่ CEO เห็น ตรงกับของฝ่ายบุคคลทุกคน", off.length === 0,
       off.length
         ? `ต่างกัน ${off.length} คน เช่น ${off[0]} (ฝ่ายบุคคล ${byHrNet[off[0]]} · CEO ${byCeoNet[off[0]] ?? "ไม่เห็นคนนี้"})`
         : `${Object.keys(byHrNet).length} คน`);

    const byHr = await r1("hr", `select public.decide_payroll($1, $2, true) r`, [MONTH, GROUP]);
    ok("3 ฝ่ายบุคคลอนุมัติเองไม่ได้", byHr.reason === "not_ceo", JSON.stringify(byHr));

    const noWhy = await r1("ceo", `select public.decide_payroll($1, $2, false, '') r`, [MONTH, GROUP]);
    ok("  CEO ตีกลับโดยไม่บอกเหตุผลไม่ได้", noWhy.reason === "need_reason", JSON.stringify(noWhy));

    const yes = await r1("ceo", `select public.decide_payroll($1, $2, true) r`, [MONTH, GROUP]);
    ok("  CEO อนุมัติ", yes.ok === true, JSON.stringify(yes));

    const twice = await r1("ceo", `select public.decide_payroll($1, $2, true) r`, [MONTH, GROUP]);
    ok("  อนุมัติซ้ำไม่ได้", twice.reason === "not_waiting", JSON.stringify(twice));

    /* ปิดรอบเงินเดือน — ยอดรายคนต้องครบและตรงทุกคน */
    const lines = await rowsOf("hr");
    ok("อ่านยอดรายคนได้ครบ", lines.length === Number(tot.people), `${lines.length} บรรทัด`);

    const short = await r1("hr", `select public.close_payrun($1, $2,
      jsonb_build_object('net', ${tot.net}), '[]'::jsonb) r`, [MONTH, GROUP]);
    ok("4 ปิดรอบเงินเดือนโดยส่งยอดรายคนไม่ครบ ถูกกัน",
       short.reason === "lines_incomplete" || short.reason === "line_mismatch", JSON.stringify(short).slice(0, 90));

    const closed = await r1("hr", `select public.close_payrun($1, $2,
      jsonb_build_object('net', ${tot.net}, 'people', ${tot.people}, 'ss', ${tot.ss}), $3::jsonb) r`,
      [MONTH, GROUP, lines]);
    ok("  ปิดรอบเงินเดือนด้วยยอดที่ครบ", closed.ok === true, JSON.stringify(closed).slice(0, 90));

    const reopenP = await r1("hr", `select public.reopen_period($1, $2, 'เหตุผลทดสอบลำดับขั้น') r`, [MONTH, GROUP]);
    ok("5 ปิดเงินเดือนแล้วเปิดรอบเวลาไม่ได้", reopenP.reason === "payrun_closed", JSON.stringify(reopenP));

    const pub = await r1("hr", `select public.publish_slips($1, $2) r`, [MONTH, GROUP]);
    ok("6 เผยแพร่สลิป", pub.ok === true, JSON.stringify(pub).slice(0, 90));

    /* ── กลุ่ม ค. ใครเห็นสลิปของใคร ── */
    console.log("\n— ค. สลิปของใครของมัน —");
    /* ทีมงานต้องเห็นเฉพาะบรรทัดของตัวเอง ไม่ใช่ของทั้งบริษัท */
    const mine = await as("staff", `select count(*) n,
      count(*) filter (where employee_id <> public.my_employee_id()) others from public.payslip_lines`);
    ok("ทีมงานเห็นเฉพาะสลิปของตัวเอง ไม่เห็นของคนอื่น",
       Boolean(mine.err) || Number(mine[0].others) === 0,
       mine.err ? "กันไว้" : `ของตัวเอง ${mine[0].n} · ของคนอื่น ${mine[0].others}`);
    const hrSee = await as("hr", `select count(*) n from public.payslip_lines`);
    ok("ฝ่ายบุคคลอ่านได้", !hrSee.err && Number(hrSee[0].n) > 0, hrSee.err ?? `เห็น ${hrSee[0].n} บรรทัด`);

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { bad += 1; console.log(`ไม่ผ่าน ล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

const left = await sql`select
  (select count(*) from public.user_accounts where username like 'zz-pay-%') a,
  (select count(*) from public.payruns where month = ${MONTH} and pay_group = ${GROUP} and closed) r`;
ok("\nถอยคืนแล้ว รอบจริงไม่ถูกแตะ",
   Number(left[0].a) === 0 && Number(left[0].r) === 0,
   `บัญชีที่เหลือ ${left[0].a} · รอบเงินเดือนที่ปิด ${left[0].r}`);
await sql.end();
console.log(bad === 0 ? "\nผลรวม: สายเงินเดือนเดินได้ครบและข้ามขั้นไม่ได้สักทาง" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
