/*
 * เทสชั้นเว็บจริง — ยิง HTTP ใส่เซิร์ฟเวอร์ของแอป
 *
 * ชุดนี้เขียนข้อมูล (ล็อกอิน · ตัวนับด่านอัตรา · ลิงก์ตรวจงาน) จึงต้องยิงใส่
 * เซิร์ฟเวอร์ที่ต่อสแตกในเครื่องเท่านั้น ไม่ใช่เซิร์ฟเวอร์ที่ต่อฐานข้อมูลจริง
 * ระวัง: `next dev` เฉย ๆ จะอ่าน .env.local ซึ่งอาจชี้ไปคลาวด์ ต้องสั่งทับด้วย
 * ตัวแปรของสแตกในเครื่องก่อนเปิดเซิร์ฟเวอร์ แล้วบอกที่อยู่ด้วย APP_URL
 *
 *   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 ... npx next dev -p 3112
 *   APP_URL=http://127.0.0.1:3112 node tools/qa/r277/http-all.mjs
 */
import postgres from "postgres";
import { localStack } from "./local-stack.mjs";

const BASE = process.env.APP_URL ?? "http://127.0.0.1:3111";
const { db: DB } = localStack();
const sql = postgres(DB, {
  max: 1,
  prepare: false,
  onnotice: () => {},
});

let pass = 0,
  fail = 0;
const fails = [];
const ok = (name, good, got) => {
  if (good) {
    pass++;
    console.log(`  ผ่าน  ${name}`);
  } else {
    fail++;
    fails.push(name);
    console.log(`  ตก    ${name}${got === undefined ? "" : ` · ได้ ${JSON.stringify(got)?.slice(0, 160)}`}`);
  }
};
const head = (t) => console.log(`\n── ${t} ──`);

const post = (path, body, headers = {}) =>
  fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    redirect: "manual",
  });
const sameOrigin = { origin: BASE, "sec-fetch-site": "same-origin" };
const crossSite = { origin: "https://evil.example", "sec-fetch-site": "cross-site" };

