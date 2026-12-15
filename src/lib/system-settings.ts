/*
 * การตั้งค่าระบบ — ค่าที่ผู้ดูแลระบบปรับได้และมีผลกับทุกบทบาท (หน้า /admin/*)
 *
 *   schedule  เวลาทำงาน          holidays  วันหยุดบริษัท      leave  สิทธิ์วันลา
 *   company   ข้อมูลบริษัท        rates     อัตราและภาษี        docs   ตัวนำหน้าเลขที่เอกสาร
 *
 * โมดูลอื่นอ่านผ่าน settings() เสมอ ห้ามคัดลอกค่าไปเก็บเป็นค่าคงที่ของตัวเอง
 * ไฟล์นี้ต้องไม่ import โมดูลที่อ่านการตั้งค่า (work-schedule, holidays, crm-data ฯลฯ) ไม่งั้นจะวนกัน
 *
 * ── ทำไมมี "live" ──
 * หน้าต่าง ๆ เรนเดอร์บนเซิร์ฟเวอร์ด้วยค่าตั้งต้น ถ้าเบราว์เซอร์ใช้ค่าที่ผู้ดูแลแก้ไว้ตั้งแต่ตอน hydrate
 * ข้อความจะไม่ตรงกับฝั่งเซิร์ฟเวอร์ (เช่น "เริ่มงาน 09:00" กับ "08:30")
 * จึงคืนค่าตั้งต้นไว้ก่อน จนเปลือกแอปเรียก goLive() หลัง hydrate แล้วค่อยวาดหน้าใหม่ด้วยค่าจริง (ดู app-shell.tsx)
 *
 * ต่อฐานข้อมูลแล้ว — ค่าอยู่ในตาราง system_settings (ดู supabase/settings.ts)
 * ในเครื่องเหลือไว้เป็นแคชกันจอว่างตอนเน็ตหลุด และเป็นค่าตั้งต้นของโหมดไม่มีหลังบ้าน
 */

import { useSyncExternalStore } from "react";
import { createPersistedStore } from "./persisted-store";
import { hasBackend } from "./supabase/env";
import { SETTINGS_REASON, fetchSettings, saveSettings } from "./supabase/settings";
import { fetchHolidays, syncHolidays, syncLeaveTypes, syncPosRoutes } from "./supabase/catalog";
import { fetchSsBands, syncSsBands } from "./supabase/ss-bands";
import { posRouteRowsOf } from "./approver-role";
import { todayIso } from "./format";

export type ScheduleSettings = {
  start: string;
  end: string;
  lateGraceMinutes: number;
  lunchStart: string;
  lunchEnd: string;
  otStart: string;
  forgotPunchOutAfterHours: number;
  /** เตือนงานที่ใกล้ถึงกำหนดล่วงหน้ากี่วัน (0 = เตือนเฉพาะที่เลยกำหนด) */
  taskSoonDays: number;
  /** ตอกบัตรสองใบของคนเดียวกันต้องห่างกันอย่างน้อยกี่นาที (0 = ไม่กัน) */
  punchGapMinutes: number;
  /** วันที่ตัดรอบเงินเดือน — รอบถัดไปเริ่มวันรุ่งขึ้น (25 = 26 เดือนก่อน ถึง 25 เดือนนี้) */
  payCutDay: number;
  /*
   * กะของบทบาทที่เข้า-ออกไม่ตรงกับเวลาบริษัท — คีย์เป็นชื่อบทบาท (maid, intern, ...)
   * เก็บเป็น string ธรรมดาเพราะไฟล์นี้ห้าม import role.ts (จะวนกับการอ่านการตั้งค่า)
   * บทบาทที่ไม่อยู่ในนี้ใช้ start/end ของบริษัท
   */
  shifts: Record<string, { start: string; end: string }>;
};

/** note = คำอธิบายสั้นใต้ชื่อ (ใช้กับประเภทที่ผู้ดูแลระบบเพิ่มเอง) */
/** off = ปิดใช้งาน ไม่ขึ้นให้เลือกตอนยื่นลาใหม่ แต่ใบลาเก่ายังอ่านชื่อได้ (ต้นแบบ HR-12) */
/*
 * โควตาวันลาของแต่ละประเภท (รอบที่ 126 · ฝ่ายบุคคลยืนยัน 25 พ.ย. 2569)
 *   perYear   เพิ่มให้ปีละกี่วันตามอายุงาน (พักร้อน +1/ปี) · 0 = ไม่เพิ่ม
 *   maxDays   เพดานรวมเมื่อนับอายุงานแล้ว (พักร้อนสูงสุด 10)
 *   fromProbat เริ่มมีสิทธิ์หลังผ่านทดลองงาน
 *   pool      ชื่อก้อนสิทธิ์ที่ใช้ร่วมกัน (ลากิจ + พักร้อน = ก้อนเดียว)
 */
export type LeaveQuota = {
  type: string;
  days: number;
  note?: string;
  off?: boolean;
  perYear?: number;
  maxDays?: number;
  fromProbat?: boolean;
  pool?: string;
};

export type CompanySettings = {
  name: string;
  taxId: string;
  address: string;
  phone: string;
  email: string;
  /** เบอร์ Call Center ใต้ที่อยู่บนหัวเอกสาร (ต้นแบบ quotation-view / invoice-view / receipt-view) */
  callCenter: string;
  bankName: string;
  bankAccountName: string;
  bankAccountNo: string;
  /**
   * เอกสารบริษัทที่แนบไว้ (หนังสือรับรอง ภ.พ.20 ฯลฯ)
   * ยังไม่มีที่เก็บไฟล์จริง — เก็บแค่ชื่อกับขนาดเหมือนกล่องแนบไฟล์หน้าอื่น (file-drop.tsx)
   */
  docs?: IssuerDoc[];
};

/*
 * เอกสารแนบใบเสนอราคาของผู้ออกเอกสาร (ต้นแบบ HR-18) — หนังสือรับรองบริษัท ภ.พ.20 ฯลฯ
 * title = ชื่อที่ลูกค้าเห็น · cat = ประเภทเอกสาร · expires = วันหมดอายุ (ว่าง = ไม่หมด)
 * attach = แนบไปกับใบเสนอราคาที่ออกหลังจากนี้โดยอัตโนมัติ · ยังไม่มีที่เก็บไฟล์จริง เก็บชื่อกับขนาดไว้ก่อน
 */
export type IssuerDoc = {
  id: string;
  name: string;
  size: number;
  title?: string;
  cat?: string;
  expires?: string;
  attach?: boolean;
  addedAt?: string;
};

/**
 * หักเงินมาสาย — ทุกนาที ไม่มีผ่อนผันและอนุโลม (ผู้ใช้กำหนด 18 ก.ย. 2569)
 *   off   ค่าเก่าจากก่อนมีกติกานี้ — อ่านเป็น wage (hr-data lateDeduction)
 *   wage  หักตามค่าจ้างของนาทีที่ไม่ได้ทำงาน (ค่าจ้างรายชั่วโมง ÷ 60 × นาที) — ตรงหลักไม่ทำงานไม่ได้ค่าจ้าง
 *   fixed หักอัตราคงที่บาทต่อนาที — ระวังขัดกฎหมายคุ้มครองแรงงานถ้าเกินค่าจ้างของเวลาที่ขาดไป
 */
export type LateMode = "off" | "wage" | "fixed";

