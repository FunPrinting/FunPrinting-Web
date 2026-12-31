'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import Navbar from '@/components/Navbar';
import Footer from '@/components/Footer';
import { Toaster } from 'react-hot-toast';
import { isPartnerPortalPath } from '@/lib/partnerPortal';

interface ConditionalLayoutProps {
  children: React.ReactNode;
}

export default function ConditionalLayout({ children }: ConditionalLayoutProps) {
  const pathname = usePathname();
  const [isAdminSubdomain, setIsAdminSubdomain] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const hostname = window.location.hostname.toLowerCase();
      const parts = hostname.split('.');
      const isLocal = hostname.includes('localhost') || hostname === '127.0.0.1';
      setIsAdminSubdomain(parts.length > (isLocal ? 1 : 2) && parts[0] === 'admin');
    }
  }, []);

  // Check if current view is an admin route or on the admin subdomain
  const isAdminView = pathname.startsWith('/admin') || isAdminSubdomain;

  if (isAdminView) {
    // For admin portal, never show customer navbar or customer footer
    return (
      <div className="min-h-screen">
        {children}
      </div>
    );
  }

  const toaster = (
    <Toaster
      position="top-right"
      toastOptions={{
        duration: 4000,
        className: '!rounded-xl !border !bg-popover !text-popover-foreground !shadow-lg !text-sm',
      }}
    />
  );
  // Signed-in partner pages are a separate work tool with their own navbar
  // (src/app/partner/(portal)/layout.tsx); /partner itself keeps the customer chrome
  if (isPartnerPortalPath(pathname)) {
    return (
      <>
        {toaster}
        {children}
      </>
    );
  }
  // An order chat thread (/chat/<id>) is a full-height messenger screen with its own header
  const isChatThread = /^\/chat\/[^/]+/.test(pathname);

  // For regular customer routes, show customer navbar and footer
  return (
    <>
      {toaster}
      <div className="min-h-screen flex flex-col">
        {isChatThread ? null : <Navbar />}
        <main id="main" className="flex-grow">
          {children}
        </main>
        {isChatThread ? null : <Footer />}
      </div>
    </>
  );
}
