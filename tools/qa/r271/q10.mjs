/*
 * PR A ข้อ 2 — เรียกฟังก์ชัน security definer ทุกตัวในฐานะ พนักงานทั่วไป
 * ดูว่าตัวไหนคืนข้อมูลของคนอื่นหรือของทั้งบริษัท (ยอดเงิน ค่าคอม เงินเดือน)
 *
 * ทุกช่องอยู่ใน savepoint · ธุรกรรมเดียวแล้วถอยคืนหมด · ไม่มีอะไรค้างในฐานข้อมูล
 * ค่าอาร์กิวเมนต์เติมจากของจริงในฐานข้อมูล และเลือก "ของคนอื่น" เสมอ (พนักงานอีกคน / ดีล / โครงการ)
 */
import { sql, actors, PAD } from "./lib.mjs";

const SKIP = new Set(["review_comment_add", "review_comment_del", "review_comment_edit",
  "review_file_approve", "review_submit", "review_set_pass", "review_open", "review_live", "review_pass_hash"]);

(async () => {
  const A = await actors();
  const me = A.staff.employee_id, other = A.staff2.employee_id, uid = A.staff.user_id;
  const pick = async (q) => (await sql.unsafe(q))[0] ?? {};
  const ids = {
    deal: (await pick(`select id from public.deals limit 1`)).id,
    project: (await pick(`select id from public.projects limit 1`)).id,
    invoice: (await pick(`select id from public.invoices limit 1`)).id,
    quotation: (await pick(`select id from public.quotations limit 1`)).id,
    claim: (await pick(`select id from public.expense_claims limit 1`)).id,
    task: (await pick(`select id from public.project_tasks limit 1`)).id,
    customer: (await pick(`select id from public.customers limit 1`)).id,
    receipt: (await pick(`select id from public.receipts limit 1`)).id,
    payment: (await pick(`select id from public.payments limit 1`)).id,
    leave: (await pick(`select id from public.leave_requests limit 1`)).id,
  };
  const pjNo = (await pick(`select pj from public.projects limit 1`)).pj ?? "PJ-0001";

  const raw = await sql`
    select p.oid, p.proname, p.prorettype::regtype::text ret,
           pg_get_function_identity_arguments(p.oid) sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname='public' and p.prosecdef and p.prokind='f'
       and p.prorettype <> 'trigger'::regtype
     order by p.proname`;
  /* แยก "ชื่อ ชนิด, ชื่อ ชนิด" ออกเป็นคู่ ๆ โดยไม่ตัดกลางวงเล็บ */
  const splitTop = (s) => {
    const out = []; let d = 0, cur = "";
    for (const ch of s) {
      if (ch === "(" || ch === "[") d += 1;
      if (ch === ")" || ch === "]") d -= 1;
      if (ch === "," && d === 0) { out.push(cur.trim()); cur = ""; continue; }
      cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };
  const fns = raw.map((f) => {
    const parts = f.sig ? splitTop(f.sig) : [];
    const names = [], types = [];
    for (const p of parts) {
      const m = /^(?:(?:IN|OUT|INOUT|VARIADIC)\s+)?([a-z0-9_]+)\s+(.+)$/i.exec(p);
      if (m) { names.push(m[1]); types.push(m[2]); } else { names.push(""); types.push(p); }
    }
    return { ...f, names, types };
  });

  const val = (name, typ) => {
    const n = (name ?? "").replace(/^p_/, "");
    if (/uuid/.test(typ)) {
      if (/^(emp|employee|who)$/.test(n)) return `'${other}'::uuid`;
      if (/deal/.test(n)) return ids.deal ? `'${ids.deal}'::uuid` : "null";
      if (/project|pj/.test(n)) return ids.project ? `'${ids.project}'::uuid` : "null";
      if (/invoice/.test(n)) return ids.invoice ? `'${ids.invoice}'::uuid` : "null";
      if (/quot/.test(n)) return ids.quotation ? `'${ids.quotation}'::uuid` : "null";
      if (/claim/.test(n)) return ids.claim ? `'${ids.claim}'::uuid` : "null";
      if (/task|file/.test(n)) return ids.task ? `'${ids.task}'::uuid` : "null";
      if (/customer/.test(n)) return ids.customer ? `'${ids.customer}'::uuid` : "null";
      return `'${other}'::uuid`;
    }
    if (/date/.test(typ)) {
      if (/^(from|start)$/.test(n)) return `(current_date - 60)`;
      if (/^(to|end)$/.test(n)) return `current_date`;
      return `current_date`;
    }
    if (/numeric|integer|bigint|double/.test(typ)) {
      if (/year/.test(n)) return "2569";
      if (/day/.test(n)) return "30";
      return "1";
    }
    if (/boolean/.test(typ)) return "true";
    if (/text\[\]/.test(typ)) return `array[]::text[]`;
    if (/jsonb/.test(typ)) return "null";
    if (/text/.test(typ)) {
      if (/month/.test(n)) return `'2026-11'`;
      if (/^(emp|employee)$/.test(n)) return `'${other}'`;
      if (/pj|project/.test(n)) return `'${pjNo}'`;
      if (/kind/.test(n)) return `'leave'`;
      if (/role/.test(n)) return `'hr'`;
      if (/type/.test(n)) return `'ลากิจ'`;
      if (/group/.test(n)) return `'month'`;
      return `''`;
    }
    return "null";
  };

  const out = [];
  try {
    await sql.begin(async (tx) => {
      for (const f of fns) {
        if (SKIP.has(f.proname)) { out.push({ f, got: "ข้าม", note: "ลิงก์ลูกค้า (โทเคนเป็นกุญแจ)" }); continue; }
        const args = f.names.map((n, i) => val(n, f.types[i])).join(", ");
        const call = `select public.${f.proname}(${args}) v`;
        let got = "?", note = "";
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`set local role authenticated`);
            await sp.unsafe(`select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true)`);
            const r = await sp.unsafe(call);
            const v = r[0] ? Object.values(r[0])[0] : null;
            const s = JSON.stringify(v ?? null);
            const empty = s === "null" || s === "[]" || s === "{}" || s === "false" || s === '"0"' || s === "0";
            got = empty ? "ว่าง" : "คืนข้อมูล";
            note = s.slice(0, 120);
            await sp.unsafe(`reset role`);
            throw new Error("__undo__");
          });
        } catch (e) {
          if (!String(e.message).includes("__undo__")) {
            const c = e.code || "-";
            got = c === "42501" ? "ถูกกัน" : c === "P0001" ? "ถูกกัน (ด่าน)" : "เรียกไม่ได้";
            note = `${c} ${String(e.message).split("\n")[0].slice(0, 70)}`;
          }
        }
        out.push({ f, args, got, note });
      }
      throw new Error("__rollback__");
    });
  } catch (e) {
    if (e.message !== "__rollback__") console.error("หยุดกลางทาง", e.code, e.message);
  }

  const data = out.filter((r) => r.got === "คืนข้อมูล");
  console.log(`ฟังก์ชัน security definer ที่ไม่ใช่ trigger: ${fns.length} ตัว`);
  console.log(`   คืนข้อมูลให้ staff ${data.length} · ว่าง ${out.filter((r) => r.got === "ว่าง").length} · ถูกกัน ${out.filter((r) => String(r.got).startsWith("ถูกกัน")).length} · เรียกไม่ได้/เทสต์เติมค่าไม่ถูก ${out.filter((r) => r.got === "เรียกไม่ได้").length}`);
  console.log(`\n══ ตัวที่คืนข้อมูลกลับมาให้ staff (ต้องดูทีละตัวว่าเป็นของคนอื่นไหม) ══`);
  for (const r of data) console.log(`   ${PAD(r.f.proname, 28)} (${(r.args ?? "").slice(0, 40)}) → ${r.note}`);
  console.log(`\n══ ตัวที่เรียกไม่ได้ (ส่วนใหญ่คือเทสต์เติมค่าไม่ถูก ไม่ใช่ด่านกัน) ══`);
  for (const r of out.filter((x) => x.got === "เรียกไม่ได้")) console.log(`   ${PAD(r.f.proname, 28)} ${r.note}`);
  await sql.end();
})();