export type RateSettings = {
  vat: number;
  wht: number;
  /*
   * ยอดจ่ายต่อครั้งที่ต่ำกว่านี้ ไม่ต้องหักภาษี ณ ที่จ่าย (รอบที่ 120)
   * ทั่วไป 1,000 บาท · ถ้าผู้จ่ายเป็นส่วนราชการ หักตั้งแต่ 500 บาท
   * เก็บเป็นค่าตั้งค่าเพราะกรมสรรพากรปรับเกณฑ์ได้ ห้ามเขียนเป็นค่าคงที่ในโค้ด
   */
  whtMinBase: number;
  whtMinBaseGov: number;
  /*
   * ความแม่นยำของพิกัดที่ยอมรับตอนลงเวลา (เมตร) — แย่กว่านี้ถือว่ายังไม่รู้ที่อยู่จริง
   * 0 = ไม่ตรวจ · เดิมไม่ตรวจเลย พิกัดคลาด 5 กม. ก็ลงเวลาได้ถ้าจุดอยู่ในรัศมี
   */
  gpsAccMaxM: number;
  /** ค่าคอมฝ่ายขาย (% ของเงินที่ลูกค้าชำระ · เจ้าของตัดสิน 3 ธ.ค. 2569) */
  commission: number;
  /** ค่าคอมผู้จัดการโครงการของโปรเจคนั้น */
  commissionPm: number;
  /** วันที่จ่ายค่าคอมของเดือนถัดไป (เจ้าของตัดสิน 3 ธ.ค. 2569 — วันที่ 5) */
  commissionPayDay: number;
  otAfterWork: number;
  otHoliday: number;
  /** โอทีวันหยุดราชการ/วันแรงงาน (วันที่อยู่ในรายการวันหยุด) */
  otPublic: number;
  /*
   * โอทีวันหยุดต้องยื่นล่วงหน้ากี่ "วันทำงาน" (เจ้าของแจ้ง 25 ก.ย. 2569)
   * เสาร์-อาทิตย์ต้องขอตั้งแต่วันศุกร์ = ล่วงหน้า 1 วันทำงาน
   * 0 = ไม่บังคับ ยื่นวันไหนก็ได้ · นับเฉพาะวันทำงาน ข้ามเสาร์-อาทิตย์และวันหยุดบริษัทให้เอง
   */
  otAheadDays: number;
  /*
   * เพดานชั่วโมงต่อใบโอทีหนึ่งใบ (รายงานปัญหา ME-P05)
   * ฐานข้อมูลอ่านค่านี้อยู่แล้ว (rates.otMaxHours ใน guard_ot_request) แต่หน้าตั้งค่าไม่มีช่อง
   * จึงเป็น 12 ตลอดโดยไม่มีใครเห็น และกล่องขอโอทีก็ไม่เตือนก่อนกดส่ง
   */
  otMaxHours: number;
  socialSecurity: number;
  lateMode: LateMode;
  /** บาทต่อนาที — ใช้เมื่อ lateMode = "fixed" */
  latePerMinute: number;
  /** นาทีที่อนุโลมต่อรอบเงินเดือน — สายรวมไม่เกินนี้ไม่หัก เกินหักเฉพาะส่วนที่เกิน */
  lateFreeMinutes: number;
  /** ระยะทดลองงาน (เดือน) — probation_months ใน ERD */
  probationMonths: number;
  /**
   * วันทำงานต่อเดือนที่ใช้หารเป็นค่าจ้างรายวันของพนักงานทดลองงาน
   * เอกสารฝ่ายบุคคล 30 ก.ย. 2569 ข้อ 1.2 — ค่าจ้างรายวัน = ฐานเงินเดือน ÷ 22 วัน
   */
  workDaysPerMonth: number;
  /** จ่ายคืนค่าน้ำมันกิโลเมตรละกี่บาท (Full Proposal · M5 การคำนวณเงินเดือน) */
  fuelPerKm: number;
  /** ค่าน้ำมันมอเตอร์ไซค์ บาท/กม. — เจ้าของกำหนด 11 ธ.ค. 2569 ว่า 2.5 (รถยนต์ใช้ fuelPerKm) */
  fuelPerKmBike: number;
  /*
   * เพดานกันพิมพ์ผิดในใบเบิก (พบตอนทดสอบ 8 ต.ค. 2569)
   * เดิมพิมพ์ 999999 กม. เป็นเงินห้าล้านก็ยื่นผ่าน ไม่มีอะไรทัก
   * 0 = ไม่จำกัด (ผู้ดูแลปิดเพดานเองได้)
   */
  /** ระยะทางต่อครั้งสูงสุดในใบเบิกค่าน้ำมัน (กม.) */
  fuelKmMax: number;
  /** จำนวนเงินต่อรายการสูงสุดของค่าเดินทางและค่าใช้จ่ายอื่น (บาท) */
  expenseItemMax: number;
  /** ลาพักร้อนที่เหลือยกไปปีถัดไปได้สูงสุดกี่วัน — 0 = ไม่ยกยอด หมดสิ้นปี (ตั้งที่ /admin/leave) */
  vacationCarryMax: number;
  /** วันเริ่มรอบปีการลา "MM-DD" — รอบขึ้นใหม่เองทุกปีในวันนี้ (ตั้งที่ /admin/leave) */
  leaveYearStart: string;
};

export type DocPrefixes = {
  lead: string;
  presales: string;
  quotationMaz: string;
  quotationB1: string;
  deal: string;
  /** เลขที่โปรเจค PJ-<พ.ศ.>-xxxx (ยกจากระบบต้นฉบับ) */
  project: string;
  jobOrder: string;
  invoice: string;
  receipt: string;
  /* เอกสารของพนักงาน — เดิมเขียนตัวอักษรตรง ๆ ในสโตร์ ย้ายมาตั้งได้ 29 ก.ย. 2569 */
  leave: string;
  ot: string;
  expense: string;
  /*
   * ไม่มี CN/DN/RF แล้ว — เจ้าของระบบสั่งพักใบลดหนี้ ใบเพิ่มหนี้ และการคืนเงิน (24 ก.ย. 2569)
   * เปิดใช้ใหม่เมื่อไรค่อยเติมสามช่องนี้กลับ แล้วให้ acc-store.ts อ่านจากตรงนี้แทนตัวอักษรตรง ๆ
   */
};

/**
 * ตัวเลือกในดรอปดาวน์ที่ผู้ดูแลระบบเพิ่ม/แก้/ลบได้ (/admin/options — ผู้ใช้สั่ง 18 ก.ย. 2569)
 * เป็นข้อความล้วน ไม่มีระบบไหนผูกกับค่าเหล่านี้ · ข้อมูลเก่าที่เคยเลือกไว้ยังเก็บข้อความเดิม
 * รายการสถานะที่ระบบใช้ตัดสินขั้นตอน (ดีล ใบเสนอราคา ฯลฯ) ไม่อยู่ในนี้ ตั้งใจไม่ให้แก้
 */
export type OptionKey =
  | "leadSource"
  | "leadChannel"
  | "leadClose"
  | "leadTakeover"
  | "quoteReject"
  | "collectChannel"
  | "adPlatform"
  | "eduLevel"
  /* ประเภทค่าใช้จ่ายในใบเบิก (Full Proposal · M5 ข้อมูลหลัก) */
  | "expenseKind"
  /* เพศในข้อมูลพนักงานและโปรไฟล์ — เพิ่มได้ ทุกหน้าที่ใช้ต้องอ่านจากรายการนี้ (เจ้าของสั่ง 28 ก.ย. 2569) */
  | "sex"
  /* เหตุผลแจ้งทำงานที่บ้านช่วงฉุกเฉิน (รอบที่ 127) */
  | "wfh";

