/*
 * QA รอบ 350 · SAL-P03 — quotation_grand ต้องไม่หัก ณ ที่จ่ายให้บุคคลธรรมดา และเคารพเกณฑ์ขั้นต่ำ
 * ทุกอย่างอยู่ในทรานแซกชันเดียว จบด้วย rollback — ไม่แตะข้อมูลจริง
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });

/* ดึงนิยามฟังก์ชันตัวใหม่จากไฟล์ migration มาสร้างในทรานแซกชัน — ทดสอบก่อนลง live จริง */
const FILE = readFileSync("supabase/migrations/20261215160001_round350_wht_individual.sql", "utf8");
const START = FILE.indexOf("create or replace function public.quotation_grand");
const DEF = FILE.slice(START, FILE.indexOf("$$;", START) + 3);

let pass = 0;
let fail = 0;
const check = (name, ok, got, want) => {
  if (ok) {
    pass++;
    console.log("ผ่าน " + name);
  } else {
    fail++;
    console.log(`ไม่ผ่าน ${name} — ได้ ${got} ควรเป็น ${want}`);
  }
};

try {
  await sql.begin(async (tx) => {
    /* ติดตั้งฟังก์ชันตัวใหม่ภายในทรานแซกชัน (rollback คืนของเดิม) */
    await tx.unsafe(DEF);

    const [cus] = await tx`select id from public.customers limit 1`;
    if (!cus) throw new Error("ไม่มีลูกค้าให้ผูกใบทดสอบ");

    const no = "TEST-R350-" + Math.random().toString(36).slice(2, 8);
    const [q] = await tx`
      insert into public.quotations
        (no, customer_id, issuer, buyer_type, service, issued, valid_until, amount, discount, wht, wht_pct, status)
      values
        (${no}, ${cus.id}, 'MAZ', 'individual', 'website', current_date, current_date + 30, 1000, 0, true, 2, 'ส่งแล้ว')
      returning id, wht, wht_pct`;

    /* 1) บุคคลธรรมดา + ติ๊กหัก ณ ที่จ่าย: ต้องไม่หัก → 1000 + VAT7% = 1070 */
    const [g1] = await tx`select public.quotation_grand(${q.id}) as g`;
    check("บุคคลธรรมดาไม่หัก ณ ที่จ่าย", Number(g1.g) === 1070, g1.g, 1070);

    /* 2) เปลี่ยนเป็นนิติบุคคล (เอกชน) อัตรา 2%: ต้องหัก 20 → 1000 + 70 − 20 = 1050 */
    await tx`update public.quotations set buyer_type = 'juristic' where id = ${q.id}`;
    const [g2] = await tx`select public.quotation_grand(${q.id}) as g`;
    check("นิติบุคคลหัก ณ ที่จ่ายตามปกติ", Number(g2.g) === 1050, g2.g, 1050);

    /* 3) ใบใหม่ยอดต่ำกว่าเกณฑ์ (500 < 1000) นิติบุคคลติ๊กหัก: ทริกเกอร์ล้างธง → 500 + 35 = 535 ไม่หัก */
    const no2 = "TEST-R350-" + Math.random().toString(36).slice(2, 8);
    const [q2] = await tx`
      insert into public.quotations
        (no, customer_id, issuer, buyer_type, service, issued, valid_until, amount, discount, wht, wht_pct, status)
      values
        (${no2}, ${cus.id}, 'MAZ', 'juristic', 'website', current_date, current_date + 30, 500, 0, true, 2, 'ส่งแล้ว')
      returning id, wht`;
    const [g3] = await tx`select public.quotation_grand(${q2.id}) as g`;
    check("ยอดต่ำกว่าเกณฑ์ไม่หัก ณ ที่จ่าย", Number(g3.g) === 535 && q2.wht === false, `${g3.g}/wht=${q2.wht}`, "535/wht=false");

    throw new Error("rollback");
  });
} catch (e) {
  if (e.message !== "rollback") {
    console.error("ทรานแซกชันผิดพลาด:", e.message);
    fail++;
  }
} finally {
  await sql.end();
}

console.log(`\nสรุป: ผ่าน ${pass} · ไม่ผ่าน ${fail}`);
if (fail > 0) process.exitCode = 1;
else console.log("ผ่านทุกข้อ");
