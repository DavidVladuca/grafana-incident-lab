import { useEffect } from 'react';
import { TriangleAlert, X } from 'lucide-react';

interface NotYetPopoverProps {
  /** The signals that had not settled at the last call. */
  reasons: string[];
  onClose: () => void;
}

/**
 * Why a call to mark the incident as resolved came too early. It stays until it is closed or the player calls again:
 * a player goes to Grafana to check the reasons, and should find them on coming back.
 */
export function NotYetPopover({ reasons, onClose }: NotYetPopoverProps) {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  return (
    <div className="notyet">
      <TriangleAlert size={16} strokeWidth={2} />
      <strong className="notyet__title">Not resolved yet</strong>
      <button type="button" className="notyet__close" onClick={onClose} aria-label="Close">
        <X size={15} strokeWidth={2} />
      </button>
      <p className="notyet__when">At your last check:</p>
      <ul className="notyet__reasons">
        {reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </div>
  );
}
