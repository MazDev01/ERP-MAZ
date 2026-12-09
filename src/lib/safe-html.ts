/*
 * ล้าง HTML ด้วยบัญชีขาว ณ จุดแสดงผล (SEC-02 · รอบความปลอดภัยที่ 2)
 *
 * ทำไมต้องมีอีกตัวทั้งที่มี cleanHtml อยู่แล้ว
 *   cleanHtml ใน rich-text.ts ทำงานได้เฉพาะในเบราว์เซอร์ (ต้องมี DOMParser)
 *   และทำงานตอน "วางกับบันทึก" ซึ่งเป็นฝั่งหน้าจอทั้งคู่
 *
 *   แต่หน้าจอไม่ใช่ทางเดียวที่เขียนลงฐานข้อมูลได้ — ระบบนี้ต่อ Supabase ตรง
 *   คนที่มี session ของฝ่ายขายยิง PostgREST เองได้เลย ข้าม cleanHtml ทั้งหมด
 *   พิสูจน์แล้วตอนตรวจระบบ: เขียน <img src=x onerror=...> ลง quotations.body
 *   ได้ตรง ๆ แล้วหน้าเอกสารเอาไปใส่ dangerouslySetInnerHTML ตามนั้น
 *
 *   ที่เดียวที่กันได้จริงจึงเป็น "ตอนแสดงผล" เพราะเนื้อหาที่ค้างอยู่ในฐานข้อมูล
 *   ตั้งแต่ก่อนหน้านี้ก็ต้องถูกล้างด้วย ไม่ใช่กันแต่ของใหม่
 *
 * ตัวนี้ไม่ใช้ DOM เลย อ่านสตริงเอง จึงใช้ได้ทั้งตอน SSR และบนเบราว์เซอร์
 * (ถ้าใช้ DOMParser จะล้างได้แค่ฝั่งเบราว์เซอร์ ของที่ SSR ส่งไปก่อนจะยังดิบ)
 *
 * กติกา: อะไรที่ไม่อยู่ในบัญชีขาว ตัดทิ้งทั้งหมด ไม่มีการเดา ไม่มีบัญชีดำ
 * บัญชีดำพลาดได้เสมอ เพราะต้องนึกถึงทุกทางที่ยังไม่รู้จัก
 */

/*
 * แท็กที่เก็บไว้ — ตรงกับที่ cleanHtml ยอมให้บันทึก
 * บวก span เพราะหน้าสัญญาเก่าบางใบมี span ค้างอยู่จากตอนที่ยังไม่มี cleanHtml
 */
const TAGS = new Set([
  "b", "strong", "i", "em", "u", "s", "sub", "sup", "small",
  "p", "br", "hr", "span",
  "ul", "ol", "li",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td",
]);

/** แท็กที่ไม่มีเนื้อข้างใน จึงไม่ต้องมีแท็กปิด */
const VOID_TAGS = new Set(["br", "hr"]);

/*
 * คุณสมบัติที่เก็บไว้ ทีละแท็ก
 *
 * data-u / data-g / start มาจากตัวตัดหน้าของเราเอง (pageModel · buildPage)
 * ไม่ใช่ของที่ผู้ใช้พิมพ์ แต่ต้องรอดผ่านตัวล้าง ไม่งั้นหน้ากระดาษวัดความสูงไม่ได้
 *
 * colspan / rowspan ของตารางที่วางมาจาก Word — ไม่เก็บไว้ตารางจะเพี้ยน
 *
 * ไม่มี style ไม่มี class ไม่มี href ไม่มี src ไม่มี id
 *   style = ทางเข้าของ expression() กับ url(javascript:) ในเบราว์เซอร์เก่า
 *   href/src = ทางเข้าของ javascript: กับ data:text/html
 *   เอกสารใบเสนอราคาและสัญญาไม่ต้องใช้ทั้งสี่อย่างนี้อยู่แล้ว
 */
