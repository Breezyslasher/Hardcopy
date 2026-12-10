import { Link } from 'react-router';
import type { Copy } from '../api/client';
import { completenessLabel, conditionLabel, formatLabel, money } from '../lib/labels';
import { Badge, EditionCover, cx } from './ui';

export function CopyGrid({ copies }: { copies: Copy[] }) {
  // Disc cases are shorter than posters and books: when every item is a movie or show, use case-height slots.
  const allVideo = copies.length > 0 && copies.every((c) => c.work.type === 'movie' || c.work.type === 'tv');
  return (
    <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
      {copies.map((c) => (
        <li key={c.id}>
          <Link to={`/copies/${c.id}`} className="block space-y-1">
            {/* Square covers sit at the bottom of a poster-height slot so titles line up across a row. */}
            <div className={cx('flex items-end', allVideo ? 'aspect-[4/5]' : 'aspect-[2/3]')}>
              <EditionCover
                editionCover={c.edition.coverUrl}
                workCover={c.work.coverUrl}
                format={c.edition.format}
                alt={c.work.title}
                type={c.work.type}
                className="w-full"
              />
            </div>
            <div className="truncate text-sm font-medium">{c.work.title}</div>
            <div className="flex gap-1 text-xs text-neutral-500">
              <span className="min-w-0 flex-1 truncate">{[formatLabel(c.edition.format), c.edition.editionName].filter(Boolean).join(' · ')}</span>
              {c.currentValue && <span className="shrink-0 font-medium text-neutral-300">{money(c.currentValue.valueCents, c.currentValue.currency)}</span>}
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function CopyList({ copies }: { copies: Copy[] }) {
  return (
    <ul className="divide-y divide-neutral-800 rounded-xl border border-neutral-800">
      {copies.map((c) => (
        <li key={c.id}>
          <Link to={`/copies/${c.id}`} className="flex items-center gap-3 p-3 hover:bg-neutral-900">
            <EditionCover editionCover={c.edition.coverUrl} workCover={c.work.coverUrl} format={c.edition.format} alt="" type={c.work.type} band={false} className="w-10 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">
                {c.work.title} {c.work.year && <span className="text-neutral-500">({c.work.year})</span>}
              </div>
              <div className="truncate text-sm text-neutral-400">
                {[formatLabel(c.edition.format), c.edition.editionName, (c.edition.details as { platform?: string }).platform].filter(Boolean).join(' · ')}
              </div>
            </div>
            <div className="hidden shrink-0 gap-1 sm:flex">
              {c.completeness && <Badge>{completenessLabel(c.completeness)}</Badge>}
              {c.conditionMedia && <Badge>{conditionLabel(c.conditionMedia)}</Badge>}
            </div>
            {c.currentValue && (
              <div className="shrink-0 text-right font-medium">{money(c.currentValue.valueCents, c.currentValue.currency)}</div>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}
