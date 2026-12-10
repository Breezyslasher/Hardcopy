import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useId,
  useState,
} from 'react';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export { cx };

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-neutral-950 hover:bg-accent-strong font-semibold',
  secondary: 'bg-neutral-800 text-neutral-100 hover:bg-neutral-700',
  danger: 'bg-red-900/70 text-red-100 hover:bg-red-800',
  ghost: 'text-neutral-300 hover:bg-neutral-800',
};

export function Button({ variant = 'secondary', className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm transition disabled:cursor-not-allowed disabled:opacity-50',
        VARIANTS[variant],
        className,
      )}
    />
  );
}

const inputClass =
  'w-full rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2 text-neutral-100 placeholder:text-neutral-500 focus:border-accent focus:outline-none';

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cx(inputClass, className)} />;
}
export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cx(inputClass, className)} />;
}
export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={cx(inputClass, 'pr-8', className)} />;
}

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  // The hint stays outside the <label> so it is not part of the input's accessible name.
  const child = hint && isValidElement<{ 'aria-describedby'?: string }>(children) ? cloneElement(children, { 'aria-describedby': id }) : children;
  return (
    <div className={cx('space-y-1', className)}>
      <label className="block space-y-1">
        <span className="text-xs font-medium tracking-wide text-neutral-400 uppercase">{label}</span>
        {child}
      </label>
      {hint && (
        <span id={id} className="block text-xs text-neutral-500">
          {hint}
        </span>
      )}
    </div>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('rounded-xl border border-neutral-800 bg-neutral-900/60 p-4', className)}>{children}</div>;
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center gap-3 text-neutral-400" role="status">
      <span className="h-5 w-5 animate-spin rounded-full border-2 border-neutral-600 border-t-accent" />
      {label && <span>{label}</span>}
    </div>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <p className="rounded-lg bg-red-950/60 px-3 py-2 text-sm text-red-200" role="alert">{children}</p>;
}

