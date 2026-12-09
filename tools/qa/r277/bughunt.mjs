/*
 * ล่าบั๊ก — ลองเคสขอบที่คนทำงานจริงเจอ แล้วรายงานสิ่งที่ "ดูไม่ถูก"
 * ไม่ตัดสินว่าผ่าน/ตก แต่บอกว่าได้อะไรกลับมา เพื่อเอาไปไล่ต่อ
 */
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { localStack } from "./local-stack.mjs";

const { api: API, db: DB, anon: ANON } = localStack();
const sql = postgres(DB, { max: 1, prepare: false, onnotice: () => {} });
const PASS = "maz1234";
const S = {};

const login = async (u) => {
  if (S[u]) return S[u];
  const [r] = await sql`select x.email from auth.users x
    join public.user_accounts a on a.user_id = x.id where a.username = ${u}`;
  const sb = createClient(API, ANON, { auth: { persistSession: false } });
  const { error } = await sb.auth.signInWithPassword({ email: r.email, password: PASS });
  if (error) throw new Error(`${u}: ${error.message}`);
  S[u] = sb;
  return sb;
};

const notes = [];
const show = (name, got, suspect) => {
  const line = `${suspect ? "น่าสงสัย" : "ปกติ   "}  ${name} → ${got}`;
  console.log("  " + line);
  if (suspect) notes.push(`${name} → ${got}`);
};
const head = (t) => console.log(`\n── ${t} ──`);
const short = (x) => (typeof x === "string" ? x : JSON.stringify(x))?.slice(0, 110);
const err = (r) => r.error?.message ?? r.data?.reason ?? null;

const iso = (d) => d.toISOString().slice(0, 10);
const day = (n) => iso(new Date(Date.now() + n * 86400000));
const workday = async (n) => {
  const [r] = await sql`select d::date d from public.workdays_in(${day(n)}::date, ${day(n + 25)}::date) d limit 1`;
  return iso(new Date(r.d));
};

