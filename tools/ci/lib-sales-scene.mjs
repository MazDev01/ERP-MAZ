/*
 * ฉากร่วมของชุดตรวจฝั่งขาย-บัญชี (รอบที่ 303) — ลูกค้า → ใบเสนอราคา → ดีล สร้างเองบนฐานเปล่า
 *
 * ตัวเลขของฉาก (คิดด้วยมือ ใช้เป็นค่าคาดหวังได้เลย)
 *   ใบเสนอราคา 100,000 · VAT 7% = 7,000 · หัก ณ ที่จ่าย 3% = 3,000 · ยอดดีล 104,000
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };

export const WHO = {
  gm: "00000000-0000-4000-8000-000000000001",
  hr: "00000000-0000-4000-8000-000000000002",
  acc: "00000000-0000-4000-8000-000000000003",
  sales: "00000000-0000-4000-8000-000000000004",
  pm: "00000000-0000-4000-8000-000000000005",
  ceo: "00000000-0000-4000-8000-0000000000ce",
};
export const EMP = (n) => `00000000-0000-4000-9000-0000000000${String(n).padStart(2, "0")}`;

export function connect(max = 1) {
  const url = arg("--url") || process.env.DB_URL;
  if (!url || /supabase\.co|pooler\.supabase/.test(url)) {
    console.error("ต้องเป็นฐานข้อมูลทดสอบในเครื่อง — ห้ามชี้ไปที่ระบบจริง");
    process.exit(2);
  }
  return postgres(url, { max, prepare: false, onnotice: () => {} });
}

let failed = 0;
export function check(name, got, want) {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(58)} ได้ ${String(got).padStart(8)}  ต้องได้ ${want}`);
}

export function finish(title) {
  console.log(failed === 0 ? `\n${title} — ผ่านทุกข้อ` : `\nไม่ผ่าน ${failed} ข้อ`);
  process.exit(failed === 0 ? 0 : 1);
}

/** ทำทั้งหมดในธุรกรรมเดียวแล้วถอยคืน ฐานข้อมูลหลังรันเหมือนก่อนรัน */
export async function rolledBack(sql, fn) {
  try {
    await sql.begin(async (tx) => {
      await fn(tx);
      throw new Error("ROLLBACK_ON_PURPOSE");
    });
  } catch (e) {
    if (!/ROLLBACK_ON_PURPOSE/.test(String(e.message))) {
      console.error("ล้มกลางทาง:", e.message);
      check("ชุดตรวจรันจนจบ", "ล้ม", "จบ");
    }
  }
}

/** รันคำสั่งในฐานะผู้ใช้คนหนึ่ง (เส้นทางเดียวกับที่หน้าเว็บยิงตรง) — พังแล้วคืน { error } */
export async function as(tx, uid, stmt) {
  await tx.unsafe("savepoint sp_as");
  try {
    await tx.unsafe("set local role authenticated");
    await tx.unsafe(`select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}', true)`);
    const rows = await tx.unsafe(stmt);
    await tx.unsafe("reset role");
    await tx.unsafe("select set_config('request.jwt.claims','', true)");
    await tx.unsafe("release savepoint sp_as");
    return rows;
  } catch (e) {
    await tx.unsafe("rollback to savepoint sp_as");
    return { error: String(e.message).split("\n")[0], count: 0 };
  }
}

/** ผลของคำสั่งเขียนแบบสั้น ๆ — "ทำได้" (มีแถวถูกแตะ) · "ถูกกัน" (ฐานข้อมูลปฏิเสธ หรือไม่แตะเลย) */
export const outcome = (r) => (r.error || r.count === 0 ? "ถูกกัน" : "ทำได้");
/** คำตอบ jsonb ของฟังก์ชัน (คอลัมน์ r) */
export const reply = (r) => (r.error ? { ok: false, reason: r.error } : r[0].r);

/** ออกใบเสนอราคาในฐานะฝ่ายขาย (หน้าเว็บส่งเลขว่าง) */
export async function newQuotation(tx, over = {}) {
  const [cus] = await tx`insert into public.customers (code, name, buyer_type, status, owner, owner_id)
    values (${"QA303-" + Math.random().toString(36).slice(2, 8)}, 'ลูกค้าทดสอบ 303', 'juristic', 'ติดราคา', 'ขาย ทดสอบ', ${EMP(4)})
    returning id`;
  const issued = over.issued ?? "current_date";
  const made = await as(tx, WHO.sales,
    `insert into public.quotations (no, customer_id, issuer, buyer_type, service, issued, valid_days, valid_until,
        amount, discount, wht, wht_pct, body, terms, sent_at)
     values ('', '${cus.id}', 'MAZ', 'juristic', 'website', ${issued}, 30, ${issued} + 30,
        100000, 0, true, 3, 'งานทดสอบ', '', now())
     returning id, no`);
  if (made.error) throw new Error("ออกใบเสนอราคาไม่ได้: " + made.error);
  return { ...made[0], customerId: cus.id };
}

export const accept = async (tx, quoNo, uid = WHO.sales) =>
  reply(await as(tx, uid, `select public.accept_quotation('${quoNo}', 'ขอบเขตทดสอบ', current_date + 45, '') r`));

/** ค่าตั้งของระบบที่ฉากต้องใช้: ผู้ออกเอกสารจด VAT 7% หัก 3% */
export async function settings(tx) {
  await tx`update public.system_settings set data = data ||
    ${tx.json({ issuers: [{ code: "MAZ", vat: true }], rates: { vat: 7, wht: 3 } })}`;
}

/** ใบเสนอราคา + ตอบรับแล้ว = ดีลหนึ่งใบ */
export async function newDeal(tx) {
  await settings(tx);
  const quo = await newQuotation(tx);
  const got = await accept(tx, quo.no);
  if (!got.ok) throw new Error("ตอบรับใบเสนอราคาไม่ได้: " + got.reason);
  const [deal] = await tx`select id, no, total from public.deals where no = ${got.deal}`;
  /* รอบที่ 393 (SAL-P32): ตอบรับใบเสนอราคาไม่สร้างใบงานแล้ว จึงไม่มี jobNo ติดมากับดีล */
  return { ...deal, quo };
}
