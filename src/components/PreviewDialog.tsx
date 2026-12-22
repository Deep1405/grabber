import { useEffect, useRef, useState } from 'react';
import type { Item } from '../types';
import { CATEGORY_LABELS } from '../categories';
import { Icon } from './Icons';

interface PreviewDialogProps {
  item: Item;
  previewSrc: string;
  downloadUrl: string;
  onClose: () => void;
}

export function PreviewDialog({ item, previewSrc, downloadUrl, onClose }: PreviewDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [item.id, previewSrc]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  const close = () => dialogRef.current?.close();

  return (
    <dialog
      ref={dialogRef}
      className="preview-dialog"
      aria-labelledby="preview-title"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialogRef.current) close();
      }}
    >
      <div className="preview-card">
        <header className="preview-header">
          <div>
            <h2 id="preview-title">{item.name}</h2>
            <p>
              {CATEGORY_LABELS[item.category]}
              {item.poster ? ' (video poster)' : ''} · {item.hostname}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={close} aria-label="Close preview">
            <Icon name="close" size={20} />
          </button>
        </header>

        <div className="preview-body">
          {failed ? (
            <p className="preview-error" role="status">
              Preview unavailable. The file may be offline, too large for preview, or the source declined
              the request. You can still try downloading it.
            </p>
          ) : item.category === 'image' ? (
            <img src={previewSrc} alt={`Preview of ${item.name}`} onError={() => setFailed(true)} />
          ) : item.category === 'audio' ? (
            <audio controls preload="metadata" src={previewSrc} onError={() => setFailed(true)}>
              Your browser cannot play this audio file.
            </audio>
          ) : (
            <video
              controls
              playsInline
              preload="metadata"
              src={previewSrc}
              onError={() => setFailed(true)}
            >
              Your browser cannot play this video file.
            </video>
          )}
        </div>

        <footer className="preview-footer">
          <p className="preview-note">
            Previews load on demand through Grabber. Media never plays automatically.
          </p>
          <a className="button secondary" href={downloadUrl}>
            <Icon name="download" size={18} />
            Download this file
          </a>
        </footer>
      </div>
    </dialog>
  );
}
