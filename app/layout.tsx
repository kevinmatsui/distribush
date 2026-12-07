import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Distribution Engine", template: "%s" },
  description: "Internal tool: format radar, content factory, post & test, amplify, measure.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
