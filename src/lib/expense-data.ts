/*
 * ใบเบิกค่าใช้จ่ายรายเดือน — ค่าน้ำมันรถ กับ incentive/commission
 * หนึ่งเดือนมีหนึ่งใบ ยื่นทีเดียวทั้งสองส่วน
 * ต่อฐานข้อมูลแล้ว — ของจริงอยู่ที่ expense_claims · expense_fuel_rows ·
 * expense_other_rows · expense_income_rows ยื่นผ่าน RPC file_claim
 * ชุดในไฟล์นี้เป็นข้อมูลตัวอย่างของโหมดไม่มีหลังบ้าน และสูตรคิดยอดที่ใช้ร่วมกัน
 */

import { settings } from "./system-settings";
import type { Role } from "./role";

import { baht, round2 } from "./format";

/** ประเภทรถของใบเบิก — คนละอัตรากัน (เจ้าของกำหนด 11 ธ.ค. 2569: รถยนต์ 5 · มอเตอร์ไซค์ 2.5 บาท/กม.) */
export type Vehicle = "car" | "bike";

export const VEHICLE_LABEL: Record<Vehicle, string> = {
  car: "รถยนต์",
  bike: "มอเตอร์ไซค์",
};

/**
 * จ่ายคืนกิโลเมตรละกี่บาท — ฝ่ายบุคคลตั้งได้ที่ /admin/rates (Full Proposal · M5)
 * ใบเก่าที่ยังไม่มีประเภทรถถือเป็นรถยนต์ ตัวเลขของใบที่อนุมัติไปแล้วจึงไม่ขยับ
 */
export const fuelRate = (v: Vehicle = "car") =>
  v === "bike" ? settings().rates.fuelPerKmBike : settings().rates.fuelPerKm;
/* เพดานกันพิมพ์ผิด — ตั้งที่หน้าอัตราและภาษี · 0 = ไม่จำกัด */
const kmMax = () => settings().rates.fuelKmMax;
const itemMax = () => settings().rates.expenseItemMax;
/** เลขหลักพันคั่นจุลภาค ใช้ในข้อความเตือน */
const commas = (n: number) => n.toLocaleString("en-US");

/** ค่าคอมมิชชั่นกี่เปอร์เซ็นต์ของมูลค่าดีล — ผู้ดูแลระบบตั้งได้ที่ /admin/rates */
export const commissionRate = () => settings().rates.commission;

/** ยอดต่อครั้งที่ไม่เกินนี้ ไม่เข้าเกณฑ์หักภาษี ณ ที่จ่าย */
export const WHT_FREE_LIMIT = 1000;

export type ClaimStatus = "ร่าง" | "รออนุมัติ" | "อนุมัติแล้ว" | "ไม่อนุมัติ";

export const CLAIM_STATUS: Record<ClaimStatus, string> = {
  ร่าง: "t-miss",
  รออนุมัติ: "t-early",
  อนุมัติแล้ว: "t-ok",
  ไม่อนุมัติ: "t-late",
};

/** ส่งแล้วหรืออนุมัติแล้ว ห้ามแก้ต่อ ไม่งั้นตัวเลขจะไม่ตรงกับที่ผู้อนุมัติเห็น */
export function isLocked(status: ClaimStatus) {
  return status === "รออนุมัติ" || status === "อนุมัติแล้ว";
}

export type FuelRow = {
  id: string;
  date: string;
  /** เส้นทาง เริ่มต้น → สิ้นสุด */
  place: string;
  /** ระยะทางเป็นกิโลเมตร เก็บเป็นข้อความเพราะกำลังพิมพ์อยู่ */
  km: string;
  work: string;
  note: string;
};

export type IncomeRow = {
  id: string;
  item: string;
  /** มูลค่าดีลที่เอามาคิดค่าคอม */
  amount: string;
  /** เลขที่ดีลที่ดึงมา — ว่างแปลว่าพิมพ์เอง (เช่น incentive พิเศษ) */
  dealNo: string;
};

/*
 * ค่าใช้จ่ายอื่นนอกจากค่าน้ำมัน (ERD expense_claim: fuel / other · Full Proposal · M6)
 * ประเภทมาจากข้อมูลหลัก (optionsOf("expenseKind")) · file = ชื่อไฟล์หลักฐานที่แนบ
 */
