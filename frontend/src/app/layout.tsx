import './globals.css';

export const metadata = {
  title: 'AeroRoute AI',
  description: 'Intelligent EV Routing Platform',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark">
      <body className="bg-black text-white overflow-hidden selection:bg-blue-500/30">
        {children}
      </body>
    </html>
  );
}
