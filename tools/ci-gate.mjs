#!/usr/bin/env node
/*
 * ด่านก่อนลงฐานข้อมูลจริง — commit ที่กำลังจะลงต้องผ่าน CI มาแล้ว
 *
 *   node tools/ci-gate.mjs            ตรวจ commit ปัจจุบันในเครื่อง
 *   node tools/ci-gate.mjs <sha>      ตรวจ commit ที่ระบุ
 *
 * คืนรหัส 0 เมื่อผ่าน และไม่ใช่ 0 เมื่อยังไม่ผ่าน ยังรันไม่เสร็จ หรือยังไม่ได้ push
 * สคริปต์ลง migration ทุกตัวต้องเรียกตัวนี้ก่อน ไม่ผ่านห้ามลง
 */
import { execFileSync } from "node:child_process";

/** ชื่องานใน CI ที่ต้องเขียว — ไม่เจองานนี้เลยถือว่ายังไม่ได้ตรวจ */
const MUST_PASS = "ใบของใครไปถึงใคร";

const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();

export function ciGate(sha) {
  const head = sha || run("git", ["rev-parse", "HEAD"]);

  /* commit ที่ยังไม่ได้ push ไม่มีทางมีผล CI */
  let onRemote = "";
  try {
    onRemote = run("git", ["branch", "-r", "--contains", head]);
  } catch {
    onRemote = "";
  }
  if (!onRemote) {
    return { ok: false, head, why: "commit นี้ยังไม่ได้ push ขึ้น GitHub จึงยังไม่มีผล CI" };
  }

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

  const want = runs.filter((r) => r.name === MUST_PASS);
  if (!want.length) {
    return { ok: false, head, why: `ไม่พบงานตรวจชื่อ "${MUST_PASS}" ในผลของ commit นี้` };
  }
  const pending = want.filter((r) => r.status !== "completed");
  if (pending.length) return { ok: false, head, why: "CI ยังรันไม่เสร็จ" };
  const bad = want.filter((r) => r.conclusion !== "success");
  if (bad.length) {
    return { ok: false, head, why: `CI ไม่ผ่าน — ${bad.map((r) => `${r.name}: ${r.conclusion}`).join(" · ")}` };
  }

  const other = runs.filter((r) => r.name !== MUST_PASS && r.status === "completed" && r.conclusion === "failure");
  return {
    ok: true,
    head,
    why: `ผ่าน ${want.length} งาน` + (other.length ? ` (มีงานอื่นแดงอยู่ ${other.length} งาน แต่ไม่ใช่ด่านนี้)` : ""),
  };
}

/* เรียกจากบรรทัดคำสั่งโดยตรง */
const calledDirectly = process.argv[1] && process.argv[1].endsWith("ci-gate.mjs");
if (calledDirectly) {
  const res = ciGate(process.argv[2]);
  console.log(`${res.ok ? "ผ่านด่าน CI" : "ไม่ผ่านด่าน CI"} · commit ${res.head.slice(0, 7)} · ${res.why}`);
  process.exit(res.ok ? 0 : 1);
}
