import type { Metadata, Viewport } from "next";
import "./globals.css";
import { T } from "@/i18n";

export const metadata: Metadata = {
  title: T.app.title,
  description: T.app.zone,
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#1f2126",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
