#!/usr/bin/env node
/*
 * ข้ามปี 2569 → 2570 (รอบที่ 300 ข้อ 2)
 *
 *   node tools/qa/r300/newyear-check.mjs --url <ที่อยู่ฐานข้อมูลใน Docker พอร์ต 55436>
 *
 * ทำใน Docker เท่านั้น · รันหลัง newyear-prep.mjs
 *
 * นาฬิกาของคอนเทนเนอร์เลื่อนไม่ได้ (ภาพของ Supabase ใช้ nix + musl พอใส่ libfaketime
 * แล้ว postgres ไม่ขึ้น) ส่วนที่ขึ้นกับนาฬิกาจึงทดสอบด้วยการ "ก๊อปฟังก์ชันจริงมาเปลี่ยน
 * เฉพาะแหล่งเวลาให้ส่งเข้ามาได้" แล้วพิสูจน์ว่าต่างกันแค่จุดนั้นจุดเดียว
 */
import postgres from "postgres";
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL;
if (!URL_IN || /supabase\.co|pooler\.supabase/.test(URL_IN)) { console.error("ฐานข้อมูลทดสอบเท่านั้น"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)} ได้ ${String(got).padEnd(22)} ต้องได้ ${want}`);
};
const note = (s) => console.log("   " + s);

const A = "00000000-0000-4000-9000-000000000009";

/* ─────────── 1. เลขเอกสารขึ้นปีใหม่ ─────────── */
console.log("── เลขเอกสารตอนข้ามปี ──");
const def = (await sql`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname='public' and p.proname='next_doc_no'`)[0].d;
const clockHits = (def.match(/clock_timestamp\(\)/g) || []).length;
check("ฟังก์ชันออกเลขอ่านเวลาจากนาฬิกาจุดเดียว", clockHits, 1);
const copy = def
  .replace("public.next_doc_no(p_prefix text)", "public.test_next_doc_no(p_prefix text, p_now timestamptz)")
  .replace("clock_timestamp()", "p_now");
/* ต่างกันแค่ชื่อฟังก์ชันกับแหล่งเวลา — ไม่มีอะไรอื่นเปลี่ยน */
check("สำเนาที่ใช้ทดสอบต่างจากของจริงแค่แหล่งเวลา",
  copy.replace("test_next_doc_no(p_prefix text, p_now timestamptz)", "next_doc_no(p_prefix text)").replace("p_now", "clock_timestamp()") === def, true);
await sql.unsafe(copy);

const before = await sql`select last_no from public.doc_counters where prefix='LV' and year_be=2569`;
const nyNo = {};
for (const [label, at] of [["ก่อนเที่ยงคืน 31 ธ.ค. 2569 23:50", "2026-12-31 23:50+07"], ["หลังเที่ยงคืน 1 ม.ค. 2570 00:05", "2027-01-01 00:05+07"], ["1 ม.ค. 2570 00:06 (ใบที่สอง)", "2027-01-01 00:06+07"]]) {
  const r = await sql`select public.test_next_doc_no('LV', ${at}::timestamptz) n`;
  nyNo[label] = r[0].n;
  note(`${label} → ${r[0].n}`);
}
check("ใบสุดท้ายของปีเก่าต่อจากเลขเดิม", nyNo["ก่อนเที่ยงคืน 31 ธ.ค. 2569 23:50"], `LV-2569-${String(Number(before[0].last_no) + 1).padStart(4, "0")}`);
check("ใบแรกของปีใหม่เริ่มที่ 0001", nyNo["หลังเที่ยงคืน 1 ม.ค. 2570 00:05"], "LV-2570-0001");
check("ใบที่สองของปีใหม่เดินต่อ", nyNo["1 ม.ค. 2570 00:06 (ใบที่สอง)"], "LV-2570-0002");
const keep = (await sql`select last_no from public.doc_counters where prefix='LV' and year_be=2569`)[0].last_no;
check("ตัวนับของปีเก่าไม่ถูกแตะ", Number(keep), Number(before[0].last_no) + 1);

/* ทุกชนิดเอกสารที่ตั้งค่าไว้ ต้องขึ้นปีใหม่เหมือนกันหมด */
await sql`delete from public.doc_counters where year_be = 2570`;
const kinds = (await sql`select key, value from jsonb_each_text((select data->'docs' from public.system_settings)) t(key,value)`);
let allOk = true;
for (const k of kinds) {
  const a = (await sql`select public.test_next_doc_no(${k.value}, '2026-12-31 23:59+07'::timestamptz) n`)[0].n;
  const b = (await sql`select public.test_next_doc_no(${k.value}, '2027-01-01 00:01+07'::timestamptz) n`)[0].n;
  if (!a.includes("-2569-") || b !== `${k.value}-2570-0001`) { allOk = false; note(`ไม่ขึ้นปีใหม่: ${k.key} ${a} → ${b}`); }
}
check(`เลขเอกสารทุกประเภท (${kinds.length} ชนิด) ขึ้นปี 2570 และเริ่ม 0001`, allOk, true);
const clash = (await sql`select count(*)::int n from public.doc_counters a join public.doc_counters b on a.prefix = b.prefix and a.year_be <> b.year_be and a.last_no = b.last_no where a.year_be = 2570`)[0].n;
note(`คู่เลขที่ซ้ำกันข้ามปี (ตัวเลขลำดับซ้ำได้ เพราะมีปีคั่นในเลขเอกสาร): ${clash}`);
const dup = (await sql`select count(*)::int n from (select prefix, year_be, last_no from public.doc_counters group by 1,2,3 having count(*) > 1) x`)[0].n;
check("ตัวนับไม่มีแถวซ้ำ (prefix, ปี)", dup, 0);
await sql`drop function if exists public.test_next_doc_no(text, timestamptz)`;
await sql`delete from public.doc_counters where year_be = 2570`;

/* ─────────── 2. สิทธิ์ลารีเซ็ตและการยกยอด ─────────── */
console.log("\n── สิทธิ์ลาข้ามปี ──");
const q = (await sql`select public.leave_quota(${A},'ลาพักร้อน',2569) a, public.leave_quota(${A},'ลาพักร้อน',2570) b,
                            public.leave_balance(${A},'ลาพักร้อน',2569) c, public.leave_balance(${A},'ลาพักร้อน',2570) d`)[0];
note(`สิทธิ์ลาพักร้อน 2569 = ${q.a} · 2570 = ${q.b} · คงเหลือรวมกองเดียวกัน 2569 = ${q.c} · 2570 = ${q.d}`);
check("สิทธิ์ปีใหม่คิดใหม่ตามอายุงาน (6 + 1 ต่อปี)", Number(q.b), 7);
check("สิทธิ์ปีใหม่ไม่ถูกหักด้วยวันลาของปีเก่า", Number(q.d), Number(q.b) + 3 /* ลากิจ 3 วันในกองเดียวกัน */);
const carryBefore = (await sql`select (data->'rates'->>'vacationCarryMax') v from public.system_settings`)[0].v;
await sql`update public.system_settings set data = jsonb_set(data, '{rates,vacationCarryMax}', '5'::jsonb)`;
const q2 = (await sql`select public.leave_balance(${A},'ลาพักร้อน',2570) d`)[0];
check(`ตั้ง "ยกยอดลาพักร้อนได้ 5 วัน" แล้วยอดปีใหม่เปลี่ยนไหม`, Number(q2.d) === Number(q.d) ? "ไม่เปลี่ยน" : "เปลี่ยน", "เปลี่ยน");
note(`ค่าตั้งค่าเดิม ${carryBefore} · ตั้งเป็น 5 แล้วคงเหลือ 2570 ยังเป็น ${q2.d}`);
await sql`update public.system_settings set data = jsonb_set(data, '{rates,vacationCarryMax}', ${sql.json(Number(carryBefore))})`;
const usedInCode = (await sql`select count(*)::int n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
  where ns.nspname = 'public' and p.prokind = 'f' and pg_get_functiondef(p.oid) ~ 'vacationCarryMax|leaveYearStart'`)[0].n;
check("มีฟังก์ชันในฐานข้อมูลที่อ่านค่ายกยอด/วันเริ่มรอบปีไหม", usedInCode, "มากกว่า 0");

/* ─────────── 3. ใบลาคร่อมปี ─────────── */
console.log("\n── ใบลาคร่อมปี 30 ธ.ค. 2569 – 2 ม.ค. 2570 ──");
const lv = (await sql`select no, from_date, to_date, days from public.leave_requests where employee_id = ${A} and from_date = '2026-12-30'`)[0];
note(`${lv.no} · ${String(lv.from_date).slice(0, 10)} → ${String(lv.to_date).slice(0, 10)} · ระบบนับ ${lv.days} วัน`);
const wd = await sql`select d::date from public.workdays_in('2026-12-30','2027-01-02') d`;
const iso = (d) => new Date(d).toISOString().slice(0, 10);
note("วันทำการที่ระบบนับให้: " + wd.map((x) => iso(x.d)).join(", "));
check("นับเฉพาะวันทำการ ไม่นับเสาร์-อาทิตย์และวันหยุด", Number(lv.days), wd.length);
const in69 = wd.filter((x) => iso(x.d) < "2027-01-01").length;
const in70 = wd.length - in69;
note(`ตกปี 2569 ${in69} วัน · ตกปี 2570 ${in70} วัน`);
const used69 = (await sql`select coalesce(sum(days),0) s from public.leave_requests where employee_id = ${A} and status='approved' and extract(year from from_date) = 2026`)[0].s;
check("วันที่ตกปี 2570 ถูกหักจากสิทธิ์ปี 2570", Number(used69) === Number(lv.days) ? `หักปี 2569 ทั้ง ${used69} วัน` : "แยกปี", "แยกปี");

/* ─────────── 4. ประกันสังคมงวด ม.ค. 2570 ─────────── */
console.log("\n── ประกันสังคมงวด ม.ค. 2570 ──");
const ss = (await sql`select public.cycle_to('2027-01') cut,
  public.ss_ceiling_on(public.cycle_to('2027-01')) ceil, public.ss_floor_on(public.cycle_to('2027-01')) floor,
  public.ss_amount_on(public.cycle_to('2027-01'), 30000, 0.05) big,
  public.ss_amount_on(public.cycle_to('2027-01'), 1000, 0.05) small,
  public.ss_amount_on(public.cycle_to('2029-01'), 30000, 0.05) y2572`)[0];
note(`วันตัดรอบงวด ม.ค. 2570 = ${String(ss.cut).slice(0, 10)}`);
check("เพดานของงวด ม.ค. 2570 (ช่วง 2569–2571)", Number(ss.ceil), 17500);
check("ฐานขั้นต่ำ", Number(ss.floor), 1650);
check("เงินสมทบสูงสุดงวด ม.ค. 2570", Number(ss.big), 875);
check("ค่าจ้างต่ำกว่าขั้นต่ำ ดันขึ้นขั้นต่ำ (1,650 × 5%)", Number(ss.small), 82.5);
check("ข้ามไปปี 2572 ใช้เพดาน 20,000 (1,000 บาท)", Number(ss.y2572), 1000);
const jsonCeil = (await sql`select (c->>'ceiling')::int c from jsonb_array_elements((select data->'ssCeiling' from public.system_settings)) c where (c->>'from')::int <= 2570 and (c->>'to')::int >= 2570`)[0];
check("เพดานในค่าตั้งค่า (JSON) ตรงกับตารางในฐานข้อมูล", Number(jsonCeil.c), Number(ss.ceil));
note("หมายเหตุ: หน้าเว็บคิดจาก rates.ssCeiling (แก้ได้ที่ /admin/rates) แต่สลิปคิดจากตาราง ss_wage_bands (ไม่มีหน้าแก้)");

/* ─────────── 5. วันหยุดของปีใหม่ ─────────── */
console.log("\n── ปฏิทินวันหยุดปี 2570 ──");
const hol = await sql`select extract(year from on_date)::int y, count(*)::int n from public.holidays group by 1 order by 1`;
note("วันหยุดที่ลงไว้: " + hol.map((h) => `${h.y + 543} = ${h.n} วัน`).join(" · "));
check("มีวันหยุดของปี 2570 ลงไว้แล้ว", hol.find((h) => h.y === 2027)?.n ?? 0, "มากกว่า 0");
const newYearDay = (await sql`select count(*)::int n from public.workdays_in('2027-01-01','2027-01-01')`)[0].n;
check("1 ม.ค. 2570 ถูกนับเป็นวันหยุด ไม่ใช่วันทำการ", newYearDay, 0);
check("ค่าล่วงเวลาวันที่ 1 ม.ค. 2570 คิดอัตราวันหยุดนักขัตฤกษ์ (×3)", (await sql`select public.ot_kind_of('2027-01-01') k`)[0].k, "public");

/* ─────────── 6. นาฬิกาตั้งเวลาในคืนข้ามปี ─────────── */
console.log("\n── งานกลางคืน (pg_cron) ──");
const jobs = await sql`select jobname, schedule, active, command from cron.job order by jobid`;
for (const j of jobs) note(`${j.jobname} · ${j.schedule} · ${j.active ? "เปิด" : "ปิด"} · ${j.command}`);
check("งานตั้งเวลายังอยู่ครบ", jobs.length, 2);
check("งานเตือนงานเลยกำหนดตั้งไว้ 02:30 GMT (= 09:30 ไทย ตามที่ตั้งใจ)", jobs.find((j) => j.jobname === "task-overdue")?.schedule, "30 2 * * *");
check("เขตเวลาที่ pg_cron ใช้", (await sql`select setting from pg_settings where name='cron.timezone'`)[0].setting, "GMT");
/* ฟังก์ชันที่งานกลางคืนเรียก ต้องคิดวันที่ด้วยเวลาไทย ไม่ใช่เวลาเซิร์ฟเวอร์ */
const utcDate = (await sql`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname='public' and p.prokind = 'f' and p.proname in ('task_due_tick','task_overdue','punch_tick','punch_due','push_retry','punch_sent_sweep')
    and pg_get_functiondef(p.oid) ~ '(current_date|now\\(\\)::date)'`);
check("ไม่มีงานกลางคืนที่คิดวันที่จากเวลาเซิร์ฟเวอร์", utcDate.length, 0);
/* เรียกจริงให้แน่ใจว่าไม่พังตอนไม่มีงานค้าง */
for (const f of ["push_retry", "task_due_tick", "punch_tick"]) {
  let r = "ทำได้";
  try { await sql.unsafe(`select public.${f}()`); } catch (e) { r = "พัง:" + e.code; }
  check(`เรียก ${f}() ได้ไม่พัง`, r, "ทำได้");
}
const dedup = (await sql`select pg_get_functiondef(p.oid) ~ 'on_day = \\(now\\(\\) at time zone ''Asia/Bangkok''\\)::date' ok
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname='public' and p.prokind='f' and p.proname='task_overdue'`)[0].ok;
check("ตัวกันเตือนซ้ำใช้วันที่ตามเวลาไทย (ข้ามเที่ยงคืนไทยถึงเตือนใหม่)", dedup, true);

console.log(failed === 0 ? "\nครบทุกข้อ" : `\nไม่ผ่าน ${failed} ข้อ`);
await sql.end();
process.exit(failed === 0 ? 0 : 1);
