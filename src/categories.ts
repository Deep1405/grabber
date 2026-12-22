import type { Category, FilterValue } from './types';

export const CATEGORY_LABELS: Record<Category, string> = {
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
  document: 'Document',
  archive: 'Archive',
  subtitle: 'Subtitle',
  data: 'Data',
};

export const CATEGORY_PLURALS: Record<Category, string> = {
  image: 'Images',
  video: 'Video',
  audio: 'Audio',
  document: 'Documents',
  archive: 'Archives',
  subtitle: 'Subtitles',
  data: 'Data',
};

export const CATEGORY_ORDER: Category[] = [
  'image',
  'video',
  'audio',
  'document',
  'archive',
  'subtitle',
  'data',
];

export const FILTERS: Array<{ value: FilterValue; label: string }> = [
  { value: 'all', label: 'All' },
  ...CATEGORY_ORDER.map((category) => ({ value: category, label: CATEGORY_PLURALS[category] })),
];

export function filterLabel(filter: FilterValue): string {
  return filter === 'all' ? 'All' : CATEGORY_PLURALS[filter];
}
