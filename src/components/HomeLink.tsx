"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { logoDestination } from "@/lib/role-access";
import { useNavigationRole } from "./AccountStatusGuard";

export default function HomeLink({ className, children }: { className: string; children: ReactNode }) {
  const role = useNavigationRole();
  return <Link className={className} href={logoDestination(role)} prefetch={false}>{children}</Link>;
}
