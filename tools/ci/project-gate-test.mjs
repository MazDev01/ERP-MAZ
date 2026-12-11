#!/usr/bin/env node
/*
 * ชุดทดสอบ "ปิดโปรเจคต้องงานครบ และงานเข้ากล่องเมื่อรับเงินงวดแรกครบจริง" (#41 · รอบที่ 304)
 *
 *   node tools/ci/project-gate-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: กฎ "งานเสร็จครบจึงปิดได้" อยู่ในหน้าเว็บ · ฝ่ายโครงการ insert กล่องงาน/โปรเจคให้ดีลที่ยังไม่จ่ายได้ตรง ๆ
 * และงานเข้ากล่องด้วยคำสั่งจากเบราว์เซอร์หลังรับเงินเท่านั้น แท็บปิดคืองานหาย
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม และเขียวกับโค้ดใหม่
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน ไม่เหลืออะไรในฐานข้อมูล
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(58)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};

/* ทำในฐานะผู้ใช้คนนั้น — คืน "ทำได้" / ผลของคอลัมน์เดียว / "ถูกกัน:<code>" */
async function asUser(tx, userId, stmt) {
  try {
    let out = "ทำได้";
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`);
      const r = await sp.unsafe(stmt);
      if (r.length && Object.keys(r[0]).length === 1) {
        const v = Object.values(r[0])[0];
        out = typeof v === "object" ? v : String(v);
      }
      await sp.unsafe(`reset role`);
      await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
    });
    return out;
  } catch (e) {
    return "ถูกกัน:" + (e.code ?? "-");
  }
}

const rnd = () => Math.random().toString(36).slice(2, 8).toUpperCase();

try {
  await sql.begin(async (tx) => {
    const who = async (role) => (await tx`select a.user_id, a.employee_id, e.emp_no
        from public.user_accounts a join public.employees e on e.id = a.employee_id
       where a.status = 'active' and ${role} = any(a.roles) order by a.username limit 1`)[0];
    const pm = await who("pm");
    const acc = await who("acc");
    const staff = await who("maid");
    if (!pm || !acc || !staff) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชี pm/acc/พนักงานทั่วไปให้ทดสอบ");

    /* ดีลหนึ่งใบพร้อมใบแจ้งหนี้งวดแรก ยอด 10,000 + VAT 700 */
    const mkDeal = async () => {
      const [c] = await tx`insert into public.customers (code, name, contact, phone, address)
        values (${"CUS-T-" + rnd()}, 'ลูกค้าทดสอบกล่องงาน', 'คุณติดต่อ', '', 'ที่อยู่ทดสอบ') returning id`;
      const [q] = await tx`insert into public.quotations (no, customer_id, service, issued, valid_until, amount, terms)
        values (${"QT-T-" + rnd()}, ${c.id}, 'dm', '2026-11-01', '2026-12-01', 10000, 'มัดจำ 50%') returning id, no`;
      const [d] = await tx`insert into public.deals (no, customer_id, quotation_id, total, scope, start_on, delivery)
        values (${"DL-T-" + rnd()}, ${c.id}, ${q.id}, 10700, '<p>ดูแลเพจรายเดือน</p>', '2027-01-04', '2027-03-31')
        returning id, no, customer_id`;
      const [i] = await tx`insert into public.invoices (no, deal_id, seq, issue, due, base, vat, total, outstanding)
        values (${"IV-T-" + rnd()}, ${d.id}, 1, '2026-12-01', '2026-12-15', 10000, 700, 10700, 10700) returning id, no`;
      return { d, i, q };
    };
    const pay = (inv, amount) => asUser(tx, acc.user_id,
      `insert into public.payments (invoice_id, on_date, received) values ('${inv}', '2026-12-10', ${amount})`);
    const inboxOf = async (inv) => tx`select * from public.project_inbox where invoice_id = ${inv}`;

    /* ── 1. ปิดโปรเจค ── */
    const [pj] = await tx`insert into public.projects (pj, name, pm, pm_id)
      values (${"PJ-T-" + rnd()}, 'ปิดโปรเจค', ${pm.emp_no}, ${pm.employee_id}) returning id`;
    await tx`insert into public.project_tasks (project_id, idx, name, status) values
      (${pj.id}, 0, 'ใบเสร็จแล้ว', 'done'), (${pj.id}, 1, 'ใบค้าง', 'todo')`;
    const close = () => asUser(tx, pm.user_id, `update public.projects set status = 'done' where id = '${pj.id}'`);
    check("ปิดโปรเจคทั้งที่งานยังค้าง", await close(), "ถูกกัน:23514");
    await tx`update public.project_tasks set status = 'wait' where project_id = ${pj.id} and idx = 1`;
    check("ใบที่ยังรอลูกค้าตรวจนับว่าค้าง", await close(), "ถูกกัน:23514");
    await tx`update public.project_tasks set status = 'done' where project_id = ${pj.id} and idx = 1`;
    check("งานเสร็จครบแล้วปิดได้", await close(), "ทำได้");

    /* ── 2. สร้างกล่องงาน/โปรเจคตรง ๆ ไม่ได้ ── */
    const unpaid = await mkDeal();
    check("ฝ่ายโครงการ insert กล่องงานให้ดีลที่ยังไม่จ่าย",
      await asUser(tx, pm.user_id, `insert into public.project_inbox (deal_id, invoice_id, cus)
        values ('${unpaid.d.id}', '${unpaid.i.id}', 'ยังไม่จ่าย')`), "ถูกกัน:42501");
    check("ฝ่ายโครงการ insert โปรเจคให้ดีลที่ยังไม่จ่าย",
      await asUser(tx, pm.user_id, `insert into public.projects (pj, deal_id, name)
        values ('PJ-X-${rnd()}', '${unpaid.d.id}', 'ยังไม่จ่าย')`), "ถูกกัน:42501");
    /* deal_id มีสองด่าน ด่านเจ้าของค่าคอม (รอบที่ 301, P0001) ทำงานก่อนตามลำดับชื่อ trigger
       invoice_id มีด่านของรอบนี้ด่านเดียว จึงเช็คแยก */
    check("สวมดีลที่ยังไม่จ่ายใส่โปรเจคที่มีอยู่",
      await asUser(tx, pm.user_id, `update public.projects set deal_id = '${unpaid.d.id}' where id = '${pj.id}'`),
      "ถูกกัน:P0001");
    check("สวมใบแจ้งหนี้ที่ยังไม่จ่ายใส่โปรเจคที่มีอยู่",
      await asUser(tx, pm.user_id, `update public.projects set invoice_id = '${unpaid.i.id}' where id = '${pj.id}'`),
      "ถูกกัน:42501");

    /* ── 3. รับเงินครบ = งานเข้ากล่องเอง ── */
    const a = await mkDeal();
    check("ฝ่ายบัญชีรับเงินบางส่วนได้", await pay(a.i.id, 5000), "ทำได้");
    check("จ่ายไม่ครบ งานยังไม่เข้ากล่อง", (await inboxOf(a.i.id)).length, 0);
    check("รับส่วนที่เหลือ", await pay(a.i.id, 5700), "ทำได้");
    const [job] = await inboxOf(a.i.id);
    check("จ่ายครบแล้วงานเข้ากล่องโดยไม่ต้องมีเบราว์เซอร์สั่ง", job ? "เข้า" : "ไม่เข้า", "เข้า");
    check("ผูกกับดีลถูกใบ", job?.deal_id === a.d.id, true);
    check("ผูกกับลูกค้าถูกราย", job?.customer_id === a.d.customer_id, true);
    check("ยอดมาจากดีล", Number(job?.net), 10700);
    check("ประเภทบริการและเลขใบเสนอราคามาจากฐานข้อมูล", `${job?.service}/${job?.quo === a.q.no}`, "dm/true");
    check("ออกเลขโปรเจคให้แล้ว", Boolean(job?.pj), true);
    /* หน้าเว็บรับเงินเกินยอดไม่ได้แล้ว (รอบที่ 303) จึงใส่รายการซ้ำในนามระบบ */
    await tx`insert into public.payments (invoice_id, on_date, received) values (${a.i.id}, '2026-12-10', 1)`;
    check("รับเงินซ้ำไม่เกิดงานซ้ำ", (await inboxOf(a.i.id)).length, 1);

    /* ── 4. ไม่พึ่งยอดค้างบนใบแจ้งหนี้ (จะถูกคิดก่อนหรือหลังก็ได้) ── */
    await tx.savepoint(async (sp) => {
      await sp`alter table public.payments disable trigger payments_sync_balance`;
      const b = await mkDeal();
      await pay(b.i.id, 10700);
      const [inv] = await sp`select outstanding from public.invoices where id = ${b.i.id}`;
      check("(ฉาก) ช่องยอดค้างยังไม่ถูกคิด", Number(inv.outstanding), 10700);
      check("ยอดค้างยังไม่ถูกคิด งานก็เข้ากล่อง", (await inboxOf(b.i.id)).length, 1);

      const c = await mkDeal();
      await sp`update public.invoices set outstanding = 0 where id = ${c.i.id}`;
      await pay(c.i.id, 100);
      check("ช่องยอดค้างบอก 0 แต่เงินไม่ครบ งานไม่เข้ากล่อง", (await inboxOf(c.i.id)).length, 0);
      check("สั่ง pm_inbox_add ตอนเงินไม่ครบก็ไม่ได้",
        (await asUser(tx, acc.user_id,
          `select public.pm_inbox_add('{"bill":"${c.i.no}","deal":"${c.d.no}","seq":1}'::jsonb)`)).reason,
        "not_paid");
      await sp`alter table public.payments enable trigger payments_sync_balance`;
    });

    /* ── 5. เบราว์เซอร์ตามมาเติมรายละเอียดแผน ── */
    const add = await asUser(tx, acc.user_id, `select public.pm_inbox_add('${JSON.stringify({
      bill: a.i.no, deal: a.d.no, seq: 1, service: "dm",
      phases: [{ name: "คอนเทนต์", tasks: ["ร่าง"] }], proposal: { no: "PS-1", round: 1 },
    })}'::jsonb)`);
    check("pm_inbox_add ตามหลังได้ ไม่สร้างซ้ำ", `${add.ok}/${add.dup}`, "true/true");
    const [full] = await inboxOf(a.i.id);
    check("เฟสกับข้อเสนอถูกเติมลงงานเดิม", `${full.phases?.length}/${full.proposal?.no}`, "1/PS-1");

    /* ── 6. เปิดโปรเจคผ่านฟังก์ชันเท่านั้น ── */
    const create = (user, body) =>
      asUser(tx, user.user_id, `select public.pm_project_create('${JSON.stringify(body)}'::jsonb)`);
    check("พนักงานทั่วไปเปิดโปรเจคไม่ได้", (await create(staff, { pj: full.pj })).reason, "denied");
    check("เลขที่ไม่มีในกล่องงาน เปิดไม่ได้", (await create(pm, { pj: "PJ-ไม่มี" })).reason, "not_in_inbox");
    /* ทุกงวดใช้เลขใบแจ้งหนี้เดียวกัน (รอบที่ 117) โปรเจคต้องผูกกับใบของงวดแรก (#32) */
    const [second] = await tx`insert into public.invoices (no, deal_id, seq, issue, due, base, vat, total, outstanding)
      values (${a.i.no}, ${a.d.id}, 2, '2026-12-11', '2026-12-25', 100, 7, 107, 107) returning id`;
    await pay(second.id, 107);
    check("รับเงินงวด 2 ไม่เปิดงานใหม่",
      (await tx`select id from public.project_inbox where deal_id = ${a.d.id}`).length, 1);
    const made = await create(pm, { pj: full.pj, name: "โปรเจคจากกล่อง", cus: "ลูกค้า", tone: "a", phases: [] });
    check("เปิดโปรเจคจากงานในกล่องได้", made.ok, true);
    const [p] = await tx`select deal_id, invoice_id, net, status from public.projects where pj = ${full.pj}`;
    check("โปรเจคได้ดีลและใบแจ้งหนี้จากกล่อง", p?.deal_id === a.d.id && p?.invoice_id === a.i.id, true);
    check("ยอดโปรเจคมาจากดีล", Number(p?.net), 10700);
    check("เปิดซ้ำจากงานเดิมไม่ได้", (await create(pm, { pj: full.pj })).ok, false);
    const own = await create(pm, { pj: "", name: "งานภายใน", cus: "", tone: "a", phases: [], deal: unpaid.d.no });
    check("โปรเจคที่ตั้งเองยังเปิดได้", own.ok, true);
    const [o] = await tx`select deal_id, invoice_id from public.projects where id = ${own.id}`;
    check("โปรเจคที่ตั้งเองไม่ผูกดีล", `${o?.deal_id}/${o?.invoice_id}`, "null/null");

    /* ── 7. ยกเลิกแล้วไม่เข้ากล่อง ──
       ใบที่ยกเลิกมียอดค้าง 0 (รอบที่ 303) ใบที่จ่ายบางส่วนแล้วถูกยกเลิกจึงต้องไม่ถูกนับว่าจ่ายครบ */
    const addInbox = (x) => asUser(tx, acc.user_id,
      `select public.pm_inbox_add('{"bill":"${x.i.no}","deal":"${x.d.no}","seq":1}'::jsonb)`);
    const cancelDeal = (x) => tx`update public.deals
      set status = 'ยกเลิก', cancel_at = now(), cancel_why = 'ทดสอบ' where id = ${x.d.id}`;

    const gone = await mkDeal();
    await pay(gone.i.id, 5000);
    await cancelDeal(gone);
    const [dead] = await tx`select status, outstanding from public.invoices where id = ${gone.i.id}`;
    check("(ฉาก) จ่ายบางส่วนแล้วยกเลิก ยอดค้างเป็น 0", `${dead.status}/${Number(dead.outstanding)}`, "cancelled/0");
    check("pm_inbox_add ไม่รับใบที่ถูกยกเลิก", (await addInbox(gone)).reason, "invoice_cancelled");
    check("ใบที่ถูกยกเลิกไม่มีงานในกล่อง", (await inboxOf(gone.i.id)).length, 0);

    /* ใบถูกยกเลิกโดยดีลยังอยู่ — ต้องดูที่ตัวใบด้วย ไม่ใช่ดูแต่ดีล */
    const only = await mkDeal();
    await pay(only.i.id, 5000);
    await tx`update public.invoices set status = 'cancelled', outstanding = 0, cancel_why = 'ทดสอบ'
      where id = ${only.i.id}`;
    check("ใบยกเลิกแต่ดีลยังอยู่ ก็ไม่รับ", (await addInbox(only)).reason, "invoice_cancelled");
    await tx`insert into public.payments (invoice_id, on_date, received) values (${only.i.id}, '2026-12-10', 5700)`;
    check("เงินเข้าใบที่ยกเลิกแล้วก็ไม่เปิดงาน", (await inboxOf(only.i.id)).length, 0);

    /* จ่ายครบก่อนแล้วดีลถูกยกเลิก — ใบยังเป็นใบที่จ่ายแล้ว แต่ไม่มีงานให้ทำ */
    const late = await mkDeal();
    await tx`alter table public.payments disable trigger payments_to_pm_inbox`;
    await pay(late.i.id, 10700);
    await tx`alter table public.payments enable trigger payments_to_pm_inbox`;
    await cancelDeal(late);
    check("ดีลถูกยกเลิกหลังจ่ายครบ ก็ไม่เปิดงาน", (await addInbox(late)).reason, "invoice_cancelled");

    throw new Error("ROLLBACK");
  });
} catch (e) {
  if (!String(e.message).includes("ROLLBACK")) {
    console.error("ล้มกลางคัน →", e.message);
    failed += 1;
  }
} finally {
  await sql.end();
}

console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
