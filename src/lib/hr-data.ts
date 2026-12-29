/*
 * ฝ่ายบุคคล — ข้อมูลพนักงาน เวลาทำงานรายเดือน และฐานการคำนวณเงินเดือน
 *
 * ต่อฐานข้อมูลแล้ว — ของจริงอ่านจาก employees · punches · leave_requests ·
 * ot_requests · pay_periods · payruns · payslips ผ่าน hr-store
 * ชุดในไฟล์นี้เหลือสองหน้าที่: ข้อมูลตัวอย่างของโหมดไม่มีหลังบ้าน
 * และสูตรคำนวณเงิน/วันทำงาน ซึ่งใช้ร่วมกันทั้งสองโหมด
 *
 * ⚠️ รหัส E01–E10 เป็นคนกลุ่มเดียวกับ PM_TEAM ใน pm-data.ts (ชื่อตรงกัน)
 * แต่คนละแกน — ฝั่ง PM เก็บ "ทักษะที่รับงานได้" ส่วนฝั่ง HR เก็บ "ตำแหน่งตามสัญญาจ้าง"
 * คนหนึ่งมีตำแหน่งเดียวแต่รับงานได้หลายทักษะ จึงยังแยกกันอยู่จนกว่าจะมีตารางพนักงานจริง
 * (E11 ขึ้นไปเป็นคนละคนกัน เพราะสองชุดนี้เดินเลขต่อกันคนละที)
 */

import { ROLES, type Role } from "./role";
import { daysBetween, thaiDate, toIsoDate } from "./format";
import { ratesOn, settings, SS_FLOOR_DEFAULT, type SsCeiling } from "./system-settings";
import { merged } from "./catalog";
import { holidays } from "./holidays";
import { otKindOf } from "./ot-data";
import { WORK_SCHEDULE, minutesOfDay } from "./work-schedule";

/** สายงาน — ใช้จัดกลุ่มในรายงานและตัวกรอง */
/** รหัสแผนก — ชุดตั้งต้นด้านล่าง + ที่ผู้ดูแลระบบเพิ่ม (hrDepts()) */
export type DeptKey = string;

export const BUILTIN_HR_DEPT: { v: DeptKey; label: string }[] = [
  { v: "backoffice", label: "Back Office" },
  { v: "marketing", label: "Marketing" },
  { v: "bd", label: "Business Development" },
  { v: "website", label: "Website" },
  { v: "developer", label: "Developer" },
];

/*
 * ตำแหน่งตามสัญญาจ้าง — pos คือ "ตำแหน่งหลัก" มีคนละหนึ่งตำแหน่ง
 * ควบตำแหน่งอื่นเพิ่มได้ที่ posMore (เจ้าของสั่ง 28 ก.ย. 2569 "ให้ได้หลายตำแหน่ง")
 * เงินเดือน ค่าคอม และสายอนุมัติรายตำแหน่งยังคิดจากตำแหน่งหลักเสมอ — ตำแหน่งควบใช้บอกว่ารับงานอะไรอีกบ้าง
 */
/** รหัสตำแหน่ง — ชุดตั้งต้นด้านล่าง + ที่ผู้ดูแลระบบเพิ่ม (hrPositions()) */
export type PosKey = string;

export const BUILTIN_HR_POSITION: { v: PosKey; label: string; dept: DeptKey; off?: boolean; roles?: string[] }[] = [
  /* เจ้าของสั่ง 29 ก.ย. 2569 — อย่าควบให้เอง แยกเป็นสองตำแหน่ง ใครทำทั้งสองอย่างให้ฝ่ายบุคคลติ๊กควบเอง */
  { v: "acc", label: "บัญชี", dept: "backoffice" },
  { v: "hr", label: "ฝ่ายบุคคล", dept: "backoffice" },
  { v: "maid", label: "แม่บ้าน", dept: "backoffice" },
  { v: "graphic", label: "Graphic", dept: "marketing" },
  { v: "pm", label: "PM", dept: "marketing" },
  { v: "content", label: "Content", dept: "marketing" },
  { v: "gm", label: "GM", dept: "marketing" },
  { v: "media", label: "Media planner", dept: "marketing" },
  { v: "bd", label: "BD", dept: "bd" },
  /* ERD ระบุ 12 ตำแหน่ง รวม sales — ยังไม่ยืนยันว่าอยู่แผนกไหน (ERD ข้อ 8) จึงวางไว้ใต้ BD ไปก่อน */
  { v: "sales", label: "Sales", dept: "bd" },
  { v: "website", label: "Website", dept: "website" },
  { v: "sa", label: "SA", dept: "developer" },
  { v: "dev", label: "Dev", dept: "developer" },
];

/** ทุกตำแหน่งของคนนี้ — ตำแหน่งหลักมาก่อน แล้วตามด้วยตำแหน่งที่ควบ */
export function posOf(e: { pos: PosKey; posMore?: PosKey[] }): PosKey[] {
  return [e.pos, ...(e.posMore ?? []).filter((p) => p && p !== e.pos)];
}

/** คนนี้ทำตำแหน่งนี้อยู่ไหม (นับตำแหน่งควบด้วย) */
export function holdsPos(e: { pos: PosKey; posMore?: PosKey[] }, v: PosKey) {
  return posOf(e).includes(v);
}

export function hrPos(v: PosKey) {
  return hrPositions().find((p) => p.v === v) ?? { v, label: v, dept: "backoffice" as DeptKey };
}

/** แผนก ตำแหน่ง และเอกสารประจำตัวทั้งหมด — ผู้ดูแลระบบเพิ่ม/แก้ได้ที่ /admin/options */
export function hrDepts() {
  return merged(settings().catalog.depts, BUILTIN_HR_DEPT, (d) => d.v);
}
export function hrPositions() {
  return merged(settings().catalog.positions, BUILTIN_HR_POSITION, (p) => p.v);
}

/** ตำแหน่งที่ยังเปิดใช้ — ใช้ในดรอปดาวน์ตอนเลือกตำแหน่งใหม่ (ของเดิมที่ปิดไปแล้วยังอ่านชื่อได้ด้วย hrPos) */
export function hrActivePositions(keep?: PosKey) {
  return hrPositions().filter((p) => !("off" in p && p.off) || p.v === keep);
}
/** แผนกที่ยังเปิดใช้ — ใช้ในดรอปดาวน์ตอนเลือกแผนกให้ตำแหน่งใหม่ (ของเดิมที่ปิดไปแล้วยังอ่านชื่อได้ด้วย hrDept) */
export function hrActiveDepts(keep?: DeptKey) {
  return hrDepts().filter((d) => !("off" in d && d.off) || d.v === keep);
}
export function hrDocs() {
  return merged(settings().catalog.docs, BUILTIN_HR_DOCS, (d) => d.v);
}

export function hrDept(v: DeptKey) {
  return hrDepts().find((d) => d.v === v) ?? { v, label: v };
}

/*
 * กฎการทดลองงาน
 *
 * พนักงานใหม่ทุกคนได้สถานะ "ทดลองงาน" ก่อนเสมอ HR เป็นคนเปลี่ยนเป็นประจำเมื่อผ่านเกณฑ์
 * ระบบไม่เปลี่ยนให้เอง เพราะการผ่านทดลองงานเป็นการตัดสินใจของคน ไม่ใช่ผลของปฏิทิน
 *
 * ระยะทดลองงาน 3 เดือน — HR ตอบในเอกสารสัมภาษณ์ ผู้ใช้ยืนยัน 22 ก.ย. 2569 (ใช้ทุกหน้า ไม่ใช้ 119 วันของต้นแบบแดชบอร์ด)
 * แก้ได้ที่เดียวในตั้งค่าอัตรา (settings().rates.probationMonths = probation_months ใน ERD)
 * เตือนล่วงหน้าก่อนครบกำหนด 14 วัน — เจ้าของยืนยัน 4 ธ.ค. 2569 ว่าเอาตามที่มีในระบบ (ดู notifications.ts)
 * ฝึกงานไม่ใช่การทดลองงาน จึงไม่มีวันครบกำหนด
 */
export const probationMonths = () => settings().rates.probationMonths;

/** วันสุดท้ายของช่วงทดลองงาน — นับจากวันเริ่มงานไปตามจำนวนเดือนที่ตั้งไว้ แล้วถอยหนึ่งวัน */
export function probEnd(startedAt: string) {
  const [y, m, d] = startedAt.split("-").map(Number);
  const end = new Date(y, m - 1 + probationMonths(), d);
  end.setDate(end.getDate() - 1);
  return end;
}

export type EmpType = "full" | "probat" | "intern";

export const HR_EMPTYPE: Record<EmpType, { label: string }> = {
  full: { label: "พนักงานประจำ" },
  probat: { label: "ทดลองงาน" },
  intern: { label: "ฝึกงาน" },
};

export type EmpStatus = "active" | "left";

export const HR_STATUS: Record<EmpStatus, { label: string; cls: string }> = {
  active: { label: "ปฏิบัติงานอยู่", cls: "t-ok" },
  left: { label: "พ้นสภาพ", cls: "t-miss" },
};

/** เอกสารประจำตัว — req:false คือมีก็ได้ ไม่มีก็ไม่ถือว่าขาด */
/** รหัสเอกสารประจำตัว — ชุดตั้งต้นด้านล่าง + ที่ผู้ดูแลระบบเพิ่ม (hrDocs()) */
export type DocKey = string;

export const BUILTIN_HR_DOCS: { v: DocKey; label: string; req: boolean }[] = [
  {v:"idcard",  label:"สำเนาบัตรประชาชน",       req:true},
  {v:"house",   label:"สำเนาทะเบียนบ้าน",        req:true},
  {v:"degree",  label:"สำเนาวุฒิบัตร",           req:true},
  {v:"photo",   label:"รูปถ่าย 1 นิ้ว",           req:true},
  {v:"resume",  label:"เรซูเม่",                  req:true},
  {v:"license", label:"สำเนาใบขับขี่",            req:false},
  {v:"cert",    label:"ใบรับรองผ่านงาน/อบรม",    req:false},
  {v:"work",    label:"ผลงาน",                   req:false}
];

export type SalaryStep = { at: string; pos: PosKey; salary: number; note: string };

/*
 * บัญชีผู้ใช้ของพนักงาน (ตามต้นแบบ dose-erp-maz/hr-accounts.html)
 * บริษัทไม่มีอีเมลพนักงาน จึงใช้ชื่อผู้ใช้ที่ฝ่ายบุคคลกำหนด
 * mustChange = ต้องตั้งรหัสใหม่ตอนเข้าระบบครั้งแรก (รหัสที่ให้ไปเป็นรหัสชั่วคราว)
 *
 * roles = บทบาทที่บัญชีนี้เข้าใช้ได้ คนหนึ่งควบได้สูงสุด HR_MAX_ROLES บทบาท
 * (เช่น คนที่ทำทั้งบัญชีและบุคคล) — บัญชีเก่าที่ยังไม่มีช่องนี้อ่านผ่าน accountRoles()
 */
export type EmpAccount = {
  user: string;
  roles?: Role[];
  /**
   * รุ่นของชุดบทบาทตั้งต้น (ACCOUNT_ROLE_SEED) ที่ใส่ให้บัญชีนี้ไปแล้ว — กันไม่ให้ใส่ซ้ำ
   * ขึ้นรุ่นเมื่อชุดตั้งต้นเปลี่ยน เครื่องที่เก็บของเดิมไว้จะได้บทบาทที่เพิ่มใหม่ด้วย
   */
  seeded?: number;
  status: "active" | "suspended";
  mustChange: boolean;
  createdAt: string;
};

/** บทบาทที่ล็อกอินได้ → รหัสในทะเบียนพนักงาน */
/**
 * ใบเบิกที่อนุมัติแล้วของพนักงานตามต้นแบบ hr-payroll.html (HR_REIMB) — จ่ายคืนพร้อมเงินเดือน
 * คนเหล่านี้ยังไม่มีบัญชีเข้าระบบ ใบเบิกจึงไม่ได้อยู่ในหน้าเบิกค่าใช้จ่าย · ของคนที่มีบัญชีอ่านจากใบเบิกจริง (hr-link)
 */
export const HR_REIMB: { no: string; emp: string; label: string; amount: number; decidedAt: string }[] = [
  { no: "EX-2569-0003", emp: "E01", label: "ค่าน้ำมัน มิถุนายน 2569", amount: 180, decidedAt: "2026-07-08" },
  { no: "EX-2569-0005", emp: "E05", label: "ค่าน้ำมัน กรกฎาคม 2569", amount: 95, decidedAt: "2026-08-12" },
  { no: "EX-2569-0004", emp: "E06", label: "ค่าน้ำมัน กรกฎาคม 2569", amount: 140, decidedAt: "2026-08-27" },
];

/*
 * การเข้างานตัวอย่างของวันนี้ (ต้นแบบ ceo-dashboard.html CEO_CHECKIN / CEO_LEAVE_TODAY)
 * ใช้เฉพาะคนที่ยังไม่มีการตอกบัตรจริงในวันนั้น — คนที่ตอกบัตรแล้วใช้เวลาจริงเสมอ
 * TODO: ⚠️ ข้อมูลสมมติ ของจริงมาจากเครื่องตอกบัตรของทุกคนเมื่อเปิดบัญชีครบ
 */
export const DEMO_CHECKIN: Record<string, string> = {
  E01: "08:47", E02: "08:55", E03: "09:12", E04: "08:31", E06: "08:58", E07: "09:26", E08: "08:50",
  E10: "08:40", E11: "08:20", E12: "08:35", E13: "08:59", E14: "08:44", E15: "07:55", E17: "08:52",
};
export const DEMO_LEAVE_TODAY: Record<string, LeaveKind> = { E09: "vacation" };

export const ROLE_EMPLOYEE: Partial<Record<Role, string>> = {
  /* ทะเบียนตามต้นแบบ: ขาย = E18 · PM = E10 · บัญชีกับบุคคลเป็นคนเดียวกัน (E12 ตำแหน่งบัญชีและบุคคล) */
  sales: "E18",
  /* ทีมก่อนการขาย = ปิยะวัฒน์ (SA) ตามต้นแบบ presales-work.html */
  ps: "E01",
  pm: "E10",
  /* บัญชีกับฝ่ายบุคคลเป็นคนละคนแล้ว (เจ้าของสั่ง 29 ก.ย. 2569) */
  acc: "E19",
  hr: "E12",
  /* พนักงานอยู่ในทะเบียนมาตั้งแต่ต้นอยู่แล้ว (Website) ไม่ต้องเพิ่มคนสมมติ */
  staff: "E05",
  /* GM อยู่ในทะเบียนอยู่แล้ว (ประเสริฐ) */
  gm: "E11",
  /* ฝึกงานและแม่บ้านอยู่ในทะเบียนอยู่แล้ว (ณัฐริกา · บุญเรือน) */
  intern: "E14",
  maid: "E15",
};

/**
 * คนที่ล็อกอินเข้าระบบได้อยู่แล้ว (ROLE_EMPLOYEE) ต้องมีบัญชีในทะเบียน
 * ไม่งั้นหน้าเลือกบทบาทของผู้ดูแลระบบจะว่าง ทั้งที่มีคนใช้ระบบอยู่
 * บัญชีที่มีแล้วแต่ยังไม่มีบทบาท (สร้างก่อนมีช่องนี้) เติมบทบาทที่ผูกไว้ให้ · ของที่ตั้งไว้แล้วไม่ทับ
 */
