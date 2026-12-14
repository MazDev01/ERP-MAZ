#!/usr/bin/env node
/*
 * รับชำระเงินและออกใบเสร็จ — ด่านของเงินที่เข้าบริษัท (รอบที่ 332)
 *
 *   node --env-file=.env.local tools/qa/r332/money-receive-e2e.mjs
 *   MONEY_PRELOAD=supabase/migrations/xxxx.sql node --env-file=.env.local tools/qa/r332/money-receive-e2e.mjs
 *
 * รอบที่ 324 ไล่สายงานตั้งแต่ขายจนวางบิล รอบนี้ไล่ต่อที่ตัวเงินเข้า
 * ซึ่งแก้ไม่ได้ย้อนไม่ได้ และเป็นตัวเลขที่ไปโผล่ในงบ
 *
 * ด่านที่ต้องมี: จ่ายเกินยอดไม่ได้ · แก้ยอดที่บันทึกแล้วไม่ได้ · ลบทิ้งไม่ได้
 * ใบที่ยกเลิกแล้วรับเงินไม่ได้ · คนนอกฝ่ายบัญชีบันทึกเงินไม่ได้
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน เงินจริงบนระบบไม่ถูกแตะ
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)}${got ? " " + got : ""}`);
};

const ROLES = ["acc", "sales", "staff"];
const uid = (i) => `00000000-0000-4000-8000-${String(932000000000 + i)}`;
const eid = (i) => `00000000-0000-4000-9000-${String(932000000000 + i)}`;
const R = Object.fromEntries(ROLES.map((r, i) => [r, i]));

const BASE = 100000, VAT = 7000, FULL = BASE + VAT;

try {
  await sql.begin(async (tx) => {
    if (process.env.MONEY_PRELOAD) {
      await tx.unsafe(readFileSync(process.env.MONEY_PRELOAD, "utf8"));
      console.log(`(ลง ${process.env.MONEY_PRELOAD} ไว้ก่อนในธุรกรรมนี้)`);
    }

    for (let i = 0; i < ROLES.length; i += 1) {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(i)}', 'authenticated', 'authenticated',
                'zz-money-${ROLES[i]}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(i)}', 'ZZM${i}', 'ทดสอบ', '${ROLES[i]}', 'staff', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(i)}', '${eid(i)}', 'zz-money-${ROLES[i]}', array['${ROLES[i]}'], 'active', 'ทดสอบ ${ROLES[i]}')`);
    }
    ok("ตั้งคนทำงาน 3 บทบาท", true, ROLES.join(" "));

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

    /*
     * ── ตั้งใบแจ้งหนี้ขึ้นมาหนึ่งใบ ผ่านเส้นทางจริงทุกขั้น ──
     * เลขที่ใบแจ้งหนี้ออกโดยด่านของฐานข้อมูล ซึ่งทำงานเฉพาะกับผู้ใช้ที่ล็อกอิน
     * และต้องมีแผนงวดชำระรองรับ จึงต้องเดินตามทางเดียวกับหน้าเว็บ ไม่ใช่ยัดแถวเอง
     */
    const chain = async (tag, phone) => {
      const step1 = await as("sales", `insert into public.customers
        (name, contact, phone, buyer_type, status, owner_id, created_by)
        values ($1, 'คุณทดสอบ', $3, 'juristic', 'รอนัดหมาย', $2::uuid, $2::uuid)
        returning id`, [`บริษัททดสอบเงินเข้า ${tag} จำกัด`, eid(R.sales), phone]);
      if (step1.err) return { err: `เปิดลูกค้าไม่ได้ ${step1.err}` };
      const cust = step1[0].id;
      const step2 = await as("sales", `insert into public.quotations
        (no, customer_id, issuer, buyer_type, service, lines, issued, valid_days, valid_until,
         amount, discount, wht, wht_pct, body, terms, sent_at, seller, seller_id, created_by)
        values ('', $1::uuid, 'MAZ', 'juristic', 'website', '[]'::jsonb, current_date, 30, current_date + 30,
                ${BASE}, 0, false, 0, 'งานทดสอบเงินเข้า', 'ตามเงื่อนไขมาตรฐาน', now(),
                'ทดสอบ sales', $2::uuid, $2::uuid)
        returning no`, [cust, eid(R.sales)]);
      if (step2.err) return { err: `ออกใบเสนอราคาไม่ได้ ${step2.err}` };
      const quo = step2[0].no;
      const got = (await as("sales",
        `select public.accept_quotation($1, 'ขอบเขตงานทดสอบ', current_date + 60, 'ทดสอบ pm') r`, [quo]))[0].r;
      if (got.ok !== true) return { err: JSON.stringify(got) };
      const plan = (await as("acc", `select public.save_installments($1,
        jsonb_build_array(jsonb_build_object('seq', 1, 'pct', 100, 'amount', ${FULL},
          'due', to_char(current_date + 7, 'YYYY-MM-DD')))) r`, [got.deal]))[0].r;
      if (plan.ok !== true) return { err: JSON.stringify(plan) };
      const deal = (await as("acc", `select id from public.deals where no = $1`, [got.deal]))[0].id;
      const step5 = await as("acc", `insert into public.invoices
        (deal_id, seq, issue, due, base, vat, wht, total, created_by)
        values ($1::uuid, 1, current_date, current_date + 7, ${BASE}, ${VAT}, 0, ${FULL}, $2::uuid)
        returning id, no, outstanding`, [deal, eid(R.acc)]);
      if (step5.err) return { err: `ออกใบแจ้งหนี้ไม่ได้ ${step5.err}` };
      return { dealNo: got.deal, deal, inv: step5[0] };
    };

    const first = await chain("ก", "080-000-0096");
    ok("ตั้งใบแจ้งหนี้ผ่านเส้นทางจริงได้", !first.err, first.err ?? `${first.inv.no} ยอดคงค้าง ${first.inv.outstanding}`);
    if (first.err) throw new Error("__rollback__");
    const inv = first.inv;
    ok("ยอดคงค้างตั้งต้นเท่ากับยอดเต็มของใบ", Number(inv.outstanding) === FULL, `${inv.outstanding} เทียบกับ ${FULL}`);

    const payAs = (role, amount, wht = 0) => as(role, `insert into public.payments
      (invoice_id, on_date, received, wht, cert_received, created_by)
      values ($1::uuid, current_date, ${amount}, ${wht}, false, $2::uuid) returning id`, [inv.id, eid(R[role])]);

    /* ── ใครบันทึกเงินได้ ── */
    console.log("\n— ใครบันทึกเงินเข้าได้ —");
    for (const role of ["sales", "staff"]) {
      const got = await payAs(role, 1000);
      ok(`${role.padEnd(5)} บันทึกรับเงินไม่ได้`, Boolean(got.err), got.err ? "กันไว้" : "บันทึกผ่าน");
    }
    const seeOther = await as("sales", `select count(*) n from public.payments`);
    ok("ฝ่ายขายอ่านตารางเงินรับไม่ได้",
       Boolean(seeOther.err) || Number(seeOther[0].n) === 0,
       seeOther.err ? "กันไว้" : `เห็น ${seeOther[0].n} แถว`);

    /* ── จ่ายเกินยอด ── */
    console.log("\n— จ่ายเกินยอดคงค้าง —");
    const over = await payAs("acc", FULL + 1);
    ok("จ่ายเกินยอดเต็มของใบทีเดียวไม่ได้", Boolean(over.err) && /payment_over_invoice/.test(over.err), over.err ?? "บันทึกผ่าน");

    const neg = await payAs("acc", -5000);
    ok("บันทึกยอดติดลบไม่ได้", Boolean(neg.err), neg.err ?? "บันทึกผ่าน");

    /* ── จ่ายเป็นงวด ── */
    console.log("\n— จ่ายเป็นงวดจนครบ —");
    const p1 = await payAs("acc", 50000);
    ok("งวดแรก 50,000 บันทึกได้", !p1.err, p1.err ?? "บันทึกแล้ว");
    const bal1 = await tx.unsafe(`select outstanding, status from public.invoices where id = $1::uuid`, [inv.id]);
    ok("ยอดคงค้างลดลงตามที่รับจริง", Number(bal1[0].outstanding) === FULL - 50000,
       `${bal1[0].outstanding} เทียบกับ ${FULL - 50000}`);

    const over2 = await payAs("acc", FULL - 50000 + 1);
    ok("งวดถัดไปที่ทำให้ยอดรวมเกิน ถูกกัน", Boolean(over2.err) && /payment_over_invoice/.test(over2.err),
       over2.err ?? "บันทึกผ่าน");

    const p2 = await payAs("acc", FULL - 50000);
    ok("งวดสุดท้ายพอดียอด บันทึกได้", !p2.err, p2.err ?? "บันทึกแล้ว");
    const bal2 = await tx.unsafe(`select outstanding, status from public.invoices where id = $1::uuid`, [inv.id]);
    ok("จ่ายครบแล้วยอดคงค้างเป็นศูนย์", Number(bal2[0].outstanding) === 0, `${bal2[0].outstanding} · สถานะ ${bal2[0].status}`);

    const p3 = await payAs("acc", 1);
    ok("จ่ายครบแล้วรับเพิ่มอีกบาทเดียวไม่ได้", Boolean(p3.err) && /payment_over_invoice/.test(p3.err), p3.err ?? "บันทึกผ่าน");

    /* ── แก้ยอดที่บันทึกไปแล้ว ── */
    console.log("\n— แก้และลบรายการเงิน —");
    const edit = await as("acc", `update public.payments set received = 1 where invoice_id = $1::uuid`, [inv.id]);
    ok("แก้ยอดเงินที่บันทึกไปแล้วไม่ได้", Boolean(edit.err) && /payment_locked/.test(edit.err), edit.err ?? "แก้ผ่าน");

    const del = await as("acc", `delete from public.payments where invoice_id = $1::uuid`, [inv.id]);
    const stillThere = await tx.unsafe(`select count(*)::int n from public.payments where invoice_id = $1::uuid`, [inv.id]);
    ok("ลบรายการเงินทิ้งไม่ได้", Boolean(del.err) || Number(stillThere[0].n) === 2,
       del.err ? "กันไว้" : `เหลือ ${stillThere[0].n} แถว`);

    /* ── ใบเสร็จ ── */
    console.log("\n— ใบเสร็จ —");
    const payId = (await tx.unsafe(`select id from public.payments where invoice_id = $1::uuid order by created_at limit 1`, [inv.id]))[0].id;
    const rc = await as("acc", `insert into public.receipts
      (invoice_id, payment_id, on_date, base, vat_amount, wht, total, cert_received, vat_doc, created_by)
      values ($1::uuid, $2::uuid, current_date, 50000, 3500, 0, 53500, false, false, $3::uuid)
      returning id, no`, [inv.id, payId, eid(R.acc)]);
    ok("ออกใบเสร็จของงวดที่รับเงินจริงได้", !rc.err, rc.err ?? rc[0].no);

    const rcOver = await as("acc", `insert into public.receipts
      (invoice_id, payment_id, on_date, base, vat_amount, wht, total, cert_received, vat_doc, created_by)
      values ($1::uuid, $2::uuid, current_date, ${BASE}, ${VAT}, 0, ${FULL}, false, false, $3::uuid)
      returning id`, [inv.id, payId, eid(R.acc)]);
    ok("ออกใบเสร็จรวมเกินยอดใบแจ้งหนี้ไม่ได้",
       Boolean(rcOver.err) && /payment_over_invoice/.test(rcOver.err), rcOver.err ?? "ออกผ่าน");

    /* ใบเสร็จที่ไม่ผูกกับการรับเงินใบไหนเลย — ตัวเลขจะลอย ไม่มีเงินรองรับ */
    const orphan = await as("acc", `insert into public.receipts
      (invoice_id, payment_id, on_date, base, vat_amount, wht, total, cert_received, vat_doc, created_by)
      values ($1::uuid, null, current_date, 1000, 70, 0, 1070, false, false, $2::uuid)
      returning id, no, payment_id`, [inv.id, eid(R.acc)]);
    ok("ใบเสร็จต้องผูกกับรายการรับเงินเสมอ", Boolean(orphan.err),
       orphan.err ? "กันไว้" : `ออกใบเสร็จลอยได้ ${orphan[0].no} payment_id ว่าง`);

    /* ใบเสร็จที่ชี้ไปยังการรับเงินของใบแจ้งหนี้คนละใบ — ยอดจะไปโผล่ผิดใบ */
    const other = await chain("ค", "080-000-0094");
    if (!other.err) {
      const otherPay = await as("acc", `insert into public.payments
        (invoice_id, on_date, received, wht, cert_received, created_by)
        values ($1::uuid, current_date, 1000, 0, false, $2::uuid) returning id`, [other.inv.id, eid(R.acc)]);
      if (!otherPay.err) {
        const cross = await as("acc", `insert into public.receipts
          (invoice_id, payment_id, on_date, base, vat_amount, wht, total, cert_received, vat_doc, created_by)
          values ($1::uuid, $2::uuid, current_date, 1000, 70, 0, 1070, false, false, $3::uuid)
          returning id, no`, [inv.id, otherPay[0].id, eid(R.acc)]);
        ok("ใบเสร็จชี้ไปการรับเงินของใบอื่นไม่ได้", Boolean(cross.err),
           cross.err ? "กันไว้" : `ออกได้ ${cross[0].no} ทั้งที่เงินอยู่คนละใบ`);
      }
    }

    /* ── ใบที่ยกเลิกแล้ว ── */
    console.log("\n— ใบที่ยกเลิกแล้ว —");
    const second = await chain("ข", "080-000-0095");
    ok("ตั้งใบแจ้งหนี้ใบที่สองได้", !second.err, second.err ?? second.inv.no);
    if (!second.err) {
      /*
       * ต้องยกเลิกผ่าน cancel_deal เท่านั้น
       * สั่ง update ตรง ๆ ที่ตาราง deals ไม่ผ่าน RLS ของฝ่ายบัญชี แถวไม่โดนแก้แต่ไม่มี error
       * (เป็นกับดักของการทดสอบ ไม่ใช่บั๊กของระบบ — ชุดนี้จึงตรวจทั้งสองทาง)
       */
      const sneak = await as("acc", `update public.deals set status = 'ยกเลิก' where id = $1::uuid`, [second.deal]);
      const sneakSt = await tx.unsafe(`select status from public.deals where id = $1::uuid`, [second.deal]);
      ok("แก้สถานะดีลตรง ๆ ที่ตารางไม่ได้", Boolean(sneak.err) || sneakSt[0].status === "ปิดการขาย",
         sneak.err ? "กันไว้" : `สถานะดีล ${sneakSt[0].status}`);

      const kill = (await as("sales",
        `select public.cancel_deal($1, 'ทดสอบระบบด้วยสคริปต์', 'ทดสอบ sales') r`, [second.dealNo]))[0]?.r;
      ok("ฝ่ายขายยกเลิกดีลที่ยังไม่ได้รับเงินได้", kill?.ok === true, JSON.stringify(kill));
      const st = await tx.unsafe(`select status from public.invoices where id = $1::uuid`, [second.inv.id]);
      ok("ยกเลิกดีลแล้วใบแจ้งหนี้ถูกยกเลิกตาม", st[0].status === "cancelled", `สถานะใบ ${st[0].status}`);

      const onDead = await as("acc", `insert into public.payments
        (invoice_id, on_date, received, wht, cert_received, created_by)
        values ($1::uuid, current_date, 100, 0, false, $2::uuid) returning id`, [second.inv.id, eid(R.acc)]);
      ok("รับเงินเข้าใบที่ยกเลิกแล้วไม่ได้",
         Boolean(onDead.err) && /invoice_cancelled/.test(onDead.err), onDead.err ?? "บันทึกผ่าน");

      const rcDead = await as("acc", `insert into public.receipts
        (invoice_id, payment_id, on_date, base, vat_amount, wht, total, cert_received, vat_doc, created_by)
        values ($1::uuid, null, current_date, 100, 7, 0, 107, false, false, $2::uuid) returning id`,
        [second.inv.id, eid(R.acc)]);
      ok("ออกใบเสร็จของใบที่ยกเลิกแล้วไม่ได้",
         Boolean(rcDead.err) && /invoice_cancelled/.test(rcDead.err), rcDead.err ?? "ออกผ่าน");
    }

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { bad += 1; console.log(`ไม่ผ่าน ล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

const left = await sql`select
  (select count(*) from public.user_accounts where username like 'zz-money-%') a,
  (select count(*) from public.customers where name = 'บริษัททดสอบเงินเข้า จำกัด') c`;
ok("\nถอยคืนแล้ว ไม่มีข้อมูลทดสอบค้าง",
   Number(left[0].a) === 0 && Number(left[0].c) === 0, `บัญชี ${left[0].a} · ลูกค้า ${left[0].c}`);
await sql.end();
console.log(bad === 0 ? "\nผลรวม: ด่านของเงินเข้าครบทุกทาง" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
