export type AccountRole = "buyer" | "broker" | "admin";

export function isPublicBuyerListing(pathname: string): boolean {
  return /^\/buyer\/properties(?:\/[^/]+)?\/?$/.test(pathname);
}

export function roleHome(role: unknown): string {
  return role === "buyer" || role === "broker" || role === "admin" ? `/${role}` : "/login?reason=account-unavailable";
}

export function canAccessRole(required: AccountRole, account: { role?: unknown; accountStatus?: unknown }): boolean {
  return account.role === required && account.accountStatus !== "inactive";
}

// Public navigation is a hint only. Protected pages still verify the profile.
export function navigationRole(account?: { role?: unknown; accountStatus?: unknown }): AccountRole | null {
  if (!account || account.accountStatus === "inactive") return null;
  const role = account.role;
  return role === "buyer" || role === "broker" || role === "admin" ? role : null;
}

export function loginFor(path: string) {
  return "/login?returnTo=" + encodeURIComponent(path);
}

export function afterLogin(role: unknown, search: string) {
  const home = roleHome(role);
  if (home.startsWith("/login")) return home;
  const params = new URLSearchParams(search);
  if (role === "buyer" && params.get("study") === "1") return "/survey";
  const target = params.get("returnTo");
  if (!target || !target.startsWith("/") || target.includes("\\") || [...target].some(char => char.charCodeAt(0) < 32)) return home;
  const path = target.split(/[?#]/, 1)[0];
  if (!/^\/[a-z]+(?:\/[a-zA-Z0-9_.~-]+)*$/.test(path) || path.split("/").some(part => part === "." || part === "..")) return home;
  return path === home || path.startsWith(home + "/") ? target : home;
}

// A native click can beat React hydration. Keep that link valid without JS handlers.
export function logoDestination(role: AccountRole | null | undefined) {
  return role === undefined ? "/home" : role === null ? "/" : roleHome(role);
}
