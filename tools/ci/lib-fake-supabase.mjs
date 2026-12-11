/*
 * โหลดโค้ดฝั่งหน้าเว็บ (TypeScript) มารันจริงใน node โดยสลับตัวต่อฐานข้อมูลเป็นของปลอมที่จดคำสั่งไว้
 *
 * ใช้ตรวจว่าหน้าเว็บ "ส่งคำสั่งอะไรออกไป" — เช่นต้องไม่เขียนยอดค้างเอง หรือต้องเรียกฟังก์ชันของฐานข้อมูล
 * ไม่ต้องมีฐานข้อมูล ไม่ต้องเปิดเว็บ
 */
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));

/**
 * @param backend true = ทำเหมือนต่อฐานข้อมูลแล้ว · false = โหมดข้อมูลในเครื่อง
 * @param answer  คำตอบของคำสั่งหนึ่ง ({ rpc, args } หรือ { table, ops }) — ไม่คืนอะไรใช้ค่าตั้งต้น
 */
export function loadApp({ backend = true, answer = () => undefined } = {}) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = backend ? "http://fake.invalid" : "";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = backend ? "fake" : "";

  const calls = [];
  const reply = (call, fallback) => Promise.resolve(answer(call) ?? fallback);
  const fake = {
    auth: { getSession: async () => ({ data: { session: { user: { id: "u" } } } }) },
    rpc(name, args) {
      const call = { rpc: name, args };
      calls.push(call);
      return reply(call, { data: { ok: true }, error: null });
    },
    from(table) {
      const call = { table, ops: [] };
      calls.push(call);
      const chain = new Proxy({}, {
        get(_, key) {
          if (key === "then") {
            return (done, fail) => reply(call, { data: { id: "id-1", no: "NO-1" }, error: null }).then(done, fail);
          }
          return (...args) => {
            call.ops.push([key, ...args]);
            return chain;
          };
        },
      });
      return chain;
    },
  };

  const jiti = createJiti(import.meta.url, {
    alias: { "@": SRC },
    virtualModules: { "@supabase/ssr": { createBrowserClient: () => fake } },
    moduleCache: false,
    fsCache: false,
    jsx: true,
  });

  return {
    calls,
    /** โหลดไฟล์ใน src/ เช่น load("lib/supabase/acc.ts") */
    load: (path) => jiti.import(`${SRC}/${path}`),
    /** คำสั่งเขียน (insert/update/delete) ที่ยิงตรงเข้าตาราง */
    writes: (table) =>
      calls.filter((c) => c.table === table && c.ops.some(([op]) => /^(insert|update|delete|upsert)$/.test(op))),
    rpcs: (name) => calls.filter((c) => c.rpc === name),
  };
}
