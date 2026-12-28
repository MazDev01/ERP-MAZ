#!/usr/bin/env node
/*
 * ชุดทดสอบ "โอนโปรเจคย้ายผู้ดูแล ไม่ย้ายเจ้าของค่าคอม" (PRJ-P10 · รอบที่ 510)
 *
 *   node tools/ci/project-transfer-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: รอบ 499 ให้ pm_transfer_project ย้าย projects.pm_id ไปที่ผู้รับโอน
 * แต่ pm_id คือฐานจ่ายค่าคอม PM และถูกล็อกด้วยทริกเกอร์ projects_owner_lock (รอบ 301)
 * การโอนทุกครั้งจึง raise commission_owner_locked = ฟีเจอร์โอนพังบนโปรดักชัน
 * รอบ 510 แยก handler_id (ผู้ดูแล เปลี่ยนได้) ออกจาก pm_id (เจ้าของค่าคอม คงที่)
 *
 * ชุดนี้ยืนยัน: โอนสำเร็จ · pm_id ไม่ขยับ · ล็อกค่าคอมยังอยู่ · สิทธิ์แก้ไป handler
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
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(58)} ได้ ${String(got).padEnd(16)} ต้องได้ ${want}`);
};

/* ทำในฐานะผู้ใช้คนนั้น — คืนค่าคอลัมน์เดียว (object ถ้าเป็น jsonb) หรือ "ถูกกัน:<code>" */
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
    const who = async (role) => (await tx`select a.user_id, a.employee_id, e.emp_no
        from public.user_accounts a join public.employees e on e.id = a.employee_id
       where a.status = 'active' and ${role} = any(a.roles) order by a.username limit 1`)[0];
    const pm = await who("pm");     /* คนสั่งโอน (can_edit_pm) */
    const acc = await who("acc");   /* ผู้รับโอน (ไม่ใช่ pm/gm/ceo) */
    const staff = await who("maid");/* เจ้าของค่าคอมเดิม (ไม่ใช่ pm) */
    if (!pm || !acc || !staff) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชี pm/acc/พนักงานทั่วไปให้ทดสอบ");

    /* โปรเจค pm_id = staff (เจ้าของค่าคอม ไม่ใช่ pm) · handler_id ว่าง ยังไม่เคยโอน */
    const [pj] = await tx`insert into public.projects (pj, name, pm, pm_id)
      values (${"PJ-T-" + rnd()}, 'โปรเจคทดสอบโอน', ${staff.emp_no}, ${staff.employee_id})
      returning id, pj`;

    const transfer = (user, toEmp, toName, why) => asUser(tx, user.user_id,
      `select public.pm_transfer_project('${pj.pj}', '${toEmp}', '${toName}', '${why}') r`);
    const canEdit = (user) => asUser(tx, user.user_id,
      `select public.can_edit_project('${pj.id}') r`);
    const row = async () => (await tx`select pm, pm_id, handler_id from public.projects where id = ${pj.id}`)[0];

    /* ── 1. สิทธิ์เรียก ── */
    check("พนักงานทั่วไปสั่งโอนไม่ได้", (await transfer(staff, acc.emp_no, "ผู้รับ", "ลองโอน")).reason, "denied");
    check("ไม่ให้เหตุผลโอนไม่ได้", (await transfer(pm, acc.emp_no, "ผู้รับ", "")).reason, "bad_input");

    /* ── 2. ก่อนโอน: เจ้าของเดิมแก้ได้ (fallback pm_id) · คนนอกแก้ไม่ได้ ── */
    check("ก่อนโอน เจ้าของค่าคอมแก้โปรเจคได้ (fallback pm_id)", await canEdit(staff), "true");
    check("ก่อนโอน คนนอกแก้ไม่ได้", await canEdit(acc), "false");

    /* ── 3. โอนสำเร็จ — ย้ายชื่อ+handler ไม่แตะ pm_id ── */
    const done = await transfer(pm, acc.emp_no, "ผู้รับโอน", "ย้ายงานให้ดูแลต่อ");
    check("โอนสำเร็จ", done.ok, true);
    const after = await row();
    check("pm_id (ฐานค่าคอม) ไม่ขยับ — ยังเป็นเจ้าของเดิม", after.pm_id === staff.employee_id, true);
    check("handler_id ย้ายไปผู้รับโอน", after.handler_id === acc.employee_id, true);
    check("ชื่อผู้ดูแลบนโปรเจคเปลี่ยนตามผู้รับโอน", after.pm, "ผู้รับโอน");
    check("ลงประวัติการโอนหนึ่งแถว",
      (await tx`select 1 from public.project_transfers where project_id = ${pj.id}`).length, 1);

    /* ── 4. หลังโอน: สิทธิ์แก้ย้ายไปผู้ดูแลใหม่ เจ้าของค่าคอมเดิมหลุดสิทธิ์ ── */
    check("หลังโอน ผู้รับโอนแก้โปรเจคได้ (handler_id)", await canEdit(acc), "true");
    check("หลังโอน เจ้าของค่าคอมเดิมแก้ไม่ได้แล้ว", await canEdit(staff), "false");

    /* ── 5. โอนให้คนเดิมซ้ำ = ไม่ทำอะไร ไม่ลงประวัติหลอก ── */
    const again = await transfer(pm, acc.emp_no, "ผู้รับโอน", "โอนซ้ำ");
    check("โอนให้ชื่อเดิมซ้ำ นับเป็น noop", `${again.ok}/${again.noop}`, "true/true");
    check("โอนซ้ำไม่เพิ่มแถวประวัติ",
      (await tx`select 1 from public.project_transfers where project_id = ${pj.id}`).length, 1);

    /* ── 6. ล็อกค่าคอมยังอยู่จริง — ฝืนย้าย pm_id ตรง ๆ โดนกัน (regression guard) ── */
    check("ฝืน update pm_id ของโปรเจคที่เปิดแล้วไม่ได้",
      await asUser(tx, pm.user_id, `update public.projects set pm_id = '${acc.employee_id}' where id = '${pj.id}'`),
      "ถูกกัน:P0001");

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
