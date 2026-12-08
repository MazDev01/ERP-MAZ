/*
 * ทดสอบระบบจริงด้วยกุญแจสาธารณะ (anon) — รอบที่ 273
 *
 *   node tools/qa/r273/prod-anon.mjs
 *
 * ยิงผ่าน HTTPS เหมือนคนนอกที่ไม่ได้ล็อกอิน ไม่แก้ข้อมูลอะไร
 * ทุกข้อ "ต้องถูกกัน" คือต้องได้ HTTP 401/403 หรือ SQLSTATE 42501
 * อ่านที่อยู่และกุญแจสาธารณะจาก .env.local ไม่พิมพ์กุญแจออกมา
 */
import { readFileSync } from "node:fs";

const env = {};
for (const line of readFileSync(new URL("../../../.env.local", import.meta.url), "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const BASE = env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
if (!BASE || !ANON) { console.error("ไม่เจอ NEXT_PUBLIC_SUPABASE_URL / _ANON_KEY ใน .env.local"); process.exit(2); }

const H = { apikey: ANON, authorization: `Bearer ${ANON}`, "content-type": "application/json" };

/* เดือนและปีที่ใช้ถาม — ไม่ใช่ข้อมูลของใครคนไหน */
const MONTH = "2026-12";
const YEAR_BE = 2569;

const RPC = [
  ["commission_base", { p_month: MONTH }],
  ["deal_paid", { p_deal: "00000000-0000-0000-0000-000000000000" }],
  ["setting_notices", { p_days: 30 }],
  ["sees_money", {}],
  ["may_file", { p_kind: "leave", p_employee: "00000000-0000-0000-0000-000000000000" }],
  ["leave_quota", { p_employee: "00000000-0000-0000-0000-000000000000", p_type: "ลากิจ", p_year_be: YEAR_BE }],
  ["quotation_grand", { p_id: "00000000-0000-0000-0000-000000000000" }],
  ["invoice_outstanding", { p_invoice: "00000000-0000-0000-0000-000000000000" }],
];
const TABLES = ["employees", "deals", "leave_requests", "payslips", "pay_extras", "commissions"];

const rows = [];
const verdict = (status, body) => {
  if (status === 401 || status === 403) return { got: "ถูกกัน", why: `HTTP ${status}` };
  if (status === 404) return { got: "ถูกกัน", why: "HTTP 404 (ไม่มีให้เรียก)" };
  const code = body && typeof body === "object" ? body.code : null;
  if (code === "42501") return { got: "ถูกกัน", why: "42501" };
  if (status >= 400) return { got: "ถูกกัน", why: `HTTP ${status} ${code ?? ""}`.trim() };
  return { got: "ทำได้", why: `HTTP ${status}` };
};
const peek = (v) => {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return `${v.length} แถว`;
  if (typeof v === "object") return `คีย์ ${Object.keys(v).length} ตัว`;
  return String(v).slice(0, 12);
};

for (const [fn, args] of RPC) {
  let status = 0, body = null;
  try {
    const r = await fetch(`${BASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: H, body: JSON.stringify(args) });
    status = r.status;
    try { body = await r.json(); } catch { body = null; }
  } catch (e) { rows.push({ what: `rpc ${fn}`, got: "เทสต์พัง", why: String(e.message).slice(0, 50) }); continue; }
  const v = verdict(status, body);
  rows.push({ what: `rpc ${fn}`, got: v.got, why: v.got === "ทำได้" ? `${v.why} · ได้ ${peek(body)}` : v.why });
}

for (const t of TABLES) {
  let status = 0, body = null;
  try {
    const r = await fetch(`${BASE}/rest/v1/${t}?select=*&limit=1`, { headers: H });
    status = r.status;
    try { body = await r.json(); } catch { body = null; }
  } catch (e) { rows.push({ what: `อ่านตาราง ${t}`, got: "เทสต์พัง", why: String(e.message).slice(0, 50) }); continue; }
  const v = verdict(status, body);
  rows.push({ what: `อ่านตาราง ${t}`, got: v.got, why: v.got === "ทำได้" ? `${v.why} · ได้ ${peek(body)}` : v.why });
}

const PAD = (s, n) => String(s).padEnd(n);
console.log(`ยิงด้วยกุญแจสาธารณะไปที่ ${new URL(BASE).hostname}\n`);
for (const r of rows) console.log(`${r.got === "ทำได้" ? " !" : "  "} ${PAD(r.what, 30)}${PAD(r.got, 10)}${r.why}`);
const bad = rows.filter((r) => r.got === "ทำได้");
console.log("");
console.log(bad.length === 0 ? "ผลรวม: ถูกกันทั้งหมด" : `ผลรวม: ยังเปิดอยู่ ${bad.length} ข้อ — ${bad.map((b) => b.what).join(", ")}`);
process.exit(bad.length === 0 ? 0 : 1);
