"use client";

import { usePathname } from "next/navigation";
import { useDisclosure } from "@/hooks/useDisclosure";
import Link from "next/link";
import { ChevronDown, LogOut, Settings, UserRound } from "lucide-react";

export default function BuyerAccountMenu({ onSignOut, signingOut = false, photo }: { onSignOut: () => void; signingOut?: boolean; photo?: string | null }) {
  const { open, setOpen, root, trigger, id } = useDisclosure();
  const path = usePathname();

  return <div ref={root} className="relative">
    <button ref={trigger} type="button" onClick={() => setOpen((value) => !value)} aria-label="Account menu" aria-expanded={open} aria-controls={open ? id : undefined} className="flex h-11 items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-2.5 text-slate-700 transition-colors hover:bg-slate-100">
      {photo ? <span role="img" aria-label="Profile picture" style={{ backgroundImage: `url(${photo})` }} className="h-7 w-7 rounded-full bg-cover bg-center" /> : <UserRound size={18} />}
      <ChevronDown size={16} aria-hidden="true" className={open ? "rotate-180" : undefined} />
    </button>
    {open && <nav id={id} aria-label="Buyer account" className="account-popover absolute right-0 top-[calc(100%+0.75rem)] z-50 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white p-2 shadow-2xl">
      <div className="border-b border-slate-100 px-3 py-3"><p className="text-sm font-semibold text-slate-900">LiBot account</p><p className="mt-0.5 text-xs text-slate-500">Profile and preferences</p></div>
      <Link href="/buyer/profile" aria-current={path === "/buyer/profile" ? "page" : undefined} onClick={() => setOpen(false)} className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium text-slate-700 hover:bg-slate-50"><UserRound size={18} />Profile</Link>
      <div className="border-t border-slate-100 pt-2"><Link href="/buyer/settings" aria-current={path === "/buyer/settings" ? "page" : undefined} onClick={() => setOpen(false)} className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium text-slate-700 hover:bg-slate-50"><Settings size={18} />Account settings</Link><button type="button" onClick={onSignOut} disabled={signingOut} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-60"><LogOut size={18} />{signingOut ? "Signing out…" : "Sign out"}</button></div>
    </nav>}
  </div>;
}
