/* ตัวช่วยสำรวจรอบที่ 271 — อ่านอย่างเดียว ทุกช่องอยู่ใน savepoint และถอยคืนเสมอ */
import postgres from "postgres";
export { tryInsert, BLOCKED_BY_RLS } from "../../ci/try-insert.mjs";

/*
 * สคริปต์สำรวจชุดนี้อ่านอย่างเดียว ทุกการทดลองอยู่ใน savepoint และถอยคืนเสมอ
 * เส้นทางฐานข้อมูลมาจาก DBURL ไม่ฝังรหัสผ่านไว้ในไฟล์
 *   DBURL="postgresql://..." node tools/qa/r271/q1.mjs
 */
const url = process.env.DBURL;
if (!url) {
  console.error('ต้องตั้ง DBURL ก่อน เช่น DBURL="postgresql://user:pass@host:5432/postgres"');
  process.exit(2);
}
/* ฐานข้อมูลในเครื่อง (Docker) ไม่ใช้ TLS — บังคับ ssl ใส่แล้วต่อไม่ติด */
const host = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
const local = ["localhost", "127.0.0.1", "::1"].includes(host);
export const sql = postgres(url, {
  ssl: local ? false : { rejectUnauthorized: false },
  max: 1,
  onnotice: () => {},
});

/* เรียก RPC ในฐานะผู้ใช้คนหนึ่ง — ถอยคืนทุกครั้ง
   คืน { did } เมื่อฟังก์ชันตอบ ok:true (= ทำได้)
        { stopped, reason } เมื่อฟังก์ชันปฏิเสธเอง (= ถูกกันด้วยกติกาในฟังก์ชัน)
        { broken, code } เมื่อพลาดด้วย SQLSTATE อื่น (= เทสต์พัง) · 42501 นับเป็น ถูกกัน */
export async function callAs(tx, userId, call) {
  let out = null;
  try {
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${userId}","role":"authenticated"}',true)`);
      const r = await sp.unsafe(`select ${call} r`);
      const v = r[0]?.r;
      out = v && typeof v === "object" && "ok" in v
        ? (v.ok ? { did: true, data: v } : { stopped: true, reason: v.reason ?? "(ไม่บอกเหตุ)", data: v })
        : { did: true, data: v };
      await sp.unsafe(`reset role`);
      throw new Error("__undo__");
    });
  } catch (e) {
    if (!String(e.message).includes("__undo__")) {
      const code = e.code || "";
      const msg = String(e.message).split("\n")[0].slice(0, 90);
      out = code === "42501" ? { stopped: true, reason: `RLS 42501 ${msg}` } : { broken: true, code, msg };
    }
  }
  return out ?? { broken: true, code: "-", msg: "ไม่ได้ผลอะไรกลับมา" };
}

/* อ่านในฐานะผู้ใช้คนหนึ่ง — คืนจำนวนแถวที่มองเห็น */
export async function seeAs(tx, userId, q) {
  let out = null;
  try {
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${userId}","role":"authenticated"}',true)`);
      const r = await sp.unsafe(q);
      out = { rows: r.length, first: r[0] ?? null };
      await sp.unsafe(`reset role`);
      throw new Error("__undo__");
    });
  } catch (e) {
    if (!String(e.message).includes("__undo__")) out = { denied: true, code: e.code || "-", msg: String(e.message).split("\n")[0].slice(0, 80) };
  }
  return out ?? { denied: true, code: "-", msg: "ไม่ได้ผล" };
}

export const PAD = (s, n) => String(s).padEnd(n);

/*
 * ทดลองเขียนทับหรือลบในฐานะผู้ใช้คนหนึ่ง แล้วถอยคืนเสมอ
 *
 * ต่างจาก tryInsert เพราะ UPDATE/DELETE ที่ "ไม่โดนแถวไหนเลย" ไม่ได้ error
 * ถ้านับแค่ว่ามี error หรือไม่ จะได้ผลว่า "ทำได้" ทั้งที่กติกาแถวซ่อนแถวนั้นไว้
 * จึงต้องดูจำนวนแถวที่เปลี่ยนจริง (เจอตอนสำรวจรอบ 271 · 8 ธ.ค. 2569)
 *
 *   ok = true, n > 0   เปลี่ยนได้จริง n แถว
 *   ok = false, n = 0  ไม่มีแถวให้แก้ — กติกาแถวกันไว้
 *   blocked            SQLSTATE 42501
 *   broken             error อื่นทั้งหมด
 */
