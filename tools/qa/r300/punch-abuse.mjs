#!/usr/bin/env node
/*
 * ยิงตอกบัตรแบบคนไม่ซื่อ (รอบที่ 300 ข้อ 4)
 *
 *   node tools/qa/r300/punch-abuse.mjs --url <ที่อยู่ฐานข้อมูลใน Docker พอร์ต 55435>
 *
 * ทำใน Docker เท่านั้น — สคริปต์ปฏิเสธที่อยู่บนคลาวด์
 * ทุกข้อทำผ่านทางเดียวกับที่เว็บใช้ (RPC + PostgREST) ในฐานะผู้ใช้จริงด้วย RLS
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL;
if (!URL_IN || /supabase\.co|pooler\.supabase/.test(URL_IN)) {
  console.error("ต้องเป็นฐานข้อมูลทดสอบในเครื่อง — ห้ามชี้ไปที่ระบบจริง");
  process.exit(2);
}
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(50)} ได้ ${String(got).padEnd(26)} ต้องได้ ${want}`);
};

const A = "00000000-0000-4000-9000-000000000009";
const U_A = "00000000-0000-4000-8000-000000000009";
const U_B = "00000000-0000-4000-8000-000000000008";
const U_HR = "00000000-0000-4000-8000-000000000002";

async function asUser(userId, stmt) {
  try {
    let out = "ทำได้";
    await sql.begin(async (tx) => {
      await tx.unsafe(`set local role authenticated`);
      await tx.unsafe(`select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`);
      const r = await tx.unsafe(stmt);
      if (r.length && r[0]) out = JSON.stringify(Object.values(r[0])[0]);
      else if (r.command && r.command !== "SELECT") out = r.count > 0 ? `แก้ได้จริง ${r.count} แถว` : "ไม่มีแถวให้แก้";
    });
    return out;
  } catch (e) {
    return "ถูกกัน:" + (e.code ?? "-");
  }
}
const reason = (json) => { try { const o = JSON.parse(json); return o.ok === true ? "ok" : o.reason; } catch { return json; } };

const area = (await sql`select lat, lng, radius_m from public.work_areas where active limit 1`)[0];
console.log(`พื้นที่เข้างาน รัศมี ${area.radius_m} ม. · ความแม่นยำที่ยอมรับ ${(await sql`select public.gps_acc_max() a`)[0].a} ม. · เว้นระยะ ${(await sql`select public.punch_gap_min() g`)[0].g} นาที`);

/* ล้างของเก่าในวันนี้ก่อน ไม่ให้ลำดับใบค้าง */
await sql`delete from public.punches where work_date >= (now() at time zone 'Asia/Bangkok')::date - 1`;

console.log("\n── ด่านตำแหน่ง ──");
const far = `select public.clock_punch('in', 13.7563, 100.5018, 10) r`;          // กรุงเทพ
const near = `select public.clock_punch('in', ${area.lat}, ${area.lng}, 10) r`;
check("พิกัดปลอมไกลจากที่ทำงาน (กรุงเทพ)", reason(await asUser(U_A, far)), "outside");
check("ไม่ส่งพิกัดมาเลย", reason(await asUser(U_A, `select public.clock_punch('in', null, null, null) r`)), "nogps");
check("พิกัดเกินช่วงที่เป็นไปได้ (lat 999)", reason(await asUser(U_A, `select public.clock_punch('in', 999, 999, 5) r`)), "nogps");
check("ความแม่นยำแย่กว่าที่ยอมรับ (500 ม.)", reason(await asUser(U_A, `select public.clock_punch('in', ${area.lat}, ${area.lng}, 500) r`)), "weak");
check("ความแม่นยำติดลบ", reason(await asUser(U_A, `select public.clock_punch('in', ${area.lat}, ${area.lng}, -1) r`)), "nogps");
check("อยู่ในพื้นที่จริง ตอกได้", reason(await asUser(U_A, near)), "ok");

const row = (await sql`select geo_status, dist_m, acc, by_hr, created_by from public.punches order by at desc limit 1`)[0];
check("ระบบคิดระยะทางเองที่เซิร์ฟเวอร์ (ไม่เชื่อค่าจากมือถือ)", row.geo_status + "/" + row.dist_m, "inside/0");
check("บันทึกว่าใครเป็นคนกด", row.created_by === U_A, true);
check("ไม่ใช่รายการที่ฝ่ายบุคคลใส่ให้", row.by_hr, false);

