import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { SUPABASE_ANON_KEY, SUPABASE_URL, cookieOptions, hasBackend } from "@/lib/supabase/env";

/*
 * ต่ออายุ session ให้ทุกคำขอ (Next.js 16 เรียกไฟล์นี้ว่า proxy เดิมชื่อ middleware)
 *
 * token ของ Supabase มีอายุสั้นและต้องต่ออายุด้วยการเขียน cookie ใหม่
 * Server Component เขียน cookie ไม่ได้ ที่นี่จึงเป็นที่เดียวที่ต่ออายุได้จริง
 * ถ้าไม่ทำ ผู้ใช้จะหลุดออกจากระบบเองเมื่อเปิดทิ้งไว้สักพัก
 *
 * ที่นี่ไม่ตัดสินสิทธิ์ว่าใครเปิดหน้าไหนได้ — คู่มือ Next บอกเองว่า proxy
 * ไม่ใช่ที่สำหรับตรวจสิทธิ์จริง และกติกาของระบบนี้คือ RLS ในฐานข้อมูล
 * เป็นคนตัดสิน ที่นี่แค่พาคนที่ยังไม่เข้าระบบไปหน้าล็อกอินให้ไวขึ้นเท่านั้น
 */

/** หน้าที่เปิดได้โดยยังไม่เข้าระบบ */
const PUBLIC = ["/login", "/set-password", "/install", "/offline", "/review"];

const isPublic = (path: string) =>
  PUBLIC.some((x) => path === x || path.startsWith(`${x}/`));

/*
 * ต้นทางของฐานข้อมูล — ต้องอยู่ใน connect-src ไม่งั้นเบราว์เซอร์บล็อกทุกคำขอ
 * wss:// ด้วย เพราะ Supabase ส่งการเปลี่ยนแปลงแบบสดผ่าน WebSocket
 */
const SB = (() => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  if (!url) return [];
  try {
    const { origin, host } = new URL(url);
    return [origin, `${origin.startsWith("https") ? "wss" : "ws"}://${host}`];
  } catch {
    return [];
  }
})();

/*
 * ── CSP (SEC-02 ข้อ 6 กับ 7 · รอบที่ 274) ─────────────────────
 *
 * ของเดิมอยู่ใน next.config.ts และยอม 'unsafe-inline' กับ 'unsafe-eval' ให้สคริปต์
 * ซึ่งเท่ากับไม่มี CSP กัน XSS เลย เพราะสคริปต์ที่ฝังมากับหน้าก็รันได้หมด
 *
 * ย้ายมาออกที่นี่เพราะ nonce ต้องสร้างใหม่ทุกคำขอ ไฟล์ตั้งค่าออกค่าคงที่ไม่ได้
 * Next อ่าน nonce จากส่วนหัวของคำขอแล้วแปะให้สคริปต์ของตัวเองทุกตัวเอง
 *
 * ปกติ nonce บังคับให้ทุกหน้าเป็นแบบ dynamic ซึ่งแลกกับความเร็ว
 * แต่ระบบนี้ตั้ง force-dynamic ไว้ที่ layout รากอยู่แล้ว (ทุกหน้าอ่านข้อมูลสด)
 * จึงไม่ได้เสียอะไรเพิ่มเลย
 *
 * ที่ยังเหลือไว้และเหตุผล
 *   'strict-dynamic'     สคริปต์ที่สคริปต์ซึ่งมี nonce โหลดต่อ ถือว่าเชื่อถือได้
 *                        ก้อน JavaScript ของ Next โหลดกันเป็นทอด ๆ ขาดอันนี้ไม่ได้
 *   'unsafe-eval' ตอน dev  React ใช้ eval ประกอบร่องรอยข้อผิดพลาดให้อ่านง่าย
 *                        ของจริงที่ build แล้วไม่ใช้ จึงตัดออกใน production
 *   style-src 'unsafe-inline'
 *                        หน้าจอใช้ style={{...}} อยู่หลายจุด ซึ่งเป็น "คุณสมบัติ"
 *                        ไม่ใช่แท็ก <style> — nonce ครอบคุณสมบัติไม่ได้ตามสเปก
 *                        ต้องแก้ทุกจุดที่ใช้ก่อนจึงจะตัดออกได้ และสไตล์ไม่ใช่
 *                        ทางรันสคริปต์ จุดที่สำคัญกับ XSS คือ script-src
 */
