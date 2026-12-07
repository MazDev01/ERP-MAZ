/*
 * ─────────────────────────────────────────────────────────────────────
 * ของจำลองสำหรับฐานข้อมูลทดสอบเท่านั้น (ฐานข้อมูลทดสอบของ CI)
 * ห้ามนำไปใช้กับระบบจริง — บนคลาวด์ของจริงสิ่งเหล่านี้มาจากบริการเก็บไฟล์ของ Supabase
 * ─────────────────────────────────────────────────────────────────────
 *
 * อิมเมจฐานข้อมูลของ Supabase ให้สคีมา storage มาเปล่า ๆ ตารางข้างในถูกสร้างโดย
 * บริการเก็บไฟล์ (storage-api) ซึ่งไม่ได้รันในการทดสอบนี้ migration ของเราจึงหาตารางไม่เจอ
 *
 * จำลองเท่าที่ migration เรียกใช้จริง ตรวจจากการไล่ไฟล์ทั้ง 149 ไฟล์แล้ว
 *   storage.buckets     ถูกใช้ 4 จุด — insert ช่อง id, name, public, file_size_limit, allowed_mime_types
 *   storage.objects     ถูกใช้ 56 จุด — เป็นเป้าของกติกาแถว (policy) ใช้ช่อง bucket_id, name, owner
 *   storage.foldername  ถูกใช้ 9 จุด — ตัดชื่อไฟล์เป็นชั้นโฟลเดอร์ คืนเป็นรายการข้อความ
 *
 * ข้อจำกัดที่ต้องรู้
 *   - ตารางพวกนี้ "หน้าตา" เหมือนของจริง แต่ไม่มีบริการเก็บไฟล์มาเขียนอ่านจริง
 *   - กติกาแถวของ storage.objects สร้างได้และตรวจไวยากรณ์ได้ แต่ยังไม่ได้พิสูจน์ว่า
 *     บังคับใช้เหมือน Supabase จริง เพราะไม่มีการอัปโหลดไฟล์จริงมาทดสอบ
 *   - storage.foldername ของจริงจัดการชื่อแปลก ๆ ละเอียดกว่านี้
 */

create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  owner uuid,
  public boolean default false,
  avif_autodetection boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text,
  owner uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  last_accessed_at timestamptz default now(),
  metadata jsonb,
  path_tokens text[]
);

alter table storage.objects enable row level security;
alter table storage.buckets enable row level security;

/* ของจริงคืนรายการชั้นโฟลเดอร์จากชื่อไฟล์ เช่น 'abc/def/x.png' -> {abc,def} */
create or replace function storage.foldername(name text)
 returns text[]
 language plpgsql
 immutable
as $function$
declare parts text[];
begin
  parts := string_to_array(name, '/');
  return parts[1:array_length(parts, 1) - 1];
end
$function$;

grant usage on schema storage to postgres, anon, authenticated, service_role;
grant all on storage.buckets to postgres, service_role;
grant all on storage.objects to postgres, service_role;
grant select, insert, update, delete on storage.objects to authenticated;
grant select on storage.buckets to authenticated;
