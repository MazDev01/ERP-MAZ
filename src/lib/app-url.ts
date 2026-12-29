/*
 * โดเมนหลักของเว็บ — ใช้ต่อหน้าลิงก์ในข้อความแจ้งเตือน (LINE / push)
 * เดิมเขียนโดเมนตายตัว ทำให้ย้ายบัญชี/โดเมน Vercel แล้วลิงก์ยังชี้ของเก่า
 *
 * ลำดับการอ่าน:
 *   1) APP_URL ที่ตั้งเองใน Vercel (ใช้เมื่อผูกโดเมนของตัวเอง เช่น https://app.mazmaker.com)
 *   2) โดเมน production ที่ Vercel ออกให้อัตโนมัติ (VERCEL_PROJECT_PRODUCTION_URL)
 *      → ย้ายบัญชี Vercel แล้วลิงก์ตามไปเองโดยไม่ต้องตั้งค่าอะไร
 *   3) ของเดิมเป็น fallback สุดท้าย (เครื่อง dev / กรณีไม่มีตัวแปรทั้งสอง)
 * ตัด / ท้ายออกเสมอ แล้วค่อยต่อ path (ขึ้นต้นด้วย /) ที่จุดเรียกใช้
 */
export const APP_URL = (
  process.env.APP_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : "") ||
  "https://erp-maz.vercel.app"
).replace(/\/+$/, "");
