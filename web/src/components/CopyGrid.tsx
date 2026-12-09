import { Link } from 'react-router';
import type { Copy } from '../api/client';
import { completenessLabel, conditionLabel, formatLabel } from '../lib/labels';
import { Badge, Cover } from './ui';

export function CopyGrid({ copies }: { copies: Copy[] }) {
  return (
    <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
      {copies.map((c) => (
        <li key={c.id}>
          <Link to={`/copies/${c.id}`} className="block space-y-1">
            {/* Square covers sit at the bottom of a poster-height slot so titles line up across a row. */}
            <div className="flex aspect-[2/3] items-end">
              <Cover src={c.edition.coverUrl ?? c.work.coverUrl} alt={c.work.title} type={c.work.type} className="w-full" />
            </div>
            <div className="truncate text-sm font-medium">{c.work.title}</div>
            <div className="truncate text-xs text-neutral-500">{[formatLabel(c.edition.format), c.edition.editionName].filter(Boolean).join(' · ')}</div>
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
            <Cover src={c.edition.coverUrl ?? c.work.coverUrl} alt="" type={c.work.type} className="w-10 shrink-0" />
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
          </Link>
        </li>
      ))}
    </ul>
  );
}
