export type PriceBasis = "sale" | "monthly_rent" | "sample";
export const priceBasisOptions: { value: PriceBasis; label: string }[] = [
  { value: "sale", label: "Sale price" },
  { value: "monthly_rent", label: "Monthly rent" },
  { value: "sample", label: "Sample price · not an offer" },
];

export function parsePriceBasis(value: unknown): PriceBasis | "" {
  return value === "sale" || value === "monthly_rent" || value === "sample" ? value : "";
}

export function priceBasisLabel(value: unknown): string {
  return priceBasisOptions.find((option) => option.value === parsePriceBasis(value))?.label ?? "Listed price";
}
