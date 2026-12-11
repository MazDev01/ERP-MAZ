#!/usr/bin/env node
/*
 * ชุดทดสอบ "เพดานประกันสังคมมีแหล่งเดียว" (รอบที่ 300)
 *
 *   node tools/ci/ss-single-source-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: ของเดิมมีสองที่ — หน้าเว็บคิดจาก rates.ssCeiling ในก้อนตั้งค่า
 * แต่สลิปคิดจากตาราง ss_wage_bands (payroll_lines → ss_amount_on)
 * ฝ่ายบุคคลแก้ค่าที่ /admin/rates แล้วยอดบนจอเปลี่ยน แต่ยอดที่หักจริงไม่เปลี่ยน
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม (ยังไม่มี ss_bands_set และหน้าเว็บยังไม่อ่านจากตาราง)
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน ไม่เหลืออะไรในฐานข้อมูล
 */
import postgres from "postgres";
import { readFileSync } from "node:fs";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(54)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};
const readOr = (p) => { try { return readFileSync(p, "utf8"); } catch { return ""; } };

const U_HR = "00000000-0000-4000-8000-000000000002";
const U_STAFF = "00000000-0000-4000-8000-000000000009";

/*
 * สูตรฝั่งหน้าเว็บ (hr-data.ts · ssBaseOf/ssAmountOf) เขียนซ้ำไว้เทียบกับฐานข้อมูล
 * ปัดเป็นบาท ไม่ใช่สองตำแหน่ง — เจ้าของสั่ง 11 ธ.ค. 2569 (#53 ข้อ 4 · รอบที่ 308)
 */
const ssAmountJs = (wage, bands, dateIso, rate) => {
  if (!(wage > 0)) return 0;
  const b = bands.find((x) => dateIso >= x.from_date && dateIso <= x.to_date);
  if (!b) return 0;
  return Math.round(Math.min(Math.max(wage, Number(b.wage_floor)), Number(b.wage_ceiling)) * rate);
};

