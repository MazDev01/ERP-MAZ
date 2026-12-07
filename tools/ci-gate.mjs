#!/usr/bin/env node
/*
 * ด่านก่อนลงฐานข้อมูลจริง — commit ที่กำลังจะลงต้องผ่าน CI มาแล้ว
 *
 *   node tools/ci-gate.mjs            ตรวจ commit ปัจจุบันในเครื่อง
 *   node tools/ci-gate.mjs <sha>      ตรวจ commit ที่ระบุ
 *
 * ต้องผ่านครบสามเงื่อนไข
 *   1. commit อยู่ใน origin/main แล้ว (merge แล้ว ไม่ใช่แค่ push ขึ้น branch)
 *   2. มีผลตรวจของ commit นั้นอย่างน้อยหนึ่งรายการ
 *   3. ทุกรายการจบแล้วและเป็น success — มีรายการเดียวที่ค้างหรือไม่เขียวก็ไม่ผ่าน
 * และต้องมีงานชื่อ MUST_PASS อยู่ในผลด้วย กันกรณีไฟล์ workflow ถูกลบไปทั้งไฟล์
 *
 * คืนรหัส 0 เมื่อผ่าน และไม่ใช่ 0 เมื่อยังไม่ผ่าน
 * สคริปต์ลง migration ทุกตัวต้องเรียกตัวนี้ก่อน ไม่ผ่านห้ามลง
 */
import { execFileSync } from "node:child_process";

/** ชื่องานใน CI ที่ต้องมีและต้องเขียว — ไม่เจองานนี้เลยถือว่ายังไม่ได้ตรวจ */
const MUST_PASS = "ใบของใครไปถึงใคร";

/** สาขาปลายทางที่ถือว่า "merge แล้ว" */
const TRUNK = "origin/main";

const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();

export function ciGate(sha) {
  const head = sha || run("git", ["rev-parse", "HEAD"]);

  /* ── เงื่อนไข 1: อยู่ใน origin/main แล้ว ── */
  try {
    run("git", ["fetch", "origin", "main", "--quiet"]);
  } catch {
    /* ไม่มีเน็ตก็ใช้ของที่ fetch ไว้ล่าสุด */
  }
  let merged = false;
  try {
    merged = run("git", ["merge-base", "--is-ancestor", head, TRUNK]) === "" ;
  } catch {
    merged = false;
  }
  if (!merged) {
    return { ok: false, head, why: `commit นี้ยังไม่อยู่ใน ${TRUNK} — ต้อง merge PR ก่อน` };
  }

  /* ── เงื่อนไข 2: มีผลตรวจ ── */
  let raw;
  try {
    raw = run("gh", ["api", `repos/{owner}/{repo}/commits/${head}/check-runs`, "--paginate"]);
  } catch (e) {
    return { ok: false, head, why: `ถาม GitHub ไม่ได้ — ${String(e.message).slice(0, 120)}` };
  }

  let runs = [];
  for (const chunk of raw.split("\n")) {
    if (!chunk.trim()) continue;
    try {
      runs = runs.concat(JSON.parse(chunk).check_runs ?? []);
    } catch {
      /* ข้ามท่อนที่ไม่ใช่ JSON */
    }
  }
  if (!runs.length) return { ok: false, head, why: "ยังไม่มีผลตรวจของ commit นี้ใน GitHub" };

  /* ── เงื่อนไข 3: ทุกรายการจบแล้วและเขียว ── */
  const pending = runs.filter((r) => r.status !== "completed");
  if (pending.length) {
    return { ok: false, head, why: `ยังรันไม่เสร็จ ${pending.length} งาน — ${pending.map((r) => r.name).join(" · ")}` };
  }
  const bad = runs.filter((r) => r.conclusion !== "success");
  if (bad.length) {
    return {
      ok: false,
      head,
      why: `ผลตรวจไม่เขียวครบ — ${bad.map((r) => `${r.name}: ${r.conclusion}`).join(" · ")}`,
    };
  }

  /* งานหลักต้องมีอยู่จริง ไม่ใช่ว่าไม่มีงานไหนแดงเพราะไม่ได้รันเลย */
  const want = runs.filter((r) => r.name === MUST_PASS);
  if (!want.length) {
    return { ok: false, head, why: `ไม่พบงานตรวจชื่อ "${MUST_PASS}" ในผลของ commit นี้` };
  }

  return { ok: true, head, why: `อยู่ใน ${TRUNK} · ผลตรวจเขียวครบ ${runs.length} งาน (มี "${MUST_PASS}")` };
}

/* เรียกจากบรรทัดคำสั่งโดยตรง */
const calledDirectly = process.argv[1] && process.argv[1].endsWith("ci-gate.mjs");
if (calledDirectly) {
  const res = ciGate(process.argv[2]);
  console.log(`${res.ok ? "ผ่านด่าน CI" : "ไม่ผ่านด่าน CI"} · commit ${res.head.slice(0, 7)} · ${res.why}`);
  process.exit(res.ok ? 0 : 1);
}
