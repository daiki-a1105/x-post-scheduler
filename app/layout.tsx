import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "X Post Scheduler",
  description: "Schedule and manage your X (Twitter) posts",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}