export function Cover({
  src,
  fallback,
  alt,
  className,
  type,
  fit,
}: {
  src?: string | null;
  /** 'contain' fills the given box and shows the whole image, letterboxed, instead of the type's shape. */
  fit?: 'contain';
  /** Media type: music covers are square, games and products keep their own shape, everything else is poster-shaped. */
  type?: string;
  /** Tried when src is missing or fails to load, e.g. the TMDB poster behind a disc cover. */
  fallback?: string | null;
  alt: string;
  className?: string;
}) {
  const [step, setStep] = useState(0);
  const sources = [src, fallback]
    .filter((u, i, a): u is string => !!u && a.indexOf(u) === i)
    // Loaded through the server's cover cache (it redirects to the original for hosts it does not cache).
    .map((u) => (/^https?:\/\//i.test(u) ? `/api/v1/covers?url=${encodeURIComponent(u)}` : u));
  const current = sources[step];
  // Music is square. Game boxes vary (DVD-style, Switch, jewel case), so games keep the
  // image's own proportions, never cropped. Everything else is poster-shaped.
  // Movies and TV use the proportions of a disc case (about 4:5), so case art fits uncropped.
  // Consoles, accessories, toys, cards and other items are product photos of any shape, so
  // like games they keep their own proportions and are never cropped.
  const natural = type === 'game' || isProduct(type);
  const shape = fit === 'contain'
    ? 'h-full w-full object-contain'
    : type === 'music' ? 'aspect-square' : natural ? 'max-h-full object-contain' : isVideo(type) ? 'aspect-[4/5]' : 'aspect-[2/3]';
  const placeholderShape = type === 'music' || isProduct(type) ? 'aspect-square' : isVideo(type) ? 'aspect-[4/5]' : 'aspect-[2/3]';
  if (!current) {
    return (
      <div className={cx('flex items-center justify-center rounded-md bg-neutral-800 p-2 text-center text-xs text-neutral-500', placeholderShape, className)}>
        {alt}
      </div>
    );
  }
  return (
    <img
      key={current}
      src={current}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setStep((n) => n + 1)}
      className={cx('rounded-md', natural || fit ? '' : 'bg-neutral-800 object-cover', shape, className)}
    />
  );
}

const isVideo = (type?: string) => type === 'movie' || type === 'tv';
const isProduct = (type?: string) => type === 'hardware' || type === 'toys' || type === 'cards' || type === 'other';

/**
 * The format band across the top of a disc case, in each format's usual colors. Where the
 * format's own logo is bundled (web/public/formats) it is shown, in white; otherwise the name.
 */
const CASE_BANDS: Record<string, { label: string; logo?: string; className: string }> = {
  '4k_uhd': { label: '4K ULTRA HD', className: 'bg-black' },
  bluray: { label: 'BLU-RAY', logo: '/formats/bluray.svg', className: 'bg-[#0b5cb8]' },
  bluray_3d: { label: 'BLU-RAY 3D', logo: '/formats/bluray.svg', className: 'bg-[#0b5cb8]' },
  dvd: { label: 'DVD', logo: '/formats/dvd.svg', className: 'bg-neutral-950' },
  hd_dvd: { label: 'HD DVD', className: 'bg-[#b3121f]' },
  vhs: { label: 'VHS', className: 'bg-neutral-950' },
  laserdisc: { label: 'LASERDISC', className: 'bg-neutral-950' },
  umd: { label: 'UMD', className: 'bg-neutral-950' },
};

/**
 * Cover for an owned edition. The edition's own art (a disc case, a book cover) comes
 * first, the work's image (a film poster) behind it. Movies and TV that only have a
 * poster are shown as a case: the format band on top and the whole poster below it,
 * uncropped, so a shelf shows which edition each one is. Real case art already shows
 * that and is left as it is.
 */
export function EditionCover({
  editionCover,
  workCover,
  format,
  type,
  alt,
  className,
  band = true,
}: {
  editionCover?: string | null;
  workCover?: string | null;
  format?: string | null;
  type?: string;
  alt: string;
  className?: string;
  /** Off for tiny thumbnails, where the label would not be readable. */
  band?: boolean;
}) {
  // Concert films and music video discs come in disc cases, so they are shaped like movies, not albums.
  if (type === 'music' && (format === 'dvd' || format === 'bluray')) type = 'movie';
  const caseBand = isVideo(type) && band && !editionCover && workCover && format ? CASE_BANDS[format] : undefined;
  if (!caseBand) {
    const cover = <Cover src={editionCover ?? workCover} fallback={workCover} alt={alt} type={type} className={isVideo(type) ? 'w-full' : className} />;
    if (!isVideo(type)) return cover;
    return <div className={cx('overflow-hidden rounded-md ring-1 ring-white/10', className)}>{cover}</div>;
  }
  return (
    <div className={cx('flex aspect-[4/5] flex-col overflow-hidden rounded-md bg-neutral-900 ring-1 ring-white/10', className)}>
      <div className={cx('flex h-[11%] shrink-0 items-center justify-center px-2', caseBand.className)}>
        {caseBand.logo ? (
          <img src={caseBand.logo} alt={caseBand.label} className="h-[70%] w-auto brightness-0 invert" />
        ) : (
          <span className="text-[0.55rem] leading-none font-bold tracking-widest text-white sm:text-[0.65rem]">{caseBand.label}</span>
        )}
      </div>
      <div className="min-h-0 flex-1">
        <Cover src={workCover} alt={alt} type={type} fit="contain" className="rounded-none" />
      </div>
    </div>
  );
}

/** Labelled group for controls that are not a single input (chip rows), so the label does not forward clicks. */
export function FieldGroup({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <fieldset className={cx('space-y-1', className)}>
      <legend className="mb-1 text-xs font-medium tracking-wide text-neutral-400 uppercase">{label}</legend>
      {children}
    </fieldset>
  );
}

/** Single-select chip row. */
export function Chips<T extends string>({
  options,
  value,
  onChange,
  allowNone = true,
}: {
  options: readonly (readonly [T, string])[];
  value: T | null;
  onChange: (v: T | null) => void;
  allowNone?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map(([id, label]) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          onClick={() => onChange(value === id && allowNone ? null : id)}
          className={cx(
            'rounded-full border px-3 py-1 text-sm transition',
            value === id ? 'border-accent bg-accent/15 text-accent' : 'border-neutral-700 text-neutral-300 hover:border-neutral-500',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'accent' | 'warn' | 'good' }) {
  const tones = {
    neutral: 'bg-neutral-800 text-neutral-300',
    accent: 'bg-accent/15 text-accent',
    warn: 'bg-red-950 text-red-200',
    good: 'bg-emerald-950 text-emerald-300',
  };
  return <span className={cx('inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium', tones[tone])}>{children}</span>;
}

// --- toasts ---
const ToastCtx = createContext<(msg: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [msgs, setMsgs] = useState<{ id: number; text: string }[]>([]);
  const push = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setMsgs((m) => [...m, { id, text }]);
    setTimeout(() => setMsgs((m) => m.filter((x) => x.id !== id)), 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex flex-col items-center gap-2 px-4 md:bottom-6">
        {msgs.map((m) => (
          <div key={m.id} role="status" className="rounded-lg bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-900 shadow-lg">
            {m.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <h1 className="text-xl font-semibold">{title}</h1>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}
