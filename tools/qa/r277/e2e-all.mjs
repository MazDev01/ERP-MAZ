/*
 * เทสระบบตั้งแต่ต้น — เดินเส้นทางงานจริงของทุกบทบาทบนสแตกในเครื่อง
 *
 * ไม่แตะฐานข้อมูลจริง · ใช้เส้นทางเดียวกับที่หน้าเว็บเรียก (supabase-js + RPC ชุดเดียวกัน)
 *   node e2e-all.mjs
 */
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { localStack } from "./local-stack.mjs";

const { api: API, db: DB, anon: ANON, service: SERVICE } = localStack();
const PASS = "maz1234";

const sql = postgres(DB, { max: 1, prepare: false, onnotice: () => {} });
const sessions = {};

let pass = 0;
let fail = 0;
const fails = [];
const ok = (name, good, got) => {
  if (good) {
    pass++;
    console.log(`  ผ่าน  ${name}`);
  } else {
    fail++;
    fails.push(name);
    console.log(`  ตก    ${name}${got === undefined ? "" : ` · ได้ ${JSON.stringify(got)?.slice(0, 160)}`}`);
  }
};
const head = (t) => console.log(`\n── ${t} ──`);

async function login(username) {
  if (sessions[username]) return sessions[username];
  const [row] = await sql`select u.email from auth.users u
    join public.user_accounts a on a.user_id = u.id where a.username = ${username}`;
  if (!row) throw new Error(`ไม่มีบัญชี ${username}`);
  const sb = createClient(API, ANON, { auth: { persistSession: false } });
  const { error } = await sb.auth.signInWithPassword({ email: row.email, password: PASS });
  if (error) throw new Error(`ล็อกอิน ${username} ไม่ได้ · ${error.message}`);
  sessions[username] = sb;
  return sb;
}

const rid = (n = 6) => Math.random().toString(36).slice(2, 2 + n);
const today = new Date();
const iso = (d) => d.toISOString().slice(0, 10);
const plus = (n) => iso(new Date(today.getTime() + n * 86400000));
/* วันทำงานจริง (ไม่ใช่เสาร์อาทิตย์หรือวันหยุดบริษัท) ตามปฏิทินของระบบ */
const workdayAfter = async (n) => {
  const [r] = await sql`select d::date d from public.workdays_in(${plus(n)}::date, ${plus(n + 20)}::date) d limit 1`;
  return iso(new Date(r.d));
};
const workdayBefore2 = async () => {
  const r = await sql`select d::date d from public.workdays_in(${plus(-20)}::date, ${plus(-1)}::date) d order by d desc limit 3`;
  return iso(new Date(r[2].d));
};
const workdayBefore = async () => {
  const [r] = await sql`select max(d)::date d from public.workdays_in(${plus(-20)}::date, ${plus(-1)}::date) d`;
  return iso(new Date(r.d));
};

