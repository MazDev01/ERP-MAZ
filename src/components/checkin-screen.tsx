"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  currentStatus,
  dayKey,
  formatClock,
  formatThaiDate,
  formatTime,
  newId,
  recordsOfDay,
  toSessions,
  workedMsOfDay,
  actualMsOfDay,
  type PunchRecord,
} from "@/lib/attendance";
import {
  addRecord,
  getClockServerSnapshot,
  getClockSnapshot,
  getRecordsServerSnapshot,
  getRecordsSnapshot,
  subscribeClock,
  subscribeRecords,
} from "@/lib/attendance-store";
import { bkkOf, toIsoDate, thaiDate, TH_MONTHS_FULL } from "@/lib/format";
import { isWorkday } from "@/lib/holidays";
import { leavesOnDate, useLeaveRecords } from "@/lib/leave-store";
import { useRole } from "@/lib/role";
import { canVisit } from "@/lib/nav";
import { expectedInMinutes, expectedOutMinutes, formatMinutes, formatMinutesOfDay, leaveWindowOf, looksForgotten, minutesOfTime, requiredMinutes } from "@/lib/work-schedule";
import { popupOn, useNotifySettings } from "@/lib/notify-settings";
import { deviceReady } from "@/lib/notify-test";
import { useOnline, useHydrated} from "@/lib/pwa";
import { PUNCH_REASON } from "@/lib/supabase/punches";
import { areaSettings, freshFix, judge, locate, meters, useLiveGeo, type LiveGeo, type PunchGeo } from "@/lib/work-area";
import { ChevronLeftIcon, ChevronRightIcon, ClockIcon, LeaveIcon, LoginIcon, PinIcon, PlusIcon, PowerIcon } from "./icons";
import { cancelWfh, noticeWfh, useWfh, wfhReasons } from "@/lib/wfh-store";
import { todayIso } from "@/lib/format";

const DOW_SHORT = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];

/* เวลาที่เตือนล่วงหน้ามาจากตั้งค่าในหน้าโปรไฟล์ ไม่ใช่ค่าคงที่ในหน้านี้ */

/** ขั้นตรวจพื้นที่ตอนกดเข้างาน — null คือไม่ได้อยู่ระหว่างตรวจ */
type Check =
  | { phase: "locating" }
  /* อยู่นอกพื้นที่ หรือหาพิกัดไม่ได้ — error มีค่าเมื่อหาพิกัดไม่ได้ */
  /* title/hint ใส่เมื่ออยากใช้กล่องเดียวกันบอกเหตุอื่นที่ไม่ใช่เรื่องพื้นที่
     เช่นฐานข้อมูลไม่รับการตอกบัตร (เข้างานไว้แล้ว / รอบเวลาปิด) */
  | { phase: "outside"; geo: PunchGeo; error?: string; title?: string; hint?: string };

