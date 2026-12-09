#!/usr/bin/env node
/*
 * ทดสอบการหาที่มาของคำขอ และรูปคำตอบเมื่อเกินโควตา (SEC-04 ข้อ 3, 5, 6)
 *
 *   node tools/qa/r274/client-ip-test.mjs
 *
 * เรื่องที่ต้องกัน: ผู้เรียกใส่ x-forwarded-for มาเองได้
 * ถ้าเชื่อค่าซ้ายสุด คนยิงเปลี่ยนเลขทุกคำขอก็หลุดทุกด่าน
 * ไม่ต้องต่อฐานข้อมูล ตัดส่วนที่เรียกฐานข้อมูลออกด้วยการอ่านแค่สองฟังก์ชันนี้
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import ts from "typescript";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "..", "..", "..", "src", "lib", "rate-limit.ts");

/*
 * ไฟล์จริง import "server-only" กับตัวต่อ Supabase ซึ่งโหลดนอก Next ไม่ได้
 * ตัดสองบรรทัดนั้นออกแล้วแทน admin() ด้วยตัวที่คืน null
 * ส่วนที่ทดสอบ (clientIp กับ tooMany) ไม่ได้ใช้ของพวกนั้นเลย
 */
let code = readFileSync(SRC, "utf8")
  .replace(/^import "server-only";$/m, "")
  .replace(/^import \{ createClient \}.*$/m, "const createClient = () => null;")
  .replace(/^import \{ SUPABASE_URL, hasBackend \}.*$/m, "const SUPABASE_URL = ''; const hasBackend = false;");

