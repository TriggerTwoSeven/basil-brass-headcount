"use client";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

export function Nav() {
  const p = usePathname();
  // Settings and Gmail connect only work on the owner's own computer, so they are not offered on a public deployment.
  const [local, setLocal] = useState(false);
  useEffect(() => { setLocal(["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)); }, []);
  const on = (href: string) => (href === "/" ? p === "/" || p.startsWith("/events") : p.startsWith(href));
  return (
    <nav className="nav" aria-label="Main">
      <a href="/" className={on("/") ? "on" : ""}>Overview</a>
      {local && <a href="/settings" className={on("/settings") || on("/setup") ? "on" : ""}>Settings</a>}
    </nav>
  );
}