export type OtherRow = {
  id: string;
  kind: string;
  date: string;
  /** จำนวนเงิน เก็บเป็นข้อความเพราะกำลังพิมพ์อยู่ */
  amount: string;
  note: string;
  file?: string;
  /* ใบที่ดึงกลับมาแก้ (ขอแก้ไข): แถวที่เคยยื่นผ่านมาแล้วย่อมแนบหลักฐานไว้แล้ว
     แต่ชื่อไฟล์ต่อแถวไม่ได้เก็บในฐานข้อมูล จึงจำไว้ว่า "แนบไว้แล้ว" ไม่ให้บังคับแนบซ้ำ (APV-P26) */
  kept?: boolean;
};

export type ExpenseClaim = {
  /** ชื่อผู้ยื่น — พนักงานมีหลายคน หน้าอนุมัติต้องรู้ว่าใบนี้ของใคร (29 ก.ย. 2569) */
  employee?: string;
  /** เดือนของใบเบิก รูปแบบ yyyy-mm */
  month: string;
  status: ClaimStatus;
  plate: string;
  /** ประเภทรถของทั้งใบ — ใบเก่าที่ไม่มีค่านี้คิดเป็นรถยนต์ */
  vehicle?: Vehicle;
  nickname: string;
  fuel: FuelRow[];
  income: IncomeRow[];
  /** ใบที่บันทึกไว้ก่อนมีช่องนี้ยังไม่มีรายการอื่น */
  other?: OtherRow[];
  /** คำอธิบายจากผู้อนุมัติ ตอนไม่อนุมัติ */
  comment: string;
  submittedAt: string;
  /** รอบเงินเดือนที่จ่ายคืนใบนี้แล้ว (yyyy-mm) — ERD expense_claim.payroll_line_id · ว่างคือยังไม่ได้จ่าย */
  paidIn?: string;
  /** วันเวลาที่ผู้อนุมัติตัดสิน — ใช้หาว่าค่าใช้จ่ายคืนเข้าเงินเดือนงวดไหน */
  decidedAt?: string;
  /** ชื่อคนที่กดอนุมัติ/ตีกลับ — ผู้บริหารไม่มีแฟ้มพนักงาน จึงเก็บเป็นชื่อ (รอบที่ 195) */
  decidedBy?: string;
  /**
   * เลขที่ใบเบิกตาม ERD (EX-ปี พ.ศ.-ลำดับ) — ออกตอนพนักงานกดส่ง ใบร่างยังไม่มี
   * ใบที่ยื่นแล้วต้องมีเลขเสมอ เพราะเป็นเอกสารที่ใช้เบิกเงิน ต้องอ้างอิงได้ทั้งในรายการ
   * หน้าอนุมัติ และในรายละเอียดเงินเดือน (ผู้ใช้ตัดสิน 23 ก.ย. 2569)
   */
  no?: string;
  /**
   * รหัสใบในฐานข้อมูล — ใบร่างยังไม่มี เพราะร่างอยู่ในเครื่องของผู้กรอก
   *
   * หน้าอนุมัติเคยอ้างถึงใบด้วย "บทบาท + เดือน" ซึ่งใช้ได้เฉพาะเมื่อหนึ่งบทบาทมีคนเดียว
   * ของจริงตำแหน่งพนักงานมีหลายคน เดือนเดียวกันจึงมีใบหลายใบของบทบาทเดียวกัน
   * กดอนุมัติแล้วไปโดนใบของคนอื่นได้ จึงต้องชี้ใบด้วยรหัสนี้ (เจอตอนทดสอบ 7 ธ.ค. 2569)
   */
  id?: string;
  /**
   * บทบาทที่ต้องอนุมัติใบนี้ ตามที่ฐานข้อมูลประทับไว้บนตัวใบ (expense_claims.approver_role)
   *
   * ไม่ใช่ค่าเดียวกับสายอนุมัติของบทบาทเสมอ — ชนิดค่าใช้จ่ายบางชนิดขยับใบขึ้นถึงผู้บริหาร
   * (claim_route ในหลังบ้าน) หน้าอนุมัติต้องยึดค่านี้ ไม่ใช่เดาจากตารางสายอนุมัติ
   */
  approverRole?: string;
  /** "yyyy-mm-dd hh:mm" เวลาที่ผู้อนุมัติยกเลิกการอนุมัติ — ว่างคือไม่เคยถูกย้อน */
  undoneAt?: string;
  /** เหตุผลที่ย้อน — บังคับกรอก ใช้บอกผู้ยื่นว่าทำไมใบถึงกลับมารออนุมัติ */
  undoneWhy?: string;
};

