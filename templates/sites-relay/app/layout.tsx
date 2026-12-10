import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Notex Relay · 내 PC 연결",
  description: "Slack 요청을 내 PC의 Codex로 연결합니다.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko">
      <body className="antialiased">{children}</body>
    </html>
  );
}