try {
  await sql`delete from public.leave_requests where reason like 'ล่าบั๊ก%'`;
  await sql`delete from public.ot_requests where reason like 'ล่าบั๊ก%'`;
  await sql`delete from public.expense_claims where month in ('2026-07','2026-06','2030-01')`;

  const staff = await login("kamonchanok");
  const hr = await login("paweena");
  const sales = await login("chananchida");
  const [me] = await sql`select employee_id from public.user_accounts where username = 'kamonchanok'`;
  const emp = me.employee_id;
  const leave = (o) =>
    staff.from("leave_requests").insert({
      employee_id: emp,
      leave_type: "ลากิจ",
      reason: `ล่าบั๊ก ${Math.random().toString(36).slice(2, 7)}`,
      approver_role: "gm",
      filed_by: emp,
      ...o,
    }).select("id, no, days, status").single();

  head("1. ใบลา — วันที่แปลก ๆ");
  const far = await leave({ from_date: "2099-12-31", to_date: "2099-12-31", days: 1 });
  show("ลาวันที่ปี 2099", err(far) ?? `รับไว้ (${far.data?.no})`, !err(far));
  const past = await leave({ from_date: "2020-01-02", to_date: "2020-01-02", days: 1 });
  show("ลาย้อนหลังไปปี 2020", err(past) ?? `รับไว้ (${past.data?.no})`, !err(past));
  const longRange = await leave({ from_date: await workday(5), to_date: day(400), days: 1 });
  show("ลายาว 400 วันแต่แจ้งว่า 1 วัน", err(longRange) ?? `รับไว้ days=${longRange.data?.days}`, !err(longRange));
  const negDays = await leave({ from_date: await workday(6), to_date: await workday(6), days: -5 });
  show("ลาจำนวนวันติดลบ", err(negDays) ?? `รับไว้ days=${negDays.data?.days}`, !err(negDays));
  const zeroDays = await leave({ from_date: await workday(7), to_date: await workday(7), days: 0 });
  show("ลา 0 วัน", err(zeroDays) ?? "รับไว้", !err(zeroDays));
  const huge = await leave({ from_date: await workday(8), to_date: await workday(8), days: 9999 });
  show("ลา 9999 วันในวันเดียว", err(huge) ?? `รับไว้ days=${huge.data?.days}`, !err(huge));

  head("2. ใบลา — ซ้อนกันและโควตา");
  const d1 = await workday(11);
  await leave({ from_date: d1, to_date: d1, days: 1 });
  const a2 = await leave({ from_date: d1, to_date: d1, days: 1 });
  show("ยื่นใบลาวันเดียวกันสองใบ", err(a2) ?? "รับไว้ทั้งสองใบ", !err(a2));
  const [quota] = await sql`select public.leave_quota(${emp}, 'ลากิจ', 2569) q`;
  const over = await leave({ from_date: await workday(13), to_date: await workday(13), days: Number(quota.q ?? 3) + 50 });
  show(`ลาเกินโควตา (โควตา ${quota.q})`, err(over) ?? `รับไว้ days=${over.data?.days}`, !err(over));

  head("3. ใบโอที");
  const ot = (o) =>
    staff.from("ot_requests").insert({
      employee_id: emp, work_date: o.date, start_min: o.s, end_min: o.e, hours: o.h,
      reason: `ล่าบั๊ก ${Math.random().toString(36).slice(2, 7)}`, approver_role: "ceo", filed_by: emp,
    }).select("id, no, hours").single();
  const back = await ot({ date: await workday(3), s: 1200, e: 1080, h: 2 });
  show("โอทีเวลาเลิกก่อนเวลาเริ่ม", err(back) ?? `รับไว้ (${back.data?.no})`, !err(back));
  const negHours = await ot({ date: await workday(4), s: 1080, e: 1200, h: -4 });
  show("โอทีชั่วโมงติดลบ", err(negHours) ?? `รับไว้ hours=${negHours.data?.hours}`, !err(negHours));
  const bigHours = await ot({ date: await workday(5), s: 1080, e: 1200, h: 48 });
  show("โอที 48 ชั่วโมงในวันเดียว", err(bigHours) ?? `รับไว้ hours=${bigHours.data?.hours}`, !err(bigHours));
  const mismatch = await ot({ date: await workday(6), s: 1080, e: 1140, h: 8 });
  show("ช่วงเวลา 1 ชม. แต่แจ้ง 8 ชม.", err(mismatch) ?? `รับไว้ hours=${mismatch.data?.hours}`, !err(mismatch));

  head("4. ใบเบิก");
  const claim = (month, fuel, other = []) =>
    staff.rpc("file_claim", { p_month: month, p_plate: "ทดสอบ", p_fuel: fuel, p_other: other, p_income: [] });
  const future = await claim("2030-01", [{ date: "2030-01-05", place: "ก", work: "ข", km: 10, note: "" }]);
  show("ยื่นใบเบิกของเดือนปี 2030", future.data?.ok ? `รับไว้ (${future.data.no})` : short(err(future)), !!future.data?.ok);
  const negKm = await claim("2026-07", [{ date: "2026-07-05", place: "ก", work: "ข", km: -500, note: "" }]);
  show("ใบเบิกระยะทางติดลบ", negKm.data?.ok ? "รับไว้" : short(err(negKm)), !!negKm.data?.ok);
  const negMoney = await claim("2026-06", [{ date: "2026-06-05", place: "ก", work: "ข", km: 5, note: "" }],
    [{ date: "2026-06-05", kind: "ค่าเดินทาง", amount: -99999, note: "" }]);
  show("ใบเบิกยอดเงินติดลบ", negMoney.data?.ok ? "รับไว้" : short(err(negMoney)), !!negMoney.data?.ok);

  head("5. ข้อความและอักขระ");
  const longText = "ก".repeat(20000);
  const bigReason = await leave({ from_date: await workday(15), to_date: await workday(15), days: 1, reason: longText });
  show("เหตุผลยาว 20,000 ตัวอักษร", err(bigReason) ?? `รับไว้ (เก็บจริง ${(await sql`select length(reason) n from public.leave_requests where id=${bigReason.data.id}`)[0].n} ตัว)`, !err(bigReason));
  const emoji = await leave({ from_date: await workday(16), to_date: await workday(16), days: 1, reason: "ล่าบั๊ก 🎉👨‍👩‍👧‍👦 ðŸ™‚ <script>alert(1)</script>" });
  show("เหตุผลมี emoji และแท็ก script", err(emoji) ?? "รับไว้", false);
  if (!err(emoji)) {
    const [row] = await sql`select reason from public.leave_requests where id = ${emoji.data.id}`;
    show("  เก็บแท็ก script ไว้ดิบ ๆ ไหม", row.reason.includes("<script>") ? "เก็บดิบ" : "ถูกล้าง", row.reason.includes("<script>"));
  }

  head("6. รอบเวลาและเงินเดือน");
  const closeTwice1 = await hr.rpc("close_period", { p_month: "2026-05", p_group: "month", p_sum: {} });
  const closeTwice2 = await hr.rpc("close_period", { p_month: "2026-05", p_group: "month", p_sum: {} });
  show("ปิดรอบเดือนเดิมสองครั้ง", `ครั้งแรก ${short(closeTwice1.data ?? err(closeTwice1))} · ครั้งสอง ${short(closeTwice2.data ?? err(closeTwice2))}`, false);
  const closedMonth = await hr.rpc("hr_record_leave", {
    p_employee: emp, p_type: "ลาป่วย", p_from: "2026-05-04", p_to: "2026-05-04", p_days: 1, p_why: "ล่าบั๊ก ย้อนเข้ารอบที่ปิดแล้ว",
  });
  show("บันทึกการลาย้อนเข้ารอบที่ปิดไปแล้ว", short(closedMonth.data ?? err(closedMonth)), closedMonth.data?.ok === true);
  const badMonth = await hr.rpc("payroll_lines", { p_month: "ไม่ใช่เดือน", p_commission: {}, p_absent: {} });
  show("คำนวณเงินเดือนด้วยเดือนที่ไม่ใช่เดือน", badMonth.error ? short(badMonth.error.message) : `ได้ ${badMonth.data?.length} แถว`, !badMonth.error);

  head("7. ฝ่ายขาย");
  const code = `BUG-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const c1 = await sales.from("customers").insert({ code, name: "ลูกค้าล่าบั๊ก" }).select("id").single();
  const c2 = await sales.from("customers").insert({ code, name: "ลูกค้าล่าบั๊ก ซ้ำรหัส" });
  show("สร้างลูกค้ารหัสซ้ำ", c2.error ? "ถูกปฏิเสธ" : "รับไว้ซ้ำสองราย", !c2.error);
  const emptyName = await sales.from("customers").insert({ code: code + "X", name: "" });
  show("สร้างลูกค้าชื่อว่าง", emptyName.error ? "ถูกปฏิเสธ" : "รับไว้", !emptyName.error);
  if (c1.data?.id) {
    const dealNo = `BUGDL-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    await sales.from("deals").insert({ no: dealNo, customer_id: c1.data.id });
    const dup = await sales.from("deals").insert({ no: dealNo, customer_id: c1.data.id });
    show("เปิดดีลเลขซ้ำ", dup.error ? "ถูกปฏิเสธ" : "รับไว้ซ้ำสองดีล", !dup.error);
  }

  head("8. ลงเวลา");
  const p1 = await staff.rpc("clock_punch", { p_type: "in", p_lat: 18.78, p_lng: 98.99, p_acc: 10, p_note: "" });
  const p2 = await staff.rpc("clock_punch", { p_type: "in", p_lat: 18.78, p_lng: 98.99, p_acc: 10, p_note: "" });
  show("ตอกเข้างานซ้ำสองครั้งติดกัน", short(p2.data ?? err(p2)), p2.data?.ok === true && p1.data?.ok === true);
  const far2 = await staff.rpc("clock_punch", { p_type: "in", p_lat: 13.75, p_lng: 100.5, p_acc: 10, p_note: "" });
  show("ตอกเข้างานจากกรุงเทพ (นอกพื้นที่)", short(far2.data ?? err(far2)), false);
  const fake = await staff.rpc("clock_punch", { p_type: "in", p_lat: 18.78, p_lng: 98.99, p_acc: 99999, p_note: "" });
  show("ตอกเข้างานโดยแจ้งความแม่นยำ 99999 ม.", short(fake.data ?? err(fake)), fake.data?.ok === true);

  console.log(`\n═══ จบการล่า · จุดที่ต้องไล่ต่อ ${notes.length} จุด ═══`);
  notes.forEach((n, i) => console.log(` ${i + 1}. ${n}`));
} catch (e) {
  console.error("ล้มกลางทาง ·", e.message);
  process.exitCode = 1;
} finally {
  await sql.end();
}
