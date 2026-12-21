'use client';

import { useParams } from 'next/navigation';
import { ClientApprovalPortal } from '@/components/whitelabel/ClientApprovalPortal';

export default function ClientPortalPage() {
  const params = useParams<{ token: string }>();
  return <ClientApprovalPortal token={params.token} />;
}