function cspOf(nonce: string, review = false) {
  const dev = process.env.NODE_ENV === "development";
  const sbHttp = SB.filter((x) => x.startsWith("http"));
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    /* แผนที่จุดลงเวลาใช้ภาพ tile ของ OpenStreetMap และรูปงานเสิร์ฟจากที่เก็บไฟล์ของ Supabase */
    ["img-src 'self' data: blob: https://tile.openstreetmap.org", ...sbHttp].join(" "),
    "font-src 'self' data:",
    /* อัปไฟล์ผลงานก้อนใหญ่ (ZIP 1–10GB) เบราว์เซอร์ยิงตรงขึ้น Google Drive แบบ resumable
       ปลายทางคือ www.googleapis.com — ต้องอยู่ใน connect-src ไม่งั้น CSP บล็อกการอัปทุกครั้ง (รอบที่ 389) */
    ["connect-src 'self'", ...SB, "https://www.googleapis.com"].join(" "),
    /* วิดีโอผลงานในหน้าตรวจของลูกค้าเสิร์ฟจากที่เก็บไฟล์ของ Supabase (ลิงก์ลงนามชั่วคราว)
       ต้องมี media-src เฉพาะหน้า /review ไม่งั้นแท็ก <video> ตกไปใช้ default-src 'self' แล้วถูกบล็อก (PRJ-P07) */
    review ? ["media-src 'self' blob:", ...sbHttp].join(" ") : null,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    /* หน้า /review ฝัง PDF ด้วย <iframe> จากที่เก็บไฟล์ของ Supabase — ต้องยอมเฉพาะหน้านี้
       หน้าอื่นคงเป็น 'none' ไว้เหมือนเดิม (PRJ-P07) */
    review ? ["frame-src 'self'", ...sbHttp].join(" ") : "frame-src 'none'",
  ]
    .filter(Boolean)
    .join("; ");
}

/** ติด CSP กับ nonce ให้คำขอและคำตอบ — Next อ่าน nonce จากส่วนหัวของคำขอ */
function withCsp(request: NextRequest) {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const path = request.nextUrl.pathname;
  const review = path === "/review" || path.startsWith("/review/");
  const csp = cspOf(nonce, review);
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  return { csp, headers };
}

