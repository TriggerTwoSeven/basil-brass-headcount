"use client";
import { usePathname } from "next/navigation";

export function Nav() {
  const p = usePathname();
  const on = (href: string) => (href === "/" ? p === "/" || p.startsWith("/events") : p.startsWith(href));
  return (
    <nav className="nav" aria-label="Main">
      <a href="/" className={on("/") ? "on" : ""}>Overview</a>
      <a href="/settings" className={on("/settings") || on("/setup") ? "on" : ""}>Settings</a>
    </nav>
  );
}
