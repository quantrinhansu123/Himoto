import 'server-only';
import type { PoolClient } from 'pg';
import { RecordPhotoError } from './record-photos';

import {matchingCustomer} from './customer-reuse';

// Both preview and copy use the same metadata, including the source revision.
// Prefer customer files. For a missing group use one matching prior contract,
// never a different customer's documents or unrelated rental attachments.
export const customerDocumentSources=`WITH candidates AS (
  SELECT p.entity_type,p.entity_id,p.slot,p.xmin::text AS revision,p.slot AS source_slot,0 AS priority,p.updated_at
  FROM himoto.management_record_photos p
  WHERE p.entity_type='customers' AND p.entity_id=$2 AND p.slot ~ '^(id_front|id_back|driver_license)(-extra-[1-9][0-9]{0,14})?$'
  UNION ALL
  SELECT p.entity_type,p.entity_id,p.slot,p.xmin::text,
    replace(regexp_replace(p.slot,'^(customer-)?driver-license','driver_license'),'customer-id-','id_'),
    1,p.updated_at
  FROM himoto.orders dest JOIN himoto.customers c ON c.id=dest.customer_id
  JOIN himoto.orders o ON ${matchingCustomer} AND o.id<>dest.id AND o.store_id=dest.store_id
  JOIN himoto.management_record_photos p ON p.entity_type='contracts' AND p.entity_id=o.id
  WHERE dest.id=$1 AND dest.customer_id=$2 AND dest.deleted_at IS NULL
    AND o.order_status NOT IN ('draft','cancelled','cancel_pending_settlement')
    AND NULLIF(upper(regexp_replace(dest.customer_idnumber,'[[:space:]]','','g')),'')=upper(regexp_replace(c.id_card,'[[:space:]]','','g'))
    AND p.mime_type LIKE 'image/%' AND p.slot ~ '^(customer-id-front|customer-id-back|customer-driver-license|driver-license)(-extra-[1-9][0-9]{0,14})?$'
), ranked AS (
  SELECT *,first_value(entity_id) OVER w AS selected_id,first_value(entity_type) OVER w AS selected_type
  FROM candidates WINDOW w AS (PARTITION BY split_part(source_slot,'-extra-',1) ORDER BY priority,updated_at DESC NULLS LAST,entity_id DESC)
)
SELECT DISTINCT ON(source_slot) entity_type,entity_id,slot,revision,
  replace(replace(replace(source_slot,'id_front','customer-id-front'),'id_back','customer-id-back'),'driver_license','customer-driver-license') AS destination
FROM ranked WHERE entity_id=selected_id AND entity_type=selected_type
  AND NOT (source_slot LIKE 'driver_license%' AND EXISTS (
    SELECT 1 FROM himoto.management_record_photos current_photo WHERE current_photo.entity_type='contracts'
      AND current_photo.entity_id=$1 AND current_photo.slot ~ '^driver-license(-extra-[1-9][0-9]{0,14})?$'))
ORDER BY source_slot,updated_at DESC NULLS LAST,slot`;

// The caller owns the transaction. Both the order and source photos are read
// through branch RLS. Copies retain their own references when the customer
// profile is changed later; importing again only fills missing slots.
export async function copyContractCustomerPhotos(db:Pick<PoolClient,'query'>,id:number,actor:number) {
  const order=(await db.query('SELECT customer_id FROM himoto.orders WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id])).rows[0];
  if(!order)throw new RecordPhotoError('Không tìm thấy hợp đồng.',404);
  if(!order.customer_id)return {copied:0};
  const result=await db.query(`INSERT INTO himoto.management_record_photos(entity_type,entity_id,slot,mime_type,data,updated_by,cloudinary_public_id,cloudinary_cloud_name,cloudinary_version,object_bucket,object_key,object_etag,storage_sha256,storage_bytes)
    SELECT 'contracts',$1,s.destination,p.mime_type,p.data,$3,p.cloudinary_public_id,p.cloudinary_cloud_name,p.cloudinary_version,
      p.object_bucket,p.object_key,p.object_etag,p.storage_sha256,p.storage_bytes
    FROM (${customerDocumentSources}) s JOIN himoto.management_record_photos p
      ON p.entity_type=s.entity_type AND p.entity_id=s.entity_id AND p.slot=s.slot AND p.xmin::text=s.revision
    ON CONFLICT(entity_type,entity_id,slot) DO NOTHING`,[id,order.customer_id,actor]);
  return {copied:result.rowCount||0};
}
