import { ArrowUpRight, Clock3, SquareArrowUpRight, Star, UserRound } from 'lucide-react';
import { useGrafanaUrl } from '../game/services';
import type { Incident, Review } from '../game/session';
import { LabLogo } from './LabLogo';

function Stars({ rating }: { rating: number }) {
  return (
    <span className="stars" aria-label={`${rating} out of 5 stars`}>
      {Array.from({ length: 5 }, (_, i) => {
        const filled = i < rating;
        return (
          <Star
            key={i}
            size={15}
            strokeWidth={1}
            color={filled ? 'var(--star)' : 'var(--star-empty)'}
            fill={filled ? 'var(--star)' : 'var(--star-empty)'}
          />
        );
      })}
    </span>
  );
}

function ReviewItem({ review }: { review: Review }) {
  return (
    <li className="review">
      <span className="review__avatar" style={{ background: review.color }}>
        {review.initials}
      </span>
      <div>
        <div className="review__top">
          <Stars rating={review.rating} />
          <span className="review__time">{review.minutesAgo} min ago</span>
        </div>
        <p className="review__text">{review.text}</p>
      </div>
    </li>
  );
}

export function IncidentPanel({ number, incident }: { number: number; incident: Incident }) {
  const grafanaUrl = useGrafanaUrl();

  return (
    <aside className="incident">
      <h1 className="incident__title">
        Incident {String(number).padStart(2, '0')} — {incident.title}
      </h1>
      <p className="incident__summary">{incident.summary}</p>

      <div className="incident__divider incident__divider--top" />

      <dl className="meta">
        <dt>
          <SquareArrowUpRight className="meta__icon" size={17} strokeWidth={1.6} />
          <span className="meta__label">Impact</span>
        </dt>
        <dd>{incident.impact}</dd>
        <dt>
          <Clock3 className="meta__icon" size={17} strokeWidth={1.6} />
          <span className="meta__label">Reported</span>
        </dt>
        <dd>{incident.reported}</dd>
        <dt>
          <UserRound className="meta__icon" size={17} strokeWidth={1.6} />
          <span className="meta__label">Affects</span>
        </dt>
        <dd>{incident.affects}</dd>
      </dl>

      <a className="grafana-btn" href={grafanaUrl} target="_blank" rel="noopener noreferrer">
        <LabLogo size={18} className="grafana-btn__logo" />
        <span className="grafana-btn__label">Open Grafana</span>
        <ArrowUpRight size={20} strokeWidth={2} />
      </a>

      <div className="incident__divider incident__divider--mid" />

      <section className="reviews">
        <h2 className="reviews__title">User reviews</h2>
        <ul className="reviews__list">
          {incident.reviews.map((review) => (
            <ReviewItem key={`${review.initials} ${review.text}`} review={review} />
          ))}
        </ul>
      </section>
    </aside>
  );
}