/**
 * รายการที่มีรหัสผูกกับระบบ — ผู้ดูแลระบบเพิ่มรายการใหม่และแก้ชื่อได้ (/admin/options)
 * ไม่มีค่า = ใช้ชุดตั้งต้นในไฟล์ข้อมูลของแต่ละฝ่าย · รายการตั้งต้นลบไม่ได้ (catalog.ts เติมกลับให้เสมอ)
 */
export type Catalog = {
  services?: { key: string; label: string; off?: boolean }[];
  depts?: { v: string; label: string; off?: boolean }[];
  /**
   * off = ปิดใช้งาน ยังอยู่ในระบบให้ข้อมูลเก่าอ่านชื่อได้ แต่ไม่ขึ้นให้เลือกใหม่
   * roles = ตำแหน่งในระบบที่ตำแหน่งงานนี้ได้ (rolesOfPosition) — ไม่ตั้งไว้ = ใช้ค่าตั้งต้นของระบบ
   */
  positions?: { v: string; label: string; dept: string; off?: boolean; roles?: string[] }[];
  docs?: { v: string; label: string; req: boolean; off?: boolean }[];
  teamRoles?: { key: string; label: string; color: string; off?: boolean }[];
  /** ประเภทนัดหมายของ PM (Full Proposal · M5 ข้อมูลหลัก) */
  eventKinds?: { key: string; label: string; color: string; off?: boolean }[];
  whtTypes?: { key: string; label: string; rate: number; off?: boolean }[];
};

/**
 * ผู้ออกเอกสาร — บริษัทหรือบุคคลที่ออกใบเสนอราคาในนามได้ (ผู้ใช้สั่ง 18 ก.ย. 2569 ให้เพิ่มเองได้)
 * แต่ละรายมีหัวกระดาษ บัญชีรับเงิน การจด VAT และตัวนำหน้าเลขใบเสนอราคาของตัวเอง
 * code = รหัสสั้นที่ใบเสนอราคาเก็บไว้ (MAZ, B1, IND ...) ห้ามเปลี่ยนหลังมีเอกสารอ้างถึง
 */
export type Issuer = {
  code: string;
  /** ชื่อในดรอปดาวน์ "ออกในนาม" */
  label: string;
  name: string;
  taxId: string;
  address: string;
  phone: string;
  email: string;
  /** ว่าง = ไม่พิมพ์บรรทัด Call Center · เครื่องที่บันทึกก่อนมีช่องนี้เติมจากข้อมูลบริษัท (fill) */
  callCenter?: string;
  bankName: string;
  bankAccountName: string;
  bankAccountNo: string;
  vat: boolean;
  /** ตัวนำหน้าเลขใบเสนอราคา */
  prefix: string;
  docs?: IssuerDoc[];
};

/** ชื่อและตำแหน่งของผู้อนุมัติแต่ละสาย — ผู้ดูแลระบบแก้ได้ที่ /admin/roles (บทบาทที่ล็อกอินอนุมัติอยู่ใน role.ts) */
export type ApproverNames = Record<"pm" | "acc" | "hr" | "gm" | "exec", { name: string; title: string }>;

/*
 * สายอนุมัติรายตำแหน่ง (Full Proposal · M5 "ตำแหน่งและสายอนุมัติ")
 * คีย์คือรหัสตำแหน่ง (hr-data PosKey) · ค่าคือคีย์ผู้อนุมัติ (role.ts ApproverKey)
 * เก็บเป็น string เพราะ role.ts อ่านการตั้งค่าอยู่แล้ว ถ้า import ชนิดกลับมาจะวนกัน
 * ไม่ตั้งไว้ = ใช้สายอนุมัติตามบทบาทเหมือนเดิม
 */
/*
 * อัตราที่มีวันเริ่มใช้ (Full Proposal · M5 "ค่าใหม่มีวันที่เริ่มใช้ ค่าเดิมเก็บเป็นประวัติ")
 * เก็บเป็นชุดเต็มทีละวันที่ ไม่ได้เก็บเฉพาะช่องที่แก้ — อ่านย้อนหลังแล้วได้ทั้งชุดที่ใช้ ณ วันนั้น
 * at = วันแรกที่ใช้อัตราชุดนี้ (ISO) · ตั้งวันในอนาคตได้ ระบบสลับให้เองเมื่อถึงวัน
 */
export type RateChange = { at: string; rates: RateSettings; note: string };

/*
 * อัตราหัก ณ ที่จ่ายรายประเภท ที่มีวันเริ่มใช้ (Full Proposal · M5 "แก้อัตราพร้อมวันที่เริ่มใช้")
 * key = รหัสประเภทเงินได้ (catalog.whtTypes) · at = วันแรกที่ใช้อัตรานี้
 */
export type WhtChange = { key: string; at: string; rate: number };

/*
 * เพดานประกันสังคมตามช่วงปี พ.ศ. (Full Proposal · M5 "เพดานประกันสังคมบันทึกล่วงหน้าเป็นช่วงปี")
 * ceiling = ฐานเงินเดือนสูงสุดที่คิด · max = เงินสมทบสูงสุดต่อเดือน
 */
/* ฐานค่าจ้างขั้นต่ำที่ใช้คิดเงินสมทบ — ค่าที่ใช้จริงอ่านจากตาราง ss_wage_bands ในฐานข้อมูล
   ค่านี้มีไว้เติมให้เครื่องที่บันทึกตั้งค่าไว้ก่อนรอบที่ 291 เท่านั้น */
export const SS_FLOOR_DEFAULT = 1650;

export type SsCeiling = { from: number; to: number; ceiling: number; max: number; floor: number };

export type PosRoute = Record<string, { leave?: string; ot?: string; expense?: string }>;

/*
 * เมนูที่ปิดไว้ของแต่ละบทบาท (ย้ายเข้าตั้งค่าระบบ รอบที่ 156)
 * คีย์ = ชื่อบทบาท · ค่า = รายการ href ที่ปิด · ไม่มีคีย์คือเปิดทุกเมนู
 *
 * ของเดิมเก็บใน localStorage ของเครื่องที่ฝ่ายบุคคลกดปิด คนอื่นจึงยังเห็นเมนูนั้นอยู่
 * เป็นค่าของระบบ ไม่ใช่ค่าของเครื่อง จึงต้องอยู่ในก้อนเดียวกับตั้งค่าอื่น
 */
export type MenuAccess = Partial<Record<string, string[]>>;

/*
 * เวลาทำงานและจุดลงเวลาที่มีวันเริ่มใช้ (ต้นแบบ HR-15 "ประวัติการตั้งค่า")
 * at = วันแรกที่ใช้ชุดนี้ · ตั้งล่วงหน้าได้ ระบบสลับให้เองเมื่อถึงวัน เหมือนอัตราใน rateHistory
 * เก็บทั้งเวลาและพิกัดไว้ด้วยกัน เพราะต้นแบบให้บันทึกพร้อมกันครั้งเดียว
 */
export type AttTimes = { start: string; end: string; lunchStart: string; lunchEnd: string };
export type AttPlace = { lat: number; lng: number; radius: number };
export type AttChange = { at: string; times: AttTimes; place: AttPlace; note: string };

