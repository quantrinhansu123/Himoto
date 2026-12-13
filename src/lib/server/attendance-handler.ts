import { NextRequest, NextResponse } from 'next/server';
import type { SessionUser } from '@/lib/server/management-session';
import { ownerDatabase } from '@/lib/server/himoto-database';
import { ATTENDANCE_ON_LOCAL_DATE, ATTENDANCE_SHIFT_JOIN, SPLIT_SHIFT_MORNING_END, compareRegisteredAttendance, AttendanceError, attendanceDistanceMeters, nearestAttendanceStore, attendanceScope, attendanceStaff, attendancePhotoMime, manageAttendance, parseAttendanceLocation, recordAttendance } from '@/lib/server/attendance';
import { failureResponse } from '@/lib/server/public-failure';
import { vietnamDate } from '@/lib/management/duty-roster';
import { isAdminAccount } from '@/lib/management/permissions';
import { GPS_ALERT_RADIUS_METERS } from '../../../shared/shift-stock-check';
import { readBranchCoords, scheduleAdminGpsPush } from '@/lib/server/gps-audit';

type PunchLocation = {latitude:number;longitude:number};

export async function handleAttendance(request: NextRequest, user: SessionUser) {
  let client;
  try {
    client = await ownerDatabase.connect();
    const scope = attendanceScope(user);
    // Personal history is always actor-bound; HR can review only its permitted branches.
    const where = `(a.actor_id=$1 OR ($2::boolean AND ($3::boolean OR a.store_id=$4)))`;
    const values = [user.id,scope.reviewer,scope.all,scope.store];
    if (request.method === 'GET') {
      const params = request.nextUrl.searchParams;
      if (params.has('request_id')) {
        const key = params.get('request_id') || '';
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) throw new AttendanceError('Mã chấm công không hợp lệ.');
        const row = (await client.query(`SELECT id,CASE WHEN in_request=$2 THEN 'in' ELSE 'out' END AS action,clock_in_at,clock_out_at FROM himoto.management_staff_attendance WHERE actor_id=$1 AND (in_request=$2 OR out_request=$2)`,[user.id,key])).rows[0];
        return NextResponse.json({status:'success',data:{result:row?{...row,id:Number(row.id)}:null}},{headers:{'Cache-Control':'private, no-store'}});
      }
      if (params.has('photo')) {
        const id = params.get('photo') || '', side = params.get('side');
        if (!/^[1-9]\d{0,14}$/.test(id) || !['in','out'].includes(side || '')) throw new AttendanceError('Ảnh chấm công không hợp lệ.');
        const result = await client.query(`SELECT ${side}_photo AS photo,${side}_mime AS mime FROM himoto.management_staff_attendance a WHERE a.id=$5 AND ${where}`,[...values,id]);
        if (!result.rows[0]?.photo) throw new AttendanceError('Không tìm thấy ảnh chấm công.',404);
        return new NextResponse(new Uint8Array(result.rows[0].photo),{headers:{'Content-Type':result.rows[0].mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
      }
      const from = params.get('from') || vietnamDate().slice(0,7)+'-01', to = params.get('to') || from;
      const valid = (value:string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
      const store = params.get('store') || 'all', page = Number(params.get('page') || 1);
      const exporting=params.get('export')==='1';
      const staffName = (params.get('staff_name') || '').trim();
      if (staffName.length > 200) throw new AttendanceError('Tên nhân viên tối đa 200 ký tự.');
      if(exporting&&!scope.reviewer)throw new AttendanceError('Tài khoản chưa có quyền xuất lịch sử chấm công.',403);
      if (!valid(from)||!valid(to)||from>to||Date.parse(to)-Date.parse(from)>93*86400000||store!=='all'&&!/^[1-9]\d{0,14}$/.test(store)||!Number.isSafeInteger(page)||page<1||page>100000) throw new AttendanceError('Chọn khoảng ngày tối đa 93 ngày và cơ sở hợp lệ.');
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const staff = await attendanceStaff(client,user);
      const summaryRow = staff ? (await client.query(`
        SELECT clock_timestamp() AS now,
          (SELECT jsonb_build_object('id', id, 'clock_in_at', clock_in_at)
             FROM himoto.management_staff_attendance
             WHERE staff_id=$1 AND clock_out_at IS NULL AND ${ATTENDANCE_ON_LOCAL_DATE.replace('$2', 'clock_timestamp()')}
             ORDER BY clock_in_at DESC, id DESC LIMIT 1) AS open_row,
          (SELECT jsonb_build_object('clock_in_at', clock_in_at, 'clock_out_at', clock_out_at)
             FROM himoto.management_staff_attendance
             WHERE staff_id=$1 AND ${ATTENDANCE_ON_LOCAL_DATE.replace('$2', 'clock_timestamp()')}
             ORDER BY clock_in_at DESC, id DESC LIMIT 1) AS latest_row
      `, [staff.id])).rows[0] : (await client.query('SELECT clock_timestamp() AS now')).rows[0];
      const now = summaryRow.now;
      const open = summaryRow.open_row ?? null;
      const latest = summaryRow.latest_row ?? null;
      const registration = staff ? (await client.query(`SELECT registration.work_date::text,registration.shift_code FROM (SELECT $1::bigint AS staff_id,$2::timestamptz AS clock_in_at) a ${ATTENDANCE_SHIFT_JOIN}`,[staff.id,latest?.clock_in_at || now])).rows[0] : undefined;
      const comparison = compareRegisteredAttendance(registration, latest?.clock_in_at, latest?.clock_out_at);
      const shift = comparison.scheduled_in && comparison.scheduled_out
        ? { shift_name: comparison.shift_name, starts_at: comparison.scheduled_in, ends_at: comparison.scheduled_out }
        : null;
      const summary = {
        staff:staff?{name:staff.full_name,store_id:staff.store_id,store_name:staff.store_name}:null,
        open:open||null,latest:latest||null,shift,shift_code:comparison.shift_name,
        late_minutes:comparison.late_minutes,early_leave_minutes:comparison.early_leave_minutes,
        server_now:now.toISOString(),
      };
      if (params.get('view') === 'summary') {
        await client.query('COMMIT');
        return NextResponse.json({status:'success',data:summary},{headers:{'Cache-Control':'no-store'}});
      }
      // The profile supplies a display/filter reference for older punches with no recorded branch.
      const attendanceSource = `FROM himoto.management_staff_attendance a
        LEFT JOIN himoto.staff_profiles profile ON profile.id=a.staff_id AND a.store_id IS NULL`;
      const displayStore = 'COALESCE(a.store_id,profile.store_id)';
      const rangeScope = `${where} AND a.clock_in_at>=($5::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh') AND a.clock_in_at<(($6::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')`;
      const args = [...values,from,to,store==='all'?null:store,staffName];
      const nameFilter = 'strpos(lower(staff_name),lower($8::text)) > 0';
      if (params.get('view') === 'offsite') {
        // HCNS: lượt chấm công ở cơ sở khác hoặc cách xa cơ sở làm việc, gom theo nhân sự để không phải mở từng ngày.
        if (!scope.reviewer) throw new AttendanceError('Tài khoản chưa có quyền rà soát chấm công.',403);
        const found = (await client.query<{id:string;staff_id:string;staff_name:string;store_name:string|null;store_latitude:number|null;store_longitude:number|null;clock_in_at:Date;clock_out_at:Date|null;in_location:PunchLocation|null;out_location:PunchLocation|null}>(`
          SELECT a.id,a.staff_id,a.staff_name,s.store_name,location.latitude::float8 AS store_latitude,location.longitude::float8 AS store_longitude,
            a.clock_in_at,a.clock_out_at,a.in_location,a.out_location
          ${attendanceSource}
          LEFT JOIN himoto.stores s ON s.id=${displayStore}
          LEFT JOIN himoto.management_attendance_locations location ON location.store_id=s.id
          WHERE ${rangeScope} AND ($7::bigint IS NULL OR ${displayStore}=$7) AND strpos(lower(a.staff_name),lower($8::text)) > 0
          ORDER BY a.clock_in_at DESC,a.id DESC LIMIT 5000`,args)).rows;
        const stores = (await client.query<{store_name:string;latitude:number;longitude:number}>(`
          SELECT s.store_name,l.latitude::float8,l.longitude::float8 FROM himoto.management_attendance_locations l JOIN himoto.stores s ON s.id=l.store_id
          WHERE l.latitude IS NOT NULL AND l.longitude IS NOT NULL AND s.status IN ('active','opening') ORDER BY s.id`)).rows;
        await client.query('COMMIT');
        const staffMap = new Map<string,{staff_id:number;staff_name:string;store_name:string|null;days:Map<string,{date:string;id:number;reasons:string[]}>}>();
        for (const row of found) {
          const home = row.store_latitude != null && row.store_longitude != null ? {latitude:Number(row.store_latitude),longitude:Number(row.store_longitude)} : null;
          const reasons:string[] = [];
          for (const [label,loc] of [['vào ca',row.in_location],['ra ca',row.out_location]] as const) {
            if (!loc) continue;
            const nearest = nearestAttendanceStore(loc,stores);
            const distance = attendanceDistanceMeters(loc,home);
            if (distance === null || distance <= GPS_ALERT_RADIUS_METERS) continue;
            reasons.push(nearest && nearest.store_name !== row.store_name && nearest.distance_m <= GPS_ALERT_RADIUS_METERS
              ? `Chấm ${label} tại ${nearest.store_name} (cách ${Math.round(nearest.distance_m)} m)`
              : `Chấm ${label} cách ${row.store_name||'cơ sở'} ${distance.toLocaleString('vi-VN')} m`);
          }
          if (!reasons.length) continue;
          const key = String(row.staff_id);
          const entry = staffMap.get(key) ?? {staff_id:Number(row.staff_id),staff_name:row.staff_name,store_name:row.store_name,days:new Map()};
          const date = vietnamDate(new Date(row.clock_in_at));
          const day = entry.days.get(date) ?? {date,id:Number(row.id),reasons:[]};
          day.reasons.push(...reasons); entry.days.set(date,day); staffMap.set(key,entry);
        }
        const staffRows = [...staffMap.values()].map(entry => ({staff_id:entry.staff_id,staff_name:entry.staff_name,store_name:entry.store_name,
          days:[...entry.days.values()].sort((a,b)=>b.date.localeCompare(a.date))})).sort((a,b)=>b.days.length-a.days.length||a.staff_name.localeCompare(b.staff_name,'vi'));
        return NextResponse.json({status:'success',data:{staff:staffRows,truncated:found.length>=5000}},{headers:{'Cache-Control':'no-store'}});
      }
      const total = Number((await client.query(`SELECT count(*) AS total ${attendanceSource}
        WHERE ${rangeScope} AND ($7::bigint IS NULL OR ${displayStore}=$7) AND ${nameFilter}`,args)).rows[0].total);
      if(exporting&&total>50000)throw new AttendanceError('Khoảng ngày có quá nhiều chấm công. Chọn khoảng ngắn hơn để xuất đầy đủ.');
      const currentPage = exporting?1:Math.min(page,Math.max(1,Math.ceil(total/50)));
      const rows = (await client.query(`WITH punches AS (
        SELECT a.id,a.staff_id,a.staff_name,${displayStore} AS display_store_id,s.store_name,a.clock_in_at,a.clock_out_at,
        a.in_location,a.out_location,a.out_photo IS NOT NULL AS has_out_photo,
        profile.store_id IS NOT NULL AS store_from_profile,
        location.latitude AS store_latitude,location.longitude AS store_longitude,
        registration.work_date::text,registration.shift_code,
        min(a.clock_in_at) OVER shift_punches AS first_in,
        max(a.clock_out_at) OVER shift_punches AS last_out,
        bool_or(a.clock_out_at IS NULL) OVER shift_punches AS shift_open,
        count(*) OVER shift_punches AS punch_count,
        row_number() OVER (shift_punches ORDER BY a.clock_in_at DESC,a.id DESC) AS credit_rank
        ${attendanceSource}
        LEFT JOIN himoto.stores s ON s.id=${displayStore}
        LEFT JOIN himoto.management_attendance_locations location ON location.store_id=s.id
        ${ATTENDANCE_SHIFT_JOIN} WHERE ${rangeScope}
        WINDOW shift_punches AS (PARTITION BY a.staff_id,(a.clock_in_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
          CASE WHEN registration.shift_code='G1+G3'
            THEN (a.clock_in_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::time < $10::time END)
      )
      SELECT * FROM punches WHERE ($7::bigint IS NULL OR display_store_id=$7) AND ${nameFilter}
      ORDER BY clock_in_at DESC,id DESC LIMIT $11 OFFSET $9`,[...args,(currentPage-1)*50,SPLIT_SHIFT_MORNING_END,exporting?50000:50])).rows;
      const locations = !exporting && rows.length ? (await client.query<{store_name:string;latitude:number;longitude:number}>(`
        SELECT s.store_name,l.latitude::float8,l.longitude::float8
        FROM himoto.management_attendance_locations l JOIN himoto.stores s ON s.id=l.store_id
        WHERE l.latitude IS NOT NULL AND l.longitude IS NOT NULL AND s.status IN ('active','opening')
        ORDER BY s.id`)).rows : [];
      await client.query('COMMIT');
      const canManage = isAdminAccount(user);
      return NextResponse.json({status:'success',data:{
        ...summary,
        rows:rows.map(({work_date,shift_code,store_latitude,store_longitude,display_store_id:_displayStoreId,
          first_in,last_out,shift_open,punch_count,credit_rank,...row})=>{
          const storeLocation = store_latitude != null && store_longitude != null
            ? {latitude:Number(store_latitude),longitude:Number(store_longitude)}
            : null;
          const registration = {work_date,shift_code};
          const comparison = compareRegisteredAttendance(registration,row.clock_in_at,row.clock_out_at);
          const creditRow = Number(credit_rank) === 1;
          const aggregated = comparison.standard_credit !== null && Number(punch_count) > 1;
          const credit = creditRow && aggregated
            ? compareRegisteredAttendance(registration,first_in,shift_open?null:last_out).earned_credit
            : comparison.earned_credit;
          const inDistance = attendanceDistanceMeters(row.in_location,storeLocation);
          const outDistance = attendanceDistanceMeters(row.out_location,storeLocation);
          const inAccuracy = Number(row.in_location?.accuracy ?? 0);
          const outAccuracy = Number(row.out_location?.accuracy ?? 0);
          const inGpsAlert = canManage && ((inDistance !== null && inDistance > GPS_ALERT_RADIUS_METERS) || inAccuracy > GPS_ALERT_RADIUS_METERS);
          const outGpsAlert = canManage && Boolean(row.clock_out_at) && ((outDistance !== null && outDistance > GPS_ALERT_RADIUS_METERS) || outAccuracy > GPS_ALERT_RADIUS_METERS);
          return {...row,
            ...(!exporting && {
              in_nearest_store:nearestAttendanceStore(row.in_location,locations),
              out_nearest_store:nearestAttendanceStore(row.out_location,locations),
            }),
            can_manage:canManage,
            has_store_location:canManage ? storeLocation !== null : false,
            in_distance_m:canManage ? inDistance : null,
            out_distance_m:canManage ? outDistance : null,
            in_gps_alert:inGpsAlert,
            out_gps_alert:outGpsAlert,
            ...comparison,
            earned_credit:creditRow?credit:null,
            credit_aggregated:aggregated && creditRow,
            credit_on_other_row:!creditRow && comparison.standard_credit !== null,
          };
        }),
        total,page:currentPage,
      }},{headers:{'Cache-Control':'no-store'}});
    }
    if (request.method === 'PATCH' || request.method === 'DELETE') {
      const input = await request.json().catch(()=>null);
      await client.query('BEGIN');
      await manageAttendance(client,user,request.method,input);
      await client.query('COMMIT');
      return NextResponse.json({status:'success',data:null},{headers:{'Cache-Control':'no-store'}});
    }
    if (Number(request.headers.get('content-length'))>2300000) throw new AttendanceError('Ảnh chấm công tối đa 2 MB.');
    const form = await request.formData(), file = form.get('photo');
    if (!(file instanceof File) || file.size>2*1024*1024) throw new AttendanceError('Chụp ảnh chấm công, tối đa 2 MB.');
    const photo = Buffer.from(await file.arrayBuffer()); attendancePhotoMime(photo);
    const location = parseAttendanceLocation(String(form.get('location') || ''));
    await client.query('BEGIN');
    const data = await recordAttendance(client,user,String(form.get('action')),String(form.get('request_id')),photo,location,form.get('note'));
    let gpsAnomaly = location.accuracy > GPS_ALERT_RADIUS_METERS;
    if (!gpsAnomaly && !data.replayed) {
      const punchedStore = (await client.query('SELECT store_id FROM himoto.management_staff_attendance WHERE id=$1', [data.id])).rows[0]?.store_id;
      if (punchedStore != null) {
        const branch = await readBranchCoords(client, Number(punchedStore));
        const distance = attendanceDistanceMeters(location, branch);
        if (distance !== null && distance > GPS_ALERT_RADIUS_METERS) gpsAnomaly = true;
      }
    }
    await client.query('COMMIT');
    if (gpsAnomaly && !data.replayed) scheduleAdminGpsPush();
    return NextResponse.json({status:'success',data},{headers:{'Cache-Control':'no-store'}});
  } catch (error) {
    if(client) await client.query('ROLLBACK').catch(()=>{});
    if(error instanceof AttendanceError) return NextResponse.json({status:'error',message:error.message},{status:error.status});
    return failureResponse('Không thực hiện được chấm công. Vui lòng tải lại để kiểm tra trước khi thử lại.',error);
  } finally {client?.release();}
}

