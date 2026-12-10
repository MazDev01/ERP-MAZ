"use client";

import { signedIn, supabase } from "./client";
import type { SyncResult } from "./catalog";

/*
 * ช่วงเพดานเงินเดือนประกันสังคม — ตาราง public.ss_wage_bands เป็นแหล่งเดียว (รอบที่ 300)
 *
 * ของเดิมมีสองที่: หน้าเว็บคิดจาก rates.ssCeiling ในก้อนตั้งค่า แต่สลิปคิดจากตารางนี้
 * (payroll_lines → ss_amount_on) แก้ค่าในหน้าตั้งค่าแล้วยอดบนจอเปลี่ยน แต่ยอดที่หักไม่เปลี่ยน
 *
 * ตอนนี้ตารางเป็นตัวจริงทางเดียว
 *   อ่าน  — ตอน hydrate ค่าตั้งค่าดึงตารางนี้มาทับ rates ssCeiling เสมอ ก้อนตั้งค่าจึงดริฟต์ไม่ได้
 *   เขียน — หน้า /admin/rates เรียก ss_bands_set() ซึ่งตรวจช่วงทับกันและรูโหว่ให้ด้วย
 *
 * ปี พ.ศ. บนจอ ↔ วันที่ในตาราง
 *   from_date 1900-01-01 = ช่วงประวัติก่อนกฎใหม่ · to_date 9999-12-31 = "เป็นต้นไป"
 */

export type SsBandIn = { from: number; to: number; ceiling: number; max: number; floor: number };

const NO_DB: SyncResult = { ok: false, reason: "ยังไม่ได้ต่อฐานข้อมูล" };
const OPEN_END = 9999;
const EARLY = 1900 + 543;

async function db() {
  const sb = supabase();
  return sb && (await signedIn()) ? sb : null;
}

const beOf = (iso: string) => Number(iso.slice(0, 4)) + 543;
const fromDateOf = (be: number) => (be <= EARLY ? "1900-01-01" : `${be - 543}-01-01`);
const toDateOf = (be: number) => (be >= OPEN_END ? "9999-12-31" : `${be - 543}-12-31`);

/**
 * ช่วงเพดานที่ใช้จริงในฐานข้อมูล · ssRate เป็นเปอร์เซ็นต์ (5 = 5%) ใช้คิดเงินสมทบสูงสุดให้แสดงบนจอ
 * อ่านไม่ได้คืน null — ผู้เรียกใช้ค่าที่มีอยู่ต่อ ไม่ใช่ล้างเป็นชุดว่าง
 */
export async function fetchSsBands(ssRate = 5): Promise<SsBandIn[] | null> {
  const sb = await db();
  if (!sb) return null;
  const { data, error } = await sb
    .from("ss_wage_bands")
    .select("from_date, to_date, wage_floor, wage_ceiling")
    .order("from_date");
  if (error || !data || data.length === 0) return null;
  return (data as { from_date: string; to_date: string; wage_floor: number; wage_ceiling: number }[]).map((r) => ({
    from: beOf(r.from_date),
    to: r.to_date.slice(0, 4) >= "9999" ? OPEN_END : beOf(r.to_date),
    ceiling: Number(r.wage_ceiling),
    floor: Number(r.wage_floor),
    max: Math.round(Number(r.wage_ceiling) * ssRate) / 100,
  }));
}

/** เขียนทั้งชุดลงตาราง — ฝ่ายบุคคลเท่านั้น ฐานข้อมูลตรวจช่วงทับกันและรูโหว่เอง */
export async function syncSsBands(list: SsBandIn[]): Promise<SyncResult> {
  const sb = await db();
  if (!sb) return NO_DB;
  const rows = [...list]
    .sort((a, b) => a.from - b.from)
    .map((c) => ({
      from_date: fromDateOf(c.from),
      to_date: toDateOf(c.to),
      wage_floor: c.floor,
      wage_ceiling: c.ceiling,
      note: `${c.from}–${c.to >= OPEN_END ? "เป็นต้นไป" : c.to} — เพดาน ${c.ceiling}`,
    }));
  const { data, error } = await sb.rpc("ss_bands_set", { p_rows: rows });
  if (error) return { ok: false, reason: error.message };
  const out = data as { ok: boolean; reason?: string } | null;
  return out?.ok ? { ok: true } : { ok: false, reason: out?.reason ?? "ไม่ทราบสาเหตุ" };
}