export function withLoginAccounts(emp: Employee[]): Employee[] {
  const roleOf = new Map(Object.entries(ROLE_EMPLOYEE).map(([r, id]) => [id, r as Role]));
  const taken = emp.flatMap((e) => (e.account ? [e.account.user] : []));
  return emp.map((e) => {
    const role = roleOf.get(e.id);
    /* พนักงานหนึ่งคนมีบัญชีหนึ่งบัญชีเสมอ สร้างพร้อมข้อมูลพนักงาน (ต้นแบบ hr-accounts 6 ต.ค. 2569)
       คนที่ยังไม่ได้ผูกกับบทบาทไหน ใช้บทบาทตามตำแหน่งงานของตัวเอง */
    const roles = ACCOUNT_ROLE_SEED[e.id] ?? (role ? [role] : rolesOfEmployee(e));
    if (e.account) {
      if (!role) return e;
      if (!e.account.roles?.length)
        return { ...e, account: { ...e.account, roles, seeded: ROLE_SEED_VERSION } };
      /* ชุดตั้งต้นใส่ให้รุ่นละครั้ง — ผู้ดูแลระบบเอาบทบาทออกแล้วต้องไม่เด้งกลับมาทุกครั้งที่โหลด */
      if (roles.length > 1 && (e.account.seeded ?? 0) < ROLE_SEED_VERSION)
        return { ...e, account: { ...e.account, roles, seeded: ROLE_SEED_VERSION } };
      return e;
    }
    const user = suggestUserOf(e, taken);
    taken.push(user);
    return {
      ...e,
      account: {
        user,
        roles,
        seeded: ROLE_SEED_VERSION,
        /* คนที่พ้นสภาพไปแล้วต้องเข้าระบบไม่ได้ */
        status: e.status === "left" ? "suspended" : "active",
        mustChange: false,
        createdAt: e.startedAt,
      },
    };
  });
}

/**
 * บทบาทตั้งต้นของคนที่ควบหลายตำแหน่ง — อรอนงค์ ตำแหน่ง "บัญชีและบุคคล" ในทะเบียน
 * จึงถือทั้งฝ่ายบุคคลและบัญชี · ล็อกอินแล้วแถบซ้ายจะมีเมนูของทุกบทบาทที่ถืออยู่
 *
 * ⚠️ 25 ก.ย. 2569 เอา "ผู้ดูแลระบบ" ออกจากบัญชีนี้ (เจ้าของสั่งให้แยกออกไปเป็นบัญชีของตัวเอง)
 * ผู้ดูแลระบบยังเพิ่มให้บัญชีไหนก็ได้ที่ /admin/roles แต่ไม่ได้ติดมากับใครตั้งแต่ต้นอีกแล้ว
 */
const ACCOUNT_ROLE_SEED: Record<string, Role[]> = {};

/** ขึ้นรุ่นเมื่อ ACCOUNT_ROLE_SEED เปลี่ยน — 3 = เอาผู้ดูแลระบบออกจากฝ่ายบุคคล (25 ก.ย. 2569) */
const ROLE_SEED_VERSION = 3;

/*
 * ตำแหน่ง → บทบาทที่ใช้เข้าระบบ (เจ้าของสั่ง 29 ก.ย. 2569)
 * "ทุกบทบาทคือพนักงาน มีการทำงานที่ต่างกันตำแหน่งต่างกัน" — ตำแหน่งในทะเบียนจึงบอกได้เลย
 * ว่าคนนี้ควรเข้าระบบเป็นบทบาทอะไร ไม่ต้องให้ฝ่ายบุคคลเดาเองตอนสร้างบัญชี
 *
 * อ้างอิงเอกสารตำแหน่งของบริษัทที่เจ้าของส่งมา 29 ก.ย. 2569 (docs/ตำแหน่งและหน้าที่.md)
 *   GM      — อาวุโสกว่า PM ทำงาน PM ด้วยและเป็นผู้อนุมัติ
 *   PM (AE) — รับงานจากฝ่ายขาย วางแผน มอบหมาย ตรวจงาน
 *   SA, BD  — ทำข้อเสนอในขั้นคำขอก่อนการขาย และรับงานโปรเจคด้วย จึงได้สองบทบาท
 *   แม่บ้าน — ใช้เฉพาะส่วน "ของฉัน" (ลงเวลา ลา เบิก) ไม่รับงานโปรเจค จึงเป็นพนักงานเหมือนกัน
 *   CEO     — ไม่ใช่พนักงานในทะเบียน ไม่มีตำแหน่งในรายการนี้
 * ตำแหน่งที่ผู้ดูแลระบบเพิ่มเองทีหลังถือเป็น "พนักงาน" ไว้ก่อน
 *
 * ตารางนี้เป็นแค่ "ค่าตั้งต้น" — ฝ่ายบุคคลตั้งทับได้รายตำแหน่งที่หน้าตำแหน่งและสายอนุมัติ
 * (catalog.positions[].roles) ตำแหน่งที่เพิ่มใหม่จึงเลือกบทบาทเองได้ ไม่ต้องแก้โค้ด
 */
const POSITION_ROLES: Record<string, Role[]> = {
  acc: ["acc"],
  hr: ["hr"],
  /* ตำแหน่งเดิมที่รวมสองงานไว้ — เหลือไว้อ่านข้อมูลเก่า ไม่มีในดรอปดาวน์แล้ว */
  account_hr: ["acc", "hr"],
  pm: ["pm"],
  gm: ["gm"],
  sales: ["sales"],
  sa: ["ps", "staff"],
  bd: ["ps", "staff"],
  /* แม่บ้านมีบทบาทของตัวเอง — เมนูและเวลาทำงาน (08:00–17:00) ไม่เหมือนทีมงาน */
  maid: ["maid"],
  graphic: ["staff"],
  content: ["staff"],
  website: ["staff"],
  dev: ["staff"],
  media: ["staff"],
};

export function rolesOfPosition(pos: PosKey): Role[] {
  /* ที่ฝ่ายบุคคลตั้งไว้มาก่อนเสมอ · ไม่ได้ตั้ง (หรือตั้งเป็นว่าง) ค่อยใช้ค่าตั้งต้นของระบบ */
  const own = hrPositions().find((p) => p.v === pos)?.roles;
  if (own?.length) return own.filter(isRoleKey).slice(0, HR_MAX_ROLES);
  return POSITION_ROLES[pos] ?? ["staff"];
}

/** ค่าตั้งต้นของระบบสำหรับตำแหน่งนี้ — หน้าตั้งค่าใช้บอกว่า "ไม่ตั้งเอง" แล้วจะได้บทบาทอะไร */
export function defaultRolesOfPosition(pos: PosKey): Role[] {
  return POSITION_ROLES[pos] ?? ["staff"];
}

function isRoleKey(v: string): v is Role {
  return ROLES.some((r) => r.key === v);
}

/**
 * บทบาทของคนนี้ตามตำแหน่งทั้งหมดที่ถืออยู่ (รวมตำแหน่งควบ) — ไม่เกินจำนวนที่ควบได้
 *
 * นักศึกษาฝึกงานเป็นบทบาทของตัวเอง ไม่ใช่บทบาทตามตำแหน่งงาน (รายงานปัญหา HRM-P09)
 * ของเดิมคิดจากตำแหน่งอย่างเดียว คนที่เพิ่มเป็น "ฝึกงาน" จึงได้เมนูของทีมงาน
 * แล้วเห็นเมนูโอที เบิกค่าใช้จ่าย และสลิปเงินเดือน ทั้งที่ฝึกงานไม่มีค่าจ้างและไม่มีสลิป
 */
export function rolesOfEmployee(e: { pos: PosKey; posMore?: PosKey[]; type?: EmpType }): Role[] {
  if (e.type === "intern") return ["intern"];
  const out: Role[] = [];
  for (const p of posOf(e)) for (const r of rolesOfPosition(p)) if (!out.includes(r)) out.push(r);
  return out.slice(0, HR_MAX_ROLES);
}

/** ควบได้มากสุดกี่บทบาทต่อบัญชี — 2 ตามคนที่ควบบัญชีและบุคคล */
export const HR_MAX_ROLES = 2;

export function accountRoles(a?: EmpAccount): Role[] {
  return a?.roles ?? [];
}

export const HR_ACC_STATUS: Record<EmpAccount["status"], { label: string; cls: string }> = {
  active: { label: "ใช้งานอยู่", cls: "t-act" },
  suspended: { label: "ถูกระงับ", cls: "t-out" },
};

export type Employee = {
  id: string;
  /** ชื่อ-นามสกุลภาษาไทยรวมกัน — ใช้แสดงทั้งระบบ (ประกอบจาก first + last ตอนบันทึก) */
  name: string;
  /* กรอกแยกช่อง ชื่อกับนามสกุล และมีภาษาอังกฤษด้วย (เจ้าของสั่ง 29 ก.ย. 2569)
     ภาษาอังกฤษใช้ตั้งชื่อผู้ใช้ตอนสร้างบัญชี · คนเก่าที่ยังไม่มีสี่ช่องนี้ยังอ่าน name ได้เหมือนเดิม */
  first?: string;
  last?: string;
  firstEn?: string;
  lastEn?: string;
  nick: string;
  sex: string;
  birth: string;
  pos: PosKey;
  /** ตำแหน่งที่ควบเพิ่มจากตำแหน่งหลัก — ไม่มีคือทำตำแหน่งเดียว */
  posMore?: PosKey[];
  type: EmpType;
  status: EmpStatus;
  startedAt: string;
  /** มีเฉพาะคนที่พ้นสภาพแล้ว */
  leftAt?: string;
  leftWhy?: string;
  /** รหัสผู้บังคับบัญชา — ว่างคือไม่มี (ระดับบนสุด) */
  boss: string;
  edu: string;
  exp: string[];
  phone: string;
  email: string;
  address: string;
  sos: { name: string; rel: string; phone: string };
  docs: DocKey[];
  /* เรียงเก่า→ใหม่ ตัวสุดท้ายคือตำแหน่งและเงินเดือนปัจจุบัน */
  history: SalaryStep[];
  /** บัญชีเข้าระบบของคนนี้ — ไม่มีคีย์นี้คือยังไม่ได้สร้างบัญชี */
  account?: EmpAccount;
  /** ใครแก้ข้อมูลล่าสุด — พนักงานแก้ข้อมูลตัวเองไม่ได้ ต้องแจ้ง HR (เอกสารสัมภาษณ์) ระบบจึงเก็บผู้แก้ไว้ตรวจย้อน */
  edited?: { by: string; at: string };
  /*
   * สิทธิ์วันลาเฉพาะคนนี้ (ผู้ใช้สั่ง 8 ต.ค. 2569) — คีย์เป็นชื่อประเภทการลา
   * ประเภทไหนไม่มีในนี้ใช้จำนวนวันกลางที่ตั้งไว้ในตั้งค่าระบบ
   * มีไว้สำหรับคนที่ตกลงกันไว้ต่างจากคนอื่น เช่นคนเก่าแก่ได้ลาพักร้อนมากกว่า
   */
  leaveDays?: Record<string, number>;
};

/**
 * ชื่อผู้ใช้ที่ระบบเสนอจากชื่อจริง — ชื่อ + จุด + อักษรแรกของนามสกุล ซ้ำแล้วเติมเลข
 * เก็บสระและวรรณยุกต์ไว้ ตัดเฉพาะอักขระที่ใช้เป็นชื่อผู้ใช้ไม่ได้
 */
/**
 * ชื่อผู้ใช้ที่แนะนำ — ใช้ชื่ออังกฤษก่อนเสมอ (เจ้าของสั่ง 29 ก.ย. 2569)
 * ไม่มีชื่ออังกฤษค่อยใช้ชื่อไทย เพื่อให้คนเก่าที่ยังไม่ได้กรอกยังสร้างบัญชีได้
 */
export function suggestUserOf(e: { name: string; firstEn?: string; lastEn?: string }, taken: string[]) {
  const en = [e.firstEn, e.lastEn].filter(Boolean).join(" ").trim();
  return suggestUser(en || e.name, taken);
}

export function suggestUser(name: string, taken: string[]) {
  const parts = name.trim().split(/\s+/);
  const clean = (x: string) => (x ?? "").replace(/[^\u0E00-\u0E7Fa-zA-Z0-9]/g, "");
  /* ใช้แค่ชื่อต้น ไม่ต่อท้ายด้วยอักษรแรกของนามสกุล (เจ้าของสั่ง 30 ก.ย. 2569)
     ชื่อผู้ใช้เป็นตัวพิมพ์เล็กเสมอ — พิมพ์ตอนเข้าระบบง่ายกว่า และกันชื่อซ้ำที่ต่างกันแค่ตัวใหญ่เล็ก
     ชื่อซ้ำกันจะถูกไล่เลขต่อท้ายให้เองด้านล่าง */
  const base = (clean(parts[0]) || "user").toLowerCase();
  if (!taken.includes(base)) return base;
  /* ชนกับของเดิมก็ไล่เลขขึ้นจนกว่าจะว่าง */
  for (let n = 2; n < 100; n++) {
    const candidate = `${base}${n}`;
    if (!taken.includes(candidate)) return candidate;
  }
  return `${base}${Date.now() % 1000}`;
}

