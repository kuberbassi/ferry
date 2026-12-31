import React from 'react';
import { CaretLeft } from '@phosphor-icons/react';

interface LegalPageProps {
  page: 'privacy' | 'terms';
  onBack: () => void;
  onSwitch: (page: 'privacy' | 'terms') => void;
}

export const LegalPage: React.FC<LegalPageProps> = ({ page, onBack, onSwitch }) => {
  return (
    <div className="animate-pop-in mx-auto w-full max-w-2xl space-y-4">
      <div className="flex items-center justify-between px-1">
        <button
          type="button"
          onClick={onBack}
          className="ferry-pill jiggle-hover jiggle-tap inline-flex cursor-pointer items-center gap-1 rounded-full px-3.5 py-1.5 text-[13px] font-semibold text-slate-800 dark:text-zinc-100"
        >
          <CaretLeft size={15} weight="bold" />
          Back to Ferry
        </button>

        <div className="flex gap-1 rounded-full bg-white/85 p-1 shadow-xs dark:bg-[#18181b]">
          <button
            type="button"
            onClick={() => onSwitch('privacy')}
            className={`jiggle-tap cursor-pointer rounded-full px-3.5 py-1 text-[12px] font-semibold transition-all ${
              page === 'privacy'
                ? 'bg-[#3b6ef5] text-white shadow-xs'
                : 'text-slate-700 hover:text-slate-950 dark:text-zinc-300 dark:hover:text-white'
            }`}
          >
            Privacy
          </button>
          <button
            type="button"
            onClick={() => onSwitch('terms')}
            className={`jiggle-tap cursor-pointer rounded-full px-3.5 py-1 text-[12px] font-semibold transition-all ${
              page === 'terms'
                ? 'bg-[#3b6ef5] text-white shadow-xs'
                : 'text-slate-700 hover:text-slate-950 dark:text-zinc-300 dark:hover:text-white'
            }`}
          >
            Terms
          </button>
        </div>
      </div>

      <article className="ferry-card w-full min-w-0 overflow-hidden rounded-[28px] p-6 sm:p-10">
        {page === 'privacy' ? (
          <div className="space-y-6 text-[14.5px] leading-[1.68] text-slate-600 dark:text-zinc-300">
            <header className="border-b border-slate-100 pb-5 dark:border-white/[0.08]">
              <h1 className="font-display text-[30px] font-bold tracking-[-0.03em] text-slate-900 dark:text-white">
                Privacy Policy
              </h1>
              <p className="mt-1 text-[13.5px] text-slate-500 dark:text-zinc-400">
                How Ferry handles your files, pairing codes, connection metadata, and temporary sessions. Effective December 31, 2026.
              </p>
            </header>

            <section className="space-y-2">
              <h2 className="font-display text-[17px] font-semibold text-slate-900 dark:text-white">
                1. Zero Server File Storage
              </h2>
              <p>
                Ferry is strictly peer-to-peer. It never uploads, caches, or stores your file
                contents on Ferry servers or any third-party cloud storage. Files stream directly
                from the sender&apos;s browser to the recipient&apos;s browser over an encrypted
                WebRTC data channel (DTLS).
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="font-display text-[17px] font-semibold text-slate-900 dark:text-white">
                2. Temporary Signalling &amp; Pairing Codes
              </h2>
              <p>
                To connect two browsers, Ferry&apos;s signalling service holds minimal session
                metadata in memory only: a random session identifier, sender and recipient access
                tokens, a random 6-digit pairing code generated with a cryptographically secure RNG,
                optional label, expiry policy, and WebRTC negotiation messages (SDP and ICE
                candidates).
              </p>
              <p>
                The recipient link key lives in the URL fragment (<code>#t=...</code>), which
                browsers do not send to web servers or Referer headers. Pairing codes are never
                written to application logs, are rate-limited with progressive temporary lockouts
                to deter guessing, and are deleted immediately when the session ends, expires, or
                the sender closes the tab.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="font-display text-[17px] font-semibold text-slate-900 dark:text-white">
                3. Transient Relays (TURN) &amp; Diagnostics
              </h2>
              <p>
                When strict NATs or firewalls block a direct route, encrypted WebRTC packets may be
                forwarded transiently through a TURN relay without storing file payloads. Any
                transfer diagnostics shown in the interface (route type, RTT, queue speed, I/O wait)
                are computed locally in your browser and are never uploaded.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="font-display text-[17px] font-semibold text-slate-900 dark:text-white">
                4. On-Device Browser Storage
              </h2>
              <p>
                Ferry uses local browser storage (<code>IndexedDB</code>, Origin Private File
                System / <code>OPFS</code>, and theme preference in <code>localStorage</code>)
                strictly on your own device - never sent to any server:
              </p>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  Temporary resume blocks (<code>IndexedDB</code>) and temporary streaming files
                  (<code>OPFS</code>) on the recipient&apos;s device so large and interrupted
                  transfers finish safely (removed on completion, cancellation, or after 24 hours).
                </li>
                <li>
                  Temporary handoff of files shared into the installed Ferry app via the OS Share
                  menu (up to 512 MB, stored briefly in <code>IndexedDB</code> and deleted as soon
                  as the sender view loads them).
                </li>
              </ul>
            </section>

            <section className="space-y-2">
              <h2 className="font-display text-[17px] font-semibold text-slate-900 dark:text-white">
                5. Link, QR &amp; Code Security
              </h2>
              <p>
                Anyone with your full transfer link, QR code, or active 6-digit pairing code can
                join and request the files you selected while your tab is open. Share them only
                with intended recipients and end the session when finished. Questions? Email{' '}
                <a
                  href="mailto:me@kuberbassi.com"
                  className="font-semibold text-[#3b6ef5] hover:underline dark:text-[#6b95ff]"
                >
                  me@kuberbassi.com
                </a>
                .
              </p>
            </section>
          </div>
        ) : (
          <div className="space-y-6 text-[14.5px] leading-[1.68] text-slate-600 dark:text-zinc-300">
            <header className="border-b border-slate-100 pb-5 dark:border-white/[0.08]">
              <h1 className="font-display text-[30px] font-bold tracking-[-0.03em] text-slate-900 dark:text-white">
                Terms of Use
              </h1>
              <p className="mt-1 text-[13.5px] text-slate-500 dark:text-zinc-400">
                Practical expectations, limitations, and responsibilities when using Ferry. Effective December 31, 2026.
              </p>
            </header>

            <section className="space-y-2">
              <h2 className="font-display text-[17px] font-semibold text-slate-900 dark:text-white">
                1. Sender Availability
              </h2>
              <p>
                Because Ferry never stores your files on a server, the sender&apos;s browser tab
                must stay open and online for the duration of the transfer. Closing the tab,
                sleeping the device, or losing connectivity ends the session immediately.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="font-display text-[17px] font-semibold text-slate-900 dark:text-white">
                2. Large Files &amp; Browser Limits
              </h2>
              <p>
                Ferry streams files in bounded chunks with batched disk writes when the recipient
                uses &ldquo;Save directly to folder&rdquo; in a supported browser, and falls back
                to Origin Private File System (<code>OPFS</code>) disk streaming for large files on
                browsers without the folder picker. Only when neither disk streaming option is
                available are files larger than 512 MB blocked early to prevent browser memory
                crashes. Actual speed depends on both devices, disk speed, and the network route.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="font-display text-[17px] font-semibold text-slate-900 dark:text-white">
                3. Integrity Checks vs. Malware Scanning
              </h2>
              <p>
                SHA-256 verification confirms that received bytes match what the sender transmitted.
                It does not scan files for malware or verify content safety. Recipients should only
                download files from people they trust.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="font-display text-[17px] font-semibold text-slate-900 dark:text-white">
                4. Acceptable Use &amp; Abuse Limits
              </h2>
              <p>
                You are responsible for the files you share. Do not use Ferry to distribute unlawful
                material or abuse signalling and relay capacity. Excessive session creation or
                repeated invalid pairing code attempts may be rate-limited or temporarily locked.
              </p>
            </section>
          </div>
        )}
      </article>
    </div>
  );
};
