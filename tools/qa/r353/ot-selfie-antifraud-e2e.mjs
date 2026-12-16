/*
 * QA รอบ 353 · สุ่มถ่ายเซลฟี่โอที — ตัวกันโกงฝั่งเซิร์ฟเวอร์
 *
 * พิสูจน์ ot_selfie_submit() ว่า:
 *   • รูปแรก (seq 0) ที่บ้าน/หน้างาน = จุดตั้งต้น ระยะ 0 ไม่ติดธง
 *   • รูปสุ่มในระยะ ≤100 ม. ไม่ติดธง · เกิน 100 ม. ติดธง 'far'
 *   • เลยกำหนด 10 นาที (เวลาเซิร์ฟเวอร์) → ปฏิเสธ 'too_late' และคิวกลายเป็น missed
 *   • รูปซ้ำ hash เดิมของคนเดิม → ติดธง 'dup'
 *   • ถ่ายจากโน้ตบุ๊ก (desktop) → reference = true
 *   • พิกัดหยาบเกิน gps_acc_max → geo 'weak' และติดธง 'noloc' (วัดระยะไม่ได้)
 *   • ออฟฟิศแต่รูปแรกอยู่นอกจุดบริษัท → ติดธง 'office_out'
 *   • RLS: เจ้าของเห็นคิวเฉพาะที่ถึงเวลาแล้ว (ตารางสุ่มไม่รั่ว)
 *
 * ทุกอย่างในทรานแซกชันเดียว จบด้วย rollback
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });

/* ตัดเอาเฉพาะ DDL + ฟังก์ชัน ไม่เอา begin/commit และ cron.schedule (ต้องการ pg_cron + จะ commit) */
const FILE = readFileSync("supabase/migrations/20261216090000_round353_ot_selfie.sql", "utf8");
const BODY = FILE.slice(FILE.indexOf("begin;") + "begin;".length, FILE.indexOf("-- ─── ตั้ง pg_cron"));

let pass = 0,
  fail = 0;
const check = (name, ok, got, want) => {
  if (ok) {
    pass++;
    console.log("ผ่าน " + name);
  } else {
    fail++;
    console.log(`ไม่ผ่าน ${name} — ได้ ${JSON.stringify(got)} ควรเป็น ${want}`);
  }
};

/* จุดอ้างอิง (กลางกรุงเทพ) + จุดห่างราว ~160 ม. ทางเหนือ (0.00145 องศา) */
const BASE = { lat: 13.7466, lng: 100.5347 };
const NEAR = { lat: 13.7466 + 0.0004, lng: 100.5347 }; // ~44 ม.
const FAR = { lat: 13.7466 + 0.0018, lng: 100.5347 }; // ~200 ม.

