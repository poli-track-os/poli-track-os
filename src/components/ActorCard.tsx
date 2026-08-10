import { Link } from 'react-router';
import { ExternalLink } from 'lucide-react';
import type { Actor } from '@/data/domain';

const ActorCard = ({ actor }: { actor: Actor }) => {
  return (
    <article className="brutalist-border p-4 hover:bg-secondary transition-colors">
      <Link
        to={`/actors/${actor.id}`}
        aria-label={`View ${actor.name} profile`}
        className="block"
      >
        <div className="flex items-start gap-3 mb-2">
          {actor.photoUrl ? (
            <img
              src={actor.photoUrl}
              alt={actor.name}
              className="w-10 h-10 rounded-full object-cover border border-border flex-shrink-0"
              loading="lazy"
              onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
            />
          ) : (
            <div className="w-10 h-10 rounded-full bg-secondary border border-border flex-shrink-0 flex items-center justify-center text-[10px] font-mono text-muted-foreground">
              {actor.name.split(' ').map((p) => p[0]).slice(0, 2).join('')}
            </div>
          )}
          <div className="flex-1 min-w-0">
            <h3 className="font-bold text-sm truncate">{actor.name}</h3>
            <p className="text-xs text-muted-foreground font-mono truncate">
              {actor.role} · {actor.party} · {actor.countryId.toUpperCase()}
            </p>
          </div>
          <div className="flex gap-1 flex-shrink-0">
            <span className="evidence-tag">{actor.countryId.toUpperCase()}</span>
            <span className="evidence-tag">{actor.jurisdiction.slice(0, 3).toUpperCase()}</span>
          </div>
        </div>
        {actor.committees.length > 0 && (
          <div className="text-xs text-muted-foreground mb-2">
            {actor.committees.slice(0, 3).map((c) => (
              <div key={c} className="font-mono">· {c}</div>
            ))}
          </div>
        )}
      </Link>
      <div className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
        <span>rev:{actor.revisionId.slice(4, 10)}</span>
        {actor.twitterHandle && <span className="text-sky-600 dark:text-sky-400">{actor.twitterHandle}</span>}
        {actor.wikipediaUrl && (
          <a
            href={actor.wikipediaUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open Wikipedia source for ${actor.name}`}
            className="text-accent inline-flex items-center gap-0.5 hover:underline"
          >
            <ExternalLink className="w-2.5 h-2.5" />
            wiki
          </a>
        )}
      </div>
    </article>
  );
};

export default ActorCard;
