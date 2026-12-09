/*
 * ล่าบัครอบที่ 280 — สิทธิ์ข้ามฝ่าย และความถูกต้องของเงินในเอกสารขาย
 *
 * รันบนสแตกในเครื่องเท่านั้น · ไม่มีชื่อจริง ไม่มียอดเงินจริง ไม่มีกุญแจในไฟล์
 *   node tools/qa/r280/hunt.mjs
 */
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { localStack } from "../r277/local-stack.mjs";

const { api: API, db: DB, anon: ANON } = localStack();
const PASS = "maz1234";
const sql = postgres(DB, { max: 2, prepare: false, onnotice: () => {} });

const found = [];
const show = (name, detail, suspicious) => {
  console.log(`  ${suspicious ? "น่าสงสัย" : "ปกติ   "}  ${name} · ${detail}`);
  if (suspicious) found.push(name);
};
const head = (t) => console.log(`\n── ${t} ──`);
const rid = (n = 5) => Math.random().toString(36).slice(2, 2 + n);
const tag = "R280-" + rid();

async function login(username) {
  const [row] = await sql`select u.email from auth.users u
    join public.user_accounts a on a.user_id = u.id where a.username = ${username}`;
  const sb = createClient(API, ANON, { auth: { persistSession: false } });
  const { error } = await sb.auth.signInWithPassword({ email: row.email, password: PASS });
  if (error) throw new Error(`ล็อกอิน ${username} ไม่ได้ · ${error.message}`);
  return sb;
}
const r = (x) => JSON.stringify(x.data ?? x.error?.message)?.slice(0, 90);
/* ถือว่ากันอยู่เมื่อ RPC ตอบ ok:false หรือ PostgREST ปฏิเสธ */
const denied = (x) => Boolean(x.error) || x.data?.ok === false || x.data === false || x.data === null;

