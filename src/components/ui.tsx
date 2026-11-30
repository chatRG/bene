import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type AnimationEvent as ReactAnimationEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { BookOpen, ChevronLeft, ChevronRight, Dna, Dumbbell, House, MessageCircle, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { registerOverlay, removeOverlay, useGoBack } from '../native';

/* ---------------- Ring ---------------- */

export function Ring({
  value,
  size = 74,
  stroke = 7,
  color = 'var(--lime)',
  track = 'var(--field)',
  children,
  className = '',
}: {
  value: number; // 0..100
  size?: number;
  stroke?: number;
  color?: string;
  track?: string;
  children?: ReactNode;
  className?: string;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
  const dash = (c * pct) / 100;
  return (
    <div className={`ring ${className}`} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c - dash}
          strokeOpacity={pct > 0 ? 1 : 0}
          style={{ transition: 'stroke-dashoffset var(--dur-ring) var(--ease)' }}
        />
      </svg>
      {children}
    </div>
  );
}

/* ---------------- Detail header ---------------- */

export function DetailHeader({
  title,
  subtitle,
  right,
  onBack,
  transparent,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  right?: ReactNode;
  onBack?: () => void;
  transparent?: boolean;
}) {
  const back = useGoBack();
  return (
    <div className="detail-head">
      <button
        className={`icon-btn ${transparent ? 'glass' : ''}`}
        onClick={() => (onBack ? onBack() : back())}
        aria-label="Back"
        style={{ marginLeft: 0 }}
      >
        <ChevronLeft size={21} strokeWidth={2.2} />
      </button>
      <div>
        <div className="detail-head__title">{title}</div>
        {subtitle ? <div className="detail-head__sub">{subtitle}</div> : null}
      </div>
      <div className="detail-head__right">{right}</div>
    </div>
  );
}

/* ---------------- Bottom navigation ---------------- */

export function TabBar() {
  const activeTabs = useAppStore((s) => s.settings.activeTabs);
  const items: { to: string; label: string; icon: ReactNode; end: boolean }[] = [
    { to: '/', label: 'Home', icon: <House size={20} strokeWidth={1.5} />, end: true },
    ...(activeTabs.fitness ? [{ to: '/fitness', label: 'Fitness', icon: <Dumbbell size={20} strokeWidth={1.5} />, end: false }] : []),
    ...(activeTabs.journal ? [{ to: '/journal', label: 'Journal', icon: <BookOpen size={20} strokeWidth={1.5} />, end: false }] : []),
    ...(activeTabs.biology ? [{ to: '/biology', label: 'Biology', icon: <Dna size={20} strokeWidth={1.5} />, end: false }] : []),
    { to: '/intelligence', label: 'Coach', icon: <MessageCircle size={20} strokeWidth={1.5} />, end: false },
  ];
  // Hide the bar while reading downwards, bring it back on any upward scroll.
  // A small threshold stops a one-pixel jitter from flickering it.
  const [hidden, setHidden] = useState(false);
  const lastY = useRef(0);
  const { pathname } = useLocation();
  useEffect(() => {
    // A new screen starts at the top, but a hidden bar would ride along with it
    // and stay untappable (pointer-events: none) until the next upward scroll.
    // Landing on a screen always brings the bar back.
    lastY.current = 0;
    setHidden(false);
  }, [pathname]);
  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY;
      if (Math.abs(y - lastY.current) < 8) return;
      // Always show near the top, so the bar is never stranded off-screen.
      setHidden(y > 96 && y > lastY.current);
      lastY.current = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <nav className={`navbar ${hidden ? 'navbar--hidden' : ''}`} aria-label="Primary">
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          // Tabs are switched, not stacked. A push here would leave the tab the
          // person just left in the web view's history, and the back gesture
          // would then return to it instead of closing the app.
          replace
          className={({ isActive }) => `nav-item ${isActive ? 'nav-item--active' : ''}`}
        >
          <span className="nav-item__icon">{item.icon}</span>
          <span className="nav-item__label">{item.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

/* ---------------- Sheet ---------------- */

export function Sheet({
  title,
  subtitle,
  onClose,
  children,
  full,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  full?: boolean;
}) {
  // A sheet covers the screen, so the back gesture closes it rather than
  // leaving the screen underneath. Without this, back on a sheet left the whole
  // screen and lost whatever was being filled in.
  //
  // Registered once and unmounted once; `onClose` is usually a fresh arrow on
  // every render, so the latest one is read through a ref instead of making the
  // registration churn.
  const token = useRef(Symbol('sheet'));
  const close = useRef(onClose);
  close.current = onClose;
  const titleId = useId();
  const hasTitle = Boolean(title);

  /* ---------------- Presence ----------------
     Every call site unmounts the sheet the moment it is dismissed, so the exit
     animation never gets to run: the panel and scrim disappear in one frame.
     Dismissal therefore happens in two steps here. A close request only marks
     the sheet as closing — it stays mounted and plays its exit — and the real
     `onClose` is called once the exit has finished, by animationend or by the
     fallback timer if the animation never reports one. */
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const closedRef = useRef(false);
  const exitTimer = useRef<number | undefined>(undefined);

  const finish = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    window.clearTimeout(exitTimer.current);
    close.current();
  }, []);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    // A reduced-motion stylesheet (or a missed animationend) must not leave the
    // sheet stuck open with the parent still believing it is visible.
    exitTimer.current = window.setTimeout(finish, 320);
  }, [finish]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    registerOverlay(token.current, () => requestCloseRef.current());
    return () => {
      removeOverlay(token.current);
      window.clearTimeout(exitTimer.current);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') requestCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Body scroll is locked for as long as the sheet is mounted. Saved and
  // restored exactly, and registered once: `onClose` changes on every parent
  // render, which used to churn this subscription each time.
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  // Focus moves into the sheet while it is open and back to whatever had it
  // when the sheet closes — a sheet dismissed back to the trigger button must
  // not drop focus on the document body.
  const sheetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    sheetRef.current?.focus();
    return () => {
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    const root = sheetRef.current;
    if (!root) return;
    const focusable = Array.from(
      root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (!focusable.length) {
      e.preventDefault();
      root.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || active === root || !root.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !root.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };

  const onAnimationEnd = (e: ReactAnimationEvent<HTMLDivElement>) => {
    if (!closingRef.current) return;
    // The sheet is a container: bubbled ends from anything inside it (an icon,
    // a ripple) must not close the sheet early.
    if (e.target !== e.currentTarget) return;
    if (e.animationName !== 'sheet-down') return;
    finish();
  };

  return (
    <>
      <div className={`sheet-backdrop ${closing ? 'sheet-backdrop--closing' : ''}`} onClick={requestClose} />
      <div
        ref={sheetRef}
        className={`sheet ${closing ? 'sheet--closing' : ''}`}
        style={full ? { maxHeight: '97dvh' } : undefined}
        role="dialog"
        aria-modal
        aria-labelledby={hasTitle ? titleId : undefined}
        tabIndex={-1}
        onAnimationEnd={onAnimationEnd}
        onKeyDown={onKeyDown}
      >
        <div className="sheet__grab" />
        {title ? (
          <div className="row-between" style={{ alignItems: 'flex-start' }}>
            <div>
              <div className="sheet__title" id={titleId}>{title}</div>
              {subtitle ? <div className="sheet__sub">{subtitle}</div> : null}
            </div>
            <button className="icon-btn icon-btn--soft" onClick={requestClose} aria-label="Close" style={{ flex: '0 0 auto' }}>
              <X size={18} />
            </button>
          </div>
        ) : null}
        {children}
      </div>
    </>
  );
}

/* ---------------- Segmented ---------------- */

export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={o.value === value}
          className={`segmented__btn ${o.value === value ? 'segmented__btn--active' : ''}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ---------------- Rows ---------------- */

export function ListRow({
  icon,
  title,
  subtitle,
  value,
  onClick,
  danger,
  right,
  plain,
}: {
  icon?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  value?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  right?: ReactNode;
  plain?: boolean;
}) {
  const content = (
    <>
      {icon ? <div className="list-icon">{icon}</div> : null}
      <div className="grow">
        <div className="list-title" style={danger ? { color: 'var(--red)' } : undefined}>
          {title}
        </div>
        {subtitle ? <div className="list-sub">{subtitle}</div> : null}
      </div>
      {value ? <div className="list-value">{value}</div> : null}
      {right ?? (onClick ? <ChevronRight size={17} className="chevron" /> : null)}
    </>
  );
  if (onClick) {
    return (
      <button className={`list-row ${plain ? 'list-row--plain' : ''}`} onClick={onClick} style={{ width: '100%', textAlign: 'left' }}>
        {content}
      </button>
    );
  }
  return <div className={`list-row ${plain ? 'list-row--plain' : ''}`}>{content}</div>;
}

/* ---------------- Misc ---------------- */

export function SectionHead({ title, action }: { title: ReactNode; action?: ReactNode }) {
  return (
    <div className="section-head">
      <div className="section-title">{title}</div>
      {action}
    </div>
  );
}

export function Avatar({ name, size }: { name: string; size?: 'lg' }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');
  return <div className={`avatar ${size === 'lg' ? 'avatar--lg' : ''}`}>{initials || 'B'}</div>;
}

/** The product mark: a circular opening cut clean through a square field. */
export function BeneMark({ size = 20, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 256 256"
      className={className}
      aria-hidden
      fill="none"
      preserveAspectRatio="xMidYMid meet"
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M64 32h128a32 32 0 0 1 32 32v128a32 32 0 0 1-32 32H64a32 32 0 0 1-32-32V64a32 32 0 0 1 32-32Zm64 60a52 52 0 0 0 0 104 52 52 0 0 0 0-104Z"
      />
    </svg>
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty__icon">{icon}</div>
      <div className="h3" style={{ color: 'var(--text)' }}>{title}</div>
      <p style={{ fontSize: 13.5, marginTop: 6, maxWidth: 300, marginInline: 'auto' }}>{body}</p>
      {action ? <div style={{ marginTop: 16 }}>{action}</div> : null}
    </div>
  );
}
