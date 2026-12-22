import type { ReactNode } from 'react';
import type { Category } from '../types';

export type IconName =
  | 'search'
  | 'download'
  | 'eye'
  | 'close'
  | 'check'
  | 'image'
  | 'video'
  | 'audio'
  | 'document'
  | 'archive'
  | 'subtitle'
  | 'data'
  | 'spinner'
  | 'shield'
  | 'info'
  | 'alert'
  | 'link';

const PATHS: Record<IconName, ReactNode> = {
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M16.5 16.5 21 21" />
    </>
  ),
  download: (
    <>
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 21h14" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  close: (
    <>
      <path d="m6 6 12 12" />
      <path d="M18 6 6 18" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="8.5" cy="9.5" r="1.6" />
      <path d="m21 15.5-4.5-4.5L5 20" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="5.5" width="12.5" height="13" rx="2.5" />
      <path d="m15.5 10.2 5-2.7v9l-5-2.7" />
    </>
  ),
  audio: (
    <>
      <path d="M9 17.5V5.5l10-2v11.8" />
      <circle cx="6.5" cy="17.5" r="2.5" />
      <circle cx="16.5" cy="15.3" r="2.5" />
    </>
  ),
  document: (
    <>
      <path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8Z" />
      <path d="M14 3v5h5" />
      <path d="M8.5 13h7" />
      <path d="M8.5 16.5h5" />
    </>
  ),
  archive: (
    <>
      <path d="m3 7.5 9-4 9 4v9l-9 4-9-4Z" />
      <path d="m3 7.5 9 4 9-4" />
      <path d="M12 11.5V20.5" />
      <path d="M7.5 5.5 16.5 9.5" />
    </>
  ),
  subtitle: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M7 12.5h4" />
      <path d="M13 12.5h4" />
      <path d="M7 16h2" />
      <path d="M11 16h6" />
    </>
  ),
  data: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M3 9.5h18" />
      <path d="M3 14.5h18" />
      <path d="M9 4v16" />
    </>
  ),
  spinner: <path d="M12 3a9 9 0 1 0 9 9" />,
  shield: (
    <>
      <path d="m12 3 7 2.8v5.7c0 4.4-2.9 7.5-7 9.5-4.1-2-7-5.1-7-9.5V5.8Z" />
      <path d="m9 12 2.2 2.2L15 10.5" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5" />
      <path d="M12 7.6v.2" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3.5 21.5 20h-19Z" />
      <path d="M12 10v4.5" />
      <path d="M12 17.4v.2" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2" />
      <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
    </>
  ),
};

export function Icon({
  name,
  size = 20,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

export function CategoryIcon({ category, size = 22 }: { category: Category; size?: number }) {
  return <Icon name={category} size={size} />;
}

export function LogoMark() {
  return (
    <span className="logo-mark" aria-hidden="true">
      <Icon name="download" size={24} />
    </span>
  );
}
