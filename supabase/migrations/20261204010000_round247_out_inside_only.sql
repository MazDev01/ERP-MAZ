/*
 * กดออกงานต้องอยู่ในรัศมีเหมือนกดเข้างาน (รอบที่ 247 · เจ้าของตัดสิน 3 ธ.ค. 2569)
 *
 * ของเดิมใบ "ออกงาน" ไม่ส่งพิกัดมาเลย ใครอยู่ที่ไหนก็กดออกได้ และบัตรตอกฝั่งออก
 * ไม่มีสถานที่บันทึกไว้ · เจ้าของสั่งว่า "กดเข้าและออกได้ในรัศมีเท่านั้น
 * ถ้าออกจากรัศมี กดออกและเข้าไม่ได้" จึงใช้ด่านชุดเดียวกันทั้งสองฝั่ง
 *   ไม่มีพิกัด → nogps · พิกัดคลาดเกินเกณฑ์ → weak · นอกรัศมี → outside
 * และเก็บพิกัด ระยะห่าง และชื่อสถานที่ลงใบออกงานด้วย
 *
 * ลืมกดออกตอนอยู่นอกรัศมี ให้ฝ่ายบุคคลเติมเวลาย้อนหลัง (hr_fill_punch) เหมือนเดิม
 */

create or replace function public.clock_punch(p_type text, p_lat double precision default null, p_lng double precision default null, p_acc double precision default null, p_note text default '')
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_emp   uuid := public.my_employee_id();
  v_at    timestamptz := clock_timestamp();
  v_day   date := (clock_timestamp() at time zone 'Asia/Bangkok')::date;
  v_last  public.punches;
  v_area  public.work_areas;
  v_dist  double precision;
  v_row   public.punches;
begin
  if v_emp is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if p_type is null or p_type not in ('in', 'out') then
    return jsonb_build_object('ok', false, 'reason', 'bad_type');
  end if;

  /* กดซ้ำสองแท็บพร้อมกันต้องได้รายการเดียว */
  perform pg_advisory_xact_lock(hashtext('punch:' || v_emp::text));

  select * into v_last from public.punches
  where employee_id = v_emp order by at desc limit 1;

  /* ── ลำดับก่อนหลังของใบ ── */
  if p_type = 'in' then
    if v_last.type = 'in' and v_last.work_date = v_day then
      return jsonb_build_object('ok', false, 'reason', 'already_in');
    end if;
  else
    if v_last.id is null or v_last.type <> 'in' then
      return jsonb_build_object('ok', false, 'reason', 'not_in');
    end if;
    /*
     * ทำงานข้ามเที่ยงคืน — เข้า 5 ทุ่ม ออกตี 1 ยังเป็นงานของ "วันที่เข้า"
     * ยอมข้ามวันได้ไม่เกิน 12 ชั่วโมงนับจากเวลาเข้า เกินกว่านั้นถือว่าลืมตอกออก
     */
    if v_last.work_date <> v_day and v_at - v_last.at > interval '12 hours' then
      return jsonb_build_object('ok', false, 'reason', 'too_late');
    end if;
  end if;

  /* ── ด่านตำแหน่ง ใช้ชุดเดียวกันทั้งเข้าและออก ── */
  if p_lat is null or p_lng is null or p_acc is null
     or p_lat not between -90 and 90 or p_lng not between -180 and 180 or p_acc < 0 then
    return jsonb_build_object('ok', false, 'reason', 'nogps');
  end if;
  if public.gps_acc_max() > 0 and p_acc > public.gps_acc_max() then
    return jsonb_build_object('ok', false, 'reason', 'weak',
                              'acc', round(p_acc), 'max', public.gps_acc_max());
  end if;

  select * into v_area from public.work_areas where active limit 1;
  if v_area.id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_area');
  end if;

  /* haversine — สูตรเดียวกับ distanceM ใน work-area.ts */
  v_dist := 2 * 6371000 * asin(sqrt(
    power(sin(radians(p_lat - v_area.lat) / 2), 2)
    + cos(radians(v_area.lat)) * cos(radians(p_lat)) * power(sin(radians(p_lng - v_area.lng) / 2), 2)
  ));

  if v_dist > v_area.radius_m then
    return jsonb_build_object('ok', false, 'reason', 'outside',
                              'dist', round(v_dist), 'area', v_area.name, 'radius', v_area.radius_m);
  end if;

  insert into public.punches
    (employee_id, type, at, work_date, lat, lng, acc, geo_status, area_id, area_name, dist_m, note, created_by)
  values
    (v_emp, p_type, v_at,
     /* ใบออกลงวันเดียวกับใบเข้าเสมอ ชั่วโมงทำงานของคืนนั้นจะได้ไม่ถูกตัดครึ่ง */
     case when p_type = 'in' then v_day else v_last.work_date end,
     p_lat, p_lng, round(p_acc), 'inside', v_area.id, v_area.name, round(v_dist),
     left(coalesce(p_note, ''), 500), auth.uid())
  returning * into v_row;

  return jsonb_build_object('ok', true, 'punch', to_jsonb(v_row));
end $function$;