export type SystemSettings = {
  schedule: ScheduleSettings;
  holidays: Record<string, string>;
  leave: LeaveQuota[];
  company: CompanySettings;
  rates: RateSettings;
  docs: DocPrefixes;
  options: Record<OptionKey, string[]>;
  /* ตัวเลือกที่ปิดใช้งาน — ยังอยู่ในรายการให้ข้อมูลเก่าอ่านได้ แต่ไม่ขึ้นให้เลือกใหม่ (ต้นแบบ HR-10) */
  optionsOff: Partial<Record<OptionKey, string[]>>;
  catalog: Catalog;
  issuers: Issuer[];
  approvers: ApproverNames;
  posRoute: PosRoute;
  rateHistory: RateChange[];
  attHistory: AttChange[];
  ssCeiling: SsCeiling[];
  whtHistory: WhtChange[];
  /** เมนูที่ผู้ดูแล/ฝ่ายบุคคลปิดไว้รายบทบาท — ว่างคือเปิดทุกเมนู (รอบที่ 156) */
  menuAccess: MenuAccess;
};

export const DEFAULT_SETTINGS: SystemSettings = {
  schedule: {
    start: "09:00",
    end: "18:00",
    lateGraceMinutes: 0,
    lunchStart: "12:00",
    lunchEnd: "13:00",
    /* 18:00–19:00 เป็นช่วงพักกินข้าว ไม่นับเป็นโอที */
    otStart: "19:00",
    forgotPunchOutAfterHours: 3,
    /* เตือนงานที่ยังไม่เสร็จล่วงหน้ากี่วัน — เจ้าของกำหนด 2 วัน (3 ธ.ค. 2569) */
    taskSoonDays: 2,
    /* กันกดเข้า-ออกรัว ๆ (เจ้าของสั่ง 3 ธ.ค. 2569) — ใบใหม่ต้องห่างใบก่อนหน้าอย่างน้อยเท่านี้ */
    punchGapMinutes: 5,
    payCutDay: 25,
    /* แม่บ้านเข้างานเช้ากว่าคนอื่นหนึ่งชั่วโมง (ผู้ใช้สั่ง 7 ต.ค. 2569) */
    shifts: { maid: { start: "08:00", end: "17:00" } },
  },
  /* วันหยุดราชการ ปี 2569 — วันตามจันทรคติและวันชดเชยต้องเทียบประกาศ ครม. ทุกปี */
  holidays: {
    "2026-01-01": "วันขึ้นปีใหม่",
    "2026-03-03": "วันมาฆบูชา",
    "2026-04-06": "วันจักรี",
    "2026-04-13": "วันสงกรานต์",
    "2026-04-14": "วันสงกรานต์",
    "2026-04-15": "วันสงกรานต์",
    "2026-05-01": "วันแรงงานแห่งชาติ",
    "2026-05-04": "วันฉัตรมงคล",
    "2026-05-31": "วันวิสาขบูชา",
    "2026-06-03": "วันเฉลิมพระชนมพรรษา สมเด็จพระนางเจ้าฯ พระบรมราชินี",
    "2026-07-28": "วันเฉลิมพระชนมพรรษา พระบาทสมเด็จพระเจ้าอยู่หัว",
    "2026-07-29": "วันอาสาฬหบูชา",
    "2026-07-30": "วันเข้าพรรษา",
    "2026-08-12": "วันแม่แห่งชาติ",
    "2026-10-13": "วันนวมินทรมหาราช",
    "2026-10-23": "วันปิยมหาราช",
    "2026-12-05": "วันพ่อแห่งชาติ · วันชาติ",
    "2026-12-10": "วันรัฐธรรมนูญ",
    "2026-12-31": "วันสิ้นปี",
  },
  /* สิทธิ์วันลาของรอบปีปัจจุบัน — ประเภทตั้งต้นตาม LEAVE_TYPES ใน leave-data.ts · ผู้ดูแลเพิ่มประเภทต่อท้ายได้
     สามประเภทหลักตาม ERD (leave_quota, HR-BR-13): ลากิจ 3 · ลาพักร้อน 6 · ลาป่วย 30 วันต่อปี ไม่สะสมข้ามปี */
  leave: [
    /* พักร้อน 6 วันหลังผ่านทดลองงาน แล้วเพิ่มปีละ 1 วัน สูงสุด 10 · ใช้ก้อนเดียวกับลากิจ */
    { type: "ลาพักร้อน", days: 6, perYear: 1, maxDays: 10, fromProbat: true, pool: "personal" },
    { type: "ลาป่วย", days: 30 },
    { type: "ลากิจ", days: 3, pool: "personal" },
    /* ลาคลอด 45 วัน = ช่วงที่บริษัทจ่ายค่าจ้าง ที่เหลือประกันสังคมจ่าย (เจ้าของตัดสิน 6 ต.ค. 2569)
       วันที่เกินจากนี้ระบบถือเป็นลาไม่รับค่าจ้างของบริษัทและหักจากเงินเดือน */
    { type: "ลาคลอด", days: 45 },
    { type: "ลาไม่รับค่าจ้าง", days: 15 },
  ],
  company: {
    name: "บริษัท ไอเมซเมกเกอร์ จำกัด (สำนักงานใหญ่)",
    taxId: "0505559001339",
    address: "อาคาร IMZ Group บ้านสวนกลางเวียง 59/56 หมู่ 4\nตำบลหนองหอย อำเภอเมือง จังหวัดเชียงใหม่ 50000",
    phone: "061-796-5177 , 052-005562",
    email: "info@mazmaker.com",
    callCenter: "083-864-4968",
    bankName: "ธนาคารกสิกรไทย",
    bankAccountName: "บจก. ไอเมซเมกเกอร์",
    bankAccountNo: "008-3-86894-5",
  },
  rates: {
    vat: 7,
    wht: 3,
    whtMinBase: 1000,
    whtMinBaseGov: 500,
    gpsAccMaxM: 100,
    commission: 5,
    commissionPm: 2.5,
    commissionPayDay: 5,
    otAfterWork: 1.5,
    otHoliday: 2,
    otPublic: 3,
    otAheadDays: 1,
    otMaxHours: 12,
    socialSecurity: 5,
    /* ปิดไว้ก่อน — เปิดแล้วเงินเดือนของทุกรอบที่เปิดดูจะถูกหัก รวมรอบที่เผยแพร่สลิปไปแล้ว */
    lateMode: "wage",
    latePerMinute: 5,
    lateFreeMinutes: 0,
    probationMonths: 3,
    workDaysPerMonth: 22,
    fuelPerKm: 5,
    fuelPerKmBike: 2.5,
    fuelKmMax: 500,
    expenseItemMax: 50000,
    /* ตั้งต้นไม่ยกยอด ตาม ERD (HR-BR-13 ไม่สะสมข้ามปี) — ผู้ดูแลเปิดได้ที่หน้าประเภทการลา */
    vacationCarryMax: 0,
    leaveYearStart: "01-01",
  },
  docs: {
    lead: "LEAD",
    presales: "PS",
    quotationMaz: "MAZ",
    quotationB1: "B1",
    deal: "DL",
    project: "PJ",
    jobOrder: "JO",
    invoice: "INV",
    receipt: "RCP",
    leave: "LV",
    ot: "OT",
    expense: "EX",
  },
  options: {
    leadSource: ["เว็บไซต์", "เฟซบุ๊ก", "แนะนำต่อ", "ออกบูธ", "โทรเข้า", "ลูกค้าเก่า", "อื่นๆ"],
    leadChannel: ["โทรศัพท์", "นัดพบ", "อีเมล", "ไลน์", "เมสเซนเจอร์"],
    leadClose: ["งบไม่ถึง", "เลือกผู้ให้บริการรายอื่น", "ชะลอโครงการ", "ติดต่อไม่ได้", "ไม่ตรงกับบริการที่เรามี", "อื่นๆ"],
    leadTakeover: ["ผู้ดูแลเดิมลาออก", "ผู้ดูแลเดิมย้ายทีม", "ผู้ดูแลเดิมลายาว", "หัวหน้าสั่งให้สลับผู้ดูแล"],
    quoteReject: ["งบไม่ถึง", "เลือกผู้ให้บริการรายอื่น", "ชะลอโครงการ", "ขอบเขตงานไม่ตรง", "ติดต่อไม่ได้", "อื่นๆ"],
    collectChannel: ["โทรศัพท์", "อีเมล", "ไลน์", "เข้าพบ"],
    adPlatform: ["Google", "Facebook", "Instagram", "TikTok", "YouTube", "Line"],
    eduLevel: ["มัธยมศึกษาตอนปลาย / ปวช.", "ปวส. / อนุปริญญา", "ปริญญาตรี", "ปริญญาโท"],
    expenseKind: ["ค่าเดินทาง", "ค่ารับรองลูกค้า", "ค่าอุปกรณ์และวัสดุ", "ค่าที่พัก", "อื่นๆ"],
    sex: ["ชาย", "หญิง", "ไม่ระบุ"],
    /* เหตุฉุกเฉินที่ให้ทำงานที่บ้านได้โดยไม่ต้องอนุมัติ (รอบที่ 127) */
    wfh: ["ไฟดับ", "อินเทอร์เน็ตล่ม", "น้ำท่วม", "เหตุสุดวิสัยอื่น ๆ"],
  },
  optionsOff: {},
  catalog: {},
  issuers: [],
  posRoute: {},
  rateHistory: [],
  attHistory: [],
  ssCeiling: [
    { from: 2569, to: 2571, ceiling: 17500, max: 875, floor: 1650 },
    { from: 2572, to: 2574, ceiling: 20000, max: 1000, floor: 1650 },
    { from: 2575, to: 9999, ceiling: 23000, max: 1150, floor: 1650 },
  ],
  whtHistory: [],
  /* ไม่ปิดเมนูไหนไว้ตั้งแต่ต้น (รอบที่ 156) */
  menuAccess: {},
  approvers: {
    pm: { name: "ชนิกานต์ วัฒนกุล", title: "ผู้จัดการโครงการ" },
    acc: { name: "อรอนงค์ พรหมมา", title: "บัญชีและบุคคล" },
    hr: { name: "อรอนงค์ พรหมมา", title: "ฝ่ายบุคคล" },
    gm: { name: "ประเสริฐ มั่นคงดี", title: "GM" },
    exec: { name: "CEO", title: "ผู้บริหาร" },
  },
};