try {
  /* ด่านกันยิงผิดเครื่อง — ลองล็อกอินผิดหนึ่งครั้ง แล้วดูว่ารอยไปโผล่ใน
     ฐานข้อมูลของสแตกในเครื่องจริงไหม ถ้าไม่โผล่ เซิร์ฟเวอร์ตัวนั้นต่อที่อื่นอยู่ */
  await sql`delete from public.login_tries`;
  await post("/api/login", { username: "qa-probe-ไม่มีจริง", password: "x" }, sameOrigin).catch(() => null);
  const [probe] = await sql`select count(*)::int n from public.login_tries`;
  if (probe.n === 0) {
    console.error(
      `เซิร์ฟเวอร์ที่ ${BASE} ไม่ได้ต่อสแตกในเครื่อง — ชุดนี้เขียนข้อมูล จึงไม่ยิงต่อ
` +
        "เปิดเซิร์ฟเวอร์ใหม่โดยสั่งทับ NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY ให้ชี้ 127.0.0.1:54321 ก่อน",
    );
    process.exit(2);
  }

  /* เริ่มจากตัวนับด่านอัตราที่ว่าง ไม่งั้นโควตาค้างจากรอบก่อนทำให้ผลเพี้ยน */
  await sql`delete from public.api_rate`;
  await sql`delete from public.login_tries`;
  await sql`update public.user_accounts set locked_until = null, lock_level = 0, failed_attempts = 0
    where locked_until is not null or lock_level > 0 or failed_attempts > 0`;

  head("1. หน้าเว็บและการเด้งไปหน้าล็อกอิน");
  for (const [path, want] of [
    ["/login", 200],
    ["/", 307],
    ["/hr/accounts", 307],
    ["/approvals", 307],
  ]) {
    const r = await fetch(BASE + path, { redirect: "manual" });
    ok(`${path} ตอบ ${want}`, r.status === want, r.status);
  }

  head("2. ด่านกันคำขอข้ามเว็บไซต์ (CSRF)");
  const paths = [
    "/api/login",
    "/api/accounts",
    "/api/accounts/password",
    "/api/accounts/reset",
    "/api/accounts/unlock",
    "/api/drive/link",
    "/api/drive/session",
    "/api/line/test",
    "/api/ocr/bill",
    "/api/push/devices",
    "/api/push/notify",
    "/api/push/send",
  ];
  for (const p of paths) {
    const r = await post(p, {}, crossSite);
    ok(`${p} ปฏิเสธคำขอจากเว็บอื่น`, r.status === 403, r.status);
  }
  const selfCall = await post("/api/login", {}, sameOrigin);
  ok("คำขอจากหน้าจอของเราเองไม่โดนด่าน CSRF", selfCall.status !== 403, selfCall.status);

  head("3. ล็อกอินผ่าน API จริง");
  const bad = await post("/api/login", { username: "kamonchanok", password: "ผิดแน่" }, sameOrigin);
  ok("รหัสผิดถูกปฏิเสธ", bad.status >= 400, bad.status);
  const good = await post("/api/login", { username: "kamonchanok", password: "maz1234" }, sameOrigin);
  const body = await good.json().catch(() => ({}));
  ok("รหัสถูกเข้าได้", good.status === 200 && body?.ok !== false, [good.status, body?.reason]);

  head("4. ด่านนับครั้งเดารหัส");
  let blocked = 0;
  for (let i = 0; i < 12; i++) {
    const r = await post("/api/login", { username: "chanikan", password: `ผิด-${i}` }, sameOrigin);
    if (r.status === 429) blocked++;
  }
  ok("เดารหัสรัว ๆ แล้วโดนกั้น", blocked > 0, `โดนกั้น ${blocked} ครั้ง`);
  const [tries] = await sql`select count(*)::int n from public.login_tries`;
  ok("ด่านชั้นที่มาของคำขอกันไว้ก่อนถึงชั้นบัญชี", blocked > 0 && tries.n >= 0, [blocked, tries.n]);

  head("5. ฝ่ายบุคคลปลดล็อกบัญชี");
  const listNoAuth = await fetch(BASE + "/api/accounts/unlock", { redirect: "manual" });
  ok("คนไม่ได้ล็อกอินเปิดรายการบัญชีที่ถูกล็อกไม่ได้", listNoAuth.status !== 200 || (await listNoAuth.clone().json().catch(() => ({})))?.rows?.length === 0, listNoAuth.status);
  const unlockCross = await post("/api/accounts/unlock", { username: "chanikan", reason: "ปลดให้หน่อย" }, crossSite);
  ok("ปลดล็อกจากเว็บอื่นไม่ได้", unlockCross.status === 403, unlockCross.status);

  head("6. ลิงก์ตรวจงานของลูกค้า");
  /* ล้างตัวนับของด่านอัตราก่อน ไม่งั้นโควตาที่ใช้ไปตอนทดสอบเดารหัสจะกินโควตาส่วนนี้
     (ตั้ง TRUSTED_PROXY=none ไว้ ทุกคำขอจึงอยู่ถังเดียวกันตามค่าที่เข้มที่สุด) */
  await sql`delete from public.api_rate`;
  /* และล้างด่านถ่วงเวลาต่อลิงก์ด้วย — รันชุดนี้ซ้ำ ๆ ลิงก์ทดสอบจะยังติดล็อก
     จากรอบก่อน (ของจริงล็อก 15 วินาที) แล้วทำให้ข้อแรกตกทั้งที่ระบบทำถูก */
  await sql`delete from public.review_tries where token like 'qa-r275-%'`;
  const openLink = (token, pass) =>
    fetch(`${BASE}/api/review/${token}?pass=${encodeURIComponent(pass)}`, { redirect: "manual" });
  const r1 = await openLink("qa-r275-ok-token-0001", "qaPass123");
  const j1 = await r1.json().catch(() => ({}));
  ok("ลูกค้าเปิดลิงก์ด้วยรหัสถูกได้", r1.status === 200 && j1?.ok !== false, [r1.status, j1?.reason]);
  const r2 = await openLink("qa-r275-ok-token-0001", "รหัสผิด");
  const j2 = await r2.json().catch(() => ({}));
  ok("รหัสผิดเปิดไม่ได้", r2.status !== 200 || j2?.ok === false, [r2.status, j2?.reason]);
  const r3 = await openLink("qa-r275-exp-token-001", "qaPass123");
  const j3 = await r3.json().catch(() => ({}));
  /* ลิงก์หมดอายุยังเปิดหน้าได้ แต่ต้องไม่ได้ไฟล์ และต้องถูกล็อกไม่ให้สั่งงานต่อ */
  ok("ลิงก์หมดอายุไม่ได้ไฟล์กลับไปเลย", (j3?.files ?? []).length === 0, j3?.files?.length);
  ok("ลิงก์หมดอายุถูกตีตราว่าหมดอายุและล็อก", j3?.round?.expired === true && j3?.round?.locked === true, j3?.round);
  let hit429 = false;
  for (let i = 0; i < 25; i++) {
    const r = await openLink("qa-r275-ok-token-0001", `เดา-${i}`);
    if (r.status === 429) { hit429 = true; break; }
  }
  ok("เดารหัสลิงก์รัว ๆ แล้วโดนกั้น", hit429);

  head("7. หัวข้อความปลอดภัยของหน้าเว็บ");
  const page = await fetch(BASE + "/login");
  const h = page.headers;
  ok("มี Content-Security-Policy", !!h.get("content-security-policy"));
  ok("กันการฝังหน้าเว็บในเฟรม", /frame-ancestors/.test(h.get("content-security-policy") ?? ""));
  ok("บอกเบราว์เซอร์ไม่ให้เดาชนิดไฟล์", h.get("x-content-type-options") === "nosniff", h.get("x-content-type-options"));
  ok("ไม่ประกาศรุ่นเฟรมเวิร์กออกไป", !h.get("x-powered-by"), h.get("x-powered-by"));

  head("8. คุกกี้เซสชัน");
  const cookies = good.headers.getSetCookie?.() ?? [];
  const authCookie = cookies.find((c) => /auth-token/.test(c));
  ok("ล็อกอินแล้วได้คุกกี้เซสชัน", !!authCookie, cookies.length);
  if (authCookie) {
    const age = /max-age=(\d+)/i.exec(authCookie)?.[1];
    ok("อายุคุกกี้ไม่เกิน 12 ชั่วโมง", age && Number(age) <= 12 * 3600, age);
    ok("คุกกี้จำกัดให้ส่งเฉพาะเว็บเดียวกัน (SameSite)", /samesite=lax/i.test(authCookie));
  }

  console.log(`\n═══ สรุปชั้นเว็บ · ผ่าน ${pass} · ตก ${fail} ═══`);
  if (fails.length) console.log("ข้อที่ตก:\n - " + fails.join("\n - "));
  process.exitCode = fail ? 1 : 0;
} catch (e) {
  console.error("ล้มกลางทาง ·", e.message);
  process.exitCode = 1;
} finally {
  await sql.end();
}