const num = (v: string) => Number(String(v).replace(/,/g, "")) || 0;

/** เงินค่าน้ำมันของแถวเดียว = ระยะทาง × เรตของประเภทรถในใบนั้น */
export function fuelAmount(row: FuelRow, v: Vehicle = "car") {
  return round2(num(row.km) * fuelRate(v));
}

/** ค่าคอมของแถวเดียว = มูลค่าดีล × เปอร์เซ็นต์ — เก็บไว้อ่านใบเก่าที่ยังมีแถวค่าคอมติดมา ไม่เข้ายอดที่ขอเบิกแล้ว */
export function commissionOf(row: IncomeRow) {
  return round2((num(row.amount) * commissionRate()) / 100);
}

/** ยอดค่าใช้จ่ายอื่นทั้งใบ */
export function otherTotal(rows: OtherRow[] = []) {
  return round2(rows.reduce((sum, r) => sum + num(r.amount), 0));
}

/*
 * ค่าเดินทางเป็นคนละก้อนกับค่าน้ำมันรถ (เจ้าของระบบสั่ง 8 ต.ค. 2569)
 * ค่าน้ำมัน = ระยะทางที่ขับเอง × อัตราต่อกิโลเมตร
 * ค่าเดินทาง = ค่าโดยสารที่จ่ายจริง เช่น แท็กซี่ รถทัวร์ ตั๋วเครื่องบิน ต้องมีหลักฐานแนบ
 * สองก้อนนี้ห้ามรวมเป็นยอดเดียวหรือเรียกชื่อเดียวกัน ไม่งั้นคนอนุมัติแยกไม่ออกว่าจ่ายอะไรไป
 */
export const TRAVEL_KIND = "ค่าเดินทาง";

/** ค่าเดินทางที่จ่ายจริงในใบนี้ — ไม่รวมค่าน้ำมันรถ */
export function travelTotal(rows: OtherRow[] = []) {
  return round2(rows.filter((r) => r.kind === TRAVEL_KIND).reduce((sum, r) => sum + num(r.amount), 0));
}

/** ค่าใช้จ่ายอื่นที่ไม่ใช่ทั้งค่าน้ำมันและค่าเดินทาง */
export function otherOnlyTotal(rows: OtherRow[] = []) {
  return round2(rows.filter((r) => r.kind !== TRAVEL_KIND).reduce((sum, r) => sum + num(r.amount), 0));
}

/**
 * บรรทัดรายละเอียดค่าใช้จ่ายอื่น (ไม่รวมค่าน้ำมัน/ค่าเดินทาง) สำหรับกล่องของผู้อนุมัติ
 * บอกประเภทที่ผู้ยื่นเลือก รายละเอียดที่เขียน และยอดทีละแถว — ใบที่มีค่าใช้จ่ายอื่นมาถึงผู้บริหารเสมอ
 * คนตัดสินต้องเห็นว่าเบิกค่าอะไร ไม่ใช่แค่ยอดรวม (รายงานปัญหา APV-P07)
 */
export function otherDetailLines(rows: OtherRow[] = []) {
  return rows
    .filter((r) => r.kind && r.kind !== TRAVEL_KIND)
    .map((r) => {
      const detail = r.note.trim() ? ` — ${r.note.trim()}` : "";
      return `${r.kind}${detail} · ${baht(num(r.amount))} บาท`;
    });
}

/** สรุปยอดแยกก้อนของใบเบิกหนึ่งใบ — ที่เดียวที่แยกค่าน้ำมัน / ค่าเดินทาง / อื่น ๆ */
export function claimParts(claim: ExpenseClaim) {
  const fuel = fuelTotal(claim.fuel, claim.vehicle ?? "car");
  const travel = travelTotal(claim.other);
  const other = otherOnlyTotal(claim.other);
  return { fuel, travel, other, total: round2(fuel + travel + other) };
}

