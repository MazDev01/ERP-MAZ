#!/usr/bin/env node
/*
 * ชุดทดสอบ "ลำดับตรวจของ accept_quotation ต้องขึ้นข้อความของตัวเอง" (SAL-P29 · รอบที่ 525)
 *
 *   node tools/ci/accept-quote-order-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: ใบที่มีดีลแล้ว (สถานะ "ตอบรับ") และใบที่ถูกแทน (สถานะ "แทนที่แล้ว")
 * ทั้งคู่ไม่ใช่ "ส่งแล้ว" จึงเคยตก not_open ก่อนถึงการตรวจ already_billed/replaced
 * รอบ 525 ย้ายสองด่านนั้นขึ้นก่อน not_open ผู้ใช้จึงเห็นข้อความที่ตรงเหตุจริง
 *
 * ชุดนี้ยืนยันลำดับ: มีดีล → already_billed · ถูกแทน → replaced · อื่น ๆ ที่ไม่ส่ง → not_open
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
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};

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
    const acc = (await tx`select a.user_id from public.user_accounts a
       where a.status = 'active' and 'acc' = any(a.roles) order by a.username limit 1`)[0];
    if (!acc) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชี acc ให้ทดสอบ");

    const [cus] = await tx`insert into public.customers (code, name, contact, phone, address)
      values (${"CUS-T-" + rnd()}, 'ลูกค้าทดสอบลำดับ', 'คุณติดต่อ', '', 'ที่อยู่ทดสอบ') returning id, owner`;

    /* สร้างใบเสนอราคาในสถานะ/เงื่อนไขที่กำหนด แล้วคืนเลขที่ */
    const mkQuote = async ({ status, replacedBy = null }) => {
      const [q] = await tx`insert into public.quotations
          (no, customer_id, issued, valid_until, status, replaced_by)
        values (${"QT-T-" + rnd()}, ${cus.id}, '2026-11-01', '2027-12-01', ${status}, ${replacedBy})
        returning id, no`;
      return q;
    };
    const accept = (no) => asUser(tx, acc.user_id,
      `select public.accept_quotation('${no}', 'scope', '2027-03-31') r`);

    /* ── 1. ใบมีดีลแล้ว (สถานะ "ตอบรับ") → already_billed ไม่ใช่ not_open ── */
    const billed = await mkQuote({ status: "ตอบรับ" });
    await tx`insert into public.deals (no, customer_id, quotation_id, total, scope, start_on, delivery)
      values (${"DL-T-" + rnd()}, ${cus.id}, ${billed.id}, 10000, '<p>งาน</p>', '2027-01-04', '2027-03-31')`;
    check("ใบมีดีลแล้ว ขึ้น already_billed (ไม่ใช่ not_open)", (await accept(billed.no)).reason, "already_billed");

    /* ── 2. ใบถูกแทนที่ (สถานะ "แทนที่แล้ว") → replaced ไม่ใช่ not_open ── */
    const replaced = await mkQuote({ status: "แทนที่แล้ว", replacedBy: "QT-ใหม่-" + rnd() });
    check("ใบถูกแทนที่ ขึ้น replaced (ไม่ใช่ not_open)", (await accept(replaced.no)).reason, "replaced");

    /* ── 3. ใบที่ไม่ส่งและไม่เข้าสองกรณีข้างบน → not_open ตามเดิม ── */
    const rejected = await mkQuote({ status: "ปฏิเสธ" });
    check("ใบปฏิเสธ (ไม่มีดีล/ไม่ถูกแทน) ยังขึ้น not_open", (await accept(rejected.no)).reason, "not_open");

    /* ── 4. มีดีล + ถูกแทนพร้อมกัน → already_billed มาก่อน (ด่านบนสุด) ── */
    const both = await mkQuote({ status: "แทนที่แล้ว", replacedBy: "QT-ใหม่-" + rnd() });
    await tx`insert into public.deals (no, customer_id, quotation_id, total, scope, start_on, delivery)
      values (${"DL-T-" + rnd()}, ${cus.id}, ${both.id}, 10000, '<p>งาน</p>', '2027-01-04', '2027-03-31')`;
    check("มีทั้งดีลและถูกแทน ขึ้น already_billed ก่อน", (await accept(both.no)).reason, "already_billed");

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
