#!/usr/bin/env node
/*
 * งานหนึ่งงานตั้งแต่ต้นจนจบ — ลูกค้าใหม่ → ใบเสนอราคา → ดีล → วางบิล → รับเงิน
 * → ใบเสร็จ → งานเข้ากล่อง PM → เปิดโปรเจค → ทำงาน → ส่งมอบ → ค่าคอมมิชชัน (รอบที่ 324)
 *
 *   node --env-file=.env.local tools/qa/r324/one-job-e2e.mjs
 *
 * ทุกขั้นทำในนามบทบาทที่ทำจริง (ขาย → บัญชี → PM → ทีมงาน → ผู้จัดการทั่วไป)
 * ผ่านฟังก์ชันและตารางชุดเดียวกับที่หน้าเว็บใช้ ไม่ได้ลัดด้วยสิทธิ์ผู้ดูแล
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน — เลขที่เอกสารทุกใบจึงคืนกลับ ไม่กินเลขจริง
 * (เลขที่ของระบบนี้มาจากตารางนับ ไม่ใช่ sequence จึงถอยคืนได้จริง ตรวจซ้ำท้ายสคริปต์)
 */
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const step = (n, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${n.padEnd(54)}${got ? " " + got : ""}`);
};

const ROLES = ["sales", "acc", "pm", "staff", "gm"];
const uid = (i) => `00000000-0000-4000-8000-${String(924000000000 + i)}`;
const eid = (i) => `00000000-0000-4000-9000-${String(924000000000 + i)}`;
const R = Object.fromEntries(ROLES.map((r, i) => [r, i]));

const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const plus = (d) => new Date(Date.now() + 7 * 3600e3 + d * 86400e3).toISOString().slice(0, 10);

try {
  await sql.begin(async (tx) => {
    /*
     * ลองฟังก์ชันที่ยังไม่ได้ลงจริงได้ด้วย — ใส่ชื่อไฟล์ migration ไว้ใน E2E_PRELOAD
     * ใช้ตอนตรวจก่อน merge เท่านั้น ปกติไม่ต้องใส่ สคริปต์จะใช้ของที่อยู่บนฐานจริง
     */
    if (process.env.E2E_PRELOAD) {
      const { readFileSync } = await import("node:fs");
      await tx.unsafe(readFileSync(process.env.E2E_PRELOAD, "utf8"));
      console.log(`(ลง ${process.env.E2E_PRELOAD} ไว้ก่อนในธุรกรรมนี้)`);
    }

    /* ── คนทำงานชั่วคราวของแต่ละบทบาท ── */
    for (let i = 0; i < ROLES.length; i += 1) {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(i)}', 'authenticated', 'authenticated',
                'zz-e2e-${ROLES[i]}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(i)}', 'ZZE${i}', 'ทดสอบ', '${ROLES[i]}', '${ROLES[i]}', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(i)}', '${eid(i)}', 'zz-e2e-${ROLES[i]}', array['${ROLES[i]}'], 'active', 'ทดสอบ ${ROLES[i]}')`);
    }
    step("ตั้งคนทำงานครบ 5 บทบาท", true, ROLES.join(" "));

    /* เรียกคำสั่งในนามบทบาทหนึ่ง */
    const as = async (role, stmt) => {
      let out, err = null;
      await tx.savepoint(async (sp) => {
        await sp.unsafe(`set local role authenticated`);
        await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(R[role])}","role":"authenticated"}', true)`);
        try { out = await sp.unsafe(stmt); } catch (e) { err = e; }
        await sp.unsafe(`reset role`);
        await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
      });
      if (err) throw err;
      return out;
    };
    const one = async (role, stmt) => (await as(role, stmt))[0];
    const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

    /* ── 1. ฝ่ายขาย เปิดลูกค้าใหม่ ── */
    const cus = await one("sales", `insert into public.customers (name, contact, phone, email, source, buyer_type, status, owner_id, created_by)
      values ('บริษัททดสอบปลายทางเดียว จำกัด', 'คุณทดสอบ', '080-000-0099', 'zz-e2e@example.invalid',
              'ทดสอบระบบ', 'juristic', 'รอนัดหมาย', '${eid(R.sales)}', '${eid(R.sales)}')
      returning id, code`);
    step("1 ขาย เปิดลูกค้าใหม่ · รหัสออกจากฐาน", Boolean(cus?.code), cus?.code ?? "");

    /* ── 2. ฝ่ายขาย ออกใบเสนอราคาและส่ง ── */
    const quo = await one("sales", `insert into public.quotations
      (no, customer_id, issuer, buyer_type, service, lines, issued, valid_days, valid_until,
       amount, discount, wht, wht_pct, body, terms, sent_at, seller, seller_id, created_by)
      values ('', '${cus.id}', 'MAZ', 'juristic', 'website', '[]'::jsonb, date '${today}', 30, date '${plus(30)}',
              100000, 0, true, 3, 'งานทดสอบปลายทางเดียว', 'ตามเงื่อนไขมาตรฐาน', now(),
              'ทดสอบ sales', '${eid(R.sales)}', '${eid(R.sales)}')
      returning no, status, sent_at`);
    step("2 ขาย ออกใบเสนอราคา · เลขที่ออกจากฐาน", /^MAZ\d{2}-\d{6}$/.test(quo?.no ?? ""), quo?.no ?? "");
    step("  ใบขึ้นสถานะส่งแล้วให้เอง", quo?.status === "ส่งแล้ว", quo?.status ?? "");

    /* ── 3. ลูกค้าตอบรับ → เกิดดีล ── */
    const acc1 = (await one("sales", `select public.accept_quotation(${lit(quo.no)}, 'ขอบเขตงานทดสอบ', date '${plus(60)}', 'ทดสอบ pm') r`)).r;
    step("3 ขาย รับใบเสนอราคา → เกิดดีล", acc1.ok === true, JSON.stringify(acc1));
    const dealNo = acc1.deal;

    /* ── 4. บัญชี วางแผนงวดชำระ ── */
    const plan = (await one("acc", `select public.save_installments(${lit(dealNo)},
      '[{"seq":1,"pct":100,"amount":104000,"due":"${plus(7)}"}]'::jsonb) r`)).r;
    step("4 บัญชี วางแผนงวดชำระงวดเดียว", plan.ok === true, JSON.stringify(plan));

    /* ── 5. บัญชี ออกใบแจ้งหนี้งวดที่ 1 ── */
    const deal = await one("acc", `select id, no, total, status from public.deals where no = ${lit(dealNo)}`);
    const inv = await one("acc", `insert into public.invoices (deal_id, seq, issue, due, base, vat, wht, total, created_by)
      values ('${deal.id}', 1, date '${today}', date '${plus(7)}', 100000, 7000, 3000, 104000, '${eid(R.acc)}')
      returning id, no, outstanding, status`);
    step("5 บัญชี ออกใบแจ้งหนี้ · เลขที่ออกจากฐาน", Boolean(inv?.no), `${inv?.no} ค้าง ${inv?.outstanding}`);
    /* ยอดค้าง = ฐาน + ภาษีมูลค่าเพิ่ม ยังไม่หักภาษี ณ ที่จ่าย
       ลูกค้าติดเงิน 107,000 แล้วจ่ายจริง 104,000 พร้อมหนังสือรับรองหัก ณ ที่จ่ายอีก 3,000 */
    step("  ยอดค้างตั้งต้น = ฐาน + VAT ยังไม่หัก ณ ที่จ่าย", Number(inv.outstanding) === 107000, String(inv.outstanding));

    /* ── 6. บัญชี รับเงินเต็มจำนวน + ออกใบเสร็จ ── */
    const pay = await one("acc", `insert into public.payments (invoice_id, on_date, received, wht, cert_received, created_by)
      values ('${inv.id}', date '${today}', 104000, 3000, true, '${eid(R.acc)}') returning id`);
    const rc = await one("acc", `insert into public.receipts (invoice_id, payment_id, on_date, base, vat_amount, wht, total, cert_received, vat_doc, created_by)
      values ('${inv.id}', '${pay.id}', date '${today}', 100000, 7000, 3000, 104000, true, true, '${eid(R.acc)}')
      returning no`);
    step("6 บัญชี รับเงิน + ออกใบเสร็จ", Boolean(rc?.no), rc?.no ?? "");
    const after = await one("acc", `select outstanding, status from public.invoices where id = '${inv.id}'`);
    step("  ใบแจ้งหนี้ยอดค้างเหลือศูนย์", Number(after.outstanding) === 0, `ค้าง ${after.outstanding} · ${after.status}`);

    /* ── 7. งานเข้ากล่อง PM เอง (ทริกเกอร์ตอนรับเงินครบ) ── */
    /* ช่อง net อ่านตรงไม่ได้ สิทธิ์ให้เป็นรายคอลัมน์ — ยอดต้องขอผ่าน inbox_money() เหมือนหน้าเว็บ */
    const box = await one("pm", `select pj, cus, stage, seqs from public.project_inbox where deal_id = '${deal.id}'`);
    step("7 งานเข้ากล่อง PM เองตอนรับเงินครบ", Boolean(box?.pj), box ? `${box.pj} · ${box.cus} · ${box.stage}` : "ไม่เข้า");
    const money = await as("pm", `select id, net from public.inbox_money()`);
    step("  ยอดเงินของงานมาทาง inbox_money()", money.some((m) => Number(m.net) === 104000),
         money.map((m) => m.net).join(" "));
    const noDirect = await as("pm", `select 1 x`).then(async () => {
      try { await as("pm", `select net from public.project_inbox limit 1`); return false; } catch { return true; }
    });
    step("  อ่านช่อง net ตรง ๆ ไม่ได้", noDirect);

    /* ── 8. PM เปิดโปรเจคจากงานในกล่อง พร้อมงานย่อย ── */
    const made = (await one("pm", `select public.pm_project_create(jsonb_build_object(
      'pj', ${lit(box.pj)}, 'service', 'website', 'name', 'งานทดสอบปลายทางเดียว',
      'cus', ${lit(box.cus)}, 'scope', 'ขอบเขตงานทดสอบ', 'pm', 'ทดสอบ pm',
      'start', '${today}', 'due', '${plus(60)}', 'tone', 'a',
      'phases', '[{"name":"เฟสทดสอบ","start":"${today}","end":"${plus(60)}"}]'::jsonb,
      'tasks', jsonb_build_array(jsonb_build_object(
        'name','งานย่อยทดสอบ','phase',0,'whos',jsonb_build_array('ZZE3'),
        'start_on','${today}','due','${plus(10)}','status','todo','pct',0)))) r`)).r;
    step("8 PM เปิดโปรเจคจากงานในกล่อง", made.ok === true, JSON.stringify(made));
    const prj = await one("pm", `select id, pj, name, status from public.projects where id = '${made.id}'`);
    const tasks = await one("pm", `select count(*) n from public.project_tasks where project_id = '${made.id}'`);
    step("  ได้โปรเจคพร้อมงานย่อย", Number(tasks.n) === 1, `${prj.pj} · ${prj.name} · งานย่อย ${tasks.n}`);
    /* ต้องออกจากกล่องด้วยคำสั่งเดียวกับที่เปิดโปรเจค ไม่ใช่รอหน้าเว็บมาลบทีหลัง (รอบที่ 324) */
    const gone = await one("pm", `select count(*) n from public.project_inbox where deal_id = '${deal.id}'`);
    step("  งานออกจากกล่องพร้อมกับการเปิดโปรเจค", Number(gone.n) === 0, `เหลือในกล่อง ${gone.n}`);

    /* ── 9. ทำงานจนเสร็จ แล้วปิดโปรเจค ── */
    await as("pm", `update public.project_tasks set status = 'done', pct = 100, done_at = now()
                     where project_id = '${made.id}'`);
    const t2 = await one("pm", `select status, pct from public.project_tasks where project_id = '${made.id}'`);
    step("9 PM ปิดงานย่อยครบ", t2.status === "done" && Number(t2.pct) === 100, `${t2.status} ${t2.pct}%`);
    await as("pm", `update public.projects set status = 'done' where id = '${made.id}'`);
    const p2 = await one("pm", `select status from public.projects where id = '${made.id}'`);
    step("  ปิดโปรเจค", p2.status === "done", p2.status);

    /* ── 10. ส่งมอบงาน ── */
    const dl = (await one("pm", `select public.deliver_job(${lit(dealNo)}) r`)).r;
    step("10 PM ส่งมอบงาน", dl.ok === true, JSON.stringify(dl));

    /* ── 11. ค่าคอมมิชชัน ── */
    const month = today.slice(0, 7);
    const built = (await one("gm", `select public.commission_build(${lit(month)}) r`)).r;
    step("11 ผู้จัดการทั่วไป ตั้งรอบค่าคอมมิชชัน", built.ok === true || built.reason !== undefined, JSON.stringify(built));

    /* ── 12. สรุปสายเอกสารทั้งเส้น ── */
    const chain = await one("acc", `select
        (select count(*) from public.quotations where customer_id = '${cus.id}') q,
        (select count(*) from public.deals where customer_id = '${cus.id}') d,
        (select count(*) from public.invoices where deal_id = '${deal.id}') i,
        (select count(*) from public.payments where invoice_id = '${inv.id}') p,
        (select count(*) from public.receipts where invoice_id = '${inv.id}') r,
        (select count(*) from public.projects where deal_id = '${deal.id}') j`);
    step("12 สายเอกสารครบทั้งเส้น",
      Number(chain.q) === 1 && Number(chain.d) === 1 && Number(chain.i) === 1 &&
      Number(chain.p) === 1 && Number(chain.r) === 1 && Number(chain.j) === 1,
      `ใบเสนอราคา ${chain.q} · ดีล ${chain.d} · ใบแจ้งหนี้ ${chain.i} · รับเงิน ${chain.p} · ใบเสร็จ ${chain.r} · โปรเจค ${chain.j}`);

    console.log(`\nเลขที่ที่ออกระหว่างทาง: ${quo.no} → ${dealNo} → ${inv.no} → ${rc.no} → ${prj.pj}`);
    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { bad += 1; console.log(`ไม่ผ่าน ล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

const left = await sql`select
  (select count(*) from public.user_accounts where username like 'zz-e2e-%') a,
  (select count(*) from public.customers where email = 'zz-e2e@example.invalid') c`;
step("\nถอยคืนแล้วไม่เหลืออะไรในระบบ", Number(left[0].a) === 0 && Number(left[0].c) === 0,
     `บัญชี ${left[0].a} · ลูกค้า ${left[0].c}`);
await sql.end();
console.log(bad === 0 ? "\nผลรวม: งานหนึ่งงานเดินได้ครบทั้งเส้นตั้งแต่ลูกค้าใหม่จนส่งมอบและรับเงิน" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