/** กรอกครบไหม — ว่างช่องไหนบอกช่องนั้น */
export function otherRowProblem(r: OtherRow, month: string) {
  if (!r.kind) return "ยังไม่ได้เลือกประเภท";
  if (!r.date) return "ยังไม่ได้เลือกวันที่";
  if (r.date.slice(0, 7) !== month) return "วันที่ไม่อยู่ในเดือนของใบนี้";
  if (!(num(r.amount) > 0)) return "ยังไม่ได้กรอกจำนวนเงิน";
  if (itemMax() > 0 && num(r.amount) > itemMax())
    return `จำนวนเงินต่อรายการไม่เกิน ${commas(itemMax())} บาท — ตรวจดูว่าพิมพ์เกินหรือเปล่า`;
  if (!r.note.trim()) return "ยังไม่ได้กรอกรายละเอียด";
  /* ค่าเดินทางและค่าใช้จ่ายอื่นต้องมีหลักฐานการจ่ายเสมอ ตามที่หน้าจอบอกไว้
     ของเดิมไม่บังคับและไม่เตือน ยื่นผ่านได้ทั้งที่ไม่มีใบเสร็จ (รายงานปัญหา ME-P11) */
  if (!(r.file ?? "").trim() && !r.kept) return "ยังไม่ได้แนบหลักฐานการจ่าย";
  return "";
}

/*
 * แถวนี้กรอกเกินเพดานที่ตั้งไว้หรือยัง (QA FIX ROUND 1 · FE-01)
 *
 * แยกจาก fuelRowProblem/otherRowProblem เพราะ "เกินเพดาน" คือค่าที่ฐานข้อมูลปฏิเสธแน่นอน
 * จึงต้องเตือนตั้งแต่พิมพ์ ไม่ใช่รอให้กดยื่นก่อนเหมือนช่องที่ยังกรอกไม่ครบ
 */
export function fuelKmOver(r: FuelRow) {
  return kmMax() > 0 && num(r.km) > kmMax();
}

/** ข้อความเตือนตอนระยะทางเกินเพดาน — ใช้ข้อความเดียวกับตอนกดยื่น */
export function kmOverWhy() {
  return `ระยะทางต่อครั้งไม่เกิน ${commas(kmMax())} กม. — ตรวจดูว่าพิมพ์เกินหรือเปล่า`;
}

/** ข้อความเตือนตอนจำนวนเงินต่อรายการเกินเพดาน */
export function amountOverWhy() {
  return `จำนวนเงินต่อรายการไม่เกิน ${commas(itemMax())} บาท — ตรวจดูว่าพิมพ์เกินหรือเปล่า`;
}

export function otherAmountOver(r: OtherRow) {
  return itemMax() > 0 && num(r.amount) > itemMax();
}

/** ใบนี้มีแถวที่เกินเพดานกี่แถว — มากกว่าศูนย์ = ปุ่มยื่นต้องกดไม่ได้ */
export function overLimitRows(claim: ExpenseClaim) {
  return claim.fuel.filter(fuelKmOver).length + (claim.other ?? []).filter(otherAmountOver).length;
}

export function fuelTotal(rows: FuelRow[], v: Vehicle = "car") {
  return round2(rows.reduce((sum, r) => sum + fuelAmount(r, v), 0));
}

export function commissionTotal(rows: IncomeRow[]) {
  return round2(rows.reduce((sum, r) => sum + commissionOf(r), 0));
}

/**
 * ยอดรวมทั้งใบ — ที่เดียวเท่านั้น หน้าอื่นห้ามคิดเอง
 *
 * ค่าคอมมิชชั่นย้ายไปคิดในเงินเดือนแล้ว (ERD) และแท็บค่าคอมถูกเอาออกจากหน้าใบเบิก
 * ยอดนี้จึงเป็น "ค่าน้ำมันที่ขอเบิก" อย่างเดียว เท่ากับยอดท้ายใบในหน้า /expense
 * เดิมยังบวก commissionTotal อยู่ ทำให้กระดิ่งบอก 27,102.50 ขณะที่หน้าใบเบิกบอก 620.00
 * (ใบตั้งต้นบางใบยังมีแถวค่าคอมค้างไว้ และหน้าจอไม่แสดงแถวนั้นแล้ว)
 */