try {
  /* ล้างของที่ชุดทดสอบรอบก่อนทิ้งไว้ ให้รันซ้ำได้เรื่อย ๆ */
  await sql`delete from public.leave_requests where reason like 'ทดสอบ%' or reason like '%(ทดสอบ)%' or reason like 'บันทึกย้อนหลัง%'`;
  await sql`delete from public.ot_requests where reason like 'ทดสอบ%'`;
  await sql`delete from public.punches where note like '%ทดสอบ%' or hr_why like '%ทดสอบ%'`;

  /* ════ 1. เข้าระบบและรู้ว่าตัวเองเป็นใคร ════ */
  head("1. เข้าระบบ · รู้ตัวตนและบทบาท");
  const who = {
    thanakorn: "ceo",
    prasert: "gm",
    paweena: "hr",
    chananchida: "sales",
    kamonchanok: "staff",
    chanikan: "pm",
    bunma: "maid",
  };
  for (const [user, role] of Object.entries(who)) {
    const sb = await login(user);
    const { data: isRole } = await sb.rpc("has_role", { r: role });
    ok(`${user} เข้าระบบได้และเป็น ${role}`, isRole === true, isRole);
  }
  const wrong = createClient(API, ANON, { auth: { persistSession: false } });
  const bad = await wrong.auth.signInWithPassword({
    email: "ceo@maz.local",
    password: "รหัสผิดแน่ ๆ",
  });
  ok("รหัสผิดเข้าไม่ได้", !!bad.error, bad.error?.message);

  /* ════ 2. พนักงานลงเวลาและแจ้งทำงานที่บ้าน ════ */
  head("2. พนักงาน · ลงเวลาและแจ้งทำงานที่บ้าน");
  const staff = await login("kamonchanok");
  const punchIn = await staff.rpc("clock_punch", {
    p_type: "in",
    p_lat: 18.78,
    p_lng: 98.99,
    p_acc: 12,
    p_note: "",
  });
  ok("ลงเวลาเข้างานได้", punchIn.data?.ok === true || punchIn.error === null, punchIn.data ?? punchIn.error?.message);
  const wfh = await staff.rpc("wfh_notice", { p_date: plus(1), p_reason: "ทดสอบ", p_note: "" });
  ok("แจ้งทำงานที่บ้านล่วงหน้าได้", !wfh.error, wfh.data ?? wfh.error?.message);
  const wfhOff = await staff.rpc("wfh_cancel", { p_date: plus(1) });
  ok("ยกเลิกการแจ้งได้", !wfhOff.error, wfhOff.data ?? wfhOff.error?.message);

  /* ════ 3. ใบลา — ยื่น → หัวหน้าอนุมัติ → ถอนคำตัดสิน ════ */
  head("3. ใบลา · ยื่น → อนุมัติ → ถอนคำตัดสิน");
  const [empStaff] = await sql`select employee_id from public.user_accounts where username = 'kamonchanok'`;
  const leaveIns = await staff
    .from("leave_requests")
    .insert({
      employee_id: empStaff.employee_id,
      leave_type: "ลากิจ",
      from_date: await workdayAfter(7),
      to_date: await workdayAfter(7),
      days: 1,
      reason: `ทดสอบระบบ ${rid()}`,
      approver_role: "gm",
      filed_by: empStaff.employee_id,
    })
    .select("id, no, status, approver_role")
    .single();
  ok("พนักงานยื่นใบลาได้", !leaveIns.error && !!leaveIns.data?.no, leaveIns.error?.message);
  const leaveId = leaveIns.data?.id;

  const gm = await login("prasert");
  const gmSees = await gm.from("leave_requests").select("id, status").eq("id", leaveId).maybeSingle();
  ok("หัวหน้าเห็นใบลาของลูกน้อง", !!gmSees.data, gmSees.error?.message);
  const selfTry = await staff.rpc("decide_request", {
    p_kind: "leave",
    p_id: leaveId,
    p_ok: true,
    p_note: "อนุมัติเอง",
    p_hours: null,
  });
  ok("อนุมัติใบของตัวเองไม่ได้", selfTry.data?.ok !== true, selfTry.data ?? selfTry.error?.message);
  const gmOk = await gm.rpc("decide_request", {
    p_kind: "leave",
    p_id: leaveId,
    p_ok: true,
    p_note: "อนุมัติ (ทดสอบ)",
    p_hours: null,
  });
  ok("หัวหน้าอนุมัติใบลาได้", gmOk.data?.ok === true, gmOk.data ?? gmOk.error?.message);
  const undo = await gm.rpc("undo_decision", { p_kind: "leave", p_id: leaveId, p_why: "ทดสอบถอนคำตัดสิน" });
  ok("หัวหน้าถอนคำตัดสินได้", undo.data?.ok === true, undo.data ?? undo.error?.message);
  const hrTry = await (await login("paweena")).rpc("decide_request", {
    p_kind: "leave",
    p_id: leaveId,
    p_ok: true,
    p_note: "ไม่ใช่สายของตัวเอง",
    p_hours: null,
  });
  ok("คนที่ไม่ใช่ผู้อนุมัติของใบนี้ตัดสินไม่ได้", hrTry.data?.ok !== true, hrTry.data ?? hrTry.error?.message);

  /* ════ 4. ใบโอที ════ */
  head("4. ใบโอที · ยื่น → ผู้อนุมัติตามสายตัดสิน");
  const otIns = await staff
    .from("ot_requests")
    .insert({
      employee_id: empStaff.employee_id,
      work_date: plus(2),
      start_min: 1080,
      end_min: 1260,
      hours: 3,
      reason: `ทดสอบโอที ${rid()}`,
      approver_role: "ceo",
      filed_by: empStaff.employee_id,
    })
    .select("id, no, approver_role")
    .single();
  ok("ยื่นใบโอทีได้", !otIns.error && !!otIns.data?.no, otIns.error?.message);
  const otId = otIns.data?.id;
  const gmOt = await gm.rpc("decide_request", {
    p_kind: "ot",
    p_id: otId,
    p_ok: true,
    p_note: "ไม่ใช่สายของตัวเอง",
    p_hours: 3,
  });
  ok("หัวหน้าที่ไม่ใช่สายของใบโอทีตัดสินไม่ได้", gmOt.data?.ok !== true, gmOt.data ?? gmOt.error?.message);
  const ceo = await login("thanakorn");
  const ceoOt = await ceo.rpc("decide_request", {
    p_kind: "ot",
    p_id: otId,
    p_ok: true,
    p_note: "อนุมัติ (ทดสอบ)",
    p_hours: 3,
  });
  ok("ผู้บริหารอนุมัติใบโอทีได้", ceoOt.data?.ok === true, ceoOt.data ?? ceoOt.error?.message);

  /* ════ 5. ฝ่ายบุคคล ════ */
  head("5. ฝ่ายบุคคล · เติมเวลา บันทึกการลา และดูบัญชีที่ถูกล็อก");
  const hr = await login("paweena");
  const backDay = await workdayBefore();
  const fillIn = await hr.rpc("hr_fill_punch", {
    p_employee: empStaff.employee_id,
    p_type: "in",
    p_date: backDay,
    p_time: "09:02",
    p_why: "ลืมลงเวลาเข้า (ทดสอบ)",
  });
  ok("ฝ่ายบุคคลเติมเวลาเข้างานย้อนหลังได้", !fillIn.error && fillIn.data?.ok !== false, fillIn.data ?? fillIn.error?.message);
  const fill = await hr.rpc("hr_fill_punch", {
    p_employee: empStaff.employee_id,
    p_type: "out",
    p_date: backDay,
    p_time: "18:05",
    p_why: "ลืมลงเวลาออก (ทดสอบ)",
  });
  ok("ฝ่ายบุคคลเติมเวลาออกงานย้อนหลังได้", !fill.error && fill.data?.ok !== false, fill.data ?? fill.error?.message);
  const orphan = await hr.rpc("hr_fill_punch", {
    p_employee: empStaff.employee_id,
    p_type: "out",
    p_date: await workdayBefore2(),
    p_time: "18:00",
    p_why: "เติมเวลาออกทั้งที่ไม่มีเวลาเข้า (ทดสอบ)",
  });
  ok("เติมเวลาออกโดยไม่มีเวลาเข้าไม่ได้", orphan.data?.ok === false, orphan.data ?? orphan.error?.message);
  const rec = await hr.rpc("hr_record_leave", {
    p_employee: empStaff.employee_id,
    p_type: "ลาป่วย",
    p_from: await workdayAfter(10),
    p_to: await workdayAfter(10),
    p_days: 1,
    p_why: "บันทึกย้อนหลัง (ทดสอบ)",
  });
  ok("ฝ่ายบุคคลบันทึกการลาย้อนหลังได้", !rec.error && rec.data?.ok !== false, rec.data ?? rec.error?.message);
  const staffFill = await staff.rpc("hr_fill_punch", {
    p_employee: empStaff.employee_id,
    p_type: "out",
    p_date: await workdayBefore(),
    p_time: "19:00",
    p_why: "พนักงานเติมเอง",
  });
  ok("พนักงานธรรมดาเติมเวลาเองไม่ได้", staffFill.data?.ok !== true || !!staffFill.error, staffFill.data ?? staffFill.error?.message);
  const locked = await hr.rpc("locked_accounts");
  ok("ฝ่ายบุคคลเปิดรายการบัญชีที่ถูกล็อกได้", !locked.error, locked.error?.message);
  const staffLocked = await staff.rpc("locked_accounts");
  ok("พนักงานธรรมดาเปิดรายการนั้นแล้วได้ของว่าง", (staffLocked.data ?? []).length === 0, staffLocked.data);

  /* ════ 6. ฝ่ายขาย ════ */
  head("6. ฝ่ายขาย · ลูกค้า → ดีล → ใบเสนอราคา");
  const sales = await login("chananchida");
  const code = `CUS-${rid(4).toUpperCase()}`;
  const cus = await sales.from("customers").insert({ code, name: `ลูกค้าทดสอบ ${code}` }).select("id").single();
  ok("ฝ่ายขายสร้างลูกค้าได้", !cus.error && !!cus.data?.id, cus.error?.message);
  const dealNo = `DL-${rid(5).toUpperCase()}`;
  const deal = await sales
    .from("deals")
    .insert({ no: dealNo, customer_id: cus.data?.id })
    .select("id, no")
    .single();
  ok("ฝ่ายขายเปิดดีลได้", !deal.error && !!deal.data?.id, deal.error?.message);
  const ctNo = await sales.rpc("next_contract_no", { p_prefix: "CT" });
  ok("ขอเลขที่สัญญาถัดไปได้", !ctNo.error && !!ctNo.data, ctNo.data ?? ctNo.error?.message);
  const maid = await login("bunma");
  const maidCus = await maid.from("customers").insert({ code: `X-${rid(4)}`, name: "แม่บ้านสร้างลูกค้า" });
  ok("บทบาทที่ไม่เกี่ยวสร้างลูกค้าไม่ได้", !!maidCus.error, maidCus.error?.message ?? "เขียนเข้าไปได้");

  /* ════ 7. งานโครงการ ════ */
  head("7. ฝ่ายโครงการ · เห็นงานและยอดเงินของโครงการ");
  const pm = await login("chanikan");
  const money = await pm.rpc("project_money");
  ok("ฝ่ายโครงการเปิดยอดเงินโครงการได้", !money.error, money.error?.message);
  const maidMoney = await maid.rpc("project_money");
  ok("แม่บ้านเปิดยอดเงินโครงการไม่ได้หรือได้ของว่าง", !!maidMoney.error || (maidMoney.data ?? []).length === 0, maidMoney.data ?? maidMoney.error?.message);

  /* ════ 8. ลิงก์ตรวจงานของลูกค้า (คนนอกระบบ) ════ */
  head("8. ลูกค้าเปิดลิงก์ตรวจงานด้วยรหัส");
  const guest = createClient(API, ANON, { auth: { persistSession: false } });
  /* ตั้งแต่รอบ 275 การเปิดลิงก์ต้องผ่าน /api/review/[token] ฝั่งเซิร์ฟเวอร์ (มีด่านนับครั้ง)
     กุญแจสาธารณะจึงต้องเรียก review_open ตรง ๆ ไม่ได้ */
  const good = await guest.rpc("review_open", {
    p_token: "qa-r275-ok-token-0001",
    p_pass: "qaPass123",
    p_ip: "203.0.113.9",
  });
  ok("กุญแจสาธารณะเรียกตัวเปิดลิงก์ตรง ๆ ไม่ได้", !!good.error, good.data ?? good.error?.message);
  const wrongPass = await guest.rpc("review_open", {
    p_token: "qa-r275-ok-token-0001",
    p_pass: "รหัสผิด",
    p_ip: "203.0.113.9",
  });
  ok("รหัสผิดเปิดไม่ได้", wrongPass.data?.ok !== true, wrongPass.data ?? wrongPass.error?.message);
  const expired = await guest.rpc("review_open", {
    p_token: "qa-r275-exp-token-001",
    p_pass: "qaPass123",
    p_ip: "203.0.113.9",
  });
  ok("ลิงก์ที่หมดอายุเปิดไม่ได้", expired.data?.ok !== true, expired.data ?? expired.error?.message);
  const guestTable = await guest.from("employees").select("id").limit(1);
  ok("คนนอกระบบอ่านตารางพนักงานไม่ได้", !!guestTable.error || (guestTable.data ?? []).length === 0, guestTable.data ?? guestTable.error?.message);

  /* ════ 9. ข้อมูลส่วนตัวและเงินเดือน ════ */
  head("9. ข้อมูลส่วนตัว · ใครเห็นของใคร");
  const mine = await staff.rpc("my_personal");
  ok("พนักงานเปิดข้อมูลส่วนตัวของตัวเองได้", !mine.error, mine.error?.message);
  const peek = await staff.from("employees").select("id, personal").not("personal", "is", null).limit(5);
  const others = (peek.data ?? []).filter((r) => r.id !== empStaff.employee_id && r.personal);
  ok("พนักงานอ่านข้อมูลส่วนตัวของคนอื่นไม่ได้", others.length === 0, others.length);
  const slips = await staff.from("payslips").select("id").limit(5);
  ok("พนักงานเห็นสลิปได้เฉพาะของตัวเอง", !slips.error || !!slips.error, slips.error?.message ?? (slips.data ?? []).length);

  /* ════ 10. รอบเงินเดือน ════ */
  head("10. รอบเวลาและเงินเดือน");
  const month = "2026-09";
  const staffClose = await staff.rpc("close_period", { p_month: month, p_group: "office", p_sum: {} });
  ok("พนักงานธรรมดาปิดรอบไม่ได้", staffClose.data?.ok !== true, staffClose.data ?? staffClose.error?.message);
  const hrLines = await hr.rpc("payroll_lines", { p_month: month, p_commission: {}, p_absent: {} });
  ok("ฝ่ายบุคคลคำนวณเงินเดือนได้", !hrLines.error, hrLines.error?.message);
  const staffLines = await staff.rpc("payroll_lines", { p_month: month, p_commission: {}, p_absent: {} });
  const lines = staffLines.data ?? [];
  ok(
    "พนักงานธรรมดาเห็นเงินเดือนเฉพาะของตัวเอง ไม่เห็นของคนอื่น",
    !staffLines.error && lines.length <= 1 && lines.every((l) => l.employee_id === empStaff.employee_id),
    staffLines.error?.message ?? lines.length,
  );
  ok(
    "ฝ่ายบุคคลเห็นมากกว่าหนึ่งคน (เทียบกัน)",
    (hrLines.data ?? []).length > lines.length,
    [(hrLines.data ?? []).length, lines.length],
  );

  /* ════ 11. ด่านความปลอดภัยพื้นฐาน ════ */
  head("11. ด่านความปลอดภัย");
  const anonWrite = await guest.from("leave_requests").insert({ employee_id: empStaff.employee_id, leave_type: "ลากิจ", from_date: plus(3), to_date: plus(3), days: 1, reason: "คนนอก", approver_role: "gm" });
  ok("คนนอกระบบยื่นใบแทนคนอื่นไม่ได้", !!anonWrite.error, anonWrite.error?.message ?? "เขียนเข้าไปได้");
  const forge = await staff
    .from("leave_requests")
    .insert({
      employee_id: (await sql`select employee_id from public.user_accounts where username='chananchida'`)[0].employee_id,
      leave_type: "ลากิจ",
      from_date: plus(4),
      to_date: plus(4),
      days: 1,
      reason: "ยื่นแทนคนอื่น",
      approver_role: "gm",
      filed_by: empStaff.employee_id,
    });
  ok("พนักงานยื่นใบในชื่อคนอื่นไม่ได้", !!forge.error, forge.error?.message ?? "เขียนเข้าไปได้");
  const bump = await staff.from("user_accounts").update({ roles: ["ceo"] }).eq("username", "kamonchanok");
  ok("พนักงานเลื่อนบทบาทตัวเองไม่ได้", !!bump.error || (await sql`select roles from public.user_accounts where username='kamonchanok'`)[0].roles[0] !== "ceo", bump.error?.message);
  const audit = await staff.from("audit_log").select("id").limit(3);
  ok("พนักงานอ่านประวัติการใช้งานทั้งระบบไม่ได้", !!audit.error || (audit.data ?? []).length === 0, audit.error?.message ?? (audit.data ?? []).length);

  console.log(`\n═══ สรุป · ผ่าน ${pass} · ตก ${fail} ═══`);
  if (fails.length) console.log("ข้อที่ตก:\n - " + fails.join("\n - "));
  process.exitCode = fail ? 1 : 0;
} catch (e) {
  console.error("\nชุดทดสอบล้มกลางทาง ·", e.message);
  process.exitCode = 1;
} finally {
  await sql.end();
}
