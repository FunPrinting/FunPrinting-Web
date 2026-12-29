import type { Metadata } from 'next';
import DownloadView from '@/components/download/DownloadView';
import { fetchDownloadsCatalog } from '@/lib/downloads/github';
import { generateMetadata as generateSEOMetadata } from '@/lib/seo';

export const metadata: Metadata = {
  ...generateSEOMetadata({
    title: 'Get the FunPrinting apps',
    description: 'Download FunPrinting for Android, Windows, macOS or Linux, add it to your iPhone Home Screen, or get the FunPrinting Partner apps for your print shop.',
    keywords: 'fun printing app, funprinting apk, funprinting desktop, print shop app, funprinting partner',
    url: '/download',
  }),
  title: 'Get the FunPrinting apps',
};

// Reads ?for=, so the page renders per request. GitHub lookups are cached for 5 minutes (see github.ts).
export default async function DownloadPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [catalog, params] = await Promise.all([fetchDownloadsCatalog(), searchParams]);
  const raw = params.for;
  const forParam = (Array.isArray(raw) ? raw[0] : raw) ?? null;
  return <DownloadView catalog={catalog} forParam={forParam} />;
}