/* ผู้ออกเอกสารตั้งต้น — MAZ ใช้ข้อมูลบริษัทเดิม (company) · IND ใช้เลขชุดเดียวกับ MAZ เหมือนระบบเดิม */
DEFAULT_SETTINGS.issuers = defaultIssuers(DEFAULT_SETTINGS.company, DEFAULT_SETTINGS.docs);

function defaultIssuers(c: CompanySettings, d: DocPrefixes): Issuer[] {
  const { docs: files, ...company } = c;
  return [
    { code: "MAZ", label: "บริษัท ไอเมซเมกเกอร์ จำกัด (MAZ)", ...company, vat: true, prefix: d.quotationMaz, ...(files ? { docs: files } : {}) },
    {
      code: "B1",
      label: "บริษัทในเครือ 1 (B1)",
      name: "บริษัทในเครือ 1",
      taxId: "",
      address: c.address,
      phone: c.phone,
      email: c.email,
      callCenter: c.callCenter,
      bankName: c.bankName,
      bankAccountName: c.bankAccountName,
      bankAccountNo: c.bankAccountNo,
      vat: true,
      prefix: d.quotationB1,
    },
    {
      code: "IND",
      label: "บุคคลธรรมดา (IND)",
      name: "บุคคลธรรมดา",
      taxId: "",
      address: "",
      phone: c.phone,
      email: c.email,
      callCenter: c.callCenter,
      bankName: c.bankName,
      bankAccountName: c.bankAccountName,
      bankAccountNo: c.bankAccountNo,
      vat: false,
      prefix: d.quotationMaz,
    },
  ];
}

function isSettings(v: unknown): v is SystemSettings {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return (["schedule", "holidays", "leave", "company", "rates", "docs"] as const).every(
    (k) => typeof s[k] === "object" && s[k] !== null,
  );
}

/** เติมช่องที่เพิ่มเข้ามาทีหลังจากค่าตั้งต้น โดยไม่ทับค่าที่ผู้ดูแลตั้งไว้ */
function fill(v: SystemSettings): SystemSettings {
  return {
    schedule: { ...DEFAULT_SETTINGS.schedule, ...v.schedule },
    holidays: v.holidays,
    leave: Array.isArray(v.leave) ? v.leave : DEFAULT_SETTINGS.leave,
    company: { ...DEFAULT_SETTINGS.company, ...v.company },
    rates: { ...DEFAULT_SETTINGS.rates, ...v.rates },
    docs: { ...DEFAULT_SETTINGS.docs, ...v.docs },
    /* หมวดนี้เพิ่มทีหลัง — เครื่องที่บันทึกไว้ก่อนยังไม่มี เติมจากค่าตั้งต้นทีละรายการ */
    options: { ...DEFAULT_SETTINGS.options, ...(v.options ?? {}) },
    optionsOff: v.optionsOff ?? {},
    catalog: v.catalog ?? {},
    /* เครื่องที่บันทึกไว้ก่อนมีรายการผู้ออกเอกสาร — สร้างจากข้อมูลบริษัทและเลขเอกสารเดิม */
    approvers: { ...DEFAULT_SETTINGS.approvers, ...(v.approvers ?? {}) },
    /* หมวดนี้เพิ่ม 28 ก.ย. 2569 — เครื่องที่บันทึกไว้ก่อนยังไม่มี ถือว่าไม่มีสายรายตำแหน่ง */
    posRoute: v.posRoute ?? {},
    /* หมวดนี้เพิ่มรอบที่ 156 — ของที่บันทึกไว้ก่อนถือว่าเปิดทุกเมนู */
    menuAccess: v.menuAccess ?? {},
    rateHistory: Array.isArray(v.rateHistory) ? v.rateHistory : [],
    /* หมวดนี้เพิ่ม 29 ก.ย. 2569 — เครื่องที่บันทึกไว้ก่อนยังไม่มีประวัติเวลาทำงาน */
    attHistory: Array.isArray(v.attHistory) ? v.attHistory : [],
    /* ช่องขั้นต่ำเพิ่มรอบที่ 291 — ของที่บันทึกไว้ก่อนยังไม่มี เติมขั้นต่ำตามกฎหมายให้
       (ฐานคิดเงินสมทบของกฎหมายคือช่วง ขั้นต่ำ ถึง เพดาน ไม่ใช่ 0 ถึง เพดาน) */
    ssCeiling:
      Array.isArray(v.ssCeiling) && v.ssCeiling.length
        ? v.ssCeiling.map((c) => ({ ...c, floor: c.floor ?? SS_FLOOR_DEFAULT }))
        : DEFAULT_SETTINGS.ssCeiling,
    whtHistory: Array.isArray(v.whtHistory) ? v.whtHistory : [],
    issuers:
      Array.isArray(v.issuers) && v.issuers.length
        ? /* ช่อง Call Center เพิ่มทีหลัง — ผู้ออกเอกสารที่บันทึกไว้ก่อนเติมจากข้อมูลบริษัท */
          v.issuers.map((i) =>
            i.callCenter === undefined
              ? { ...i, callCenter: { ...DEFAULT_SETTINGS.company, ...v.company }.callCenter }
              : i,
          )
        : defaultIssuers({ ...DEFAULT_SETTINGS.company, ...v.company }, { ...DEFAULT_SETTINGS.docs, ...v.docs }),
  };
}

