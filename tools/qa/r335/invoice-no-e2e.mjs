#!/usr/bin/env node
/*
 * เลขที่ใบแจ้งหนี้ — ต้องออกจากระบบ ห้ามหน้าจอกำหนดเอง (รอบที่ 335)
 *
 *   node --env-file=.env.local tools/qa/r335/invoice-no-e2e.mjs
 *   INVNO_PRELOAD=supabase/migrations/20261214170001_round335_invoice_no_issued.sql \
 *     node --env-file=.env.local tools/qa/r335/invoice-no-e2e.mjs
 *
 * ของเดิม stamp_invoice_no() เติมเลขให้เฉพาะตอนที่ส่งมาว่าง และตาราง invoices
 * ไม่มีดัชนีกันเลขซ้ำ จึงออกใบแจ้งหนี้ของสองดีลด้วยเลขเดียวกันได้
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)}${got ? " " + got : ""}`);
};

const ROLES = ["acc", "sales"];
const uid = (i) => `00000000-0000-4000-8000-${String(935000000000 + i)}`;
const eid = (i) => `00000000-0000-4000-9000-${String(935000000000 + i)}`;
const R = Object.fromEntries(ROLES.map((r, i) => [r, i]));

const BASE = 100000, VAT = 7000, FULL = BASE + VAT;
const FAKE = "RESERVED-INV";

try {
  await sql.begin(async (tx) => {
    const preloaded = Boolean(process.env.INVNO_PRELOAD);
    if (preloaded) {
      await tx.unsafe(readFileSync(process.env.INVNO_PRELOAD, "utf8"));
      console.log(`(ลง ${process.env.INVNO_PRELOAD} ไว้ก่อนในธุรกรรมนี้)`);
    }

    for (let i = 0; i < ROLES.length; i += 1) {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(i)}', 'authenticated', 'authenticated',
                'zz-invno-${ROLES[i]}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(i)}', 'ZZN${i}', 'ทดสอบ', '${ROLES[i]}', 'staff', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(i)}', '${eid(i)}', 'zz-invno-${ROLES[i]}', array['${ROLES[i]}'], 'active', 'ทดสอบ ${ROLES[i]}')`);
    }
    ok("ตั้งคนทำงาน 2 บทบาท", true, ROLES.join(" "));

    /*
     * ด่านของรอบนี้ลงไปแล้วหรือยัง — ดูจากตัวฟังก์ชันเอง ไม่ใช่จากว่ามี PRELOAD ไหม
     * ชุดนี้จึงใช้ได้ทั้งก่อนและหลังลงไมเกรชัน (ชุดนี้อยู่ใน run-all ด้วย)
     */
    const [fn] = await tx.unsafe(`select pg_get_functiondef(p.oid) d from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'stamp_invoice_no'`);
    const fixed = /invoice_no_taken/.test(fn?.d ?? "");
    console.log(fixed ? "(ด่านของรอบที่ 335 อยู่บนฐานแล้ว)" : "(ยังไม่มีด่านของรอบที่ 335 บนฐาน)");

    /* ของจริงบนฐาน: ตรวจก่อนสร้างของทดสอบ ไม่งั้นจะนับใบของเราเองเข้าไปด้วย */
    const live = await tx.unsafe(`select count(*) n from (
      select no from public.invoices where coalesce(no,'') <> ''
       group by no having count(distinct deal_id) > 1) z`);
    ok("ของจริง: ไม่มีเลขที่ใบแจ้งหนี้ที่ถูกใช้ข้ามดีล", Number(live[0].n) === 0, `${live[0].n} เลข`);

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

    /* ตั้งดีลที่มีแผนงวดพร้อมออกบิล ผ่านเส้นทางจริงทุกขั้น (เหมือนรอบที่ 332) */
    const chain = async (tag, phone, plan) => {
      const step1 = await as("sales", `insert into public.customers
        (name, contact, phone, buyer_type, status, owner_id, created_by)
        values ($1, 'คุณทดสอบ', $3, 'juristic', 'รอนัดหมาย', $2::uuid, $2::uuid)
        returning id`, [`บริษัททดสอบเลขบิล ${tag} จำกัด`, eid(R.sales), phone]);
      if (step1.err) return { err: `เปิดลูกค้าไม่ได้ ${step1.err}` };
      const step2 = await as("sales", `insert into public.quotations
        (no, customer_id, issuer, buyer_type, service, lines, issued, valid_days, valid_until,
         amount, discount, wht, wht_pct, body, terms, sent_at, seller, seller_id, created_by)
        values ('', $1::uuid, 'MAZ', 'juristic', 'website', '[]'::jsonb, current_date, 30, current_date + 30,
                ${BASE}, 0, false, 0, 'งานทดสอบเลขบิล', 'ตามเงื่อนไขมาตรฐาน', now(),
                'ทดสอบ sales', $2::uuid, $2::uuid)
        returning no`, [step1[0].id, eid(R.sales)]);
      if (step2.err) return { err: `ออกใบเสนอราคาไม่ได้ ${step2.err}` };
      const quo = step2[0].no;
      const acc = await as("sales",
        `select public.accept_quotation($1, 'ขอบเขตงานทดสอบ', current_date + 60, 'ทดสอบ pm') r`, [quo]);
      if (acc.err) return { err: `รับงานไม่ได้ ${acc.err}` };
      const got = acc[0].r;
      if (got.ok !== true) return { err: JSON.stringify(got) };
      const rows = plan ?? [{ seq: 1, pct: 100, amount: FULL, days: 7 }];
      const plans = await as("acc", `select public.save_installments($1, $2::jsonb) r`,
        [got.deal, rows.map((p) => ({ seq: p.seq, pct: p.pct, amount: p.amount, due: "" }))]);
      if (plans.err) return { err: `บันทึกแผนงวดไม่ได้ ${plans.err}` };
      if (plans[0].r.ok !== true) return { err: JSON.stringify(plans[0].r) };
      const deal = (await as("acc", `select id from public.deals where no = $1`, [got.deal]))[0].id;
      return { quo, dealNo: got.deal, deal };
    };

    /* ออกใบแจ้งหนี้หนึ่งงวด — no ที่ส่งมาคือค่าที่ "หน้าจอ" พยายามกำหนดเอง */
    const issue = (deal, seq, amount, no) => as("acc", `insert into public.invoices
      (deal_id, seq, no, issue, due, base, vat, wht, total, created_by)
      values ($1::uuid, $2, $3, current_date, current_date + 7,
              ${"$4::numeric"}, ${"$5::numeric"}, 0, $6::numeric, $7::uuid)
      returning id, no`,
      [deal, seq, no ?? "", Math.round((amount / FULL) * BASE), amount - Math.round((amount / FULL) * BASE), amount, eid(R.acc)]);

    const a = await chain("ก", "080-000-0095");
    ok("ตั้งดีลที่พร้อมออกบิลได้ (ดีล ก)", !a.err, a.err ?? a.dealNo);
    if (a.err) throw new Error("__rollback__");

    /* ── 1. ส่งเลขมาเองแล้วระบบต้องไม่ยอมใช้ ── */
    console.log("\n— ส่งเลขที่มาเองจากหน้าจอ —");
    const one = await issue(a.deal, 1, FULL, FAKE);
    ok("ออกใบแจ้งหนี้ได้", !one.err, one.err ?? one[0].no);
    if (one.err) throw new Error("__rollback__");
    const realNo = one[0].no;
    ok(fixed ? "เลขที่ที่ส่งมาเองไม่มีผล ระบบประทับเอง" : "(ก่อนแก้) เลขที่ที่ส่งมาเองถูกใช้จริง",
       fixed ? realNo !== FAKE : realNo === FAKE, realNo);
    if (fixed) ok("เลขที่ที่ระบบออกขึ้นต้นด้วย INV", /^INV/.test(realNo), realNo);

    /* ── 2. ดีลอื่นใช้เลขเดียวกันไม่ได้ ── */
    console.log("\n— ดีลอื่นใช้เลขเดียวกัน —");
    const b = await chain("ข", "080-000-0094");
    ok("ตั้งดีลที่พร้อมออกบิลได้ (ดีล ข)", !b.err, b.err ?? b.dealNo);
    if (b.err) throw new Error("__rollback__");
    const two = await issue(b.deal, 1, FULL, realNo);
    const dup = two.err ? [] : await tx.unsafe(`select count(*) n from public.invoices where no = $1`, [realNo]);
    const dupCount = two.err ? 1 : Number(dup[0].n);
    ok(fixed ? "ออกบิลดีลอื่นด้วยเลขเดิมไม่ได้" : "(ก่อนแก้) ออกบิลดีลอื่นด้วยเลขเดิมได้",
       fixed ? dupCount === 1 : dupCount === 2,
       two.err ? `กันไว้ ${two.err}` : `ใบที่ใช้เลข ${realNo} มี ${dupCount} ใบ`);
    if (fixed) {
      ok("ดีล ข ได้เลขของตัวเอง ไม่ซ้ำดีล ก",
         Boolean(two.err) || two[0].no !== realNo,
         two.err ? "กันไว้" : two[0].no);
    }

    /*
     * ── ทางฝั่งเซิร์ฟเวอร์ต้องไม่พังตาม ──
     * ชุดทดสอบของ CI ยัดแถวเข้าตารางในฐานะเจ้าของฐาน (ไม่ได้ล็อกอิน) ซึ่ง
     * invoice_no_of() อ่านสิทธิ์จาก JWT ไม่ได้ ด่านของรอบนี้จึงต้องแยกทางไว้
     * ไม่งั้น CI จะแดงยกชุดเหมือนที่เกิดในรอบที่ 331 และ 333
     */
    console.log("\n— ทางฝั่งเซิร์ฟเวอร์ (แบบที่ชุดทดสอบของ CI ใช้) —");
    /* ยัดแถวในฐานะเจ้าของฐาน — ห่อ savepoint ไว้ ไม่งั้นพลาดทีเดียวธุรกรรมล้มทั้งยวง */
    const srv = async (dealId, seq, no) => {
      let out, err = null;
      try {
        await tx.savepoint(async (sp) => {
          out = await sp.unsafe(`insert into public.invoices
            (no, deal_id, seq, issue, due, base, vat, wht, total)
            values ($1, $2::uuid, $3, current_date, current_date + 7, 100, 7, 0, 107)
            returning id, no`, [no, dealId, seq]);
        });
      } catch (e) { err = `${e.code ?? "-"} ${String(e.message).slice(0, 60)}`; }
      return err ? { err } : out;
    };

    const d = await chain("ง", "080-000-0092",
      [{ seq: 1, pct: 50, amount: FULL / 2 }, { seq: 2, pct: 50, amount: FULL / 2 }]);
    ok("ตั้งดีลที่พร้อมออกบิลได้ (ดีล ง)", !d.err, d.err ?? d.dealNo);
    if (!d.err) {
      const s1 = await srv(d.deal, 1, "IV-SRV-335");
      ok("เจ้าของฐานตั้งเลขที่เองได้เหมือนเดิม", !s1.err && s1[0].no === "IV-SRV-335",
         s1.err ?? s1[0].no);
      if (!s1.err) {
        await as("acc", `insert into public.payments
          (invoice_id, on_date, received, wht, cert_received, created_by)
          values ($1::uuid, current_date, 107, 0, false, $2::uuid)`, [s1[0].id, eid(R.acc)]);
        const s2 = await srv(d.deal, 2, "IV-SRV-335");
        ok("งวดถัดไปของดีลเดิมใช้เลขเดียวกันได้ (รอบที่ 117)", !s2.err, s2.err ?? "ผ่าน");
      }
      /* ดีลใหม่ งวดที่ 1 — ให้ด่านลำดับงวดไม่เข้ามาบัง จะได้เห็นว่าโดนด่านเลขซ้ำจริง */
      const e2 = await chain("จ", "080-000-0091");
      ok("ตั้งดีลที่พร้อมออกบิลได้ (ดีล จ)", !e2.err, e2.err ?? e2.dealNo);
      if (!e2.err) {
        const s3 = await srv(e2.deal, 1, "IV-SRV-335");
        ok(fixed ? "ฝั่งเซิร์ฟเวอร์ก็เอาเลขไปใช้กับดีลอื่นไม่ได้"
                 : "(ก่อนแก้) ฝั่งเซิร์ฟเวอร์เอาเลขไปใช้ข้ามดีลได้",
           fixed ? /invoice_no_taken/.test(s3.err ?? "") : !s3.err, s3.err ?? "ผ่านเข้าไป");
      }
    }

    /* ── 3. ทุกงวดของดีลเดียวกันใช้เลขเดียวกัน (กติการอบที่ 117) ── */
    console.log("\n— หลายงวดของดีลเดียวกัน —");
    const c = await chain("ค", "080-000-0093",
      [{ seq: 1, pct: 50, amount: FULL / 2 }, { seq: 2, pct: 50, amount: FULL / 2 }]);
    ok("ตั้งดีลสองงวดได้ (ดีล ค)", !c.err, c.err ?? c.dealNo);
    if (!c.err) {
      const c1 = await issue(c.deal, 1, FULL / 2, "");
      /* ด่านลำดับงวด: งวดที่ 1 ต้องชำระครบก่อนจึงออกบิลงวดที่ 2 ได้ */
      if (!c1.err) {
        await as("acc", `insert into public.payments
          (invoice_id, on_date, received, wht, cert_received, created_by)
          values ($1::uuid, current_date, ${FULL / 2}, 0, false, $2::uuid)`, [c1[0].id, eid(R.acc)]);
      }
      const c2 = await issue(c.deal, 2, FULL / 2, "");
      ok("ออกบิลครบทั้งสองงวด", !c1.err && !c2.err, `${c1.err ?? c1[0].no} / ${c2.err ?? c2[0].no}`);
      if (!c1.err && !c2.err) {
        ok("ทั้งสองงวดใช้เลขที่เดียวกัน", c1[0].no === c2[0].no, `${c1[0].no} กับ ${c2[0].no}`);
      }
    }

    throw new Error("__rollback__");
  });
} catch (e) {
  if (!String(e.message).includes("__rollback__")) {
    console.error("พัง:", e.message);
    bad += 1;
  }
}
await sql.end();
console.log(bad === 0 ? "\nครบทุกข้อ (ถอยคืนธุรกรรมแล้ว)" : `\nไม่ผ่าน ${bad} ข้อ (ถอยคืนธุรกรรมแล้ว)`);
process.exit(bad === 0 ? 0 : 1);
