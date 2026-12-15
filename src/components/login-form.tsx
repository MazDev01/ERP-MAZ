"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccountLocked, type LockReason } from "./account-locked";
import { LoginScene } from "./login-scene";
import "@/styles/login.css";
import { DownloadIcon } from "./icons";
import { setStaffEmployee, staffEmployeeId, staffLabel, staffTeam } from "@/lib/staff-identity";
import { HR_EMPTYPE } from "@/lib/hr-data";
import { Select } from "./ui";
import { homeOf, navItems } from "@/lib/nav";
import { accountKey, accountOf, markLogin } from "@/lib/accounts";
import { useHr } from "@/lib/hr-store";
import { accountRoles } from "@/lib/hr-data";
import { bkkStamp } from "@/lib/format";
import { ROLES, setRole, useRole, type Role } from "@/lib/role";
import { signIn } from "@/lib/local-data";
import { hasBackend } from "@/lib/supabase/env";
import { settings } from "@/lib/system-settings";
import { useHydrated } from "@/lib/pwa";

/** ผิดครบกี่ครั้งจึงระงับบัญชี — ยืนยันกับฝ่ายบุคคล (ต้นแบบ login.html MAX_TRIES) */
const MAX_TRIES = 5;

/** ชื่อผู้ใช้ที่จดจำไว้บนเครื่องนี้ — ไม่เก็บรหัสผ่าน */
const REMEMBER_KEY = "maz-erp.remember-user.v1";
/**
 * รหัสผ่านของโหมดเดโม (ไม่มีหลังบ้าน) — อ่านจาก env ไม่เขียนลงโค้ด
 *
 * เดิมเขียนค่าไว้ตรง ๆ ในไฟล์นี้ รหัสจึงติดไปใน bundle ที่ใครเปิดดูจากเบราว์เซอร์ก็อ่านได้
 * (ด่านก่อนเปิดใช้จริง ข้อ 3 · ตั๋ว #27) ของจริงเข้าทาง /api/login เส้นทางนี้ไม่ถูกเรียก
 * อยากเล่นโหมดเดโมในเครื่อง ให้ตั้ง NEXT_PUBLIC_DEMO_PASSWORD ใน .env.local เอง
 * ไม่ตั้ง = เข้าโหมดเดโมไม่ได้เลย (ไม่ใช่เข้าได้ด้วยรหัสว่าง)
 */
const DEMO_PASSWORD = process.env.NEXT_PUBLIC_DEMO_PASSWORD ?? "";
const MSG_USER = "กรอกชื่อผู้ใช้ที่ฝ่ายบุคคลกำหนดให้";
const MSG_PASS = "กรอกรหัสผ่าน";
const MSG_IDLE = "ออกจากระบบอัตโนมัติเพราะไม่ได้ใช้งานนาน เข้าสู่ระบบอีกครั้ง";

/* ชื่อผู้ใช้สองตัวนี้เอาไว้ดูหน้าจอบัญชีถูกระงับโดยไม่ต้องรอหลังบ้าน
   TODO: ให้เซิร์ฟเวอร์เป็นคนบอกสถานะบัญชีเมื่อต่อ auth แล้ว */
const DEMO_LOCK: Record<string, LockReason> = {
  locked: "attempts",
  suspended: "admin",
};

/* หน้าแรกหลังล็อกอิน — ทุกบทบาทที่ตอกบัตรได้เข้าหน้า "เวลาทำงาน" ก่อนเสมอ ทั้งคอมและมือถือ
   (ผู้ใช้สั่ง 22 ก.ย. 2569 "คลิกเข้าครั้งแรกต้องเด้งหน้านี้" — ตอกบัตรก่อนเริ่มงาน)
   CEO กับผู้ดูแลระบบไม่มีหน้าเวลาทำงาน — มือถือ CEO เข้าหน้าหลัก คอมเข้าเมนูแรก */
function homeAfterLogin(r: Role) {
  const items = navItems(r);
  /* มือถือเข้าหน้าหลักการ์ดเมนูก่อนทุกบทบาท (ผู้ใช้สั่ง 22 ก.ย. 2569 ทับกติกาเดิมเฉพาะบนมือถือ)
     ตอกบัตรกดจากการ์ด "เวลาทำงาน" */
  const phone = window.matchMedia?.("(max-width:640px)").matches;
  if (phone) return homeOf(r, undefined, undefined, true);
  if (items.some((i) => i.href === "/")) return "/";
  return items[0]?.href ?? homeOf(r);
}

