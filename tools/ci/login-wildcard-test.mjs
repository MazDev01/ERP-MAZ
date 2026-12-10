#!/usr/bin/env node
/*
 * ชุดทดสอบ "ใส่ % หรือ _ ในชื่อผู้ใช้ หลบการล็อกบัญชีไม่ได้" (รอบที่ 305 · #33)
 *
 *   node tools/ci/login-wildcard-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: /api/login หาบัญชีด้วย ilike ชื่อที่ส่งมา ทั้งที่ด่านนับรหัสผิดนับตามข้อความที่ส่งมา
 * ส่ง qa-web% , qa-webs% , %a-website ฯลฯ จึงเดารหัสบัญชีเดียวได้โดยไม่มีตัวนับไหนขึ้น
 *
 * ยิง route จริง (POST) กับฐานทดสอบ ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน
 */
import postgres from "postgres";
import { loadTs } from "./load-ts.mjs";
import { fakeSupabase } from "./fake-supabase.mjs";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(12)} ต้องได้ ${want}`);
};

const PASS = "Right-Pass-305!";
const USER = "qa-website";

let load;
try {
  await sql.begin(async (tx) => {
    const fake = fakeSupabase(tx);
    load = loadTs({ stubs: fake.stubs });
    const { POST } = await load("src/app/api/login/route.ts");

    const [acc] = await tx`select user_id from public.user_accounts where username = ${USER}`;
    await tx`update auth.users set encrypted_password = extensions.crypt(${PASS}, extensions.gen_salt('bf', 4))
              where id = ${acc.user_id}`;

    const login = async (username, password) => {
      fake.session.userId = null;
      const res = await POST(new Request("http://app.test/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      }));
      return res.status;
    };

    check("ชื่อตรงตัวกับรหัสถูกยังเข้าได้", await login(USER, PASS), 200);
    check("ตัวพิมพ์ใหญ่เล็กต่างกันยังเข้าได้", await login("QA-Website", PASS), 200);
    for (const pattern of ["qa-websit%", "qa_website", "%website", "qa-w*"]) {
      check(`รหัสถูกแต่ชื่อเป็นแบบ ${pattern} ต้องเข้าไม่ได้`, await login(pattern, PASS), 401);
    }

    /* เดาผิดด้วยแบบต่าง ๆ แล้วตามด้วยชื่อจริง — ตัวนับของบัญชีต้องนับจากชื่อจริง */
    let status = 0;
    for (let i = 0; i < 7; i += 1) status = await login(USER, "wrong-" + i);
    check("ผิดซ้ำด้วยชื่อจริงครบเกณฑ์แล้วถูกล็อก", status, 429);
    check("ล็อกแล้ว ใช้แบบ % หลบเข้าไม่ได้แม้รหัสถูก", await login("qa-websit%", PASS), 401);
    check("ล็อกแล้ว ชื่อเดิมต่างตัวพิมพ์ก็ยังติด", await login("QA-WEBSITE", PASS), 429);

    throw new Error("ROLLBACK");
  });
} catch (e) {
  if (e.message !== "ROLLBACK") { failed += 1; console.log("ไม่ผ่าน ชุดทดสอบล้มกลางคัน →", e.message); }
} finally {
  load?.cleanup();
  await sql.end();
}
console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
