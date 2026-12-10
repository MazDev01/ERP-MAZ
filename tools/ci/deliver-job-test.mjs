#!/usr/bin/env node
/*
 * จุดแดงดีลใหม่ ใบสั่งงานส่งมอบ และเจ้าของใบสั่งงาน (รอบที่ 303 · #51)
 *
 *   node tools/ci/deliver-job-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ของเดิมหน้าเว็บอัปเดตตารางตรง สิทธิ์ไม่ถึงจึงโดน 0 แถวโดยไม่มีข้อผิดพลาด
 * บัญชีล้างจุดแดงไม่ได้ PM ปิดงานแล้วใบสั่งงานไม่ขึ้นส่งมอบ และทุกใบสั่งงานเป็นของคนเดียวกันหมด
 */
import { loadApp } from "./lib-fake-supabase.mjs";
import { as, check, connect, EMP, finish, newDeal, reply, rolledBack, WHO } from "./lib-sales-scene.mjs";

const sql = connect();

await rolledBack(sql, async (tx) => {
  const deal = await newDeal(tx);
  const call = async (who, expr) => reply(await as(tx, who, `select public.${expr} r`));
  const job = async () => (await tx`select status, owner, owner_id from public.job_orders where no = ${deal.jobNo}`)[0];

  /* ── เจ้าของใบสั่งงาน = คนขายของใบเสนอราคา ไม่มีก็ผู้ดูแลลูกค้า ── */
  check("เจ้าของใบสั่งงานเป็นคนจริงของดีล", (await job()).owner, "ขาย ทดสอบ");
  check("และชี้ไปที่พนักงานคนนั้น", (await job()).owner_id, EMP(4));

  /* ── จุดแดงดีลใหม่ ── */
  await tx`update public.deals set acc_seen = false where id = ${deal.id}`;
  check("ฝ่ายโครงการกดล้างจุดแดงของบัญชีไม่ได้", (await call(WHO.pm, "mark_deals_seen()")).ok, false);
  const seen = await call(WHO.acc, "mark_deals_seen()");
  check("บัญชีล้างจุดแดงได้", seen.ok && seen.n > 0, true);
  check("ดีลถูกจดว่าเห็นแล้วจริง", (await tx`select acc_seen from public.deals where id = ${deal.id}`)[0].acc_seen, true);

  /* ── ส่งมอบใบสั่งงาน ── */
  const deliver = (who) => call(who, `deliver_job('${deal.no}')`);
  check("ยังไม่มีโปรเจคที่ปิด ส่งมอบไม่ได้", (await deliver(WHO.pm)).ok, false);
  /* ดีลหนึ่งมีโปรเจคที่ผูกดีลและยังใช้งานได้ใบเดียว (รอบที่ 301)
     ใบที่สองของฉากจึงเป็นโปรเจคเก่าที่ผูกกับใบแจ้งหนี้อย่างเดียว ซึ่ง deliver_job นับด้วย */
  const [inv] = await tx`insert into public.invoices (no, deal_id, seq, issue, due, base, vat, wht, total)
    values ('IV-QA303', ${deal.id}, 1, current_date, current_date + 7, 100000, 7000, 3000, 104000) returning id`;
  const open = async (dealId, invoiceId) => (await tx`insert into public.projects
    (pj, deal_id, invoice_id, service, name, cus, status)
    values ('', ${dealId}, ${invoiceId}, 'website', 'งาน 303', 'ลูกค้าทดสอบ 303', 'running') returning id`)[0].id;
  const first = await open(deal.id, null);
  const second = await open(null, inv.id);
  const close = (id) => as(tx, WHO.pm, `update public.projects set status = 'done' where id = '${id}'`);

  const closed = await close(first);
  if (closed.error) throw new Error("ปิดโปรเจคไม่ได้: " + closed.error);
  const early = await deliver(WHO.pm);
  check("ยังมีอีกโปรเจคทำอยู่ ใบสั่งงานยังไม่ส่งมอบ", `${early.ok}/${early.n}/${(await job()).status}`, "true/0/สร้างแล้ว");
  await close(second);
  check("ฝ่ายขายกดส่งมอบเองไม่ได้", (await deliver(WHO.sales)).ok, false);
  const done = await deliver(WHO.pm);
  check("PM ส่งมอบได้เมื่อโปรเจคปิดครบ", `${done.ok}/${done.n}/${(await job()).status}`, "true/1/ส่งมอบ");
  check("ลงบันทึกการใช้งาน",
    (await tx`select count(*)::int n from public.audit_log where action = 'deliver_job' and target = ${deal.id}`)[0].n, 1);
});

/* ── หน้าเว็บเรียกฟังก์ชันของฐานข้อมูล ไม่เขียนตารางเอง ── */
let deliverAnswer = { ok: true, n: 1 };
const app = loadApp({
  answer: (c) => {
    if (c.rpc === "deliver_job") return { data: deliverAnswer, error: null };
    if (c.rpc === "mark_deals_seen") return { data: { ok: false, reason: "denied" }, error: null };
    if (c.rpc) return { data: [], error: null };
    if (c.ops.some(([op]) => op === "maybeSingle" || op === "single")) return { data: { id: "p1" }, error: null };
    if (c.table === "projects" && c.ops.some(([op]) => op === "select")) {
      return {
        data: [{ id: "p1", pj: "PJ-1", status: "running", deals: { no: "DL-1" }, phases: [], work_cap: null }],
        error: null,
      };
    }
    return { data: [], error: null };
  },
});
const accApi = await app.load("lib/supabase/acc.ts");
check("ล้างจุดแดงไม่ผ่าน หน้าเว็บรู้", (await accApi.sbMarkDealsSeen()).ok, false);
check("ล้างจุดแดงไม่เขียนตารางดีลเอง", app.writes("deals").length, 0);

const pm = await app.load("lib/pm-store.ts");
for (let i = 0; i < 100 && pm.pmSnapshot().projects.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
check("ปิดงานจากหน้าโปรเจคสำเร็จ", (await pm.closeProject("PJ-1")).ok, true);
check("ปิดงานแล้วส่งมอบใบสั่งงานของดีลนั้น", app.rpcs("deliver_job")[0]?.args.p_deal, "DL-1");
check("ไม่เขียนตารางใบสั่งงานเอง", app.writes("job_orders").length, 0);

deliverAnswer = { ok: false, reason: "denied" };
for (let i = 0; i < 100 && pm.pmSnapshot().projects.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
check("ส่งมอบใบสั่งงานไม่ผ่าน ต้องไม่เงียบ", (await pm.closeProject("PJ-1")).ok, false);

await sql.end();
finish("จุดแดง ส่งมอบ และเจ้าของใบสั่งงาน");
