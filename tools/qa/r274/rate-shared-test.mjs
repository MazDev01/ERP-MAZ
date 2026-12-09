#!/usr/bin/env node
/*
 * ทดสอบว่าโควตาถูกนับร่วมกันข้ามเครื่องที่รันแอป (SEC-04 ข้อ 4)
 *
 *   node tools/qa/r274/rate-shared-test.mjs --url "postgresql://...localhost..."
 *
 * แอปอยู่บน Vercel ซึ่งรันหลายตัวพร้อมกัน ตัวนับในหน่วยความจำของแต่ละตัว
 * จะนับแยกกัน คนยิงแค่กระจายคำขอก็หลุดทุกด่าน
 *
 * ทดสอบด้วยการเปิด "หลายการเชื่อมต่อแยกกัน" ยิงพร้อมกัน
 * แต่ละการเชื่อมต่อคือคนละ process pool ไม่มีตัวนับร่วมกันในหน่วยความจำเลย
 * ถ้าโควตายังนับรวมได้ถูกต้อง แปลว่าตัวนับอยู่ที่ฐานข้อมูลจริง
 *
 * เขียนลงตาราง api_rate จริง แล้วลบถังที่ใช้ทดสอบทิ้งตอนจบ
 * (ตารางนี้เป็นตัวนับ ไม่ใช่ข้อมูลธุรกิจ)
 */
import postgres from "postgres";

const argv = process.argv.slice(2);
const arg = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : "";
};
const URL_ = arg("--url") || process.env.DB_URL || "";
if (!URL_) {
  console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือตัวแปร DB_URL");
  process.exit(2);
}
if (/supabase\.co|pooler\.supabase\.com/i.test(URL_)) {
  console.error("ปฏิเสธ: ที่อยู่นี้เป็นฐานข้อมูลบนคลาวด์ สคริปต์นี้ใช้กับฐานข้อมูลทดสอบเท่านั้น");
  process.exit(2);
}

let fail = 0;
const PAD = (s, n) => String(s).padEnd(n);
const check = (ok, name, why = "") => {
  if (!ok) fail += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${PAD(name, 54)} ${why}`);
};

const BUCKET = `ร่วมกัน-${Math.random().toString(36).slice(2, 9)}`;
const IP = "203.0.113.200";
const LIMIT = 10;
const WINDOW = 120;
const INSTANCES = 4;
const PER = 5; /* 4 x 5 = 20 คำขอ กับโควตา 10 */

/* แต่ละตัวคือการเชื่อมต่อแยกกัน จำลองแอปหลายตัวที่ไม่รู้จักกัน */
const apps = Array.from({ length: INSTANCES }, () =>
  postgres(URL_, { max: 1, prepare: false, onnotice: () => {} }),
);
const clean = postgres(URL_, { max: 1, prepare: false, onnotice: () => {} });

try {
  /* ยิงพร้อมกันทุกตัว ไม่เรียงคิว เพื่อให้ชนกันจริง */
  const rounds = await Promise.all(
    apps.map(async (app, n) => {
      const got = [];
      for (let i = 0; i < PER; i += 1) {
        const [r] = await app`select public.rate_hit(${BUCKET}, ${IP}, ${LIMIT}, ${WINDOW}) v`;
        got.push({ app: n, ...r.v });
      }
      return got;
    }),
  );
  const all = rounds.flat();
  const passed = all.filter((r) => r.ok).length;
  const blocked = all.filter((r) => !r.ok).length;

  console.log(`ยิงจาก ${INSTANCES} ตัวพร้อมกัน ตัวละ ${PER} ครั้ง = ${all.length} คำขอ · โควตา ${LIMIT}`);
  check(passed === LIMIT, "ผ่านได้เท่าโควตาเดียวกันทั้งกลุ่ม ไม่ใช่โควตาต่อตัว", `ผ่าน ${passed} · กัน ${blocked}`);
  check(blocked === all.length - LIMIT, "ส่วนที่เกินถูกกันทั้งหมด", `${blocked} คำขอ`);

  /* ตัวนับต้องเดินทีละหนึ่งไม่มีหาย แม้ยิงชนกัน */
  const seen = [...new Set(all.map((r) => r.hits))].sort((a, b) => a - b);
  check(
    seen.length === all.length && seen[0] === 1 && seen[seen.length - 1] === all.length,
    "ตัวนับเดินทีละหนึ่งครบทุกคำขอ ไม่มีค่าหายหรือซ้ำ",
    `ได้ค่า ${seen.length} ค่า ตั้งแต่ ${seen[0]} ถึง ${seen[seen.length - 1]}`,
  );

  /* ทุกตัวต้องเคยทั้งผ่านและถูกกัน = เห็นตัวนับของกันและกันจริง */
  const perApp = Array.from({ length: INSTANCES }, (_, n) => all.filter((r) => r.app === n));
  const sharing = perApp.filter((g) => g.some((r) => !r.ok)).length;
  check(sharing >= 2, "อย่างน้อยสองตัวเห็นโควตาที่ตัวอื่นใช้ไปแล้ว", `${sharing} / ${INSTANCES} ตัวเจอการกัน`);

  const [row] = await clean`select hits from public.api_rate where bucket = ${BUCKET} and key = ${IP}`;
  check(row?.hits === all.length, "แถวเดียวในฐานข้อมูลเก็บยอดรวมของทุกตัว", `${row?.hits} ครั้ง`);

  /* ถังของที่มาอื่นต้องแยกกัน */
  const [sep] = await clean`select public.rate_hit(${BUCKET}, '198.51.100.201', ${LIMIT}, ${WINDOW}) v`;
  check(sep.v.ok === true && sep.v.hits === 1, "ที่มาอื่นเริ่มนับใหม่ ไม่ติดโควตาของคนอื่น", `ครั้งที่ ${sep.v.hits}`);
} catch (e) {
  fail += 1;
  console.error("หยุดกลางทาง", e.code ?? "", String(e.message).split("\n")[0].slice(0, 140));
} finally {
  /* เก็บของที่ใช้ทดสอบทิ้ง — ตารางนี้เป็นตัวนับ ไม่ใช่ข้อมูลธุรกิจ */
  try {
    await clean`delete from public.api_rate where bucket = ${BUCKET}`;
  } catch {
    /* ลบไม่ได้ก็ไม่เป็นไร ของเก่าถูกเก็บกวาดเองตามอายุ */
  }
  await Promise.all([...apps, clean].map((s) => s.end()));
}

console.log("");
console.log(fail === 0 ? "ผลรวมโควตาร่วมกัน: ผ่านทั้งหมด" : `ผลรวมโควตาร่วมกัน: ไม่ผ่าน ${fail} ข้อ`);
process.exit(fail === 0 ? 0 : 1);