const js = ts.transpileModule(code, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
const { clientIp, tooMany, LIMITS, proxyMode } = mod;

/*
 * R4-05 เปลี่ยนกติกา: เชื่อส่วนหัวเรื่องที่มาได้ต่อเมื่อรู้ว่ามีตัวแทนด้านหน้าเขียนให้
 * โหมดตั้งด้วย TRUSTED_PROXY — ชุดนี้จึงต้องตั้งโหมดก่อนทุกกลุ่มข้อ
 * ของเดิมทดสอบกติกาเก่าที่อ่านส่วนหัวตลอดเวลา ซึ่งเป็นช่องให้สลับเลขหนีด่าน
 */
const setMode = (m) => {
  if (m) process.env.TRUSTED_PROXY = m;
  else delete process.env.TRUSTED_PROXY;
};

let fail = 0;
const PAD = (s, n) => String(s).padEnd(n);
const check = (ok, name, why = "") => {
  if (!ok) fail += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${PAD(name, 54)} ${why}`);
};

const req = (headers) => new Request("https://erp-maz.example/api/login", { headers });

console.log("── ก. หลังตัวแทนของตัวเอง (TRUSTED_PROXY=proxy) ──");
setMode("proxy");
const CASES = [
  [
    "ผู้เรียกปลอม x-forwarded-for · Vercel เขียนของจริงมาด้วย",
    { "x-forwarded-for": "1.1.1.1", "x-vercel-forwarded-for": "203.0.113.9" },
    "203.0.113.9",
  ],
  [
    "ผู้เรียกปลอม x-forwarded-for · มี x-real-ip",
    { "x-forwarded-for": "1.1.1.1, 2.2.2.2", "x-real-ip": "203.0.113.10" },
    "203.0.113.10",
  ],
  [
    "มีแต่ x-forwarded-for หลายชั้น ต้องเอาตัวขวาสุด",
    { "x-forwarded-for": "1.1.1.1, 2.2.2.2, 203.0.113.11" },
    "203.0.113.11",
  ],
  ["มีแต่ x-forwarded-for ชั้นเดียว", { "x-forwarded-for": "203.0.113.12" }, "203.0.113.12"],
  ["ไม่มีส่วนหัวเรื่องที่มาเลย", {}, "ไม่ทราบที่มา"],
  ["x-forwarded-for ว่าง", { "x-forwarded-for": "" }, "ไม่ทราบที่มา"],
  ["x-forwarded-for มีแต่คอมมา", { "x-forwarded-for": " , , " }, "ไม่ทราบที่มา"],
  ["มีช่องว่างรอบค่า", { "x-real-ip": "  203.0.113.13  " }, "203.0.113.13"],
];
for (const [name, headers, want] of CASES) {
  const got = clientIp(req(headers));
  check(got === want, name, got === want ? got : `ได้ ${JSON.stringify(got)} ต้องได้ ${JSON.stringify(want)}`);
}

console.log("\n── ข. ปลอมแล้วต้องไม่ได้ที่มาใหม่ทุกคำขอ ──");
/*
 * ถ้าโค้ดเชื่อค่าซ้ายสุด คนยิงเปลี่ยนเลขทุกครั้งจะได้กุญแจนับใหม่ทุกครั้ง
 * โควตาจึงไม่มีผลเลย ตรงนี้วัดว่ากุญแจยังนิ่งอยู่แม้ค่าที่ปลอมเปลี่ยนไป
 */
const keys = new Set();
for (let i = 0; i < 50; i += 1) {
  keys.add(
    clientIp(
      req({
        "x-forwarded-for": `10.0.0.${i}, 203.0.113.44`,
        /* ปลอมส่วนหัวชื่อเดียวกับที่ Vercel ใช้ก็ไม่ช่วย เพราะปลายทางเขียนทับก่อนถึงเรา
           ตรงนี้จำลองกรณีที่ไม่มีส่วนหัวนั้นจากปลายทาง */
      }),
    ),
  );
}
check(keys.size === 1 && keys.has("203.0.113.44"), "ปลอมค่าซ้ายสุด 50 แบบ ยังได้กุญแจเดียว", [...keys].join(","));

console.log("\n── ข2. อยู่บน Vercel (TRUSTED_PROXY=vercel) ──");
setMode("vercel");
const V = [
  ["อ่านของ Vercel ตัวเดียว", { "x-vercel-forwarded-for": "203.0.113.50", "x-real-ip": "9.9.9.9" }, "203.0.113.50"],
  ["ไม่มีของ Vercel = ไม่ถอยไปอ่าน x-real-ip", { "x-real-ip": "203.0.113.51" }, "ไม่ทราบที่มา"],
  ["ไม่มีของ Vercel = ไม่ถอยไปอ่าน x-forwarded-for", { "x-forwarded-for": "1.1.1.1, 203.0.113.52" }, "ไม่ทราบที่มา"],
];
for (const [name, headers, want] of V) {
  const got = clientIp(req(headers));
  check(got === want, name, got === want ? got : `ได้ ${JSON.stringify(got)} ต้องได้ ${JSON.stringify(want)}`);
}

console.log("\n── ข3. ไม่มีตัวแทนด้านหน้า (ค่าเริ่มต้นเมื่อไม่ได้อยู่บน Vercel) ──");
setMode("");
delete process.env.VERCEL;
check(proxyMode() === "none", "ค่าเริ่มต้นเข้มที่สุด", proxyMode());
const NONE = [
  ["ไม่เชื่อ x-real-ip", { "x-real-ip": "203.0.113.60" }],
  ["ไม่เชื่อ x-forwarded-for", { "x-forwarded-for": "203.0.113.61" }],
  ["ไม่เชื่อแม้แต่ชื่อส่วนหัวของ Vercel", { "x-vercel-forwarded-for": "203.0.113.62" }],
  ["ปลอมมาครบทุกตัวก็ไม่เชื่อ", { "x-real-ip": "1.1.1.1", "x-forwarded-for": "2.2.2.2", "x-vercel-forwarded-for": "3.3.3.3" }],
];
for (const [name, headers] of NONE) {
  const got = clientIp(req(headers));
  check(got === "ไม่ทราบที่มา", name, got);
}
/* ค่าที่ตั้งผิดต้องตกไปอยู่โหมดเข้มที่สุด ไม่ใช่เปิดช่องเงียบ ๆ */
setMode("เชื่อทุกอย่าง");
check(proxyMode() === "none", "ตั้งค่าผิดแล้วตกไปโหมดเข้มที่สุด", proxyMode());
setMode("proxy");

console.log("\n── ค. คำตอบเมื่อเกินโควตา ──");
const r1 = tooMany(42);
check(r1.status === 429, "ตอบรหัส 429", String(r1.status));
check(r1.headers.get("retry-after") === "42", "มีส่วนหัว Retry-After", r1.headers.get("retry-after") ?? "ไม่มี");
check(r1.headers.get("cache-control") === "no-store", "ห้ามแคชคำตอบนี้", r1.headers.get("cache-control") ?? "ไม่มี");
const body = await r1.json();
check(body.ok === false && body.reason === "too_many", "เนื้อคำตอบบอกเหตุผล", JSON.stringify(body));
check(tooMany(0.2).headers.get("retry-after") === "1", "ค่าน้อยกว่าหนึ่งวินาทีปัดขึ้นเป็น 1", tooMany(0.2).headers.get("retry-after") ?? "");
check(tooMany(90.4).headers.get("retry-after") === "91", "ค่าทศนิยมปัดขึ้น", tooMany(90.4).headers.get("retry-after") ?? "");

console.log("\n── ง. โควตาต้องตั้งไว้ครบทุกเส้นทางที่กำหนด ──");
for (const k of ["reviewOpen", "reviewPass", "login", "backup", "ocr", "pushDevice", "pushSend", "account"]) {
  const g = LIMITS[k];
  check(
    Boolean(g) && g.limit >= 1 && g.window >= 1,
    `มีโควตาของ ${k}`,
    g ? `${g.limit} ครั้ง / ${g.window} วินาที` : "ไม่มี",
  );
}
/* โควตาต้องไม่แน่นจนคนทำงานปกติโดนบล็อก — ทั้งออฟฟิศ 11 คนออกเน็ตทางเดียวกัน */
check(LIMITS.login.limit >= 11, "โควตาล็อกอินเผื่อให้ทั้งออฟฟิศเข้างานพร้อมกันได้", `${LIMITS.login.limit} ครั้ง`);
check(LIMITS.reviewPass.limit < LIMITS.reviewOpen.limit, "ช่องเดารหัสเข้มกว่าช่องเปิดดูทั่วไป",
  `${LIMITS.reviewPass.limit} < ${LIMITS.reviewOpen.limit}`);

console.log("");
console.log(fail === 0 ? "ผลรวมที่มาของคำขอ: ผ่านทั้งหมด" : `ผลรวมที่มาของคำขอ: ไม่ผ่าน ${fail} ข้อ`);
process.exit(fail === 0 ? 0 : 1);
