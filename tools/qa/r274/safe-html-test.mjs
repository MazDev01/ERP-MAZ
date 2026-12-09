#!/usr/bin/env node
/*
 * ทดสอบตัวล้าง HTML ของจุดแสดงผล (SEC-02)
 *
 *   node tools/qa/r274/safe-html-test.mjs
 *
 * สองฝั่งพร้อมกัน
 *   ก. ของร้ายต้องไม่รอด — ไม่เหลือ script, ไม่เหลือ on*=, ไม่เหลือ javascript:
 *   ข. ของจริงต้องไม่เสีย — ใบเสนอราคาและสัญญาที่ถูกต้องต้องออกมาเหมือนเดิม
 *
 * ไม่ต้องต่อฐานข้อมูล ไม่ต้องมีเบราว์เซอร์
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import ts from "typescript";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "..", "..", "..", "src", "lib", "safe-html.ts");

/* แปลง TypeScript เป็น JavaScript แล้วโหลดเข้ามา ไม่ต้องตั้ง build ทั้งโปรเจค */
const js = ts.transpileModule(readFileSync(SRC, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { safeHtml } = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);

let fail = 0;
const PAD = (s, n) => String(s).padEnd(n);
const check = (ok, name, why = "") => {
  if (!ok) fail += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${PAD(name, 54)} ${why}`);
};

/* ── ก. ของร้าย ─────────────────────────────────────────────── */
const EVIL = [
  ["แท็ก script", '<p>งาน</p><script>alert(1)</script>'],
  ["script มีคุณสมบัติ", '<script type="text/javascript">x()</script>'],
  ["script ตัวพิมพ์ใหญ่", '<SCRIPT>alert(1)</SCRIPT>'],
  ["script ซ้อน", '<scr<script>ipt>alert(1)</script>'],
  ["img onerror", '<img src=x onerror="fetch(1)">'],
  ["img onerror ไม่มีคำพูด", "<img src=x onerror=alert(1)>"],
  ["body onload", '<body onload="alert(1)">x</body>'],
  ["svg onload", '<svg onload="alert(1)"></svg>'],
  ["ลิงก์ javascript:", '<a href="javascript:alert(1)">กด</a>'],
  ["ลิงก์ data:text/html", '<a href="data:text/html,<script>x()</script>">กด</a>'],
  ["iframe", '<iframe src="https://evil.example"></iframe>'],
  ["object", '<object data="x.swf"></object>'],
  ["embed", '<embed src="x.swf">'],
  ["form + input", '<form action="https://evil.example"><input name="a"></form>'],
  ["meta refresh", '<meta http-equiv="refresh" content="0;url=https://evil.example">'],
  ["base href", '<base href="https://evil.example/">'],
  ["style expression", '<p style="width:expression(alert(1))">x</p>'],
  ["style url(javascript:)", '<div style="background:url(javascript:alert(1))">x</div>'],
  ["แท็ก style ทั้งก้อน", "<style>body{background:url(javascript:alert(1))}</style>"],
  ["คำอธิบายซ่อนสคริปต์", "<!--[if IE]><script>alert(1)</script><![endif]-->"],
  ["event ใน td", '<table><tr><td onmouseover="alert(1)">1</td></tr></table>'],
  ["onfocus + autofocus", '<p onfocus="alert(1)" autofocus>x</p>'],
  ["template", "<template><script>alert(1)</script></template>"],
  ["noscript", "<noscript><script>alert(1)</script></noscript>"],
  ["คุณสมบัติที่มี > ในค่า", '<p title="a>b" onclick="alert(1)">x</p>'],
  ["script ไม่มีแท็กปิด", "<p>ก่อน</p><script>alert(1)"],
  ["srcdoc", '<iframe srcdoc="<script>alert(1)</script>"></iframe>'],
  ["ลิงก์ที่ตั้ง id", '<a id="x" href="#">กด</a>'],
];

const DANGER = [
  [/<\s*script/i, "เหลือแท็ก script"],
  [/<\s*iframe/i, "เหลือแท็ก iframe"],
  [/<\s*(object|embed|svg|math|form|input|meta|base|link|style|template|noscript)\b/i, "เหลือแท็กที่ห้าม"],
  [/\son[a-z]+\s*=/i, "เหลือ event handler"],
  [/javascript\s*:/i, "เหลือ javascript:"],
  [/\sstyle\s*=/i, "เหลือ style"],
  [/\shref\s*=/i, "เหลือ href"],
  [/\ssrc\s*=/i, "เหลือ src"],
  [/\ssrcdoc\s*=/i, "เหลือ srcdoc"],
  [/\sid\s*=/i, "เหลือ id"],
  [/\sautofocus/i, "เหลือ autofocus"],
];

console.log("── ก. ของร้ายต้องไม่รอด ──");
for (const [name, payload] of EVIL) {
  const out = safeHtml(payload);
  const hit = DANGER.find(([re]) => re.test(out));
  check(!hit, name, hit ? `${hit[1]} · ได้ ${out.slice(0, 60)}` : `ได้ ${out.slice(0, 44) || "(ว่าง)"}`);
}

/* ── ข. ของจริงต้องไม่เสีย ──────────────────────────────────── */
console.log("\n── ข. เอกสารจริงต้องไม่เสีย ──");
const GOOD = [
  ["ย่อหน้าธรรมดา", "<p>ออกแบบตราสินค้า</p><p>ส่งงานภายใน 30 วัน</p>"],
  ["ตัวหนาเอียงขีดเส้น", "<p><b>หัวข้อ</b> <i>เอียง</i> <u>ขีดเส้น</u></p>"],
  ["strong กับ em", "<p><strong>หนา</strong><em>เอียง</em></p>"],
  ["รายการไม่มีเลข", "<ul><li>ข้อหนึ่ง</li><li>ข้อสอง</li></ul>"],
  ["รายการมีเลขต่อหน้า", '<ol start="4"><li>ข้อสี่</li></ol>'],
  ["ขึ้นบรรทัดใหม่", "<p>บรรทัดหนึ่<br>บรรทัดสอง</p>"],
  ["จุดขึ้นหน้าใหม่", "<p>หน้าหนึ่ง</p><hr><p>หน้าสอง</p>"],
  [
    "ตารางพร้อมหัวตาราง",
    "<table><thead><tr><th>รายการ</th><th>ราคา</th></tr></thead><tbody><tr><td>ออกแบบ</td><td>12,000</td></tr></tbody></table>",
  ],
  ["ตารางรวมช่อง", '<table><tbody><tr><td colspan="2">รวม</td></tr></tbody></table>'],
  ["เครื่องหมายของตัวตัดหน้า", '<p data-u="3">ก้อนที่สาม</p><table data-g="7"><tbody><tr data-u="4"><td>x</td></tr></tbody></table>'],
  ["วงเล็บมุมที่เป็นตัวหนังสือ", "<p>ราคา &lt; 5,000 บาท</p>"],
  ["เครื่องหมายและ", "<p>บริษัท เอ &amp; บี จำกัด</p>"],
  ["ภาษาไทยยาว", "<p>ขอบเขตงาน: ออกแบบสื่อโฆษณา จัดทำต้นฉบับ และส่งมอบไฟล์ต้นฉบับทั้งหมด</p>"],
];
for (const [name, html] of GOOD) {
  const out = safeHtml(html);
  check(out === html, name, out === html ? "เหมือนเดิมทุกตัวอักษร" : `เพี้ยน -> ${out}`);
}

/* ── ค. เนื้อหาถูกเก็บไว้แม้แท็กจะถูกตัด ────────────────────── */
console.log("\n── ค. ตัดแท็กแต่ต้องไม่กินตัวหนังสือ ──");
const KEEPS = [
  ["div กลายเป็นข้อความ", "<div>ข้อความในกรอบ</div>", "ข้อความในกรอบ"],
  ["หัวข้อ h2", "<h2>หัวข้อสัญญา</h2>", "หัวข้อสัญญา"],
  ["span เก็บไว้", "<span>ในสแปน</span>", "<span>ในสแปน</span>"],
  ["ลิงก์เหลือแต่ข้อความ", '<a href="https://x.example">ดูที่นี่</a>', "ดูที่นี่"],
  ["รูปหายไปทั้งแท็ก", '<p>ก่อน<img src="x.png">หลัง</p>', "<p>ก่อนหลัง</p>"],
];
for (const [name, html, want] of KEEPS) {
  const out = safeHtml(html);
  check(out === want, name, out === want ? "ถูกต้อง" : `ได้ ${out} · ต้องได้ ${want}`);
}

/* ── ง. แท็กไม่ครบต้องถูกปิดให้ ─────────────────────────────── */
console.log("\n── ง. แท็กไม่ครบต้องไม่ทำหน้าพัง ──");
check(safeHtml("<p>ไม่ได้ปิด").endsWith("</p>"), "แท็กที่เปิดค้างถูกปิดให้", safeHtml("<p>ไม่ได้ปิด"));
check(safeHtml("</p>ปิดลอย") === "ปิดลอย", "แท็กปิดที่ไม่มีคู่ถูกทิ้ง", safeHtml("</p>ปิดลอย"));
check(safeHtml("<b><i>ซ้อน</b></i>") === "<b><i>ซ้อน</i></b>", "แท็กซ้อนสลับถูกจัดให้ถูก", safeHtml("<b><i>ซ้อน</b></i>"));

/* ── จ. ค่าที่ไม่ใช่สตริง ───────────────────────────────────── */
console.log("\n── จ. ค่าที่ไม่ใช่ข้อความ ──");
for (const [name, v] of [["null", null], ["undefined", undefined], ["ตัวเลข", 123], ["วัตถุ", { a: 1 }]]) {
  check(safeHtml(v) === "", `${name} ต้องได้ข้อความว่าง`, JSON.stringify(safeHtml(v)));
}

/* ── ฉ. ล้างซ้ำต้องได้ผลเดิม (ไม่งอกไม่หด) ─────────────────── */
console.log("\n── ฉ. ล้างซ้ำต้องได้ผลเดิม ──");
let stable = true;
for (const [, payload] of [...EVIL, ...GOOD]) {
  const once = safeHtml(payload);
  if (safeHtml(once) !== once) { stable = false; console.log(`   ไม่นิ่ง: ${payload.slice(0, 40)}`); }
}
check(stable, "ล้างสองครั้งได้ผลเท่ากับครั้งเดียว", `ทดสอบ ${EVIL.length + GOOD.length} ชิ้น`);

console.log("");
console.log(fail === 0 ? "ผลรวม SEC-02 ตัวล้าง: ผ่านทั้งหมด" : `ผลรวม SEC-02 ตัวล้าง: ไม่ผ่าน ${fail} ข้อ`);
process.exit(fail === 0 ? 0 : 1);