export function claimTotal(claim: ExpenseClaim) {
  return round2(fuelTotal(claim.fuel, claim.vehicle ?? "car") + otherTotal(claim.other));
}

/* ต้นแบบ dose-erp-maz/expense.html CLAIMS */
const SALES_CLAIMS: ExpenseClaim[] = [
  {
    month: "2026-09",
    status: "ร่าง",
    plate: "1กจ 4471 เชียงใหม่",
    nickname: "ชม",
    fuel: [
      { id: "F1", date: "2026-09-03", place: "ออฟฟิศ – สยามพลาสติก อ.เมือง", km: "48", work: "เข้าพบลูกค้านำเสนอระบบ", note: "" },
      { id: "F2", date: "2026-09-07", place: "ออฟฟิศ – มั่นคงก่อสร้าง ไซต์งาน", km: "76", work: "สำรวจหน้างานก่อนเสนอราคา", note: "" },
    ],
    income: [
      { id: "I1", item: "ดีล DL-2569-0009 สยามพลาสติก", amount: "342400", dealNo: "DL-2569-0009" },
      { id: "I2", item: "ดีล DL-2569-0007 พูลผลอะไหล่", amount: "187250", dealNo: "DL-2569-0007" },
    ],
    comment: "",
    submittedAt: "",
  },
  {
    month: "2026-08",
    status: "อนุมัติแล้ว",
    no: "EX-2569-0001",
    plate: "1กจ 4471 เชียงใหม่",
    nickname: "ชม",
    fuel: [
      { id: "F3", date: "2026-08-21", place: "ออฟฟิศ – ครัวคุณจิ ถ.ช้างคลาน", km: "22", work: "ส่งมอบงานและเก็บเอกสาร", note: "เติมน้ำมันเอง" },
    ],
    income: [
      { id: "I3", item: "ดีล DL-2569-0017 ครัวคุณจิ", amount: "52000", dealNo: "DL-2569-0017" },
    ],
    comment: "",
    submittedAt: "2026-09-01 09:20",
  },
];

/* PM กับบัญชีไม่มีค่าคอมมิชชั่นจากการขาย เบิกได้เฉพาะค่าน้ำมันตอนออกนอกออฟฟิศ */
const PM_CLAIMS: ExpenseClaim[] = [
  {
    month: "2026-09",
    status: "รออนุมัติ",
    no: "EX-2569-0009",
    plate: "2กท 8890 เชียงใหม่",
    nickname: "กร",
    fuel: [
      { id: "F11", date: "2026-09-04", place: "ออฟฟิศ → สยามพลาสติก อ.เมือง", km: "48", work: "ประชุมเปิดโปรเจคกับลูกค้า", note: "" },
    ],
    income: [],
    comment: "",
    submittedAt: "2026-09-08 09:15",
  },
  {
    month: "2026-08",
    status: "อนุมัติแล้ว",
    no: "EX-2569-0002",
    plate: "2กท 8890 เชียงใหม่",
    nickname: "กร",
    fuel: [
      { id: "F12", date: "2026-08-19", place: "ออฟฟิศ → ครัวคุณจิ ถ.ช้างคลาน", km: "22", work: "ตรวจงานหน้าร้านกับทีมออกแบบ", note: "" },
      { id: "F13", date: "2026-08-28", place: "ออฟฟิศ → เอ็มเทคเอ็นจิเนียริ่ง", km: "34", work: "ติดตามความคืบหน้ากับลูกค้า", note: "" },
    ],
    income: [],
    comment: "",
    submittedAt: "2026-09-01 10:05",
  },
];

/* บัญชีกับบุคคลเป็นคนเดียวกัน (E12) — ใบเบิกอยู่ที่ HR_CLAIMS ชุดเดียว */
const ACC_CLAIMS: ExpenseClaim[] = [];

/* ฝ่ายบุคคล — เดินเอกสารประกันสังคมและสรรพากรเป็นงานประจำเดือน จึงมีค่าน้ำมันทุกเดือน
   ไม่มีค่าคอมมิชชั่น เพราะตำแหน่งนี้ไม่ได้อยู่ในตาราง HR_COMMISSION */
/* พนักงานยังไม่เคยตั้งเบิก — เริ่มจากศูนย์ */
const STAFF_CLAIMS: ExpenseClaim[] = [];

