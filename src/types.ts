export type Category = 'image' | 'video' | 'audio' | 'document' | 'archive' | 'subtitle' | 'data';

export type FilterValue = 'all' | Category;

export interface Variant {
  id: string;
  label: string;
}

export interface Item {
  id: string;
  name: string;
  category: Category;
  hostname: string;
  size: number | null;
  poster: boolean;
  preview: boolean;
  thumb: boolean;
  variants: Variant[] | null;
}

export interface ScanLimits {
  maxItems: number;
  batchMaxFiles: number;
  fileMaxBytes: number;
  batchMaxBytes: number;
}

export interface Scan {
  id: string;
  hostname: string;
  title: string | null;
  direct: boolean;
  truncated: boolean;
  count: number;
  expiresAt: number;
  limits: ScanLimits;
  items: Item[];
}

export interface JobFailure {
  name: string;
  reason: string;
}

export type JobState = 'preparing' | 'ready' | 'streaming' | 'error' | 'cancelled';

export interface JobStatus {
  jobId: string;
  state: JobState;
  total: number;
  completed: number;
  current: string | null;
  bytes: number;
  archiveName: string;
  failures: JobFailure[];
  message: string | null;
}

export interface ApiErrorPayload {
  code: string;
  message: string;
  hint?: string;
}
