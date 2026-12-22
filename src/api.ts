import type { ApiErrorPayload, JobStatus, Scan } from './types';

export class ApiRequestError extends Error {
  code: string;
  hint?: string;
  status: number;

  constructor(status: number, payload?: Partial<ApiErrorPayload>) {
    super(payload?.message || 'Something went wrong. Please try again.');
    this.name = 'ApiRequestError';
    this.code = payload?.code || 'unknown_error';
    this.hint = payload?.hint;
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    throw new ApiRequestError(0, {
      code: 'network_error',
      message: 'Grabber could not be reached. Check that the server is running and try again.',
    });
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    /* response was not JSON */
  }

  if (!response.ok) {
    const error = (payload as { error?: ApiErrorPayload } | null)?.error;
    throw new ApiRequestError(response.status, error);
  }
  return payload as T;
}

const postJson = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export function scanUrl(url: string): Promise<{ scan: Scan }> {
  return request<{ scan: Scan }>('/api/scan', postJson({ url }));
}

export function prepareZip(
  scanId: string,
  items: Array<{ id: string; variant?: string }>,
): Promise<{ job: JobStatus }> {
  return request<{ job: JobStatus }>('/api/zip', postJson({ scanId, items }));
}

export function fetchJob(jobId: string): Promise<{ job: JobStatus }> {
  return request<{ job: JobStatus }>(`/api/zip/${encodeURIComponent(jobId)}`);
}

export function cancelJob(jobId: string): Promise<{ cancelled: boolean }> {
  return request<{ cancelled: boolean }>(`/api/zip/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
}

function withVariant(base: string, variantId?: string): string {
  return variantId ? `${base}?v=${encodeURIComponent(variantId)}` : base;
}

export function previewUrl(scanId: string, itemId: string, variantId?: string): string {
  return withVariant(`/api/preview/${encodeURIComponent(scanId)}/${encodeURIComponent(itemId)}`, variantId);
}

export function itemDownloadUrl(scanId: string, itemId: string, variantId?: string): string {
  return withVariant(`/api/item/${encodeURIComponent(scanId)}/${encodeURIComponent(itemId)}`, variantId);
}

export function zipDownloadUrl(jobId: string): string {
  return `/api/zip/${encodeURIComponent(jobId)}/file`;
}
