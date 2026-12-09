#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────
# สร้างฐานข้อมูลทดสอบสำหรับ CI จาก supabase/migrations ทั้งหมด
# ใช้กับ Postgres ที่รันอยู่บนเครื่องของ CI เท่านั้น ห้ามชี้ไปที่ระบบจริง
# ─────────────────────────────────────────────────────────────────────
#
#   PSQL_CMD="docker exec -i <container> psql -U postgres -d postgres" \
#   PSQL_ADMIN_CMD="docker exec -i <container> psql -U supabase_admin -d postgres" \
#   bash tools/ci/setup-db.sh "postgresql://postgres:<รหัส>@127.0.0.1:<พอร์ต>/postgres"
#
# ลำดับ: ของจำลองที่ migration ต้องใช้ → migration ทุกไฟล์เรียงตามชื่อ → แก้ auth.uid() → ใส่ข้อมูลจำลอง
# migration ไฟล์ไหนล้ม จะหยุดทันที ไม่ข้ามไปไฟล์ถัดไป
#
# สคีมา storage เป็นของผู้ดูแลฐานข้อมูล บัญชี postgres สร้างตารางในนั้นไม่ได้
# ขั้นของจำลองจึงต้องใช้ PSQL_ADMIN_CMD ส่วนขั้นอื่นใช้บัญชีธรรมดา
set -euo pipefail

URL="${1:-${DB_URL:-}}"
if [ -z "$URL" ]; then
  echo "ต้องบอกที่อยู่ฐานข้อมูล เช่น bash tools/ci/setup-db.sh postgresql://..." >&2
  exit 2
fi
case "$URL" in
  *supabase.co*|*pooler.supabase.com*)
    echo "ปฏิเสธ: ที่อยู่นี้เป็นฐานข้อมูลบนคลาวด์ สคริปต์นี้ใช้กับฐานข้อมูลทดสอบเท่านั้น" >&2
    exit 2;;
esac

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

PSQL="${PSQL_CMD:-psql $URL}"
ADMIN="${PSQL_ADMIN_CMD:-$PSQL}"
run()   { $PSQL  -v ON_ERROR_STOP=1 -q < "$1"; }
admin() { $ADMIN -v ON_ERROR_STOP=1 -q < "$1"; }
ask()   { $PSQL  -t -A -c "$1"; }

echo "── ของจำลองที่ migration ต้องใช้ ──"
admin "$HERE/stub-storage.sql"

echo "── migration ทั้งหมด ──"
n=0
for f in "$ROOT"/supabase/migrations/*.sql; do
  n=$((n + 1))
  if ! run "$f"; then
    echo "หยุด: migration ล้มที่ไฟล์ $(basename "$f")" >&2
    exit 1
  fi
done
echo "   ลง migration ครบ $n ไฟล์"

echo "── ทำ auth.uid() ให้เหมือนของจริง ──"
admin "$HERE/auth-uid.sql"

# SKIP_SEED=1 — เอาไว้ให้งานซ้อมกู้คืนใช้ ต้องได้ฐานข้อมูลเปล่าจริง ๆ
# ถึงจะนับแถวเทียบกับไฟล์สำรองได้ตรงตัว
if [ "${SKIP_SEED:-0}" = "1" ]; then
  echo "── ข้ามข้อมูลจำลองตามที่สั่ง (SKIP_SEED=1) ──"
else
  echo "── ข้อมูลจำลอง 10 บทบาท ──"
  admin "$HERE/seed.sql"
fi

ask "select 'พนักงานจำลอง ' || count(*) from public.employees"
ask "select 'บัญชีจำลอง ' || count(*) from public.user_accounts"
ask "select 'สายอนุมัติจาก migration ' || count(*) from public.approval_routes"
echo "ฐานข้อมูลทดสอบพร้อมแล้ว"