export function CheckinScreen({ embedded = false }: { embedded?: boolean } = {}) {
  const records = useSyncExternalStore(
    subscribeRecords,
    getRecordsSnapshot,
    getRecordsServerSnapshot,
  );
  const tick = useSyncExternalStore(
    subscribeClock,
    getClockSnapshot,
    getClockServerSnapshot,
  );
  const leaveRecords = useLeaveRecords();
  const role = useRole();
  /* บางบทบาทไม่มีหน้าโอทีและหน้าบันทึกเวลาทั้งเดือน (แม่บ้าน · นักศึกษาฝึกงาน)
     ปุ่มที่พาไปหน้าที่เขาเปิดไม่ได้ต้องไม่ขึ้นเลย (พบตอนไล่กดลิงก์ 7 ต.ค. 2569) */
  const canOt = canVisit("/ot", role);
  const canRecords = canVisit("/records", role);
  const now = useMemo(() => (tick ? new Date(tick) : null), [tick]);

  const [popOpen, setPopOpen] = useState(false);
  const notify = useNotifySettings();
  const [done, setDone] = useState<{ title: string; note: string } | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  /* กำลังบันทึกอยู่ และโหมดที่ตรึงไว้ระหว่างบันทึก — กันกล่องสลับไปหน้าออกงาน (ATT-P04) */
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<"in" | "out" | null>(null);
  /* ปิดกล่องระหว่างรอพิกัดแล้วผลมาทีหลัง ต้องไม่บันทึกเข้างานเอง — นับรอบไว้เทียบ */
  const attempt = useRef(0);

  const today = now ? dayKey(now) : null;
  const todayRecords = today ? recordsOfDay(records, today) : [];
  /* ใบเข้างานของวันก่อนที่ลืมตอกออก ต้องไม่ล็อกให้กดได้แต่ "ออกงาน" ตลอดไป
     ยกเว้นงานข้ามคืนที่เพิ่งเข้าเมื่อคืนและยังไม่เกิน 12 ชั่วโมง (overnight) — อันนั้นยังกดออกได้ */
  const { isWorking, forgotIn, overnight } = currentStatus(
    records,
    today ?? undefined,
    now ?? undefined,
  );
  // ตอกได้หลายรอบต่อวัน จึงต้องโชว์รอบล่าสุดเสมอ ไม่งั้นกดแล้วเลขไม่ขยับ
  const lastIn = [...todayRecords].reverse().find((r) => r.type === "in") ?? overnight ?? null;
  const lastOut = [...todayRecords].reverse().find((r) => r.type === "out") ?? null;
  const checkedOut = !isWorking && Boolean(lastOut);
  const online = useOnline();
  /* ตำแหน่งสดสำหรับป้ายสถานะ — ติดตามเฉพาะตอนยังไม่ได้เข้างาน */
  const live = useLiveGeo(!isWorking);
  const rounds = toSessions(todayRecords).length;

  /*
   * ยื่นใบลา ≠ ได้ลา (ผู้ใช้ตัดสิน 24 ก.ย. 2569) — กะของวันยุบตามใบที่ "อนุมัติแล้ว" เท่านั้น
   * ของเดิมหน้านี้ใช้ใบที่ยังรออนุมัติด้วย จึงบอกว่าไม่ต้องตอกบัตรและชั่วโมงเป็น 0
   * ขณะที่ /records หน้าฝ่ายบุคคล และเงินเดือน นับเฉพาะใบที่อนุมัติแล้ว (ATT-P22)
   */
  const okLeave = (day: string) =>
    leavesOnDate(leaveRecords, day).find((r) => r.status === "อนุมัติแล้ว");
  const leave = today ? okLeave(today) : undefined;
  const leaveWindow = leaveWindowOf(leave);
  /** ใบลาของวันนี้ที่ยังไม่มีใครตัดสิน — บอกไว้ให้รู้ แต่ยังไม่ยุบกะ */
  const leaveWait = today
    ? leavesOnDate(leaveRecords, today).find((r) => r.status === "รอการอนุมัติ")
    : undefined;
  const expectIn = expectedInMinutes(leaveWindow);
  const expectOut = expectedOutMinutes(leaveWindow);
  const requiredMin = requiredMinutes(leaveWindow);

  const mode: "in" | "out" = isWorking ? "out" : "in";

  /*
   * ตัวเลขของหน้าจอมือถือ (ตามแบบ checkin.html) — ใช้สูตรชุดเดียวกับจอคอม ไม่ได้คิดใหม่
   * weekDays   เจ็ดวันของสัปดาห์นี้ วันไหนตอกครบเข้า-ออกแล้วติดดาว
   */
  /* ชื่อที่ทำงานกับรัศมี อ่านจากที่ผู้ดูแลตั้งไว้ ไม่ใช่ข้อความตายตัวในหน้านี้ */
  /* อ่านผ่านฮุก ไม่ใช่ areaSettings() ตรง ๆ — ค่าที่ผู้ดูแลแก้ไว้อยู่ใน localStorage
     ถ้าอ่านตอนเรนเดอร์ ฝั่งเซิร์ฟเวอร์จะได้ค่าตั้งต้น คนละค่ากับฝั่งเครื่อง (hydration ไม่ตรง) */
  /*
   * วันที่กำลังดูอยู่ในแถบสัปดาห์ (เจ้าของสั่ง 25 ก.ย. 2569 ให้กดย้อนดูวันก่อนหน้าได้)
   * ว่าง = วันนี้ · เลือกวันย้อนหลังแล้วสามช่องเวลาเปลี่ยนตามวันนั้น
   * ตอกบัตรได้เฉพาะวันนี้ วันย้อนหลังจึงเป็นแค่การดู ไม่มีปุ่มกด
   */
  const [seeDay, setSeeDay] = useState("");
  const viewDay = seeDay && seeDay !== today ? seeDay : today;
  const viewIsToday = viewDay === today;
  const viewRecords = viewDay ? recordsOfDay(records, viewDay) : [];
  const viewLeave =
    viewIsToday || !viewDay ? leaveWindow : leaveWindowOf(okLeave(viewDay));
  /* ทำงานข้ามคืนอยู่ — ใบเข้างานเป็นของเมื่อวาน แต่ช่อง "เวลาเข้างาน" ของวันนี้ต้องไม่ว่าง
     ไม่งั้นคนที่กำลังทำงานอยู่เห็น --:-- ทั้งที่เพิ่งตอกเข้าไปเมื่อสี่ชั่วโมงก่อน */
  const viewIn =
    ([...viewRecords].reverse().find((r) => r.type === "in") ?? null) ??
    (viewIsToday ? overnight : null);
  const viewOut = [...viewRecords].reverse().find((r) => r.type === "out") ?? null;
  const viewWorked = viewDay
    ? Math.round(workedMsOfDay(viewRecords, viewIsToday ? (tick ?? 0) : 0, viewLeave) / 60000)
    : 0;

  /* เลื่อนดูสัปดาห์ก่อนหน้า/ถัดไปได้ (ต้นแบบมือถือชุดใหม่ 30 ก.ย. 2569) */
  const [weekOffset, setWeekOffset] = useState(0);
  const weekDays = (() => {
    if (!now) return [];
    const base = bkkOf(now);
    const start = new Date(base);
    start.setDate(base.getDate() - base.getDay() + weekOffset * 7);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const iso = toIsoDate(d);
      const rows = recordsOfDay(records, iso);
      return {
        iso,
        day: d.getDate(),
        dow: DOW_SHORT[d.getDay()],
        weekend: d.getDay() % 6 === 0,
        today: iso === today,
        /* ติดดาวเมื่อวันนั้นตอกครบทั้งเข้าและออก — เห็นทั้งสัปดาห์ว่ามีวันไหนค้าง */
        done: rows.some((r) => r.type === "in") && rows.some((r) => r.type === "out"),
      };
    });
  })();

  /*
   * สรุปสัปดาห์นี้และลงเวลาล่าสุด — เติมพื้นที่ว่างใต้การ์ดตอกบัตรบนจอคอม (ผู้ใช้สั่ง 12 ต.ค. 2569)
   * ใช้บันทึกชุดเดียวกับหน้าบันทึกเวลา ไม่ได้นับใหม่ · นับเฉพาะวันที่ผ่านมาแล้วถึงวันนี้
   */
  const weekSum = (() => {
    if (!now || !today) return null;
    const base = bkkOf(now);
    const start = new Date(base);
    start.setDate(base.getDate() - base.getDay());
    let minutes = 0, days = 0, late = 0;
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const iso = toIsoDate(d);
      if (iso > today) break;
      const rows = recordsOfDay(records, iso);
      if (!rows.length) continue;
      days += 1;
      const lv = leaveWindowOf(okLeave(iso));
      minutes += Math.round(workedMsOfDay(rows, iso === today ? (tick ?? 0) : 0, lv) / 60000);
      const first = rows.find((r) => r.type === "in");
      if (first) {
        const at = bkkOf(new Date(first.at));
        /*
         * เสาร์-อาทิตย์และวันหยุดบริษัทไม่มีเวลาเข้างานที่ต้องมาให้ทัน จึงไม่นับสาย
         * (ATT-P23 · เจ้าของยืนยัน 2 ธ.ค. 2569 ว่าเสาร์-อาทิตย์เป็นวันหยุด ทำงานวันนั้นคือโอที)
         * เกณฑ์เดียวกับหน้าฝ่ายบุคคลและการคิดเงิน ที่ใช้ isWorkday เหมือนกัน
         */
        if (isWorkday(new Date(`${iso}T00:00:00`), iso)) {
          const over = at.getHours() * 60 + at.getMinutes() - expectedInMinutes(lv);
          if (over > 0) late += over;
        }
      }
    }
    return { from: toIsoDate(start), to: toIsoDate(end), minutes, days, late };
  })();

  /* ห้าวันล่าสุดที่มีการลงเวลา ใหม่สุดขึ้นก่อน */
  const recent = (() => {
    if (!today) return [];
    const out: { iso: string; in: string | null; out: string | null; minutes: number }[] = [];
    const base = bkkOf(new Date(`${today}T00:00:00`));
    for (let i = 0; i < 30 && out.length < 5; i++) {
      const d = new Date(base);
      d.setDate(base.getDate() - i);
      const iso = toIsoDate(d);
      const rows = recordsOfDay(records, iso);
      if (!rows.length) continue;
      const inAt = rows.find((r) => r.type === "in");
      /*
       * ใบออกท้ายสุดนับเฉพาะเมื่อมันอยู่หลังใบเข้าท้ายสุด
       * ไม่งั้นระหว่างทำงานรอบที่สอง แถวนี้จะโชว์เวลาออกของรอบแรก ดูเหมือนออกงานไปแล้ว (ATT-P18 ข้อ 9)
       */
      const lastInAt = [...rows].reverse().find((r) => r.type === "in");
      const lastOut = [...rows].reverse().find((r) => r.type === "out");
      const outAt = lastOut && (!lastInAt || lastOut.at > lastInAt.at) ? lastOut : undefined;
      out.push({
        iso,
        in: inAt ? formatClock(new Date(inAt.at)) : null,
        out: outAt ? formatClock(new Date(outAt.at)) : null,
        minutes: Math.round(
          workedMsOfDay(rows, iso === today ? (tick ?? 0) : 0, leaveWindowOf(okLeave(iso))) / 60000,
        ),
      });
    }
    return out;
  })();

  /*
   * ลืมตอกบัตรออก — เลยเวลาเลิกงานเกินที่ผู้ดูแลตั้งไว้แต่ยังไม่ตอกออก แจ้งเข้า LINE ให้เจ้าตัว
   * ส่งจากหน้าจอที่เปิดอยู่เท่านั้น (ยังไม่มีตัวตั้งเวลาฝั่งเซิร์ฟเวอร์) และส่งได้วันละครั้ง
   */
  const forgot =
    isWorking && now != null && lastIn != null && looksForgotten(new Date(lastIn.at), now);
  useEffect(() => {
  }, [forgot, today, role]);

  const leaveText = leaveWindow
    ? `ลา ${formatMinutesOfDay(leaveWindow.from)}–${formatMinutesOfDay(leaveWindow.to)} น.`
    : "";

  const popAt = now;
  /*
   * โหมดของกล่องต้องจำไว้ตั้งแต่ตอนกดปุ่ม ไม่ใช่คิดใหม่จาก isWorking ทุกครั้งที่วาด
   * ระหว่างบันทึกการเข้างาน แถวใหม่ถูกใส่ล่วงหน้า isWorking จึงกลายเป็นจริงทันที
   * กล่องเลยสลับไปเป็นหน้าจอ "ยืนยันออกงาน" ทั้งที่ยังบันทึกเข้างานไม่เสร็จ (ATT-P04)
   */
  /*
   * เครื่องนี้เปิดรับแจ้งเตือนไว้หรือยัง — ยังไม่เปิดก็ต้องไม่สัญญาว่าจะเตือน (ATT-P20)
   * null = ยังไม่รู้ (กำลังถาม) ระหว่างนั้นเขียนข้อความเดิมไว้ก่อน
   */
  const [pushDev, setPushDev] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void deviceReady()
      .then((e) => {
        if (alive) setPushDev(Boolean(e));
      })
      .catch(() => {
        if (alive) setPushDev(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const popMode = pending ?? mode;
  const popLeave = leaveWindow;
  const popExpectOut = expectedOutMinutes(popLeave);
  const popMin = popAt ? minutesOfTime(popAt) : 0;
  /*
   * งานข้ามคืน — ตอกออกหลังเที่ยงคืนยังเป็นของวันที่เข้างาน
   * ห้ามเทียบกับเวลาเลิกงานของวันใหม่ ไม่งั้นขึ้นว่า "ออกก่อนเวลา 17 ชั่วโมง" (ATT-P16)
   */
  const popEarly = popMode === "out" && !overnight ? Math.max(0, popExpectOut - popMin) : 0;

  function closePop() {
    attempt.current += 1;
    setPopOpen(false);
    setDone(null);
    setCheck(null);
  }

  /** ข้อความต่อท้ายเมื่อมีใบลาของวันนี้รออนุมัติอยู่ — ยังไม่ใช่วันลา ต้องตอกบัตรตามปกติ */
  const waitNote = leaveWait
    ? ` · ยื่นลาไว้ ${leaveWait.type} เลขที่ ${leaveWait.id} · รออนุมัติ (ยังไม่นับเป็นวันลา)`
    : "";

  function homeNote() {
    if (requiredMin === 0 && leaveWindow)
      return "วันนี้คุณลาทั้งวัน ไม่ต้องตอกบัตร — ถ้าเข้ามาทำงานก็ตอกได้ตามปกติ";
    if (checkedOut)
      return `ออกงานแล้ววันนี้ — ถ้ากลับเข้ามาทำงานต่อ กดเข้างานได้อีก${waitNote}`;
    if (isWorking) {
      if (!popupOn(notify, "checkout"))
        return `เลิกงานเวลา ${formatMinutesOfDay(expectOut)} น. · ปิดการเตือนเช็คเอาท์ไว้`;
      if (pushDev === false)
        return `เลิกงานเวลา ${formatMinutesOfDay(expectOut)} น. · เครื่องนี้ยังไม่ได้เปิดรับแจ้งเตือน`;
      const outAt = formatMinutesOfDay(Math.max(0, expectOut - notify.leadOut));
      return `ระบบจะเตือนให้เช็คเอาท์เวลา ${outAt} น.`;
    }
    const head = leaveWindow
      ? `${leaveText} · เริ่มงาน ${formatMinutesOfDay(expectIn)} น. · `
      : "";
    if (!popupOn(notify, "checkin"))
      return `${head}ปิดการเตือนเช็คอินไว้ — กดเข้างานเองได้ตลอด`;
    if (pushDev === false)
      return `${head}เครื่องนี้ยังไม่ได้เปิดรับแจ้งเตือน — เปิดที่โปรไฟล์ › การแจ้งเตือน`;
    const lead = formatMinutesOfDay(Math.max(0, expectIn - notify.leadIn));
    return `${head}ระบบจะเตือนเวลา ${lead} น.${waitNote}`;
  }

  /* ข้อความใต้ปุ่มวงกลม — ตรรกะเดียวกับป้ายพื้นที่ของจอคอม (AreaBadge) */
  const areaText = (() => {
    /* ไม่มีเน็ตก็ตอกไม่ได้ เพราะเวลาต้องมาจากนาฬิกาของเซิร์ฟเวอร์ — บอกก่อนกด ไม่ใช่หลังกด */
    if (!online) return "ไม่มีเน็ต — ตอกบัตรไม่ได้";
    if (overnight)
      return `เข้างานเมื่อ ${thaiDate(dayKey(new Date(overnight.at)))} ${formatClock(new Date(overnight.at))} น. · กำลังทำงานข้ามคืน`;
    if (isWorking) return lastIn?.geo?.status === "inside" ? "เข้างานในพื้นที่ทำงาน" : "กำลังทำงานอยู่";
    /* ออกงานแล้วแต่ยังจะกลับเข้ามาได้ — ตำแหน่งปิดอยู่ต้องบอกให้เปิดก่อน (ATT-P18 ข้อ 7) */
    if (checkedOut && live.phase === "error") return "ออกงานแล้ววันนี้ · เปิดตำแหน่งเพื่อเข้างานอีกรอบ";
    if (checkedOut && live.phase !== "ready") return "ออกงานแล้ววันนี้";
    if (forgotIn) return `ค้างไว้ไม่ได้ตอกออกเมื่อ ${thaiDate(dayKey(new Date(forgotIn.at)))} — แจ้งฝ่ายบุคคลแก้ย้อนหลัง`;
    if (live.phase === "locating") return "กำลังค้นหาพื้นที่ทำงาน…";
    if (live.phase === "error") return "เปิดตำแหน่งเพื่อเข้างาน";
    if (live.geo.status === "inside") return "อยู่ในพื้นที่ทำงาน";
    if (live.geo.status === "weak") return "สัญญาณ GPS ไม่แม่น";
    return `อยู่นอกพื้นที่ · ห่าง ${meters(live.geo.dist ?? 0)}`;
  })();

  /* ชื่อเดือนของสัปดาห์ที่กำลังดู — ใช้วันกลางสัปดาห์กันเดือนคาบเกี่ยว */
  const weekTitle = weekDays.length
    ? `${TH_MONTHS_FULL[Number(weekDays[3].iso.slice(5, 7)) - 1]} ${Number(weekDays[3].iso.slice(0, 4)) + 543}`
    : "";

  /*
   * กดเข้างาน — ขอพิกัดก่อนทุกครั้ง อยู่ในรัศมีของที่ทำงานก็บันทึกเลยเหมือนเดิม
   * อยู่นอกรัศมีเข้างานไม่ได้ (ผู้ใช้สั่ง) — ขึ้นกล่องบอกระยะ ให้ลองตรวจใหม่เมื่อถึงที่ทำงาน
   * อ่านที่ทำงานสด ๆ ตอนกด ไม่ใช่จากตอนเปิดหน้า เผื่อผู้ดูแลเพิ่งแก้
   */
  /*
   * เน็ตหลุด = ตอกบัตรไม่ได้ ต้องบอกเรื่องเน็ตก่อนเรื่องพื้นที่ (ผลทดสอบ ATT-GEO-14 · 4 ธ.ค. 2569)
   * ของเดิมเดินไปตรวจพิกัดต่อ แล้วขึ้นกล่อง "อยู่นอกพื้นที่ทำงาน" ซึ่งชี้ทางแก้ผิด
   * คนอ่านจะกลับเข้าออฟฟิศทั้งที่ปัญหาจริงคือไม่มีเน็ต และเวลาตอกบัตรบันทึกที่เซิร์ฟเวอร์เท่านั้น
   */
  function offlineStop() {
    if (online) return false;
    setCheck({
      phase: "outside",
      geo: { status: "off" },
      title: "บันทึกไม่สำเร็จ",
      error: PUNCH_REASON.offline,
      hint: "",
    });
    return true;
  }

  async function checkIn() {
    if (offlineStop()) return;
    const rules = areaSettings();
    const mine = ++attempt.current;
    setCheck({ phase: "locating" });
    /* มีพิกัดสดจากป้ายสถานะอยู่แล้ว ใช้ต่อได้เลย ไม่ต้องรอเครื่องหาใหม่ */
    const recent = freshFix(live);
    const got = recent ? { fix: recent } : await locate();
    if (mine !== attempt.current) return;
    if ("error" in got) {
      setCheck({ phase: "outside", geo: { status: "nogps" }, error: got.error });
      return;
    }
    const geo = judge(got.fix, rules);
    if (geo.status === "inside") {
      setCheck(null);
      void confirm(geo);
      return;
    }
    setCheck({ phase: "outside", geo });
  }

  /*
   * กดออกงาน — เจ้าของสั่ง 3 ธ.ค. 2569 ว่า "กดเข้าและออกได้ในรัศมีเท่านั้น"
   * จึงขอพิกัดก่อนเหมือนตอนเข้างาน อยู่นอกรัศมีหรือสัญญาณไม่แม่นก็กดออกไม่ได้
   * (ลืมกดตอนอยู่นอกพื้นที่ ให้ฝ่ายบุคคลเติมเวลาย้อนหลังให้)
   */
  async function checkOut() {
    if (offlineStop()) return;
    const rules = areaSettings();
    const mine = ++attempt.current;
    setCheck({ phase: "locating" });
    const recent = freshFix(live);
    const got = recent ? { fix: recent } : await locate();
    if (mine !== attempt.current) return;
    const hint = "ต้องอยู่ในพื้นที่ทำงานจึงจะออกงานได้ · ออกไปแล้วลืมกด ให้แจ้งฝ่ายบุคคลเติมเวลาย้อนหลัง";
    if ("error" in got) {
      setCheck({ phase: "outside", geo: { status: "nogps" }, error: got.error, hint });
      return;
    }
    const geo = judge(got.fix, rules);
    if (geo.status === "inside") {
      setCheck(null);
      void confirm(geo);
      return;
    }
    setCheck({ phase: "outside", geo, hint });
  }

  async function confirm(geo?: PunchGeo) {
    /* ตอนรอพิกัดนาฬิกาเดินไปแล้ว — ใช้เวลาตอนที่บันทึกจริง ไม่ใช่ตอนกดปุ่ม */
    const at = geo ? new Date() : popAt;
    if (!at) return;
    /* ตรึงโหมดไว้ตลอดการบันทึก แล้วปล่อยเมื่อจบ (สำเร็จหรือไม่ก็ตาม) */
    setPending(popMode);
    setSaving(true);

    const record: PunchRecord = {
      id: newId(),
      type: popMode,
      at: at.toISOString(),
      note: geo?.why ?? "",
      ...(geo ? { geo } : {}),
    };
    /* ต่อฐานข้อมูลแล้วต้องรอให้บันทึกผ่านก่อนจะบอกว่าสำเร็จ
       ไม่ขึ้นเครื่องหมายถูกทั้งที่ยังไม่ได้ลงฐานข้อมูล */
    const saved = await addRecord(record);
    setSaving(false);
    if (!saved.ok) {
      setPending(null);
      setCheck({
        phase: "outside",
        geo: geo ?? { status: "off" },
        error: saved.message,
        title: "บันทึกไม่สำเร็จ",
        hint: "ลองใหม่อีกครั้ง · ถ้ายังไม่ได้ให้แจ้งฝ่ายบุคคล",
      });
      return;
    }
    setCheck(null);
    setPending(null);

    /*
     * เวลาที่โชว์และเวลาที่ใช้คิดต้องเป็นของฐานข้อมูล ไม่ใช่นาฬิกาเครื่อง
     * นาฬิกามือถือเพี้ยนได้ แล้วกล่อง "เช็คเอาท์สำเร็จ" จะบอกเวลาไม่ตรงกับที่บันทึก (ATT-P18 ข้อ 2)
     */
    const atSaved = saved.record ? new Date(saved.record.at) : at;
    const t = `${formatClock(atSaved)} น.`;
    if (popMode === "out") {
      /* นับชั่วโมงจากใบของวันทำงานนั้น — งานข้ามคืนใบเข้าอยู่เมื่อวาน (ATT-P16) */
      const base = overnight ? [overnight, ...todayRecords] : todayRecords;
      const dayList = [...base, { id: "preview", type: "out" as const, at: atSaved.toISOString(), note: "" }];
      /* แสดงชั่วโมงจริง · ที่ขาดคิดจากชั่วโมงในกะเหมือนตอนคิดเงิน */
      const worked = Math.round(actualMsOfDay(dayList, atSaved.getTime()) / 60_000);
      const paid = Math.round(workedMsOfDay(dayList, atSaved.getTime(), popLeave) / 60_000);
      const missing = Math.max(0, requiredMinutes(popLeave) - paid);
      setDone(
        popEarly > 0
          ? {
              title: "บันทึกออกก่อนเวลา",
              note: `ออกงาน ${t} · ทำงาน ${formatMinutes(worked)}${missing ? ` · ขาด ${formatMinutes(missing)}` : ""}`,
            }
          : {
              title: "เช็คเอาท์สำเร็จ",
              note: `บันทึกเวลาออกงาน ${t} เรียบร้อย`,
            },
      );
    } else {
      setDone({
        title: "เช็คอินสำเร็จ",
        note:
          geo?.status === "inside"
            ? `บันทึกเวลาเข้างาน ${t} · อยู่ในพื้นที่ทำงาน`
            : `บันทึกเวลาเข้างาน ${t} เรียบร้อย`,
      });
    }

    setTimeout(closePop, 1900);
  }

  return (
    <div
      className={
        embedded
          ? ""
          : "flex min-h-dvh items-center justify-center p-0 sm:p-8"
      }
    >
      {/*
        ── โหมดมือถือ (ทำตามแบบ checkin.html · เจ้าของสั่ง 25 ก.ย. 2569) ──
        แถบสัปดาห์ติดดาว · การ์ดพื้นที่ทำงาน · หน้าปัดวงกลมใหญ่ · สามช่องเวลา
        ตัวเลขและกติกาใช้ชุดเดียวกับจอคอมทั้งหมด เปลี่ยนแค่วิธีแสดงผล
      */}
      <div className="w-full space-y-3.5 md:hidden">
        {/* หัวหน้าจอ: เดือนของสัปดาห์ที่ดูอยู่ + ปุ่มขอโอที (ต้นแบบ checkin ชุดใหม่ 30 ก.ย. 2569) */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <LeaveIcon className="size-[19px] flex-none text-primary" strokeWidth={2.2} />
              <b className="truncate text-[19px] font-bold">{weekTitle}</b>
              <button
                type="button"
                aria-label="สัปดาห์ก่อน"
                onClick={() => setWeekOffset((v) => v - 1)}
                className="glass-thin grid size-10 flex-none place-items-center rounded-full"
              >
                <ChevronLeftIcon className="size-4" strokeWidth={2.4} />
              </button>
              <button
                type="button"
                aria-label="สัปดาห์ถัดไป"
                disabled={weekOffset >= 0}
                onClick={() => setWeekOffset((v) => v + 1)}
                className="glass-thin grid size-10 flex-none place-items-center rounded-full disabled:opacity-40"
              >
                <ChevronRightIcon className="size-4" strokeWidth={2.4} />
              </button>
            </div>
            <p className="mt-1 text-[12.5px] text-muted-foreground">
              {now ? formatThaiDate(now) : "—"}
              {now && <span className="num"> · {formatClock(now)} น.</span>}
            </p>
          </div>
          {canOt && <Link
            href="/ot?new=1"
            className="glass-thin flex h-9 flex-none items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold"
          >
            ขอโอที
            <PlusIcon className="size-3.5" strokeWidth={2.4} />
          </Link>}
        </div>

        <nav className="grid grid-cols-7 gap-1.5" aria-label="สัปดาห์นี้">
          {weekDays.map((d) => (
            /* กดวันย้อนหลังเพื่อดูเวลาของวันนั้น — วันข้างหน้ายังไม่มีอะไรให้ดู จึงกดไม่ได้ */
            <button
              key={d.iso}
              type="button"
              disabled={!today || d.iso > today}
              onClick={() => setSeeDay(d.iso === today ? "" : d.iso)}
              aria-current={d.iso === viewDay ? "date" : undefined}
              aria-label={`ดูเวลาของวันที่ ${d.day}`}
              className={`relative flex flex-col items-center gap-0.5 rounded-2xl border-[1.5px] py-2 text-[15px] font-semibold disabled:opacity-45 ${
                d.iso === viewDay
                  ? "border-primary bg-card shadow-[0_8px_16px_-10px_rgba(208,2,27,.7)]"
                  : d.weekend
                    ? "border-transparent bg-transparent text-muted-foreground"
                    : "border-border bg-card"
              }`}
            >
              {d.day}
              <em
                className={`text-[10.5px] font-medium not-italic ${
                  d.iso === viewDay ? "text-primary" : "text-muted-foreground"
                }`}
              >
                {d.dow}
              </em>
              {d.done && (
                /* ดาวบอกว่าวันนั้นลงเวลาครบทั้งเข้าและออก เห็นทั้งสัปดาห์ว่ามีวันไหนค้าง */
                <svg
                  viewBox="0 0 24 24"
                  className="absolute -top-[7px] -right-[5px] size-5"
                  role="img"
                  aria-label="ลงเวลาครบ"
                >
                  <path
                    d="M12 2.6l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"
                    fill="#f5b21b"
                    stroke="#ffffff"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </button>
          ))}
        </nav>


        {/*
          ปุ่มตอกบัตรเป็นวงกลมใหญ่กลางจอ (ต้นแบบมือถือชุดใหม่ 30 ก.ย. 2569)
          ข้อความใต้ปุ่มบอกสถานะพื้นที่ทำงาน ไม่ต้องมีการ์ดแยกอีกใบ
        */}
        {viewIsToday ? (
          <div className="relative flex justify-center py-3">
            {/* วงแหวนกระเพื่อมรอบปุ่ม — ต้นแบบมือถือ (30 ก.ย. 2569) พร้อมแสงฟุ้งด้านหลัง
               กระเพื่อมเฉพาะตอนที่ยังกดได้ ไม่งั้นจะกวนสายตาตอนทำงานอยู่ */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-1/2 size-[320px] -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{ background: "radial-gradient(circle, rgba(208,2,27,.18) 0%, rgba(208,2,27,0) 62%)" }}
            />
            {!isWorking && now && (
              <>
                <span
                  aria-hidden="true"
                  className="animate-punch-ping pointer-events-none absolute top-1/2 left-1/2 size-[236px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/25"
                />
                <span
                  aria-hidden="true"
                  className="animate-punch-ping pointer-events-none absolute top-1/2 left-1/2 size-[236px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/20"
                  style={{ animationDelay: "1.1s" }}
                />
              </>
            )}
            <button
              type="button"
              disabled={!now}
              onClick={() => {
                setPopOpen(true);
                if (!isWorking) void checkIn();
              }}
              className={`relative grid size-[230px] place-items-center rounded-full text-center transition-transform active:scale-[0.98] disabled:opacity-50 ${
                isWorking
                  ? "bg-[var(--brand-700)] text-white shadow-[0_18px_40px_-16px_rgb(120_20_35/0.75)]"
                  : "bg-card text-foreground shadow-[0_18px_40px_-16px_rgb(208_2_27/0.55)]"
              }`}
            >
              <span className="px-6">
                <b className="block text-[30px] leading-tight font-bold">
                  {isWorking ? "ออกงาน" : "เข้างาน"}
                </b>
                <em className="mt-1.5 block text-[12.5px] leading-snug font-medium not-italic opacity-80">
                  {areaText}
                </em>
              </span>
            </button>
          </div>
        ) : (
          /* วันย้อนหลังตอกบัตรไม่ได้ — สรุปของวันนั้นแทนปุ่ม */
          <section className="glass rounded-[22px] px-5 py-5 text-center">
            <p className="text-[12.5px] text-muted-foreground">{viewDay ? thaiDate(viewDay) : ""}</p>
            <b className="num mt-1 block text-[26px] leading-none font-bold">
              {/* เข้างานแล้วแต่ไม่มีใบออก ชั่วโมงเป็น 0 — ต้องไม่บอกว่าไม่มีบันทึก (ATT-P18 ข้อ 8) */}
              {viewWorked
                ? formatMinutes(viewWorked)
                : viewIn
                  ? "ไม่ได้ตอกออก"
                  : "ไม่มีบันทึก"}
            </b>
            <button
              type="button"
              onClick={() => setSeeDay("")}
              className="mt-3 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-semibold text-primary"
            >
              กลับไปวันนี้
            </button>
          </section>
        )}

        {/* สามช่องนี้เปลี่ยนตามวันที่เลือกในแถบสัปดาห์ ไม่ได้ผูกกับวันนี้อย่างเดียว */}
        <div className="grid grid-cols-3 gap-2.5">
          <MobStat tone="peach" icon="in" label="เวลาเข้างาน" value={viewIn ? formatClock(new Date(viewIn.at)) : null} />
          <MobStat tone="rose" icon="out" label="เวลาออกงาน" value={viewOut ? formatClock(new Date(viewOut.at)) : null} />
          <MobStat tone="lilac" icon="clock" label="รวมชั่วโมง" value={viewWorked ? formatMinutes(viewWorked) : null} />
        </div>


        {/* แจ้งทำงานที่บ้านช่วงฉุกเฉิน — ไฟดับ เน็ตล่ม น้ำท่วม (รอบที่ 127)
           ไม่ต้องรออนุมัติตามที่ฝ่ายบุคคลยืนยัน 25 พ.ย. 2569 */}
        <WfhCard />

        {/* ปุ่มเข้าหน้าบันทึกเวลาทั้งเดือน — เห็นทุกขนาดจอ (ผู้ใช้สั่ง 7 ต.ค. 2569)
           เดิมซ่อนบนจอกว้างเพราะมีชิป "บันทึกเวลาของฉัน" อยู่แล้ว แต่หาไม่เจอ */}
        {canRecords && <Link
          href="/records"
          className="btn glass-thin btn-mini w-full justify-center"
        >
          ดูตารางเวลาทำงานทั้งเดือน
          <ChevronRightIcon className="size-3.5" strokeWidth={2.4} />
        </Link>}
      </div>

      {/* การ์ดตอกบัตรของจอกว้าง — เป็น section ไม่ใช่ main เพราะหน้านี้อยู่ใน <main> ของเปลือกแอปอยู่แล้ว
          <main> ซ้อน <main> ผิดมาตรฐาน HTML และโปรแกรมอ่านหน้าจอจะเจอจุดหลักสองจุดในหน้าเดียว */}
      <section
        aria-label="ตอกบัตรเข้า-ออกงาน"
        className={`glass w-full overflow-hidden max-md:hidden lg:grid lg:grid-cols-2 ${
          embedded
            ? "rounded-2xl"
            : "max-w-[460px] rounded-none sm:rounded-[28px] lg:max-w-[920px]"
        }`}
      >

        {/* ── ฝั่งแดง: นาฬิกา ── */}
        <section className="checkin-top relative px-7 pt-[26px] pb-[74px] text-center text-white lg:flex lg:flex-col lg:justify-center lg:px-10 lg:py-14 lg:pb-14">
          <span
            className="pointer-events-none absolute bottom-0 left-1/2 z-0 h-[100px] w-[112%] -translate-x-1/2 translate-y-1/2 rounded-[50%] bg-white lg:top-0 lg:bottom-auto lg:left-full lg:h-full lg:w-[160px] lg:translate-y-0 lg:-translate-x-1/2"
            aria-hidden="true"
          />
          <p className="relative z-10 text-[23px] font-bold tracking-widest opacity-90 lg:text-[26px]">
            MAZ
          </p>
          <p className="relative z-10 mt-4 text-[15px] text-white/80 lg:mt-[26px] lg:text-base">
            {greeting(now)}
          </p>
          <p className="num relative z-10 mt-0.5 text-[38px] leading-tight font-semibold sm:text-[44px] lg:text-[52px]">
            {now ? formatTime(now) : "--:--:--"}
          </p>
          <p className="relative z-10 text-sm text-white/75 lg:text-[15px]">
            {now ? formatThaiDate(now) : "—"}
          </p>
        </section>

        {/* ── ฝั่งขาว: สถานะและปุ่ม ── */}
        <section className="relative z-10 px-6 pt-16 pb-7 text-center sm:px-7 lg:flex lg:flex-col lg:justify-center lg:py-14 lg:pr-12 lg:pl-24">
          <AreaBadge
            checkedOut={checkedOut}
            isWorking={isWorking}
            geo={lastIn?.geo}
            live={live}
            /* จอคอมเคยไม่มีป้ายบอกว่าไม่มีเน็ต รู้ตัวตอนกดแล้วบันทึกไม่สำเร็จ (ATT-P18 ข้อ 6) */
            online={online}
          />

          <p className="mt-3.5 text-sm leading-relaxed text-muted-foreground lg:text-[14.5px]">
            {homeNote()}
          </p>

          <button
              type="button"
              disabled={!now}
              onClick={() => {
                /*
                 * เข้างาน = กดแล้วบันทึกเลย ไม่ต้องถามยืนยัน (ยกเว้นอยู่นอกพื้นที่)
                 * ของเดิมขึ้นกล่องถามก่อน ซึ่งกลายเป็นหน้าประจานว่ามาสายทุกเช้าที่มาสาย
                 * และเพิ่มขั้นตอนโดยไม่ได้อะไร เพราะยังไงคนก็กดยืนยันอยู่แล้ว
                 * ออกงานยังถามอยู่ เพราะกดพลาดแล้วเท่ากับจบวันทำงาน ย้อนไม่ได้
                 */
                setPopOpen(true);
                if (!isWorking) void checkIn();
              }}
              className={[
                "mx-auto mt-5 flex h-14 w-full max-w-xs items-center justify-center gap-2.5",
                "rounded-full text-lg font-semibold text-white",
                "transition-transform active:scale-[0.98] disabled:opacity-50",
                isWorking
                  ? "bg-[var(--brand-700)] hover:brightness-110"
                  : "bg-primary hover:bg-primary-hover",
              ].join(" ")}
            >
              <PowerIcon className="size-6" strokeWidth={2} />
              {isWorking ? "ออกงาน" : "เข้างาน"}
            </button>

          <div className="mt-6 grid grid-cols-2 gap-3 border-t border-border pt-[22px] lg:mt-7">
            <Slot
              label={rounds > 1 ? `เข้างาน (รอบที่ ${rounds})` : "เวลาเข้างาน"}
              value={lastIn ? formatClock(new Date(lastIn.at)) : null}
            />
            <Slot
              label="เวลาออกงานล่าสุด"
              value={lastOut ? formatClock(new Date(lastOut.at)) : null}
            />
          </div>

          {/* จอคอมไม่มีปุ่มนี้แล้ว (เจ้าของสั่ง 8 ต.ค. 2569) — เข้าหน้าบันทึกเวลาจากเมนูย่อยทางซ้ายแทน
             ปุ่มยังอยู่บนมือถือ เพราะที่นั่นไม่มีเมนูข้าง */}

        </section>
      </section>

      {/* สรุปสัปดาห์นี้ + ลงเวลาล่าสุด — เติมพื้นที่ว่างใต้การ์ดตอกบัตรบนจอคอม
          (ผู้ใช้สั่งเติมหน้าที่โล่ง 12 ต.ค. 2569) ตัวเลขอ่านจากบันทึกเวลาชุดเดียวกับหน้าบันทึกเวลา */}
      {weekSum && (
        <section
          aria-label="สรุปเวลาทำงานสัปดาห์นี้"
          className="mt-4 w-full max-w-[920px] max-md:hidden"
        >
          <div className="grid gap-3.5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
            <div className="glass rounded-[18px] px-5 py-[18px]">
              <h2 className="text-[15px] font-bold">สัปดาห์นี้</h2>
              <p className="mt-0.5 text-[12.5px] text-muted-foreground">
                {thaiDate(weekSum.from)} – {thaiDate(weekSum.to)}
              </p>
              <div className="mt-3.5 grid grid-cols-3 gap-2.5">
                <WeekStat label="ชั่วโมงรวม" value={formatMinutes(weekSum.minutes)} />
                <WeekStat label="วันที่ลงเวลา" value={`${weekSum.days} วัน`} />
                <WeekStat
                  label="มาสาย"
                  value={weekSum.late ? formatMinutes(weekSum.late) : "ไม่มี"}
                  bad={weekSum.late > 0}
                />
              </div>
            </div>

            <div className="glass rounded-[18px] px-5 py-[18px]">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[15px] font-bold">ลงเวลาล่าสุด</h2>
                {canRecords && (
                  <Link href="/records" className="text-[12.5px] font-semibold text-primary">
                    ดูทั้งเดือน
                  </Link>
                )}
              </div>
              {recent.length === 0 ? (
                <p className="mt-4 text-[13px] text-muted-foreground">ยังไม่มีการลงเวลาในช่วงนี้</p>
              ) : (
                <ul className="mt-1.5 divide-y divide-border">
                  {recent.map((r) => (
                    <li key={r.iso} className="flex items-center gap-3 py-2.5">
                      <span className="min-w-0 flex-1">
                        <b className="block text-[13.5px] font-semibold">{thaiDate(r.iso)}</b>
                        <em className="num block text-[11.5px] text-muted-foreground not-italic">
                          {r.in ?? "—"} – {r.out ?? "ยังไม่ออกงาน"}
                        </em>
                      </span>
                      <b className="num flex-none text-[13px] font-semibold">{formatMinutes(r.minutes)}</b>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      )}

      {/* กล่องตอกบัตร — ยิงออกไปที่ body เพราะการ์ดตอกบัตรมี backdrop-filter
          ซึ่งกลายเป็นกรอบอ้างอิงของ position: fixed ทำให้ฉากหลังคลุมแค่การ์ด */}
      {popOpen && popAt && typeof document !== "undefined" &&
        createPortal(
        <div
          className="veil-in fixed inset-0 z-50 flex items-center justify-center bg-[rgb(28_20_45/0.42)] p-5"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pop-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !done) closePop();
          }}
        >
          <div className="pop-in w-full max-w-[340px] rounded-[26px] bg-white px-[26px] pt-0 pb-7 text-center">
            {done ? (
              <div className="pop-rise flex flex-col items-center">
                <div className="relative -mt-12 flex size-[92px] items-center justify-center">
                  <span
                    className="halo absolute size-[92px] rounded-full bg-[var(--success)]"
                    aria-hidden="true"
                  />
                  <svg width="92" height="92" viewBox="0 0 92 92" role="img" aria-label="สำเร็จ">
                    <circle cx="46" cy="46" r="36" fill="#189a30" />
                    <path
                      className="tick"
                      d="M30 47 L41 58 L62 36"
                      fill="none"
                      stroke="#fff"
                      strokeWidth="6.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
                <h2 className="mt-3.5 text-2xl font-semibold">{done.title}</h2>
                <p className="mt-2 text-[14.5px] text-muted-foreground">{done.note}</p>
              </div>
            ) : check?.phase === "locating" ? (
              <div className="flex flex-col items-center pt-7" aria-live="polite">
                <span className="relative grid size-16 place-items-center rounded-full bg-[var(--warning-soft)] text-primary">
                  <span className="halo absolute size-16 rounded-full bg-primary/25" aria-hidden="true" />
                  <PinIcon className="relative size-7" strokeWidth={2} />
                </span>
                <h2 id="pop-title" className="mt-4 text-xl font-semibold">
                  กำลังตรวจพื้นที่
                </h2>
                <p className="mt-2 text-[14px] text-muted-foreground">
                  ขอตำแหน่งจากเครื่องเพื่อยืนยันว่าอยู่ในพื้นที่ทำงาน
                </p>
                <button
                  type="button"
                  onClick={closePop}
                  className="mt-6 h-[48px] w-full rounded-[24px] bg-secondary text-[15px] font-semibold text-muted-foreground"
                >
                  ยกเลิก
                </button>
              </div>
            ) : check?.phase === "outside" ? (
              /* ออกงานไม่ต้องตรวจพื้นที่ — "ตรวจใหม่" ต้องลองบันทึกออกงานอีกครั้ง ไม่ใช่ไปตรวจตำแหน่ง (ATT-P18 ข้อ 1) */
              <OutsidePanel
                check={check}
                onRetry={() => void (popMode === "out" ? checkOut() : checkIn())}
                onCancel={closePop}
              />
            ) : saving ? (
              /* กำลังบันทึกอยู่ — ห้ามมีปุ่มของอีกโหมดให้กด (ATT-P04) */
              <div className="flex flex-col items-center pt-7" aria-live="polite">
                <span className="relative grid size-16 place-items-center rounded-full bg-[var(--warning-soft)] text-primary">
                  <span className="halo absolute size-16 rounded-full bg-primary/25" aria-hidden="true" />
                  <ClockIcon className="relative size-7" strokeWidth={2} />
                </span>
                <h2 id="pop-title" className="mt-4 text-xl font-semibold">
                  {popMode === "in" ? "กำลังบันทึกเวลาเข้างาน" : "กำลังบันทึกเวลาออกงาน"}
                </h2>
                <p className="mt-2 text-[14px] text-muted-foreground">รอสักครู่ อย่าเพิ่งปิดหน้านี้</p>
              </div>
            ) : popMode === "in" ? (
              /* เข้างานที่ไม่ต้องตรวจพื้นที่บันทึกไปแล้ว รอกล่องสำเร็จขึ้น */
              null
            ) : (
              <>
                <div className="-mt-14 flex justify-center">
                  <FaceOut />
                </div>
                <h2 id="pop-title" className="mt-1.5 text-2xl font-semibold">
                  {popEarly > 0 ? "ออกก่อนเวลา" : "เลิกงานแล้ว"}
                </h2>
                <p className="mt-2.5 text-[15px] leading-relaxed text-muted-foreground">
                  {popEarly > 0
                    ? `ออกเวลา ${formatClock(popAt)} น. · เร็วกว่ากำหนด ${formatMinutes(popEarly)}`
                    : "ขอบคุณสำหรับวันนี้ พักผ่อนเยอะ ๆ นะ"}
                </p>

                <div className="mt-[26px] flex gap-3">
                  <button
                    type="button"
                    onClick={closePop}
                    className="h-[54px] flex-1 rounded-[27px] bg-secondary text-base font-semibold text-muted-foreground transition-transform active:scale-95"
                  >
                    ยังไม่ใช่ตอนนี้
                  </button>
                  <button
                    type="button"
                    onClick={() => void checkOut()}
                    className="btn-solid h-[54px] flex-1 rounded-[27px] text-base font-semibold transition-transform active:scale-95"
                  >
                    เช็คเอาท์
                  </button>
                </div>
              </>
            )}
          </div>
        </div>,
          document.body,
        )}
    </div>
  );
}

/** ป้ายบอกสถานะพื้นที่ใต้หัวการ์ด */
/*
 * แจ้งทำงานที่บ้านช่วงฉุกเฉิน (รอบที่ 127 · ฝ่ายบุคคลยืนยัน 25 พ.ย. 2569)
 *
 * ไม่มีขั้นอนุมัติ — เลือกเหตุผลแล้วกดแจ้ง มีผลทันที และวันนั้นจะไม่ขึ้นเป็น
 * "ขาดบันทึก" ให้ฝ่ายบุคคลตามอีก · แจ้งซ้ำวันเดิมคือแก้เหตุผล ถอนเองได้
 */
function WfhCard() {
  const list = useWfh();
  const day = todayIso();
  const mine = list.find((x) => x.date === day);
  const reasons = wfhReasons();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState(reasons[0] ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function send() {
    setBusy(true);
    const res = await noticeWfh(why, note);
    setBusy(false);
    if (!res.ok) {
      setErr(res.message);
      return;
    }
    setErr("");
    setNote("");
    setOpen(false);
  }

  async function undo() {
    setBusy(true);
    const res = await cancelWfh(day);
    setBusy(false);
    setErr(res.ok ? "" : res.message);
  }

  if (mine) {
    return (
      <div className="rounded-[14px] border border-border bg-muted/50 px-3.5 py-3 text-left">
        <p className="text-[13px] font-semibold">
          วันนี้ทำงานที่บ้าน · {mine.reason}
        </p>
        <p className="mt-0.5 text-[12px] text-muted-foreground">
          แจ้งไว้แล้ว ไม่ต้องรออนุมัติ{mine.note ? ` · ${mine.note}` : ""}
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => void undo()}
          className="btn glass-thin btn-mini mt-2.5"
        >
          ถอนที่แจ้งไว้
        </button>
        {err && <p className="mt-2 text-[12px] font-semibold text-destructive">{err}</p>}
      </div>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="btn glass-thin btn-mini w-full justify-center"
      >
        แจ้งทำงานที่บ้าน (เหตุฉุกเฉิน)
      </button>
    );
  }

  return (
    <div className="rounded-[14px] border border-border bg-white px-3.5 py-3 text-left">
      <p className="text-[13px] font-semibold">แจ้งทำงานที่บ้านวันนี้</p>
      <p className="mt-0.5 text-[12px] text-muted-foreground">
        ไฟดับ เน็ตล่ม น้ำท่วม — แจ้งแล้วมีผลทันที ไม่ต้องรออนุมัติ
      </p>
      <select
        value={why}
        onChange={(e) => setWhy(e.target.value)}
        aria-label="เหตุผลที่ทำงานที่บ้าน"
        className="field-control mt-2.5 h-[38px] w-full cursor-pointer text-[13.5px]"
      >
        {reasons.map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </select>
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="รายละเอียดเพิ่มเติม (ไม่บังคับ)"
        aria-label="รายละเอียดเพิ่มเติม"
        className="field-control mt-2 h-[38px] w-full text-[13.5px]"
      />
      {err && <p className="mt-2 text-[12px] font-semibold text-destructive">{err}</p>}
      <div className="mt-2.5 flex gap-2">
        <button type="button" className="btn glass-thin btn-mini flex-1" onClick={() => setOpen(false)}>
          ยกเลิก
        </button>
        <button
          type="button"
          disabled={busy || !why}
          onClick={() => void send()}
          className="btn solid btn-solid btn-mini flex-1"
        >
          แจ้ง
        </button>
      </div>
    </div>
  );
}

function AreaBadge({
  checkedOut,
  isWorking,
  geo,
  live,
  online = true,
}: {
  checkedOut: boolean;
  isWorking: boolean;
  geo?: PunchGeo;
  live: LiveGeo;
  /** เน็ตหลุด = ตอกบัตรไม่ได้ เพราะเวลาต้องมาจากนาฬิกาของเซิร์ฟเวอร์ */
  online?: boolean;
}) {
  /* ยังไม่ได้เข้างาน (รวมออกงานแล้ว จะกลับเข้ามาอีกรอบได้) — บอกตามตำแหน่งสดว่าตอนนี้อยู่ในพื้นที่ไหม */
  const where = (): readonly ["neutral" | "success" | "warning", string] => {
    if (live.phase === "locating") return ["neutral", "กำลังตรวจตำแหน่ง…"];
    if (live.phase === "error") return ["warning", "เปิดตำแหน่งเพื่อเข้างาน"];
    const g = live.geo;
    /* ผู้ใช้สั่ง — บอกแค่ว่าอยู่ในพื้นที่ ไม่ต้องต่อท้ายชื่อบริษัท */
    if (g.status === "inside") return ["success", "อยู่ในพื้นที่ทำงาน"];
    if (g.status === "weak") return ["warning", "สัญญาณ GPS ไม่แม่น"];
    return ["warning", `อยู่นอกพื้นที่ทำงาน · ห่าง ${meters(g.dist ?? 0)}`];
  };
  const [tone, text] = !online
    ? (["warning", "ไม่มีเน็ต — ตอกบัตรไม่ได้"] as const)
    : isWorking
    ? geo?.status === "inside"
      ? (["success", "เข้างานในพื้นที่ทำงาน"] as const)
      : geo && geo.status !== "off"
        ? (["warning", "เข้างานนอกพื้นที่"] as const)
        : (["success", "กำลังทำงาน"] as const)
    : checkedOut && live.phase === "error"
      ? (["warning", "ออกงานแล้ว · เปิดตำแหน่งเพื่อเข้างานอีกรอบ"] as const)
      : checkedOut && live.phase !== "ready"
        ? (["neutral", "ออกงานแล้ว"] as const)
        : where();
  const skin = {
    neutral: "bg-[var(--neutral-soft)] text-[var(--neutral)]",
    success: "bg-[var(--success-soft)] text-[var(--success)]",
    warning: "bg-[var(--warning-soft)] text-[var(--warning)]",
  }[tone];
  return (
    <span
      className={`inline-flex max-w-full items-center gap-2.5 self-center rounded-[20px] px-[18px] py-2.5 text-sm font-medium ${skin}`}
    >
      {!isWorking ? (
        <PinIcon className="size-4 shrink-0" strokeWidth={2.2} />
      ) : (
        <i className="size-2 shrink-0 rounded-full bg-current" aria-hidden="true" />
      )}
      {/* ชื่อที่ทำงานยาว — ให้ขึ้นบรรทัดใหม่ ไม่ตัดท้าย คนจะได้เห็นว่าอยู่ในพื้นที่ของที่ไหน */}
      <span className="min-w-0 text-left leading-snug break-words">{text}</span>
    </span>
  );
}

/** กล่องตอนอยู่นอกพื้นที่ หรือหาพิกัดไม่ได้ — เข้างานไม่ได้ ให้ลองตรวจใหม่ */
function OutsidePanel({
  check,
  onRetry,
  onCancel,
}: {
  check: { geo: PunchGeo; error?: string; title?: string; hint?: string };
  onRetry: () => void;
  onCancel: () => void;
}) {
  const { geo, error } = check;
  /*
   * คอมตั้งโต๊ะไม่มี GPS และ "ขยับไปที่โล่ง" ก็ทำไม่ได้ — ต้องบอกทางออกที่ทำได้จริง
   * ดูจากว่าเครื่องนี้มีจอสัมผัสไหม (อ่านหลัง hydrate เท่านั้น) · ATT-P31
   */
  const desktop = useHydrated() && typeof navigator !== "undefined" && navigator.maxTouchPoints === 0;
  const title =
    check.title ??
    (error
      ? "หาตำแหน่งไม่ได้"
      : geo.status === "weak"
        ? "สัญญาณ GPS ไม่แม่นพอ"
        : "อยู่นอกพื้นที่ทำงาน");
  const detail = error
    ? error
    : geo.status === "weak"
      ? `ตำแหน่งคลาดเคลื่อนประมาณ ${meters(geo.acc ?? 0)} · ${
          desktop
            ? "เครื่องนี้หาตำแหน่งไม่แม่นพอ — ใช้มือถือกดเข้างานแทน หรือเปิด “ตำแหน่งที่ตั้ง” ของ Windows แล้วตรวจใหม่"
            : "ลองขยับไปที่โล่งแล้วตรวจใหม่"
        }`
      : `ห่างจากที่ทำงาน ${meters(geo.dist ?? 0)}`;

  return (
    <div className="pt-7 text-left">
      <span className="mx-auto grid size-16 place-items-center rounded-full bg-[var(--warning-soft)] text-[var(--warning)]">
        <PinIcon className="size-7" strokeWidth={2} />
      </span>
      <h2 id="pop-title" className="mt-4 text-center text-xl font-semibold">
        {title}
      </h2>
      <p className="mt-2 text-center text-[14px] leading-relaxed text-muted-foreground">{detail}</p>

      <p className="mt-4 rounded-[12px] bg-[var(--destructive-soft)] px-3.5 py-2.5 text-center text-[13px] text-destructive">
        {check.hint ?? "ต้องอยู่ในพื้นที่ทำงานจึงจะเข้างานได้ · ติดต่อหัวหน้าหากทำงานนอกสถานที่"}
      </p>

      {/* อยากรู้ว่าเครื่องนี้ติดด่านไหน เปิดหน้าตรวจตำแหน่งดูตัวเลขได้เอง (ATT-P31) */}
      {!error && (
        <p className="mt-2 text-center text-[12.5px]">
          <Link href="/gps-check" className="text-primary underline underline-offset-2">
            ดูตัวเลขตำแหน่งของเครื่องนี้
          </Link>
        </p>
      )}

      <div className="mt-5 flex gap-2.5">
        <button
          type="button"
          onClick={onCancel}
          className="h-[50px] flex-1 rounded-[25px] bg-secondary text-[15px] font-semibold text-muted-foreground"
        >
          ปิด
        </button>
        <button
          type="button"
          onClick={onRetry}
          className="btn-solid h-[50px] flex-1 rounded-[25px] text-[15px] font-semibold"
        >
          ตรวจใหม่
        </button>
      </div>
    </div>
  );
}

function Slot({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="glass-thin rounded-[14px] px-2.5 py-3.5">
      <span className="block text-[12.5px] text-muted-foreground">{label}</span>
      <b
        className={`num mt-[5px] block text-[21px] ${
          value ? "font-semibold" : "font-normal text-muted-foreground"
        }`}
      >
        {value ?? "--:--"}
      </b>
    </div>
  );
}

/* now เป็นชั่วขณะจริง — ต้องแปลงเป็นหน้าปัดไทยก่อน ไม่งั้นเครื่องนอกไทยทักทายผิดช่วง */
function greeting(now: Date | null) {
  if (!now) return "สวัสดี";
  const h = bkkOf(now).getHours();
  if (h < 12) return "สวัสดี ตอนเช้า";
  if (h < 17) return "สวัสดี ตอนบ่าย";
  return "สวัสดี ตอนเย็น";
}

// ─── หน้าตัวการ์ตูน ───────────────────────────────────────────────
function Dots() {
  return (
    <>
      <circle className="bob" cx="30" cy="44" r="6" fill="#F5A8B2" />
      <circle className="bob b" cx="150" cy="56" r="5" fill="#FAD2D7" />
      <circle className="bob b" cx="26" cy="114" r="4.5" fill="#FAD2D7" />
      <circle className="bob" cx="152" cy="116" r="7" fill="#F5A8B2" />
      <circle cx="88" cy="80" r="48" fill="#FBE6E9" />
    </>
  );
}

function FaceOut() {
  return (
    <svg width="176" height="150" viewBox="0 0 176 150" role="img" aria-label="หน้าเหนื่อยแต่ยิ้ม">
      <Dots />
      <g className="bow">
        <circle cx="88" cy="80" r="42" fill="#EE9A4D" />
        <g fill="none" stroke="#3B3B4F" strokeWidth="3.4" strokeLinecap="round" opacity=".75">
          <path d="M64 60 Q74 56 84 61" />
          <path d="M112 60 Q102 56 92 61" />
        </g>
        <g fill="none" stroke="#3B3B4F" strokeWidth="4" strokeLinecap="round">
          <path d="M66 72 Q74 80 82 72" />
          <path d="M94 72 Q102 80 110 72" />
        </g>
        <ellipse cx="63" cy="88" rx="8" ry="5" fill="#E06A6A" opacity=".55" />
        <ellipse cx="113" cy="88" rx="8" ry="5" fill="#E06A6A" opacity=".55" />
        <path d="M76 94 Q88 106 100 94 Q88 100 76 94 Z" fill="#3B3B4F" />
        <path d="M76 94 Q88 106 100 94" fill="none" stroke="#3B3B4F" strokeWidth="3.6" strokeLinecap="round" />
      </g>
    </svg>
  );
}

/* ช่องเวลาเล็กสามช่องบนมือถือ (ตามแบบ .ck-stat) — ยังไม่มีค่าก็ยังเห็นหัวข้อ ไม่หายไปทั้งช่อง */
function MobStat({
  tone,
  label,
  value,
  icon,
}: {
  tone: "peach" | "rose" | "lilac";
  label: string;
  value: string | null;
  /* ไอคอนตามต้นแบบ checkin.html — เข้างานเป็นลูกศรเข้า ออกงานเป็นลูกศรออก รวมชั่วโมงเป็นนาฬิกา */
  icon: "in" | "out" | "clock";
}) {
  const skin = {
    peach: "bg-[var(--warning-soft)] text-[var(--warning)]",
    rose: "bg-[var(--destructive-soft)] text-destructive",
    lilac: "bg-[var(--info-soft)] text-[var(--info)]",
  }[tone];
  return (
    <div className="glass flex min-h-[98px] flex-col justify-between rounded-[18px] p-3">
      <span className={`grid size-[30px] place-items-center rounded-[10px] ${skin}`}>
        {icon === "clock" ? (
          <ClockIcon className="size-4" strokeWidth={2.2} />
        ) : (
          <LoginIcon className={`size-4 ${icon === "out" ? "rotate-180" : ""}`} strokeWidth={2.2} />
        )}
      </span>
      <b className={`num mt-2 text-[20px] leading-none font-bold ${value ? "" : "text-muted-foreground"}`}>
        {value ?? "--:--"}
      </b>
      <span className="text-[12px] text-muted-foreground">{label}</span>
    </div>
  );
}

/** ช่องตัวเลขเล็กในการ์ดสรุปสัปดาห์ */
function WeekStat({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div className="min-w-0 rounded-[12px] border border-border bg-muted/50 px-3 py-2.5">
      <span className="block text-[11.5px] text-muted-foreground">{label}</span>
      <b className={`num mt-0.5 block text-[16px] font-bold ${bad ? "text-destructive" : ""}`}>{value}</b>
    </div>
  );
}
