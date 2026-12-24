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

/** ค่าที่อยู่ในทะเบียนตอนนี้ — หน้าโปรไฟล์เอาไปเติมฟอร์มตอนเปิด */
export type MyProfileRow = {
  name: string;
  firstEn: string;
  lastEn: string;
  nick: string;
  sex: string;
  phone: string;
  email: string;
  birth: string;
  address: string;
  sos: { name: string; rel: string; phone: string };
  /** ช่องแบบฟอร์มที่เหลือ เก็บเป็นก้อนเดียว (employees.personal · รอบที่ 230) */
  personal: Record<string, unknown>;
};

/** อ่านข้อมูลของตัวเองจากทะเบียน — หน้าโปรไฟล์ต้องโชว์ของจริง ไม่ใช่ค่าที่ค้างในเครื่อง */
export async function fetchMyProfile(): Promise<MyProfileRow | null> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return null;
  await loadPeople();
  const me = myId();
  if (!me) return null;
  const { data, error } = await sb
    .from("employees")
    .select("first_name, last_name, first_en, last_en, nick, sex, phone, email, birth, address, sos")
    .eq("id", me)
    .maybeSingle();
  if (error || !data) return null;
  /* ช่องแบบฟอร์ม (personal) ไม่ได้อยู่ในสิทธิ์อ่านของตาราง เพราะกติกาแถวยอมให้หัวหน้า
     เห็นแถวลูกน้องด้วย อ่านผ่าน my_personal() ซึ่งคืนของเจ้าตัวคนเดียว (รอบที่ 256) */
  const mine = await sb.rpc("my_personal");
  const r = data as Record<string, unknown>;
  const sos = (r.sos ?? {}) as { name?: string; rel?: string; phone?: string };
  return {
    name: `${String(r.first_name ?? "")} ${String(r.last_name ?? "")}`.trim(),
    firstEn: String(r.first_en ?? ""),
    lastEn: String(r.last_en ?? ""),
    nick: String(r.nick ?? ""),
    sex: String(r.sex ?? ""),
    phone: String(r.phone ?? ""),
    email: String(r.email ?? ""),
    birth: r.birth ? String(r.birth).slice(0, 10) : "",
    address: String(r.address ?? ""),
    sos: { name: sos.name ?? "", rel: sos.rel ?? "", phone: sos.phone ?? "" },
    personal: (mine.error ? {} : ((mine.data ?? {}) as Record<string, unknown>)),
  };
}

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
  firstEn?: string;
  lastEn?: string;
  sex?: string;
  /** ช่องแบบฟอร์มที่เหลือ — ส่งเฉพาะคีย์ที่แก้ คีย์อื่นในทะเบียนไม่หาย */
  personal?: Record<string, unknown>;
};

export type MyProfileResult = { ok: true } | { ok: false; reason: string };

/** ข้อความอธิบายเหตุที่บันทึกไม่ได้ */
export const MY_PROFILE_REASON: Record<string, string> = {
  no_backend: "ยังไม่ได้ต่อฐานข้อมูล",
  no_account: "บัญชีนี้ยังไม่ผูกกับทะเบียนพนักงาน — แจ้งฝ่ายบุคคล",
  need_name: "กรอกชื่อ–สกุลก่อน",
  bad_phone: "เบอร์โทรต้องมีอย่างน้อย 9 ตัวเลข",
  too_big: "ข้อมูลยาวเกินไป ลองลดรายละเอียดลง",
  bad_birth: "วัน/เดือน/ปีเกิดไม่ถูกต้อง",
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

  /*
   * ส่งทุกช่องที่หน้านี้ดูแลเสมอ แม้เป็นค่าว่าง — ฐานข้อมูลดูที่ "คีย์ถูกส่งมาไหม"
   * ค่าว่างจึงหมายถึงสั่งลบ (รอบที่ 342 · save_my_profile)
   *
   * ของเดิมส่งเฉพาะช่องที่ไม่ว่าง ช่องที่พนักงานลบจนหมดจึงไม่เคยถูกส่ง
   * ฐานข้อมูลคืนค่าเดิมให้ ทั้งที่หน้าจอขึ้นว่าบันทึกแล้ว (รายงานปัญหา ACT-P02)
   */
  const { data, error } = await sb.rpc("save_my_profile", {
    p: {
      first_name: first,
      last_name: last,
      phone: input.phone,
      nick: input.nick ?? "",
      /* หน้าโปรไฟล์ไม่ได้ให้แก้อีเมล (แสดงอย่างเดียว) — ส่ง key email เฉพาะเมื่อมีค่ามาจริง
         เดิมส่ง "" เสมอ ทำให้ RPC (case when p ? 'email') เซ็ตอีเมลในทะเบียนเป็น NULL ทุกครั้งที่บันทึก (ACT-P19) */
      ...(input.email !== undefined ? { email: input.email } : {}),
      birth: input.birth ?? "",
      address: input.address ?? "",
      first_en: input.firstEn ?? "",
      last_en: input.lastEn ?? "",
      sex: input.sex ?? "",
      ...(input.personal ? { personal: input.personal } : {}),
      sos: {
        name: input.emergencyName ?? "",
        rel: input.emergencyRel ?? "",
        phone: input.emergencyPhone ?? "",
      },
    },
  });
  if (error) return { ok: false, reason: error.message };
  const out = (data ?? {}) as { ok?: boolean; reason?: string };
  return out.ok ? { ok: true } : { ok: false, reason: out.reason ?? "unknown" };
}
