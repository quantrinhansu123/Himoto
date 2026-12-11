export function normalizeCustomerLookup(input: string) {
  return /^[+\d\s.()-]+$/.test(input)
    ? input.replace(/\D/g, '')
    : input.trim().replace(/\s/g, '').toUpperCase();
}

export function validCustomerLookup(input: string) {
  const value = normalizeCustomerLookup(input);
  return /^\d{6,15}$/.test(value) || (value.length >= 4 && value.length <= 100 && /[A-Z]/.test(value));
}
