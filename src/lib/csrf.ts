import "server-only";

/*
 * ด่านกันคำขอข้ามเว็บไซต์ (R4-03 · CSRF)
 *
 * ของเดิมไม่มีด่านนี้เลย ทั้งระบบพึ่ง SameSite=lax ของคุกกี้เพียงอย่างเดียว
 * ตรวจรอบ 4 ยิง POST พร้อมคุกกี้โดยใส่ Origin: https://evil.example
 * ได้ผลเหมือนกับคำขอจากหน้าจอของเราเองทุกประการ ไม่มีที่ไหนอ่าน origin เลย
 *
 * ทำไมพึ่ง SameSite อย่างเดียวไม่พอ
 *   - เป็นการตัดสินของเบราว์เซอร์ ไม่ใช่ของเซิร์ฟเวอร์ เราตรวจสอบไม่ได้
 *   - lax ยังส่งคุกกี้ไปกับการเปิดหน้าใหม่ (top-level navigation) แบบ GET
 *   - เบราว์เซอร์เก่าหรือ WebView บางตัวตีความไม่ตรงกัน
 *   - คุกกี้ของ Supabase ไม่มี HttpOnly (ดีไซน์ของ @supabase/ssr) ชั้นกันจึงต้องหนาขึ้น
 *
 * ── กติกา ────────────────────────────────────────────────────
 * ตรวจเฉพาะวิธีที่เปลี่ยนข้อมูล: POST, PUT, PATCH, DELETE
 *   1. มี sec-fetch-site → ต้องเป็น same-origin เท่านั้น
 *      cross-site / same-site / none = ปฏิเสธ
 *      เบราว์เซอร์เป็นคนเขียนส่วนหัวนี้ สคริปต์บนหน้าเขียนทับไม่ได้ตามสเปก
 *   2. ไม่มี sec-fetch-site แต่มี Origin → ต้องตรงกับที่อยู่ของเราเอง
 *      (host ของคำขอ หรือรายชื่อใน CSRF_ALLOWED_ORIGINS)
 *   3. ไม่มีทั้งสองอย่าง → ปล่อยผ่าน
 *      เบราว์เซอร์ส่ง Origin ทุกครั้งที่เป็น POST อยู่แล้ว การไม่มีเลย
 *      แปลว่าคำขอไม่ได้มาจากหน้าเว็บ (curl, สคริปต์, งานเซิร์ฟเวอร์ต่อเซิร์ฟเวอร์)
 *      ซึ่งไม่มีคุกกี้ของเหยื่อติดมาเอง จึงไม่ใช่ท่า CSRF
 *      ตั้งเข้มกว่านี้ = เครื่องมือทดสอบและงานเบื้องหลังที่มีอยู่พังทั้งหมด
 *
 * เส้นทางที่ไม่ได้ยืนยันตัวตนด้วยคุกกี้ ห้ามเอาด่านนี้ไปครอบ
 *   /api/line/webhook  ตรวจลายเซ็นของ LINE
 *   /api/push/hook     ตรวจความลับใน PUSH_HOOK_SECRET
 * สองเส้นทางนั้นถูกเรียกจากเครื่องอื่น ไม่มีคุกกี้ และไม่มี Origin ของเราเลย
 */

const MUTATES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** ที่อยู่ที่ยอมรับเพิ่มเติม — ตั้งเป็นรายการคั่นด้วยจุลภาคได้ */
function allowedOrigins(): string[] {
  return (process.env.CSRF_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/\/$/, ""))
    .filter(Boolean);
}

/** ที่อยู่ของเราเองตามที่คำขอนี้มาถึง */
function selfOrigins(request: Request): string[] {
  const out: string[] = [];
  const host = request.headers.get("host");
  if (host) out.push(`https://${host.toLowerCase()}`, `http://${host.toLowerCase()}`);
  try {
    out.push(new URL(request.url).origin.toLowerCase());
  } catch {
    /* ที่อยู่อ่านไม่ออก — ใช้แค่ host */
  }
  return out;
}

export type CsrfVerdict = { ok: true } | { ok: false; reason: string; detail: string };

/** คำขอนี้มาจากหน้าจอของเราเองหรือไม่ */
export function csrfCheck(request: Request): CsrfVerdict {
  if (!MUTATES.has(request.method.toUpperCase())) return { ok: true };

  const site = (request.headers.get("sec-fetch-site") ?? "").trim().toLowerCase();
  if (site) {
    if (site === "same-origin") return { ok: true };
    return { ok: false, reason: "cross_site", detail: `sec-fetch-site: ${site}` };
  }

  const origin = (request.headers.get("origin") ?? "").trim().toLowerCase().replace(/\/$/, "");
  if (!origin) return { ok: true };
  /* "null" คือค่าที่เบราว์เซอร์ส่งมาจาก iframe แบบ sandbox หรือหน้าที่โหลดจากไฟล์ */
  if (origin === "null") return { ok: false, reason: "cross_site", detail: "origin: null" };

  const ok = [...selfOrigins(request), ...allowedOrigins()].includes(origin);
  return ok ? { ok: true } : { ok: false, reason: "cross_site", detail: `origin: ${origin}` };
}

/** คำตอบมาตรฐานเมื่อไม่ผ่านด่าน — ไม่บอกรายละเอียดกับฝั่งที่ยิงมา */
export function csrfDeny(v: Extract<CsrfVerdict, { ok: false }>): Response {
  console.error(`ปฏิเสธคำขอข้ามเว็บไซต์ (CSRF) · ${v.detail}`);
  return Response.json({ ok: false, reason: "cross_site" }, { status: 403 });
}

/**
 * ใช้บรรทัดเดียวต้นเส้นทาง — คืน Response เมื่อต้องปฏิเสธ คืน null เมื่อผ่าน
 *
 *   const no = csrfGuard(request);
 *   if (no) return no;
 */
export function csrfGuard(request: Request): Response | null {
  const v = csrfCheck(request);
  return v.ok ? null : csrfDeny(v);
}
