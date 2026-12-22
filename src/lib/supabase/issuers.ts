"use client";

import { signedIn, supabase } from "./client";

/*
 * นับใบเสนอราคาต่อผู้ออกเอกสาร (รายงานปัญหา ADM-P02)
 *
 * หน้าตั้งค่า "ข้อมูลบริษัท" อยู่ฝ่ายบุคคล แต่ตาราง quotations อ่านได้เฉพาะสายงานขาย
 * ฝ่ายบุคคลจึงนับเองไม่ได้ ต้องเรียกผ่านฟังก์ชันที่นับอย่างเดียว ไม่เปิดเนื้อใบ
 * ใช้กันการลบผู้ออกเอกสารที่มีใบแล้ว
 */

/** จำนวนใบต่อรหัสผู้ออกเอกสาร — ต่อฐานข้อมูลไม่ได้หรือไม่มีสิทธิ์ คืนค่าว่าง */
export async function fetchIssuerQuoteCounts(): Promise<Record<string, number>> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return {};
  const got = await sb.rpc("issuer_quote_counts");
  if (got.error) return {};
  const out: Record<string, number> = {};
  for (const r of (got.data ?? []) as { issuer: string | null; n: number }[]) {
    if (r.issuer) out[r.issuer] = Number(r.n) || 0;
  }
  return out;
}