export function LoginForm() {
  /* ค่าที่ผู้ใช้พิมพ์เอง — null คือยังไม่แตะ ให้ใช้ชื่อที่จดจำไว้บนเครื่องนี้แทน */
  const [typedUser, setTypedUser] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  /* กล่องช่วยเหลือ "ลืมรหัสผ่าน?" — ระบบไม่มีการตั้งรหัสเอง ฝ่ายบุคคลตั้งให้ (ACT-P04) */
  const [askReset, setAskReset] = useState(false);
  const [busy, setBusy] = useState(false);
  /* เบอร์ติดต่อมาจากค่าตั้งค่าบริษัท ไม่เขียนตายตัวในโค้ด (ACT-P04 · ACT-P14 ข้อ 3) */
  const hrPhone = settings().company.phone.split(",")[0]?.trim() ?? "";
  /* ช่วงก่อน hydrate ปุ่มยังไม่มีใครรับคลิก — ฉากสามมิติทำให้ช่วงนี้ยาวขึ้น
     เจอจริง 30 พ.ย. 2569: กดเข้าสู่ระบบแล้วเงียบ ไม่มีอะไรเกิดขึ้น ไม่มีข้อความบอก
     จึงให้ปุ่มขึ้นว่ากำลังเตรียมไว้ก่อน แล้วกดได้เมื่อพร้อมจริง */

  const [locked, setLocked] = useState<LockReason | null>(null);
  /* สถานะช่องตามต้นแบบ — ช่องแดงพร้อมข้อความใต้ช่อง ข้อความผิดคู่อยู่ใต้ช่องรหัสผ่านช่องเดียว */
  const [badUser, setBadUser] = useState(false);
  const [badPass, setBadPass] = useState(false);
  const [credError, setCredError] = useState("");
  /*
   * ถูกตัดเซสชันเพราะทิ้งหน้าจอไว้นาน (ด่านก่อนเปิดใช้จริง ข้อ 7)
   * เปลือกหน้าจอพามาที่ /login?idle=1 — ต้องบอกเหตุ ไม่งั้นผู้ใช้คิดว่าระบบเด้งออกเอง
   * อ่านจาก window.location แทน useSearchParams เพื่อไม่ต้องหุ้ม Suspense ทั้งหน้า
   */
  const [idleOut, setIdleOut] = useState(false);
  useEffect(() => {
    try {
      setIdleOut(new URLSearchParams(window.location.search).get("idle") === "1");
    } catch {
      setIdleOut(false);
    }
  }, []);
  const [fails, setFails] = useState(0);
  /*
   * จดจำอุปกรณ์ (Full Proposal · M11) — เครื่องที่ติ๊กไว้จะเติมชื่อผู้ใช้ให้เองครั้งหน้า
   * เก็บแค่ชื่อผู้ใช้ ไม่เก็บรหัสผ่าน
   * อ่านผ่าน useSyncExternalStore เพราะฝั่งเซิร์ฟเวอร์ไม่มี localStorage — ให้ค่าว่างไปก่อนแล้วค่อยตรงกันตอน hydrate
   */
  const savedUser = useSyncExternalStore(
    () => () => {},
    () => {
      try {
        return localStorage.getItem(REMEMBER_KEY) ?? "";
      } catch {
        /* โหมดส่วนตัวหรือปิดที่เก็บข้อมูลไว้ — ถือว่าไม่เคยจดจำ */
        return "";
      }
    },
    () => "",
  );
  const username = typedUser ?? savedUser;
  const [typedRemember, setTypedRemember] = useState<boolean | null>(null);
  const remember = typedRemember ?? Boolean(savedUser);

  function keepDevice(user: string) {
    try {
      if (remember && user) localStorage.setItem(REMEMBER_KEY, user);
      else localStorage.removeItem(REMEMBER_KEY);
    } catch {
      /* เก็บไม่ได้ก็ไม่เป็นไร ไม่ใช่ส่วนที่ทำให้เข้าระบบไม่ได้ */
    }
  }
  /*
   * ผิดครบ MAX_TRIES ครั้ง — ปุ่มกลายเป็น "บัญชีถูกระงับ" กรอกต่อไม่ได้ (ต้นแบบ lockAccount)
   *
   * เฉพาะโหมดเดโมที่ยังไม่ต่อหลังบ้าน ของจริงบัญชีไม่ถูกระงับจากการใส่รหัสผิดแล้ว
   * (รอบที่ 274 · SEC-05 เปลี่ยนเป็นล็อกชั่วคราว) ถ้าปล่อยให้แช่แข็งตรงนี้ด้วย
   * คนที่พิมพ์ผิดห้าครั้งจะเข้าระบบไม่ได้ทั้งที่ฝั่งเซิร์ฟเวอร์ปล่อยให้ลองแล้ว
   */
  const frozen = !hasBackend && fails >= MAX_TRIES;
  /* พร้อมรับคลิกเมื่อ React ผูกตัวจัดการเสร็จแล้วเท่านั้น */
  const ready = useHydrated();
  const waiting = busy || !ready;

  const userRef = useRef<HTMLInputElement>(null);
  const passRef = useRef<HTMLInputElement>(null);

  /* ยังไม่มี auth จริง บทบาทจึงเป็นสิ่งที่ผู้ใช้เลือกเองตรงนี้
     ตั้งค่าจากที่เลือกไว้ครั้งก่อน จะได้ไม่ต้องเลือกซ้ำทุกครั้ง */
  const savedRole = useRole();
  const hr = useHr();
  const [role, setPick] = useState<Role>(savedRole);
  /* พนักงานมีหลายตำแหน่ง จึงต้องเลือกด้วยว่าจะเข้าเป็นใคร (เจ้าของสั่ง 29 ก.ย. 2569) */
  const [who, setWho] = useState(() => staffEmployeeId());
  /* ทางเข้าแบบทดลองงาน — หยิบคนแรกที่ยังทำงานอยู่จากทะเบียนจริง
     ไม่ตั้งรหัสพนักงานตายตัว เพราะฝ่ายบุคคลเพิ่มหรือเปลี่ยนคนได้
     ฝึกงานไม่อยู่ในนี้แล้ว เพราะมีบทบาท "นักศึกษาฝึกงาน" ของตัวเองตั้งแต่ 6 ต.ค. 2569 */
  const demoTypes = (["probat"] as const)
    .map((type) => {
      const e = hr.emp.find((x) => x.type === type && x.status === "active" && staffTeam().some((t) => t.id === x.id));
      return e
        ? { id: e.id, name: e.name, label: HR_EMPTYPE[type].label, en: "Probation" }
        : null;
    })
    .filter((x) => x !== null);

  function edit(which: "user" | "pass", v: string) {
    if (which === "user") {
      setTypedUser(v);
      setBadUser(false);
    } else {
      setPassword(v);
      setBadPass(false);
    }
    if (!frozen) setCredError("");
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || frozen) return;
    const user = username.trim();
    /* ไม่กรอกอะไรเลย = เข้าด้วยบทบาทที่เลือกทันที ไม่ต้องใช้รหัส (ผู้ใช้สั่ง 22 ก.ย. 2569 · ยังไม่มีหลังบ้าน)
       กรอกชื่อผู้ใช้เมื่อไร ตรวจรหัสผ่านและนับครั้งที่ผิดตามต้นแบบ login.html

       ต่อฐานข้อมูลแล้วทางนี้ใช้ไม่ได้ — ไม่มีรหัสก็ไม่มี session จริง
       พาไปหน้าแรกก็ถูกเด้งกลับมาที่ /login ทันที แล้วปุ่มหมุนค้างเพราะไม่มีใครปิด busy
       (เจอจริง 17 พ.ย. 2569) · จึงให้ขึ้นข้อความบอกว่าต้องกรอกอะไรแทน */
    if (!user && !password && !hasBackend) {
      /* บัญชีเก็บตามคน — พนักงานใช้รหัสของคนที่เลือกไว้ในดรอปดาวน์ */
      const key = accountKey(role, who);
      const account = accountOf(key);
      if (account.suspended) return setLocked("admin");
      if (role === "staff") setStaffEmployee(who);
      setRole(role);
      signIn();
      keepDevice("");
      markLogin(key, bkkStamp());
      setBusy(true);
      /* ไม่ถามตั้งรหัสผ่านใหม่ เพราะทางนี้ไม่ได้ใช้รหัสผ่านเลย */
      /* โหลดหน้าใหม่ทั้งหน้า เพื่อให้ทุกอย่างเริ่มจากของคนที่เพิ่งเข้าระบบ (ATT-P06) */
      window.location.assign(homeAfterLogin(role));
      return;
    }
    /* ช่องว่างขึ้นแดงพร้อมข้อความ แล้วพาเคอร์เซอร์ไปช่องแรกที่ว่าง */
    const noUser = !user;
    const noPass = !password;
    if (noUser || noPass) {
      setBadUser(noUser);
      setBadPass(noPass);
      setCredError("");
      (noUser ? userRef : passRef).current?.focus();
      return;
    }
    /* ชื่อทดสอบของหน้าจอบัญชีถูกระงับ ใช้ได้เฉพาะโหมดไม่มีหลังบ้าน
       ต่อฐานข้อมูลแล้วสถานะบัญชีต้องมาจากเซิร์ฟเวอร์ (รายงานปัญหา ACT-P14 ข้อ 2) */
    if (!hasBackend) {
      const demo = DEMO_LOCK[user.toLowerCase()];
      if (demo) return setLocked(demo);
    }

    /*
     * ต่อฐานข้อมูลแล้ว — ล็อกอินของจริง ให้ฝั่งเซิร์ฟเวอร์เป็นคนตรวจรหัสและนับครั้งที่ผิด
     * ชื่อผู้ใช้เป็นอักษรไทยได้ จึงหาอีเมลแฝงจากรหัสพนักงานที่ฝั่งนั้น (api/login)
     * ยังไม่ต่อก็เดินทางเดโมด้านล่างเหมือนเดิม จะได้เปิดดูหน้าจอได้โดยไม่ต้องมีฐานข้อมูล
     */
    if (hasBackend) {
      setBusy(true);
      void (async () => {
        let res: { ok?: boolean; reason?: string; roles?: Role[]; mustChange?: boolean; retryAfter?: number } = {};
        try {
          const r = await fetch("/api/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: user, password }),
          });
          res = await r.json();
        } catch {
          res = { ok: false, reason: "offline" };
        }
        setBusy(false);

        if (res.reason === "suspended") return setLocked("admin");
        /*
         * ต้องรอก่อนลองใหม่ — มาจากสองทาง ทั้งระบบยืนยันตัวตนจำกัดจำนวนครั้ง (รอบที่ 249)
         * และการล็อกชั่วคราวเมื่อใส่รหัสผิดบ่อย (รอบที่ 274 · SEC-05)
         * ไม่บอกว่าเป็นทางไหน เพราะจะกลายเป็นตัวบอกว่าชื่อผู้ใช้นี้มีอยู่จริง
         */
        if (res.reason === "too_many") {
          setPassword("");
          const sec = Math.max(0, Math.ceil(res.retryAfter ?? 0));
          const wait =
            sec <= 0 ? "สักครู่" : sec < 60 ? `อีก ${sec} วินาที` : `อีก ${Math.ceil(sec / 60)} นาที`;
          return setCredError(`ลองเข้าระบบถี่เกินไป รอ${wait}แล้วลองใหม่อีกครั้ง`);
        }
        if (!res.ok) {
          const n = fails + 1;
          setFails(n);
          setPassword("");
          setBadUser(true);
          setBadPass(true);
          /*
           * ไม่บอกว่าเหลืออีกกี่ครั้งก่อนบัญชีถูกระงับอีกแล้ว
           * เพราะบัญชีไม่ถูกระงับจากการใส่รหัสผิดแล้ว (รอบที่ 274 · SEC-05
           * เปลี่ยนเป็นล็อกชั่วคราว เพื่อไม่ให้ใครยิงรหัสผิดปิดบัญชีคนอื่นได้)
           * และข้อความนั้นยังเป็นตัวยืนยันให้คนเดารู้ว่าชื่อผู้ใช้นี้มีอยู่จริง
           */
          setCredError(
            res.reason === "offline"
              ? "ต่อฐานข้อมูลไม่ได้ ลองใหม่อีกครั้ง"
              : "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง",
          );
          passRef.current?.focus();
          return;
        }

        /* บทบาทมาจากบัญชีในฐานข้อมูล ไม่ใช่การ์ดที่เลือกบนหน้าจอ */
        const roles = (res.roles ?? []) as Role[];
        const r: Role = roles.length && !roles.includes(role) ? roles[0] : role;
        setFails(0);
        setRole(r);
        signIn();
        keepDevice(user);
        setBusy(true);
        window.location.assign(res.mustChange ? "/set-password" : homeAfterLogin(r));
      })();
      return;
    }

    setBusy(true);
    setTimeout(() => {
      setBusy(false);
      if (!DEMO_PASSWORD || password !== DEMO_PASSWORD) {
        /* ผิดเป็นคู่ ไม่บอกว่าช่องไหนผิด — ข้อความเดียวใต้ช่องรหัสผ่าน */
        const n = fails + 1;
        setFails(n);
        setPassword("");
        setBadUser(true);
        setBadPass(true);
        if (n >= MAX_TRIES) {
          setCredError("บัญชีถูกระงับการใช้งาน กรุณาติดต่อฝ่ายบุคคล");
          return;
        }
        const left = MAX_TRIES - n;
        setCredError(
          `ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง${left <= 2 ? ` — เหลืออีก ${left} ครั้งก่อนบัญชีถูกระงับ` : ""}`,
        );
        passRef.current?.focus();
        return;
      }

      /* ชื่อผู้ใช้ที่ HR สร้างให้ (/hr/accounts) บอกบทบาทของคนนั้น — การ์ดที่เลือกไว้ต้องเป็นบทบาทของเขา
         ไม่งั้นใช้บทบาทแรกของบัญชี · ชื่อที่ไม่อยู่ในทะเบียน (เดโม) ใช้การ์ดที่เลือก */
      const person = hr.emp.find((x) => x.account && x.account.user === user);
      if (person?.account?.status === "suspended") return setLocked("admin");
      const roles = accountRoles(person?.account);
      const r: Role = roles.length && !roles.includes(role) ? roles[0] : role;
      const key = person?.id ?? accountKey(r, who);
      const account = accountOf(key);
      if (!person && account.suspended) return setLocked("admin");
      const mustReset = person ? Boolean(person.account?.mustChange) : account.mustResetPassword;
      setFails(0);
      /* เข้าด้วยชื่อผู้ใช้จริง — คนในทะเบียนใช้รหัสพนักงานของเขา ไม่ใช่ตัวเลือกในดรอปดาวน์ */
      if (r === "staff") setStaffEmployee(person?.id ?? who);
      setRole(r);
      signIn();
      keepDevice(user);
      markLogin(key, bkkStamp());
      setBusy(true);
      window.location.assign(mustReset ? "/set-password" : homeAfterLogin(r));
    }, 1600);
  }

  return (
    /*
     * โครงหน้าตามไฟล์ตัวอย่าง login-3d-redwhite.html (เจ้าของสั่ง 24 ก.ย. 2569)
     * ซ้ายเป็นแผงแดงไล่เฉดพร้อมภาพ 3 มิติ ขวาเป็นแผ่นขาวมุมโค้งที่วางฟอร์ม
     * จอเล็กแถบแดงขึ้นไปอยู่ด้านบน แล้วแผ่นขาวเลื่อนขึ้นมาทับครึ่งล่าง
     */
    <main className="login-stage">
      <div className="login-card">
        <div className="login-brand">
          {/* เวิร์ดมาร์กสีขาวสำหรับพื้นแดง — โลโก้ไฟล์จริงเป็นสีแดง ใช้บนพื้นนี้ไม่ได้ */}
          <svg viewBox="60 115 1560 410" className="h-[38px] w-auto" role="img" aria-label="MAZ">
            <g fill="none" stroke="#ffffff" strokeWidth="80" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="115,470 115,170 335,355 555,170 555,470" />
              <polyline points="670,470 885,170 1105,470" />
              <polyline points="1215,170 1565,170 1215,470 1565,470" />
            </g>
          </svg>
          <p>งานขาย งานโครงการ และงานบุคคล อยู่ในระบบเดียวกัน</p>
        </div>

        <LoginScene className="login-canvas" />

        <section className="login-sheet">
          <div className="login-body">
          {locked ? (
            <AccountLocked reason={locked} onBack={() => setLocked(null)} />
          ) : (
            <>
          {/*
           * ดรอปดาวน์ "Sign in as" ถูกถอดออก (เจ้าของสั่ง 11 ธ.ค. 2569)
           *
           * บทบาทมาจากตำแหน่งงานในทะเบียนพนักงาน ไม่ใช่สิ่งที่คนเข้าระบบเลือกเอง
           * ของเดิมถามก่อนเข้าทั้งที่ตอบไปก็ไม่มีผล — ฐานข้อมูลส่งบทบาทจริงกลับมาอยู่ดี
           * คนที่มีสองบทบาทไม่เสียอะไร เพราะเมนูรวมของทั้งสองฝ่ายให้แล้ว (navGroupsOf รับทั้งชุด)
           * ยังเก็บ RolePicker ไว้ใช้ในโหมดไม่มีหลังบ้าน ซึ่งไม่มีบัญชีให้ถามบทบาทจาก
           */}
          {!hasBackend && (
            <div className="mb-2 flex justify-end">
              <RolePicker
                value={role}
                who={who}
                demos={demoTypes}
                onChange={(r) => {
                  setPick(r);
                  if (r === "staff" && demoTypes.some((d) => d.id === who)) {
                    /* กลับไปเป็นพนักงานประจำคนแรก ไม่ค้างอยู่ที่คนทดลองงาน/ฝึกงานที่เพิ่งเลือก */
                    const normal = staffTeam().find((e) => !demoTypes.some((d) => d.id === e.id));
                    if (normal) setWho(normal.id);
                  }
                }}
                onDemo={(id) => {
                  setPick("staff");
                  setWho(id);
                }}
              />
            </div>
          )}
          {/* โลโก้กับฟอร์มกว้างไม่เกิน 360px และอยู่กลางแผ่นขาวในแนวตั้ง ตามไฟล์ตัวอย่าง (form width:min(360px,42%) · top:50%)
              ผู้ใช้สั่ง 2 ต.ค. 2569: ช่องยาวเกินไป และชิดโลโก้เกินไป */}
          <div className="lg-center">
          {/* เวิร์ดมาร์กสีแดงสูง 46px ตามไฟล์ตัวอย่าง (.logo) — รูปเดียวกับโลโก้ขาวบนแผงแดง */}
          <svg viewBox="60 115 1560 410" className="mx-auto block h-[46px] w-auto" role="img" aria-label="MAZ">
            <g fill="none" stroke="var(--primary)" strokeWidth="70" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="115,470 115,170 335,355 555,170 555,470" />
              <polyline points="670,470 885,170 1105,470" />
              <polyline points="1215,170 1565,170 1215,470 1565,470" />
            </g>
          </svg>
          {/* หัวเรื่องของหน้า — โลโก้เป็นรูป โปรแกรมอ่านหน้าจอจึงต้องมีข้อความบอกว่าหน้านี้คือหน้าอะไร */}
          <h1 className="mt-2.5 mb-9 text-center text-[13.5px] font-normal text-muted-foreground">
            เข้าสู่ระบบเพื่อใช้งาน ERP MAZ
          </h1>

          {/*
            บทบาท "พนักงาน" มีหลายตำแหน่ง (SA · Dev · Graphic · Content · Website · Media · BD)
            เลือกได้ว่าเข้าเป็นใคร งานที่ได้รับกับตารางงานจะเป็นของคนนั้น (เจ้าของสั่ง 29 ก.ย. 2569)

            มีเฉพาะโหมดไม่มีหลังบ้าน — รายชื่อมาจากข้อมูลตัวอย่าง (HR_EMP) ต่อฐานข้อมูลแล้ว
            ระบบรู้เองว่าใครเข้าระบบจากชื่อผู้ใช้ ช่องนี้จึงเป็นของปลอมที่ทำให้เข้าใจผิด
            (รายงานปัญหา ACT-P14 ข้อ 1)
          */}
          {!hasBackend && role === "staff" && (
            <div className="mb-5">
              <label htmlFor="staff-who" className="mb-1.5 block text-[13px] font-medium text-muted-foreground">
                เข้าเป็นใครในทีม
              </label>
              <Select id="staff-who" value={who} onChange={(e) => setWho(e.target.value)} className="h-[46px] rounded-[12px]">
                {staffTeam().map((e) => (
                  <option key={e.id} value={e.id}>
                    {staffLabel(e)}
                  </option>
                ))}
              </Select>
            </div>
          )}

          {/* ช่องกรอกและปุ่มตามไฟล์ตัวอย่างทุกค่า (ผู้ใช้สั่ง 2 ต.ค. 2569) — เส้นใต้อย่างเดียว ไม่มีกรอบ ไม่มีไอคอน · styles/login.css */}
          <form onSubmit={submit} noValidate className="lg-form">
            <div className="lg-field">
              <div className={`lg-control${badUser ? " bad" : ""}`}>
                <input
                  ref={userRef}
                  value={username}
                  /* ตาม mockup (.locked .field input): ช่องไม่ถูกปิด แต่เป็นสีจางและคลิกไม่ได้ */
                  className={frozen ? "pointer-events-none" : undefined}
                  style={frozen ? { color: "var(--muted-foreground)" } : undefined}
                  onChange={(e) => edit("user", e.target.value)}
                  autoComplete="username"
                  placeholder="ชื่อผู้ใช้"
                  aria-label="ชื่อผู้ใช้"
                  aria-invalid={badUser}
                  aria-describedby="m-user"
                />
              </div>
              {/* ผิดเป็นคู่ไม่บอกช่องชื่อผู้ใช้ ข้อความไปอยู่ใต้ช่องรหัสผ่านช่องเดียว */}
              <p id="m-user" className="lg-err" aria-live="polite">
                {badUser && !credError ? MSG_USER : ""}
              </p>
            </div>

            <div className="lg-field">
              <div className={`lg-control${badPass ? " bad" : ""}`}>
                <input
                  ref={passRef}
                  type={show ? "text" : "password"}
                  value={password}
                  className={frozen ? "pointer-events-none" : undefined}
                  style={frozen ? { color: "var(--muted-foreground)" } : undefined}
                  onChange={(e) => edit("pass", e.target.value)}
                  autoComplete="current-password"
                  placeholder="รหัสผ่าน"
                  aria-label="รหัสผ่าน"
                  aria-invalid={badPass}
                  aria-describedby="m-pass"
                />
                {!frozen && (
                  <button
                    type="button"
                    onClick={() => {
                      setShow((v) => !v);
                      passRef.current?.focus();
                    }}
                    aria-label={show ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน"}
                    aria-pressed={show}
                    className="lg-eye"
                  >
                    {/* ไอคอนตาตามไฟล์ตัวอย่าง — มีเส้นขีดทับตอนซ่อนรหัสผ่าน */}
                    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                      <path d="M1.5 10C4 5 7 3.5 10 3.5S16 5 18.5 10C16 15 13 16.5 10 16.5S4 15 1.5 10Z" fill="none" stroke="currentColor" strokeWidth="1.5" />
                      <circle cx="10" cy="10" r="2.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
                      {!show && <path d="M3 17 17 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}
                    </svg>
                  </button>
                )}
              </div>
              <p id="m-pass" className="lg-err" aria-live="polite">
                {credError || (badPass ? MSG_PASS : "") || (idleOut ? MSG_IDLE : "")}
              </p>
            </div>

            {/* จดจำอุปกรณ์กับลืมรหัสผ่าน — ไม่มีในไฟล์ตัวอย่าง แต่เป็นงานจริงของระบบ จึงรวมไว้แถวเดียวให้ฟอร์มสั้นเท่าเดิม */}
            <div className="-mt-2 flex items-center justify-between gap-3">
              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-muted-foreground">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setTypedRemember(e.target.checked)}
                  className="size-4 accent-[var(--primary)]"
                />
                จดจำอุปกรณ์นี้
              </label>
              {/*
                * ระบบนี้ไม่มีการตั้งรหัสใหม่ด้วยตัวเอง (ไม่มีอีเมลยืนยัน) ฝ่ายบุคคลเป็นคนตั้งให้
                * ของเดิมลิงก์ไป /set-password ซึ่งใช้ได้เฉพาะคนที่ยังเข้าระบบอยู่
                * คนที่ลืมรหัสจริงจึงเจอ "เซสชันหมดอายุ" แล้วไปต่อไม่ได้ (รายงานปัญหา ACT-P04)
                */}
              <button
                type="button"
                onClick={() => setAskReset((v) => !v)}
                aria-expanded={askReset}
                className="-mr-2 inline-flex min-h-[44px] items-center px-2 text-[13px] text-muted-foreground hover:text-primary"
              >
                ลืมรหัสผ่าน?
              </button>
            </div>
            {askReset && (
              <p role="status" className="-mt-1 rounded-xl bg-accent px-3.5 py-3 text-[12.5px] leading-[1.7] text-primary">
                ฝ่ายบุคคลเป็นคนตั้งรหัสผ่านใหม่ให้ — แจ้งชื่อผู้ใช้ของคุณกับฝ่ายบุคคล
                แล้วเข้าสู่ระบบด้วยรหัสชั่วคราวที่ได้มา ระบบจะให้ตั้งรหัสใหม่เองทันที
                {hrPhone ? (
                  <>
                    {" · โทร "}
                    <a href={`tel:${hrPhone.replace(/[^0-9+]/g, "")}`} className="font-semibold underline">
                      {hrPhone}
                    </a>
                  </>
                ) : null}
              </p>
            )}

            <button
              type="submit"
              disabled={waiting || frozen}
              className="lg-primary"
              aria-busy={waiting || undefined}
              aria-label={busy ? "กำลังเข้าสู่ระบบ" : ready ? undefined : "กำลังเตรียมหน้าเข้าสู่ระบบ"}
            >
              {frozen ? "บัญชีถูกระงับ" : waiting ? "" : "เข้าสู่ระบบ"}
              {waiting && (
                <span
                  className="block size-[21px] animate-spin rounded-full border-[2.5px] border-white/30 border-t-white"
                  aria-hidden="true"
                />
              )}
            </button>
          </form>

          {/* ทางติดตั้งลงหน้าจอโฮม (PWA ของเรา) — ไม่มีในต้นแบบ แต่เป็นทางเข้าเดียวของหน้า /install */}
          <Link
            href="/install"
            className="mt-4 flex min-h-[44px] items-center justify-center gap-1.5 py-2 text-[12.5px] font-medium text-muted-foreground hover:text-primary"
          >
            <DownloadIcon className="size-4" />
            ติดตั้งลงหน้าจอโฮม
          </Link>
          </div>

            </>
          )}
          </div>
        </section>
      </div>
    </main>
  );
}

/** ดรอปดาวน์เลือกบทบาท — ชื่ออังกฤษเป็นหลัก ไทยกำกับ ตามการ์ดเดิม */
type DemoType = { id: string; name: string; label: string; en: string };

function RolePicker({
  value,
  who,
  demos,
  onChange,
  onDemo,
}: {
  value: Role;
  who: string;
  demos: DemoType[];
  onChange: (r: Role) => void;
  onDemo: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const demoOn = demos.find((d) => d.id === who && value === "staff");
  const current = demoOn ?? ROLES.find((r) => r.key === value) ?? ROLES[0];

  /* แตะนอกกล่องหรือกด Esc แล้วปิด */
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`บทบาท: ${current.en} ${current.label} — กดเพื่อเปลี่ยน`}
        onClick={() => setOpen((o) => !o)}
        className="flex h-11 items-center gap-1.5 rounded-full border border-border bg-white pr-3.5 pl-4 text-[12.5px] transition-colors hover:border-primary"
      >
        <span className="text-muted-foreground">Sign in as</span>
        <b className="font-semibold text-primary">{current.en}</b>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={`text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <ul
          role="listbox"
          aria-label="เข้าใช้งานในบทบาท"
          className="absolute top-[calc(100%+6px)] right-0 z-20 max-h-[min(420px,60vh)] w-[240px] list-none overflow-y-auto rounded-[14px] border border-border bg-white p-1.5 shadow-[0_18px_40px_-16px_rgba(120,20,35,.35)]"
        >
          {ROLES.map((r) => {
            /* รายการ "พนักงาน" ไม่ติดสว่างตอนเลือกทดลองงาน/ฝึกงานอยู่ ไม่งั้นดูเหมือนเลือกสองอัน */
            const on = r.key === value && !(r.key === "staff" && demos.some((d) => d.id === who));
            return (
              <li key={r.key} role="option" aria-selected={on}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(r.key);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-left transition-colors ${
                    on ? "bg-accent text-primary" : "hover:bg-muted"
                  }`}
                >
                  <span className="min-w-0">
                    <b className="block text-[13px] font-semibold">{r.en}</b>
                    <span className="block text-[11.5px] font-medium opacity-75">{r.label}</span>
                  </span>
                  {on && (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m5 12.5 4.5 4.5L19 7.5" />
                    </svg>
                  )}
                </button>
              </li>
            );
          })}
          {/* ทดลองงานกับฝึกงานไม่ใช่บทบาทแยก แต่เป็นประเภทการจ้างของ "พนักงาน"
             กติกาวันลาและสลิปต่างกัน จึงต้องมีทางเข้าไปดูหน้าจอของคนกลุ่มนี้ (เจ้าของสั่ง 1 ต.ค. 2569) */}
          {demos.map((d) => {
            const on = value === "staff" && who === d.id;
            return (
              <li key={d.id} role="option" aria-selected={on}>
                <button
                  type="button"
                  onClick={() => {
                    onDemo(d.id);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-left transition-colors ${
                    on ? "bg-accent text-primary" : "hover:bg-muted"
                  }`}
                >
                  <span className="min-w-0">
                    <b className="block text-[13px] font-semibold">{d.en}</b>
                    <span className="block text-[11.5px] font-medium opacity-75">
                      {d.label} · {d.name}
                    </span>
                  </span>
                  {on && (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m5 12.5 4.5 4.5L19 7.5" />
                    </svg>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
