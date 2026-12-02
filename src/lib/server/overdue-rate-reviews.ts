import 'server-only';
import type {PoolClient} from 'pg';
type Database=Pick<PoolClient,'query'>;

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
