import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Sign in to the FunPrinting app',
  robots: { index: false, follow: false },
};

export default function CustomerAppAuthLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
