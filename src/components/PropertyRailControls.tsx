"use client";

import { useEffect, useState, type RefObject } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";

export default function PropertyRailControls({ rail, title, count, className }: {
  rail: RefObject<HTMLDivElement | null>;
  title: string;
  count: number;
  className: string;
}) {
  const [edges, setEdges] = useState({ left: false, right: false });

  useEffect(() => {
    const row = rail.current;
    if (!row || !count) return;
    const measure = () => {
      const left = row.scrollLeft > 1;
      const right = row.scrollWidth - row.clientWidth - row.scrollLeft > 1;
      setEdges(prev => prev.left === left && prev.right === right ? prev : { left, right });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    if (row.firstElementChild) observer.observe(row.firstElementChild);
    row.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      row.removeEventListener("scroll", measure);
    };
  }, [rail, count]);

  if (!count || (!edges.left && !edges.right)) return null;
  function move(direction: number) {
    const row = rail.current;
    if (row) row.scrollBy({ left: direction * row.clientWidth, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  return <>
    <button type="button" disabled={!edges.left} onClick={() => move(-1)} aria-label={`Scroll ${title} left`} className={className}><ArrowLeft size={17} /></button>
    <button type="button" disabled={!edges.right} onClick={() => move(1)} aria-label={`Scroll ${title} right`} className={className}><ArrowRight size={17} /></button>
  </>;
}
