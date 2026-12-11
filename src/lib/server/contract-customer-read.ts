/** The corrected profile and signed snapshot use the same precedence as contract detail. */
export function savedContractCustomerNameSql(order = 'o') {
  return `COALESCE(NULLIF(${order}.draft_payload #>> '{management_composer,profile,customer,name}',''),
    NULLIF(${order}.draft_payload #>> '{management_composer,draft,customer,name}',''))`;
}
export const CONTRACT_CUSTOMER_NAME_SQL = `COALESCE(${savedContractCustomerNameSql()},c.name,o.customer_name)`;
export const CONTRACT_CUSTOMER_PHONE_SQL = "COALESCE(o.draft_payload->'management_composer'->'profile'->'customer'->>'phone',c.phone,o.customer_phone)";