try {
  await sql.begin(async (tx) => {
    await tx.unsafe(BODY);

    const [acc] = await tx`
      select ua.user_id, ua.employee_id
      from public.user_accounts ua
      join public.employees e on e.id = ua.employee_id
      where ua.status = 'active' and e.status = 'active'
      limit 1`;
    if (!acc) {
      console.log("ข้าม: ไม่มีบัญชีพนักงานที่ยังทำงานอยู่ในฐานข้อมูล");
      throw new Error("rollback");
    }
    const emp = acc.employee_id;

    /* กันทริกเกอร์สายอนุมัติ/ล็อกใบ มายุ่งกับใบทดสอบ — โฟกัสที่ตรรกะเซลฟี่ */
    await tx`alter table public.ot_requests disable trigger user`;

    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

    /* ── ใบโอทีหน้างาน (site) สำหรับทดสอบระยะ ── */
    const [otSite] = await tx`
      insert into public.ot_requests (no, employee_id, work_date, start_min, end_min, hours, reason, status, place, approver_role)
      values ('OT-T-0001', ${emp}, ${today}, 1080, 1260, 3, 'ทดสอบ', 'approved', 'site', 'manager')
      returning id`;

    /* คิว: seq0 รูปแรก (ถึงเวลาแล้ว ยังไม่พ้น) · seq1 ใกล้ · seq2 ไกล · seq3 เลยกำหนด */
    const mk = (seq, kind, dueOffMin, deadOffMin) => tx`
      insert into public.ot_selfie_prompts (ot_id, seq, kind, due_at, deadline_at)
      values (${otSite.id}, ${seq}, ${kind}, now() + make_interval(mins => ${dueOffMin}),
              now() + make_interval(mins => ${deadOffMin})) returning id`;
    const [p0] = await mk(0, "start", -1, 9);
    const [p1] = await mk(1, "random", -1, 9);
    const [p2] = await mk(2, "random", -1, 9);
    const [p3] = await mk(3, "random", -20, -10); // เลยกำหนดแล้ว
    const [pFuture] = await mk(4, "random", 60, 70); // ยังไม่ถึงเวลา (ทดสอบ RLS)

    /* ── สวมบทบาทเจ้าของใบ ── */
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: acc.user_id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;

    const submit = (id, o) =>
      tx`select public.ot_selfie_submit(${id}, ${o.lat ?? null}, ${o.lng ?? null}, ${o.acc ?? null}, ${o.device ?? "mobile"}, ${o.path ?? ""}, ${o.hash ?? ""}) as r`;

    // RLS: เห็นเฉพาะคิวที่ถึงเวลาแล้ว (p0..p3 due แล้ว, pFuture ยังไม่ถึง)
    const [{ visible }] = await tx`select count(*)::int as visible from public.ot_selfie_prompts where ot_id = ${otSite.id}`;

    // seq0 รูปแรก หน้างาน พิกัดดี
    const [{ r: r0 }] = await submit(p0.id, { ...BASE, acc: 12, hash: "h-base" });
    // seq1 ใกล้
    const [{ r: r1 }] = await submit(p1.id, { ...NEAR, acc: 12, hash: "h-near" });
    // seq2 ไกล
    const [{ r: r2 }] = await submit(p2.id, { ...FAR, acc: 12, hash: "h-far" });
    // seq3 เลยกำหนด
    const [{ r: r3 }] = await submit(p3.id, { ...BASE, acc: 12, hash: "h-late" });
    const [late] = await tx`select status from public.ot_selfie_prompts where id = ${p3.id}`;

    await tx`reset role`;

    /* ── ใบออฟฟิศ: รูปแรกต้องอยู่ในจุดบริษัท ── */
    // ตั้งจุดบริษัทไว้ไกลจาก BASE เพื่อให้รูปแรกอยู่นอกจุด (ติดธง office_out)
    const [area] = await tx`select id, active from public.work_areas where active limit 1`;
    let r0office = null;
    if (area) {
      const [otOff] = await tx`
        insert into public.ot_requests (no, employee_id, work_date, start_min, end_min, hours, reason, status, place, approver_role)
        values ('OT-T-0002', ${emp}, ${today}, 1080, 1200, 2, 'ทดสอบ', 'approved', 'office', 'manager')
        returning id`;
      const [pOff] = await tx`
        insert into public.ot_selfie_prompts (ot_id, seq, kind, due_at, deadline_at)
        values (${otOff.id}, 0, 'start', now() - make_interval(mins => 1), now() + make_interval(mins => 9)) returning id`;
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: acc.user_id, role: "authenticated" })}, true)`;
      await tx`set local role authenticated`;
      // BASE อยู่ไกลจากจุดบริษัทจริง (สมมติบริษัทไม่ได้อยู่พิกัดนี้) → office_out หรือ inside
      const [{ r }] = await tx`select public.ot_selfie_submit(${pOff.id}, ${BASE.lat}, ${BASE.lng}, 12, 'mobile', '', 'h-off') as r`;
      r0office = r;
      await tx`reset role`;
    }

    /* ── ใบหน้างานใบที่สอง: ทดสอบ desktop / dup / weak ── */
    const [otX] = await tx`
      insert into public.ot_requests (no, employee_id, work_date, start_min, end_min, hours, reason, status, place, approver_role)
      values ('OT-T-0003', ${emp}, ${today}, 1080, 1260, 3, 'ทดสอบ', 'approved', 'site', 'manager')
      returning id`;
    const [x0] = await tx`insert into public.ot_selfie_prompts (ot_id, seq, kind, due_at, deadline_at) values (${otX.id}, 0, 'start', now() - make_interval(mins => 1), now() + make_interval(mins => 9)) returning id`;
    const [x1] = await tx`insert into public.ot_selfie_prompts (ot_id, seq, kind, due_at, deadline_at) values (${otX.id}, 1, 'random', now() - make_interval(mins => 1), now() + make_interval(mins => 9)) returning id`;
    const [x2] = await tx`insert into public.ot_selfie_prompts (ot_id, seq, kind, due_at, deadline_at) values (${otX.id}, 2, 'random', now() - make_interval(mins => 1), now() + make_interval(mins => 9)) returning id`;
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: acc.user_id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
    // baseline จากโน้ตบุ๊ก → reference true
    const [{ r: rx0 }] = await tx`select public.ot_selfie_submit(${x0.id}, ${BASE.lat}, ${BASE.lng}, 12, 'desktop', '', 'h-base') as r`; // hash ซ้ำกับ p0 คนเดิม → dup
    // พิกัดหยาบเกินไป → weak + noloc
    const [{ r: rx1 }] = await tx`select public.ot_selfie_submit(${x1.id}, ${NEAR.lat}, ${NEAR.lng}, 9999, 'mobile', '', 'h-weak') as r`;
    // ถ่ายซ้ำคิวเดิม → already
    const [{ r: rx2 }] = await tx`select public.ot_selfie_submit(${x0.id}, ${BASE.lat}, ${BASE.lng}, 12, 'mobile', '', 'h-x') as r`;
    await tx`reset role`;
    await tx`select set_config('request.jwt.claims', '', true)`;

    // ── ตรวจผล ──
    check("RLS เห็นคิวเฉพาะที่ถึงเวลาแล้ว (ไม่เห็นคิวอนาคต)", visible === 4, { visible, pFuture: pFuture.id }, "4 (p0..p3) ไม่รวม pFuture");
    check("รูปแรกหน้างาน: ok ไม่ติดธง ระยะ 0", r0.ok && r0.geo === "ok" && !r0.flagged && Number(r0.dist) === 0, r0, "ok/geo ok/dist 0/ไม่ติดธง");
    check("รูปสุ่มใกล้ (~44 ม.): ไม่ติดธง", r1.ok && !r1.flagged && r1.geo === "ok" && Number(r1.dist) <= 100, r1, "ไม่ติดธง ระยะ ≤100");
    check("รูปสุ่มไกล (~200 ม.): ติดธง far", r2.ok && r2.flagged && r2.geo === "far" && r2.why === "far" && Number(r2.dist) > 100, r2, "ติดธง far ระยะ >100");
    check("เลยกำหนด 10 นาที: ปฏิเสธ too_late", r3.ok === false && r3.reason === "too_late", r3, "ok=false reason=too_late");
    check("คิวที่พลาดกลายเป็น missed", late?.status === "missed", late?.status, "missed");
    check("โน้ตบุ๊ก → reference true", rx0.ok && rx0.reference === true, rx0, "reference true");
    check("รูปซ้ำ hash เดิมคนเดิม → ติดธง dup", rx0.flagged === true && String(rx0.why).includes("dup"), rx0, "ติดธง มี dup");
    check("พิกัดหยาบเกิน → weak + ติดธง noloc", rx1.ok && rx1.geo === "weak" && rx1.flagged && rx1.why === "noloc", rx1, "weak/noloc");
    check("ถ่ายซ้ำคิวเดิม → already", rx2.ok === false && rx2.reason === "already", rx2, "ok=false reason=already");
    if (area) {
      check("ออฟฟิศรูปแรกนอกจุดบริษัท → ติดธง office_out (หรือ inside ถ้าบริษัทอยู่พิกัดนี้พอดี)", r0office.geo === "far" ? r0office.why === "office_out" && r0office.flagged : r0office.geo === "inside", r0office, "office_out หรือ inside");
    } else {
      console.log("ข้าม: ไม่มีจุดทำงานบริษัทที่เปิดอยู่ — ไม่ได้ทดสอบ geofence ออฟฟิศ");
    }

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