/*
 * v3 (24 ก.ย. 2569) — ถอดตัวนำหน้า CN/DN/RF ออกจากชุดเลขที่เอกสาร
 *                     เพราะใบลดหนี้ ใบเพิ่มหนี้ และการคืนเงินพักไว้แล้ว
 *                     ของเก่ายังเก็บสามช่องนั้นไว้ ถ้าอ่านต่อจะไปโผล่ในหน้าตรวจตัวนำหน้าซ้ำ
 */
const store = createPersistedStore<SystemSettings>(
  "maz-erp.system-settings.v3",
  DEFAULT_SETTINGS,
  isSettings,
  fill,
);

let live = false;
const liveListeners = new Set<() => void>();

/*
 * ─── ค่าจริงอยู่ในฐานข้อมูล ────────────────────────────────────────
 *
 * ของเดิมเก็บในเครื่องที่เปิดหน้าอยู่ ผู้ดูแลแก้อัตราประกันสังคมที่เครื่องหนึ่ง
 * อีกเครื่องยังคิดด้วยอัตราเก่า และเงินเดือนที่คำนวณออกมาจะคนละตัวเลข
 *
 * ฐานข้อมูลเป็นเจ้าของค่า — โหลดเสร็จเมื่อไรทับของในเครื่องทันที
 * ส่วนการแก้ทุกครั้งเขียนขึ้นฐานข้อมูลทั้งก้อนแล้วลงประวัติไว้ว่าใครแก้อะไร
 */
const dbOn = hasBackend;
let pulled = false;
let pulling = false;

function pull() {
  if (!dbOn || pulling || pulled) return;
  pulling = true;
  void fetchSettings()
    .then(async (got) => {
      pulled = true;
      const merged = got ? fill({ ...DEFAULT_SETTINGS, ...got }) : null;
      /* เพดานประกันสังคมอ่านจากตารางที่สลิปใช้จริงเสมอ — ก้อนตั้งค่าดริฟต์ไม่ได้ (รอบที่ 300) */
      const bands = await fetchSsBands(merged?.rates.socialSecurity ?? DEFAULT_SETTINGS.rates.socialSecurity).catch(() => null);
      /*
       * วันหยุดก็เหมือนกัน — ตาราง holidays คือของที่ฐานข้อมูลใช้คิดวันทำงาน วันลา
       * และอัตราโอทีวันหยุด ส่วนก้อนตั้งค่าคือของที่หน้าจอใช้ ถ้าสองที่ไม่ตรงกัน
       * หน้าจอจะถือว่าวันหยุดเป็นวันทำงาน แล้วหักวันลาและขึ้นว่าขาดงานผิด ๆ
       * (เจอจริง 14 ธ.ค. 2569 — ลงวันหยุดปี 2570 ลงตารางอย่างเดียว ก้อนตั้งค่าว่างเปล่า)
       */
      const days = await fetchHolidays().catch(() => null);
      const withTable = (s: SystemSettings) => {
        const out = bands?.length ? { ...s, ssCeiling: bands } : s;
        return days && Object.keys(days).length ? { ...out, holidays: days } : out;
      };
      if (merged) store.set(withTable(merged));
      else if (bands?.length || (days && Object.keys(days).length)) store.set(fill(withTable(store.get())));
    })
    .catch(() => {
      /* อ่านไม่ได้ก็ใช้ค่าที่มีไปก่อน ไม่วนยิงใหม่ไม่จบ */
      pulled = true;
    })
    .finally(() => {
      pulling = false;
      for (const l of liveListeners) l();
    });
}

/** สั่งอ่านค่าจากฐานข้อมูลใหม่ */
export function refreshSettings() {
  if (!dbOn) return;
  pulled = false;
  pull();
}

/**
 * แก้ค่าแล้วส่งขึ้นฐานข้อมูลทั้งก้อน
 * หน้าจอขยับทันทีเพื่อให้กดแล้วเห็นผล ถ้าฐานข้อมูลไม่รับจะคืนค่าเดิมกลับและบอกเหตุ
 */
/*
 * คิวการเขียน — ค่าตั้งค่าเก็บเป็นก้อนเดียวทั้งก้อน สองหมวดที่เขียนพร้อมกันจึงทับกันได้
 * แต่ละก้อนอ่านค่าปัจจุบันตอนเริ่ม ใครถึงทีหลังก็เอาของเก่าไปทับของที่เพิ่งเขียน (ATT-P10)
 * ตั้งแต่หน้าตั้งค่าบันทึกเองทุกหมวด (เจ้าของสั่ง 11 ธ.ค. 2569) โอกาสชนสูงขึ้นมาก
 * จึงต่อคิวให้เขียนทีละก้อนเสมอ ก้อนถัดไปอ่านค่าหลังก้อนก่อนหน้าเขียนจบแล้ว
 */
let queue: Promise<unknown> = Promise.resolve();

async function apply(
  fn: (s: SystemSettings) => SystemSettings,
  log?: { area: string; detail: string },
): Promise<SettingsResult> {
  if (!dbOn) {
    store.update(fn);
    return { ok: true };
  }
  const mine = queue.then(() => applyNow(fn, log), () => applyNow(fn, log));
  queue = mine.catch(() => {});
  return mine;
}

async function applyNow(
  fn: (s: SystemSettings) => SystemSettings,
  log?: { area: string; detail: string },
): Promise<SettingsResult> {

  /*
   * เขียนขึ้นฐานข้อมูลก่อน แล้วค่อยขยับค่าในเครื่องเมื่อผ่าน
   *
   * ของเดิมขยับในเครื่องก่อนแล้วถอยกลับเมื่อพลาด — การขยับนั้นทำให้เปลือกแอปวาดหน้าใหม่
   * ร่างที่ผู้ใช้กรอกค้างไว้กับข้อความบอกเหตุผลจึงหายไปพร้อมกัน ผู้ใช้เห็นแค่ "บันทึกแล้ว"
   * ทั้งที่ฐานข้อมูลไม่รับ (เจอตอนไล่ทดสอบ ATT-P10 · 2 ธ.ค. 2569)
   */
  const next = fn(store.get());
  const res = await saveSettings(next, log);
  if (!res.ok) return { ok: false, message: SETTINGS_REASON[res.reason] ?? res.reason };
  store.set(next);
  for (const l of liveListeners) l();
  return { ok: true };
}

/** ผลของการบันทึกค่าตั้งค่า — หน้าจอเอาไปบอกผู้ใช้ได้ */
export type SettingsResult = { ok: true } | { ok: false; message: string };

