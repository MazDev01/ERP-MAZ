"use client";

/*
 * คำขออนุมัติ (ตามต้นแบบ pm-approvals.html) — ใช้ร่วมกันทั้งหัวหน้าสายงานและฝ่ายบัญชี
 *
 * ใครอนุมัติอะไรของใคร กำหนดไว้ที่เดียวใน role.ts (approvesFor)
 * หน้านี้แค่หยิบคำขอที่ตรงกับหน้าที่ของตัวเองมาแสดง ไม่ตัดสินใจเรื่องสายอนุมัติเอง
 *
 * รายการกลาง คำขอทุกประเภทอยู่หน้าเดียว กรองด้วยประเภท (แท็บ) สถานะ และคำค้น
 * เรียงเก่าสุดขึ้นก่อนเพราะรอมานานกว่า
 *
 * ตาราง 4 คอลัมน์ ผู้ขอ · คำขอ · วันที่ส่ง · ส่งเมื่อ — กดที่ไหนในแถวก็เปิดรายละเอียด (ไม่มีคอลัมน์ปุ่ม)
 * การตัดสินอยู่ในกล่องเดียว: อนุมัติ = บันทึกทันที · ไม่อนุมัติ = กดครั้งแรกเปิดช่องเหตุผล กดอีกครั้งถึงบันทึก
 * คำขอที่ตัดสินแล้วเปิดดูย้อนหลังได้อย่างเดียว ไม่มีปุ่มตัดสิน
 *
 * PM / GM เห็นคำขอของทีมงานที่ยังไม่มีบัญชีเข้าระบบด้วย (emp-requests ที่ to ตรงกับบทบาท)
 * ชื่อและตำแหน่งของผู้ขออ่านจากทะเบียนฝ่ายบุคคล
 *
 * ⚠️ คิวเป็นของ "คน" ไม่ใช่ของบทบาทที่เลือกอยู่ (ผู้ใช้สั่ง 23 ก.ย. 2569)
 * บริษัทมี 18 คน คนหนึ่งควบหลายบทบาทได้ (เช่น อรอนงค์ E12 เป็นทั้งบัญชีและฝ่ายบุคคล)
 * ถ้าอ่านจากบทบาทที่เลือกอยู่บทบาทเดียว ใบที่รอเขาในอีกบทบาทจะหายไปทั้งที่มีคนรออยู่
 * จึงรวมหน้าที่อนุมัติของทุกบทบาทที่บัญชีนี้ถือ (useMyRoles) แล้วบอกทุกใบว่ามาถึงเราในฐานะอะไร
 *
 * แท็บตามต้นแบบของแต่ละบทบาท (22 ก.ย. 2569)
 *   GM (gm-approvals.html) — ทั้งหมด / ลา / โอที · ไม่มีแท็บค่าใช้จ่าย
 *   PM (pm-approvals.html) — ทั้งหมด / โอที / ค่าใช้จ่าย · ไม่มีแท็บลา (GM อนุมัติการลา PM เห็นแค่วันลาในหน้าวางแผน)
 *   แท็บที่ต้นแบบซ่อน ยังโผล่ถ้าสายอนุมัติส่งคำขอประเภทนั้นมาจริง (ผู้ดูแลระบบย้ายสายได้) — ไม่ให้คำขอตกหล่น
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { decideEmpRequest, empFuelKm, undoEmpDecision, useEmpRequests, type EmpRequest } from "@/lib/emp-requests";
import { claimParts, fuelRate, otherDetailLines, type ExpenseClaim } from "@/lib/expense-data";
import { hrPos, isDaily, type PayGroup } from "@/lib/hr-data";
import { lockedUntilIn, timesheetLockedUntilIn, useHr } from "@/lib/hr-store";
import { logChange } from "@/lib/admin-log";
import { listAttachments, openFileInTab, type Attachment } from "@/lib/supabase/files";
import { leaveIdOf } from "@/lib/supabase/leave";
import { otIdOf } from "@/lib/supabase/ot";
import { ConfirmDialog } from "./confirm-dialog";
import { approveClaim, rejectClaim, undoClaimDecision, useAllClaims } from "@/lib/expense-store";
import { idOfClaim } from "@/lib/supabase/expense";
import { baht, daysBetween, thaiDate, thaiMonth, thaiStamp, todayIso } from "@/lib/format";
import { type LeaveRecord } from "@/lib/leave-data";
import {
  approveLeave,
  awaySpans,
  othersAway,
  quotaAfterLeave,
  quotaAfterUsed,
  rejectLeave,
  undoLeaveDecision,
  useAllLeave,
  type AwaySpan,
} from "@/lib/leave-store";
import { type OtRecord } from "@/lib/ot-data";
import { approveOt, rejectOt, undoOtDecision, useAllOt } from "@/lib/ot-store";
import { ROLES, approvesFor, roleLabel, useApprovalRoute, type Role } from "@/lib/role";
import { useMyRoles } from "@/lib/hr-link";
import { useSearchParams } from "next/navigation";
import { formatMinutesOfDay, minutesOfDay } from "@/lib/work-schedule";
import { Sheet } from "./lead-dialogs";
import { OT_MIN_HOURS, OtActualFields, OtAdjustCompare, useOtDecision, type OtReq } from "./ot-actual-fields";
import { OtSelfieReview } from "./ot-selfie-review";
import { SearchBox } from "./sales-ui";
import { EyeIcon } from "./icons";

type Kind = "leave" | "ot" | "expense";
type Status = "pending" | "approved" | "rejected";

/** คำขอหนึ่งใบ — ใช้ร่วมกับหน้าคำขออนุมัติของ CEO (ผู้ใช้สั่ง 5 ต.ค. 2569) */
export type ApprovalRequest = Request;

/** คำขอหนึ่งใบ — รวมสามประเภทให้อยู่ในรูปเดียวกัน */
type Request = {
  kind: Kind;
  /** role = ใบของบทบาทที่ล็อกอินได้ (leave/ot/expense-store) · emp = คำขอของทีมงานตามรหัสพนักงาน */
  src: "role" | "emp";
  /** บทบาทผู้ยื่น — เฉพาะ src = role */
  role?: Role;
  /** ใบนี้มาถึงเราในฐานะบทบาทไหน — คนหนึ่งควบหลายบทบาทได้ ต้องรู้ว่ากำลังตัดสินในฐานะอะไร */
  as: Role;
  /** ชื่อผู้ยื่นและตำแหน่ง */
  name: string;
  sub: string;
  /** id ของใบลา/โอที หรือเดือนของใบเบิก */
  key: string;
  /** รหัสที่ลิงก์ ?req= ของหน้า CEO ใช้ (ใบเบิก = บทบาท-เดือน) — ไม่มีใช้ key (ผู้ใช้สั่ง 5 ต.ค. 2569) */
  ref?: string;
  /** เลขที่เอกสาร (LV-/OT-/EX-) — เอกสารที่ใช้เบิกเงินต้องอ้างอิงได้ */
  no: string;
  status: Status;
  /** เวลาที่ยื่น "yyyy-mm-dd hh:mm" — ใช้เรียงคิว นับวันที่รอ */
  at: string;
  /** หัวข้อคำขอในตาราง — ทำงานล่วงเวลา / ประเภทการลา / ค่าน้ำมัน */
  topic: string;
  /** สรุปหนึ่งบรรทัด — ใช้ค้นหา */
  line: string;
  /** รายการในกล่องรายละเอียด แยกบรรทัด: หัวข้อกับช่วงเวลา / จำนวนรวม / เป็นเงิน */
  lines: string[];
  /** เหตุผลของผู้อนุมัติ — แสดงเมื่อตัดสินแล้ว */
  why: string;
  /** ชั่วโมงที่ขอ — เฉพาะโอที */
  hours?: number;
  /** ชั่วโมงที่อนุมัติจริง — เฉพาะโอทีที่อนุมัติแล้ว (ไม่มี = เท่าที่ขอ) */
  approvedHours?: number | null;
  /** ช่วงเวลาที่ขอ ใช้เทียบกับเวลาตอกบัตรจริงตอนตัดสิน — เฉพาะโอที */
  ot?: OtReq;
  /** สิทธิ์คงเหลือหลังหักใบนี้ — เฉพาะใบลา · ติดลบคือเกินสิทธิ์ (ชุดเดียวกับหน้าของ CEO) */
  quota?: number;
  /** เหตุผลที่ผู้ยื่นเขียนมาเอง — คนละช่องกับเหตุผลของผู้อนุมัติ (why) */
  note?: string;
  /** คนอื่นที่ไม่อยู่ช่วงวันเดียวกัน — เฉพาะใบลา */
  away?: { name: string; text: string }[];
  /** วันสุดท้ายที่ใบนี้ไปตกในรอบเวลา — ใช้ดูว่าอยู่ในรอบที่ปิดไปแล้วหรือยัง (ยกเลิกการอนุมัติ) */
  when?: string;
  /** ใบเบิกที่จ่ายคืนไปแล้วในรอบเงินเดือน — ย้อนไม่ได้ เงินออกไปกับสลิปแล้ว */
  paid?: boolean;
  /** ชื่อคนที่กดตัดสิน — ผู้บริหารไม่มีแฟ้มพนักงาน จึงอ่านจากชื่อที่ใบจดไว้ (รอบที่ 195) */
  by?: string;
  /**
   * รหัสใบเบิกในฐานข้อมูล — เฉพาะ kind = expense
   * ชี้ใบตรง ๆ แทนการเดาจาก "บทบาท + เดือน" ซึ่งไปโดนใบของเพื่อนร่วมตำแหน่งได้
   */
  claimId?: string;
};