try {
  const staff = await login("kamonchanok");
  const sales = await login("chananchida");
  const gm = await login("prasert");
  const month = new Date().toISOString().slice(0, 7);

  /* ══ 1. พนักงานทั่วไปเอื้อมไปทำงานฝ่ายอื่น ══ */
  head("1. พนักงานทั่วไปเรียกงานของฝ่ายอื่น");
  const probes = [
    ["ปิดรอบจ่ายเงินเดือน", "close_payrun", { p_month: month, p_group: "office", p_sum: {}, p_lines: [], p_commission: {}, p_absent: {} }],
    ["ปิดรอบเวลาทำงาน", "close_period", { p_month: month, p_group: "office", p_sum: {} }],
    ["ตัดสินเงินเดือนแทนผู้บริหาร", "decide_payroll", { p_month: month, p_group: "office", p_ok: true, p_why: "ทดสอบ" }],
    ["ปล่อยสลิปเงินเดือน", "publish_slips", { p_month: month, p_group: "office" }],
    ["เปิดรอบที่ปิดแล้ว", "reopen_payrun", { p_month: month, p_group: "office", p_why: "ทดสอบ" }],
    ["กินเลขสัญญา", "next_contract_no", { p_prefix: "CT" }],
    ["กินเลขหัก ณ ที่จ่าย", "next_wht_no", { p_issued: new Date().toISOString().slice(0, 10) }],
    ["ตั้งผู้ตรวจงานของฝ่ายโครงการ", "task_set_reviewers", { p_task: "00000000-0000-0000-0000-000000000000", p_who: ["x"] }],
    ["ตัดสินค่าคอมมิชชัน", "commission_decide", { p_id: "00000000-0000-0000-0000-000000000000", p_ok: true, p_note: "ทดสอบ" }],
    ["แก้บัญชีธนาคารของคนอื่น", "bank_set", { p_emp: "EMP-0001", p_name: "ธนาคารทดสอบ", p_no: "0000000000" }],
    ["ยกเลิกดีลของฝ่ายขาย", "cancel_deal", { p_no: "DL-ไม่มีจริง", p_why: "ทดสอบระบบ", p_by: "" }],
    ["ตอบรับใบเสนอราคา", "accept_quotation", { p_no: "QT-ไม่มีจริง", p_scope: "ทดสอบ", p_delivery: null, p_job_owner: "" }],
    ["ปลดล็อกบัญชีคนอื่น", "unlock_account", { p_username: "bunma", p_reason: "ทดสอบระบบปลดล็อก" }],
    ["แก้แผนผ่อนชำระ", "save_installments", { p_deal: "DL-ไม่มีจริง", p_rows: [] }],
  ];
  for (const [name, fn, args] of probes) {
    const got = await staff.rpc(fn, args);
    show(name, r(got), !denied(got));
  }

  /* ══ 2. อ่านข้อมูลที่ไม่ใช่ของตัวเอง ══ */
  head("2. พนักงานทั่วไปอ่านข้อมูลของคนอื่น");
  const reads = [
    ["บัญชีธนาคารของคนอื่น", () => staff.rpc("bank_of", { p_emp: "EMP-0001" })],
    ["รายการปิดรอบจ่าย", () => staff.from("payruns").select("month, pay_group, sum").limit(3)],
    ["ใบอนุมัติเงินเดือนของผู้บริหาร", () => staff.from("pay_approvals").select("month, net, ss").limit(3)],
    ["ค่าคอมมิชชันของฝ่ายขาย", () => staff.from("commissions").select("id, amount").limit(3)],
    ["ยอดดีลของฝ่ายขาย", () => staff.from("deals").select("no, total").limit(3)],
    ["ใบแจ้งหนี้", () => staff.from("invoices").select("no, total").limit(3)],
    ["ใบเสร็จ", () => staff.from("receipts").select("no, total").limit(3)],
    ["เลขบัญชีธนาคารของเพื่อนร่วมงาน", () => staff.from("employees").select("emp_no, bank_no, bank_name").neq("emp_no", "").limit(5)],
    ["ข้อมูลประจำตัวในทะเบียนของคนอื่น", () => staff.from("employees").select("emp_no, personal").limit(5)],
    ["สถานะการปล่อยสลิปของทุกกลุ่ม", () => staff.from("payslips").select("month, pay_group, published").limit(5)],
  ];
  for (const [name, call] of reads) {
    const got = await call();
    const rows = Array.isArray(got.data) ? got.data.length : got.data ? 1 : 0;
    show(name, `${got.error ? "ปฏิเสธ · " + got.error.message.slice(0, 60) : rows + " แถว"}`, !got.error && rows > 0);
  }

  /* ══ 3. ใบเสร็จเกินยอดใบแจ้งหนี้ ══ */
  head("3. ความถูกต้องของเงินในเอกสารขาย");
  let [inv] = await sql`select i.id, i.no, i.total, i.outstanding from public.invoices i limit 1`;
  if (!inv) {
    const [d0] = await sql`select id from public.deals limit 1`;
    if (d0) {
      [inv] = await sql`insert into public.invoices (no, deal_id, seq, issue, due, base, vat, wht, total, outstanding, status)
        values (${"IV-" + tag}, ${d0.id}, 1, current_date, (current_date + 30)::date, 1000, 70, 0, 1070, 1070, 'pending')
        returning id, no, total, outstanding`;
    }
  }
  if (!inv) {
    show("ใบเสร็จเกินยอดใบแจ้งหนี้", "ไม่มีใบแจ้งหนี้ให้ทดสอบในสแตกนี้", false);
  } else {
    const over = await sales.from("receipts").insert({
      no: "RC-" + tag,
      invoice_id: inv.id,
      on_date: new Date().toISOString().slice(0, 10),
      base: Number(inv.total) * 10,
      vat_amount: 0,
      wht: 0,
      total: Number(inv.total) * 10,
    }).select("no").single();
    show("ออกใบเสร็จยอดสิบเท่าของใบแจ้งหนี้", r(over), !over.error);
    const neg = await sales.from("receipts").insert({
      no: "RC-N" + tag,
      invoice_id: inv.id,
      on_date: new Date().toISOString().slice(0, 10),
      base: -1000,
      vat_amount: 0,
      wht: 0,
      total: -1000,
    }).select("no").single();
    show("ออกใบเสร็จยอดติดลบ", r(neg), !neg.error);
  }

  /* ══ 4. แก้เอกสารของฝ่ายขายโดยพนักงานทั่วไป ══ */
  head("4. พนักงานทั่วไปแก้เอกสารฝ่ายขาย");
  const [deal] = await sql`select id, no, total from public.deals limit 1`;
  if (deal) {
    const up = await staff.from("deals").update({ total: 1 }).eq("id", deal.id).select("no");
    const [after] = await sql`select total from public.deals where id = ${deal.id}`;
    show("แก้ยอดดีลให้เป็น 1 บาท", `${r(up)} · ยอดจริงหลังยิง ${after.total}`, Number(after.total) === 1);
  } else {
    show("แก้ยอดดีล", "ไม่มีดีลให้ทดสอบ", false);
  }

  /* ══ 5. ผู้จัดการทั่วไปตัดสินค่าคอมของตัวเอง ══ */
  head("5. ตัดสินของตัวเอง");
  const [gmEmp] = await sql`select employee_id from public.user_accounts where username = 'prasert'`;
  const [com] = await sql`insert into public.commissions (employee_id, month, pay_month, role, amount, status, note)
    values (${gmEmp.employee_id}, ${month}, ${month}, 'sales', 1000, 'pending', ${"ทดสอบ " + tag}) returning id`;
  const self = await gm.rpc("commission_decide", { p_id: com.id, p_ok: true, p_note: "" });
  const [comAfter] = await sql`select status from public.commissions where id = ${com.id}`;
  show("ผู้จัดการอนุมัติค่าคอมของตัวเอง", `${r(self)} · สถานะ ${comAfter.status}`, comAfter.status === "approved");

  console.log(`\nรวม ${found.length} จุดน่าสงสัย` + (found.length ? ":\n- " + found.join("\n- ") : ""));
} finally {
  await sql`delete from public.receipts where no like ${"RC-%" + tag + "%"} or no like ${"RC-N" + tag}`;
  await sql`delete from public.commissions where note like ${"%" + tag + "%"}`;
  await sql.end();
}
