"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState } from "react";
import { bottomNav, breadcrumb, canVisitAny, findItem, homeOf, isKnownPage, mobileHomeOf, navGroupsOf, navItemsOf, pageTitle, useMenuAccess, type IconName, type NavItem } from "@/lib/nav";
import { loadRequestRights, useRequestRights } from "@/lib/request-rights";
import { BillingNavDot } from "./acc-ui";
import { useMyRoles } from "@/lib/hr-link";
import { useMyEmpType } from "@/lib/leave-policy";
import { thaiDate, todayIso } from "@/lib/format";
import { useHydrated } from "@/lib/pwa";
import { lockScroll } from "@/lib/scroll-lock";
import { clearStorageTrouble, troubleText, useStorageTrouble } from "@/lib/storage-health";
import { runMobileBack } from "@/lib/mobile-back";
import { usePageCrumbs } from "@/lib/crumb";
import { clearSession, isSignedIn, sessionExpired, touchSession } from "@/lib/local-data";
import { signOut } from "@/lib/supabase/client";

/* หน้าที่เปิดได้โดยไม่ต้องล็อกอิน — หน้าเข้าสู่ระบบ ตั้งรหัสผ่านใหม่ หน้าแนะนำติดตั้ง หน้าออฟไลน์
   และลิงก์ตรวจงานที่ส่งให้ลูกค้า (/review/<โทเคน>) ซึ่งลูกค้าไม่มีบัญชีในระบบ */
const PUBLIC_PAGES = ["/login", "/set-password", "/install", "/offline", "/review"];
import { loadRoutes, roleLabel, useApprovalRoute, useRole, type Role } from "@/lib/role";
import {
  AccBoardIcon,
  AdsIcon,
  ApproveIcon,
  PinIcon,
  ShieldIcon,
  BillingIcon,
  ChartIcon,
  ChevronLeftIcon,
  ClockIcon,
  CloseIcon,
  CommissionIcon,
  DealsIcon,
  LeadsIcon,
  HomeIcon,
  LeaveIcon,
  MenuIcon,
  OtIcon,
  InboxIcon,
  PlanBoardIcon,
  PresalesIcon,
  ProjectIcon,
  QuotationIcon,
  ReceiptIcon,
  TaxIcon,
  TasksIcon,
  TeamIcon,
  UserIcon,
} from "./icons";
import { NotificationMenu } from "./notification-menu";
import { SideSub, SubNav } from "./sub-nav";
import {
  BOTNAV_EMPTY,
  botnavChoices,
  botnavDefault,
  botnavOf,
  useBotnavPrefs,
} from "@/lib/botnav-prefs";
import { UserMenu } from "./user-menu";
import { goLive, settingsId, useLiveSettings } from "@/lib/system-settings";
import { goLiveAreas } from "@/lib/work-area";

const DW_FULL = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];

function weekdayOf(iso: string) {
  return `วัน${DW_FULL[new Date(`${iso}T00:00:00`).getDay()]}`;
}

export const ICONS: Record<IconName, (p: { className?: string; strokeWidth?: number }) => React.ReactNode> = {
  tasks: TasksIcon,
  leads: LeadsIcon,
  presales: PresalesIcon,
  quotation: QuotationIcon,
  deals: DealsIcon,
  chart: ChartIcon,
  clock: ClockIcon,
  leave: LeaveIcon,
  ot: OtIcon,
  commission: CommissionIcon,
  user: UserIcon,
  inbox: InboxIcon,
  planboard: PlanBoardIcon,
  project: ProjectIcon,
  team: TeamIcon,
  ads: AdsIcon,
  accboard: AccBoardIcon,
  billing: BillingIcon,
  receipt: ReceiptIcon,
  tax: TaxIcon,
  approve: ApproveIcon,
  pin: PinIcon,
  shield: ShieldIcon,
  home: HomeIcon,
};

