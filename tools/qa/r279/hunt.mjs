/*
 * ล่าบัครอบที่ 279 — เน้นการชนกันของคำสั่งพร้อมกัน (race) และการนับองค์ประชุม
 *
 * รันบนสแตกในเครื่องเท่านั้น · ไม่มีชื่อจริง ไม่มีตัวเลขเงินจริง ไม่มีกุญแจในไฟล์
 *   node tools/qa/r279/hunt.mjs
 */
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { localStack } from "../r277/local-stack.mjs";

const { api: API, db: DB, anon: ANON } = localStack();
const PASS = "maz1234";
const sql = postgres(DB, { max: 4, prepare: false, onnotice: () => {} });

const found = [];
const show = (name, detail, suspicious) => {
  console.log(`  ${suspicious ? "น่าสงสัย" : "ปกติ   "}  ${name} · ${detail}`);
  if (suspicious) found.push(name);
};
const head = (t) => console.log(`\n── ${t} ──`);
const rid = (n = 5) => Math.random().toString(36).slice(2, 2 + n);

async function login(username) {
  const [row] = await sql`select u.email from auth.users u
    join public.user_accounts a on a.user_id = u.id where a.username = ${username}`;
  const sb = createClient(API, ANON, { auth: { persistSession: false } });
  const { error } = await sb.auth.signInWithPassword({ email: row.email, password: PASS });
  if (error) throw new Error(`ล็อกอิน ${username} ไม่ได้ · ${error.message}`);
  return sb;
}
const tag = "R279-" + rid();