/** เรียกครั้งเดียวจากเปลือกแอปหลัง hydrate — จากนี้ settings() คืนค่าที่ผู้ดูแลตั้งไว้ */
export function goLive() {
  if (live) return;
  live = true;
  pull();
  for (const l of liveListeners) l();
}

/*
 * อัตราที่ใช้ ณ วันที่กำหนด — ชุดล่าสุดที่วันเริ่มใช้ไม่เกินวันนั้น
 * ไม่มีประวัติ หรือประวัติทั้งหมดเริ่มหลังวันนั้น = ใช้อัตราที่ตั้งไว้ปัจจุบัน
 * (รอบเงินเดือนที่ปิดไปแล้วเก็บตัวเลขของตัวเองไว้ ไม่คิดใหม่ — ดู hr-store)
 */
export function ratesOn(iso: string, s: SystemSettings = settings()): RateSettings {
  const hit = [...s.rateHistory].filter((h) => h.at <= iso).sort((a, b) => a.at.localeCompare(b.at)).pop();
  if (!hit) return s.rates;
  /*
   * ช่องที่ไม่ใช่อัตราเงินและตั้งอยู่คนละหน้า จึงไม่เดินตามประวัติ
   * ไม่งั้นแก้เพดานยกยอดวันลาหรือการหักมาสายแล้วจะถูกชุดอัตราย้อนหลังทับทันที
   *   vacationCarryMax, leaveYearStart  อยู่ที่ /admin/leave
   *   lateMode, latePerMinute           อยู่ที่หน้าเวลาทำงานและจุดลงเวลา (ATT-P19 ข้อ 7)
   */
  return {
    /*
     * ชุดในประวัติเป็นภาพถ่ายของวันที่บันทึก ช่องที่เพิ่มเข้ามาทีหลังจึงไม่มีในนั้น
     * ต้องเติมจากอัตราปัจจุบันก่อน ไม่งั้นช่องใหม่เป็น undefined แล้วคิดเงินออกมาเป็น NaN
     * (เจอจริง 3 ธ.ค. 2569 — ค่าคอม PM กับวันจ่ายค่าคอมหายไปทั้งที่ตั้งค่าไว้)
     */
    ...s.rates,
    ...hit.rates,
    vacationCarryMax: s.rates.vacationCarryMax,
    leaveYearStart: s.rates.leaveYearStart,
    lateMode: s.rates.lateMode,
    latePerMinute: s.rates.latePerMinute,
  };
}

/**
 * อัตราหัก ณ ที่จ่ายของประเภทนี้ ณ วันที่กำหนด — ไม่มีประวัติถึงวันนั้นก็ใช้อัตราปัจจุบัน (base)
 */
export function whtRateOn(key: string, iso: string, base: number, history: WhtChange[]): number {
  const hit = history
    .filter((h) => h.key === key && h.at <= iso)
    .sort((a, b) => a.at.localeCompare(b.at))
    .pop();
  return hit ? hit.rate : base;
}

/*
 * อัตราที่ตั้งวันเริ่มใช้ไว้ล่วงหน้าต้องมีผลเองเมื่อถึงวัน — ไม่ต้องให้ใครมากดบันทึกซ้ำ
 * จำผลไว้ต่อ (ชุดค่าตั้งค่า + วันนี้) เพื่อให้ตัวอ้างอิงคงที่ หน้าจะได้ไม่วาดใหม่ทุกครั้งที่อ่าน
 */
let ratesCache: { src: SystemSettings; day: string; out: SystemSettings } | null = null;
function withEffectiveRates(s: SystemSettings): SystemSettings {
  if (!s.rateHistory.length && !s.attHistory.length) return s;
  const day = todayIso();
  if (ratesCache && ratesCache.src === s && ratesCache.day === day) return ratesCache.out;
  let out = s;
  if (s.rateHistory.length) {
    const rates = ratesOn(day, s);
    if (rates !== s.rates) out = { ...out, rates };
  }
  /* ชุดเวลาทำงานที่ตั้งวันเริ่มใช้ไว้ล่วงหน้า ต้องมีผลเองเมื่อถึงวัน เหมือนอัตรา */
  const att = attOn(day, s);
  if (att) {
    const c = out.schedule;
    const t = att.times;
    if (c.start !== t.start || c.end !== t.end || c.lunchStart !== t.lunchStart || c.lunchEnd !== t.lunchEnd)
      out = { ...out, schedule: { ...c, ...t } };
  }
  ratesCache = { src: s, day, out };
  return out;
}

/** ชุดเวลาทำงานและจุดลงเวลาที่ใช้ ณ วันที่กำหนด — ไม่มีประวัติถึงวันนั้นคืน null (ใช้ค่าที่ตั้งไว้ปัจจุบัน) */
export function attOn(iso: string, s: SystemSettings = settings()): AttChange | null {
  return (
    [...s.attHistory]
      .filter((h) => h.at <= iso)
      .sort((a, b) => a.at.localeCompare(b.at))
      .pop() ?? null
  );
}

/** ค่าที่ใช้คำนวณอยู่ตอนนี้ — อ่านนอก React ได้ */
export function settings(): SystemSettings {
  return live ? withEffectiveRates(store.get()) : DEFAULT_SETTINGS;
}

/*
 * บันทึกอัตราชุดใหม่พร้อมวันเริ่มใช้ — ชุดเดิมยังอยู่ในประวัติ
 * บันทึกซ้ำวันเดิม = ทับชุดของวันนั้น (ผู้ดูแลแก้ตัวเลขที่เพิ่งตั้งไปได้)
 * rates ที่ใช้อยู่อัปเดตตามวันนี้เสมอ เผื่อชุดใหม่มีผลย้อนหลังหรือมีผลวันนี้
 */
export function saveRatesFrom(at: string, rates: RateSettings, note: string) {
  return apply((s) => {
    const history = [...s.rateHistory.filter((h) => h.at !== at), { at, rates, note }].sort((a, b) =>
      a.at.localeCompare(b.at),
    );
    return { ...s, rateHistory: history, rates: ratesOn(todayIso(), { ...s, rateHistory: history }) };
  }, { area: "อัตราและภาษี", detail: note || `อัตราชุดใหม่มีผล ${at}` });
}

/*
 * บันทึกเวลาทำงานและจุดลงเวลาชุดใหม่พร้อมวันเริ่มใช้ — ชุดเดิมยังอยู่ในประวัติ (ต้นแบบ HR-15)
 * บันทึกซ้ำวันเดิม = ทับชุดของวันนั้น · เวลาที่ใช้อยู่อัปเดตตามวันนี้เสมอ
 * พิกัดเก็บที่ work-area (คนละที่เก็บ) — ผู้เรียกต้องบันทึกที่นั่นด้วยเมื่อวันเริ่มใช้ถึงแล้ว
 */
export function saveAttFrom(at: string, times: AttTimes, place: AttPlace, note: string) {
  return apply((s) => {
    const attHistory = [...s.attHistory.filter((h) => h.at !== at), { at, times, place, note }].sort((a, b) =>
      a.at.localeCompare(b.at),
    );
    const hit = attOn(todayIso(), { ...s, attHistory });
    return { ...s, attHistory, schedule: hit ? { ...s.schedule, ...hit.times } : s.schedule };
  }, { area: "เวลาทำงานและจุดลงเวลา", detail: note || `ชุดใหม่มีผล ${at}` });
}