const HR_CLAIMS: ExpenseClaim[] = [
  {
    month: "2026-09",
    status: "ร่าง",
    plate: "2กจ 8841 เชียงใหม่",
    nickname: "อร",
    fuel: [
      { id: "F31", date: "2026-09-04", place: "ออฟฟิศ → สำนักงานประกันสังคม", km: "9", work: "ยื่นแบบขึ้นทะเบียนพนักงานใหม่", note: "" },
    ],
    income: [],
    comment: "",
    submittedAt: "",
  },
];

/* ใบเบิกแยกตามบทบาท เพราะหนึ่งบทบาทคือหนึ่งคน (ดู role-store.ts) */
export const EXPENSE_CLAIMS: Record<Role, ExpenseClaim[]> = {
  sales: SALES_CLAIMS,
  ps: [],
  pm: PM_CLAIMS,
  acc: ACC_CLAIMS,
  hr: HR_CLAIMS,
  staff: STAFF_CLAIMS,
  gm: [],
  ceo: [],
  /* ฝึกงานและแม่บ้านเพิ่งเปิดใช้ ยังไม่มีใบของตัวเอง */
  intern: [],
  maid: [],
};


/* ── ตรวจก่อนยื่น ───────────────────────────────────────────────
 * ส่งใบที่กรอกไม่ครบไปให้หัวหน้า = ถูกตีกลับแน่นอน เสียเวลาทั้งสองฝ่าย
 * จึงตรวจให้ครบตั้งแต่ตอนกรอก และบอกเป็นรายแถวว่าขาดอะไร
 */

/** ตัวคั่นต้นทาง–ปลายทางที่ยอมรับ — ลูกศร ขีด หรือคำว่า "ถึง" / "ไป" */
const ROUTE_SPLIT = /→|->|—|–|-|ถึง|ไป(?:ที่)?/;

/** เส้นทางบอกครบทั้งสองปลายไหม — ทั้งสองฝั่งของตัวคั่นต้องมีตัวอักษร */
function routeEnds(place: string) {
  const parts = place.split(ROUTE_SPLIT).map((x) => x.trim());
  return parts.length >= 2 && parts[0].length > 0 && parts.slice(1).some((x) => x.length > 0);
}

/** ช่องในแถวค่าน้ำมันที่ยังไม่ครบ — ไม่มีชื่อช่องแปลว่าแถวนี้ครบแล้ว */
export type FuelMiss = { field: "" | "date" | "place" | "km" | "work"; why: string };

/**
 * แถวค่าน้ำมันแถวนี้ยังขาดอะไร และขาดที่ "ช่องไหน"
 * หน้าจอต้องชี้ลงไปถึงช่อง ไม่ใช่บอกแค่ว่ายื่นไม่ได้ (กติกา: ปฏิเสธเมื่อไรต้องบอกเหตุผล)
 */
export function fuelRowMiss(row: FuelRow, month: string): FuelMiss {
  if (!row.date) return { field: "date", why: "ยังไม่ได้เลือกวันที่" };
  if (row.date.slice(0, 7) !== month)
    return { field: "date", why: "วันที่ไม่ได้อยู่ในเดือนที่เบิก" };
  if (!row.place.trim()) return { field: "place", why: "ยังไม่ได้กรอกเส้นทาง (ต้นทาง → ปลายทาง)" };
  /* ต้องมีทั้งต้นทางและปลายทาง (เจ้าของสั่ง 24 ก.ย. 2569)
     "ไปหาลูกค้า" เฉย ๆ ทำให้ผู้อนุมัติจ่ายเงินโดยไม่รู้ว่าไปไหน และตรวจย้อนหลังไม่ได้
     รับตัวคั่นหลายแบบ เพราะคนพิมพ์ลูกศรไม่เหมือนกัน */
  if (!routeEnds(row.place))
    return { field: "place", why: "เส้นทางต้องบอกทั้งต้นทางและปลายทาง เช่น ออฟฟิศ → ลูกค้า" };
  if (num(row.km) <= 0) return { field: "km", why: "ระยะทางต้องมากกว่า 0" };
  /* พิมพ์ผิดเป็นหลักแสนแล้วยื่นผ่าน ผู้อนุมัติเห็นเป็นเงินหลายล้าน (ตรวจระบบ 8 ต.ค. 2569) */
  if (kmMax() > 0 && num(row.km) > kmMax())
    return { field: "km", why: `ระยะทางต่อครั้งไม่เกิน ${commas(kmMax())} กม. — ตรวจดูว่าพิมพ์เกินหรือเปล่า` };
  if (!row.work.trim()) return { field: "work", why: "ยังไม่ได้กรอกงานที่ไปปฏิบัติ" };
  return { field: "", why: "" };
}

