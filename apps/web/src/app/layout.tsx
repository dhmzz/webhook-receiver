import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'wh.catch — Webhook Catcher & Inspector',
  description: 'Raw-first webhook ingestion, real-time inspection, diffing, and SSRF-safe replay.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="bg-zinc-950 text-zinc-200 antialiased overflow-hidden">
        {children}
      </body>
    </html>
  );
}