const ATTRS: Record<string, Set<string>> = {
  ol: new Set(["start", "data-u", "data-g"]),
  table: new Set(["data-u", "data-g"]),
  th: new Set(["colspan", "rowspan", "data-u", "data-g"]),
  td: new Set(["colspan", "rowspan", "data-u", "data-g"]),
};
/** คุณสมบัติที่ยอมให้ทุกแท็ก */
const ATTRS_ANY = new Set(["data-u", "data-g"]);

/** ค่าที่ยอมรับของแต่ละคุณสมบัติ — ตัวเลขล้วนเท่านั้น กันค่าแปลกปลอมทุกชนิด */
const NUMERIC = /^[0-9]{1,6}$/;

function attrOk(tag: string, name: string, value: string) {
  const allowed = ATTRS[tag] ?? ATTRS_ANY;
  if (!allowed.has(name)) return false;
  /* ทุกคุณสมบัติที่อนุญาตเป็นตัวเลขทั้งหมด ไม่มีข้อยกเว้น */
  return NUMERIC.test(value);
}

/*
 * หนีอักขระของข้อความล้วน
 *
 * & ที่เป็นต้นของชื่อย่อที่ถูกต้องอยู่แล้ว (&amp; &lt; &#160; &#x4e;) ต้องปล่อยไว้
 * ถ้าหนีทุกตัว เอกสารจริงจะเพี้ยน — "เอ &amp; บี" กลายเป็น "เอ &amp;amp; บี"
 * แล้วหน้าจอขึ้นว่า "เอ &amp; บี" ให้ลูกค้าเห็น และล้างซ้ำอีกครั้งก็บวมขึ้นอีกชั้น
 *
 * ชื่อย่อที่ถูกต้องไม่ใช่ทางเข้าของสคริปต์ เพราะถอดรหัสแล้วก็ยังเป็นตัวหนังสือ
 * ไม่ได้กลายเป็นแท็ก (เบราว์เซอร์ถอดรหัสชื่อย่อหลังแยกแท็กเสร็จแล้ว)
 */
const ENTITY = /^&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/;

function escapeText(s: string) {
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "<") { out += "&lt;"; continue; }
    if (ch === ">") { out += "&gt;"; continue; }
    if (ch !== "&") { out += ch; continue; }
    const m = ENTITY.exec(s.slice(i));
    if (m) { out += m[0]; i += m[0].length - 1; continue; }
    out += "&amp;";
  }
  return out;
}

/*
 * อ่านคุณสมบัติจากข้อความในแท็กเปิด
 *
 * ไม่ใช้ regex ก้อนเดียวจับทั้งแท็ก เพราะค่าที่มีเครื่องหมาย > อยู่ข้างใน
 * จะทำให้ regex ตัดแท็กผิดที่ แล้วส่วนที่เหลือหลุดออกมาเป็นข้อความ
 */
function readAttrs(tag: string, src: string) {
  const out: string[] = [];
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (!attrOk(tag, name, value)) continue;
    out.push(` ${name}="${escapeText(value)}"`);
  }
  return out.join("");
}

/*
 * แยกข้อความเป็นชิ้น ๆ แล้วประกอบใหม่เฉพาะที่อนุญาต
 *
 * ของที่ตัดทิ้งทั้งก้อนรวมทั้งเนื้อข้างใน (ไม่ใช่แค่ถอดแท็ก)
 *   script style — เนื้อข้างในคือโค้ด ถอดแท็กแล้วโค้ดจะโผล่มาเป็นข้อความ
 *   iframe object embed svg math template noscript — ทางเข้าสคริปต์อีกหลายทาง
 * ส่วนแท็กอื่นที่ไม่อยู่ในบัญชีขาว ถอดแท็กออกแต่เก็บข้อความข้างในไว้
 * (เหมือน cleanHtml เดิม เพื่อไม่ให้ตัวหนังสือของเอกสารจริงหายไป)
 */
const DROP_WHOLE = new Set([
  "script", "style", "iframe", "object", "embed", "svg", "math",
  "template", "noscript", "frame", "frameset", "applet", "base", "link", "meta",
]);

