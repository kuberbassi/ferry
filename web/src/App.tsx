import React, { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import { Copyright, DownloadSimple, EnvelopeSimple, Moon, Sun } from '@phosphor-icons/react';
import { FerryLogo } from './components/FerryLogo';
import { SenderView } from './components/SenderView';
import { RecipientView } from './components/RecipientView';
import { LegalPage } from './components/LegalPages';
import { useBackendStatus } from './hooks/useBackendStatus';

gsap.registerPlugin(useGSAP);

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

type ActiveRoute =
  | { kind: 'sender' }
  | { kind: 'recipient'; sessionId: string; recipientToken: string }
  | { kind: 'legal'; page: 'privacy' | 'terms' };

function getInitialRoute(): ActiveRoute {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  if (path === '/privacy' || path === '/terms') {
    return { kind: 'legal', page: path === '/privacy' ? 'privacy' : 'terms' };
  }
  if (path === '/share-target') {
    return { kind: 'sender' };
  }
  const params = new URLSearchParams(window.location.search);
  const s = params.get('s');
  if (s && s.trim().length > 0) {
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const recipientToken = (hashParams.get('t') || params.get('t') || '').trim();
    return { kind: 'recipient', sessionId: s.trim(), recipientToken };
  }
  const p = params.get('p');
  if (p === 'privacy' || p === 'terms') {
    return { kind: 'legal', page: p };
  }
  return { kind: 'sender' };
}

const COPYRIGHT_START_YEAR = 2026;

function getCopyrightYears(): string {
  const currentYear = Math.max(COPYRIGHT_START_YEAR, new Date().getFullYear());
  if (currentYear === COPYRIGHT_START_YEAR) return `${COPYRIGHT_START_YEAR}`;
  const endDisplay =
    Math.floor(COPYRIGHT_START_YEAR / 100) === Math.floor(currentYear / 100)
      ? String(currentYear).slice(-2)
      : String(currentYear);
  return `${COPYRIGHT_START_YEAR}–${endDisplay}`;
}

export const App: React.FC = () => {
  const [route, setRoute] = useState<ActiveRoute>(getInitialRoute);
  const [dark, setDark] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const saved = localStorage.getItem('ferry_theme');
    if (saved) return saved === 'dark';
    return false;
  });

  const navRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const backendStatus = useBackendStatus();

  // ColorOS-style silky scroll elasticity (damped vertical spring offset + subtle scaleY)
  useEffect(() => {
    const el = mainRef.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    let lastY = window.scrollY;
    let velocity = 0;
    let currentY = 0;
    let rafId = 0;

    const tick = () => {
      // Smooth spring settle back to rest
      velocity *= 0.78;
      currentY += (0 - currentY) * 0.22 + velocity * 0.14;
      const clampedY = Math.max(-14, Math.min(14, currentY));
      const stretch = 1 + Math.min(0.018, Math.abs(clampedY) * 0.0012);

      if (Math.abs(clampedY) > 0.08 || Math.abs(velocity) > 0.15) {
        el.style.transform = `translate3d(0, ${clampedY.toFixed(2)}px, 0) scaleY(${stretch.toFixed(4)})`;
        rafId = window.requestAnimationFrame(tick);
      } else {
        el.style.transform = '';
        rafId = 0;
      }
    };

    const onScroll = () => {
      const y = window.scrollY;
      const dy = y - lastY;
      lastY = y;
      velocity = Math.max(-28, Math.min(28, velocity - dy * 0.28));
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
      el.style.transform = '';
    };
  }, []);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => setInstallPrompt(null);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  const handleInstallApp = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    if (outcome === 'accepted') setInstallPrompt(null);
  };

  useEffect(() => {
    const root = document.documentElement;
    if (dark) {
      root.classList.add('dark');
      localStorage.setItem('ferry_theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('ferry_theme', 'light');
    }
  }, [dark]);

  useEffect(() => {
    const page = route.kind === 'legal' ? route.page : null;
    const title =
      page === 'privacy'
        ? 'Privacy Policy - Ferry'
        : page === 'terms'
          ? 'Terms of Use - Ferry'
          : 'Ferry | Send files. Directly.';
    document.title = title;
    document
      .querySelector<HTMLMetaElement>('meta[name="robots"]')
      ?.setAttribute('content', route.kind === 'recipient' ? 'noindex, nofollow' : 'index, follow');
  }, [route]);

  useGSAP(
    () => {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced || !navRef.current) return;
      gsap.fromTo(
        navRef.current,
        { y: -14, opacity: 0, scale: 0.97 },
        { y: 0, opacity: 1, scale: 1, duration: 0.56, ease: 'back.out(1.25)' }
      );
    },
    { scope: navRef }
  );

  const navigateHome = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('s');
    url.searchParams.delete('t');
    url.searchParams.delete('p');
    url.hash = '';
    url.pathname = '/';
    window.history.replaceState({}, '', url.toString());
    setRoute({ kind: 'sender' });
  };

  const navigateJoin = (sessionId: string, recipientToken: string) => {
    const url = new URL(window.location.href);
    url.pathname = '/';
    url.searchParams.set('s', sessionId);
    url.searchParams.delete('p');
    url.hash = `t=${recipientToken}`;
    window.history.replaceState({}, '', url.toString());
    setRoute({ kind: 'recipient', sessionId, recipientToken });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const navigateLegal = (page: 'privacy' | 'terms') => {
    const url = new URL(window.location.href);
    url.searchParams.delete('s');
    url.searchParams.delete('t');
    url.searchParams.delete('p');
    url.hash = '';
    url.pathname = `/${page}`;
    window.history.replaceState({}, '', url.toString());
    setRoute({ kind: 'legal', page });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="relative flex min-h-dvh flex-col overflow-x-hidden transition-colors duration-300">
      {/* Vivid Grain-Textured Periwinkle / Cobalt Gradient Canvas */}
      <div className="ferry-gradient-canvas pointer-events-none fixed inset-0 z-0" aria-hidden="true" />
      <div className="ferry-grain-overlay pointer-events-none fixed inset-0 z-0" aria-hidden="true" />

      {/* Clean Simplified Floating Pill Navbar */}
      <header className="sticky top-0 z-30 flex justify-center px-4 pt-[max(0.9rem,env(safe-area-inset-top))] sm:pt-6">
        <div
          ref={navRef}
          className="ferry-nav-pill inline-flex w-full max-w-[460px] items-center justify-between gap-4 rounded-full py-2 pl-4 pr-2 sm:w-auto sm:gap-7"
        >
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigateHome();
            }}
            className="focus:outline-none"
          >
            <FerryLogo />
          </a>

          <div className="flex items-center gap-4 sm:gap-5">
            <nav className="hidden items-center gap-4 text-[14px] font-medium text-slate-600 sm:flex dark:text-slate-300">
              <button
                type="button"
                onClick={() => navigateLegal('privacy')}
                className="jiggle-tap cursor-pointer transition-colors hover:text-slate-900 dark:hover:text-white"
              >
                Privacy
              </button>
              <button
                type="button"
                onClick={() => navigateLegal('terms')}
                className="jiggle-tap cursor-pointer transition-colors hover:text-slate-900 dark:hover:text-white"
              >
                Terms
              </button>
            </nav>

            <div className="flex items-center gap-1.5">
              {installPrompt && (
                <button
                  type="button"
                  onClick={handleInstallApp}
                  title="Install Ferry as an app"
                  aria-label="Install Ferry"
                  className="ferry-pill jiggle-hover jiggle-tap inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold text-slate-800 dark:text-slate-100"
                >
                  <DownloadSimple size={14} weight="bold" className="text-[#3b6ef5] dark:text-[#6b95ff]" />
                  <span>Install</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setDark((d) => !d)}
                aria-label="Toggle appearance"
                className="jiggle-hover jiggle-tap flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-slate-900/[0.06] text-slate-700 transition-colors hover:bg-slate-900/[0.12] dark:bg-white/[0.1] dark:text-slate-200 dark:hover:bg-white/[0.18]"
              >
                {dark ? <Sun size={16} weight="regular" /> : <Moon size={16} weight="regular" />}
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Centered Canvas */}
      <main
        ref={mainRef}
        className="relative z-10 mx-auto flex w-full max-w-[920px] flex-1 flex-col items-center justify-center px-4 py-7 will-change-transform sm:px-6 sm:py-10"
      >
        {route.kind === 'recipient' ? (
          <RecipientView
            sessionId={route.sessionId}
            recipientToken={route.recipientToken}
            onExitToSender={navigateHome}
            backendStatus={backendStatus}
          />
        ) : route.kind === 'legal' ? (
          <LegalPage
            page={route.page}
            onBack={navigateHome}
            onSwitch={(page) => navigateLegal(page)}
          />
        ) : (
          <SenderView onJoinSession={navigateJoin} backendStatus={backendStatus} />
        )}
      </main>

      {/* Minimal High-Contrast Footer */}
      <footer className="relative z-10 mx-auto flex w-full max-w-[460px] flex-wrap items-center justify-center gap-x-3.5 gap-y-1.5 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 text-[12px] font-medium text-slate-900/80 dark:text-white/80">
        <span className="inline-flex items-center gap-1">
          <Copyright size={12} aria-hidden="true" />
          <span>{getCopyrightYears()}</span>
          <a
            href="https://kuberbassi.com"
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold hover:text-slate-950 hover:underline dark:hover:text-white"
          >
            Kuber Bassi
          </a>
        </span>
        <span aria-hidden="true" className="opacity-50">·</span>
        <button type="button" onClick={() => navigateLegal('privacy')} className="cursor-pointer hover:text-slate-950 hover:underline dark:hover:text-white">
          Privacy
        </button>
        <button type="button" onClick={() => navigateLegal('terms')} className="cursor-pointer hover:text-slate-950 hover:underline dark:hover:text-white">
          Terms
        </button>
        <span aria-hidden="true" className="opacity-50">·</span>
        <div className="inline-flex items-center gap-2.5">
          <a
            href="https://github.com/kuberbassi/ferry"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Ferry on GitHub"
            title="GitHub"
            className="jiggle-tap inline-flex items-center justify-center transition-colors hover:text-slate-950 dark:hover:text-white"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-[15px] w-[15px]"
              aria-hidden="true"
            >
              <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
              <path d="M9 18c-4.51 2-5-2-7-2" />
            </svg>
          </a>
          <a
            href="mailto:me@kuberbassi.com"
            aria-label="Email me@kuberbassi.com"
            title="me@kuberbassi.com"
            className="jiggle-tap inline-flex items-center justify-center transition-colors hover:text-slate-950 dark:hover:text-white"
          >
            <EnvelopeSimple size={16} weight="regular" aria-hidden="true" />
          </a>
        </div>
      </footer>
    </div>
  );
};

export default App;
