const peso = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

/** Read both numeric prices and legacy strings containing currency separators. */
export function parsePropertyPrice(value: string | number | undefined): number | null {
  const normalized = String(value ?? "").trim().replace(/^(?:₱|PHP)\s*/i, "").replace(/,/g, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const amount = Number(normalized);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

export function formatPropertyPrice(value: string | number | undefined): string {
  const amount = parsePropertyPrice(value);
  return amount === null ? "Contact for price" : peso.format(amount);
}