export function safeHtml(input: unknown): string {
  const src = typeof input === "string" ? input : "";
  if (!src) return "";

  let out = "";
  /* แท็กที่เปิดค้างอยู่ ไว้ปิดให้ครบตอนจบ — HTML ที่แท็กไม่ครบทำให้หน้าเพี้ยน */
  const open: string[] = [];
  /* ตอนอยู่ข้างในแท็กที่ต้องตัดทั้งก้อน เก็บชื่อไว้เพื่อหาแท็กปิดของมัน */
  let dropping = "";
  let i = 0;

  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      if (!dropping) out += escapeText(src.slice(i));
      break;
    }
    if (lt > i && !dropping) out += escapeText(src.slice(i, lt));

    /* คำอธิบายในโค้ด <!-- --> กับ <![CDATA[ ]]> และ <!doctype> ทิ้งทั้งก้อน
       คำอธิบายแบบมีเงื่อนไขของ IE เคยเป็นทางเข้าสคริปต์มาแล้ว */
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith("<!", lt) || src.startsWith("<?", lt)) {
      const end = src.indexOf(">", lt + 2);
      i = end < 0 ? src.length : end + 1;
      continue;
    }

    const close = src.startsWith("</", lt);
    const nameStart = lt + (close ? 2 : 1);
    const nameMatch = /^[a-zA-Z][a-zA-Z0-9:._-]*/.exec(src.slice(nameStart));
    if (!nameMatch) {
      /* "<" ที่ไม่ได้ขึ้นต้นแท็กจริง เป็นตัวหนังสือธรรมดา เช่น "a < b" */
      if (!dropping) out += "&lt;";
      i = lt + 1;
      continue;
    }
    const tag = nameMatch[0].toLowerCase();

    /*
     * หาปลายแท็ก โดยข้ามเครื่องหมายคำพูดให้ถูก
     * ถ้าเจอ > ตัวแรกแล้วหยุด ค่าอย่าง title="a>b" จะทำให้ตัดผิดที่
     */
    let j = nameStart + nameMatch[0].length;
    let quote = "";
    while (j < src.length) {
      const ch = src[j];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j += 1;
    }
    const inner = src.slice(nameStart + nameMatch[0].length, j);
    const next = j >= src.length ? src.length : j + 1;

    if (dropping) {
      /* รอแท็กปิดของก้อนที่ตัดทิ้งอยู่ ข้างในไม่เอาอะไรเลย */
      if (close && tag === dropping) dropping = "";
      i = next;
      continue;
    }

    if (DROP_WHOLE.has(tag)) {
      /* <script/> แบบปิดในตัวไม่มีเนื้อข้างใน ไม่ต้องรอแท็กปิด */
      if (!close && !inner.trimEnd().endsWith("/")) dropping = tag;
      i = next;
      continue;
    }

    if (!TAGS.has(tag)) {
      /* แท็กที่ไม่รู้จัก ถอดแท็กทิ้ง เก็บข้อความข้างในไว้ */
      i = next;
      continue;
    }

    if (close) {
      /* ปิดได้เฉพาะแท็กที่เปิดไว้จริง และต้องปิดของที่ซ้อนอยู่ข้างในให้หมดก่อน */
      const at = open.lastIndexOf(tag);
      if (at >= 0) {
        for (let k = open.length - 1; k >= at; k -= 1) out += `</${open[k]}>`;
        open.length = at;
      }
      i = next;
      continue;
    }

    out += `<${tag}${readAttrs(tag, inner)}>`;
    if (!VOID_TAGS.has(tag)) open.push(tag);
    i = next;
  }

  for (let k = open.length - 1; k >= 0; k -= 1) out += `</${open[k]}>`;
  if (dropping) {
    /* แท็กที่ตัดทั้งก้อนแต่ไม่มีแท็กปิด — ของที่เหลือถูกทิ้งไปแล้ว ไม่ต้องทำอะไรเพิ่ม */
  }
  return out;
}

/** เนื้อหาที่ถูกตัดออกไหม ใช้ตอนทดสอบและตอนเตือนผู้ใช้ */
export function wasCleaned(input: unknown): boolean {
  return safeHtml(input) !== (typeof input === "string" ? input : "");
}
