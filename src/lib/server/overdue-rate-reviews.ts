import 'server-only';
import type {PoolClient} from 'pg';
import type {OverdueRateReview} from '../../../shared/overdue-rate-reviews';
import {ownerDatabase} from './himoto-database';
type Database=Pick<PoolClient,'query'>;

export async function readOverdueRateReviews() {
  const {rows}=await ownerDatabase.query<Omit<OverdueRateReview,'occurred_at'> & {order_id:string;occurred_at:Date}>(
    `SELECT r.id::text AS id,r.order_id::text AS order_id,r.previous_rate::text AS previous_rate,
      r.new_rate::text AS new_rate,r.occurred_at,
      COALESCE(NULLIF(o.contract_number,''),'#'||r.order_id::text) AS code,s.store_name,u.name AS actor
      FROM himoto.management_overdue_rate_reviews r
      JOIN himoto.orders o ON o.id=r.order_id LEFT JOIN himoto.stores s ON s.id=r.store_id
      LEFT JOIN himoto.users u ON u.id=r.actor_id ORDER BY r.occurred_at DESC,r.id DESC LIMIT 20`
  );
  return {rows:rows.map(row=>({...row,occurred_at:row.occurred_at.toISOString()}))};
}

function rate(value:unknown):number|null {
  if(value==null||String(value).trim()==='')return null;
  const amount=Number(value);
  return Number.isSafeInteger(amount)&&amount>=0?amount:null;
}

export async function recordOverdueRateReview(db:Database,orderId:number,actorId:number,oldRate:unknown,newRate:unknown) {
  const before=rate(oldRate),after=rate(newRate);
  if(before===after)return;
  // Evaluate the deadline before the correction changes dates or line state.
  await db.query(`INSERT INTO himoto.management_overdue_rate_reviews(order_id,store_id,actor_id,previous_rate,new_rate)
    SELECT o.id,o.store_id,$2,$3,$4 FROM himoto.orders o
    WHERE o.id=$1 AND o.store_id IS NOT NULL AND o.deleted_at IS NULL
      AND (o.order_status IN('overdue','bad_debt') OR
        o.order_status IN('renting','wait_payment') AND EXISTS(
          SELECT 1 FROM himoto.order_vehicle_details d WHERE d.order_id=o.id AND d.deleted_at IS NULL
            AND d.completed_at IS NULL AND d.return_at<now()))`,[orderId,actorId,before,after]);
}
