import { notFound } from 'next/navigation';

import TvTestClient from './TvTestClient';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export default function TvHlsTestPage() {
  if (process.env.NODE_ENV !== 'development') notFound();
  return <TvTestClient />;
}
