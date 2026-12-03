import type { Metadata } from "next";
import { ClientReviewPage } from "@/components/client-review-page";

/*
 * หน้าลูกค้าตรวจงานจากลิงก์ที่ PM ส่ง — ไม่ต้องล็อกอิน และไม่มีเมนูของระบบ (app-shell ข้าม /review/ ทั้งหมด)
 * Next รุ่นนี้ส่ง params มาเป็น Promise ต้อง await ก่อนใช้
 * token ถูกตรวจที่ฐานข้อมูล ไม่ใช่ที่หน้าจอ — ฟังก์ชัน review_open(token, pass) เป็นคนบอกว่า
 * มีรอบนี้จริงไหม ต้องใส่รหัสผ่านไหม และหมดอายุหรือยัง (ตาราง review_rounds เปิดอ่านตรง ๆ ไม่ได้)
 */
export const metadata: Metadata = {
  title: "ตรวจงาน — MAZ",
  robots: { index: false, follow: false },
};

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <ClientReviewPage token={decodeURIComponent(token)} />;
}
