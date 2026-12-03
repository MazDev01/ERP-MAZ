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
 * ธงของคุกกี้เซสชัน — บนของจริงต้องมี Secure ให้เบราว์เซอร์ไม่ส่งไปกับคำขอ http
 * ตอนพัฒนาเปิดด้วย http://localhost ถ้าใส่ Secure เบราว์เซอร์จะทิ้งคุกกี้ ล็อกอินไม่ติด
 */
export function cookieOptions<T extends object>(options: T): T & { secure?: boolean } {
  return process.env.NODE_ENV === "production" ? { ...options, secure: true } : options;
}

export const hasBackend = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