export const HR_EMP: Employee[] = [
  {id:"E01", name:"ปิยะวัฒน์ แก้วใส", nick:"ปุ๊ก", sex:"ชาย", birth:"1994-03-18",
   pos:"sa", type:"full", status:"active", startedAt:"2022-06-01", boss:"E11",
   edu:"วท.บ. วิทยาการคอมพิวเตอร์ มหาวิทยาลัยเชียงใหม่",
   exp:["นักวิเคราะห์ระบบ บริษัทซอฟต์แวร์เฮาส์ 2 ปี"],
   phone:"081-330-4471", email:"piyawat.k@example.com",
   address:"99/12 ต.ช้างเผือก อ.เมือง จ.เชียงใหม่ 50300",
   sos:{name:"สมพร แก้วใส", rel:"มารดา", phone:"089-441-0012"},
   docs:["idcard","house","degree","photo","resume","license"],
   history:[{at:"2022-06-01", pos:"sa", salary:24000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2022-09-01", pos:"sa", salary:26000, note:"ผ่านทดลองงาน"},
            {at:"2025-01-01", pos:"sa", salary:32000, note:"ปรับประจำปี"}]},

  {id:"E02", name:"ณิชา วงศ์อารีย์", nick:"ใบเตย", sex:"หญิง", birth:"1997-11-02",
   pos:"graphic", type:"full", status:"active", startedAt:"2023-02-16", boss:"E11",
   edu:"ศป.บ. ออกแบบนิเทศศิลป์ มหาวิทยาลัยศิลปากร",
   exp:["กราฟิกดีไซเนอร์ เอเจนซี่โฆษณา 1 ปี"],
   phone:"086-224-7781", email:"nicha.w@example.com",
   address:"45 ซอยนิมมานเหมินท์ 11 ต.สุเทพ อ.เมือง จ.เชียงใหม่ 50200",
   sos:{name:"ประภา วงศ์อารีย์", rel:"มารดา", phone:"081-556-2290"},
   docs:["idcard","house","degree","photo","resume","work"],
   history:[{at:"2023-02-16", pos:"graphic", salary:20000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2023-05-16", pos:"graphic", salary:22000, note:"ผ่านทดลองงาน"}]},

  {id:"E03", name:"ธนกฤต ศรีบุญเรือง", nick:"กฤต", sex:"ชาย", birth:"1998-07-25",
   pos:"website", type:"full", status:"active", startedAt:"2023-08-01", boss:"E11",
   edu:"วท.บ. เทคโนโลยีสารสนเทศ มหาวิทยาลัยแม่โจ้",
   exp:[],
   phone:"089-117-3320", email:"thanakrit.s@example.com",
   address:"12/5 ต.หนองหอย อ.เมือง จ.เชียงใหม่ 50000",
   sos:{name:"วิไล ศรีบุญเรือง", rel:"มารดา", phone:"084-229-1187"},
   docs:["idcard","house","degree","photo","resume"],
   history:[{at:"2023-08-01", pos:"website", salary:18000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2023-11-01", pos:"website", salary:20000, note:"ผ่านทดลองงาน"},
            {at:"2025-01-01", pos:"website", salary:23000, note:"ปรับประจำปี"}]},

  {id:"E04", name:"อรรถพล ใจกล้า", nick:"พล", sex:"ชาย", birth:"1993-01-09",
   pos:"dev", type:"full", status:"active", startedAt:"2021-11-15", boss:"E11",
   edu:"วศ.บ. วิศวกรรมคอมพิวเตอร์ มหาวิทยาลัยเชียงใหม่",
   exp:["โปรแกรมเมอร์ บริษัทระบบคลังสินค้า 3 ปี"],
   phone:"082-449-6612", email:"atthaphon.j@example.com",
   address:"188 ต.ท่าศาลา อ.เมือง จ.เชียงใหม่ 50000",
   sos:{name:"ศิริพร ใจกล้า", rel:"ภรรยา", phone:"088-330-7745"},
   docs:["idcard","house","degree","photo","resume","license","cert"],
   history:[{at:"2021-11-15", pos:"dev", salary:26000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2022-02-15", pos:"dev", salary:28000, note:"ผ่านทดลองงาน"},
            {at:"2024-01-01", pos:"dev", salary:33000, note:"ปรับประจำปี"},
            {at:"2025-01-01", pos:"dev", salary:36000, note:"ปรับประจำปี"}]},

  {id:"E05", name:"กมลชนก พูนสุข", nick:"มายด์", sex:"หญิง", birth:"1999-05-14",
   pos:"website", type:"full", status:"active", startedAt:"2024-03-01", boss:"E11",
   edu:"วท.บ. เทคโนโลยีสารสนเทศ มหาวิทยาลัยพะเยา",
   exp:[],
   phone:"087-556-2214", email:"kamonchanok.p@example.com",
   address:"77/3 ต.สันผีเสื้อ อ.เมือง จ.เชียงใหม่ 50300",
   sos:{name:"อนันต์ พูนสุข", rel:"บิดา", phone:"081-990-3312"},
   docs:["idcard","house","degree","photo","resume"],
   history:[{at:"2024-03-01", pos:"website", salary:19000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2024-06-01", pos:"website", salary:21000, note:"ผ่านทดลองงาน"}]},

  {id:"E06", name:"ศุภณัฐ ทองแท้", nick:"บอส", sex:"ชาย", birth:"1996-09-30",
   pos:"dev", type:"full", status:"active", startedAt:"2022-01-10", boss:"E11",
   edu:"วท.บ. วิทยาการคอมพิวเตอร์ มหาวิทยาลัยแม่โจ้",
   exp:["โปรแกรมเมอร์ ฟรีแลนซ์ 2 ปี"],
   phone:"085-119-8834", email:"supanat.t@example.com",
   address:"30 หมู่ 6 ต.สันทรายน้อย อ.สันทราย จ.เชียงใหม่ 50210",
   sos:{name:"จันทร์เพ็ญ ทองแท้", rel:"มารดา", phone:"086-773-2201"},
   docs:["idcard","house","degree","photo","resume","license"],
   history:[{at:"2022-01-10", pos:"dev", salary:23000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2022-04-10", pos:"dev", salary:25000, note:"ผ่านทดลองงาน"},
            {at:"2025-01-01", pos:"dev", salary:31000, note:"ปรับประจำปี"}]},

  {id:"E07", name:"พิมพ์ชนก ดีงาม", nick:"ฟ้า", sex:"หญิง", birth:"2000-02-11",
   pos:"content", type:"full", status:"active", startedAt:"2024-07-01", boss:"E11",
   edu:"นศ.บ. นิเทศศาสตร์ มหาวิทยาลัยเชียงใหม่",
   exp:[],
   phone:"090-334-1129", email:"pimchanok.d@example.com",
   address:"5/9 ต.ป่าแดด อ.เมือง จ.เชียงใหม่ 50100",
   sos:{name:"สมชาย ดีงาม", rel:"บิดา", phone:"081-224-9987"},
   docs:["idcard","house","degree","photo","resume","work"],
   history:[{at:"2024-07-01", pos:"content", salary:18000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2024-10-01", pos:"content", salary:20000, note:"ผ่านทดลองงาน"}]},

  {id:"E08", name:"วรากร สุขเสมอ", nick:"กร", sex:"ชาย", birth:"1995-12-05",
   pos:"sa", type:"full", status:"active", startedAt:"2023-05-02", boss:"E11",
   edu:"วท.บ. เทคโนโลยีสารสนเทศ มหาวิทยาลัยราชภัฏเชียงใหม่",
   exp:["ผู้ทดสอบระบบ บริษัทซอฟต์แวร์ 2 ปี"],
   phone:"083-667-4410", email:"warakorn.s@example.com",
   address:"220 ต.แม่เหียะ อ.เมือง จ.เชียงใหม่ 50100",
   sos:{name:"นงลักษณ์ สุขเสมอ", rel:"มารดา", phone:"089-114-5523"},
   docs:["idcard","house","degree","photo","resume"],
   history:[{at:"2023-05-02", pos:"sa", salary:22000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2023-08-02", pos:"sa", salary:24000, note:"ผ่านทดลองงาน"},
            {at:"2025-01-01", pos:"sa", salary:27000, note:"ปรับประจำปี"}]},

  {id:"E09", name:"ธีรวัฒน์ ศรีสมบูรณ์", nick:"วัฒน์", sex:"ชาย", birth:"1994-08-22",
   pos:"media", type:"full", status:"active", startedAt:"2023-01-16", boss:"E11",
   edu:"บธ.บ. การตลาด มหาวิทยาลัยเชียงใหม่",
   exp:["Media planner เอเจนซี่ดิจิทัล 3 ปี"],
   phone:"084-229-7756", email:"teerawat.s@example.com",
   address:"61 ต.ฟ้าฮ่าม อ.เมือง จ.เชียงใหม่ 50000",
   sos:{name:"พรทิพย์ ศรีสมบูรณ์", rel:"ภรรยา", phone:"081-447-2230"},
   docs:["idcard","house","degree","photo","resume","license","cert"],
   history:[{at:"2023-01-16", pos:"media", salary:25000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2023-04-16", pos:"media", salary:27000, note:"ผ่านทดลองงาน"},
            {at:"2025-01-01", pos:"media", salary:30000, note:"ปรับประจำปี"}]},

  {id:"E10", name:"ชนิกานต์ วัฒนกุล", nick:"แนน", sex:"หญิง", birth:"1992-04-07",
   pos:"pm", type:"full", status:"active", startedAt:"2021-03-01", boss:"E11",
   edu:"บธ.บ. บริหารธุรกิจ มหาวิทยาลัยธรรมศาสตร์",
   exp:["Account Executive เอเจนซี่โฆษณา 4 ปี"],
   phone:"081-556-9902", email:"chanikan.w@example.com",
   address:"150/8 ต.สุเทพ อ.เมือง จ.เชียงใหม่ 50200",
   sos:{name:"ธนากร วัฒนกุล", rel:"สามี", phone:"086-119-4478"},
   docs:["idcard","house","degree","photo","resume","license"],
   history:[{at:"2021-03-01", pos:"pm", salary:28000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2021-06-01", pos:"pm", salary:30000, note:"ผ่านทดลองงาน"},
            {at:"2024-01-01", pos:"pm", salary:34000, note:"ปรับประจำปี"},
            {at:"2025-01-01", pos:"pm", salary:38000, note:"ปรับประจำปี"}]},

  {id:"E11", name:"ประเสริฐ มั่นคงดี", nick:"เสริฐ", sex:"ชาย", birth:"1985-10-19",
   pos:"gm", type:"full", status:"active", startedAt:"2019-05-01", boss:"",
   edu:"บธ.ม. บริหารธุรกิจ มหาวิทยาลัยเชียงใหม่",
   exp:["ผู้จัดการฝ่ายการตลาด บริษัทค้าปลีก 6 ปี"],
   phone:"081-889-2211", email:"prasert.m@example.com",
   address:"9/1 ต.ช้างคลาน อ.เมือง จ.เชียงใหม่ 50100",
   sos:{name:"มาลี มั่นคงดี", rel:"ภรรยา", phone:"089-556-1123"},
   docs:["idcard","house","degree","photo","resume","license","cert"],
   history:[{at:"2019-05-01", pos:"gm", salary:45000, note:"เริ่มงาน"},
            {at:"2024-01-01", pos:"gm", salary:52000, note:"ปรับประจำปี"}]},

  /* เจ้าของสั่ง 29 ก.ย. 2569 — อรอนงค์เป็นแค่ฝ่ายบุคคล งานบัญชีเป็นของ E19 */
  {id:"E12", name:"อรอนงค์ พรหมมา", nick:"อร", sex:"หญิง", birth:"1990-06-28",
   pos:"hr", type:"full", status:"active", startedAt:"2020-09-01", boss:"E11",
   edu:"บช.บ. การบัญชี มหาวิทยาลัยพายัพ",
   exp:["เจ้าหน้าที่บัญชี สำนักงานบัญชี 3 ปี"],
   phone:"088-224-3390", email:"ornanong.p@example.com",
   address:"33 ต.วัดเกต อ.เมือง จ.เชียงใหม่ 50000",
   sos:{name:"บุญส่ง พรหมมา", rel:"บิดา", phone:"081-330-2214"},
   docs:["idcard","house","degree","photo","resume","cert"],
   history:[{at:"2020-09-01", pos:"acc", salary:22000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2020-12-01", pos:"acc", salary:24000, note:"ผ่านทดลองงาน"},
            {at:"2025-01-01", pos:"hr", salary:29000, note:"ปรับประจำปี"}]},

  /* พนักงานบัญชีของบริษัท — วางบิล ออกใบเสร็จ ยื่นภาษีหัก ณ ที่จ่าย
     TODO: ⚠️ ชื่อและข้อมูลส่วนตัวเป็นข้อมูลสมมติ ต้องเปลี่ยนเป็นคนจริงก่อนใช้งาน */
  {id:"E19", name:"สุนิสา ทรัพย์มั่น", nick:"นิด", sex:"หญิง", birth:"1992-02-09",
   pos:"acc", type:"full", status:"active", startedAt:"2021-07-01", boss:"E11",
   edu:"บช.บ. การบัญชี มหาวิทยาลัยเชียงใหม่",
   exp:["เจ้าหน้าที่บัญชี สำนักงานบัญชี 4 ปี"],
   phone:"086-551-7742", email:"sunisa.s@example.com",
   address:"58/4 ต.ป่าแดด อ.เมือง จ.เชียงใหม่ 50100",
   sos:{name:"สมบัติ ทรัพย์มั่น", rel:"บิดา", phone:"081-993-2210"},
   docs:["idcard","house","degree","photo","resume"],
   history:[{at:"2021-07-01", pos:"acc", salary:21000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2021-10-01", pos:"acc", salary:23000, note:"ผ่านทดลองงาน"},
            {at:"2025-01-01", pos:"acc", salary:28000, note:"ปรับประจำปี"}]},

  /* พนักงานขายคนเดียวของบริษัท (ต้นแบบ dose-erp-maz/hr-employees.html) — ผู้ใช้บทบาทฝ่ายขาย */
  {id:"E18", name:"ชนัญชิดา ใจดี", nick:"ชญ", sex:"หญิง", birth:"1995-06-12",
   pos:"sales", type:"full", status:"active", startedAt:"2023-02-01", boss:"E11",
   edu:"บธ.บ. การตลาด มหาวิทยาลัยพายัพ",
   exp:["พนักงานขาย บริษัทโฆษณา 3 ปี"],
   phone:"089-556-1120", email:"chananchida.j@example.com",
   address:"55/9 ต.ช้างเผือก อ.เมือง จ.เชียงใหม่ 50300",
   sos:{name:"สมพร ใจดี", rel:"มารดา", phone:"089-556-1121"},
   docs:["idcard","house","degree","photo","resume"],
   history:[{at:"2023-02-01", pos:"sales", salary:18000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2023-05-01", pos:"sales", salary:20000, note:"ผ่านทดลองงาน"},
            {at:"2025-01-01", pos:"sales", salary:22000, note:"ปรับประจำปี"}]},

  {id:"E13", name:"ธนดล เกียรติศักดิ์", nick:"ดล", sex:"ชาย", birth:"1991-02-14",
   pos:"bd", type:"full", status:"active", startedAt:"2022-04-01", boss:"E11",
   edu:"บธ.บ. การจัดการ มหาวิทยาลัยเชียงใหม่",
   exp:["ผู้แทนขาย บริษัทซอฟต์แวร์ 4 ปี"],
   phone:"086-441-7789", email:"thanadol.k@example.com",
   address:"71/4 ต.หายยา อ.เมือง จ.เชียงใหม่ 50100",
   sos:{name:"สุนีย์ เกียรติศักดิ์", rel:"มารดา", phone:"084-119-8823"},
   docs:["idcard","house","degree","photo","resume","license"],
   history:[{at:"2022-04-01", pos:"bd", salary:24000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2022-07-01", pos:"bd", salary:26000, note:"ผ่านทดลองงาน"},
            {at:"2025-01-01", pos:"bd", salary:30000, note:"ปรับประจำปี"}]},

  {id:"E14", name:"ณัฐริกา ใจอารีย์", nick:"ริกา", sex:"หญิง", birth:"2003-01-20",
   pos:"graphic", type:"intern", status:"active", startedAt:"2026-06-01", boss:"E11",
   edu:"กำลังศึกษา ศป.บ. ออกแบบนิเทศศิลป์ มหาวิทยาลัยเชียงใหม่ ชั้นปีที่ 4",
   exp:[],
   phone:"092-556-1140", email:"nattarika.j@example.com",
   address:"18 ต.สุเทพ อ.เมือง จ.เชียงใหม่ 50200",
   sos:{name:"วีระ ใจอารีย์", rel:"บิดา", phone:"087-224-6612"},
   docs:["idcard","photo","resume"],
   history:[{at:"2026-06-01", pos:"graphic", salary:6000, note:"ฝึกงาน 4 เดือน"}]},

  {id:"E15", name:"บุญเรือน สายทอง", nick:"ป้าเรือน", sex:"หญิง", birth:"1974-07-03",
   pos:"maid", type:"full", status:"active", startedAt:"2019-08-01", boss:"E12",
   edu:"มัธยมศึกษาตอนต้น",
   exp:[],
   phone:"080-114-2290", email:"",
   address:"104 ต.ป่าตัน อ.เมือง จ.เชียงใหม่ 50300",
   sos:{name:"ประยูร สายทอง", rel:"สามี", phone:"080-114-2291"},
   docs:["idcard","house","photo"],
   history:[{at:"2019-08-01", pos:"maid", salary:11000, note:"เริ่มงาน"},
            {at:"2025-01-01", pos:"maid", salary:12500, note:"ปรับประจำปี"}]},

  {id:"E17", name:"ภัทรพล คำมูล", nick:"ต้น", sex:"ชาย", birth:"1999-10-08",
   pos:"website", type:"probat", status:"active", startedAt:"2026-07-15", boss:"E11",
   edu:"วท.บ. วิทยาการคอมพิวเตอร์ มหาวิทยาลัยราชภัฏเชียงใหม่",
   exp:["นักพัฒนาเว็บ ฟรีแลนซ์ 1 ปี"],
   phone:"091-224-8830", email:"pattarapon.k@example.com",
   address:"88 ต.ช้างเผือก อ.เมือง จ.เชียงใหม่ 50300",
   sos:{name:"สมหมาย คำมูล", rel:"บิดา", phone:"089-117-2245"},
   docs:["idcard","house","degree","photo","resume"],
   history:[{at:"2026-07-15", pos:"website", salary:19000, note:"เริ่มงาน ทดลองงาน"}]},

  {id:"E16", name:"สิทธิชัย รุ่งเรือง", nick:"ชัย", sex:"ชาย", birth:"1996-03-12",
   pos:"content", type:"full", status:"left", startedAt:"2023-03-01", leftAt:"2026-05-31",
   leftWhy:"ลาออก ย้ายกลับภูมิลำเนา", boss:"E11",
   edu:"นศ.บ. นิเทศศาสตร์ มหาวิทยาลัยราชภัฏเชียงใหม่",
   exp:["ครีเอทีฟคอนเทนต์ เอเจนซี่ 1 ปี"],
   phone:"089-441-0098", email:"sitthichai.r@example.com",
   address:"56 ต.สันกลาง อ.สันกำแพง จ.เชียงใหม่ 50130",
   sos:{name:"อารีย์ รุ่งเรือง", rel:"มารดา", phone:"081-556-3341"},
   docs:["idcard","house","degree","photo","resume"],
   history:[{at:"2023-03-01", pos:"content", salary:19000, note:"เริ่มงาน ทดลองงาน"},
            {at:"2023-06-01", pos:"content", salary:21000, note:"ผ่านทดลองงาน"}]}
];

/*
 * วันหยุดบริษัท — ใช้ตัดออกจากวันทำการของรอบ
 * อ่านจากหน้าวันหยุดบริษัทของผู้ดูแลระบบ (holidays.ts) ชุดเดียวกับใบลา โอที และปฏิทินทุกหน้า
 * เดิมฝ่ายบุคคลมีรายการวันหยุดของตัวเองแยกไว้ 3 วัน วันทำการของรอบจึงไม่ตรงกับหน้าอื่น
 */

/*
 * รอบเงินเดือนตัดวันที่ผู้ดูแลระบบตั้งไว้ (ค่าตั้งต้นวันที่ 25) รอบถัดไปเริ่มวันรุ่งขึ้น
 * รอบ "สิงหาคม 2569" จึงหมายถึง 26 ก.ค. 2569 ถึง 25 ส.ค. 2569
 *
 * อ่านผ่านฟังก์ชันทุกครั้ง ห้ามเก็บเป็นค่าคงที่ระดับไฟล์ — ผู้ดูแลแก้แล้วต้องมีผลทันทีทั้งระบบ
 *
 * วันจ่ายเงินเดือนคือ "สิ้นเดือน" ของเดือนนั้น (เจ้าของตัดสิน 6 ต.ค. 2569)
 */
export function hrCutDay() {
  return settings().schedule.payCutDay;
}

/** วันจ่ายเงินเดือนของรอบหนึ่ง — สิ้นเดือนของเดือนรอบนั้น เช่น รอบ "2026-08" จ่าย 31 ส.ค. 2569 */
export function paydayOf(month: string) {
  const [y, m] = month.split("-").map(Number);
  return isoOf(new Date(y, m, 0));
}

function pad2(n: number) {
  return (n < 10 ? "0" : "") + n;
}

function isoOf(d: Date) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** ช่วงวันหนึ่งช่วง — ปกติคือรอบเดือน แต่หน้าคำนวณเงินเดือนกำหนดเองได้ */
export type Cycle = { from: string; to: string };

/** ช่วงวันของรอบเดือนหนึ่ง — "2026-08" → 26 ก.ค. ถึง 25 ส.ค. */
export function hrCycle(month: string): Cycle {
  const [y, mo] = month.split("-").map(Number);
  const cut = hrCutDay();
  return {
    from: isoOf(new Date(y, mo - 2, cut + 1)),
    to: isoOf(new Date(y, mo - 1, cut)),
  };
}

/** ประวัติการเปิดรอบใหม่ — เก็บไว้ให้ตรวจย้อนได้ว่าใครเปิดและเพราะอะไร */
export type Reopen = { at: string; by: string; why: string };

/* พนักงานรายเดือนกับทดลองงานคิดคนละฐาน ปิดรอบจึงแยกกลุ่มกัน
   'week' = รอบจ่ายรายสัปดาห์ของพนักงานทดลองงาน (ค่าแรง+OT−สาย จ่ายศุกร์ถัดไป · ME-P15)
   'day'  = สรุปรอบเดือนของพนักงานทดลองงาน (ส่วนเพิ่ม: SS/เบี้ย/ปรับ) */
export type PayGroup = "month" | "day" | "week";

/** ชื่อกลุ่มการจ่าย ใช้ในหัวกล่องและป้ายสถานะของทุกหน้าในสายรอบเงินเดือน */
export const GROUP_LABEL: Record<PayGroup, string> = {
  month: "พนักงานรายเดือน",
  day: "ทดลองงาน สรุปเดือน",
  week: "ทดลองงาน รายสัปดาห์",
};

/** ยอดของคนหนึ่งที่บันทึกไว้ตอนปิดรอบ — ย้อนดูได้แม้เงินเดือนเปลี่ยนภายหลัง */
export type CycleLine = {
  id: string;
  name: string;
  pos: PosKey;
  base: number;
  ot: number;
  /** ค่าคอม ค่าตอบแทนพิเศษ เบี้ยเลี้ยง รวมรายได้ และรายการปรับปรุงพร้อมเหตุผล
      — รอบที่ปิดก่อนมีช่องเหล่านี้ไม่มีเก็บไว้ หน้าที่อ่านต้องถือว่าเป็น 0 */
  com?: number;
  inc?: number;
  allow?: number;
  gross?: number;
  adjust?: Adjust[];
  adj: number;
  ss: number;
  late: number;
  /** หักขาดงานและลาไม่รับค่าจ้าง — รอบที่ปิดก่อนมีช่องนี้ไม่มีเก็บไว้ ถือเป็น 0 */
  absentDays?: number;
  absent?: number;
  unpaidDays?: number;
  unpaid?: number;
  /** ค่าใช้จ่ายคืน (ใบเบิกที่อนุมัติแล้ว) — ไม่ใช่รายได้ ไม่คิดประกันสังคม บวกเข้ายอดสุทธิ · รอบเก่าไม่มี */
  reimb?: number;
  net: number;
  /** เฉพาะกลุ่มจ่ายรายวัน — วันที่มาทำงานและอัตราต่อวัน */
  days: number;
  rate: number;
};

/** ยอดรวมของกลุ่มหนึ่งในรอบหนึ่ง บันทึกตอนกดปิดรอบ ไม่ได้คำนวณใหม่ */
export type CycleSum = {
  n: number;
  base: number;
  ot: number;
  com: number;
  inc: number;
  allow: number;
  adj: number;
  ss: number;
  late: number;
  /** ค่าใช้จ่ายคืน (ใบเบิกที่อนุมัติแล้ว) — ไม่ใช่รายได้ ไม่คิดประกันสังคม บวกเข้ายอดสุทธิ · รอบเก่าไม่มี */
  reimb?: number;
  net: number;
  days: number;
  lines: CycleLine[];
};

export type Period = {
  month: string;
  closed: boolean;
  closedAt: string;
  closedBy: string;
  reopened: Reopen[];
  /** กลุ่มทดลองงานจ่ายรายวัน ปิดแยกจากกลุ่มรายเดือน */
  dayClosed: boolean;
  dayClosedAt: string;
  dayClosedBy: string;
  dayReopened: Reopen[];
  /** ยอดที่ปิดไว้ของแต่ละกลุ่ม — มีเฉพาะรอบเงินเดือน (payruns) */
  sum: CycleSum | null;
  daySum: CycleSum | null;
};

/*
 * ด่านเดียวกันทุกหน้า — "รอบของกลุ่มนี้ปิดแล้วหรือยัง" และ "ยอดที่บันทึกไว้ตอนปิด"
 * หน้าจอต้องถามผ่านสามตัวนี้ ห้ามอ่าน p.closed / p.daySum เองทีละที่
 * ไม่งั้นจะมีบางหน้าที่ลืมเช็คกลุ่มรายวัน แล้วแก้ตัวเลขของรอบที่ปิดไปแล้วได้ (HR-BR-03)
 */
export function closedIn(p: Period | undefined, group: PayGroup) {
  return Boolean(group === "day" ? p?.dayClosed : p?.closed);
}

/** ยอดของกลุ่มนี้ที่บันทึกไว้ ณ วันปิดรอบ — ไม่มี = รอบนี้ยังไม่ปิด (หรือเป็นรอบเก่าก่อนมีการเก็บยอด) */
export function sumIn(p: Period | undefined, group: PayGroup) {
  return (group === "day" ? p?.daySum : p?.sum) ?? null;
}

/** บรรทัดของคนหนึ่งในยอดที่ปิดไว้ — สลิปที่เผยแพร่แล้วต้องอ่านตัวนี้ ไม่ใช่คำนวณใหม่ */
export function lineIn(p: Period | undefined, group: PayGroup, id: string) {
  return sumIn(p, group)?.lines.find((x) => x.id === id) ?? null;
}

/** เติมค่าที่ขาดให้รอบที่เก็บไว้ก่อนมีการปิดแยกกลุ่ม (ข้อมูลเก่าใน localStorage) */
export function fillPeriod(p: Period): Period {
  return {
    ...p,
    reopened: p.reopened ?? [],
    dayClosed: p.dayClosed ?? false,
    dayClosedAt: p.dayClosedAt ?? "",
    dayClosedBy: p.dayClosedBy ?? "",
    dayReopened: p.dayReopened ?? [],
    sum: p.sum ?? null,
    daySum: p.daySum ?? null,
  };
}

export const HR_PERIOD: Period[] = [
  {month:"2026-07", closed:true,  closedAt:"2026-07-28", closedBy:"E12", reopened:[],
   dayClosed:true, dayClosedAt:"2026-07-28", dayClosedBy:"E12", dayReopened:[], sum:null, daySum:null},
  /* ปิดรอบเวลาแล้ว ยอดเงินเดือนจึงส่ง CEO อนุมัติได้ (ลำดับ ปิดรอบเวลา → คำนวณ → CEO อนุมัติ → ปิดรอบเงินเดือน)
     รายการผิดปกติของรอบนี้ HR ตรวจและบันทึกผลครบทุกรายการก่อนปิด */
  {month:"2026-08", closed:true, closedAt:"2026-08-27", closedBy:"E12", reopened:[],
   dayClosed:true, dayClosedAt:"2026-08-27", dayClosedBy:"E12", dayReopened:[], sum:null, daySum:null},
  {month:"2026-09", closed:false, closedAt:"", closedBy:"", reopened:[],
   dayClosed:false, dayClosedAt:"", dayClosedBy:"", dayReopened:[], sum:null, daySum:null}
];

export type LeaveKind = "personal" | "vacation" | "sick";

export const HR_LEAVE_LABEL: Record<LeaveKind, string> = {
  personal: "ลากิจ",
  vacation: "ลาพักร้อน",
  sick: "ลาป่วย",
};

export type OtKind = "after_work" | "holiday" | "public";

export const HR_OT_LABEL: Record<OtKind, string> = {
  after_work: "วันธรรมดา",
  holiday: "วันหยุดเสาร์อาทิตย์",
  public: "วันหยุดนักขัตฤกษ์",
};

/**
 * ประเภทโอทีที่ใช้คิดเงิน — ระบบเลือกอัตราจากวันที่เอง ผู้ยื่นไม่ต้องเลือก กันกรอกผิดอัตรา (ต้นแบบ otKindOf)
 * วันหยุดนักขัตฤกษ์ตามปฏิทินบริษัท 3 เท่า · เสาร์อาทิตย์ 2 เท่า · วันทำงาน 1.5 เท่า
 * วันทำงานธรรมดาใช้ประเภทที่บันทึกไว้ ยกเว้นบันทึกว่านักขัตฤกษ์แต่ปฏิทินไม่ใช่ → ลดเป็นวันหยุด (ตามต้นแบบ)
 */
export function otKindAt(o: { d: string; kind: OtKind }): OtKind {
  const k = otKindOf(o.d);
  if (k !== "weekday") return k;
  return o.kind === "public" ? "holiday" : o.kind;
}

/** รายการที่เครื่องบันทึกเวลาให้มาไม่ครบ ต้องให้ HR ตามจนได้คำตอบก่อนปิดรอบ */
export type IssueKind = "norecord" | "nopair";

export const HR_ISSUE_LABEL: Record<IssueKind, string> = {
  norecord: "ไม่มีการลงเวลาและไม่มีใบลา",
  nopair: "ลงเวลาเข้าแต่ไม่มีลงเวลาออก",
};

/* was = ค่าก่อนที่ HR แก้ เก็บไว้ให้เห็นว่าตัวเลขถูกแตะ ไม่ใช่ลบของเดิมทิ้ง
   no  = เลขที่ใบที่ทำให้เกิดแถวนี้ (LV-/OT-) — ใบเดียวกันมาถึงได้สองทาง
         (สโตร์ของบทบาท และคิวคำขอรายรหัส) ต้องนับครั้งเดียว จึงต้องเทียบเลขที่ก่อน
         ข้อมูลตั้งต้นของฝ่ายบุคคลไม่มีเลขที่ จึงเป็นช่องที่ว่างได้ */
export type LateRow = { d: string; min: number; was?: number };
/*
 * วันลาหนึ่งวันของคนหนึ่ง
 * hours = ชั่วโมงที่ลาจริงของวันนั้น (เอกสารฝ่ายบุคคล 30 ก.ย. 2569 ข้อ 3.1 — ลาไม่เต็มวันนับตามชั่วโมง)
 * ไม่มีค่า = ใช้ span เหมือนเดิม (เต็มวัน หรือครึ่งวัน)
 */
/* unpaid = วันลาประเภทที่ไม่รับค่าจ้าง หักทุกวัน
   over   = วันลาที่เกินสิทธิ์ของประเภทที่รับค่าจ้าง — นับเป็นขาดงาน (SRS 1.5 · ฐานข้อมูลรอบที่ 94)
   ลาคลอดส่วนที่เกินวันที่บริษัทจ่ายก็เข้ากอง over เพราะเป็นประเภทที่รับค่าจ้าง
   (เจ้าของตัดสิน 6 ต.ค. 2569 — ลาคลอดบริษัทจ่าย 45 วันแรก ที่เหลือประกันสังคมจ่าย) */
/* lt = ประเภทการลาตามใบจริง (ลาคลอด · ลาไม่รับค่าจ้าง ฯลฯ) — type เป็นกลุ่มสามกลุ่มของตารางเวลาทำงาน
   รายงานฝ่ายบุคคลต้องแยกลาคลอดกับลาไม่รับค่าจ้างออกมาให้เห็น (รายงานปัญหา HRM-P15) */
export type LeaveRow = { d: string; type: LeaveKind; lt?: string; span: "full" | "half"; hours?: number; no?: string; unpaid?: boolean; over?: boolean };
export type OtRow = { d: string; h: number; kind: OtKind; was?: number; no?: string };
/* absent = ฝ่ายบุคคลตรวจแล้วสรุปว่า "ขาดงานจริง" → หักเต็มวัน (เจ้าของตัดสิน 6 ต.ค. 2569)
   ไม่ติดธง = ตรวจแล้วมาทำงานจริง (ลืมตอกบัตร) ไม่หักเงิน */
export type IssueRow = { d: string; kind: IssueKind; note: string; absent?: boolean };

export type TimeRec = {
  late: LateRow[];
  leave: LeaveRow[];
  ot: OtRow[];
  issues: IssueRow[];
  /**
   * วันที่พนักงานแจ้งทำงานที่บ้านไว้ (เหตุฉุกเฉิน รอบที่ 127)
   * ไม่ใช่วันที่ต้องตาม แต่ฝ่ายบุคคลต้องเห็นว่าวันนั้นแจ้งอะไรไว้ (ATT-P24)
   */
  wfh?: { d: string; reason: string; note: string }[];
  /**
   * วันทำการที่มาทำงานจริง (yyyy-mm-dd) — มีตอกบัตรเข้า หรือฝ่ายบุคคลยืนยันว่ามาทำงานจริง
   * มีเฉพาะตอนต่อฐานข้อมูลแล้ว · ใช้คิดค่าจ้างรายวันให้ตรงกับที่ฐานข้อมูลคิด (ATT-P25)
   */
  worked?: string[];
};

/*
 * เวลาทำงานเก็บเป็นรายคน กรองตามช่วงวันของรอบ
 * ถ้าเก็บเป็นรายเดือนปฏิทินแทน วันที่ 26–31 จะตกรอบไปทั้งหมด
 *
 * E16 พ้นสภาพ 31 พ.ค. 2569 จึงไม่มีข้อมูล ระบบต้องไม่พังเมื่อไม่มีคีย์
 */
export const HR_TIME: Record<string, TimeRec> = {
  E01:{late:[{d:"2026-08-05",min:18}], leave:[],
       ot:[{d:"2026-07-16",h:4,kind:"after_work"},{d:"2026-08-18",h:3,kind:"after_work"}], issues:[]},
  E02:{late:[{d:"2026-07-07",min:15},{d:"2026-08-04",min:25},{d:"2026-08-20",min:12}],
       leave:[{d:"2026-08-24",type:"vacation",span:"full"},{d:"2026-08-25",type:"vacation",span:"full"}],
       ot:[], issues:[]},
  E03:{late:[], leave:[{d:"2026-07-20",type:"personal",span:"full"},{d:"2026-08-07",type:"sick",span:"full"}],
       ot:[{d:"2026-07-09",h:2,kind:"after_work"},{d:"2026-08-13",h:2.5,kind:"after_work"}],
       issues:[{d:"2026-08-19",kind:"nopair",note:"HR ตรวจแล้ว ลืมกดออก หัวหน้ายืนยันว่าอยู่ทำงานถึง 18:00"}]},
  E04:{late:[{d:"2026-08-11",min:9}], leave:[],
       ot:[{d:"2026-07-11",h:7,kind:"holiday"},{d:"2026-07-23",h:3,kind:"after_work"},{d:"2026-07-28",h:5,kind:"public"},
           {d:"2026-08-15",h:8,kind:"holiday"},{d:"2026-08-26",h:2,kind:"after_work"}],
       issues:[]},
  E05:{late:[{d:"2026-07-02",min:10}], leave:[{d:"2026-08-21",type:"personal",span:"half"}],
       ot:[], issues:[]},
  E06:{late:[{d:"2026-08-06",min:31}], leave:[{d:"2026-07-27",type:"sick",span:"full"}],
       ot:[{d:"2026-07-14",h:2.5,kind:"after_work"},{d:"2026-08-29",h:6,kind:"holiday"}],
       issues:[{d:"2026-08-27",kind:"norecord",note:""}]},
  E07:{late:[], leave:[], ot:[{d:"2026-08-20",h:2,kind:"after_work"}], issues:[]},
  E08:{late:[{d:"2026-08-03",min:14}], leave:[{d:"2026-08-10",type:"sick",span:"full"}],
       ot:[{d:"2026-07-21",h:1.5,kind:"after_work"}], issues:[]},
  E09:{late:[], leave:[],
       ot:[{d:"2026-07-08",h:3,kind:"after_work"},{d:"2026-08-14",h:3,kind:"after_work"}], issues:[]},
  E10:{late:[{d:"2026-08-17",min:7}], leave:[{d:"2026-08-31",type:"personal",span:"full"}],
       ot:[{d:"2026-07-15",h:2,kind:"after_work"}],
       issues:[{d:"2026-08-05",kind:"nopair",note:"ลืมกดออก ยืนยันกับหัวหน้าแล้วว่าอยู่ถึง 18:00"}]},
  E11:{late:[], leave:[], ot:[], issues:[]},
  E12:{late:[], leave:[{d:"2026-08-28",type:"personal",span:"full"}], ot:[], issues:[]},
  E13:{late:[{d:"2026-07-06",min:8},{d:"2026-08-18",min:20}], leave:[], ot:[], issues:[]},
  E14:{late:[{d:"2026-08-06",min:11},{d:"2026-08-13",min:16}], leave:[], ot:[], issues:[]},
  E15:{late:[], leave:[], ot:[], issues:[]},
  E17:{late:[{d:"2026-08-12",min:0}], leave:[],
       ot:[], issues:[{d:"2026-08-20",kind:"norecord",note:"HR ตรวจแล้ว ลืมตอกบัตร หัวหน้ายืนยันว่ามาทำงาน"}]}
};

/*
 * ฐานการคำนวณเงินเดือน
 *
 * BR-01 ค่าล่วงเวลา = (เงินเดือน / 30 / 8) x 1.5 วันธรรมดา และ x 2 วันหยุด
 * BR-04 ประกันสังคม 5% ของเงินเดือนฐาน ไม่รวมค่าล่วงเวลาและไม่เกินเพดานของปีนั้น
 * BR-06 อัตราและเพดานอยู่ในตารางตั้งค่า ไม่ hard code ทีละที่
 * BR-07 ต้องปิดรอบเวลาทำงานก่อนถึงคำนวณเงินเดือนได้
 *
 * TODO: ⚠️ มาสายและขาดงานมีผลต่อการหักเงินหรือไม่ ยังไม่มีคำตอบ จึงยังไม่หักในหน้านี้
 * TODO: ⚠️ Commission คิดจากยอดที่ปิดการขายได้ หรือยอดที่ลูกค้าชำระแล้ว ยังไม่มีคำตอบ
 * ภาษีหัก ณ ที่จ่ายของพนักงาน — ไม่ทำในระบบ สำนักงานบัญชีภายนอกเป็นคนยื่น (เจ้าของยืนยัน 17 พ.ย. 2569)
 *   ทดลองงานก็หักประกันสังคม 5% เหมือนพนักงานประจำ และไม่มีการหัก 3% ใด ๆ
 */
/*
 * อัตราโอที (เท่าของค่าจ้างรายชั่วโมง) — ผู้ดูแลระบบตั้งได้ที่ /admin/rates
 * ส่งวันที่มาด้วย = ใช้อัตราที่มีผล ณ วันนั้น (ค่าใหม่มีวันเริ่มใช้ · Full Proposal M5)
 * ไม่ส่ง = อัตราที่ใช้อยู่วันนี้
 */
export const hrOtRate = (on?: string): Record<OtKind, number> => {
  const r = on ? ratesOn(on) : settings().rates;
  return { after_work: r.otAfterWork, holiday: r.otHoliday, public: r.otPublic };
};
/* ชั่วโมงต่อวันคิดจากเวลาทำงานที่ผู้ดูแลระบบตั้ง (หักพักกลางวันแล้ว) — ปรับกะแล้วค่าจ้างรายชั่วโมงตามเอง */
export const HR_OT_DIVISOR = {
  days: 30,
  get hours() {
    const min = minutesOfDay(WORK_SCHEDULE.end) - minutesOfDay(WORK_SCHEDULE.start) - WORK_SCHEDULE.breakMinutes;
    return min > 0 ? min / 60 : 8;
  },
};
/** ประกันสังคม (สัดส่วน เช่น 0.05) — ผู้ดูแลระบบตั้งเป็นเปอร์เซ็นต์ที่ /admin/rates */
export const hrSsRate = (on?: string) => (on ? ratesOn(on) : settings().rates).socialSecurity / 100;

/** เพดานประกันสังคมเปลี่ยนตามปี — เก็บเป็นช่วงปีที่มีผล ไม่ใช่ค่าเดียว */
/** ค่าตั้งต้นของเพดานประกันสังคม — ค่าที่ใช้จริงอ่านผ่าน ssCeilings() (ตั้งได้ที่ /admin/rates) */
export const HR_SS_CEILING: SsCeiling[] =
  [
  {from:2569, to:2571, ceiling:17500, max:875, floor:1650},
  {from:2572, to:2574, ceiling:20000, max:1000, floor:1650},
  {from:2575, to:9999, ceiling:23000, max:1150, floor:1650}
];

/**
 * อัตราค่าคอมมิชชั่นตามตำแหน่ง (ERD commission_rate, HR-BR-08) — ตำแหน่งที่ไม่อยู่ในนี้ไม่ได้รับ
 * ฝ่ายขายอ่านจากอัตราที่ผู้ดูแลระบบตั้ง (/admin/rates ค่าตั้งต้น 5%) · PM 2.5% ของยอดที่ลูกค้าจ่าย
 */
export const hrCommission = (on?: string): Partial<Record<PosKey, number>> => {
  const r = on ? ratesOn(on) : settings().rates;
  return { sales: r.commission / 100, pm: r.commissionPm / 100 };
};

/*
 * BR-09 ฐานคิดค่าคอมมิชชั่น (ต้นแบบ hr-payroll.html) — อ่านจากงานจริงของฝ่ายอื่น ไม่กรอกตัวเลขเอง
 *   Sales = มูลค่าดีลที่ปิดการขายได้ในรอบนั้น ดีลที่ยกเลิกไม่นับ
 *   PM         = ยอดที่ลูกค้าจ่ายจริงในรอบนั้น (ใบเสร็จ) ของโปรเจคที่ตนดูแล
 * hr-link.ts เป็นคนรวบรวมจากสโตร์ขาย บัญชี และ PM แล้วส่งเข้ามา — ไฟล์นี้ไม่อ่านสโตร์ของฝ่ายอื่นเอง
 * ผู้ขายของดีลคือ Deal.seller (บันทึกตอนปิดการขาย) หรือผู้ดูแลลูกค้าสำหรับดีลเก่า — ชื่อที่ไม่อยู่ในทะเบียนไม่นับให้ใคร
 */
export type ComSource = {
  sales: { emp: string; date: string; total: number }[];
  paid: { emp: string; date: string; total: number }[];
  /**
   * ใบเบิกค่าใช้จ่ายที่อนุมัติแล้ว (วันที่อนุมัติ) — จ่ายคืนพร้อมเงินเดือนเป็นบรรทัด "ค่าใช้จ่ายคืน"
   * อนุมัติภายในวันตัดรอบ (25) เข้างวดนั้น หลังจากนั้นเข้างวดถัดไป = วันที่อนุมัติตกอยู่ในช่วงวันของรอบไหน
   */
  /**
   * ค่าคอมที่ผู้จัดการทั่วไปอนุมัติแล้ว คีย์ "รหัสพนักงาน|งวดที่จ่าย" (รอบที่ 238)
   * มีค่าแล้วถือเป็นตัวจริงแทนการคิดจากฐาน เพราะเงินต้องตรงกับที่อนุมัติ
   */
  approvedCom?: Record<string, number>;
  /* no/label = เลขที่ใบเบิกและชื่อรายการ ใช้แสดงในหัวข้อ "ค่าใช้จ่ายคืน" ของหน้าคำนวณเงินเดือน (ต้นแบบ) */
  reimb?: { emp: string; date: string; total: number; paidIn?: string; role?: Role; claim?: string; no?: string; label?: string }[];
};

/**
 * ใบเบิกที่จ่ายคืนในรอบนี้ของคนหนึ่ง
 * จ่ายแล้ว (paidIn) = นับเฉพาะรอบที่จ่าย · ยังไม่จ่าย = นับในรอบที่ยังไม่ปิดรอบแรกที่วันอนุมัติไม่เกินวันตัดรอบ
 * ใบที่อนุมัติหลังวันตัดรอบจึงเข้างวดถัดไป และใบที่ค้างจ่ายไม่หล่นหาย (ERD HR-BR-18)
 */
export function reimbItems(e: Employee, c: Cycle, src?: ComSource) {
  const month = monthKeyOf(c);
  return (src?.reimb ?? []).filter(
    (x) => x.emp === e.id && (x.paidIn ? x.paidIn === month : x.date <= c.to),
  );
}

export function reimbIn(e: Employee, c: Cycle, src?: ComSource) {
  return reimbItems(e, c, src).reduce((a, x) => a + x.total, 0);
}

/** ที่มาของยอดตามตำแหน่ง — แสดงในรายละเอียดการคำนวณ */
export const COMMISSION_SOURCE: Partial<Record<PosKey, string>> = {
  sales: "ดีลที่ปิดการขายได้ในรอบนี้",
  pm: "ยอดที่ลูกค้าจ่ายจริงในรอบนี้ ของโปรเจคที่ดูแล",
};

/** ยอดที่ GM อนุมัติให้จ่ายในงวดนี้ — ไม่มีคือยังไม่มีรายการอนุมัติของงวดนี้ */
export function approvedComIn(e: Employee, c: Cycle, src?: ComSource) {
  return src?.approvedCom?.[`${e.id}|${monthKeyOf(c)}`];
}

export function commissionBase(e: Employee, c: Cycle, src?: ComSource) {
  if (!src) return 0;
  const list = e.pos === "sales" ? src.sales : e.pos === "pm" ? src.paid : [];
  return list
    .filter((x) => x.emp === e.id && x.date >= c.from && x.date <= c.to)
    .reduce((a, x) => a + x.total, 0);
}

/** รายการปรับปรุงด้วยมือ — ต้องมีเหตุผลกำกับทุกครั้ง (BR-03) */
export type Adjust = { amt: number; why: string };

export type Extra = { incentive: number; allowance: number; adjust: Adjust[] };

/*
 * ค่าที่ไม่มีสูตร — CEO เป็นผู้พิจารณา HR กรอกตาม
 * รายการปรับปรุงด้วยมือต้องมีเหตุผลกำกับ เพื่อให้ตรวจย้อนได้ว่าไม่ใช่การพิมพ์ผิด
 */
export const HR_EXTRA: Record<string, Record<string, Extra>> = {
  "2026-07": {
    E11:{incentive:8000,  allowance:5000, adjust:[]},
    E10:{incentive:4000,  allowance:3000, adjust:[]},
    E12:{incentive:2000,  allowance:2000, adjust:[]},
    E01:{incentive:0,     allowance:1500, adjust:[]},
    E04:{incentive:3000,  allowance:0,    adjust:[]}
  },
  "2026-08": {
    E11:{incentive:8000,  allowance:5000, adjust:[]},
    E10:{incentive:5000,  allowance:3000, adjust:[]},
    E12:{incentive:2000,  allowance:2000, adjust:[]}
  }
};

export const HR_PAYRUN: Period[] = [
  {month:"2026-07", closed:true, closedAt:"2026-07-29", closedBy:"E12", reopened:[],
   dayClosed:true, dayClosedAt:"2026-07-29", dayClosedBy:"E12", dayReopened:[], sum:null, daySum:null}
];

export type Slip = {
  month: string;
  published: boolean;
  madeAt: string;
  publishedAt: string;
  by: string;
  /** กลุ่มจ่ายรายวัน ออกสลิปและเผยแพร่แยกจากกลุ่มรายเดือน */
  dayMadeAt: string;
  dayPublished: boolean;
  dayPublishedAt: string;
  dayBy: string;
  dayUnpublished: Reopen[];
  /** นับครั้งที่พนักงานเปิดดูและดาวน์โหลด — บันทึกประวัติการเข้าถึง (BR-05) */
  views: Record<string, number>;
  downloads: Record<string, number>;
  unpublished: Reopen[];
};

/* รอบ ก.ค. 2569 ปิดและเผยแพร่ไว้แล้วตามต้นแบบ พนักงานจึงมีสลิปให้เปิดดูตั้งแต่แรก */
export const HR_PAYSLIP: Slip[] = [
  {month:"2026-07", published:true, madeAt:"2026-07-30", publishedAt:"2026-07-31", by:"E12",
   dayMadeAt:"2026-07-30", dayPublished:true, dayPublishedAt:"2026-07-31", dayBy:"E12",
   dayUnpublished:[], views:{}, downloads:{}, unpublished:[]}
];

/** เติมค่าที่ขาดให้สลิปที่เก็บไว้ก่อนแยกกลุ่ม (ข้อมูลเก่าใน localStorage) */
export function fillSlip(sp: Slip): Slip {
  return {
    ...sp,
    unpublished: sp.unpublished ?? [],
    dayMadeAt: sp.dayMadeAt ?? "",
    dayPublished: sp.dayPublished ?? false,
    dayPublishedAt: sp.dayPublishedAt ?? "",
    dayBy: sp.dayBy ?? "",
    dayUnpublished: sp.dayUnpublished ?? [],
  };
}

/*
 * ใบลาของนักศึกษาฝึกงาน — ฝ่ายบุคคลเป็นผู้อนุมัติเอง (ต้นแบบ hr-dashboard.html)
 * นักศึกษาฝึกงานไม่มีบัญชีเข้าระบบ ใบจึงอยู่ในสโตร์ของฝ่ายบุคคล ไม่ได้อยู่ในใบลาของบทบาทใด
 * TODO: ของจริงอยู่ที่ leave_request (approver_role = hr สำหรับพนักงานประเภทฝึกงาน)
 */
export type InternLeave = {
  id: string;
  emp: string;
  lt: LeaveKind;
  from: string;
  to: string;
  days: number;
  note: string;
  at: string;
  status: "pending" | "approved" | "rejected";
  by?: string;
  decidedAt?: string;
};

export const HR_INTERN_LEAVE: InternLeave[] = [
  {id:"LV-2569-0016", emp:"E14", lt:"personal", from:"2026-09-11", to:"2026-09-11", days:1,
   note:"ไปสอบที่มหาวิทยาลัย", at:"2026-09-08 09:15", status:"pending"},
  {id:"LV-2569-0017", emp:"E14", lt:"sick", from:"2026-09-02", to:"2026-09-02", days:1,
   note:"เป็นไข้", at:"2026-09-02 08:05", status:"approved", by:"E12", decidedAt:"2026-09-02 08:40"},
];

/*
 * CEO อนุมัติยอดเงินเดือนก่อน ฝ่ายบุคคลจึงปิดรอบได้ (ต้นแบบ hr-payroll.html / ceo-approvals.html)
 * แยกตามรอบและกลุ่มการจ่าย — draft ยังไม่ส่ง · waiting รอ CEO · approved อนุมัติแล้ว · rejected ตีกลับ
 * ยอดที่ส่ง (คน / สุทธิ / ประกันสังคม) เก็บไว้ ณ ตอนส่ง CEO จะได้เห็นตัวเลขเดียวกับที่ฝ่ายบุคคลส่งมา
 * TODO: ของจริงอยู่ที่ payroll_approval (month, group, status, decided_by, decided_at, reason)
 */
export type PayApproval = {
  status: "draft" | "waiting" | "approved" | "rejected";
  people?: number;
  net?: number;
  /** ประกันสังคมส่วนลูกจ้าง — นำส่งจริงคือสองเท่า (รวมส่วนบริษัท) */
  ss?: number;
  sentBy?: string;
  sentAt?: string;
  by?: string;
  at?: string;
  reason?: string;
  /** เหตุที่ระบบยกเลิกการส่งเอง (ยอดเปลี่ยนหลังส่ง หรือเปิดรอบกลับ) — ต้องบอกฝ่ายบุคคล (HRM-P12) */
  voidWhy?: string;
};

export const payApproveKey = (month: string, group: PayGroup) => `${month}|${group}`;

/*
 * ⚠️ ห้ามใส่ตัวเลขยอดไว้ในชุดตั้งต้น (ผู้ใช้กำหนด 23 ก.ย. 2569)
 * ต้นแบบ ceo-approvals.html มียอดเขียนตายไว้ (421,853.25 / 9,200) ซึ่งไม่ใช่ยอดที่หน้าคำนวณเงินเดือนคิดได้
 * CEO อนุมัติเลขหนึ่งแล้วจ่ายอีกเลขหนึ่ง = การอนุมัติไม่มีความหมาย
 * หน้า /ceo/approvals จึงอ่านยอดจากผลการคำนวณของรอบตรง ๆ ไม่มียอดของตัวเอง
 * ช่อง people/net/ss ที่นี่เป็น "ยอด ณ ตอนที่ฝ่ายบุคคลกดส่ง" ไว้ตรวจว่าตัวเลขขยับหลังส่งหรือยังเท่านั้น
 */
export const HR_PAYAPPROVE: Record<string, PayApproval> = {
  "2026-07|month": {status:"approved", by:"CEO", at:"2026-07-29 09:10"},
  "2026-07|day": {status:"approved", by:"CEO", at:"2026-07-29 09:10"},
  /* ต้นแบบ ceo-approvals.html CEO_PAYROLL — รอ CEO อนุมัติ (ยอดอ่านจากรอบ ไม่เก็บไว้ที่นี่) */
  "2026-08|month": {status:"waiting", sentBy:"E12", sentAt:"2026-09-08 16:20"},
  "2026-08|day": {status:"waiting", sentBy:"E12", sentAt:"2026-09-08 16:22"},
};

export function payApproval(all: Record<string, PayApproval>, month: string, group: PayGroup) {
  return all[payApproveKey(month, group)] ?? { status: "draft" as const };
}

// ─── การคำนวณ ─────────────────────────────────────────────────────

function parseDate(s: string) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function daysApart(from: string, to: string) {
  return Math.round((parseDate(to).getTime() - parseDate(from).getTime()) / 86400000);
}

export function empOf(list: Employee[], id: string) {
  return list.find((e) => e.id === id);
}

/**
 * วันทำการในช่วงหนึ่ง — จันทร์ถึงศุกร์ที่ไม่ใช่วันหยุดบริษัท
 *
 * ทุกฟังก์ชันด้านล่างคิดจาก "ช่วงวัน" ไม่ใช่ "ชื่อเดือน"
 * เพราะรอบเงินเดือนคร่อมสองเดือนปฏิทินอยู่แล้ว และหน้าคำนวณเงินเดือน
 * ยังเปิดให้กำหนดช่วงเองเพื่อดูตัวเลขย้อนหลังได้ด้วย
 * ตัวที่รับชื่อเดือนเป็นเพียงทางลัดที่แปลงเป็นช่วงวันให้ก่อน
 */
export function workdaysIn(c: Cycle) {
  const end = parseDate(c.to);
  const out: string[] = [];
  for (let d = parseDate(c.from); d <= end; d.setDate(d.getDate() + 1)) {
    const w = d.getDay();
    if (w !== 0 && w !== 6 && !holidays()[isoOf(d)]) out.push(isoOf(d));
  }
  return out;
}

export function workdays(month: string) {
  return workdaysIn(hrCycle(month));
}

/**
 * วันทำการที่คนนี้อยู่จริงในช่วง
 * เข้าใหม่กลางรอบหรือลาออกกลางรอบ นับเฉพาะช่วงที่ยังอยู่ (HR-05 S-3)
 */
export function daysOfIn(e: Employee, c: Cycle) {
  return workdaysIn(c).filter((d) => {
    if (d < e.startedAt) return false;
    if (e.leftAt && d > e.leftAt) return false;
    return true;
  });
}

export function daysOf(e: Employee, month: string) {
  return daysOfIn(e, hrCycle(month));
}

/** อยู่ในช่วงนี้ไหม — คนที่ยังไม่เข้าหรือออกไปแล้วไม่ต้องแสดง */
export function inRange(e: Employee, c: Cycle) {
  if (e.startedAt > c.to) return false;
  if (e.leftAt && e.leftAt < c.from) return false;
  return true;
}

/**
 * คนที่มีค่าจ้างในระบบ — นักศึกษาฝึกงานไม่มีค่าจ้างและไม่มีสลิป
 * (เอกสารฝ่ายบุคคล 30 ก.ย. 2569 · เจ้าของยืนยัน) ยังอยู่ในทะเบียนและต้องลงเวลาตามปกติ
 */
export function isPaid(e: Employee) {
  return e.type !== "intern";
}

export function inPeriod(e: Employee, month: string) {
  return inRange(e, hrCycle(month));
}

/** ตัดเฉพาะรายการที่อยู่ในช่วงวันที่กำหนด */
export function recInRange(
  time: Record<string, TimeRec>,
  id: string,
  c: Cycle,
): TimeRec {
  const r = time[id] ?? { late: [], leave: [], ot: [], issues: [] };
  const on = <T extends { d: string }>(x: T) => x.d >= c.from && x.d <= c.to;
  return {
    late: r.late.filter(on),
    leave: r.leave.filter(on),
    ot: r.ot.filter(on),
    issues: r.issues.filter(on),
    /* วันที่มาทำงานจริงต้องถูกตัดตามช่วงรอบเหมือนช่องอื่น (ATT-P25) */
    ...(r.worked ? { worked: r.worked.filter((d) => d >= c.from && d <= c.to) } : {}),
    /* วันที่แจ้งทำงานที่บ้าน ก็ต้องตัดตามช่วงรอบ ไม่งั้นกล่องรายวันไม่เห็นเลย (ATT-P24) */
    ...(r.wfh ? { wfh: r.wfh.filter(on) } : {}),
  };
}

export function recIn(time: Record<string, TimeRec>, id: string, month: string) {
  return recInRange(time, id, hrCycle(month));
}

export function lateMin(r: TimeRec) {
  return r.late.reduce((a, x) => a + x.min, 0);
}

/** ลาครึ่งวันนับเป็น 0.5 วัน */
export function leaveDays(r: TimeRec) {
  return r.leave.reduce((a, x) => a + (x.span === "half" ? 0.5 : 1), 0);
}

export function otHours(r: TimeRec, kind?: OtKind) {
  return r.ot.filter((x) => !kind || x.kind === kind).reduce((a, x) => a + x.h, 0);
}

/** รายการที่ยังไม่มีคำอธิบาย — ค้างอยู่เท่ากับปิดรอบไม่ได้ */
export function openIssues(r: TimeRec) {
  return r.issues.filter((x) => !x.note);
}

/** เงินเดือนตามสัญญา ณ วันสุดท้ายของช่วง — ขึ้นเงินกลางรอบไม่ย้อนหลัง */
export function baseSalaryIn(e: Employee, c: Cycle) {
  let sal = 0;
  for (const h of e.history) if (h.at <= c.to) sal = h.salary;
  return sal;
}

export function baseSalary(e: Employee, month: string) {
  return baseSalaryIn(e, hrCycle(month));
}

/** สัดส่วนวันที่อยู่จริงในช่วง — เข้าใหม่หรือลาออกกลางรอบจ่ายตามสัดส่วน */
export function prorateIn(e: Employee, c: Cycle) {
  const total = daysApart(c.from, c.to) + 1;
  const from = e.startedAt > c.from ? e.startedAt : c.from;
  const to = e.leftAt && e.leftAt < c.to ? e.leftAt : c.to;
  const days = Math.max(0, daysApart(from, to) + 1);
  return { days, total, ratio: days / total };
}

export function prorate(e: Employee, month: string) {
  return prorateIn(e, hrCycle(month));
}

export function hourly(base: number) {
  return base / HR_OT_DIVISOR.days / HR_OT_DIVISOR.hours;
}

/** เพดานประกันสังคมของปีที่วันสุดท้ายของช่วงตกอยู่ — ฝ่ายบุคคลตั้งช่วงปีล่วงหน้าได้ที่ /admin/rates */
export function ceilingOf(monthOrDate: string) {
  const year = Number(monthOrDate.split("-")[0]) + 543;
  const list = ssCeilings();
  return list.find((c) => year >= c.from && year <= c.to) ?? list[list.length - 1];
}

/** ช่วงเพดานประกันสังคมทั้งหมด เรียงตามปี */
export function ssCeilings() {
  const list = settings().ssCeiling;
  return [...(list.length ? list : HR_SS_CEILING)].sort((a, b) => a.from - b.from);
}

/**
 * ฐานค่าจ้างที่ใช้คิดเงินสมทบประกันสังคม — ไม่ต่ำกว่าขั้นต่ำ ไม่เกินเพดานของงวดนั้น
 * ตรงกับ public.ss_base_on ในฐานข้อมูล (รอบที่ 291)
 * ไม่มีค่าจ้างในงวดนั้นเลยไม่ต้องส่งเงินสมทบ จึงไม่ดันขึ้นขั้นต่ำ
 */
export function ssBaseOf(wage: number, monthOrDate: string) {
  if (!(wage > 0)) return 0;
  const c = ceilingOf(monthOrDate);
  return Math.min(Math.max(wage, c.floor ?? SS_FLOOR_DEFAULT), c.ceiling);
}

/**
 * เงินสมทบประกันสังคมของงวดนั้น (ลูกจ้างจ่ายเท่าไร) — ปัดเป็นบาท
 *
 * เจ้าของสั่ง 11 ธ.ค. 2569 (#53 ข้อ 4) ว่าปัดเป็นบาท เดิมปัดสองตำแหน่ง
 * เงินเดือน 9,999 เคยได้ 499.95 ตอนนี้ได้ 500
 * ตรงกับ public.ss_amount_on ในฐานข้อมูล (รอบที่ 308) สลิปกับหน้าคำนวณจึงได้ตัวเลขเดียวกัน
 */
export function ssAmountOf(wage: number, monthOrDate: string) {
  return Math.round(ssBaseOf(wage, monthOrDate) * hrSsRate(monthOrDate));
}

export function extraOf(all: Record<string, Record<string, Extra>>, id: string, month: string) {
  return all[month]?.[id] ?? { incentive: 0, allowance: 0, adjust: [] };
}

function round2(v: number) {
  return Math.round(v * 100) / 100;
}

/** พนักงานทดลองงานจ่ายค่าจ้างรายวันตามวันที่มาทำงานจริง ไม่ใช่เงินเดือนหารสัดส่วน (ตามต้นแบบ) */
export function isDaily(e: Employee) {
  return e.type === "probat";
}

/**
 * อัตราค่าจ้างรายวันของพนักงานทดลองงาน
 * = ฐานเงินเดือน ÷ จำนวนวันทำงานต่อเดือน (เอกสารฝ่ายบุคคล 30 ก.ย. 2569 ข้อ 1.2 — หารด้วย 22 วัน)
 * ตัวหารตั้งได้ที่ตั้งค่าระบบ ไม่ใช่ค่าตายตัวในโปรแกรม
 */
export function dailyRateIn(e: Employee, c: Cycle) {
  return baseSalaryIn(e, c) / (ratesOn(c.to).workDaysPerMonth || 22);
}

/**
 * วันที่มาทำงานจริงในช่วง = วันทำการที่ยังอยู่ หักวันลา
 * ส่ง today มาเพื่อตัดวันในอนาคตทิ้ง — ไม่งั้นจะกลายเป็นจ่ายค่าจ้างวันที่ยังไม่ได้มาทำงาน
 * ไม่ส่ง (รอบที่ปิดไปแล้ว) นับทั้งรอบ
 */
export function workedDaysIn(
  e: Employee,
  c: Cycle,
  time: Record<string, TimeRec>,
  today?: string,
) {
  const upTo = (d: string) => !today || d <= today;
  const days = daysOfIn(e, c).filter(upTo).length;
  /*
   * ลาไม่เต็มวันหักตามชั่วโมงจริง (เอกสารฝ่ายบุคคล 30 ก.ย. 2569 ข้อ 3.1)
   * เช่น ลากิจ 09:00–12:00 = 3 ชั่วโมง = 3/8 ของวัน ไม่ใช่ครึ่งวันเหมาะ ๆ
   * ใบเก่าที่ไม่ได้เก็บชั่วโมงไว้ ยังใช้ครึ่งวัน = 0.5 เหมือนเดิม
   */
  const leave = recInRange(time, e.id, c)
    .leave.filter((x) => upTo(x.d))
    .reduce(
      (a, x) => a + (x.hours != null ? Math.min(1, x.hours / HR_OT_DIVISOR.hours) : x.span === "half" ? 0.5 : 1),
      0,
    );
  /* วันที่ฝ่ายบุคคลสรุปว่า "ขาดงานจริง" ไม่นับเป็นวันที่มาทำงาน
     (เอกสารสอบถามเพิ่มเติมฝ่ายบุคคล ข้อ 1.5 — ทดลองงานได้ค่าจ้างเฉพาะวันที่มางาน)
     เดิมไม่หักเลย และ absentDeduction ก็ข้ามคนจ่ายรายวันไป วันขาดของทดลองงานจึงได้เงินเต็ม */
  const absent = recInRange(time, e.id, c).issues.filter((x) => x.absent && upTo(x.d)).length;

  /*
   * ต่อฐานข้อมูลแล้วนับ "วันที่มาทำงานจริง" ให้ตรงกับที่ฐานข้อมูลใช้คิดเงิน
   * คือวันที่มีตอกบัตรเข้า บวกวันที่ฝ่ายบุคคลยืนยันว่ามาทำงานจริง (เจ้าของเลือก 2 ธ.ค. 2569)
   * ของเดิมนับวันตามปฏิทินแล้วหักลา/ขาดงาน สองฝั่งจึงไม่ตรงกัน (รายงานปัญหา ATT-P25)
   */
  const rec = recInRange(time, e.id, c);
  if (rec.worked) {
    const came = new Set(rec.worked.filter(upTo));
    const whole = new Set(
      rec.leave.filter((x) => upTo(x.d) && x.hours == null && x.span !== "half").map((x) => x.d),
    );
    /* วันที่ลาเต็มวันไม่นับเป็นวันมาทำงาน ส่วนลาไม่เต็มวันหักเป็นสัดส่วนเหมือนเดิม */
    const part = rec.leave
      .filter((x) => upTo(x.d) && !whole.has(x.d) && came.has(x.d))
      .reduce((a, x) => a + (x.hours != null ? Math.min(1, x.hours / HR_OT_DIVISOR.hours) : 0.5), 0);
    const n = [...came].filter((d) => !whole.has(d)).length;
    return round2(Math.max(0, n - part));
  }
  return round2(Math.max(0, days - leave - absent));
}

export type PaySlipCalc = {
  base: number;
  ot: number;
  com: number;
  inc: number;
  allow: number;
  adj: number;
  ss: number;
  /** นาทีสายรวมในรอบ และนาทีที่ถูกหักจริง (หลังหักนาทีที่อนุโลม) */
  lateMin: number;
  lateChargedMin: number;
  /** เงินที่หักเพราะมาสาย — 0 ถ้าผู้ดูแลระบบปิดการหัก */
  late: number;
  /** วันที่ขาดงานโดยไม่มีใบลา และเงินที่หัก (เจ้าของตัดสิน 6 ต.ค. 2569 — หักเต็มวันตามค่าจ้างรายวัน) */
  absentDays: number;
  absent: number;
  /** วันลาที่ไม่ได้ค่าจ้าง (เกินสิทธิ์ · ลาคลอดเกินที่บริษัทจ่าย) และเงินที่หัก */
  unpaidDays: number;
  unpaid: number;
  gross: number;
  /** ค่าใช้จ่ายคืน — อยู่นอกรายได้ (ไม่รวมใน gross ไม่คิดประกันสังคม) แต่รวมในยอดสุทธิ */
  reimb: number;
  net: number;
};

/**
 * ยอดที่บันทึกไว้ตอนปิดรอบของคนหนึ่ง → รูปแบบเดียวกับผลการคำนวณสด
 *
 * สลิปและตารางของรอบที่ปิดแล้วต้องอ่านตัวเลขชุดนี้ ไม่ใช่คิดใหม่ (HR-BR-03)
 * ไม่งั้นเงินเดือนที่ขึ้นภายหลังจะย้อนไปเปลี่ยนสลิปที่เผยแพร่ไปแล้วเงียบ ๆ
 * รอบเก่าที่ยังไม่มีช่องค่าคอม/ค่าตอบแทนพิเศษถือเป็น 0 ตามหมายเหตุที่หัว CycleLine
 * นาทีที่มาสายไม่ได้เก็บใน snapshot ช่องนาทีจึงเป็น 0 — หน้าจอที่อ่านต้องไม่พิมพ์จำนวนนาที
 */
export function calcOfLine(x: CycleLine): PaySlipCalc {
  const com = x.com ?? 0;
  const inc = x.inc ?? 0;
  const allow = x.allow ?? 0;
  return {
    base: x.base,
    ot: x.ot,
    com,
    inc,
    allow,
    adj: x.adj,
    ss: x.ss,
    lateMin: 0,
    lateChargedMin: 0,
    late: x.late,
    absentDays: x.absentDays ?? 0,
    absent: x.absent ?? 0,
    unpaidDays: x.unpaidDays ?? 0,
    unpaid: x.unpaid ?? 0,
    gross: x.gross ?? round2(x.base + x.ot + com + inc + allow + x.adj),
    reimb: x.reimb ?? 0,
    net: x.net,
  };
}

/*
 * รายได้กับรายการหักของสลิป — ตัดยอดที่เดียว ทุกหน้าจอจะได้ตัวเลขชุดเดียวกัน
 *
 * สลิปต้องเห็นรายการหักแยกเป็นสามช่อง ประกันสังคม · หักมาสาย · รายการปรับปรุงอื่น
 * ไม่ใช่ยอดรวมช่องเดียว (ผู้ใช้กำหนด 24 ก.ย. 2569) เพราะพนักงานใช้สลิปตรวจว่าถูกหักอะไรไปบ้าง
 * ยอดรวมช่องเดียวแปลว่าต้องไปถามฝ่ายบุคคลทุกครั้ง และเป็นจุดที่เถียงกันบ่อยที่สุด
 *
 * รายการปรับปรุงจึงย้ายจากฝั่งรายได้มาอยู่ฝั่งรายการหัก — ติดลบคือหักเพิ่ม บวกคือคืนกลับ
 * ค่าใช้จ่ายคืนไม่ใช่รายการหัก อยู่ฝั่งบวกเหมือนเดิม
 * บวกลบแล้วต้องได้ยอดสุทธิเสมอ: รวมรายได้ − รวมรายการหัก + ค่าใช้จ่ายคืน = สุทธิ
 */

/** รวมรายได้ของสลิป — ไม่รวมรายการปรับปรุง เพราะปรับปรุงไปอยู่ฝั่งรายการหัก */
export function earnOf(gross: number, adj: number) {
  return round2(gross - adj);
}

/**
 * รวมรายการหักทั้งหมด — ปรับปรุงเข้ามาด้วยเครื่องหมายกลับข้าง
 *
 * ต้องรวมหักขาดงานกับลาไม่รับค่าจ้างด้วย เพราะยอดสุทธิหักสองอย่างนี้ไปแล้ว
 * ของเดิมรวมแค่สามช่อง ตัวเลขบนสลิปจึงบวกลบแล้วไม่เท่ายอดสุทธิ (รายงานปัญหา ATT-P13)
 */
export function cutOf(p: { ss: number; late: number; adj: number; absent?: number; unpaid?: number }) {
  return round2(p.ss + p.late + (p.absent ?? 0) + (p.unpaid ?? 0) - p.adj);
}

/**
 * เงินที่หักเพราะมาสาย — หักทุกนาที ไม่มีผ่อนผันและไม่มีอนุโลม (ผู้ใช้กำหนด 18 ก.ย. 2569)
 * ผู้ดูแลระบบเลือกที่ /admin/schedule:
 *   ตามฐานเงินเดือน — นาทีละ = ค่าแรงต่อวัน ÷ ชั่วโมงทำงานต่อวัน ÷ 60
 *                      ค่าแรงต่อวัน = ฐานเงินเดือน ÷ จำนวนวันทำงานต่อเดือน (ตั้งค่าได้ ตั้งต้น 22)
 *                      ชั่วโมงทำงานต่อวันคิดจากเวลาทำงานที่ตั้งไว้ (ตั้งต้น 8) ไม่ใช่เลขตายตัว
 *                      ทดลองงานกับรายเดือนใช้สูตรเดียวกัน เพราะ dailyRateIn หาร 22 ให้ทั้งคู่
 *   กำหนดเอง       — นาทีละกี่บาทตามที่กรอก (latePerMinute)
 *
 * ⚠️ คอมเมนต์เดิมเขียนตัวหารเป็นสามสิบกับแปดแบบตายตัว ซึ่งไม่ตรงกับโค้ด และขัดกับบรรทัด
 * ในตัวฟังก์ชันเองที่เขียนว่าหาร 22 — ใครแก้โค้ดตามคอมเมนต์เก่ายอดหักจะเพี้ยนทันที
 * (แก้ 14 ธ.ค. 2569 · เจอตอนไล่ตั๋ว #53)
 *
 * มาสายหารด้วยวันทำงาน (22) ส่วนค่าล่วงเวลาและขาดงานหารด้วย 30 — ตัวหารคนละตัวโดยตั้งใจ
 * เจ้าของตัดสิน 11 ธ.ค. 2569 (#53 ข้อ 1 และ 2) ว่าคงไว้ตามที่ฝ่ายบุคคลตอบ ห้ามไปทำให้เท่ากัน
 * ที่ใช้ร่วมกันมีแค่ตัวหารชั่วโมงทำงานต่อวัน (HR_OT_DIVISOR.hours)
 */
export function lateDeduction(e: Employee, c: Cycle, minutes: number) {
  /* อัตราหักมาสายของรอบนั้น — รอบเก่าคิดด้วยอัตราที่ใช้อยู่ตอนนั้น ไม่ใช่อัตราวันนี้ */
  const r = ratesOn(c.to);
  const charged = Math.max(0, minutes);
  /* มาสายใช้ค่าแรงต่อวัน = ฐาน ÷ 22 ทั้งรายวันและรายเดือน
     (เอกสารสอบถามเพิ่มเติมฝ่ายบุคคล ข้อ 2.2 — เงินเดือน 15,000 → 681.82 บาท/วัน) */
  const perDay = dailyRateIn(e, c);
  const perMin = r.lateMode === "fixed" ? r.latePerMinute : perDay / HR_OT_DIVISOR.hours / 60;
  return { charged, perMin, amount: round2(charged * perMin) };
}

/** ค่าจ้างต่อวันที่ใช้หักเงิน — รายวันใช้อัตราของตัวเอง รายเดือนใช้เงินเดือน ÷ 30 */
function perDayOf(e: Employee, c: Cycle) {
  return isDaily(e) ? dailyRateIn(e, c) : baseSalaryIn(e, c) / HR_OT_DIVISOR.days;
}

/*
 * ขาดงานโดยไม่มีใบลา — หักเต็มวันตามค่าจ้างรายวัน (เจ้าของตัดสิน 6 ต.ค. 2569)
 *
 * หักเฉพาะวันที่ฝ่ายบุคคลตรวจแล้วสรุปว่าขาดงานจริง ไม่ใช่ทุกวันที่ไม่มีบันทึกเวลา
 * วันที่ไม่มีบันทึกเวลาเกิดจากลืมตอกบัตรก็ได้ ซึ่งมาทำงานจริงและต้องไม่ถูกหักเงิน
 * คนจ่ายรายวันไม่ต้องหักซ้ำ เพราะจ่ายตามวันที่มาทำงานอยู่แล้ว
 */
export function absentDeduction(e: Employee, c: Cycle, r: TimeRec) {
  if (isDaily(e)) return { days: 0, amount: 0 };
  /* ขาดงานที่ฝ่ายบุคคลตรวจเจอ + วันลาที่อนุมัติเกินสิทธิ์ (SRS 1.5)
     สูตรเดียวกับ payroll_lines ในฐานข้อมูล — วันที่มีใบลาไม่เคยถูกตั้งเป็นขาดงาน จึงไม่นับซ้ำกัน */
  const days =
    r.issues.filter((x) => x.absent).length +
    r.leave.filter((x) => x.over).reduce((a, x) => a + (x.span === "half" ? 0.5 : 1), 0);
  return { days, amount: round2(days * perDayOf(e, c)) };
}

/*
 * วันลาประเภทที่ไม่รับค่าจ้าง — หักทุกวัน
 * ส่วนวันที่ลาเกินสิทธิ์ของประเภทที่รับค่าจ้างไปอยู่กับ "ขาดงาน" แทน (SRS 1.5)
 * วันที่ถูกทำเครื่องหมายไว้ตั้งแต่ตอนรวมใบลาเข้าเวลาทำงาน (hr-link) ที่นี่แค่คิดเป็นเงิน
 * คนจ่ายรายวันไม่ต้องหัก เพราะจ่ายตามวันที่มาทำงานอยู่แล้ว
 */
export function unpaidLeaveDeduction(e: Employee, c: Cycle, r: TimeRec) {
  if (isDaily(e)) return { days: 0, amount: 0 };
  const days = r.leave.filter((x) => x.unpaid).reduce((a, x) => a + (x.span === "half" ? 0.5 : 1), 0);
  return { days, amount: round2(days * perDayOf(e, c)) };
}

/**
 * ยอดเงินของคนหนึ่งในรอบหนึ่ง
 *
 * ปัดทีละก้อนก่อนรวม แล้วค่อยลบประกันสังคมออกจากยอดรวม
 * ถ้าปัดตอนท้ายครั้งเดียว ยอดรวมจะไม่เท่ากับผลบวกของบรรทัดที่พิมพ์ในสลิป
 */
export function payIn(
  e: Employee,
  c: Cycle,
  time: Record<string, TimeRec>,
  extras: Record<string, Record<string, Extra>>,
  today?: string,
  src?: ComSource,
): PaySlipCalc {
  const full = baseSalaryIn(e, c);
  const base = isDaily(e)
    ? round2(dailyRateIn(e, c) * workedDaysIn(e, c, time, today))
    : round2(full * prorateIn(e, c).ratio);
  const r = recInRange(time, e.id, c);
  const ot = round2(
    r.ot.reduce((a, o) => a + hourly(full) * hrOtRate(c.to)[otKindAt(o)] * o.h, 0),
  );
  /* ค่าตอบแทนพิเศษผูกกับ "รอบเดือน" ไม่ใช่ช่วงวัน
     ใช้เดือนของวันสุดท้ายเป็นตัวแทน เพราะรอบตัดวันที่ 25 จบในเดือนนั้น */
  const key = monthKeyOf(c);
  /* ค่าคอมในสลิปมาจากรายการที่ผู้จัดการทั่วไปอนุมัติเท่านั้น (เจ้าของสั่ง 4 ธ.ค. 2569)
     ของเดิมถ้างวดนั้นไม่มีรายการอนุมัติเลย จะถอยไปคิดจากฐานที่หน้าจอคิดเอง
     ใบที่ถูกปฏิเสธจึงยังได้เงิน — ไม่มีรายการอนุมัติ = ศูนย์ ตรงกับ payroll_lines ในฐานข้อมูล */
  const com = round2(approvedComIn(e, c, src) ?? 0);
  const x = extraOf(extras, e.id, key);
  const adj = x.adjust.reduce((a, y) => a + y.amt, 0);
  /* BR-04 ประกันสังคมคิดจากเงินเดือนฐาน ไม่รวมค่าล่วงเวลา · ไม่ต่ำกว่าขั้นต่ำ ไม่เกินเพดาน (รอบที่ 291) */
  const ss = ssAmountOf(base, c.to);
  const gross = round2(base + ot + com + x.incentive + x.allowance + adj);
  const lateTotal = lateMin(r);
  const lateCut = lateDeduction(e, c, lateTotal);
  const absent = absentDeduction(e, c, r);
  const unpaid = unpaidLeaveDeduction(e, c, r);
  return {
    base,
    ot,
    com,
    inc: x.incentive,
    allow: x.allowance,
    adj,
    ss,
    lateMin: lateTotal,
    lateChargedMin: lateCut.charged,
    late: lateCut.amount,
    absentDays: absent.days,
    absent: absent.amount,
    unpaidDays: unpaid.days,
    unpaid: unpaid.amount,
    gross,
    reimb: round2(reimbIn(e, c, src)),
    net: round2(gross - ss - lateCut.amount - absent.amount - unpaid.amount + reimbIn(e, c, src)),
  };
}

export function payOf(
  e: Employee,
  month: string,
  time: Record<string, TimeRec>,
  extras: Record<string, Record<string, Extra>>,
  src?: ComSource,
) {
  return payIn(e, hrCycle(month), time, extras, undefined, src);
}

/** รอบเดือนที่ช่วงวันนี้ถือว่าเป็นของเดือนไหน — ใช้กับยอดขายและค่าตอบแทนพิเศษ */
export function monthKeyOf(c: Cycle) {
  return c.to.slice(0, 7);
}

/** ช่วงวันนี้ตรงกับรอบเดือนไหนพอดีไหม — ไม่ตรงคือช่วงที่กำหนดเอง ปิดรอบไม่ได้ */
export function cycleMonthOf(c: Cycle, months: string[]) {
  return months.find((m) => {
    const x = hrCycle(m);
    return x.from === c.from && x.to === c.to;
  });
}

/*
 * ─── ผลการคำนวณของรอบ — แหล่งเดียวของทุกหน้า ───────────────────
 *
 * หน้าคำนวณเงินเดือนกับหน้าอนุมัติของ CEO ต้องได้ตัวเลขชุดเดียวกันเสมอ
 * (ผู้ใช้กำหนด 23 ก.ย. 2569 — CEO อนุมัติเลขหนึ่งแล้วจ่ายอีกเลขหนึ่งไม่ได้)
 * จึงต้องคิดด้วยฟังก์ชันเดียวกันตรงนี้ ห้ามหน้าไหนคิดเอง
 */
export type PayLine = {
  e: Employee;
  c: PaySlipCalc;
  /** วันที่มาทำงานและอัตราต่อวัน (กลุ่มจ่ายรายวัน) */
  days: number;
  rate: number;
  /** ตัวเลขชุดนี้มาจากยอดที่บันทึกไว้ตอนปิดรอบ ไม่ได้คำนวณใหม่ */
  snapped: boolean;
};

/**
 * บรรทัดเงินเดือนของทุกคนในช่วงวันหนึ่ง
 * รอบที่ปิดแล้วอ่านยอดที่บันทึกไว้ ไม่คำนวณใหม่ (HR-BR-03)
 * ไม่งั้นหน้าคำนวณ หน้าสลิป และหน้าอนุมัติจะไม่ตรงกันทันทีที่มีอะไรขยับหลังปิดรอบ
 */
export function payLines(
  emp: Employee[],
  range: Cycle,
  time: Record<string, TimeRec>,
  extras: Record<string, Record<string, Extra>>,
  today: string,
  src: ComSource | undefined,
  payrun: Period | undefined,
  month: string | null | undefined,
): PayLine[] {
  return emp
    /* ฝึกงานไม่มีค่าจ้าง จึงไม่มีบรรทัดในรอบเงินเดือนและไม่มีสลิป */
    .filter((e) => inRange(e, range) && isPaid(e))
    .map((e) => {
      const g: PayGroup = isDaily(e) ? "day" : "month";
      const saved = month ? lineIn(payrun, g, e.id) : null;
      return {
        e,
        c: saved ? calcOfLine(saved) : payIn(e, range, time, extras, today, src),
        days: saved ? saved.days : workedDaysIn(e, range, time, today),
        rate: saved ? saved.rate : dailyRateIn(e, range),
        snapped: Boolean(saved),
      };
    });
}

/** บรรทัดของกลุ่มเดียว — รายเดือนกับจ่ายรายวันปิดรอบแยกกัน */
export function linesOfGroup(lines: PayLine[], group: PayGroup) {
  return lines.filter((x) => (isDaily(x.e) ? "day" : "month") === group);
}

/**
 * ยอดของกลุ่มหนึ่งที่จะบันทึกไว้กับรอบตอนกดปิด
 * เก็บรายคนไว้ด้วย หน้าประวัติรอบจะได้กางดูได้ว่าใครได้เท่าไหร่ โดยไม่ต้องคำนวณใหม่
 */
export function sumOfGroup(
  lines: PayLine[],
  group: PayGroup,
  range: Cycle,
  extras: Record<string, Record<string, Extra>>,
): CycleSum {
  const day = group === "day";
  const out: CycleSum = {
    n: lines.length,
    base: 0, ot: 0, com: 0, inc: 0, allow: 0, adj: 0, ss: 0, late: 0, net: 0, days: 0,
    lines: [],
  };
  for (const { e, c, days: worked, rate } of lines) {
    const days = day ? worked : 0;
    out.base += c.base;
    out.ot += c.ot;
    out.com += c.com;
    out.inc += c.inc;
    out.allow += c.allow;
    out.adj += c.adj;
    out.ss += c.ss;
    out.late += c.late;
    out.reimb = (out.reimb ?? 0) + c.reimb;
    out.net += c.net;
    out.days += days;
    out.lines.push({
      id: e.id,
      name: e.name,
      pos: e.pos,
      base: c.base,
      ot: c.ot,
      com: c.com,
      inc: c.inc,
      allow: c.allow,
      gross: c.gross,
      /* เก็บรายการปรับปรุงพร้อมเหตุผลไว้ด้วย สลิปย้อนหลังจะได้แสดงได้แม้ข้อมูลเดือนนั้นถูกแก้ภายหลัง */
      adjust: extraOf(extras, e.id, monthKeyOf(range)).adjust.map((y) => ({ ...y })),
      adj: c.adj,
      ss: c.ss,
      late: c.late,
      absentDays: c.absentDays,
      absent: c.absent,
      unpaidDays: c.unpaidDays,
      unpaid: c.unpaid,
      reimb: c.reimb,
      net: c.net,
      days,
      rate: day ? rate : 0,
    });
  }
  return out;
}

/*
 * ยอดที่ปิดรอบของรอบตั้งต้น (ก.ค. 2569)
 *
 * ต้นแบบมีตัวเลขชุดนี้เขียนไว้ตรง ๆ แต่รหัสพนักงานในต้นแบบไม่ตรงกับทะเบียนของระบบ
 * (เช่น E13 ในต้นแบบคือแม่บ้าน แต่ของเราคือฝ่ายขาย) ถ้าคัดลอกมาทั้งก้อน สลิปจะขึ้นชื่อผิดคน
 * จึงคิดยอดจากทะเบียนจริงด้วยสูตรเดียวกับหน้าคำนวณเงินเดือน แล้วเก็บเป็น snapshot ของรอบนั้น
 * รอบหลังจากนี้บันทึกตอนฝ่ายบุคคลกดปิดรอบตามปกติ
 */
function seedSum(month: string, day: boolean): CycleSum {
  const c = hrCycle(month);
  const out: CycleSum = {
    n: 0, base: 0, ot: 0, com: 0, inc: 0, allow: 0, adj: 0, ss: 0, late: 0, net: 0, days: 0,
    lines: [],
  };
  for (const e of HR_EMP) {
    if (!inPeriod(e, month) || isDaily(e) !== day) continue;
    const x = payIn(e, c, HR_TIME, HR_EXTRA, c.to);
    const days = day ? workedDaysIn(e, c, HR_TIME, c.to) : 0;
    out.n += 1;
    out.base += x.base;
    out.ot += x.ot;
    out.com += x.com;
    out.inc += x.inc;
    out.allow += x.allow;
    out.adj += x.adj;
    out.ss += x.ss;
    out.late += x.late;
    out.reimb = (out.reimb ?? 0) + x.reimb;
    out.net += x.net;
    out.days += days;
    out.lines.push({
      id: e.id, name: e.name, pos: e.pos,
      base: x.base, ot: x.ot, com: x.com, inc: x.inc, allow: x.allow, gross: x.gross,
      adjust: extraOf(HR_EXTRA, e.id, monthKeyOf(c)).adjust.map((y) => ({ ...y })),
      adj: x.adj, ss: x.ss, late: x.late, reimb: x.reimb, net: x.net,
      days, rate: day ? dailyRateIn(e, c) : 0,
    });
  }
  return out;
}

for (const p of HR_PAYRUN) {
  if (p.closed && !p.sum) p.sum = seedSum(p.month, false);
  if (p.dayClosed && !p.daySum) p.daySum = seedSum(p.month, true);
}

/*
 * ═══ ตัวช่วยของหน้าข้อมูลพนักงาน ═══════════════════════════════════
 * อยู่ตรงนี้เพราะทั้งการ์ดในรายการและกล่องประวัติใช้ชุดเดียวกัน
 * ตัวเลขทั้งหมดคิดจากปฏิทินล้วน ๆ ไม่มีคะแนนผลงานของใครอยู่ในนี้
 */

/** อายุงานแบบอ่านง่าย — ถึงวันนี้ หรือถึงวันพ้นสภาพถ้าออกไปแล้ว */
export function empYears(from: string, today: string, to?: string) {
  const a = new Date(`${from}T00:00:00`);
  const b = new Date(`${to ?? today}T00:00:00`);
  let m = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
  if (b.getDate() < a.getDate()) m -= 1;
  if (m < 0) m = 0;
  const y = Math.floor(m / 12);
  const mm = m % 12;
  if (!y && !mm) return "ไม่ถึงเดือน";
  return `${y ? `${y} ปี ` : ""}${mm ? `${mm} เดือน` : ""}`.trim();
}

/** เหลือกี่วันถึงครบกำหนดทดลองงาน — ติดลบคือเลยกำหนดมาแล้ว */
export function probDaysLeft(startedAt: string, today: string) {
  return daysBetween(today, toIsoDate(probEnd(startedAt)));
}

/**
 * ผ่านช่วงทดลองงานมาแล้วกี่เปอร์เซ็นต์ของ "เวลา" — วันที่ผ่านมาเทียบระยะทดลองงาน
 * ไม่ใช่คะแนนผลงาน ระบบยังไม่ได้เก็บคะแนนผลงานของใครเลย
 */
export function probPct(startedAt: string, today: string) {
  const end = toIsoDate(probEnd(startedAt));
  const all = daysBetween(startedAt, end) + 1;
  const gone = daysBetween(startedAt, today) + 1;
  return Math.max(0, Math.min(100, Math.round((gone * 100) / all)));
}

/** สีไล่จากแดง → ส้ม → เขียวตามความคืบหน้าของเวลา */
export function probColor(pct: number) {
  const h = pct <= 50 ? 2 + (48 - 2) * (pct / 50) : 48 + (142 - 48) * ((pct - 50) / 50);
  return `hsl(${h.toFixed(1)},72%,46%)`;
}

/** บรรทัด "ครบกำหนดทดลองงาน" — วันที่ + เหลือ/เลยกี่วัน */
export function probLine(startedAt: string, today: string) {
  const left = probDaysLeft(startedAt, today);
  const day = thaiDate(toIsoDate(probEnd(startedAt)));
  if (left > 0) return `${day} · เหลืออีก ${left} วัน`;
  if (left === 0) return `${day} · ครบกำหนดวันนี้`;
  return `${day} · เลยกำหนดมาแล้ว ${Math.abs(left)} วัน`;
}