/** หน้าที่ยืนเต็มจอเอง ไม่ต้องมีแถบข้าง */
const BARE_PAGES = ["/login", "/install", "/offline", "/set-password"];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  /* พนักงานใช้เปลือกมือถือแบบใหม่ (ปุ่มเมนูกลมกลางจอ) — คลี่จากปุ่มนี้ */
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  /* บทบาทอื่นยังใช้ลิ้นชักด้านซ้ายแบบเดิม ตามที่ผู้ใช้สั่งไว้ */
  const [drawerOpen, setDrawerOpen] = useState(false);
  /** เมนูแม่ที่ผู้ใช้พับเมนูย่อยเก็บไว้ — ตั้งต้นกางทุกอัน (เจ้าของสั่ง 6 ต.ค. 2569) */
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const today = todayIso();

  /* บทบาทเป็นตัวกำหนดว่าเมนูซ้ายมีอะไรบ้าง — เลือกไว้ตอนเข้าสู่ระบบ */
  const role = useRole();
  /* เมนูที่ผู้ดูแลระบบปิดไว้ และสายอนุมัติ (เมนูรออนุมัติโผล่ตามสาย) — อ่านผ่าน hook ให้ตรงกับฝั่งเซิร์ฟเวอร์ตอน hydrate */
  const access = useMenuAccess();
  const route = useApprovalRoute();
  /* คนที่ควบสองตำแหน่งเห็นแถบงานของทั้งสองฝ่าย (บัญชีผู้ใช้กำหนดไว้ที่ /hr/accounts) */
  const roles = useMyRoles();
  /* ประเภทการจ้างตัดเมนู "ของฉัน" — ฝึกงานไม่มีโอทีและสลิป (เจ้าของสั่ง 30 ก.ย. 2569) */
  const empType = useMyEmpType();
  /* สิทธิ์ยื่นใบของแต่ละบทบาท — ชุดเดียวกับที่ฐานข้อมูลใช้กันการยื่น (รอบที่ 270) */
  const rights = useRequestRights();
  const items = navItemsOf(roles, access, route, empType, rights);
  const groups = navGroupsOf(roles);
  const current = findItem(pathname, role);
  /* หน้านี้มีเมนูของตัวเองในแถบข้างไหม — ใช้ตัดสินว่าจะไฮไลต์เมนูไหน */
  const ownMenu = items.some((i) => i.href === pathname);
  /* เส้นทางของหน้าบนจอคอม — ชั้นสุดท้ายคือหน้าปัจจุบัน ไม่ต้องกด */
  /* เมนูให้ช่วงต้น · หน้าที่ลึกกว่าเมนู (ดีล/ใบสัญญา) เติมช่วงท้าย+ชื่อหน้าเองด้วย useCrumb
     แถบบนต้องต่อให้ ไม่งั้นชื่อลูกค้า/"ใบสัญญา" ไม่เคยขึ้น (รายงานปัญหา EXE-P08) */
  const pageCrumbs = usePageCrumbs();
  const crumbs = pageCrumbs.length
    ? [...(pageCrumbs.some((c) => c.root) ? [] : breadcrumb(pathname, role)), ...pageCrumbs]
    : breadcrumb(pathname, role);
  const title = pageCrumbs.length ? pageCrumbs[pageCrumbs.length - 1].label : pageTitle(pathname, role);
  /* บทบาทอ่านจาก localStorage ฝั่งเซิร์ฟเวอร์ยังไม่รู้ จึงเช็คสิทธิ์หลัง hydrate เท่านั้น
     ไม่งั้น PM จะเห็นหน้ากันแวบหนึ่งทุกครั้งที่รีเฟรช เพราะค่าเริ่มต้นฝั่งเซิร์ฟเวอร์เป็นฝ่ายขาย */
  const hydrated = useHydrated();
  const blocked = hydrated && !canVisitAny(pathname, roles, access, route, empType);
  /* พิมพ์ที่อยู่ผิด = ไม่มีหน้านี้จริง ๆ ไม่ใช่เรื่องสิทธิ์ ต้องบอกคนละแบบ (BUG-004) */
  const missing = blocked && !isKnownPage(pathname);
  /* บันทึกลงเครื่องไม่สำเร็จ — ขึ้นแถบเตือนคาดไว้บนสุด ไม่ให้ผู้ใช้เข้าใจว่าข้อมูลถูกเก็บแล้ว (BUG-003) */
  const trouble = useStorageTrouble();
  const router = useRouter();

  /* บทบาทที่ไม่มีหน้าตอกบัตร (ผู้ดูแลระบบ) เปิด "/" แล้วพาไปหน้าแรกของตัวเอง ไม่ขึ้นหน้าห้ามเข้า */
  const home = homeOf(role, access, route);
  /*
   * ปุ่มย้อนกลับบนมือถือ: หน้าย่อย (เช่น /leads/<รหัส>) กลับไปหน้ารายการของมัน
   * หน้าอื่นกลับหน้าหลักเสมอ — ไม่ใช้ประวัติของเบราว์เซอร์ จะได้ไม่ย้อนมั่วไปหน้าที่เพิ่งผ่าน
   * (เจ้าของแจ้ง 2 ต.ค. 2569 ว่ากดย้อนจากหน้าการลาแล้วไปโผล่แดชบอร์ด)
   * สี่ขั้นของรอบเงินเดือนไม่นับเป็นหน้าย่อยของกัน ย้อนจากหน้าเลือกกลุ่มจึงไปหน้าหลักเลย
   */
  const PAY_STEPS = ["/hr/timesheet", "/hr/payroll", "/hr/payslip", "/hr/cycles"];
  const listHref =
    current && current.href !== "/" && pathname.startsWith(current.href + "/") ? current.href : undefined;
  /* หน้าย่อยของเมนูเดียวกัน เช่น "บันทึกเวลาของฉัน" ใต้ "เวลาทำงาน" — ย้อนกลับไปหน้าหลักของเมนูนั้น
     (เจ้าของแจ้ง 5 ต.ค. 2569 ว่ากดย้อนจากบันทึกเวลาแล้วไปโผล่หน้าแรก ไม่ใช่หน้าตอกบัตร) */
  const subHref =
    current && current.href !== pathname && current.sub?.some((x) => x.href === pathname)
      ? current.href
      : undefined;
  const backHref =
    (PAY_STEPS.includes(pathname) ? undefined : current?.parent) ??
    subHref ??
    listHref ??
    mobileHomeOf(role);
  /* มือถือ: เปิดแอปครั้งแรกของรอบที่หน้า "/" (start_url) ให้เด้งหน้าหลักการ์ดเมนูก่อน (ผู้ใช้สั่ง 22 ก.ย. 2569)
     จดไว้ใน sessionStorage ตั้งแต่หน้าแรกที่เปิด กดการ์ด "เวลาทำงาน" ทีหลังจะเข้าหน้าตอกบัตรได้ตามปกติ */
  /*
   * ด่านเข้าระบบ (แก้บั๊กที่พบตอนทดสอบ 8 ต.ค. 2569)
   * เดิมพิมพ์ที่อยู่หน้าไหนก็เข้าได้เลยในฐานะฝ่ายขาย และออกจากระบบแล้วกดย้อนกลับก็เข้ามาต่อได้
   * ตอนนี้ต้องผ่านหน้าเข้าสู่ระบบก่อนเสมอ ยกเว้นหน้าที่เปิดได้โดยไม่ต้องล็อกอิน
   * ด่านนี้กันแค่การเปิดหน้า ส่วนข้อมูลกันที่เซิร์ฟเวอร์ด้วยกติกาแถว (RLS) อีกชั้น
   */
  const signedIn = hydrated ? isSignedIn() : true;
  useEffect(() => {
    if (!hydrated || signedIn) return;
    if (PUBLIC_PAGES.some((x) => pathname === x || pathname.startsWith(x + "/"))) return;
    router.replace("/login");
  }, [hydrated, signedIn, pathname, router]);

  /*
   * ทิ้งหน้าจอไว้นานแล้วตัดเซสชัน (ด่านก่อนเปิดใช้จริง ข้อ 7 · ตั๋ว #27)
   *
   * จดเวลาที่ขยับล่าสุดจากเหตุการณ์ที่ผู้ใช้ทำเอง แล้วถามเป็นช่วง ๆ ว่าครบเวลาหรือยัง
   * ไม่ใช้ setTimeout ยาวทีเดียว เพราะเครื่องหลับหรือแท็บถูกพักแล้วตัวจับเวลาจะเพี้ยน
   * กลับมาเปิดแท็บก็ตรวจทันที ไม่ต้องรอรอบถัดไป
   */
  useEffect(() => {
    if (!hydrated || !signedIn) return;
    /*
     * ตัดเมื่อไม่ได้ใช้งานต้องออกจริงเหมือนกดปุ่มออกจากระบบเอง — ตัด session ที่ฐานข้อมูล
     * ล้างธงในเครื่อง แล้วโหลดหน้าใหม่ทั้งหน้า ไม่ใช่แค่พาไปหน้าเข้าสู่ระบบ
     * ของเดิมล้างแค่ธงของแท็บ การเข้าระบบยังค้างในเบราว์เซอร์ คนถัดไปที่มาใช้เครื่องต่อ
     * จึงยังทำงานในนามคนก่อนได้ (รายงานปัญหา ACT-P03)
     */
    let kicking = false;
    const kick = () => {
      if (!sessionExpired() || kicking) return;
      kicking = true;
      void signOut().finally(() => {
        clearSession();
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- ตั้งใจโหลดใหม่ทั้งหน้า เพื่อล้างข้อมูลของคนก่อน (ACT-P03)
        window.location.assign("/login?idle=1");
      });
    };
    const moves = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const m of moves) window.addEventListener(m, touchSession, { passive: true });
    const wake = () => {
      if (document.visibilityState === "visible") kick();
    };
    document.addEventListener("visibilitychange", wake);
    const timer = window.setInterval(kick, 30_000);
    kick();
    return () => {
      for (const m of moves) window.removeEventListener(m, touchSession);
      document.removeEventListener("visibilitychange", wake);
      window.clearInterval(timer);
    };
  }, [hydrated, signedIn, router]);

  const firstOpen = useRef<boolean | null>(null);
  useEffect(() => {
    if (!hydrated) return;
    if (firstOpen.current === null) {
      try {
        firstOpen.current = !sessionStorage.getItem("maz-erp.opened");
        sessionStorage.setItem("maz-erp.opened", "1");
      } catch {
        firstOpen.current = false;
      }
    }
    if (pathname !== "/") {
      firstOpen.current = false;
      return;
    }
    /* กดจากแจ้งเตือนถือว่าผู้ใช้เลือกหน้าปลายทางมาแล้ว ต้องอยู่หน้านั้น ไม่ใช่เด้งไปหน้าหลัก */
    const fromPush = (() => {
      try {
        return new URLSearchParams(window.location.search).has("n");
      } catch {
        return false;
      }
    })();
    if (fromPush) {
      firstOpen.current = false;
      return;
    }
    if (firstOpen.current && window.matchMedia("(max-width: 640px)").matches) {
      firstOpen.current = false;
      router.replace(mobileHomeOf(role));
      return;
    }
    if (home !== "/") router.replace(home);
  }, [hydrated, pathname, home, router, role]);
  /*
   * เปลือกแบบมือถือใหม่ใช้เฉพาะพนักงาน เพราะมีแบบดีไซน์ของบทบาทนี้อย่างเดียว
   * บทบาทอื่นยังไม่มีแบบ จึงคงของเดิมไว้ ไม่เดาแทนผู้ใช้
   * ฝั่งจอกว้างใช้แถบข้างสีแบรนด์เหมือนกันหมด ตรงนั้นไม่ได้แยกตามบทบาท
   */
  /* 22 ก.ย. 2569 ผู้ใช้สั่งให้มือถือทุกบทบาทใช้แบบเดียวกับ CEO: หน้าหลักการ์ดเมนู + แถบล่างสามช่อง */
  const newMobile = true;
  /* ช่องแรกของแถบล่าง — หน้าหลักการ์ดเมนูของบทบาท (ต้นแบบ ceo-home.html · my-home.html .mh-tab) */
  const tabHome = { href: mobileHomeOf(role), label: "หน้าหลัก" };
  /*
   * แถบล่างบนมือถือตามแบบ (tabbar2): หน้าหลัก · แดชบอร์ด · ลงเวลา (ปุ่มกลางยกนูน) · การลา · โปรไฟล์
   * เลือกจากเมนูของบทบาทเอง บทบาทไหนไม่มีหน้านั้นก็ไม่มีช่อง ไม่ลิงก์ข้ามฝ่าย
   */
  const tabPunch = items.find((i) => i.href === "/");
  /*
   * สี่ช่องข้างของแถบล่าง — แต่ละคนเลือกเองได้ที่หน้าโปรไฟล์ (เจ้าของสั่ง 25 ก.ย. 2569)
   * ยังไม่เคยตั้งก็ใช้ชุดตั้งต้นตามแบบ · กรองอีกชั้นว่าหน้านั้นยังอยู่ในเมนูของบทบาทจริง
   * (ผู้ดูแลระบบปิดเมนูทีหลังได้ ช่องที่ตั้งไว้เดิมจึงต้องไม่พาไปหน้าที่เข้าไม่ได้)
   */
  const botPrefs = useBotnavPrefs();
  const botSlots = (() => {
    const allow = new Set(botnavChoices(items, role).map((c) => c.href));
    const saved = botnavOf(botPrefs, role);
    const base = saved ?? botnavDefault(items, role);
    return base.map((href) => (allow.has(href) ? href : BOTNAV_EMPTY));
  })();

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", onKey);
    const unlock = lockScroll();
    return () => {
      document.removeEventListener("keydown", onKey);
      unlock();
    };
  }, [drawerOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  /*
   * การตั้งค่าระบบ (เวลาทำงาน วันหยุด อัตราภาษี ฯลฯ) ใช้ค่าจริงหลัง hydrate เท่านั้น — ดู system-settings.ts
   * พอค่าเปลี่ยน (โหลดครั้งแรกที่เคยแก้ไว้ หรือผู้ดูแลเพิ่งบันทึก) วาดเนื้อหาใหม่ด้วย key
   * เพราะหลายหน้าอ่านค่าผ่านฟังก์ชันธรรมดา ไม่ได้ subscribe เอง
   */
  const liveSettings = useLiveSettings();
  useEffect(() => {
    goLive();
    /* จุดลงเวลาตัวจริงอยู่ในฐานข้อมูล — ดึงมาทับของในเครื่องหลัง hydrate เหมือนค่าตั้งค่าอื่น */
    goLiveAreas();
    /* สิทธิ์ยื่นใบก็อยู่ในฐานข้อมูล เมนูจะได้ตรงกับที่กติกาแถวบังคับจริง */
    loadRequestRights();
    /* สายอนุมัติรายบทบาทก็อยู่ในฐานข้อมูล — โหลดมาทับสำเนาในเครื่อง ทุกเครื่องจะเห็นตรงกัน (ADM-P03) */
    void loadRoutes();
  }, []);
  const settingsKey = settingsId(liveSettings);

  /* /review/<token> = หน้าลูกค้าตรวจงาน เปิดจากลิงก์โดยไม่ล็อกอิน ต้องไม่มีเมนูของระบบ */
  if (BARE_PAGES.includes(pathname) || pathname.startsWith("/review/"))
    return <Fragment key={settingsKey}>{children}</Fragment>;

  return (
    /*
     * data-hydrating = หน้าวาดเสร็จแล้วแต่ตัวจับการกดยังไม่ติด (ประมาณ 1 วินาทีบนคอม นานกว่านั้นบนมือถือ)
     * ช่วงนี้ผู้ใช้กดปุ่มแล้วเงียบ ดูเหมือนระบบค้าง (ผู้ใช้แจ้ง 30 พ.ย. 2569)
     * จึงขึ้นแถบบางด้านบนและเปลี่ยนเคอร์เซอร์เป็น "กำลังทำงาน" ให้รู้ว่าต้องรอแค่ครู่เดียว
     */
    <div className="flex min-h-dvh" {...(hydrated ? {} : { "data-hydrating": "1" })}>
      {!hydrated && <span className="hydrate-bar" role="status" aria-label="กำลังเตรียมหน้า" />}
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-[70] focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-white"
      >
        ข้ามไปยังเนื้อหา
      </a>

      {/* ── แถบข้าง: สีแบรนด์ · มีเฉพาะจอกว้าง มือถือใช้ปุ่มเมนูกลมด้านบนแทน ── */}
      <aside
        className={[
          "app-side sidebar-skin z-50 flex-none flex-col rounded-none",
          newMobile ? "w-[236px]" : "w-[288px]",
          "md:sticky md:top-0 md:flex md:h-dvh md:translate-x-0",
          newMobile
            ? /* พนักงานเข้าเมนูจากปุ่มกลมด้านบน จอแคบจึงไม่มีแถบข้างเลย */
              "hidden"
            : [
                "fixed inset-y-0 left-0 flex transition-transform duration-200 ease-out",
                drawerOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full",
              ].join(" "),
        ].join(" ")}
        aria-label="เมนูหลัก"
      >
        {/* หัวแถบ — เวิร์ดมาร์กอย่างเดียวตามดีไซน์ บทบาทไปอยู่ในเมนูผู้ใช้มุมขวาบนแทน */}
        {newMobile ? (
          /* หัวแถบ — เวิร์ดมาร์กอย่างเดียวตามดีไซน์ · อยู่กึ่งกลางแถบซ้ายตามระบบต้นฉบับ (เดิมชิดซ้ายเกินไป) */
          <div className="flex flex-none items-center justify-center px-5 py-5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/maz-logo.png" alt="MAZ" className="h-[26px] w-auto" />
          </div>
        ) : (
          /* บทบาทอื่นคงหัวแถบแบบเดิม — ตัวย่อในกล่องแดง ชื่อระบบ และบทบาทที่ล็อกอินอยู่ */
          <div className="flex flex-none items-center gap-3 border-b border-sidebar-border px-5 py-4">
            <span className="grid size-11 flex-none place-items-center rounded-[14px] bg-primary text-base font-bold tracking-[0.04em] text-primary-foreground">
              M
            </span>
            <span className="min-w-0 flex-1 leading-tight">
              <b className="block truncate text-[17px] font-bold">ERP MAZ</b>
              <span className="block truncate text-[13px] text-muted-foreground">
                {roleLabel(role)}
              </span>
            </span>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="rounded-lg p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
              aria-label="ปิดเมนู"
            >
              <CloseIcon className="size-5" />
            </button>
          </div>
        )}

        <nav className="scroll-stable flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-4 py-4">
          {/* กลุ่มที่เมนูถูกปิดหมด (/admin/roles) ไม่ต้องขึ้นหัวข้อกลุ่มลอย ๆ */}
          {groups
            .map((group) => [group, items.filter((item) => item.group === group)] as const)
            .filter(([, list]) => list.length > 0)
            .map(([group, list]) => (
            <div key={group}>
              <p className="side-group first:pt-0">{group}</p>
              {list.map((item) => {
                const ItemIcon = ICONS[item.icon];
                /* หน้าที่มีเมนูของตัวเอง (เช่น /ot) ไฮไลต์เมนูนั้น ไม่ใช่เมนูแม่ที่ใช้ตอนกดย้อนกลับ
                   หน้าที่ไม่มีเมนูของตัวเอง (เช่น /leads/<รหัส>) จึงค่อยไฮไลต์เมนูแม่ (เจ้าของแจ้ง 6 ต.ค. 2569) */
                const active = ownMenu ? current?.href === item.href : (current?.parent ?? current?.href) === item.href;
                /* เมนูย่อยกางอยู่เป็นค่าตั้งต้น · กดชื่อเมนูที่เปิดอยู่ซ้ำ = หุบ กดอีกทีกางกลับ
                   (เจ้าของสั่ง 6 ต.ค. 2569 เอาปุ่มลูกศรออก) */
                const open = active && item.sub && !folded[item.href];
                return (
                  <Fragment key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      aria-expanded={item.sub ? Boolean(open) : undefined}
                      className={`side-link${active ? " on" : ""}`}
                      onClick={() =>
                        setFolded((v) =>
                          /* อยู่หน้านั้นอยู่แล้ว = สลับกาง/หุบ · มาจากหน้าอื่น = เข้าหน้านั้นแล้วกางให้ */
                          item.sub ? { ...v, [item.href]: active ? !v[item.href] : false } : v,
                        )
                      }
                    >
                      <ItemIcon className="size-[18px] shrink-0" />
                      <span className="truncate">{item.label}</span>
                      {/* ดีลใหม่ที่ฝ่ายบัญชียังไม่ได้เปิดดู (AC-BR-01) */}
                      {item.href === "/acc/billing" && <BillingNavDot />}
                    </Link>
                    {/* เมนูย่อยกางใต้เมนูแม่ที่เปิดอยู่ แทนแถบชิปเหนือเนื้อหา (ตามระบบต้นฉบับ) */}
                    {open && <SideSub items={item.sub!} pathname={pathname} />}
                  </Fragment>
                );
              })}
            </div>
          ))}
        </nav>

      </aside>

      {!newMobile && drawerOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={() => setDrawerOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* ── ฝั่งเนื้อหา ── */}
      <div className="flex min-w-0 flex-1 flex-col overflow-x-clip">
        {/* หน้าหลัก CEO บนมือถือไม่มีแถบบน — มีแต่คำทักทายกับการ์ดเมนู (ต้นแบบ ceo-home.html ซ่อน .tk-head) */}
        <header className={`app-top glass sticky top-0 z-30 flex h-[72px] items-center justify-between gap-4 rounded-none border-x-0 border-t-0 px-4 sm:px-6 ${pathname === tabHome.href ? "max-sm:hidden" : ""}`}>
          {/* จอใหญ่ — ชื่อหน้าและวันที่วันนี้ ตามดีไซน์ */}
          {!newMobile && (
            <div className="flex min-w-0 items-center gap-2.5 md:hidden">
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className="-ml-1 rounded-lg p-2 text-foreground hover:bg-muted"
                aria-label="เปิดเมนู"
              >
                <MenuIcon className="size-6" />
              </button>
              {/* ชื่อหน้าเป็นหัวเรื่องหลัก — โปรแกรมอ่านหน้าจอใช้ตัวนี้บอกว่ากำลังอยู่หน้าไหน (ตรวจ 7 ต.ค. 2569) */}
              <h1 className="truncate text-base font-semibold">{title}</h1>
            </div>
          )}

          <div className="hidden min-w-0 md:block">
            {/* เส้นทางของหน้า — บอกว่าอยู่ชั้นไหน ชื่อหน้าซ้ำกันข้ามเมนูได้ (รอบที่ 297) */}
            {/* หน้าที่บทบาทนี้เข้าไม่ได้ ไม่ต้องอ้างกลุ่มเมนูที่บทบาทนั้นไม่มี
                (ผู้บริหารเห็น "ของฉัน › การลา" ทั้งที่ไม่มีกลุ่มนี้ · รายงานปัญหา ME-P19) */}
            {!blocked && crumbs.length > 1 && (
              <nav aria-label="เส้นทางของหน้า" className="mb-0.5 flex items-center gap-1 text-[11.5px] text-muted-foreground">
                {crumbs.map((c, i) => (
                  <Fragment key={`${c.label}-${i}`}>
                    {i > 0 && <span aria-hidden="true">›</span>}
                    {c.href ? (
                      <Link href={c.href} className="truncate hover:text-primary hover:underline">
                        {c.label}
                      </Link>
                    ) : (
                      <span className="truncate">{c.label}</span>
                    )}
                  </Fragment>
                ))}
              </nav>
            )}
            <h1 className="truncate text-[19px] leading-tight font-bold">{title}</h1>
            {/*
              วันที่ขึ้นหลัง hydrate เท่านั้น (พบตอนตรวจงานพิมพ์ 12 ต.ค. 2569)
              หน้าเหล่านี้ถูก prerender ตอน build วันที่จึงถูกอบติดไปใน HTML
              พอเปิดใช้วันถัดไป ฝั่งเบราว์เซอร์ได้วันใหม่ ข้อความไม่ตรงกับของเซิร์ฟเวอร์
              React เลยทิ้ง HTML ของเซิร์ฟเวอร์แล้ววาดใหม่ทั้งก้อน (hydration error) ทุกหน้า
            */}
            <p className="mt-0.5 h-[18px] truncate text-[12.5px] text-muted-foreground">
              {hydrated && (
                <>
                  <b className="font-semibold text-primary">{weekdayOf(today)}</b> {thaiDate(today)}
                </>
              )}
            </p>
          </div>

          {/* มือถือ — ชื่อหน้าตัวหนังสือธรรมดา ผู้ใช้สั่ง 22 ก.ย. 2569 เอาปุ่มเมนูกลมสีแดงออก
              ไปหน้าอื่นกดแท็บ "หน้าหลัก" ที่แถบล่าง */}
          {newMobile && (
            /*
              หัวหน้าจอมือถือตามแบบ (m-*-head): ปุ่มย้อนกลับเป็นวงกลมขาวซ้าย ชื่อหน้าอยู่กลาง
              ขวาเว้นไว้ให้กระดิ่ง ทั้งสามช่องกว้างเท่ากัน ชื่อหน้าจึงอยู่กลางจริง
            */
            <div className="grid min-w-0 flex-1 grid-cols-[44px_minmax(0,1fr)_44px] items-center md:hidden">
              {/* มือถือ: ปุ่มนี้กลับ "หน้าหลัก" การ์ดเมนู (ผู้ใช้สั่ง 23 ก.ย. 2569)
                  ยกเว้นหน้าที่มีหน้าซ้อนอยู่ข้างใน (เช่นโปรไฟล์) ให้กลับทีละชั้นก่อน
                  จะได้ไม่ต้องมีปุ่มย้อนกลับสองอันในจอเดียว (เจ้าของสั่ง 1 ต.ค. 2569) */}
              <button
                type="button"
                aria-label="ย้อนกลับ"
                onClick={() => {
                  if (runMobileBack()) return;
                  router.push(backHref);
                }}
                className="grid size-11 flex-none place-items-center rounded-full bg-card text-foreground shadow-[0_1px_2px_rgba(120,20,35,.05),0_12px_28px_-18px_rgba(120,20,35,.3)] active:bg-muted"
              >
                <ChevronLeftIcon className="size-5" strokeWidth={2.4} />
              </button>
              <h1 className="truncate text-center text-[18px] leading-tight font-bold">{title}</h1>
              <span aria-hidden="true" />
            </div>
          )}

          {/* พนักงานย้ายกระดิ่งกับเมนูผู้ใช้ไปแถบล่าง จอแคบจึงไม่มีตรงนี้ */}
          {/* กระดิ่งอยู่มุมขวาบนทุกจอ (ผู้ใช้สั่ง 22 ก.ย. 2569 ย้ายออกจากแถบล่าง) · เมนูผู้ใช้บนมือถืออยู่แถบล่าง */}
          <div className="ml-auto flex flex-none items-center gap-[9px] max-md:-ml-11">
            <NotificationMenu />
            <span className={newMobile ? "hidden md:contents" : "contents"}>
              <UserMenu />
            </span>
          </div>
        </header>

        {/* แถบชิปเมนูย่อยเหลือเฉพาะมือถือ — จอคอมย้ายไปเป็นเมนูย่อยในแถบข้างแล้ว (ตามระบบต้นฉบับ) */}
        {current?.sub && (
          <div className="app-sub px-4 pt-[18px] sm:px-[30px] md:hidden">
            <SubNav items={current.sub} pathname={pathname} />
          </div>
        )}

        <main id="main" className="w-full min-w-0 flex-1 px-4 pt-[18px] pb-10 max-md:pb-[calc(94px+env(safe-area-inset-bottom))] sm:px-[30px]">
          {/* จอคอมไม่มีปุ่มย้อนกลับแล้ว (เจ้าของสั่ง 30 ก.ย. 2569) — กลับด้วยเมนูซ้ายหรือปุ่มของเบราว์เซอร์
              บนมือถือยังมีปุ่มวงกลมที่หัวจอเหมือนเดิม เพราะไม่มีเมนูซ้ายให้กด */}
          {trouble && (
            <div role="alert" className="mb-4 flex items-start gap-3 rounded-[14px] bg-[var(--destructive-soft)] px-4 py-3 text-[13px] text-destructive">
              <span className="min-w-0 flex-1 leading-relaxed">{troubleText(trouble)}</span>
              <button
                type="button"
                onClick={clearStorageTrouble}
                className="flex-none rounded-full px-2 py-1 text-[12.5px] font-semibold underline"
              >
                ปิด
              </button>
            </div>
          )}
          {blocked ? (
            /* ทุกบทบาทอยู่ในหน้าของตัวเองเท่านั้น — ลิงก์เก่าหรือพิมพ์ที่อยู่เองก็เข้าหน้าของบทบาทอื่นไม่ได้ */
            <section className="glass mx-auto mt-10 max-w-[520px] rounded-[16px] px-6 py-12 text-center">
              <h1 className="text-lg font-bold">
                {missing ? "ไม่พบหน้านี้" : `หน้านี้ไม่ได้อยู่ในเมนูของ${roleLabel(role)}`}
              </h1>
              <p className="mt-2 text-[13.5px] text-muted-foreground">
                {missing
                  ? "ที่อยู่นี้ไม่มีอยู่ในระบบ ลองตรวจตัวสะกดของลิงก์ หรือกลับไปเริ่มจากเมนู"
                  : "แต่ละบทบาทเปิดได้เฉพาะหน้าในเมนูของตัวเอง หรือผู้ดูแลระบบปิดเมนูนี้ไว้"}
              </p>
              {items[0] && (
                <Link href={items[0].href} className="btn solid btn-solid mt-5 inline-flex">
                  กลับไปหน้า{items[0].label}
                </Link>
              )}
            </section>
          ) : (
            <Fragment key={settingsKey}>{children}</Fragment>
          )}
        </main>
      </div>

      {/* ── เมนูล่างบนมือถือ — หน้าตาต่างกันตามบทบาท ── */}
      <nav
        className="botnav glass"
        aria-label="เมนูลัด"
        /* บางบทบาทไม่มีแดชบอร์ด ช่องเมนูจึงเหลือสี่ — แบ่งคอลัมน์ตามจำนวนจริง ไม่ให้เหลือช่องว่าง */
        /* ช่องที่ไม่ได้เลือกอะไรไว้จะไม่ขึ้น — แบ่งคอลัมน์ตามจำนวนช่องที่มีจริง ไม่ให้เหลือที่ว่าง */
        style={
          newMobile
            ? { gridTemplateColumns: `repeat(${botSlots.filter(Boolean).length + (tabPunch ? 1 : 0)}, 1fr)` }
            : undefined
        }
      >
        {newMobile ? (
          /*
            ตามแบบมือถือ: หน้าหลัก · แดชบอร์ด · ลงเวลา (ปุ่มกลาง) · การลา · โปรไฟล์
            ลงเวลาอยู่ตรงกลางเป็นปุ่มกลมยกนูน เพราะเป็นสิ่งที่ทุกคนกดทุกวัน
          */
          <>
            {/* ซ้ายสองช่อง · ปุ่มกลางลงเวลา · ขวาสองช่อง — ช่องว่างข้ามไปเลย */}
            {botSlots.slice(0, 2).map((href, i) => (
              <BotTab key={`l${i}-${href}`} href={href} items={items} role={role} pathname={pathname} />
            ))}
            {tabPunch && (
              <Link href={tabPunch.href} className="bn-mid" aria-label="ลงเวลา">
                {/* ต้นแบบ home-sales.html ไม่มีคำใต้ปุ่มกลาง มีแต่วงกลม — ชื่อหน้าอยู่ที่ aria-label แล้ว */}
                <i>
                  <ClockIcon className="size-[26px]" strokeWidth={2.3} />
                </i>
              </Link>
            )}
            {botSlots.slice(2).map((href, i) => (
              <BotTab key={`r${i}-${href}`} href={href} items={items} role={role} pathname={pathname} />
            ))}
          </>
        ) : (
          /* บทบาทอื่นคงของเดิม — สี่หน้าที่เข้าบ่อย ที่เหลือกด "อื่นๆ" เปิดลิ้นชัก */
          <>
            {bottomNav(role, access, route, empType).map((item) => {
              const ItemIcon = ICONS[item.icon];
              const active = (current?.parent ?? current?.href) === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={active ? "on" : undefined}
                >
                  <ItemIcon className="size-[21px]" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
            <button type="button" onClick={() => setDrawerOpen(true)} aria-label="เมนูทั้งหมด">
              <MenuIcon className="size-[21px]" />
              <span>อื่นๆ</span>
            </button>
          </>
        )}
      </nav>
    </div>
  );
}

/*
 * หนึ่งช่องในแถบเมนูล่าง — ชื่อกับไอคอนอ่านจากเมนูของบทบาทเอง
 * ช่องว่าง (ยังไม่ได้เลือก) ไม่ขึ้นอะไรเลย
 */
function BotTab({
  href,
  items,
  role,
  pathname,
}: {
  href: string;
  items: NavItem[];
  role: Role;
  pathname: string;
}) {
  if (!href) return null;
  const found = botnavChoices(items, role).find((c) => c.href === href);
  if (!found) return null;
  const Icon = ICONS[found.icon] ?? HomeIcon;
  const on = pathname === href;
  return (
    <Link href={href} aria-current={on ? "page" : undefined} className={on ? "on" : undefined}>
      <Icon className="size-[22px]" />
      <span>{found.label}</span>
    </Link>
  );
}
