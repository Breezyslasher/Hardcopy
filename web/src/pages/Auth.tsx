import { type FormEvent, useState } from 'react';
import { api, errorMessage, unwrap } from '../api/client';
import { Button, Card, ErrorText, Field, Input } from '../components/ui';

function Shell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-sm space-y-5 p-6">
        <div>
          <div className="mb-4 text-2xl font-bold tracking-tight">
            Hard<span className="text-accent">copy</span>
          </div>
          <h1 className="text-lg font-semibold">{title}</h1>
          <p className="text-sm text-neutral-400">{subtitle}</p>
        </div>
        {children}
      </Card>
    </div>
  );
}

export function SetupPage({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirm) return setError('Passwords do not match');
    setBusy(true);
    setError('');
    try {
      await unwrap(api.POST('/api/v1/setup', { body: { username, password } }));
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell title="Welcome" subtitle="Create the admin account to get started.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Username">
          <Input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
        </Field>
        <Field label="Password" hint="At least 8 characters">
          <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
        </Field>
        <Field label="Confirm password">
          <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        </Field>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          Create account
        </Button>
      </form>
    </Shell>
  );
}

export function LoginPage({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await unwrap(api.POST('/api/v1/auth/login', { body: { username, password } }));
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell title="Sign in" subtitle="Your physical media catalog.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Username">
          <Input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
        </Field>
        <Field label="Password">
          <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          Sign in
        </Button>
      </form>
    </Shell>
  );
}
