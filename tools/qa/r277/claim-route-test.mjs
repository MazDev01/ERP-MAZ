/*
 * ชุด B — ทดสอบหน้าอนุมัติของรอบ 272 บนสแตกในเครื่อง (ไม่แตะของจริง)
 *
 * จำลองของจริง: บทบาทเดียวมีหลายคน เดือนเดียวกันมีใบหลายใบ
 * เดินตามเส้นทางเดียวกับที่หน้าเว็บเดิน (supabase-js + RPC ชุดเดียวกัน)
 */
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { localStack } from "./local-stack.mjs";

const { api: API, db: DB, anon: ANON, service: SERVICE } = localStack();
const PASS = "maz1234";
const MONTH = "2026-10";

/* คอลัมน์ชุดเดียวกับ COLS ใน src/lib/supabase/expense.ts */
const COLS =
  "id, no, employee_id, month, status, plate, decision_note, decided_at, decided_by_name, paid_in," +
  " undone_at, undone_why, submitted_at, approver_role," +
  " expense_fuel_rows (id, on_date, place, work, km, note, sort)," +
  " expense_other_rows (id, on_date, kind, amount, note, sort)," +
  " expense_income_rows (id, item, amount, deal_no, sort)";

const sql = postgres(DB, { max: 1, prepare: false, onnotice: () => {} });
const admin = createClient(API, SERVICE, { auth: { persistSession: false } });

let pass = 0;
let fail = 0;
const ok = (name, good, got) => {
  if (good) {
    pass++;
    console.log(`  ผ่าน  ${name}`);
  } else {
    fail++;
    console.log(`  ตก    ${name}${got === undefined ? "" : ` · ได้ ${JSON.stringify(got)}`}`);
  }
};

async function asUser(username) {
  const [row] = await sql`select u.email from auth.users u
    join public.user_accounts a on a.user_id = u.id where a.username = ${username}`;
  const sb = createClient(API, ANON, { auth: { persistSession: false } });
  const { error } = await sb.auth.signInWithPassword({ email: row.email, password: PASS });
  if (error) throw new Error(`ล็อกอิน ${username} ไม่ได้ · ${error.message}`);
  return sb;
}

const fileClaim = (sb, fuel, other = []) =>
  sb.rpc("file_claim", {
    p_month: MONTH,
    p_plate: "ทะเบียนทดสอบ",
    p_fuel: fuel,
    p_other: other,
    p_income: [],
  });

const claimsSeenBy = async (sb) => {
  const { data, error } = await sb
    .from("expense_claims")
    .select(COLS)
    .neq("status", "draft")
    .order("month", { ascending: false })
    .limit(2000);
  if (error) throw new Error(error.message);
  return data ?? [];
};

const decide = (sb, id, good, note) =>
  sb.rpc("decide_request", { p_kind: "expense", p_id: id, p_ok: good, p_note: note, p_hours: null });

