const sections = ["dashboard", "buyers", "brokers", "verification", "properties", "reports", "tourLogs", "profile"] as const;

export type AdminSection = typeof sections[number];

export function adminSection(value: string | null): AdminSection {
  return sections.find(section => section === value) ?? "dashboard";
}

export function adminHref(section: AdminSection) {
  return section === "dashboard" ? "/admin" : "/admin?section=" + section;
}
