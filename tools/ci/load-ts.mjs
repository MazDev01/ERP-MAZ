/*
 * โหลดไฟล์ TypeScript ของแอปมารันในชุดทดสอบ (รอบที่ 305)
 *
 * ชุดตรวจต้องยิงของจริง (route handler, proxy, ฟังก์ชันฝั่งเซิร์ฟเวอร์) ไม่ใช่อ่านข้อความในซอร์ส
 * ตัวนี้แปลง TS ด้วย typescript ตัวเดียวกับที่โปรเจคใช้ แล้วเปลี่ยนของที่ต้องพึ่งภายนอก
 * (Supabase, cookie ของ Next, ที่อยู่ปลายทางอื่น) เป็นตัวจำลองที่ชุดตรวจส่งมา
 *
 *   const load = loadTs({ stubs: { "@supabase/ssr": "export const createServerClient = ..." } });
 *   const route = await load("src/app/api/login/route.ts");
 *   load.cleanup();
 *
 * stubs: ชื่อที่ import → ซอร์ส ESM ที่ใช้แทน · ตัวจำลองอ่านของจริงจาก globalThis ได้
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function loadTs({ stubs = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "maz-ts-"));
  const need = createRequire(join(ROOT, "package.json"));
  const done = new Map();
  let n = 0;

  const emit = (source) => {
    const file = join(dir, `m${(n += 1)}.mjs`);
    writeFileSync(file, source, "utf8");
    return pathToFileURL(file).href;
  };

  const stubUrls = new Map();
  const allStubs = { "server-only": "export {};", ...stubs };

  const fileOf = (base) =>
    ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts"].map((x) => base + x)
      .find((p) => /\.[a-z]+$/.test(p) && existsSync(p));

  const urlOf = (spec, from) => {
    if (spec in allStubs) {
      if (!stubUrls.has(spec)) stubUrls.set(spec, emit(allStubs[spec]));
      return stubUrls.get(spec);
    }
    if (spec.startsWith("@/") || spec.startsWith(".")) {
      const base = spec.startsWith("@/") ? join(ROOT, "src", spec.slice(2)) : resolve(dirname(from), spec);
      const found = fileOf(base);
      if (!found) throw new Error(`หาไฟล์ที่ import ไม่เจอ: ${spec} (จาก ${from})`);
      return build(found);
    }
    if (isBuiltin(spec)) return spec;
    return pathToFileURL(need.resolve(spec)).href;
  };

  function build(file) {
    if (done.has(file)) return done.get(file);
    const text = readFileSync(file, "utf8");
    if (file.endsWith(".json")) {
      const url = emit(`export default ${text};`);
      done.set(file, url);
      return url;
    }
    const js = ts.transpileModule(text, {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    const out = js.replace(
      /(\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)(["'])([^"']+)\2/gm,
      (_, lead, __, spec) => `${lead}${JSON.stringify(urlOf(spec, file))}`,
    );
    const url = emit(out);
    done.set(file, url);
    return url;
  }

  const load = async (path) => import(build(join(ROOT, path)));
  load.cleanup = () => rmSync(dir, { recursive: true, force: true });
  return load;
}
