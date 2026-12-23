"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useNavigationRole } from "@/components/AccountStatusGuard";
import { logoDestination } from "@/lib/role-access";

export default function ResolveHome() {
  const role = useNavigationRole();
  const router = useRouter();
  useEffect(() => {
    if (role !== undefined) router.replace(logoDestination(role));
  }, [role, router]);

  return <main className="grid min-h-screen place-items-center"><p role="status">Opening LiBot…</p></main>;
}