/*
 * รหัสแถวบนหน้าจอ — ใบเบิกต้องใช้รหัสใบจริง ไม่ใช่เดือน (รายงานปัญหา APV-P23)
 * ใบเบิกสองใบของคนในบทบาทเดียวกันเดือนเดียวกัน (เห็นพร้อมกันเมื่อเลือก "ทุกสถานะ")
 * เคยได้รหัสซ้ำ React จึงแยกสองแถวไม่ออก แถวหนึ่งค้างอยู่บนสุดทุกคำค้น
 */
function rowKey(item: Request) {
  return `${item.kind}-${item.src}-${item.role ?? ""}-${item.claimId ?? (item.no || item.key)}`;
}

/** โอทีที่อนุมัติไม่เท่าที่ขอ — คืนชั่วโมงที่อนุมัติ · เท่ากันหรือยังไม่อนุมัติคืน null */
function cutHours(r: Request) {
  if (r.kind !== "ot" || r.status !== "approved" || r.approvedHours == null) return null;
  return r.approvedHours !== r.hours ? r.approvedHours : null;
}

const KIND: Record<Kind, string> = {
  ot: "ขอโอที",
  leave: "การลา",
  expense: "เบิกค่าใช้จ่าย",
};

type Tab = { key: "all" | Kind; label: string };

export const TABS: Tab[] = [
  { key: "all", label: "ทั้งหมด" },
  { key: "leave", label: "ลา" },
  { key: "ot", label: "โอที" },
  { key: "expense", label: "ค่าใช้จ่าย" },
];

/** แท็บประเภทที่ต้นแบบแสดงของแต่ละบทบาท — ไม่ระบุคือแสดงครบทุกประเภท */
const ROLE_TABS: Partial<Record<Role, Kind[]>> = {
  gm: ["leave", "ot", "expense"], /* รับคิวโอทีและใบเบิกของ PM เดิมมาด้วย (22 ก.ย. 2569) */
  pm: ["ot", "expense"],
};

const STATUS_OPTS: { value: Status | ""; label: string }[] = [
  { value: "pending", label: "รออนุมัติ" },
  { value: "approved", label: "อนุมัติแล้ว" },
  { value: "rejected", label: "ไม่อนุมัติ" },
  { value: "", label: "ทุกสถานะ" },
];

/** ตัวเลขวัน — จำนวนเต็มไม่ต้องมีทศนิยม (แบบเดียวกับหน้าของ CEO) */
const num2 = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** รอตั้งแต่กี่วันขึ้นไปถึงเป็นตัวแดง */
const WAIT_HOT = 3;

export function ApprovalsPage() {
  /* ทุกบทบาทที่บัญชีนี้ถือ บทบาทที่เลือกอยู่มาก่อนเสมอ — แท็บและคิวจึงเรียงตามบทบาทที่กำลังใช้งาน */
  const myRoles = useMyRoles();
  const leaves = useAllLeave();
  const ots = useAllOt();
  const claims = useAllClaims();
  const extra = useEmpRequests();
  const hr = useHr();
  /* ลิงก์จาก LINE พามาที่แท็บและรายการที่ต้องตัดสิน — /approvals?kind=leave&find=LV-2569-0123 */
  const params = useSearchParams();
  const findId = params.get("find") ?? "";

  /** คำขอประเภทไหนของใครบ้างที่เราต้องอนุมัติ — รวมทุกบทบาทที่ถืออยู่ · ว่างแปลว่าไม่ได้เป็นผู้อนุมัติของใคร */
  const route = useApprovalRoute();
  const duties = useMemo(() => {
    const out: { kind: "leave" | "ot" | "expense"; from: Role; as: Role }[] = [];
    const seen = new Set<string>();
    for (const r of myRoles)
      for (const d of approvesFor(r, route)) {
        /* สายอนุมัติเดียวกันอาจตกมาที่สองบทบาทของคนเดียวกัน — ใบเดียวกันต้องขึ้นใบเดียว */
        if (seen.has(`${d.kind}|${d.from}`)) continue;
        seen.add(`${d.kind}|${d.from}`);
        out.push({ ...d, as: r });
      }
    return out;
  }, [myRoles, route]);

  const all = useMemo(() => {
    const out: Request[] = [];
    /* ใครไม่อยู่วันไหนบ้างทั้งบริษัท — ใบลาของทุกบทบาท บวกคำขอลาของทีมงานที่ยังไม่มีบัญชี
       ถ้าเอาแค่ฝั่งเดียว ผู้อนุมัติจะเห็นครึ่งเดียวแล้วอนุมัติจนไม่เหลือคน */
    const spans: AwaySpan[] = [
      ...awaySpans(leaves),
      ...extra
        .filter((r) => r.kind === "leave" && r.status !== "rejected")
        .map((r) => ({
          id: r.id,
          who: hr.emp.find((x) => x.id === r.emp)?.name ?? r.emp,
          type: r.leaveType ?? "การลา",
          date: r.from ?? "",
          toDate: r.toDate ?? r.from ?? "",
          pending: r.status === "pending",
        })),
    ];
    /*
     * ใบลาจัดคิวตาม approver_role ที่ใบประทับไว้ ไม่ใช่ตำแหน่งในทะเบียน (รายงานปัญหา APV-P24)
     * นักศึกษาฝึกงานมีตำแหน่งเป็นทีมงาน (staff) แต่ใบลาประทับถึงฝ่ายบุคคล ถ้าจัดตามตำแหน่ง
     * ใบจะตกไปอยู่กลุ่ม staff ซึ่ง GM ก็มองไม่เห็น (กติกาอ่านเฉพาะใบที่ประทับถึงบทบาทตัวเอง)
     * และฝ่ายบุคคลก็ไม่เห็นเพราะกลุ่ม intern ว่าง ใบจึงค้างโดยไม่มีใครตัดสินได้
     * ยึด approverRole เป็นหลักแบบเดียวกับใบเบิก · ใบเก่าที่ไม่มีค่านี้ถอยไปใช้ตารางสายอนุมัติ
     */
    const byRouteLeave = new Map(
      duties.filter((d) => d.kind === "leave").map((d) => [d.from, d.as] as const),
    );
    for (const r of ROLES) {
      for (const v of leaves[r.key]) {
        /* ใบลาที่ยกเลิกแล้วไม่เข้าคิวอนุมัติ แต่ยังอยู่ในระบบเป็นประวัติ */
        if (v.status === "ยกเลิก") continue;
        const to = v.approverRole ?? byRouteLeave.get(r.key) ?? null;
        if (!to) continue;
        const as = myRoles.find((m) => m === to);
        if (!as) continue;
        out.push(fromLeave(r.key, v, as, leaves[r.key], spans));
      }
    }
    /*
     * โอทีก็ยึด approverRole ที่ใบประทับไว้แบบเดียวกับใบลา/ใบเบิก (รายงานปัญหา APV-P24)
     * ของเดิมจัดคิวตามตารางสายอนุมัติของตำแหน่ง ใบที่ประทับถึงบทบาทอื่น (เช่นประทับถึงฝ่ายบุคคล
     * แต่ตำแหน่งเป็น staff) จึงตกไปอยู่กลุ่มที่ผิด คนที่ตัดสินได้จริงมองไม่เห็น แล้วเซิร์ฟเวอร์
     * ก็ปฏิเสธคนอื่นด้วย not_approver ใบค้างโดยไม่มีใครอนุมัติได้ · ใบเก่าที่ไม่มีค่านี้ถอยไปใช้ตาราง
     */
    const byRouteOt = new Map(
      duties.filter((d) => d.kind === "ot").map((d) => [d.from, d.as] as const),
    );
    for (const r of ROLES) {
      for (const v of ots[r.key]) {
        if (v.status === "ยกเลิก") continue;
        const to = v.approverRole ?? byRouteOt.get(r.key) ?? null;
        if (!to) continue;
        const as = myRoles.find((m) => m === to);
        if (!as) continue;
        out.push(fromOt(r.key, v, as));
      }
    }
    /*
     * ใบเบิกไม่ได้เดินตามตารางสายอนุมัติของบทบาทเสมอ — ชนิดค่าใช้จ่ายบางชนิดขยับใบ
     * ขึ้นถึงผู้บริหาร (claim_route ในหลังบ้าน) ถ้าจัดคิวจากตารางอย่างเดียว ใบที่ถูกขยับ
     * จะไม่โผล่ทั้งหน้าของหัวหน้าและหน้าของผู้บริหาร พนักงานยื่นแล้วไม่มีใครอนุมัติได้
     * (เจอตอนทดสอบ 7 ธ.ค. 2569) จึงยึด approverRole ที่ใบจดไว้เป็นหลัก
     * ใบที่ไม่มีค่านี้ (ข้อมูลตัวอย่างในเครื่อง) ค่อยถอยไปใช้ตารางสายอนุมัติตามเดิม
     */
    const byRoute = new Map(
      duties.filter((d) => d.kind === "expense").map((d) => [d.from, d.as] as const),
    );
    for (const r of ROLES) {
      for (const v of claims[r.key]) {
        if (v.status === "ร่าง") continue;
        const to = v.approverRole ?? byRoute.get(r.key) ?? null;
        if (!to) continue;
        const as = myRoles.find((m) => m === to);
        if (!as) continue;
        out.push(fromClaim(r.key, v, as));
      }
    }
    /* คิวของ PM / GM — คำขอของทีมงานตามรหัสพนักงาน (ต้นแบบ PM_APPROVALS · gm-approvals) */
    for (const as of myRoles) {
      if (as !== "pm" && as !== "gm") continue;
      for (const r of extra) {
        if (r.to !== as) continue;
        const e = hr.emp.find((x) => x.id === r.emp);
        out.push(fromEmp(r, e?.name ?? r.emp, e ? hrPos(e.pos).label : "", as, spans));
      }
    }
    return out.sort((a, b) => a.at.localeCompare(b.at));
  }, [duties, leaves, ots, claims, extra, hr.emp, myRoles]);

  if (duties.length === 0 && all.length === 0) {
    return (
      <div className="space-y-4">
        <Head />
        <section className="panel glass px-5 py-12 text-center text-[13.5px] text-muted-foreground">
          บทบาท{myRoles.map(roleLabel).join(" และ ")}ไม่ได้เป็นผู้อนุมัติของใคร
        </section>
      </div>
    );
  }

  /* แท็บที่แสดง — ตามต้นแบบของบทบาท บวกประเภทที่มีคำขอเข้ามาจริง */
  /* ควบหลายบทบาทเท่านั้นที่ต้องเห็นว่าใบไหนมาถึงในฐานะอะไร — คนบทบาทเดียวไม่มีอะไรให้สับสน */
  const multi = myRoles.length > 1;
  /* คนที่ควบหลายบทบาทเห็นแท็บของทุกบทบาทรวมกัน ไม่งั้นใบของอีกบทบาทจะไม่มีแท็บให้เปิด */
  const tabs = TABS.filter((t) => {
    if (t.key === "all") return true;
    const k = t.key;
    return myRoles.some((r) => !ROLE_TABS[r] || ROLE_TABS[r]!.includes(k)) || all.some((r) => r.kind === k);
  });

  return (
    <div className="space-y-4">
      <Head />
      <ApprovalsBoard all={all} tabs={tabs} multi={multi} findId={findId} />
    </div>
  );
}

