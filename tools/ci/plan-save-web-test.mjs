#!/usr/bin/env node
/*
 * หน้าเว็บบันทึกแผนไม่ผ่านต้องบอก และร่างต้องยังอยู่ (#40 · รอบที่ 306)
 *
 *   node tools/ci/plan-save-web-test.mjs
 *
 * ของเดิมทิ้งผลของคำสั่งบันทึกแผน จดว่า "ปรับแผนงานของโปรเจค" แล้วลบร่าง
 * ยืนยันแผนใหม่ก็ไม่ดูผล ดีลที่มีโปรเจคเดินอยู่แล้วจึงเงียบ ส่วนการเขียนเป็นหลายคำขอ พังกลางทางได้ครึ่งแผน
 */
import { loadApp } from "./lib-fake-supabase.mjs";

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(60)} ได้ ${String(got).padEnd(16)} ต้องได้ ${want}`);
};

const project = {
  id: "p1", pj: "PJ-1", service: "website", name: "งาน", cus: "ก", quo: "", scope: "", pm: "PM", status: "running",
  start_on: "2026-12-01", due: "2026-12-31", tone: "a", phases: [], deals: null, invoices: null,
};
const inbox = {
  id: "i1", pj: "PJ-2", service: "website", cus: "ข", quo: "", scope: "", items: [], stage: "plan",
  seqs: 1, phases: [], assign_whos: [], docs: [], deals: null, invoices: null,
};
const task = {
  id: "t1", project_id: "p1", idx: 0, name: "เดิม", phase: 0, whos: [], status: "todo", pct: 0, files: [], subs: [],
};

/* ผลของคำสั่งบันทึกที่ฐานข้อมูลจะตอบ — เปลี่ยนต่อฉาก */
let save = { data: { ok: true }, error: null };
let create = { data: { ok: true, id: "p2", pj: "PJ-2" }, error: null };
const app = loadApp({
  answer: (c) => {
    if (c.rpc === "project_plan_save") return save;
    if (c.rpc === "pm_project_create") return create;
    if (c.rpc === "project_money" || c.rpc === "inbox_money") return { data: [], error: null };
    if (!c.table) return;
    const one = c.ops.some(([o]) => o === "maybeSingle" || o === "single");
    const rows = { projects: [project], project_inbox: [inbox], project_tasks: [task] }[c.table] ?? [];
    return { data: one ? (rows[0] ?? null) : rows, error: null };
  },
});

const store = await app.load("lib/pm-store.ts");
for (let i = 0; i < 100 && !store.pmNow().projects.length; i += 1) await new Promise((r) => setTimeout(r, 10));

const phases = [{ name: "เฟส", role: "ba", start: "2026-12-01", end: "2026-12-31" }];
const planned = [{ from: 0, name: "เดิม", phase: 0, whos: [], start: "2026-12-01", due: "2026-12-05" }];

/* สั่งหนึ่งครั้ง แล้วดูว่าหลังจากนั้นหน้าเว็บเขียนอะไรต่อ */
async function act(fn) {
  for (let i = 0; i < 100 && !store.pmNow().projects.length; i += 1) await new Promise((r) => setTimeout(r, 10));
  const from = app.calls.length;
  const res = await fn();
  const mine = app.calls.slice(from);
  const wrote = (table, op) => mine.filter((c) => c.table === table && c.ops.some(([o]) => o === op)).length;
  return {
    res,
    acts: wrote("project_acts", "insert"),
    draftGone: wrote("project_drafts", "delete"),
    rpc: (name) => mine.find((c) => c.rpc === name)?.args,
    direct: ["upsert", "update", "delete", "insert"].reduce((n, op) => n + wrote("project_tasks", op), 0),
  };
}
const replan = () => act(() => store.replanProject("PJ-1", planned, phases));
const confirm = () => act(() => store.confirmPlan("PJ-2", planned.map((t) => ({ ...t, from: undefined })), "PM", phases));

save = { data: null, error: { message: "ส่งตรวจแล้ว ลบไม่ได้: ใบส่งแล้ว" } };
let r = await replan();
check("แก้แผนไม่ผ่าน หน้าเว็บรู้ว่าไม่สำเร็จ", r.res?.ok, false);
check("บอกเหตุจากฐานข้อมูล", r.res?.message?.includes("ส่งตรวจแล้ว ลบไม่ได้"), true);
check("ไม่จดว่าปรับแผนแล้ว", r.acts, 0);
check("ร่างยังอยู่", r.draftGone, 0);

save = { data: { ok: false, reason: "denied" }, error: null };
r = await replan();
check("ฐานข้อมูลตอบว่าไม่มีสิทธิ์ ก็ถือว่าไม่สำเร็จ", `${r.res?.ok}/${r.draftGone}`, "false/0");

save = { data: { ok: true }, error: null };
r = await replan();
check("แก้แผนผ่าน", r.res?.ok, true);
check("ส่งลำดับเดิมของใบงานไปด้วย", r.rpc("project_plan_save")?.p_previous?.join(), "0");
check("บันทึกแผนด้วยคำขอเดียว ไม่เขียนตารางงานตรง", r.direct, 0);
check("แล้วจึงจดความเคลื่อนไหวและทิ้งร่าง", `${r.acts}/${r.draftGone}`, "1/1");

create = { data: null, error: { message: 'duplicate key value violates unique constraint "projects_one_live_per_deal"' } };
r = await confirm();
check("ดีลมีโปรเจคเดินอยู่แล้ว หน้าเว็บรู้ว่าไม่สำเร็จ", r.res?.ok, false);
check("บอกเป็นภาษาคน", r.res?.message?.includes("มีโปรเจคที่ยังเดินอยู่แล้ว"), true);
check("ร่างยังอยู่", r.draftGone, 0);

create = { data: { ok: false, reason: "dup" }, error: null };
r = await confirm();
check("งานนี้เปิดโปรเจคไปแล้ว ก็ไม่เงียบ", `${r.res?.ok}/${Boolean(r.res?.message)}`, "false/true");

create = { data: { ok: true, id: "p2", pj: "PJ-2" }, error: null };
r = await confirm();
check("ยืนยันแผนผ่าน", r.res?.ok, true);
check("ส่งงานไปกับคำขอเปิดโปรเจค", r.rpc("pm_project_create")?.p?.tasks?.length, 1);
check("ไม่ใส่งานเป็นคำขอที่สอง", r.direct, 0);

console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
