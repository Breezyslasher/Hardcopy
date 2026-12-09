import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { api, errorMessage, unwrap } from '../api/client';
import { Button, Card, ErrorText, Input, PageHeader, Spinner } from '../components/ui';
import { useCollections } from '../lib/collections';

export function CollectionsPage() {
  const qc = useQueryClient();
  const list = useCollections();
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['collections'] });

  const create = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/collections', { body: { name: name.trim() } })),
    onSuccess: () => {
      setName('');
      void refresh();
    },
  });
  const rename = useMutation({
    mutationFn: (r: { id: number; name: string }) =>
      unwrap(api.PATCH('/api/v1/collections/{id}', { params: { path: { id: r.id } }, body: { name: r.name.trim() } })),
    onSuccess: () => {
      setRenaming(null);
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => unwrap(api.DELETE('/api/v1/collections/{id}', { params: { path: { id } } })),
    onSuccess: () => void refresh(),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) create.mutate();
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Shelves" />
      <p className="text-sm text-neutral-400">Group copies by where they live or how you think of them: “4K shelf”, “Box 3 in closet”.</p>
      <form onSubmit={submit} className="flex gap-2">
        <Input placeholder="New shelf name" value={name} onChange={(e) => setName(e.target.value)} aria-label="New shelf name" />
        <Button type="submit" variant="primary" disabled={!name.trim() || create.isPending}>
          Add
        </Button>
      </form>
      <ErrorText>{[create.error, rename.error, remove.error].filter(Boolean).map((e) => errorMessage(e)).join(' ')}</ErrorText>
      {list.isPending ? (
        <Spinner />
      ) : (
        <ul className="space-y-2">
          {list.data?.items.map((c) => (
            <li key={c.id}>
              <Card className="flex items-center gap-3 py-3">
                {renaming?.id === c.id ? (
                  <form
                    className="flex flex-1 gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      rename.mutate(renaming);
                    }}
                  >
                    <Input value={renaming.name} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} autoFocus />
                    <Button type="submit" variant="primary">
                      Save
                    </Button>
                    <Button onClick={() => setRenaming(null)}>Cancel</Button>
                  </form>
                ) : (
                  <>
                    <Link to={`/library?collection=${c.id}`} className="flex-1">
                      <div className="font-medium">{c.name}</div>
                      <div className="text-sm text-neutral-500">
                        {c.copyCount} {c.copyCount === 1 ? 'item' : 'items'}
                      </div>
                    </Link>
                    <Button variant="ghost" onClick={() => setRenaming({ id: c.id, name: c.name })}>
                      Rename
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => {
                        if (confirm(`Delete the shelf “${c.name}”? The items on it are kept.`)) remove.mutate(c.id);
                      }}
                    >
                      Delete
                    </Button>
                  </>
                )}
              </Card>
            </li>
          ))}
          {list.data?.items.length === 0 && <p className="py-8 text-center text-neutral-500">No shelves yet.</p>}
        </ul>
      )}
    </div>
  );
}