try {
  /* ล้างใบของเดือนที่ใช้ทดสอบ ให้รันซ้ำได้ */
  await sql`delete from public.expense_claims where month = ${MONTH}`;

  /* ── เตรียม: ให้พนักงานขายคนที่สองมีบัญชีด้วย ── */
  const [second] = await sql`select id, emp_no from public.employees
    where pos_key = 'sales' and status = 'active' and emp_no = 'T14'`;
  const mail = "t14@maz.local";
  let secondUser = (await sql`select user_id from public.user_accounts where username = 'sales2'`)[0];
  if (!secondUser) {
    const { data, error } = await admin.auth.admin.createUser({
      email: mail,
      password: PASS,
      email_confirm: true,
    });
    if (error) throw new Error(error.message);
    await sql`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
      values (${data.user.id}, ${second.id}, 'sales2', array['sales'], 'active', 'ขายคนที่สอง')`;
    secondUser = { user_id: data.user.id };
  }
  console.log("เตรียมข้อมูล · พนักงานขายสองคน บทบาทเดียวกัน เดือนเดียวกัน\n");

  /* ── 1. สองคนยื่นใบเบิกเดือนเดียวกัน ── */
  console.log("1. พนักงานขายสองคนยื่นใบเบิกเดือนเดียวกัน");
  const a = await asUser("chananchida");
  const b = await asUser("sales2");
  const ra = await fileClaim(a, [
    { date: `${MONTH}-03`, place: "ลูกค้า ก", work: "ส่งของ", km: 12, note: "" },
  ]);
  const rb = await fileClaim(b, [
    { date: `${MONTH}-04`, place: "ลูกค้า ข", work: "ส่งของ", km: 20, note: "" },
  ]);
  ok("คนที่หนึ่งยื่นได้", ra.data?.ok === true, ra.data ?? ra.error?.message);
  ok("คนที่สองยื่นได้", rb.data?.ok === true, rb.data ?? rb.error?.message);
  ok("เลขที่ใบไม่ซ้ำกัน", ra.data?.no && rb.data?.no && ra.data.no !== rb.data.no, [
    ra.data?.no,
    rb.data?.no,
  ]);

  /* ── 2. หน้าอนุมัติของ gm เห็นทั้งสองใบ แยกกันได้ ── */
  console.log("\n2. หน้าอนุมัติของผู้จัดการทั่วไป");
  const gm = await asUser("prasert");
  const seen = (await claimsSeenBy(gm)).filter((r) => r.month === MONTH);
  ok("เห็นใบของเดือนนี้สองใบ", seen.length === 2, seen.length);
  ok(
    "ทุกใบมีรหัสใบจริงติดมาด้วย",
    seen.every((r) => typeof r.id === "string" && r.id.length > 10),
  );
  ok(
    "ทุกใบมีสายอนุมัติที่ใบจดไว้ = gm",
    seen.every((r) => r.approver_role === "gm"),
    seen.map((r) => r.approver_role),
  );
  ok("รหัสใบสองใบไม่ซ้ำกัน", seen[0]?.id !== seen[1]?.id);

  /* ── 3. อนุมัติใบของคนที่หนึ่ง ต้องไม่ไปโดนใบของคนที่สอง ── */
  console.log("\n3. กดอนุมัติใบของคนที่หนึ่ง (จุดที่รอบ 272 แก้)");
  const mineA = seen.find((r) => r.no === ra.data.no);
  const mineB = seen.find((r) => r.no === rb.data.no);
  const d = await decide(gm, mineA.id, true, "อนุมัติ (ทดสอบ)");
  ok("กดอนุมัติแล้วฐานข้อมูลรับ", d.data?.ok === true, d.data ?? d.error?.message);
  const after = (await claimsSeenBy(gm)).filter((r) => r.month === MONTH);
  const aAfter = after.find((r) => r.id === mineA.id);
  const bAfter = after.find((r) => r.id === mineB.id);
  ok("ใบของคนที่หนึ่งเปลี่ยนเป็นอนุมัติแล้ว", aAfter?.status === "approved", aAfter?.status);
  ok("ใบของคนที่สองยังรออนุมัติเหมือนเดิม", bAfter?.status === "pending", bAfter?.status);

  /* ── 4. ของเดิมที่เคยพัง: ชี้ใบด้วย บทบาท+เดือน ── */
  console.log("\n4. วิธีเก่า (บทบาท + เดือน) ชี้ได้ใบเดียวจากสองใบ — ยืนยันว่าทำไมต้องแก้");
  const rows = await sql`select id from public.expense_claims
    where month = ${MONTH} and status <> 'draft' order by submitted_at`;
  ok("เดือนเดียวบทบาทเดียวมีมากกว่าหนึ่งใบจริง", rows.length >= 2, rows.length);

  /* ── 5. ใบที่ชนิดค่าใช้จ่ายขยับสายอนุมัติขึ้นผู้บริหาร ── */
  console.log("\n5. ใบที่ชนิดค่าใช้จ่ายขยับสายอนุมัติขึ้นผู้บริหาร");
  await sql`insert into public.expense_kind_routes (kind, approver) values ('ค่ารับรองลูกค้า', 'ceo')
    on conflict (kind) do update set approver = 'ceo'`;
  const c = await asUser("kamonchanok"); /* staff — ปกติไปถึง gm */
  const rc = await fileClaim(
    c,
    [{ date: `${MONTH}-05`, place: "ร้านอาหาร", work: "พาลูกค้า", km: 5, note: "" }],
    [{ date: `${MONTH}-05`, kind: "ค่ารับรองลูกค้า", amount: 1200, note: "" }],
  );
  ok("ยื่นใบที่มีค่ารับรองลูกค้าได้", rc.data?.ok === true, rc.data ?? rc.error?.message);
  const [stamped] = await sql`select id, approver_role, status from public.expense_claims
    where no = ${rc.data?.no ?? ""}`;
  ok("ใบถูกประทับสายอนุมัติเป็น ceo", stamped?.approver_role === "ceo", stamped?.approver_role);

  const gmTry = await decide(gm, stamped.id, true, "ลองอนุมัติทั้งที่ไม่ใช่สายของตัวเอง");
  ok(
    "ผู้จัดการทั่วไปกดอนุมัติใบนี้ไม่ได้",
    gmTry.data?.ok !== true,
    gmTry.data ?? gmTry.error?.message,
  );
  const ceo = await asUser("thanakorn");
  const ceoSee = (await claimsSeenBy(ceo)).find((r) => r.id === stamped.id);
  ok("ผู้บริหารเห็นใบนี้ในรายการ", !!ceoSee);
  ok("ใบที่ผู้บริหารเห็นบอกสายอนุมัติเป็น ceo", ceoSee?.approver_role === "ceo", ceoSee?.approver_role);
  const ceoDo = await decide(ceo, stamped.id, true, "อนุมัติ (ทดสอบ)");
  ok("ผู้บริหารกดอนุมัติได้", ceoDo.data?.ok === true, ceoDo.data ?? ceoDo.error?.message);

  /* ── 6. ผู้ยื่นเห็นสถานะของใบตัวเอง ── */
  console.log("\n6. ผู้ยื่นกลับมาดูใบของตัวเอง");
  const mineOfA = (await claimsSeenBy(a)).filter((r) => r.month === MONTH);
  ok("คนที่หนึ่งเห็นใบของตัวเองใบเดียว", mineOfA.length === 1, mineOfA.length);
  ok("และสถานะเป็นอนุมัติแล้ว", mineOfA[0]?.status === "approved", mineOfA[0]?.status);
  const mineOfB = (await claimsSeenBy(b)).filter((r) => r.month === MONTH);
  ok("คนที่สองเห็นใบของตัวเองยังรออนุมัติ", mineOfB[0]?.status === "pending", mineOfB[0]?.status);

  console.log(`\nสรุป · ผ่าน ${pass} · ตก ${fail}`);
  process.exitCode = fail ? 1 : 0;
} catch (e) {
  console.error("ชุดทดสอบล้ม ·", e.message);
  process.exitCode = 1;
} finally {
  /* เก็บกวาดบัญชีทดสอบ ไม่งั้นชุดตรวจสายอนุมัติจะเห็นบัญชีแปลกปลอม */
  try {
    const [s2] = await sql`select user_id from public.user_accounts where username = 'sales2'`;
    if (s2) {
      await sql`delete from public.user_accounts where username = 'sales2'`;
      await admin.auth.admin.deleteUser(s2.user_id);
    }
  } catch {
    /* ล้างไม่ได้ก็ไม่เป็นไร ชุดทดสอบถัดไปสร้างทับเอง */
  }
  await sql.end();
}
