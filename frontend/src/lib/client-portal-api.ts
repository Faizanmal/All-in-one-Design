const API_BASE = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

export type ClientPortalRevision = {
  version_number: number;
  version_label: string;
  content_hash: string;
  thumbnail_url: string | null;
  created_at: string;
};
export type ClientPortalProject = { id: string; name: string; revisions: ClientPortalRevision[] };
export type ClientPortalData = {
  client: { name: string; company: string };
  agency: { name: string };
  welcome_message: string;
  projects: ClientPortalProject[];
  allow_comments: boolean;
  allow_approvals: boolean;
  expires_at: string;
};
export type ClientApproval = {
  id: string;
  project_id: number;
  project_name?: string;
  snapshot_version: number;
  revision_hash: string;
  decision: 'approved' | 'changes_requested';
  message: string;
  reviewer_name: string;
  created_at: string;
  trace_id: string;
};

export class ClientPortalRequestError extends Error {
  traceId?: string;
  status?: number;
  constructor(message: string, status?: number, traceId?: string) {
    super(message);
    this.name = 'ClientPortalRequestError';
    this.status = status;
    this.traceId = traceId;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const signal = init.signal
    ? AbortSignal.any([init.signal, AbortSignal.timeout(15000)])
    : AbortSignal.timeout(15000);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      signal,
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...init.headers },
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new ClientPortalRequestError('The request timed out. Retry to check the current portal state.');
    }
    throw error;
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ClientPortalRequestError(
      body.error || 'The client review link is unavailable.',
      response.status,
      body.trace_id,
    );
  }
  return response.json() as Promise<T>;
}

export function getClientPortal(token: string, signal?: AbortSignal) {
  return request<ClientPortalData>(`/whitelabel/portal/${encodeURIComponent(token)}/`, { signal });
}
export function getClientApprovals(token: string, signal?: AbortSignal) {
  return request<ClientApproval[]>(`/whitelabel/portal/${encodeURIComponent(token)}/approvals/`, { signal });
}
export function submitClientApproval(token: string, input: {
  project_id: number;
  snapshot_version: number;
  decision: 'approved' | 'changes_requested';
  message: string;
}, signal?: AbortSignal) {
  return request<ClientApproval>(`/whitelabel/portal/${encodeURIComponent(token)}/approvals/`, {
    method: 'POST', body: JSON.stringify(input), signal,
  });
}