try {
  /* ══ 1. ตอบรับใบเสนอราคาพร้อมกันสองครั้ง ══ */
  head("1. ตอบรับใบเสนอราคาซ้อนกัน (accept_quotation)");
  const sales1 = await login("chananchida");
  const sales2 = await login("chananchida");
  /* ลองสามรอบ — การชนกันไม่ได้เกิดทุกครั้ง */
  let worst = 0, worstJobs = 0, answers = "";
  for (let i = 0; i < 3; i++) {
    const code = tag + "-" + i;
    const [cus] = await sql`insert into public.customers (code, name, status)
      values (${"LEAD-" + code}, ${"ลูกค้าทดสอบ " + code}, 'รอนัดหมาย') returning id`;
    const qno = "QT-" + code;
    const [q] = await sql`insert into public.quotations (no, customer_id, issued, valid_until, status, amount, service, buyer_type)
      values (${qno}, ${cus.id}, current_date, (current_date + 30)::date, 'ส่งแล้ว', 1000, ${"งานทดสอบ"}, 'juristic') returning id`;
    const both = await Promise.all([
      sales1.rpc("accept_quotation", { p_no: qno, p_scope: "ทดสอบ", p_delivery: null, p_job_owner: "" }),
      sales2.rpc("accept_quotation", { p_no: qno, p_scope: "ทดสอบ", p_delivery: null, p_job_owner: "" }),
    ]);
    const deals = await sql`select no from public.deals where quotation_id = ${q.id}`;
    const jobs = await sql`select j.no from public.job_orders j join public.deals d on d.id = j.deal_id where d.quotation_id = ${q.id}`;
    worst = Math.max(worst, deals.length);
    worstJobs = Math.max(worstJobs, jobs.length);
    answers += (i ? " | " : "") + both.map((x) => JSON.stringify(x.data?.ok ?? x.data?.reason ?? x.error?.message?.slice(0, 30))).join("+");
  }
  show(
    "ใบเสนอราคาหนึ่งใบกลายเป็นดีลกี่ใบ (สามรอบ)",
    `มากสุด ดีล ${worst} ใบ · ใบสั่งงาน ${worstJobs} ใบ · ตอบ ${answers}`,
    worst > 1 || worstJobs > 1,
  );

  /* ══ 2. องค์ประชุมตรวจงาน ══ */
  head("2. นับคนตรวจงาน (task_review)");
  const pm = await login("chanikan");
  const emps = await sql`select e.emp_no, a.username from public.employees e
    join public.user_accounts a on a.employee_id = e.id
    where a.username in ('kamonchanok','nattarika')`;
  const [pj] = await sql`select id, pj from public.projects limit 1`;
  const [task] = await sql`insert into public.project_tasks (project_id, idx, name, status, whos, reviewers, pct)
    values (${pj.id}, 9279, ${"งานทดสอบ " + tag}, 'sent', ${sql.array([emps[0].emp_no])},
            ${sql.array(emps.map((e) => e.emp_no))}, 90) returning id`;
  const r1 = await pm.rpc("task_review", { p_task: task.id, p_ok: true, p_note: "" });
  const [afterPm] = await sql`select status from public.project_tasks where id = ${task.id}`;
  const rev1 = await (await login(emps[0].username)).rpc("task_review", { p_task: task.id, p_ok: true, p_note: "" });
  const [afterOne] = await sql`select status from public.project_tasks where id = ${task.id}`;
  const rows = await sql`select who from public.task_reviews where task_id = ${task.id}`;
  /* รอบที่ 281 เปลี่ยนกติกา: ต้องครบทุกคนที่ตั้งไว้ และเสียงของฝ่ายเจ้าของงานไม่นับ */
  show(
    "ผู้จัดการเซ็นเองแล้วนับเป็นหนึ่งเสียงในสองเสียง (แก้แล้วรอบ 281)",
    `หลังผู้จัดการ=${afterPm.status} · หลังคนตรวจคนแรก=${afterOne.status} · ผู้เซ็น ${rows.length} คน (ต้องการ 2) · ตอบ ${JSON.stringify(r1.data)} / ${JSON.stringify(rev1.data)}`,
    afterOne.status === "done" && !rows.some((r) => r.who === emps[1].emp_no),
  );

  /* ══ 3. ยื่นใบลาวันเดียวกันพร้อมกัน (เขียนตารางตรงเหมือนหน้าเว็บ) ══ */
  head("3. ยื่นใบลาซ้อนวันเดียวกันพร้อมกัน");
  await sql`delete from public.leave_requests where reason like ${"%" + tag + "%"}`;
  const st1 = await login("kamonchanok");
  const st2 = await login("kamonchanok");
  const [acc1] = await sql`select employee_id from public.user_accounts where username = 'kamonchanok'`;
  const [wd] = await sql`select d::date d from public.workdays_in((current_date + 60)::date, (current_date + 120)::date) d where not exists (select 1 from public.leave_requests l where l.employee_id = (select employee_id from public.user_accounts where username = 'kamonchanok') and d between l.from_date and l.to_date) limit 1`;
  const day = new Date(wd.d).toISOString().slice(0, 10);
  const leaveRow = {
    employee_id: acc1.employee_id,
    leave_type: "ลากิจ",
    from_date: day,
    to_date: day,
    days: 1,
    reason: "ทดสอบ " + tag,
    approver_role: "gm",
    filed_by: acc1.employee_id,
  };
  const two = await Promise.all([
    st1.from("leave_requests").insert(leaveRow).select("no").single(),
    st2.from("leave_requests").insert(leaveRow).select("no").single(),
  ]);
  const lv = await sql`select no, status from public.leave_requests where reason like ${"%" + tag + "%"}`;
  show(
    "ใบลาวันเดียวกันยื่นพร้อมกันสองครั้ง",
    `ได้ ${lv.length} ใบ · ตอบ ${two.map((x) => x.error?.message?.slice(0, 40) ?? x.data?.no).join(" / ")}`,
    lv.length > 1,
  );

  /* ══ 4. ขอโอทีช่วงเดียวกันพร้อมกัน ══ */
  head("4. ขอโอทีช่วงเดียวกันพร้อมกัน");
  await sql`delete from public.ot_requests where reason like ${"%" + tag + "%"}`;
  const otRow = {
    employee_id: acc1.employee_id,
    work_date: day,
    start_min: 1080,
    end_min: 1200,
    hours: 2,
    reason: "ทดสอบ " + tag,
    approver_role: "gm",
    filed_by: acc1.employee_id,
  };
  const twoOt = await Promise.all([
    st1.from("ot_requests").insert(otRow).select("no").single(),
    st2.from("ot_requests").insert(otRow).select("no").single(),
  ]);
  const ot = await sql`select no from public.ot_requests where reason like ${"%" + tag + "%"}`;
  show(
    "ใบโอทีช่วงเดียวกันยื่นพร้อมกันสองครั้ง",
    `ได้ ${ot.length} ใบ · ตอบ ${twoOt.map((x) => x.error?.message?.slice(0, 40) ?? x.data?.no).join(" / ")}`,
    ot.length > 1,
  );

  /* ══ 5. ค่าตั้งค่าส่วนตัวก้อนใหญ่ ══ */
  head("5. ค่าตั้งค่าส่วนตัวขนาดใหญ่ (pref_set)");
  const big = { x: "ก".repeat(400000) };
  const pf = await st1.rpc("pref_set", { p_key: "maz-erp.botnav.v1", p_value: big });
  const [sz] = await sql`select coalesce(max(pg_column_size(value)), 0) n from public.user_prefs where key = 'maz-erp.botnav.v1'`;
  show("ยัดค่าตั้งค่าส่วนตัว 1.2 MB", `ตอบ ${JSON.stringify(pf.data ?? pf.error?.message)} · เก็บจริง ${sz.n} ไบต์`, pf.data === true && Number(sz.n) > 100000);
  await sql`delete from public.user_prefs where key = 'maz-erp.botnav.v1' and pg_column_size(value) > 100000`;

  /* ══ 6. ตอกบัตรพร้อมกันสองเครื่อง ══ */
  head("6. ตอกบัตรพร้อมกันสองเครื่อง");
  await sql`delete from public.punches where note like ${"%" + tag + "%"}`;
  /* พิกัดอ่านจากฐานข้อมูลตอนรัน — ไม่ฝังที่ตั้งบริษัทไว้ในไฟล์ */
  const [area] = await sql`select lat, lng from public.work_areas where active limit 1`;
  const pArgs = { p_type: "in", p_lat: Number(area.lat), p_lng: Number(area.lng), p_acc: 10, p_note: "ทดสอบ " + tag };
  const twoP = await Promise.all([st1.rpc("clock_punch", pArgs), st2.rpc("clock_punch", pArgs)]);
  const pn = await sql`select id from public.punches where note like ${"%" + tag + "%"}`;
  show(
    "ตอกเข้างานพร้อมกันสองครั้ง",
    `ได้ ${pn.length} แถว · ตอบ ${twoP.map((x) => JSON.stringify(x.data?.ok ?? x.data?.reason ?? x.error?.message)).join(" / ")}`,
    pn.length > 1,
  );
  await sql`delete from public.punches where note like ${"%" + tag + "%"}`;

  /* ══ 7. ถอนคำอนุมัติใบเบิกย้อนรอบที่ปิดแล้ว ══ */
  head("7. ถอนคำอนุมัติใบเบิกย้อนรอบ (undo_decision expense)");
  const [lock] = await sql`select public.payroll_locked_until() d`;
  /* undo_decision ของใบเบิกไม่ได้ส่งวันที่เข้าด่านรอบจ่าย แต่ปิดรอบแล้ว close_payrun
     ประทับ paid_in ให้ใบที่อนุมัติทุกใบ จึงถูกกันด้วย already_paid อีกชั้น
     ที่หลุดได้คือใบที่ "ปฏิเสธ" ในรอบที่ปิดแล้ว — ถอนกลับเป็นรออนุมัติได้
     แต่ขออนุมัติต่อไม่ได้ (decide_request กัน period_closed) จึงเป็นใบค้างเปล่า ๆ */
  const stuck = await sql`select count(*)::int n from public.expense_claims c
    where c.status = 'rejected' and c.paid_in is null
      and (c.month || '-01')::date <= coalesce(public.payroll_locked_until(), '1900-01-01'::date)`;
  show(
    "ใบเบิกที่ปฏิเสธในรอบปิดแล้วถอนกลับได้ (ค้างเป็นใบรออนุมัติที่อนุมัติต่อไม่ได้)",
    `ล็อกถึง ${lock.d ? new Date(lock.d).toISOString().slice(0, 10) : "—"} · ใบที่เข้าเงื่อนไขนี้ ${stuck[0].n} ใบ`,
    false,
  );

  /* ══ สรุป ══ */
  console.log(`\nรวม ${found.length} จุดน่าสงสัย` + (found.length ? ":\n- " + found.join("\n- ") : ""));
} finally {
  await sql`delete from public.job_orders where deal_id in (select d.id from public.deals d join public.quotations q on q.id = d.quotation_id where q.no like ${"QT-" + tag + "%"})`;
  await sql`delete from public.projects where deal_id in (select d.id from public.deals d join public.quotations q on q.id = d.quotation_id where q.no like ${"QT-" + tag + "%"})`;
  await sql`delete from public.deals where quotation_id in (select id from public.quotations where no like ${"QT-" + tag + "%"})`;
  await sql`delete from public.quotations where no like ${"QT-" + tag + "%"}`;
  await sql`delete from public.customer_changes where customer_id in (select id from public.customers where code like ${"LEAD-" + tag + "%"})`;
  await sql`delete from public.customers where code like ${"LEAD-" + tag + "%"}`;
  await sql`delete from public.project_tasks where name like ${"%" + tag + "%"}`;
  await sql`delete from public.leave_requests where reason like ${"%" + tag + "%"}`;
  await sql`delete from public.ot_requests where reason like ${"%" + tag + "%"}`;
  await sql`delete from public.punches where note like ${"%" + tag + "%"}`;
  await sql.end();
}
