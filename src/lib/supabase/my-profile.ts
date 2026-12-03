"use client";

import { signedIn, supabase } from "./client";
import { loadPeople, myId } from "./people";

/*
 * พนักงานแก้ข้อมูลส่วนตัวของตัวเอง (เจ้าของสั่ง 3 ธ.ค. 2569)
 *
 * ตาราง employees ยังแก้ได้เฉพาะฝ่ายบุคคล เพราะมีตำแหน่ง สถานะ และวันเริ่มงาน
 * ทางนี้จึงเรียกฟังก์ชัน save_my_profile ซึ่งแตะเฉพาะช่องข้อมูลติดต่อของเจ้าตัว
 * และลงประวัติไว้ให้ฝ่ายบุคคลสืบย้อนทุกครั้ง (รอบที่ 229)
 */

export type MyProfileInput = {
  /** ชื่อ–สกุล ภาษาไทยเต็ม — ฝั่งฐานข้อมูลเก็บแยกชื่อกับสกุล */
  name: string;
  phone: string;
  birth?: string;
  email?: string;
  address?: string;
  nick?: string;
  emergencyPhone?: string;
  emergencyName?: string;
  emergencyRel?: string;
};

export type MyProfileResult = { ok: true } | { ok: false; reason: string };

/** ข้อความอธิบายเหตุที่บันทึกไม่ได้ */
export const MY_PROFILE_REASON: Record<string, string> = {
  no_backend: "ยังไม่ได้ต่อฐานข้อมูล",
  no_account: "บัญชีนี้ยังไม่ผูกกับทะเบียนพนักงาน — แจ้งฝ่ายบุคคล",
  need_name: "กรอกชื่อ–สกุลก่อน",
  bad_phone: "เบอร์โทรต้องมีอย่างน้อย 9 ตัวเลข",
};

export async function saveMyProfile(input: MyProfileInput): Promise<MyProfileResult> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { ok: false, reason: "no_backend" };
  await loadPeople();
  if (!myId()) return { ok: false, reason: "no_account" };

  /* ชื่อ–สกุลมาเป็นข้อความเดียว — ตัดที่ช่องว่างแรก ที่เหลือเป็นนามสกุล */
  const full = input.name.trim().replace(/\s+/g, " ");
  const cut = full.indexOf(" ");
  const first = cut < 0 ? full : full.slice(0, cut);
  const last = cut < 0 ? "" : full.slice(cut + 1);

  const { data, error } = await sb.rpc("save_my_profile", {
    p: {
      first_name: first,
      last_name: last,
      phone: input.phone,
      ...(input.nick ? { nick: input.nick } : {}),
      ...(input.email ? { email: input.email } : {}),
      ...(input.birth ? { birth: input.birth } : {}),
      ...(input.address ? { address: input.address } : {}),
      ...(input.emergencyPhone || input.emergencyName || input.emergencyRel
        ? {
            sos: {
              name: input.emergencyName ?? "",
              rel: input.emergencyRel ?? "",
              phone: input.emergencyPhone ?? "",
            },
          }
        : {}),
    },
  });
  if (error) return { ok: false, reason: error.message };
  const out = (data ?? {}) as { ok?: boolean; reason?: string };
  return out.ok ? { ok: true } : { ok: false, reason: out.reason ?? "unknown" };
}
