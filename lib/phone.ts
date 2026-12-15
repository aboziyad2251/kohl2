export function normalizeSaudiPhone(rawPhone: string): string {
  const digitsOnly = rawPhone.replace(/\D/g, "");

  if (digitsOnly.startsWith("00966") && digitsOnly.length === 14) {
    return `+${digitsOnly.slice(2)}`;
  }

  if (digitsOnly.startsWith("966") && digitsOnly.length === 12) {
    return `+${digitsOnly}`;
  }

  if (digitsOnly.startsWith("05") && digitsOnly.length === 10) {
    return `+966${digitsOnly.slice(1)}`;
  }

  if (digitsOnly.startsWith("5") && digitsOnly.length === 9) {
    return `+966${digitsOnly}`;
  }

  return rawPhone.trim();
}

export function canonicalSaudiPhone(rawPhone: string): string {
  return normalizeSaudiPhone(rawPhone).replace(/^\+/, "");
}
