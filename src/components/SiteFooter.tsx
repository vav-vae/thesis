"use client";

import Link from "next/link";
import HomeLink from "@/components/HomeLink";
import { useNavigationRole } from "@/components/AccountStatusGuard";
import { usePathname } from "next/navigation";
import { MapPin } from "lucide-react";
import AppLogo from "@/components/AppLogo";
import { isPublicBuyerListing } from "@/lib/role-access";

export default function SiteFooter() {
  const pathname = usePathname();
  const role = useNavigationRole();
  if (pathname !== "/" && !isPublicBuyerListing(pathname)) return null;

  return (
    <footer className="bg-[#062f35] text-white">
      <div className="mx-auto max-w-7xl px-4 py-5 sm:px-8 sm:py-12 lg:py-16">
        <div className="grid grid-cols-2 gap-4 border-b border-white/15 pb-4 sm:gap-10 sm:pb-10 md:grid-cols-[minmax(0,1.6fr)_1fr_1fr]">
          <div className="col-span-2 md:col-span-1">
            <HomeLink className="inline-flex items-center gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white"><AppLogo className="h-9 w-9" /></span>
              <span className="text-xl font-semibold tracking-tight">LiBot</span>
            </HomeLink>
            <p className="mt-2 flex items-center gap-2 text-sm text-white/60 sm:mt-5"><MapPin size={16} />Iloilo, Philippines</p>
          </div>
          <nav aria-label="Explore" className="flex flex-col items-start gap-3 text-sm">
            <h2 className="mb-1 font-semibold text-white">Explore</h2>
            <Link prefetch={false} href="/buyer/properties" className="text-white/80 transition-colors hover:text-white">Browse properties</Link>
            <Link prefetch={false} href="/buyer/properties?tour=1" className="text-white/80 transition-colors hover:text-white">Virtual tours</Link>
          </nav>
          <nav aria-label="Account" className="flex flex-col items-start gap-3 text-sm">
            <h2 className="mb-1 font-semibold text-white">Account</h2>
            {role ? <HomeLink className="text-white/80 hover:text-white">Dashboard</HomeLink> : role === null && <>
            <Link href="/login" className="text-white/80 transition-colors hover:text-white">Sign in</Link>
            <Link href="/register/choose" className="text-white/80 transition-colors hover:text-white">Create an account</Link>
            </>}
          </nav>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pt-3 text-xs text-white/55 sm:pt-6">
          <span>© {new Date().getFullYear()} LiBot. All rights reserved.</span>
          <Link href="/install" className="font-semibold text-white/80 transition-colors hover:text-white">Install LiBot</Link>
        </div>
      </div>
    </footer>
  );
}