export async function tryWrite(tx, userId, stmt) {
  let n = null;
  try {
    await tx.savepoint(async (sp) => {
      await sp.unsafe(`set local role authenticated`);
      await sp.unsafe(
        `select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`,
      );
      const r = await sp.unsafe(stmt);
      n = typeof r.count === "number" ? r.count : Array.isArray(r) ? r.length : 0;
      await sp.unsafe(`reset role`);
      throw new Error("__undo__");
    });
  } catch (e) {
    if (!String(e.message).includes("__undo__")) {
      const code = e.code || "";
      const message = String(e.message).split("\n")[0].slice(0, 90);
      if (code === "42501") return { ok: false, blocked: true, code, message, n: 0 };
      return { ok: false, broken: true, code, message, n: null };
    }
  }
  if (n === 0) return { ok: false, blocked: true, code: "", message: "ไม่มีแถวให้แก้ (กติกาแถวกันไว้)", n: 0 };
  return { ok: true, blocked: false, n };
}

/*
 * บัญชีที่ใช้ทดลอง — ไม่ฝังชื่อบัญชีจริงไว้ในไฟล์
 *
 * ลำดับการหา: argument ที่ส่งมา → ตัวแปรสภาพแวดล้อม → หาเอาจากบทบาทในทะเบียน
 *   node tools/qa/r271/q1.mjs --staff=ชื่อบัญชี --gm=ชื่อบัญชี
 *   QA_STAFF=ชื่อบัญชี QA_GM=ชื่อบัญชี node tools/qa/r271/q1.mjs
 *
 * ไม่ส่งอะไรเลยก็ได้ — จะหยิบบัญชีที่ใช้งานอยู่ตัวแรกของแต่ละบทบาท (เรียงตามชื่อ)
 * staff2 คือพนักงานทั่วไปคนที่สอง ใช้ทดสอบว่า "คนอื่น" แตะของเราได้ไหม
 */
const ROLE_OF = {
  staff: "staff", staff2: "staff", gm: "gm", hr: "hr", ceo: "ceo",
  sales: "sales", pm: "pm", acc: "acc", maid: "maid", intern: "intern", ps: "ps",
};

export async function actors() {
  const want = {};
  for (const a of process.argv.slice(2)) {
    const m = /^--([a-z0-9]+)=(.+)$/.exec(a);
    if (m && m[1] in ROLE_OF) want[m[1]] = m[2];
  }
  for (const k of Object.keys(ROLE_OF)) {
    const v = process.env[`QA_${k.toUpperCase()}`];
    if (v && !want[k]) want[k] = v;
  }
  const rows = await sql`
    select a.username, a.user_id, a.roles, a.employee_id, e.emp_no, e.position
      from public.user_accounts a
      left join public.employees e on e.id = a.employee_id
     where a.status = 'active'
     order by a.username`;
  const by = (name) => rows.find((r) => r.username === name) ?? null;
  const ofRole = (role, skip = []) =>
    rows.find((r) => (r.roles ?? []).includes(role) && !skip.includes(r.username)) ?? null;

  const out = {};
  const used = [];
  for (const [key, role] of Object.entries(ROLE_OF)) {
    const got = want[key] ? by(want[key]) : ofRole(role, used);
    if (got) used.push(got.username);
    out[key] = got;
  }
  /* ตัวช่วยอ่านง่าย: ไม่เจอบัญชีของบทบาทไหนให้บอกชัด ๆ ไม่ใช่พังเป็น undefined */
  out.need = (...keys) => {
    const missing = keys.filter((k) => !out[k]);
    if (missing.length) {
      console.error(`ไม่เจอบัญชีสำหรับ: ${missing.join(", ")} — ส่งมาเองได้ เช่น --${missing[0]}=ชื่อบัญชี`);
      process.exit(2);
    }
    return keys.map((k) => out[k]);
  };
  return out;
}
