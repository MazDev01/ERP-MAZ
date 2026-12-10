#!/usr/bin/env node
/*
 * ชุดทดสอบ "ประวัติของฝ่ายขายแก้ไม่ได้ และเปลี่ยนสถานะ/ผู้ดูแลต้องมีประวัติ" (รอบที่ 305 · #60 ข้อ 6)
 *
 *   node tools/ci/sales-history-lock-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: customer_changes · deal_contracts · quotation_revisions.snapshot ตั้งใจให้เป็นประวัติ
 * แต่ฝ่ายขายยิงคำสั่งตรงแก้หรือลบได้ และเปลี่ยนสถานะ/เจ้าของลูกค้าได้โดยไม่ทิ้งร่องรอย
 *
 * เรียกตัวเขียนของหน้าเว็บจริง (sbMoveCustomer) ด้วย ถอนสิทธิ์แล้วหน้าเว็บต้องยังใช้ได้
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน
 */
import postgres from "postgres";
import { loadTs } from "./load-ts.mjs";
import { fakeSupabase } from "./fake-supabase.mjs";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(16)} ต้องได้ ${want}`);
};

let load;
try {
  await sql.begin(async (tx) => {
    const fake = fakeSupabase(tx);
    load = loadTs({
      stubs: {
        ...fake.stubs,
        "./client": "export const supabase = () => globalThis.__mazFake.client('browser'); export const signedIn = async () => true;",
      },
    });
    const { sbMoveCustomer } = await load("src/lib/supabase/crm.ts");
    const sales = (await tx`select user_id from public.user_accounts where username = 'qa-sales'`)[0].user_id;
    const staff = (await tx`select user_id from public.user_accounts where username = 'qa-website'`)[0].user_id;

    /* ผลของคำสั่งตรงในฐานะคนนั้น — "ทำได้" ต่อเมื่อมีแถวถูกแตะจริง */
    const direct = async (userId, stmt) => {
      try {
        let n = 0;
        await tx.savepoint(async (sp) => {
          await sp.unsafe("set local role authenticated");
          await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
          n = (await sp.unsafe(stmt)).count;
          await sp.unsafe("reset role");
          await sp`select set_config('request.jwt.claims', '', true)`;
        });
        return n ? "ทำได้" : "ไม่มีแถว";
      } catch (e) {
        return "ถูกกัน:" + e.code;
      }
    };
    const newLead = async (name) => (await tx`insert into public.customers (code, name, buyer_type, status, owner)
      values ('', ${name}, 'juristic', 'รอนัดหมาย', 'คนเดิม') returning id, code`)[0];
    const state = async (id) => (await tx`select status, owner, closed_reason from public.customers where id = ${id}`)[0];
    const history = async (id) => await tx`select kind, from_value, to_value, reason, by_name
      from public.customer_changes where customer_id = ${id} order by kind`;

    const lead = await newLead("ลูกค้าทดสอบ 305");

    check("เปลี่ยนสถานะตรงโดยไม่มีประวัติ",
      await direct(sales, `update public.customers set status = 'ปฏิเสธ' where id = '${lead.id}'`), "ถูกกัน:42501");
    check("เปลี่ยนผู้ดูแลตรงโดยไม่มีประวัติ",
      await direct(sales, `update public.customers set owner = 'คนอื่น' where id = '${lead.id}'`), "ถูกกัน:42501");
    check("แก้ข้อมูลติดต่อตรง ๆ ยังได้",
      await direct(sales, `update public.customers set phone = '0800000000' where id = '${lead.id}'`), "ทำได้");

    /* ── หน้าเว็บจริง ── */
    fake.session.userId = sales;
    /* ส่ง "ค่าเดิม" ผิด ๆ ไปด้วย — ประวัติต้องใช้ค่าจริงจากฐานข้อมูล */
    const moved = await sbMoveCustomer({ code: lead.code, kind: "status", from: "ปิดงาน", to: "ปฏิเสธ", reason: "งบไม่พอ" });
    check("หน้าเว็บปิดผู้สนใจได้", moved.ok, true);
    const taken = await sbMoveCustomer({ code: lead.code, kind: "owner", from: "ใครก็ไม่รู้", to: "ขาย ทดสอบ", reason: "รับช่วง" });
    check("หน้าเว็บรับช่วงดูแลได้", taken.ok, true);
    const now = await state(lead.id);
    check("สถานะและเหตุผลลงจริง", `${now.status}/${now.closed_reason}`, "ปฏิเสธ/งบไม่พอ");
    check("ผู้ดูแลเปลี่ยนจริง", now.owner, "ขาย ทดสอบ");
    const log = await history(lead.id);
    check("มีประวัติครบสองรายการ", log.length, 2);
    check("ค่าเดิมมาจากฐานข้อมูล", log.map((r) => r.from_value).sort().join(","), "คนเดิม,รอนัดหมาย");
    check("ประวัติบอกชื่อคนทำ", log.every((r) => r.by_name === "ขาย ทดสอบ"), true);

    fake.session.userId = staff;
    const denied = await sbMoveCustomer({ code: lead.code, kind: "status", from: "ปฏิเสธ", to: "ปิดงาน", reason: "x" });
    check("พนักงานที่ไม่ใช่ฝ่ายขายทำไม่ได้", denied.ok, false);
    check("สถานะไม่ถูกเปลี่ยน", (await state(lead.id)).status, "ปฏิเสธ");

    /* ── ประวัติแก้ลบไม่ได้ ── */
    check("แก้ประวัติลูกค้า",
      await direct(sales, `update public.customer_changes set reason = 'แก้ย้อนหลัง' where customer_id = '${lead.id}'`), "ถูกกัน:42501");
    check("ลบประวัติลูกค้า",
      await direct(sales, `delete from public.customer_changes where customer_id = '${lead.id}'`), "ถูกกัน:42501");
    check("แต่งประวัติปลอมเพิ่ม",
      await direct(sales, `insert into public.customer_changes (customer_id, kind, from_value, to_value)
         values ('${lead.id}', 'status', 'ปิดงาน', 'รอนัดหมาย')`), "ถูกกัน:42501");

    /* ใบเสนอราคาที่ออกใหม่ยังเลื่อนสถานะผู้สนใจเองได้ (ทริกเกอร์ของฐานข้อมูล ไม่ใช่คำสั่งตรง) */
    const quoted = await newLead("ลูกค้าทดสอบใบเสนอ 305");
    check("ฝ่ายขายออกใบเสนอราคาได้",
      await direct(sales, `insert into public.quotations (no, customer_id, issuer, buyer_type, service, issued,
          valid_days, valid_until, amount, discount, wht, body, terms, status)
        values ('', '${quoted.id}', 'MAZ', 'juristic', 'website', current_date, 30, current_date + 30,
          1000, 0, false, '', '', 'ส่งแล้ว')`), "ทำได้");
    check("สถานะเลื่อนตามใบเสนอราคา", (await state(quoted.id)).status, "ติดราคา");

    const [q] = await tx`select id from public.quotations where customer_id = ${quoted.id}`;
    const [rev] = await tx`insert into public.quotation_revisions (quotation_id, revision, at, what, total, snapshot)
      values (${q.id}, 1, current_date, 'ฉบับแรก', 1000, '{"amount":1000}'::jsonb) returning id`;
    check("แก้สำเนาใบเสนอราคาฉบับเก่า",
      await direct(sales, `update public.quotation_revisions set snapshot = '{"amount":1}' where id = '${rev.id}'`), "ถูกกัน:42501");
    check("ลบประวัติใบเสนอราคา",
      await direct(sales, `delete from public.quotation_revisions where id = '${rev.id}'`), "ถูกกัน:42501");

    const [deal] = await tx`insert into public.deals (no, customer_id) values ('DEAL-305-TEST', ${quoted.id}) returning id`;
    check("ฝ่ายขายแนบสัญญาได้",
      await direct(sales, `insert into public.deal_contracts (deal_id, no, kind, name, url)
         values ('${deal.id}', 'C-1', 'link', 'สัญญา', 'https://x.test')`), "ทำได้");
    check("แก้สัญญาที่แนบแล้ว",
      await direct(sales, `update public.deal_contracts set url = 'https://y.test' where deal_id = '${deal.id}'`), "ถูกกัน:42501");
    check("ลบสัญญาที่แนบแล้ว",
      await direct(sales, `delete from public.deal_contracts where deal_id = '${deal.id}'`), "ถูกกัน:42501");

    /* ลบผู้สนใจที่ยังไม่มีเอกสารยังได้ ประวัติหายตามใบ (cascade) */
    const empty = await newLead("ผู้สนใจที่จะลบ 305");
    fake.session.userId = sales;
    await sbMoveCustomer({ code: empty.code, kind: "owner", from: "คนเดิม", to: "ขาย ทดสอบ", reason: "รับช่วง" });
    check("ลบผู้สนใจที่ไม่มีเอกสารยังได้",
      await direct(sales, `delete from public.customers where id = '${empty.id}'`), "ทำได้");

    throw new Error("ROLLBACK");
  });
} catch (e) {
  if (e.message !== "ROLLBACK") { failed += 1; console.log("ไม่ผ่าน ชุดทดสอบล้มกลางคัน →", e.message); }
} finally {
  load?.cleanup();
  await sql.end();
}
console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
