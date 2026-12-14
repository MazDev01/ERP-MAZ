#!/usr/bin/env node
/*
 * หน้าที่ต้องมีพารามิเตอร์ ต้องบอกว่าไม่พบ ไม่ใช่พังทั้งหน้า (รอบที่ 316)
 *
 *   node --env-file=.env.local tools/qa/r316/live-dynamic.mjs
 *
 * ฐานจริงยังไม่มีข้อมูลฝั่งขาย บัญชี และโปรเจคเลยสักแถว จึงทดสอบด้วยเลขที่ไม่มีจริง
 * สิ่งที่ต้องได้คือหน้าบอกว่าหาไม่เจอ ไม่ใช่ 500 หรือจอขาว
 * อ่านอย่างเดียว ไม่เขียนอะไร
 */
const BASE = process.env.QA_URL || "https://erp-maz.vercel.app";
/*
 * ไม่มีบัญชีทดสอบก็ข้ามไปเลย (รหัสจบ 2) ห้ามยิงล็อกอินด้วยค่าว่าง
 * เพราะนั่นคือการล็อกอินผิดหนึ่งครั้งบนระบบจริง และไปกินโควตาด่านกันยิงรัว
 */
const USER = process.env.QA_USER ?? "", PWD = process.env.QA_PW ?? "";
if (!USER || !PWD) { console.error("ข้าม: ต้องมี QA_USER และ QA_PW ใน env"); process.exit(2); }

let jar = "";
{
  const res = await fetch(`${BASE}/api/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: USER, password: PWD }),
  });
  const set = res.headers.getSetCookie?.() ?? [];
  jar = set.map((l) => l.split(";")[0]).join("; ");
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.ok === false) { console.error(`เข้าสู่ระบบไม่ผ่าน ${res.status} ${out.reason ?? ""}`); process.exit(1); }
}

const NOPE = "ZZ-ไม่มีจริง-000";
const routes = [
  `/acc/billing/invoice/${NOPE}`, `/acc/quotations/${NOPE}`, `/acc/receipts/${NOPE}`,
  `/ceo/sales/contracts/${NOPE}`, `/ceo/sales/deals/${NOPE}`, `/ceo/sales/quotations/${NOPE}`,
  `/deals/${NOPE}`, `/deals/${NOPE}/contract`, `/leads/${NOPE}`,
  `/pm/projects/${NOPE}`, `/quotations/${NOPE}`, `/review/${NOPE}`,
];

let bad = 0;
for (const r of routes) {
  let res, html = "";
  try {
    res = await fetch(`${BASE}${encodeURI(r)}`, { headers: { cookie: jar }, redirect: "manual" });
    html = await res.text();
  } catch (e) {
    bad += 1; console.log(`ไม่ผ่าน ${r} — ต่อไม่ได้ ${String(e.message).slice(0, 50)}`); continue;
  }
  const crash = res.status >= 500 || /Application error: a (client|server)-side exception/.test(html);
  const empty = res.status === 200 && html.length < 800;
  const ok = !crash && !empty;
  if (!ok) bad += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${r.padEnd(40)} HTTP ${res.status} · ${String(html.length).padStart(6)} ไบต์${crash ? " · หน้าพัง" : empty ? " · จอว่าง" : ""}`);
}
console.log(bad === 0 ? `\nผลรวม: ทั้ง ${routes.length} หน้ารับเลขที่ไม่มีจริงได้โดยไม่พัง` : `\nผลรวม: ไม่ผ่าน ${bad} หน้า`);
process.exit(bad === 0 ? 0 : 1);
