/** The corrected profile and signed snapshot use the same precedence as contract detail. */
export function savedContractCustomerNameSql(order = 'o') {
  return `COALESCE(NULLIF(${order}.draft_payload #>> '{management_composer,profile,customer,name}',''),
    NULLIF(${order}.draft_payload #>> '{management_composer,draft,customer,name}',''))`;
}
export const CONTRACT_CUSTOMER_NAME_SQL = `COALESCE(${savedContractCustomerNameSql()},c.name,o.customer_name)`;
export const CONTRACT_CUSTOMER_PHONE_SQL = "COALESCE(o.draft_payload->'management_composer'->'profile'->'customer'->>'phone',c.phone,o.customer_phone)";
export const CONTRACT_DRIVER_CUSTOMER_SQL = `c.name AS linked_customer_name, c.driver_license_number AS linked_customer_driver_license_number,
  c.driver_license_issued_on::text AS linked_customer_driver_license_issued_on, o.customer_name AS original_customer_name,
  o.draft_payload #>> '{management_composer,draft,customer,name}' AS signed_customer_name`;
