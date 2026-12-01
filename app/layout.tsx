import "./globals.css";
import type { Metadata } from "next";
import { Archivo, Schibsted_Grotesk } from "next/font/google";
import { Nav } from "./nav";

const sans = Schibsted_Grotesk({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
// Archivo has a width axis: at its narrowest and heaviest it gives the condensed display look.
const display = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-display", display: "swap" });

export const metadata: Metadata = {
  title: "Basil & Brass: headcount",
  description: "Know exactly who is coming. Invites, reminders, replies and one reliable final headcount.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${display.variable}`}>
      <body>
        <header className="top">
          <a href="/" className="mark">Basil <i>&amp;</i> Brass</a>
          <Nav />
        </header>
        <main className="wrap">{children}</main>
      </body>
    </html>
  );
}