console.log("\n── กดถี่เกินกำหนด ──");
/* กด "เข้า" ซ้ำติดด่านลำดับใบก่อน (already_in) — ด่านเว้นระยะเห็นชัดที่ปุ่ม "ออก" */
check("กดเข้าซ้ำทันที", ["already_in", "too_soon"].includes(reason(await asUser(U_A, near))), true);
check("กดออกทันทีก็ยังติดด่านเดียวกัน", reason(await asUser(U_A, `select public.clock_punch('out', ${area.lat}, ${area.lng}, 10) r`)), "too_soon");

console.log("\n── ตอกแทนคนอื่น ──");
const sig = (await sql`select pg_get_function_arguments(p.oid) a from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='clock_punch'`)[0].a;
check("RPC ตอกบัตรไม่มีช่องให้ระบุว่าเป็นของใคร", /employee/i.test(sig), false);
check("ใส่แถวตอกบัตรให้คนอื่นตรง ๆ", await asUser(U_B, `insert into public.punches (employee_id, type, at, work_date, geo_status) values ('${A}', 'in', now(), (now() at time zone 'Asia/Bangkok')::date, 'inside')`), "ถูกกัน:42501");
check("แก้เจ้าของแถวตอกบัตรที่มีอยู่", await asUser(U_B, `update public.punches set employee_id = '${A}'`), "ถูกกัน:42501");
check("คนที่ไม่ใช่ฝ่ายบุคคลใส่ตอกบัตรให้คนอื่น", reason(await asUser(U_B, `select public.hr_add_punch('${A}', 'in', now(), 'ทดสอบ') r`)), "not_hr");

console.log("\n── ตอกเวลาย้อนหลัง ──");
check("RPC ตอกบัตรไม่มีช่องให้ส่งเวลามาเอง", /p_at|p_time|p_date/.test(sig), false);
await asUser(U_HR, `select public.hr_add_punch('${A}', 'in', (now() - interval '3 days' - interval '9 hours'), 'แก้ให้พนักงาน') r`);
const back = await asUser(U_HR, `select public.hr_add_punch('${A}', 'out', (now() - interval '3 days'), 'แก้ให้พนักงาน') r`);
check("ฝ่ายบุคคลใส่ย้อนหลังในรอบที่ยังไม่ปิดได้ (ตามที่ออกแบบ)", reason(back), "ok");
const hrRow = (await sql`select by_hr, hr_why, geo_status from public.punches where by_hr order by at desc limit 1`)[0];
check("รายการที่ฝ่ายบุคคลใส่ ถูกตีตราว่าเป็นของฝ่ายบุคคล", hrRow?.by_hr + "/" + (hrRow?.hr_why ? "มีเหตุผล" : "ไม่มีเหตุผล"), "true/มีเหตุผล");
check("ฝ่ายบุคคลใส่ย้อนหลังโดยไม่บอกเหตุผลไม่ได้", reason(await asUser(U_HR, `select public.hr_add_punch('${A}', 'in', (now() - interval '4 days'), '') r`)) !== "ok", true);
check("ใส่ตอกบัตรล่วงหน้าในอนาคตไม่ได้", reason(await asUser(U_HR, `select public.hr_add_punch('${A}', 'in', (now() + interval '2 days'), 'ทดสอบ') r`)) !== "ok", true);

console.log("\n── รูปเซลฟี่ตอนตอกบัตร ──");
const cols = (await sql`select count(*)::int n from information_schema.columns where table_schema='public' and table_name='punches' and column_name ~ 'photo|selfie|image|url'`)[0].n;
const bucket = (await sql`select count(*)::int n from storage.buckets where id ~ 'punch|selfie'`)[0].n;
check("มีช่องเก็บรูปในตารางตอกบัตร", cols, 0);
check("มีถังเก็บรูปตอกบัตร", bucket, 0);
console.log("   → ระบบนี้ไม่มีรูปเซลฟี่ตอนตอกบัตร จึงไม่มีอะไรให้ทดสอบเรื่องเปิดดูรูปคนอื่นหรือส่งรูปเก่าซ้ำ");
const av = (await sql`select qual from pg_policies where schemaname='storage' and policyname='avatars_read'`)[0];
check("รูปโปรไฟล์: นโยบายจำกัดว่าใครดูได้ (false = ใครล็อกอินก็ดูได้หมด)", /my_employee_id|has_role/.test(av?.qual ?? ""), false);

console.log(failed === 0 ? "\nครบทุกข้อ" : `\nไม่ผ่าน ${failed} ข้อ`);
await sql.end();
process.exit(failed === 0 ? 0 : 1);