try {
  await sql.begin(async (tx) => {
    async function asUser(userId, stmt) {
      let out = "ทำได้";
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`);
          const r = await sp.unsafe(stmt);
          if (r.length && r[0]) out = JSON.stringify(Object.values(r[0])[0]);
          await sp.unsafe(`reset role`);
        });
      } catch (e) { out = "ถูกกัน:" + (e.code ?? "-"); }
      return out;
    }
    const reason = (j) => { try { const o = JSON.parse(j); return o.ok === true ? "ok" : o.reason; } catch { return j; } };

    /* ── สิทธิ์: ฝ่ายบุคคลเท่านั้น ── */
    const one = '[{"from_date":"1900-01-01","to_date":"9999-12-31","wage_floor":1650,"wage_ceiling":17500,"note":"ทดสอบ"}]';
    check("พนักงานทั่วไปแก้เพดานไม่ได้", reason(await asUser(U_STAFF, `select public.ss_bands_set('${one}'::jsonb) r`)), "not_hr");
    check("ส่งชุดว่างมาไม่ได้", reason(await asUser(U_HR, `select public.ss_bands_set('[]'::jsonb) r`)), "empty");
    check("ช่วงทับกันไม่ได้", reason(await asUser(U_HR,
      `select public.ss_bands_set('[{"from_date":"2026-01-01","to_date":"2028-12-31","wage_floor":1650,"wage_ceiling":17500},` +
      `{"from_date":"2028-01-01","to_date":"9999-12-31","wage_floor":1650,"wage_ceiling":20000}]'::jsonb) r`)), "overlap");
    check("มีรูโหว่ระหว่างช่วงไม่ได้", reason(await asUser(U_HR,
      `select public.ss_bands_set('[{"from_date":"2026-01-01","to_date":"2028-12-31","wage_floor":1650,"wage_ceiling":17500},` +
      `{"from_date":"2030-01-01","to_date":"9999-12-31","wage_floor":1650,"wage_ceiling":20000}]'::jsonb) r`)), "gap");
    check("เพดานต่ำกว่าขั้นต่ำไม่ได้", reason(await asUser(U_HR,
      `select public.ss_bands_set('[{"from_date":"1900-01-01","to_date":"9999-12-31","wage_floor":1650,"wage_ceiling":1000}]'::jsonb) r`)), "bad_row");

    /* ── แก้ตารางแล้วยอดที่หักต้องเปลี่ยนตาม ── */
    const before = Number((await tx`select public.ss_amount_on('2027-01-25'::date, 30000, 0.05) a`)[0].a);
    check("ยอดสมทบงวด ม.ค. 2570 ก่อนแก้ (เพดาน 17,500)", before, 875);
    check("ฝ่ายบุคคลแก้เพดานได้", reason(await asUser(U_HR,
      `select public.ss_bands_set('[{"from_date":"1900-01-01","to_date":"2025-12-31","wage_floor":1650,"wage_ceiling":15000},` +
      `{"from_date":"2026-01-01","to_date":"9999-12-31","wage_floor":1700,"wage_ceiling":20000,"note":"ทดสอบ"}]'::jsonb) r`)), "ok");
    check("ยอดสมทบเปลี่ยนตามตารางทันที (เพดาน 20,000)",
      Number((await tx`select public.ss_amount_on('2027-01-25'::date, 30000, 0.05) a`)[0].a), 1000);
    check("ฐานขั้นต่ำก็มาจากตารางเดียวกัน",
      Number((await tx`select public.ss_amount_on('2027-01-25'::date, 1000, 0.05) a`)[0].a), 85);
    check("ลงประวัติการแก้ไว้ใน setting_log",
      (await tx`select count(*)::int n from public.setting_log where detail like 'แก้ช่วงเพดานประกันสังคม%'`)[0].n > 0, true);
    check("ลงรอยใน audit_log",
      (await tx`select count(*)::int n from public.audit_log where action = 'ss_bands_set'`)[0].n > 0, true);

    /* ── ตัวเลขบนจอ (สูตรฝั่งหน้าเว็บ) ต้องเท่ากับที่ฐานข้อมูลคิด ทุกช่วงทุกค่าจ้าง ── */
    const bands = (await tx`select from_date::text, to_date::text, wage_floor, wage_ceiling from public.ss_wage_bands order by from_date`);
    let same = true;
    for (const d of ["2024-06-25", "2026-01-25", "2027-01-25", "2029-01-25", "2032-01-25"]) {
      for (const w of [0, 900, 1700, 9000, 17500, 20000, 45000]) {
        const db = Number((await tx`select public.ss_amount_on(${d}::date, ${w}, 0.05) a`)[0].a);
        const js = ssAmountJs(w, bands, d, 0.05);
        if (db !== js) { same = false; console.log(`   ไม่ตรง: งวด ${d} ค่าจ้าง ${w} → ฐานข้อมูล ${db} · หน้าเว็บ ${js}`); }
      }
    }
    check("สูตรฝั่งหน้าเว็บกับฝั่งสลิปให้เลขเดียวกันทุกค่า", same, true);

    throw new Error("ROLLBACK_ON_PURPOSE");
  });
} catch (e) {
  if (!String(e.message).includes("ROLLBACK_ON_PURPOSE")) {
    console.log("ไม่ผ่าน ชุดทดสอบล้ม →", String(e.message).slice(0, 200));
    failed += 1;
  }
}

/* ── ฝั่งเว็บ: ต้องอ่านและเขียนผ่านตารางนั้นจริง ไม่ใช่เก็บเลขไว้ในก้อนตั้งค่า ── */
const bandsLib = readOr("src/lib/supabase/ss-bands.ts");
const settingsLib = readOr("src/lib/system-settings.ts");
check("มีตัวอ่าน/เขียนตาราง ss_wage_bands ฝั่งเว็บ",
  /from\("ss_wage_bands"\)/.test(bandsLib) && /ss_bands_set/.test(bandsLib), true);
check("ตอน hydrate เอาค่าจากตารางมาทับก้อนตั้งค่า", /fetchSsBands/.test(settingsLib) && /ssCeiling: bands/.test(settingsLib), true);
check("บันทึกหมวดเพดานแล้วเขียนลงตาราง", /key === "ssCeiling"[\s\S]{0,200}syncSsBands/.test(settingsLib), true);

console.log(failed === 0 ? "\nครบทุกข้อ · ถอยคืนธุรกรรมแล้ว" : `\nไม่ผ่าน ${failed} ข้อ · ถอยคืนธุรกรรมแล้ว`);
await sql.end();
process.exit(failed === 0 ? 0 : 1);
