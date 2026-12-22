import { useEffect, useState } from 'react';
import type { Item } from '../types';
import { CATEGORY_LABELS } from '../categories';
import { formatBytes } from '../format';
import { CategoryIcon, Icon } from './Icons';

interface ResultRowProps {
  item: Item;
  checked: boolean;
  activeVariantId: string | undefined;
  previewSrc: string;
  downloadUrl: string;
  onToggle: (id: string) => void;
  onVariantChange: (id: string, variantId: string) => void;
  onPreview: (item: Item) => void;
}

export function ResultRow({
  item,
  checked,
  activeVariantId,
  previewSrc,
  downloadUrl,
  onToggle,
  onVariantChange,
  onPreview,
}: ResultRowProps) {
  const [thumbFailed, setThumbFailed] = useState(false);

  useEffect(() => {
    setThumbFailed(false);
  }, [previewSrc]);

  const showThumb = item.thumb && !thumbFailed;
  const sizeText = item.size === null ? 'Unknown size' : formatBytes(item.size);

  return (
    <li className={`result${checked ? ' is-selected' : ''}`}>
      <label className="result-check">
        <input
          type="checkbox"
          checked={checked}
          onChange={() => onToggle(item.id)}
          aria-label={`Select ${item.name}`}
        />
        <span className="checkbox-box" aria-hidden="true">
          <Icon name="check" size={14} />
        </span>
      </label>

      {item.preview ? (
        <button
          type="button"
          className="result-thumb"
          onClick={() => onPreview(item)}
          tabIndex={-1}
          aria-hidden="true"
          title="Preview"
        >
          {showThumb ? (
            <img
              src={previewSrc}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setThumbFailed(true)}
            />
          ) : (
            <CategoryIcon category={item.category} />
          )}
        </button>
      ) : (
        <div className="result-thumb is-static" aria-hidden="true">
          <CategoryIcon category={item.category} />
        </div>
      )}

      <div className="result-info">
        {item.preview ? (
          <button type="button" className="result-name as-button" onClick={() => onPreview(item)}>
            {item.name}
          </button>
        ) : (
          <span className="result-name">{item.name}</span>
        )}

        <div className="result-meta">
          <span className={`badge badge-${item.category}`}>{CATEGORY_LABELS[item.category]}</span>
          {item.poster && <span className="badge badge-poster">Video poster</span>}
          <span className="meta-host" title={item.hostname}>
            {item.hostname}
          </span>
          <span className="meta-dot" aria-hidden="true">
            ·
          </span>
          <span>{sizeText}</span>
        </div>

        {item.variants && item.variants.length > 0 && (
          <div className="result-variant">
            <label htmlFor={`variant-${item.id}`}>Version</label>
            <select
              id={`variant-${item.id}`}
              value={activeVariantId ?? item.variants[0].id}
              onChange={(event) => onVariantChange(item.id, event.target.value)}
            >
              {item.variants.map((variant, index) => (
                <option key={variant.id} value={variant.id}>
                  {variant.label}
                  {index === 0 ? ' — default' : ''}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <div className="result-actions">
        {item.preview && (
          <button
            type="button"
            className="icon-btn preview-action"
            onClick={() => onPreview(item)}
            aria-label={`Preview ${item.name}`}
            title="Preview"
          >
            <Icon name="eye" size={19} />
          </button>
        )}
        <a
          className="icon-btn"
          href={downloadUrl}
          aria-label={`Download ${item.name}`}
          title="Download this file"
        >
          <Icon name="download" size={19} />
        </a>
      </div>
    </li>
  );
}