/*
 * กะเฉพาะบทบาท (เช่นแม่บ้าน 08:00–17:00) อยู่ใน schedule.shifts
 * ไม่มีตัวบันทึกแยกของตัวเอง — หน้าตั้งค่าแก้ลงร่างแล้วบันทึกพร้อมทั้งหน้าที่แถบล่าง
 * (เจ้าของสั่ง 1 ธ.ค. 2569) ของเดิมมี saveRoleShift ที่ไม่มีใครเรียกมาตั้งแต่นั้น จึงเอาออก
 * รายละเอียดว่ากะของบทบาทไหนเปลี่ยนเป็นอะไร ลงประวัติที่ describeShifts ในหน้าตั้งค่า
 */

/** ค่าจริงถูกเปิดใช้หลัง hydrate แล้วหรือยัง — ที่อื่นใช้กันไม่ให้วาดต่างจากฝั่งเซิร์ฟเวอร์ */
export function settingsLive() {
  return live;
}

function subscribeLive(onChange: () => void) {
  liveListeners.add(onChange);
  const off = store.subscribe(onChange);
  return () => {
    liveListeners.delete(onChange);
    off();
  };
}

/** สำหรับเปลือกแอป — เปลี่ยนตัวอ้างอิงเมื่อค่าที่ใช้คำนวณเปลี่ยน ใช้เป็น key วาดหน้าใหม่ */
export function useLiveSettings() {
  return useSyncExternalStore(subscribeLive, settings, () => DEFAULT_SETTINGS);
}

/** สำหรับหน้าตั้งค่าของผู้ดูแล — อ่านค่าที่เก็บไว้ตรง ๆ */
export function useSystemSettings() {
  return useSyncExternalStore(store.subscribe, store.get, store.getServer);
}

/*
 * บางหมวดฐานข้อมูลใช้เองจากตารางของมัน ไม่ได้อ่านจากก้อนนี้ (ดู supabase/catalog.ts)
 * บันทึกก้อนผ่านแล้วต้องเขียนตารางนั้นต่อให้สำเร็จด้วย ไม่งั้นจอบอกว่าเปลี่ยนแต่ระบบทำตามของเก่า
 */
async function mirror<K extends keyof SystemSettings>(key: K, value: SystemSettings[K]): Promise<SettingsResult> {
  if (!dbOn) return { ok: true };
  if (key === "leave") {
    const r = await syncLeaveTypes(
      (value as LeaveQuota[]).map((q) => ({
        code: q.type,
        days: q.days,
        off: q.off,
        perYear: q.perYear,
        maxDays: q.maxDays,
        fromProbat: q.fromProbat,
        pool: q.pool,
      })),
    );
    return r.ok ? { ok: true } : { ok: false, message: `บันทึกประเภทการลาลงฐานข้อมูลไม่สำเร็จ: ${r.reason}` };
  }
  /*
   * ชั้นทับสายอนุมัติรายตำแหน่ง — ฐานข้อมูลเป็นคนประทับผู้อนุมัติลงใบ (route_of)
   * จึงต้องเขียนลงตารางตอนบันทึกเลย ไม่ใช่ปล่อยให้หน้าจอยิงตามทีหลัง
   * ของเดิมหน้าตั้งค่ายิง pushRoutes() ต่อท้ายโดยไม่รอค่าที่เพิ่งบันทึก จึงส่งค่าเก่า
   * (ชุดว่าง) ขึ้นไปแล้วลบชั้นทับทิ้งทั้งหมด — ค่าตั้งค่าบอกอย่าง ฐานข้อมูลตัดสินอีกอย่าง
   */
  if (key === "posRoute") {
    const r = await syncPosRoutes(posRouteRowsOf(value as Record<string, { leave?: string; ot?: string; expense?: string }>));
    return r.ok ? { ok: true } : { ok: false, message: `บันทึกสายอนุมัติรายตำแหน่งลงฐานข้อมูลไม่สำเร็จ: ${r.reason}` };
  }
  if (key === "holidays") {
    const r = await syncHolidays(value as Record<string, string>);
    return r.ok ? { ok: true } : { ok: false, message: `บันทึกวันหยุดลงฐานข้อมูลไม่สำเร็จ: ${r.reason}` };
  }
  /*
   * เพดานประกันสังคม — ตาราง ss_wage_bands เป็นแหล่งเดียว (รอบที่ 300)
   * สลิปคิดจากตารางนี้ (payroll_lines → ss_amount_on) ไม่ได้คิดจากก้อนตั้งค่า
   * เขียนตารางไม่ผ่าน = ถอยค่าทั้งก้อนกลับ ไม่ปล่อยให้จอกับสลิปคนละเลข
   */
  if (key === "ssCeiling") {
    const r = await syncSsBands(value as SsCeiling[]);
    return r.ok ? { ok: true } : { ok: false, message: `บันทึกเพดานประกันสังคมลงฐานข้อมูลไม่สำเร็จ: ${r.reason}` };
  }
  return { ok: true };
}

export async function saveSection<K extends keyof SystemSettings>(key: K, value: SystemSettings[K]): Promise<SettingsResult> {
  const before = store.get();
  const res = await apply((s) => ({ ...s, [key]: value }), { area: String(key), detail: `บันทึกหมวด ${String(key)}` });
  if (!res.ok) return res;

  const side = await mirror(key, value);
  if (!side.ok) {
    /* ตารางที่ระบบใช้จริงเขียนไม่ผ่าน — ถอยค่าทั้งก้อนกลับ ไม่ปล่อยให้สองที่ไม่ตรงกัน */
    store.set(before);
    void saveSettings(before);
    for (const l of liveListeners) l();
  }
  return side;
}

export function resetSection<K extends keyof SystemSettings>(key: K) {
  return apply(
    (s) => ({ ...s, [key]: DEFAULT_SETTINGS[key] }),
    { area: String(key), detail: `คืนค่าตั้งต้นของหมวด ${String(key)}` },
  );
}

export function resetSystemSettings() {
  store.reset();
}

/*
 * key ให้เปลือกแอปวาดหน้าใหม่เมื่อค่าที่ใช้คำนวณเปลี่ยน — ค่าตั้งต้นได้ "0" เสมอ หน้าจึงไม่ถูกวาดใหม่ตอนโหลด
 * ไม่นับหมวดตัวเลือกในรายการ (options/catalog) เพราะหน้างานเพิ่มตัวเลือกได้กลางฟอร์ม
 * ถ้าวาดใหม่ทั้งหน้า ข้อมูลที่กรอกค้างไว้จะหาย · ดรอปดาวน์อ่านค่าใหม่เองตอนคอมโพเนนต์วาดรอบถัดไป
 */
const SKIP_KEY: (keyof SystemSettings)[] = ["options", "optionsOff", "catalog", "issuers"];
const secIds = new WeakMap<object, number>();
let nextSec = 1;
function secId(o: unknown) {
  if (typeof o !== "object" || o === null) return String(o);
  let id = secIds.get(o);
  if (id === undefined) {
    id = nextSec++;
    secIds.set(o, id);
  }
  return String(id);
}

export function settingsId(s: SystemSettings) {
  if (s === DEFAULT_SETTINGS) return "0";
  const keys = (Object.keys(s) as (keyof SystemSettings)[]).filter((k) => !SKIP_KEY.includes(k));
  const sig = keys.map((k) => (s[k] === DEFAULT_SETTINGS[k] ? "d" : secId(s[k]))).join("-");
  return keys.every((k) => s[k] === DEFAULT_SETTINGS[k]) ? "0" : sig;
}