export async function proxy(request: NextRequest) {
  const { csp, headers } = withCsp(request);

  /* ยังไม่ได้ต่อหลังบ้าน — ระบบเดินด้วยข้อมูลในเครื่องเหมือนเดิม แต่ CSP ต้องติดไปด้วย */
  if (!hasBackend) {
    const plain = NextResponse.next({ request: { headers } });
    plain.headers.set("Content-Security-Policy", csp);
    return plain;
  }

  let response = NextResponse.next({ request: { headers } });

  /* ชื่อคุกกี้ที่ไลบรารีเขียน session ไว้ — มีเลขท้ายได้เมื่อค่ายาวจนต้องหั่นเป็นก้อน */
  const isAuthCookie = (name: string) => name.startsWith("sb-") && name.includes("-auth-token");
  /* คุกกี้ที่ไลบรารีจัดการเองในคำขอนี้ ห้ามไปยุ่งซ้ำ ไม่งั้นตอนออกจากระบบจะชุบชีวิตคุกกี้ที่เพิ่งลบ */
  const touched = new Set<string>();

  const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        for (const c of list) {
          request.cookies.set(c.name, c.value);
          touched.add(c.name);
        }
        response = NextResponse.next({ request: { headers } });
        for (const c of list) response.cookies.set(c.name, c.value, cookieOptions(c.options ?? {}));
      },
    },
  });

  /* ต้องเป็น getUser ไม่ใช่ getSession — getUser ถามเซิร์ฟเวอร์จริงว่า token ยังใช้ได้
     ส่วน getSession อ่านจาก cookie ที่ผู้ใช้แก้เองได้ เชื่อไม่ได้ */
  const { data } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;

  /*
   * ยังไม่บังคับให้ล็อกอินผ่านฐานข้อมูล จนกว่าหน้าล็อกอินจะต่อ Supabase จริง
   * (ตั้งค่า NEXT_PUBLIC_AUTH_BACKEND=1 เมื่อถึงตอนนั้น)
   *
   * ถ้าบังคับตั้งแต่ตอนนี้ เครื่องที่ตั้งค่าฐานข้อมูลไว้แล้วจะเข้าระบบไม่ได้เลย
   * เพราะหน้าล็อกอินยังสร้าง session ของ Supabase ไม่เป็น ทุกหน้าจะเด้งกลับหน้าล็อกอินวนอยู่อย่างนั้น
   * (เจอตอนเปิด dev หลังใส่ .env.local · 2 พ.ย. 2569)
   */
  response.headers.set("Content-Security-Policy", csp);

  /*
   * ตัดอายุคุกกี้ session ให้อยู่ในเพดานทุกคำขอ (R4-02)
   *
   * ตัวต่อฝั่งเบราว์เซอร์ของ @supabase/ssr เขียนคุกกี้เองตอนต่ออายุ token
   * และบังคับ maxAge เป็น 400 วันจาก DEFAULT_COOKIE_OPTIONS โดยที่ตัวเลือก
   * cookieOptions ที่เราส่งเข้าไปถูกเขียนทับทิ้ง (ดู utils/constants.js กับ
   * cookies.js บรรทัด setCookieOptions ของรุ่น 0.12.7)
   * ดังนั้นแค่ตัดที่ฝั่งเซิร์ฟเวอร์ตอนล็อกอินยังไม่พอ — พอเบราว์เซอร์ต่ออายุรอบแรก
   * อายุคุกกี้ก็กลับไปเป็น 400 วันอีก
   *
   * ที่นี่เขียนค่าเดิมกลับไปพร้อมอายุที่ตัดแล้ว ทุกครั้งที่มีการเปิดหน้า
   * ค่าไม่เปลี่ยน เปลี่ยนแค่อายุ จึงไม่กระทบการเข้าระบบฝั่งเบราว์เซอร์
   * ข้ามคุกกี้ที่ไลบรารีเพิ่งจัดการเอง (เช่นตอนออกจากระบบที่สั่งลบ)
   *
   * ย้ำว่าเพดานอายุเซสชันจริงคือ [auth.sessions] ของ GoTrue ไม่ใช่อายุคุกกี้
   * อันนี้เป็นชั้นเสริมสำหรับไฟล์คุกกี้ที่ถูกก๊อปออกจากเครื่อง
   */
  for (const c of request.cookies.getAll()) {
    if (!isAuthCookie(c.name) || touched.has(c.name)) continue;
    /* ธงต้องตรงกับที่ไลบรารีตั้งไว้ตอนล็อกอิน ไม่งั้นการเขียนคืนจะลดระดับคุกกี้ลง */
    response.cookies.set(c.name, c.value, cookieOptions({ path: "/", sameSite: "lax" as const }));
  }

  if (process.env.NEXT_PUBLIC_AUTH_BACKEND !== "1") return response;

  if (!data.user && !isPublic(path)) {
    const to = request.nextUrl.clone();
    to.pathname = "/login";
    const go = NextResponse.redirect(to);
    go.headers.set("Content-Security-Policy", csp);
    return go;
  }

  /*
   * บัญชีใหม่และบัญชีที่ฝ่ายบุคคลรีเซ็ตรหัส ต้องตั้งรหัสใหม่ก่อนใช้งาน
   *
   * ถามตาราง user_accounts ตรง ๆ (RLS ให้อ่านแถวของตัวเอง) ของเดิมอ่าน app_metadata
   * ซึ่งไม่มีใครเขียนลงไป จึงไม่เคย redirect เลย (รอบที่ 305) · ไม่อ่าน claim ใน token
   * เพราะค่านั้นค้างจนกว่า token จะต่ออายุ ตั้งรหัสเสร็จแล้วจะยังถูกส่งกลับมาวนอยู่
   */
  if (data.user && !isPublic(path)) {
    const { data: acc } = await supabase
      .from("user_accounts")
      .select("must_change_password")
      .eq("user_id", data.user.id)
      .maybeSingle();
    if ((acc as { must_change_password?: boolean } | null)?.must_change_password) {
      const to = request.nextUrl.clone();
      to.pathname = "/set-password";
      const go = NextResponse.redirect(to);
      go.headers.set("Content-Security-Policy", csp);
      /* token ที่เพิ่งต่ออายุต้องติดไปกับคำตอบด้วย ไม่งั้นผู้ใช้หลุดจากระบบ */
      for (const c of response.cookies.getAll()) go.cookies.set(c);
      return go;
    }
  }

  return response;
}

export const config = {
  /*
   * ข้ามไฟล์นิ่ง รูป ไฟล์ของ PWA และเส้นทาง /api
   *
   * /api ต้องข้าม เพราะ Route Handler ตรวจสิทธิ์เองอยู่แล้ว และที่สำคัญกว่านั้น
   * /api/login เป็นเส้นทางของคนที่ยังไม่ล็อกอิน ถ้า proxy ดักไว้ด้วยจะถูกเด้งไป
   * หน้าล็อกอินตั้งแต่ยังไม่ทันตรวจรหัส แล้วเข้าระบบไม่ได้เลยทั้งระบบ
   * (เจอตอนทดสอบจริง 2 พ.ย. 2569)
   */
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|.*\\.(?:png|jpg|jpeg|svg|webp|ico|woff2?)$).*)",
  ],
};
