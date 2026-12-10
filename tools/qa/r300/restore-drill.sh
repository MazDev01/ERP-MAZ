#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────
# ซ้อมกู้ไฟล์สำรองจริงลง Docker (รอบที่ 300 ข้อ 1)
#
#   bash tools/qa/r300/restore-drill.sh <ไฟล์.json.gpg>
#
# gpg จะถามรหัสถอดไฟล์ให้พิมพ์เอง — สคริปต์นี้ไม่อ่านรหัสจากไฟล์หรือจาก Secret
# ไฟล์ที่ถอดรหัสแล้วมีเงินเดือนและข้อมูลส่วนบุคคลของทุกคน จึงเก็บชั่วคราวแล้วลบทิ้งทุกครั้ง
#
# ปลายทางคือคอนเทนเนอร์ erp-maz-r300 (พอร์ต 55434) ซึ่งมีแต่โครงจาก migration ไม่มีข้อมูล
# ─────────────────────────────────────────────────────────────────────
set -euo pipefail

GPG_FILE="${1:-}"
DBURL="postgresql://postgres:ci-local-only@127.0.0.1:55434/postgres"
WORK="$(mktemp -d)"
PLAIN="$WORK/backup.json"
trap 'rm -rf "$WORK"' EXIT

if [ -z "$GPG_FILE" ] || [ ! -f "$GPG_FILE" ]; then
  echo "ต้องบอกไฟล์สำรองที่เข้ารหัสไว้ เช่น tools/out/r300/artifact/*/erp-maz-*.json.gpg" >&2
  exit 2
fi
if ! docker inspect erp-maz-r300 >/dev/null 2>&1; then
  echo "ยังไม่มีคอนเทนเนอร์ erp-maz-r300 — สร้างด้วย tools/out/r300/setup.sh ก่อน" >&2
  exit 2
fi

echo "── ถอดรหัสไฟล์สำรอง (พิมพ์รหัสเอง) ──"
if ! gpg --quiet --decrypt --output "$PLAIN" "$GPG_FILE"; then
  echo "ถอดรหัสไม่ได้ — หยุดตรงนี้ ไม่แตะฐานข้อมูล" >&2
  exit 1
fi
echo "ถอดรหัสได้ ขนาด $(wc -c < "$PLAIN") ไบต์"

# ต้องใส่ --wipe คู่กับ --check ด้วย เพราะ migration ใส่พื้นที่เข้างานตั้งต้นไว้แล้ว
# --check เพียว ๆ จะชนกับ work_areas_one_active แล้วหยุดทั้งที่ไฟล์สำรองไม่ได้เสีย
echo "── ซ้อมกู้แบบถอยคืน (--check --wipe) ──"
node tools/restore.mjs --file "$PLAIN" --url "$DBURL" --check --wipe

echo "── กู้จริงลงฐานข้อมูลเปล่า ──"
node tools/restore.mjs --file "$PLAIN" --url "$DBURL" --wipe

echo "── นับแถวทุกตารางให้ตรงกับไฟล์ ──"
node tools/ci/verify-restore.mjs --file "$PLAIN" --url "$DBURL"

echo "── บัญชีเข้าระบบกลับมาครบและ id ตรงเดิม ──"
node tools/auth-restore.mjs --file "$PLAIN" --db "$DBURL" --check

echo "── นับแถวเทียบกับระบบจริง (อ่านอย่างเดียว) ──"
node --env-file=.env.local tools/qa/r300/restore-vs-prod.mjs --restored "$DBURL"

echo "เสร็จแล้ว — ลบไฟล์ที่ถอดรหัสทิ้งอัตโนมัติ"
