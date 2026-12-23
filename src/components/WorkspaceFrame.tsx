"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Menu, X } from "lucide-react";
import AppLogo from "@/components/AppLogo";
import { ThemeToggle } from "@/components/ThemeController";

export default function WorkspaceFrame({ label, home, navigation, children, standalone = false }: {
  standalone?: boolean;
  label: string;
  home: string;
  navigation: (close?: () => void) => ReactNode;
  children: ReactNode;
}) {
  const contentId = useId();
  const dialogId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (standalone) return;
    const desktop = window.matchMedia("(min-width: 1280px)");
    const sync = () => {
      if (desktop.matches) dialog.current?.close();
    };
    desktop.addEventListener("change", sync);
    return () => desktop.removeEventListener("change", sync);
  }, [standalone]);
  useEffect(() => {
    if (expanded) dialog.current?.showModal();
    else dialog.current?.close();
  }, [expanded]);
  const close = () => setExpanded(false);

  return (
    <div className={standalone ? "contents" : "workspace-frame"}>
      {!standalone && <>
        <a href={`#${contentId}`} className="skip-link" onClick={() => document.getElementById(contentId)?.focus()}>Skip to content</a>
        <div className="workspace-sidebar">
          <Link href={home} className="workspace-brand">
            <AppLogo alt="" className="workspace-mark" />
            <span><strong>LiBot</strong><small>{label}</small></span>
          </Link>
          <nav className="workspace-desktop-nav" aria-label={`${label} navigation`}>{navigation()}</nav>
          <div className="workspace-tools"><ThemeToggle showLabel /></div>
          <button type="button" className="workspace-menu-button" aria-haspopup="dialog" aria-controls={dialogId} aria-expanded={expanded} onClick={() => setExpanded(true)}>
            <Menu size={19} aria-hidden="true" /> Menu
          </button>
        </div>
        <dialog ref={dialog} onClose={close} id={dialogId} aria-label={`${label} navigation`} className="workspace-dialog" onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
          <div className="workspace-dialog-inner">
            <div className="workspace-dialog-heading">
              <strong>{label}</strong>
              <button type="button" aria-label="Close navigation" onClick={close} className="ui-icon-button"><X size={21} aria-hidden="true" /></button>
            </div>
            <nav aria-label={`${label} navigation`}>{navigation(close)}</nav>
            <div className="workspace-dialog-tools"><ThemeToggle showLabel /></div>
          </div>
        </dialog>
      </>}
      <div className={standalone ? "contents" : "workspace-content"} id={contentId} tabIndex={standalone ? undefined : -1}>{children}</div>
    </div>
  );
}
