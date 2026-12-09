/*
 * ค่าเชื่อมต่อฐานข้อมูล — อ่านที่เดียวทั้งระบบ
 *
 * ระบบยังเดินด้วยข้อมูลในเครื่อง (localStorage) ได้เหมือนเดิมเมื่อยังไม่ตั้งค่าพวกนี้
 * หน้าจอจึงเปิดดูได้ตลอดแม้ยังไม่มีฐานข้อมูล ไม่ต้องรอหลังบ้านเสร็จทั้งหมดก่อน
 * มีค่าครบเมื่อไร ฝั่งที่ต่อแล้วจะเปลี่ยนไปอ่านจากฐานข้อมูลเอง
 */

/** ที่อยู่โครงการ Supabase — ว่างคือยังไม่ได้ต่อหลังบ้าน */
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";

/** กุญแจสาธารณะ ใช้ได้ทั้งบนเบราว์เซอร์ สิทธิ์จริงตัดสินที่ RLS ของฐานข้อมูล */
export const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

/** ต่อหลังบ้านแล้วหรือยัง — หน้าจอใช้ตัวนี้ตัดสินว่าจะอ่านจากฐานข้อมูลหรือจากเครื่อง */
/*
 * อายุคุกกี้เซสชันสูงสุด (R4-02) — 12 ชั่วโมง
 *
 * @supabase/ssr ตั้งมาเองที่ 400 วัน (DEFAULT_COOKIE_OPTIONS ใน utils/constants.js)
 * ไฟล์คุกกี้ที่หลุดออกไปจึงใช้ต่อได้นานเป็นปี ทั้งที่กะทันหันเปลี่ยนรหัสผ่านไปแล้ว
 *
 * ค่านี้ยาวพอให้ทำงานทั้งวันโดยไม่ถูกเด้งออกกลางงาน
 * และสั้นพอที่เครื่องที่ยืมคนอื่นใช้หรือคุกกี้ที่ก๊อปออกไปจะหมดอายุในวันเดียว
 *
 * ย้ำว่าอันนี้เป็นแค่ชั้นเดียว ไม่ใช่เพดานอายุของเซสชันจริง
 * เพดานจริงต้องมาจากฝั่งเซิร์ฟเวอร์ คือ [auth.sessions] ใน supabase/config.toml
 *   timebox            เซสชันอายุเกินนี้ถูกบังคับออกแม้ยังใช้งานอยู่
 *   inactivity_timeout ไม่ขยับเกินนี้ถูกบังคับออก
 * สองค่านั้น GoTrue เป็นคนบังคับ ปฏิเสธการต่ออายุ token ตรง ๆ จึงตรวจสอบได้จริง
 * ลดอายุคุกกี้อย่างเดียวไม่พอ เพราะคนที่ก๊อป refresh token ไปไม่ได้ใช้คุกกี้ของเบราว์เซอร์
 */
export const SESSION_COOKIE_MAX_AGE = 12 * 60 * 60;

/*
 * ธงของคุกกี้เซสชัน — บนของจริงต้องมี Secure ให้เบราว์เซอร์ไม่ส่งไปกับคำขอ http
 * ตอนพัฒนาเปิดด้วย http://localhost ถ้าใส่ Secure เบราว์เซอร์จะทิ้งคุกกี้ ล็อกอินไม่ติด
 *
 * httpOnly ใส่ไม่ได้ — ตัวต่อฝั่งเบราว์เซอร์ของ @supabase/ssr ต้องอ่านคุกกี้นี้เองเพื่อ
 * ต่ออายุ token ถ้าปิดทาง JavaScript ทั้งหน้าจอจะเข้าระบบไม่ได้เลย (ดีไซน์ของไลบรารี)
 * ชั้นกันแทนจึงเป็น CSP ที่กัน XSS ไว้ตั้งแต่ต้นทาง กับด่าน CSRF ใน lib/csrf.ts
 */
export function cookieOptions<T extends object>(
  options: T,
): T & { secure?: boolean; maxAge?: number; expires?: undefined } {
  const kept = { ...options } as T & { maxAge?: number; expires?: unknown };
  /*
   * ตัดอายุให้ไม่เกินเพดาน — ยอมให้สั้นกว่าได้ (ตอนลบคุกกี้ไลบรารีส่ง maxAge: 0 มา)
   * และต้องทิ้ง expires ไปด้วย ไม่งั้นค่าที่ยาวกว่าใน expires จะชนะ maxAge ในบางเบราว์เซอร์
   */
  if (typeof kept.maxAge !== "number" || kept.maxAge > SESSION_COOKIE_MAX_AGE) {
    kept.maxAge = SESSION_COOKIE_MAX_AGE;
  }
  delete kept.expires;
  const out = kept as T & { secure?: boolean; maxAge?: number; expires?: undefined };
  return process.env.NODE_ENV === "production" ? { ...out, secure: true } : out;
}

export const hasBackend = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