/**
 * แถบแท็บ ตัวกรอง ตาราง/รายการมือถือ และกล่องรายละเอียด — ใช้ทั้งหน้า /approvals และ /ceo/approvals?k=time
 * (ผู้ใช้สั่ง 5 ต.ค. 2569) หน้าที่เรียกเป็นคนรวบรวมคิวของตัวเองมาให้ (all) ส่วนนี้ไม่รู้ว่าใครเป็นผู้อนุมัติ
 *
 * fixedOt = ผู้ตัดสินแก้ชั่วโมงโอทีไม่ได้ (CEO) — อนุมัติเท่าที่ขอทันที ไม่มีช่องกรอกชั่วโมง
 * openId  = ลิงก์ ?req= — เปิดรายละเอียดของใบนั้นให้เลยเมื่อคิวโหลดเสร็จ
 */
export function ApprovalsBoard({
  all,
  tabs,
  multi = false,
  findId = "",
  openId = "",
  fixedOt = false,
}: {
  all: Request[];
  tabs: Tab[];
  multi?: boolean;
  findId?: string;
  openId?: string;
  fixedOt?: boolean;
}) {
  /* ลิงก์จาก LINE พามาที่แท็บที่ต้องตัดสิน — ?kind=leave */
  const params = useSearchParams();
  const wantKind = params.get("kind");
  const [tab, setTab] = useState<"all" | Kind>(
    wantKind === "leave" || wantKind === "ot" || wantKind === "expense" ? wantKind : "all",
  );
  const [status, setStatus] = useState<Status | "">("pending");
  const [q, setQ] = useState("");
  const [viewing, setViewing] = useState<Request | null>(null);
  /* กล่องรายละเอียดเปิดมาเพื่ออะไร — ดูอย่างเดียว · ใส่เหตุผลไม่อนุมัติ · ยืนยันชั่วโมงโอทีก่อนอนุมัติ (ผู้ใช้สั่ง 5 ต.ค. 2569) */
  const [mode, setMode] = useState<"view" | "reject" | "approve">("view");
  const today = todayIso();

  /*
   * ยกเลิกการอนุมัติ (ผู้ใช้สั่ง 12 ต.ค. 2569) — เดิมกดอนุมัติผิดคนแล้วแก้ไม่ได้เลย
   * ย้อนได้เฉพาะใบที่ยังไม่ไหลไปถึงเงิน: ไม่อยู่ในรอบเวลาที่ปิดแล้ว และใบเบิกต้องยังไม่จ่ายคืน
   * ทำตามแบบเดียวกับการเปิดรอบเงินเดือน (reopenPayrunWithReason) คือบังคับกรอกเหตุผทุกครั้ง
   */
  const hr = useHr();
  /* ล็อกถึงวันหลังสุดของสองเส้น — รอบเงินเดือนที่ปิดแล้ว และรอบเวลาทำงานที่ปิดแล้ว
     ฝ่ายบุคคลปิดตารางเวลาก่อนปิดเงินเดือนเสมอ ถ้าดูแค่เส้นเงินเดือนจะมีช่องให้ย้อนของที่ปิดไปแล้ว */
  /*
   * ล็อกแยกตามกลุ่มจ่ายของเจ้าของใบ เหมือนฐานข้อมูล (รายงานปัญหา APV-P17)
   * ของเดิมใช้รอบล่าสุดของกลุ่มใดก็ได้ ปิดกลุ่มเดียวแล้วปุ่มของอีกกลุ่มจางทั้งที่ย้อนได้
   */
  const lockIn = (group: PayGroup) =>
    [lockedUntilIn(hr, group), timesheetLockedUntilIn(hr, group)].filter(Boolean).sort().pop();
  const groupOfName = (name: string) => {
    const e = hr.emp.find((x) => x.name.trim() === name.trim());
    return e && isDaily(e) ? ("day" as const) : ("month" as const);
  };
  const [undoing, setUndoing] = useState<Request | null>(null);
  const [undoWhy, setUndoWhy] = useState("");
  /* เหตุที่ย้อนไม่สำเร็จ — ว่างคือยังไม่มีปัญหา (รายงานปัญหา APV-P12) */
  const [undoErr, setUndoErr] = useState("");
  /* เหตุที่ฐานข้อมูลไม่รับการตัดสิน — เช่นใบถูกตัดสินไปแล้วจากอีกเครื่อง หรือลาเกินสิทธิ์
     เดิมกดแล้วเงียบได้ เพราะเขียนลงเครื่องไม่เคยพลาด */
  const [failed, setFailed] = useState("");

  /** เหตุผลที่ย้อนไม่ได้ — ว่างคือย้อนได้ */
  const frozen = (item: Request) => {
    if (item.paid) return "ใบนี้จ่ายคืนไปแล้วในรอบเงินเดือน ต้องเปิดรอบก่อน";
    const lock = lockIn(groupOfName(item.name));
    if (lock && item.when && item.when <= lock)
      return `อยู่ในรอบเวลาที่ปิดแล้วถึง ${thaiDate(lock)} ต้องเปิดรอบก่อน`;
    return "";
  };

  /*
   * ย้อนคำตัดสิน — ต้องคืนเหตุจริงที่ระบบไม่รับ (รายงานปัญหา APV-P12)
   * ของเดิมคืนแค่จริง/เท็จ กล่องจึงขึ้น "กรอกเหตุผลก่อนยืนยัน" ทั้งที่กรอกแล้ว
   */
  async function applyUndo(item: Request, why: string): Promise<{ ok: boolean; message?: string }> {
    const res =
      item.src === "emp"
        ? { ok: undoEmpDecision(item.key, why) }
        : item.kind === "leave"
          ? await undoLeaveDecision(item.role!, item.key, why)
          : item.kind === "ot"
            ? await undoOtDecision(item.role!, item.key, why)
            : await undoClaimDecision(item.role!, item.key, why, item.claimId);
    if (!res.ok) {
      return { ok: false, message: "message" in res ? res.message : "ยกเลิกการอนุมัติไม่สำเร็จ" };
    }
    logChange(
      "คำขออนุมัติ",
      `ยกเลิกการอนุมัติ ${KIND[item.kind]} ${item.no} ของ ${item.name} — ${why.trim()}`,
    );
    return { ok: true };
  }

  /* ?req= เปิดรายละเอียดของใบนั้นครั้งเดียว — คิวอ่านจาก localStorage จึงรอจนเจอใบก่อน
     ปรับสถานะระหว่างเรนเดอร์ ไม่ใช่ใน effect (กฎ react-hooks ของโปรเจคนี้ห้าม setState ใน effect) */
  const [opened, setOpened] = useState("");
  const hitOpen = openId && opened !== openId ? all.find((r) => sameId(r, openId)) : undefined;
  if (hitOpen) {
    setOpened(openId);
    /* ใบที่ตัดสินแล้วต้องเห็นในรายการด้วย — ขยายตัวกรองเป็นทุกสถานะ */
    if (hitOpen.status !== "pending") setStatus("");
    setMode("view");
    setViewing(hitOpen);
  }

  /* ?kind= ชี้ไปแท็บที่บทบาทนี้ไม่มี — กลับไปแท็บทั้งหมด */
  const cur = tabs.some((t) => t.key === tab) ? tab : "all";
  const byStatus = all.filter((r) => !status || r.status === status);
  const count = (k: "all" | Kind) => byStatus.filter((r) => k === "all" || r.kind === k).length;
  const term = q.trim().toLowerCase();
  const rows = byStatus.filter(
    (r) =>
      (cur === "all" || r.kind === cur) &&
      (!term || `${r.no} ${r.name} ${r.topic} ${r.line}`.toLowerCase().includes(term)),
  );

  /* ปุ่มตัดสินในรายการ — ใช้กติกาเดียวกับกล่องรายละเอียด (ผู้ใช้สั่ง 5 ต.ค. 2569)
     ไม่อนุมัติต้องมีเหตุผล → เปิดกล่องที่ช่องเหตุผล · โอทีที่ต้องเทียบเวลาตอกบัตร → เปิดกล่องให้ยืนยันชั่วโมงก่อน */
  const open = (item: Request, m: "view" | "reject" | "approve" = "view") => {
    setMode(m);
    setViewing(item);
  };
  /*
   * กันอนุมัติซ้อนจากการกดรัว (พบตอนทดสอบ 8 ต.ค. 2569)
   * พออนุมัติใบแรก แถวนั้นหายจากคิว แถวถัดไปเลื่อนขึ้นมาอยู่ใต้เมาส์พอดี
   * คลิกครั้งที่สองของดับเบิลคลิกจึงไปอนุมัติใบของคนอื่นทันที และอนุมัติแล้วย้อนไม่ได้
   * จึงไม่รับคำสั่งอนุมัติซ้ำภายในครึ่งวินาทีหลังเพิ่งตัดสินไป
   */
  const justDecided = useRef(false);
  const tooSoon = () => {
    if (justDecided.current) return true;
    justDecided.current = true;
    setTimeout(() => {
      justDecided.current = false;
    }, 600);
    return false;
  };
  const quickApprove = (item: Request) => {
    if (tooSoon()) return;
    const run = (hours?: number) =>
      void applyDecision(item, true, "", hours).then((r) => {
        if (!r.ok && r.message) setFailed(r.message);
      });
    /* CEO แก้ชั่วโมงโอทีไม่ได้ — อนุมัติเท่าที่ขอทันที ไม่ผ่านขั้นยืนยันชั่วโมง (ผู้ใช้สั่ง 5 ต.ค. 2569) */
    if (item.kind === "ot" && fixedOt) return run(item.hours ?? 0);
    if (item.kind === "ot" && item.ot) return open(item, "approve");
    run();
  };
  /* ชั่วโมงที่ขอต่ำกว่าขั้นต่ำ — อนุมัติเท่าที่ขอไม่ได้ ต้องไม่อนุมัติ (กติกาเดิมของหน้า CEO) */
  const cannotApprove = (item: Request) => fixedOt && item.kind === "ot" && (item.hours ?? 0) < OT_MIN_HOURS;
  const decide = (item: Request, big: boolean) => (
    <>
      <button
        type="button"
        className={`btn justify-center border border-[rgba(192,18,31,.35)] bg-transparent !text-destructive hover:!border-destructive hover:bg-[var(--destructive-soft)] ${big ? "h-10 w-full rounded-[10px]" : "h-[30px] px-3"}`}
        onClick={(e) => {
          e.stopPropagation();
          if (tooSoon()) return;
          open(item, "reject");
        }}
      >
        ไม่อนุมัติ
      </button>
      <button
        type="button"
        className={`btn solid justify-center !bg-[#14875A] !text-white hover:!bg-[#0F7049] disabled:opacity-40 ${big ? "h-10 w-full rounded-[10px]" : "h-[30px] px-3"}`}
        disabled={cannotApprove(item)}
        title={
          cannotApprove(item)
            ? `ชั่วโมงที่ขอต่ำกว่าขั้นต่ำ ${OT_MIN_HOURS.toFixed(2)} ชม. — อนุมัติไม่ได้`
            : item.kind === "ot" && item.ot && !fixedOt
              ? "เปิดรายละเอียดเพื่อยืนยันชั่วโมงโอทีก่อนอนุมัติ"
              : undefined
        }
        onClick={(e) => {
          e.stopPropagation();
          quickApprove(item);
        }}
      >
        อนุมัติ
      </button>
    </>
  );

  return (
    <>
      {/* แถบแท็บและตัวกรองอยู่นอกการ์ดตาราง ตามต้นแบบ (.apbar) */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="tabs">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              className={cur === t.key ? "on" : ""}
              onClick={() => setTab(t.key)}
            >
              {t.label} <b>{count(t.key)}</b>
            </button>
          ))}
        </div>
        {/* มือถือ: ช่องค้นหากับตัวกรองสถานะอยู่แถวเดียวกัน ค้นหากินที่ที่เหลือ */}
        <div className="flex w-full flex-wrap items-center gap-2.5 max-sm:flex-nowrap sm:ml-auto sm:w-auto sm:flex-nowrap">
          <div className="w-full max-sm:min-w-0 max-sm:flex-1 sm:w-[260px]">
            <SearchBox value={q} onChange={setQ} placeholder="ค้นหาผู้ขอหรือรายละเอียด" />
          </div>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as Status | "")}
            aria-label="กรองตามสถานะ"
            className="field-control h-9 !w-[150px] flex-none cursor-pointer pr-8 text-[13px] max-sm:h-10 max-sm:!w-[124px]"
          >
            {STATUS_OPTS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* มือถือ: แถวละคำขอ กดทั้งแถวเปิดรายละเอียด ชื่อผู้ขอกับเรื่องที่ขออยู่ซ้าย รอมากี่วันอยู่ขวา */}
      <section className="panel glass sm:hidden">
        {rows.length === 0 ? (
          <p className="py-[30px] text-center text-[13px] text-muted-foreground">ไม่มีคำขอตามเงื่อนไขที่เลือก</p>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((item) => {
              const wait = daysBetween(item.at.split(" ")[0], today);
              const hot = wait >= WAIT_HOT && item.status === "pending";
              const hit = sameId(item, findId);
              return (
                <li key={rowKey(item)}>
                  <button
                    type="button"
                    aria-label={`เปิดคำขอของ ${item.name}`}
                    onClick={() => open(item)}
                    className={`flex min-h-[64px] w-full items-center gap-3 px-4 py-3 text-left active:bg-muted ${
                      hit ? "ring-2 ring-primary ring-inset" : ""
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <b className="block truncate text-[14px] font-semibold">{item.name}</b>
                      <span className="block truncate text-[11.5px] text-muted-foreground">{item.sub}</span>
                      <span className="mt-1 block text-[13px] leading-snug">
                        {item.topic}
                        {cutHours(item) != null && (
                          <span className="text-[11.5px] text-muted-foreground"> · อนุมัติ {cutHours(item)?.toFixed(2)} ชม.</span>
                        )}
                        {multi && (
                          <span className="block truncate text-[11.5px] text-muted-foreground">
                            มาถึงคุณในฐานะ {roleLabel(item.as)}
                          </span>
                        )}
                        {/* ไม่แสดงรหัสคำขอในรายการ — ดูได้ในรายละเอียด (ผู้ใช้สั่ง 5 ต.ค. 2569) */}
                        <span className="num block truncate text-[11.5px] text-muted-foreground">
                          ส่ง {thaiDate(item.at.split(" ")[0])}
                        </span>
                      </span>
                    </span>
                    <span
                      className={`flex-none text-right text-[12px] whitespace-nowrap ${
                        hot ? "font-semibold text-destructive" : "text-muted-foreground"
                      }`}
                    >
                      {wait <= 0 ? "วันนี้" : wait === 1 ? "เมื่อวาน" : `${wait} วันก่อน`}
                    </span>
                    <span aria-hidden className="flex-none text-[18px] leading-none text-muted-foreground">
                      ›
                    </span>
                  </button>
                  {/* ปุ่มตัดสินใต้รายการที่รออนุมัติ (ผู้ใช้สั่ง 5 ต.ค. 2569) */}
                  {item.status === "pending" && (
                    <div className="grid grid-cols-2 gap-2.5 px-4 pb-3">{decide(item, true)}</div>
                  )}
                  {/* ใบที่ตัดสินแล้วบนมือถือ — ปุ่มย้อนเต็มความกว้างเหมือนปุ่มตัดสิน */}
                  {item.status !== "pending" && (
                    <div className="px-4 pb-3">
                      <UndoButton
                        item={item}
                        why={frozen(item)}
                        wide
                        onPick={() => {
                          setUndoWhy("");
                          setUndoErr("");
                          setUndoing(item);
                        }}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="panel glass flex flex-col max-sm:hidden">
        <div className="scroll-stable min-h-0 flex-1 overflow-auto">
          <table className="data-table cards-sm min-w-[820px]">
            <thead>
              <tr>
                <th style={{ width: 210 }}>ผู้ขอ</th>
                <th>คำขอ</th>
                {/* วันที่ส่งแยกคอลัมน์ · ไม่แสดงรหัสคำขอ (ผู้ใช้สั่ง 5 ต.ค. 2569) */}
                <th style={{ width: 140 }}>วันที่ส่ง</th>
                <th style={{ width: 130 }}>ส่งเมื่อ</th>
                {/* คอลัมน์ปุ่ม: ดูรายละเอียด · ไม่อนุมัติ · อนุมัติ (ผู้ใช้สั่ง 5 ต.ค. 2569) */}
                <th style={{ width: 260 }} aria-label="จัดการ" />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-[30px] text-center text-muted-foreground">
                    ไม่มีคำขอตามเงื่อนไขที่เลือก
                  </td>
                </tr>
              ) : (
                rows.map((item) => {
                  const wait = daysBetween(item.at.split(" ")[0], today);
                  const hot = wait >= WAIT_HOT && item.status === "pending";
                  const hit = sameId(item, findId);
                  return (
                    <tr
                      key={rowKey(item)}
                      tabIndex={0}
                      style={{ cursor: "pointer" }}
                      aria-label={`เปิดคำขอของ ${item.name}`}
                      className={`hover:[&>td]:bg-[rgba(208,2,27,.04)] ${hit ? "ring-2 ring-primary ring-inset" : ""}`}
                      onClick={() => open(item)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          open(item);
                        }
                      }}
                    >
                      <td data-label="ผู้ขอ">
                        <b className="block font-semibold">{item.name}</b>
                        <span className="why">{item.sub}</span>
                      </td>
                      <td data-label="คำขอ">
                        {item.topic}
                        {/* เลขที่ใบในตาราง (รอบที่ 167) — ผู้อนุมัติเห็นแต่ชื่อกับประเภท
                            พอจะคุยกับฝ่ายบุคคลหรือตามย้อนทีหลังต้องเปิดเข้าไปดูทีละใบ */}
                        {/^(LV|OT|EX)-/.test(item.no) && (
                          <span className="why num block">{item.no}</span>
                        )}
                        {cutHours(item) != null && (
                          <span className="why block">อนุมัติ {cutHours(item)?.toFixed(2)} ชม.</span>
                        )}
                        {multi && <span className="why block">มาถึงคุณในฐานะ {roleLabel(item.as)}</span>}
                      </td>
                      <td data-label="วันที่ส่ง" className="num text-[12.5px] whitespace-nowrap text-muted-foreground">
                        {thaiDate(item.at.split(" ")[0])}
                      </td>
                      <td
                        data-label="ส่งเมื่อ"
                        className={`text-[12.5px] whitespace-nowrap ${hot ? "font-semibold text-destructive" : "text-muted-foreground"}`}
                        title={hot ? `รอนานเกิน ${WAIT_HOT} วัน` : undefined}
                      >
                        {wait <= 0 ? "วันนี้" : wait === 1 ? "เมื่อวาน" : `${wait} วันก่อน`}
                      </td>
                      <td data-label="" className="text-right">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            aria-label="ดูรายละเอียด"
                            title="ดูรายละเอียด"
                            className="grid size-[30px] flex-none place-items-center rounded-[8px] border border-border text-muted-foreground transition-colors hover:border-primary hover:text-primary"
                            onClick={(e) => {
                              e.stopPropagation();
                              open(item);
                            }}
                          >
                            <EyeIcon className="size-4" strokeWidth={1.9} />
                          </button>
                          {item.status === "pending" ? (
                            decide(item, false)
                          ) : (
                            <>
                              <span className={`tag ${item.status === "approved" ? "t-ok" : "t-late"}`}>
                                <i />
                                {item.status === "approved" ? "อนุมัติแล้ว" : "ไม่อนุมัติ"}
                              </span>
                              <UndoButton item={item} why={frozen(item)} onPick={() => {
                                setUndoWhy("");
                                setUndoErr("");
                                setUndoing(item);
                              }} />
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {viewing && (
        <RequestDialog item={viewing} mode={mode} fixedOt={fixedOt} onClose={() => setViewing(null)} />
      )}

      <ConfirmDialog
        open={Boolean(undoing)}
        tone="destructive"
        title="ยกเลิกการอนุมัติ"
        description={
          undoing
            ? `${KIND[undoing.kind]} ${undoing.no} ของ ${undoing.name} จะกลับไปรออนุมัติใหม่ ผู้ยื่นจะเห็นว่าใบถูกดึงกลับ`
            : ""
        }
        detail={
          <div className="text-left">
            <label className="block text-[12.5px] font-semibold" htmlFor="undo-why">
              เหตุผลที่ย้อน (ต้องกรอก)
            </label>
            <textarea
              id="undo-why"
              value={undoWhy}
              onChange={(e) => {
                setUndoWhy(e.target.value);
                setUndoErr("");
              }}
              placeholder="เช่น กดอนุมัติผิดใบ หรือผู้ยื่นแจ้งแก้ไขวันลา"
              className="field-control mt-1.5 h-[72px] resize-y py-2.5 leading-relaxed"
            />
            {undoErr && (
              <p role="alert" className="mt-1.5 text-[12.5px] text-destructive">
                {undoErr}
              </p>
            )}
          </div>
        }
        confirmLabel="ยกเลิกการอนุมัติ"
        onConfirm={() => {
          if (!undoing) return;
          if (!undoWhy.trim()) return setUndoErr("กรอกเหตุผลก่อนยืนยัน");
          const item = undoing;
          /* ต่อฐานข้อมูลแล้วการย้อนต้องรอคำตอบจากฐานข้อมูลก่อน
             ไม่ปิดกล่องทิ้งไว้เฉย ๆ ทั้งที่อาจย้อนไม่สำเร็จ */
          void applyUndo(item, undoWhy).then((res) => {
            if (!res.ok) return setUndoErr(res.message || "ยกเลิกการอนุมัติไม่สำเร็จ");
            setUndoing(null);
            setUndoWhy("");
            setUndoErr("");
          });
        }}
        onCancel={() => setUndoing(null)}
      />

      <ConfirmDialog
        open={Boolean(failed)}
        tone="destructive"
        title="ทำรายการไม่สำเร็จ"
        description={failed}
        confirmLabel="เข้าใจแล้ว"
        cancelLabel="ปิด"
        onConfirm={() => setFailed("")}
        onCancel={() => setFailed("")}
      />
    </>
  );
}

/*
 * ปุ่มยกเลิกการอนุมัติในแถวที่ตัดสินไปแล้ว
 * ย้อนไม่ได้ก็ยังเห็นปุ่ม แต่กดไม่ลงและบอกเหตุผลไว้ในคำบรรยาย — ซ่อนไปเฉย ๆ คนจะหาไม่เจอ
 * แล้วเข้าใจว่าระบบย้อนไม่ได้เลย
 */
function UndoButton({
  item,
  why,
  wide,
  onPick,
}: {
  item: Request;
  why: string;
  /** เต็มความกว้าง — รายการบนมือถือ */
  wide?: boolean;
  onPick: () => void;
}) {
  const label = `ยกเลิกการอนุมัติ ${item.no}`;
  return (
    <button
      type="button"
      disabled={Boolean(why)}
      title={why || label}
      aria-label={why ? `${label} — ${why}` : label}
      className={`rounded-[8px] border border-border text-[12.5px] font-medium text-muted-foreground transition-colors hover:border-destructive hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40 ${
        wide ? "h-10 w-full" : "h-[30px] flex-none px-2.5"
      }`}
      onClick={(e) => {
        e.stopPropagation();
        onPick();
      }}
    >
      ยกเลิกการอนุมัติ
    </button>
  );
}

/** ใบนี้คือรหัสที่ลิงก์ชี้มาไหม — ?find= ของ GM ใช้ key · ?req= ของ CEO ใช้ ref */
function sameId(item: Request, id: string) {
  return Boolean(id) && (item.ref ?? item.key) === id;
}

function Head() {
  return (
    <div className="bar">
      <div>
        <h1>คำขออนุมัติ</h1>
      </div>
    </div>
  );
}

/**
 * รายละเอียดคำขอ + ตัดสินในกล่องเดียว
 * อนุมัติ = บันทึกทันที · ไม่อนุมัติ = กดครั้งแรกเปิดช่องเหตุผล กดอีกครั้งถึงบันทึก (ต้องมีเหตุผล)
 */
/*
 * ไฟล์แนบของใบนี้ — ผู้อนุมัติต้องกดเปิดดูได้จริง ไม่ใช่เห็นแค่ชื่อไฟล์
 * ถังเป็นแบบส่วนตัว จึงขอลิงก์ชั่วคราวตอนกด ไม่ได้ฝังลิงก์ถาวรไว้ในหน้า
 */
function Attachments({ item }: { item: Request }) {
  const [files, setFiles] = useState<Attachment[]>([]);
  /* เปิดไฟล์ไม่ได้ต้องบอก ไม่ใช่เงียบ (รายงานปัญหา APV-P15) */
  const [openFail, setOpenFail] = useState("");
  const { kind, no, role, key, claimId } = item;

  useEffect(() => {
    let alive = true;
    void (async () => {
      /* ใบลากับใบโอทีอ้างด้วยเลขที่ใบ ส่วนใบเบิกอ้างด้วย "บทบาท + เดือน" ตามที่คิวใช้ */
      const id =
        kind === "leave"
          ? no && (await leaveIdOf(no))
          : kind === "ot"
            ? no && (await otIdOf(no))
            : claimId || (role && (await idOfClaim(role, key)));
      if (!id) return;
      const list = await listAttachments(kind, id);
      if (alive) setFiles(list);
    })();
    return () => {
      alive = false;
    };
  }, [kind, no, role, key, claimId]);

  if (!files.length) return null;
  return (
    <Kv
      label="เอกสารแนบ"
      value={
        <span className="flex flex-wrap gap-2">
          {files.map((f) => (
            <button
              key={f.id}
              type="button"
              className="btn glass-thin btn-mini"
              /*
               * เปิดแท็บไว้ก่อนแล้วค่อยใส่ลิงก์ — รอ await แล้วค่อย window.open
               * เบราว์เซอร์ที่เข้มเรื่องหน้าต่างเด้ง (Safari) บล็อกทิ้งเงียบ ๆ (รายงานปัญหา APV-P15)
               */
              onClick={() => {
                setOpenFail("");
                void openFileInTab(f.path).then((ok) => {
                  if (!ok) setOpenFail(`เปิดไฟล์ ${f.name} ไม่ได้ — ลองใหม่อีกครั้ง`);
                });
              }}
            >
              {f.name}
            </button>
          ))}
          {openFail && <span className="text-[12px] text-destructive">{openFail}</span>}
        </span>
      }
    />
  );
}

function RequestDialog({
  item,
  mode = "view",
  fixedOt = false,
  onClose,
}: {
  item: Request;
  /** CEO — เห็นชั่วโมงโอทีแบบอ่านอย่างเดียว อนุมัติเท่าที่ขอ (ผู้ใช้สั่ง 5 ต.ค. 2569) */
  fixedOt?: boolean;
  /**
   * view = ดูรายละเอียดอย่างเดียว ไม่มีปุ่มตัดสิน (ตัดสินที่ปุ่มในตาราง · ผู้ใช้สั่ง 5 ต.ค. 2569)
   * reject = เปิดที่ช่องเหตุผล มีแค่ปุ่มยืนยันไม่อนุมัติ · approve = ยืนยันชั่วโมงโอที มีแค่ปุ่มอนุมัติ
   */
  mode?: "view" | "reject" | "approve";
  onClose: () => void;
}) {
  const done = item.status !== "pending";
  const [rejecting, setRejecting] = useState(mode === "reject");
  const [why, setWhy] = useState("");
  const [warn, setWarn] = useState(false);
  /* เหตุที่บันทึกไม่ผ่าน — ขึ้นในกล่องเดิม ไม่ปิดกล่องทิ้ง */
  const [fail, setFail] = useState("");
  /* โอทีที่รอตัดสิน — เทียบเวลาตอกบัตรจริง ให้แก้ชั่วโมงก่อนอนุมัติ */
  const ot = useOtDecision(!done && item.ot ? item.ot : null);
  const cut = cutHours(item);

  /* ปิดกล่องเมื่อบันทึกผ่านเท่านั้น พลาดแล้วค้างกล่องไว้พร้อมเหตุผล
     ไม่ปิดทิ้งไปเฉย ๆ ให้คนเข้าใจผิดว่าอนุมัติไปแล้ว */
  const run = (job: Promise<{ ok: boolean; message?: string }>) =>
    void job.then((r) => (r.ok ? onClose() : setFail(r.message ?? "บันทึกไม่สำเร็จ")));

  function reject() {
    if (!rejecting) return setRejecting(true);
    if (!why.trim()) return setWarn(true);
    run(applyDecision(item, false, why.trim()));
  }

  function approve() {
    if (item.kind === "ot" && item.ot && fixedOt) {
      if (ot.tooSmall) return;
      run(applyDecision(item, true, ot.comment.trim(), item.hours ?? ot.asked));
    } else if (item.kind === "ot" && item.ot) {
      /* ต่ำกว่า 0.5 ชม. หรือยังไม่ยืนยันชั่วโมงเมื่อบัตรตอกไม่ครอบคลุม — อนุมัติไม่ได้ */
      if (!ot.ready) return;
      run(applyDecision(item, true, ot.finalComment(), ot.hours));
    } else run(applyDecision(item, true, ""));
  }

  return (
    <Sheet
      title={`${KIND[item.kind]} ${item.name}`}
      onClose={onClose}
      footer={
        done || mode === "view" ? null : (
          /* มีแค่ปุ่มของงานที่เปิดมาทำ + ยกเลิก */
          <div className="grid w-full grid-cols-2 gap-3">
            <button
              type="button"
              className="btn glass-thin h-12 w-full justify-center rounded-[12px] text-[15px]"
              onClick={onClose}
            >
              ยกเลิก
            </button>
            {mode === "reject" ? (
            <button
              type="button"
              className="btn solid h-12 w-full justify-center rounded-[12px] !bg-primary text-[15px] !text-white hover:!bg-[#B00018]"
              onClick={reject}
            >
              {rejecting ? "ยืนยันไม่อนุมัติ" : "ไม่อนุมัติ"}
            </button>
            ) : (
            <button
              type="button"
              /* ปุ่มที่กดไม่ได้ต้องดูจางเหมือนปุ่มในแถว — คลาสสี important ทับสไตล์ปิดใช้งาน (รายงานปัญหา APV-P21) */
              className="btn solid h-12 w-full justify-center rounded-[12px] !bg-[#14875A] text-[15px] !text-white hover:!bg-[#0F7049] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:!bg-[#14875A]"
              onClick={approve}
              disabled={item.kind === "ot" && Boolean(item.ot) && (fixedOt ? ot.tooSmall : !ot.ready)}
            >
              อนุมัติ
            </button>
            )}
          </div>
        )
      }
    >
      <dl className="mt-1 grid grid-cols-[104px_minmax(0,1fr)] gap-x-3.5 gap-y-2 text-[13.5px]">
        <Kv label="เลขที่" value={<span className="num font-semibold">{item.no || "—"}</span>} />
        <Kv label="ผู้ยื่น" value={item.name} />
        <Kv label="ประเภท" value={KIND[item.kind]} />
        <Kv
          label="รายการ"
          value={
            <span className="block leading-[1.8]">
              {item.lines.map((l) => (
                <span key={l} className="block">
                  <NumBold text={l} />
                </span>
              ))}
            </span>
          }
        />
        {/* สิทธิ์คงเหลือหลังลา — ตัวเลขชุดเดียวกับที่ CEO เห็น (quotaAfterLeave) */}
        {item.quota !== undefined && (
          <Kv
            label="เหลือสิทธิ์หลังลา"
            value={
              item.quota >= 0 ? (
                <span className="num font-semibold">{num2(item.quota)} วัน</span>
              ) : (
                <span className="num font-semibold text-destructive">เกินสิทธิ์ {num2(-item.quota)} วัน — ส่วนที่เกินนับเป็นขาดงาน หักจากเงินเดือน</span>
              )
            }
          />
        )}
        {/* เหตุผลที่ผู้ยื่นเขียนมา — ตัดสินโดยไม่อ่านเหตุผลไม่ได้ */}
        {/* โอทีของคิว CEO มีเหตุผลผู้ยื่นมาด้วย (note) — คิวของ GM ใส่ note เฉพาะใบลา จึงเหมือนเดิม (ผู้ใช้สั่ง 5 ต.ค. 2569) */}
        {(item.kind === "leave" || Boolean(item.note)) && (
          <Kv label="เหตุผลของผู้ยื่น" value={item.note || "ไม่ได้เขียนเหตุผล"} />
        )}
        <Attachments item={item} />
        <Kv label="ยื่นเมื่อ" value={thaiStamp(item.at)} />
        {/* คนหนึ่งควบหลายบทบาทได้ — บอกให้ชัดว่ากำลังตัดสินใบนี้ในฐานะอะไร จะได้ไม่สับสน */}
        <Kv label="ถึงคุณในฐานะ" value={roleLabel(item.as)} />
        {done && (
          <Kv
            label="ผล"
            value={
              item.status === "approved"
                ? cut != null
                  ? `อนุมัติ ${cut.toFixed(2)} ชม. (ขอ ${(item.hours ?? 0).toFixed(2)} ชม.)`
                  : "อนุมัติแล้ว"
                : "ไม่อนุมัติ"
            }
          />
        )}
        {done && item.by && <Kv label="ผู้ตัดสิน" value={item.by} />}
        {done && item.why && <Kv label="เหตุผล" value={item.why} />}
      </dl>

      {/* ใครไม่อยู่ช่วงเดียวกันบ้าง — ข้อที่การอนุมัติลาตัดสินจากมันจริง ๆ */}
      {item.away && (
        <section className="mt-4 border-t border-border pt-3.5">
          <h3 className="mb-2 text-[12.5px] font-semibold text-muted-foreground">คนอื่นที่ไม่อยู่ช่วงวันเดียวกัน</h3>
          {item.away.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">ไม่มีใครลาทับช่วงวันนี้</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {item.away.map((a) => (
                <li key={`${a.name}-${a.text}`} className="rounded-[10px] bg-muted px-3 py-2 text-[13px]">
                  <b className="font-semibold">{a.name}</b>
                  <span className="ml-2 text-[12.5px] text-muted-foreground">{a.text}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {item.kind === "ot" && item.ot && !rejecting && (
        <div className="mt-4 border-t border-border pt-3.5">
          <OtAdjustCompare req={item.ot} />
        </div>
      )}

      {!done && item.kind === "ot" && item.ot && !rejecting && (
        <div className="mt-4 border-t border-border pt-3.5">
          <OtActualFields d={ot} idPrefix={`appr-${item.key}`} fixed={fixedOt} />
        </div>
      )}

      {item.kind === "ot" && !rejecting && (
        <div className="mt-4 border-t border-border pt-3.5">
          <OtSelfieReview otNo={item.no} />
        </div>
      )}

      {rejecting && !done && (
        <div className="mt-4">
          <label htmlFor="appr-why" className="mb-1.5 block text-[12.5px] font-semibold text-muted-foreground">
            เหตุผลที่ไม่อนุมัติ
          </label>
          <textarea
            id="appr-why"
            autoFocus
            value={why}
            onChange={(e) => {
              setWhy(e.target.value);
              if (e.target.value) setWarn(false);
            }}
            placeholder="บอกให้ผู้ยื่นรู้ว่าต้องแก้อะไร"
            className="field-control h-[78px] w-full resize-y rounded-[10px] px-[11px] py-[9px] text-[13.5px] leading-[1.5]"
          />
          {warn && (
            <p className="mt-[9px] rounded-[11px] border border-[rgba(192,18,31,.2)] bg-[var(--destructive-soft)] px-[13px] py-2.5 text-[12.5px] leading-[1.55] text-destructive">
              ไม่อนุมัติต้องระบุเหตุผล เพื่อให้ผู้ยื่นรู้ว่าต้องแก้อะไร
            </p>
          )}
        </div>
      )}

      {fail && (
        <p
          role="alert"
          className="mt-4 rounded-[11px] border border-[rgba(192,18,31,.2)] bg-[var(--destructive-soft)] px-[13px] py-2.5 text-[12.5px] leading-[1.55] text-destructive"
        >
          {fail}
        </p>
      )}
    </Sheet>
  );
}

/** ตัวเลขจำนวนและยอดเงิน (มีทศนิยม) เข้มขึ้น อ่านได้เร็ว — วันที่ไม่นับ */
function NumBold({ text }: { text: string }) {
  const parts = text.split(/(\d[\d,]*\.\d{2})/);
  return (
    <>
      {parts.map((x, i) =>
        i % 2 ? (
          <b key={i} className="font-bold text-foreground">
            {x}
          </b>
        ) : (
          x
        ),
      )}
    </>
  );
}

/** บันทึกผลลงสโตร์ของคำขอแต่ละชนิด — ที่เดียว */
/* hours = ชั่วโมงโอทีที่อนุมัติ (ปรับตามเวลาตอกบัตรจริงแล้ว) — ไม่ส่งมาใช้เท่าที่ขอ */
async function applyDecision(
  item: Request,
  approve: boolean,
  why: string,
  hours?: number,
): Promise<{ ok: boolean; message?: string }> {
  if (item.src === "emp") {
    decideEmpRequest(item.key, approve, why, item.kind === "ot" ? hours : undefined);
    return { ok: true };
  }
  if (!item.role) return { ok: true };

  /* ใบลา ใบโอที และใบเบิกต่อฐานข้อมูลแล้ว จึงต้องรอคำตอบของฐานข้อมูลก่อนปิดกล่อง */
  if (item.kind === "leave") {
    return approve
      ? await approveLeave(item.role, item.key)
      : await rejectLeave(item.role, item.key, why);
  }
  if (item.kind === "ot") {
    return approve
      ? await approveOt(item.role, item.key, hours ?? item.hours ?? 0, why)
      : await rejectOt(item.role, item.key, why);
  }
  return approve
    ? await approveClaim(item.role, item.key, why, item.claimId)
    : await rejectClaim(item.role, item.key, why, item.claimId);
}

function Kv({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="contents">
      {/* หัวข้อทางซ้ายจางกว่าค่า ให้สายตาไปที่ข้อมูลก่อน */}
      <dt className="text-[12.5px] font-medium text-[var(--ink-faint,#9AA1AE)]">{label}</dt>
      <dd className="leading-[1.6]">{value}</dd>
    </div>
  );
}

// ─── แปลงคำขอแต่ละประเภทให้อยู่ในรูปเดียวกัน ────────────────────────

/** ใบลาเก่าที่ยังไม่มีเวลายื่น ใช้วันที่ลาแทน จะได้เรียงคิวและนับวันที่รอได้เหมือนกัน */
function stampOf(submittedAt: string, fallbackDate: string) {
  return submittedAt || `${fallbackDate} 00:00`;
}

function statusOf(s: string): Status {
  return s === "อนุมัติแล้ว" ? "approved" : s === "ไม่อนุมัติ" ? "rejected" : "pending";
}

/** ชื่อและตำแหน่งของบทบาทที่ล็อกอินได้ */
/*
 * ชื่อผู้ยื่นบนคิวอนุมัติ — ต้องเป็นชื่อเจ้าของใบจริง ไม่ใช่ชื่อประจำบทบาท
 *
 * ใบในระบบถูกจัดกลุ่มตามบทบาทของเจ้าของใบ ตอนที่ยังมีคนละคนต่อหนึ่งบทบาท
 * ชื่อประจำบทบาทจึงตรงกับเจ้าของใบพอดี แต่เดี๋ยวนี้บทบาทเดียวมีได้หลายคน
 * (และฝ่ายบุคคลยื่นแทนคนที่ไม่มีบัญชีได้) — ถ้าใช้ชื่อประจำบทบาท
 * ผู้อนุมัติจะเห็นชื่อคนอื่นบนใบของอีกคน แล้วตัดสินผิดคน (เจอจริง 17 พ.ย. 2569)
 */
function who(role: Role, owner?: string) {
  return {
    src: "role" as const,
    role,
    /* ไม่รู้ชื่อผู้ขอ ให้บอกเป็นบทบาท — เดิมเติมชื่อคนจากข้อมูลสมมติ (แก้รอบที่ 163) */
    name: owner?.trim() || roleLabel(role),
    sub: roleLabel(role),
  };
}

/** คำขอของทีมงานตามรหัสพนักงาน (emp-requests) — รูปเดียวกับใบของบทบาท */
/** แปลงช่วงที่ไม่อยู่เป็นบรรทัดอ่านง่าย — ใช้ทั้งใบลาของบทบาทและคำขอลาของทีมงาน */
export function awayList(spans: AwaySpan[], me: { id: string; who: string; date: string; toDate: string }) {
  return othersAway(spans, me).map((x) => ({
    name: x.who,
    text: `${x.type} ${x.date === x.toDate ? thaiDate(x.date) : `${thaiDate(x.date)} – ${thaiDate(x.toDate)}`}${
      x.pending ? " · ยังรออนุมัติ" : ""
    }`,
  }));
}

function fromEmp(r: EmpRequest, name: string, sub: string, as: Role, spans: AwaySpan[]): Request {
  const base = {
    src: "emp" as const, as, name, sub, key: r.id, no: r.id, status: r.status, at: r.at, why: r.reason ?? "",
    /* ใบลาใช้วันสุดท้าย โอทีใช้วันที่ทำ ใบเบิกใช้ต้นเดือนที่เบิก — ไว้เทียบกับรอบที่ปิดแล้ว */
    when: r.kind === "leave" ? (r.toDate ?? r.from ?? "") : r.kind === "ot" ? (r.date ?? "") : `${(r.month ?? "")}-01`,
  };
  if (r.kind === "ot") {
    const lines = [`${thaiDate(r.date ?? "")} เวลา ${r.start}–${r.end}`, `รวม ${(r.hours ?? 0).toFixed(2)} ชม.`];
    const ot: OtReq | undefined =
      r.date && r.start && r.end
        ? { date: r.date, startMin: minutesOfDay(r.start), endMin: minutesOfDay(r.end), hours: r.hours ?? 0, emp: r.emp }
        : undefined;
    return {
      ...base, kind: "ot", topic: "ทำงานล่วงเวลา", line: `${lines.join(" ")} ${r.note}`, lines,
      hours: r.hours, approvedHours: r.approvedHours ?? null, ot,
    };
  }
  if (r.kind === "leave") {
    const range = r.from === r.toDate ? thaiDate(r.from ?? "") : `${thaiDate(r.from ?? "")} – ${thaiDate(r.toDate ?? "")}`;
    const lines = [`${r.leaveType} ${range}`, `รวม ${(r.days ?? 0).toFixed(2)} วัน`];
    return {
      ...base,
      kind: "leave",
      topic: r.leaveType ?? "การลา",
      line: `${lines.join(" ")} ${r.note}`,
      lines,
      /* สูตรเดียวกับหน้าของ CEO สำหรับคำขอของทีมงาน (quota − ที่ใช้ไปก่อนใบนี้ − ใบนี้) */
      quota: quotaAfterUsed(r.leaveType ?? "", r.used ?? 0, r.days ?? 0),
      note: r.note,
      away: awayList(spans, {
        id: r.id,
        who: name,
        date: r.from ?? "",
        toDate: r.toDate ?? r.from ?? "",
      }),
    };
  }
  const km = empFuelKm(r);
  const lines = [`ค่าน้ำมัน ${thaiMonth(r.month ?? "")}`, `รวม ${km.toFixed(2)} กม.`, `เป็นเงิน ${baht(km * fuelRate())} บาท`];
  return { ...base, kind: "expense", topic: "ค่าน้ำมัน", line: `${r.id} ${lines.join(" ")}`, lines };
}

/*
 * ใบลาหนึ่งใบ — ผู้อนุมัติต้องได้ข้อมูลชุดเดียวกับที่ CEO เห็น (ผู้ใช้สั่ง 24 ก.ย. 2569)
 * เดิมหน้านี้บอกแค่ประเภท ช่วงวัน และจำนวนวัน คนที่อนุมัติการลามากที่สุดกลับรู้น้อยที่สุด
 * สิทธิ์คงเหลือคิดจาก quotaAfterLeave ตัวเดียวกับหน้าของ CEO จะได้ไม่มีเลขสองชุด
 */
function fromLeave(
  role: Role,
  v: LeaveRecord,
  as: Role,
  records: LeaveRecord[],
  spans: AwaySpan[],
): Request {
  const range = v.date === v.toDate ? thaiDate(v.date) : `${thaiDate(v.date)} – ${thaiDate(v.toDate)}`;
  const status = statusOf(v.status);
  const lines = [`${v.type} ${range}`, `รวม ${v.days.toFixed(2)} วัน`];
  const away = awayList(spans, { id: v.id, who: v.employee, date: v.date, toDate: v.toDate });
  return {
    quota: quotaAfterLeave(records, v),
    /* ไม่อนุมัติแล้ว comment ถูกแทนด้วยเหตุผลของผู้อนุมัติ — ไม่ใช่เหตุผลของผู้ยื่นอีกต่อไป */
    /* เหตุผลของผู้ยื่นอยู่คนละช่องกับเหตุผลของผู้อนุมัติแล้ว (รายงานปัญหา APV-P14) */
    note: v.comment,
    away,
    kind: "leave",
    ...who(role, v.employee),
    as,
    key: v.id,
    no: v.id,
    status,
    /* ใบใหม่มีเวลายื่นจริง ใบตั้งต้นบางใบไม่มี จึงถอยไปใช้วันลาแทน */
    at: stampOf(v.submittedAt ?? "", v.date),
    topic: v.type,
    line: `${lines.join(" ")} ${v.comment} ${v.decisionNote ?? ""}`,
    lines,
    /* ไม่อนุมัติแล้ว comment ของใบลาถูกแทนด้วยเหตุผลของผู้อนุมัติ */
    why: v.decisionNote ?? "",
    ...(v.decidedBy ? { by: v.decidedBy } : {}),
    /* ฐานข้อมูลเทียบรอบที่ปิดด้วย "วันแรก" ของใบลา (รอบที่ 302) ปุ่มย้อนต้องใช้วันเดียวกัน (APV-P17) */
    when: v.date || v.toDate,
  };
}

function fromOt(role: Role, v: OtRecord, as: Role): Request {
  const lines = [
    `${thaiDate(v.date)} เวลา ${formatMinutesOfDay(v.startMin)}–${formatMinutesOfDay(v.endMin)}`,
    `รวม ${v.hours.toFixed(2)} ชม.`,
  ];
  return {
    kind: "ot",
    ...who(role, v.employee),
    as,
    key: v.id,
    no: v.id,
    status: statusOf(v.status),
    at: stampOf(v.submittedAt, v.date),
    topic: "ทำงานล่วงเวลา",
    line: `${lines.join(" ")} ${v.reason}`,
    lines,
    hours: v.hours,
    approvedHours: v.approvedHours,
    /* ชื่อเจ้าของใบไปด้วย — บัตรตอกที่เอามาเทียบต้องเป็นของคนที่ยื่นจริง (รายงานปัญหา APV-P01) */
    ot: {
      date: v.date,
      startMin: v.startMin,
      endMin: v.endMin,
      hours: v.hours,
      role,
      ...(v.employee ? { owner: v.employee } : {}),
      actualEndMin: v.actualEndMin ?? null,
      extendedEndMin: v.extendedEndMin ?? null,
      extendCount: v.extendCount ?? 0,
    },
    /* "งานที่ปฏิบัติ" ที่ผู้ยื่นเขียน — ตัดสินโดยไม่อ่านไม่ได้ (รายงานปัญหา APV-P06) */
    ...(v.reason ? { note: v.reason } : {}),
    why: v.comment,
    ...(v.decidedBy ? { by: v.decidedBy } : {}),
    when: v.date,
  };
}

function fromClaim(role: Role, v: ExpenseClaim, as: Role): Request {
  const km = v.fuel.reduce((sum, r) => sum + (Number(String(r.km).replace(/,/g, "")) || 0), 0);
  /* แยกค่าน้ำมันกับค่าเดินทางให้คนอนุมัติเห็นทีละก้อน (เจ้าของระบบสั่ง 8 ต.ค. 2569) */
  const part = claimParts(v);
  const lines = [
    `ใบเบิก ${thaiMonth(v.month)}`,
    `ค่าน้ำมัน ${km.toFixed(2)} กม. · ${baht(part.fuel)} บาท`,
    ...(part.travel ? [`ค่าเดินทาง ${baht(part.travel)} บาท`] : []),
    ...otherDetailLines(v.other),
    `รวม ${baht(part.total)} บาท`,
  ];
  return {
    kind: "expense",
    ...who(role, v.employee),
    as,
    key: v.month,
    no: v.no ?? "",
    status: statusOf(v.status),
    at: stampOf(v.submittedAt, `${v.month}-01`),
    topic: part.travel || part.other ? "ใบเบิกค่าใช้จ่าย" : "ค่าน้ำมัน",
    line: `${v.no ?? ""} ${lines.join(" ")}`,
    lines,
    why: v.comment,
    ...(v.decidedBy ? { by: v.decidedBy } : {}),
    ...(v.id ? { claimId: v.id } : {}),
    /* ฐานข้อมูลเทียบรอบที่ปิดด้วยวันที่ 1 ของเดือนของใบเบิก (APV-P17) */
    when: `${v.month}-01`,
    paid: Boolean(v.paidIn),
  };
}