/** ข้อความบอกว่าแถวค่าน้ำมันแถวนี้ยังขาดอะไร — ว่างแปลว่าครบ */
export function fuelRowProblem(row: FuelRow, month: string): string {
  return fuelRowMiss(row, month).why;
}

/** ข้อความบอกว่าแถวค่าคอมแถวนี้ยังขาดอะไร — ว่างแปลว่าครบ */
export function incomeRowProblem(row: IncomeRow): string {
  if (!row.item.trim()) return "ยังไม่ได้กรอกรายการ";
  if (num(row.amount) <= 0) return "จำนวนเงินต้องมากกว่า 0";
  return "";
}

export type ClaimCheck = {
  /** ยื่นได้ไหม */
  ok: boolean;
  /** เหตุผลที่ยื่นไม่ได้ อ่านแล้วรู้เลยว่าต้องไปแก้ตรงไหน */
  reasons: string[];
};

export function checkClaim(claim: ExpenseClaim): ClaimCheck {
  const reasons: string[] = [];

  if (!claim.fuel.length && !claim.income.length && !claim.other?.length) {
    reasons.push("ยังไม่มีรายการในใบนี้");
  }
  if (claim.fuel.length && !claim.plate.trim()) {
    reasons.push("เบิกค่าน้ำมันต้องกรอกป้ายทะเบียนรถ");
  }

  const badFuel = claim.fuel
    .map((r, i) => ({ i: i + 1, why: fuelRowProblem(r, claim.month) }))
    .filter((x) => x.why);
  /* บอกเป็นรายแถวพร้อมชื่อช่อง — อ่านแล้วเดินไปแก้ได้เลยว่าแถวไหนช่องไหน */
  for (const x of badFuel) reasons.push(`ค่าน้ำมันครั้งที่ ${x.i}: ${x.why}`);

  const badOther = (claim.other ?? [])
    .map((r, i) => ({ i: i + 1, why: otherRowProblem(r, claim.month) }))
    .filter((x) => x.why);
  for (const x of badOther) reasons.push(`ค่าใช้จ่ายอื่นลำดับ ${x.i}: ${x.why}`);

  const badIncome = claim.income
    .map((r, i) => ({ i: i + 1, why: incomeRowProblem(r) }))
    .filter((x) => x.why);
  for (const x of badIncome) reasons.push(`ค่าคอมลำดับ ${x.i}: ${x.why}`);

  return { ok: reasons.length === 0, reasons };
}

/*
 * สายอนุมัติใบเบิกแยกตามประเภทค่าใช้จ่าย (รอบที่ 149 · BusinessRules ฉบับ 2 · 13 พ.ย. 2569)
 *   ค่าน้ำมัน · ค่าเดินทาง · ค่าคอมมิชชั่น → ผู้จัดการทั่วไป
 *   ค่าใช้จ่ายอื่น ๆ                      → ผู้บริหาร
 * ใบหนึ่งมีได้หลายประเภท — มีค่าใช้จ่ายอื่นปนแม้แถวเดียว ทั้งใบขึ้นผู้บริหาร
 * เพราะคนอนุมัติต้องเห็นยอดรวมทั้งใบ ไม่ใช่อนุมัติกันคนละครึ่ง (ฐานข้อมูลคิดให้อีกชั้น)
 */
export const GM_EXPENSE_KINDS = ["ค่าน้ำมันรถยนต์", "ค่าน้ำมันมอเตอร์ไซค์", TRAVEL_KIND, "ค่าคอมมิชชั่น"];

/** ใบนี้ต้องขึ้นผู้บริหารไหม — มีแถวที่ไม่ใช่ค่าน้ำมัน/เดินทาง/คอมมิชชั่นหรือเปล่า */
export function claimNeedsCeo(rows: { kind: string }[]) {
  return rows.some((r) => r.kind && !GM_EXPENSE_KINDS.includes(r.kind));
}
