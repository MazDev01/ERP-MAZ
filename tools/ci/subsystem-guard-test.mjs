#!/usr/bin/env node
/*
 * ชุดทดสอบช่องโหว่ระบบย่อย (รอบที่ 305 · #60 ข้อ 1, 2, 3)
 *
 *   node tools/ci/subsystem-guard-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 *   1. /api/push/notify — รู้ uuid ของใบคนอื่นก็ลบคิวแจ้งเตือนของใบนั้นได้
 *   2. /api/push/hook   — เทียบกุญแจลับด้วย !== (เวลาตอบบอกได้ว่าเดาถูกกี่ตัว)
 *   3. รหัสผูก LINE     — สุ่มด้วย random() และเดาได้ไม่จำกัดครั้งในสิบนาที
 *
 * ยิง route จริง ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน
 */
import postgres from "postgres";
import { createHmac } from "node:crypto";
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
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};

Object.assign(process.env, {
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv",
  PUSH_HOOK_SECRET: "hook-secret-305", LINE_CHANNEL_SECRET: "line-secret-305",
});

/* ไม่ส่งอะไรออกไปจริง จดไว้แค่ว่าบอทตอบอะไร */
const lineStub = `export const lineReady = () => true;
  export const lineReply = async (_, t) => { globalThis.__mazSaid.push(t); };
  export const lineSay = async () => {};
  export const lineOf = async () => ({});
  export const mentionLine = () => "";`;

const said = [];
globalThis.__mazSaid = said;

let load;
try {
  await sql.begin(async (tx) => {
    const fake = fakeSupabase(tx);
    load = loadTs({
      stubs: {
        ...fake.stubs,
        "web-push": "export default { setVapidDetails() {}, async sendNotification() {} };",
        "../line/send": lineStub,
        "@/lib/line/send": lineStub,
        /* จดว่ามีการเทียบแบบเวลาคงที่เกิดขึ้นจริง — วัดเวลาในชุดตรวจไม่ได้ผลแน่นอน */
        "node:crypto": `import c from "crypto";
          export default c;
          export const createHash = c.createHash;
          export const createHmac = c.createHmac;
          export const timingSafeEqual = (a, b) => {
            globalThis.__mazCompared = (globalThis.__mazCompared ?? 0) + 1;
            return c.timingSafeEqual(a, b);
          };`,
      },
    });
    const notify = (await load("src/app/api/push/notify/route.ts")).POST;
    const hook = (await load("src/app/api/push/hook/route.ts")).POST;
    const line = (await load("src/app/api/line/webhook/route.ts")).POST;

    const userOf = async (u) => (await tx`select user_id, employee_id from public.user_accounts where username = ${u}`)[0];
    const owner = await userOf("qa-graphic");
    const other = await userOf("qa-website");

    /* ── 1. คิวแจ้งเตือนของคนอื่น ── */
    /* วันของใบต้องเป็นวันทำงานจริง ไม่ใช่เสาร์อาทิตย์หรือวันหยุด ไม่งั้นด่าน no_workday กันไว้
       (เดิมใช้ current_date + 14 ตายตัว ซึ่งแดงเองในวันที่บวกแล้วไปตรงเสาร์อาทิตย์) จึงหาวันทำงานวันแรกจากฐานข้อมูล */
    const [{ d: when }] = await tx`
      select to_char(d, 'YYYY-MM-DD') d
        from generate_series(current_date + 1, current_date + 30, interval '1 day') d
       where extract(dow from d) between 1 and 5
         and not exists (select 1 from public.holidays h where h.on_date = d::date)
       order by d limit 1`;
    const [doc] = await tx`insert into public.leave_requests
        (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role)
      values (${owner.employee_id}, 'ลากิจ', ${when}, ${when}, 1, 'ชุดตรวจ', 'pending', 'hr')
      returning id`;
    await tx`insert into public.push_outbox (doc_id, kind, status) values (${doc.id}, 'leave', 'pending')
      on conflict do nothing`;
    const open = async (id) =>
      (await tx`select count(*)::int n from public.push_outbox where doc_id = ${id} and done_at is null`)[0].n;
    check("มีงานค้างในคิวก่อนทดสอบ", await open(doc.id), 1);

    fake.session.userId = other.user_id;
    await notify(new Request("http://app.test/api/push/notify", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "leave", id: doc.id }),
    }));
    check("คนที่มองไม่เห็นใบ ลบคิวของใบนั้นไม่ได้", await open(doc.id), 1);

    /* ── 2. กุญแจของฐานข้อมูล ── */
    const gone = "00000000-0000-4000-9000-0000000003ff";
    await tx`insert into public.push_outbox (doc_id, kind, status) values (${gone}, 'leave', 'pending')`;
    const fire = async (secret) => {
      fake.session.userId = null;
      return (await hook(new Request("http://app.test/api/push/hook", {
        method: "POST", headers: { "content-type": "application/json", "x-maz-hook": secret },
        body: JSON.stringify({ kind: "leave", id: gone }),
      }))).status;
    };
    globalThis.__mazCompared = 0;
    check("กุญแจผิด", await fire("hook-secret-304"), 401);
    check("กุญแจผิดความยาว", await fire("x"), 401);
    check("เทียบกุญแจแบบเวลาคงที่", globalThis.__mazCompared >= 2, true);
    await fire("hook-secret-305");
    check("ฐานข้อมูลยังปิดคิวของใบที่ถูกลบได้", await open(gone), 0);

    /* ── 3. รหัสผูก LINE ── */
    const codeFor = async (userId) => {
      await tx.unsafe("set local role authenticated");
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
      const [r] = await tx`select public.line_link_code() v`;
      await tx.unsafe("reset role");
      await tx`select set_config('request.jwt.claims', '', true)`;
      return r.v.code;
    };
    await tx`select setseed(0.5)`;
    const first = await codeFor(owner.user_id);
    await tx`select setseed(0.5)`;
    const second = await codeFor(owner.user_id);
    check("รหัสเป็นตัวเลขหกหลัก", /^\d{6}$/.test(second), true);
    check("ตั้ง seed ของ random() แล้วรหัสไม่ซ้ำตาม", first === second, false);

    const send = async (lineUserId, text) => {
      const raw = JSON.stringify({ events: [{ type: "message", replyToken: "r",
        source: { type: "user", userId: lineUserId }, message: { type: "text", text } }] });
      const sig = createHmac("sha256", "line-secret-305").update(raw).digest("base64");
      await line(new Request("http://app.test/api/line/webhook", {
        method: "POST", headers: { "x-line-signature": sig }, body: raw,
      }));
      return said.at(-1) ?? "";
    };
    const linked = async () =>
      (await tx`select count(*)::int n from public.line_users where employee_id = ${owner.employee_id}`)[0].n;
    const wrong = second === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i += 1) await send("U-guesser", wrong);
    await send("U-guesser", second);
    check("ผิดครบห้าครั้งแล้ว รหัสถูกก็ผูกไม่ได้", await linked(), 0);
    check("บอกให้รอ", /รอ/.test(said.at(-1) ?? ""), true);

    /* สลับบัญชี LINE ยิงไปเรื่อย ๆ ก็ต้องชนเพดานรวม */
    for (let i = 0; i < 30; i += 1) await send("U-many-" + i, wrong);
    await send("U-late", second);
    check("เดาจากหลายบัญชีจนเกินเพดานรวม ก็ผูกไม่ได้", await linked(), 0);

    await tx`delete from public.api_rate`;
    await send("U-owner", second);
    check("พ้นช่วงนับแล้ว เจ้าตัวผูกได้ตามเดิม", await linked(), 1);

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
