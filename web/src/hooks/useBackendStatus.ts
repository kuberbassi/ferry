import { useCallback, useEffect, useRef, useState } from 'react';
import { checkBackendHealth } from '../lib/signalling';

export type BackendAvailability =
  | 'checking'
  | 'waking'
  | 'online'
  | 'reconnecting'
  | 'unavailable';

export interface BackendStatusState {
  status: BackendAvailability;
  isOnline: boolean;
  elapsedSeconds: number;
  attempt: number;
  retry: () => void;
}

// Fast initial probe detects warm servers immediately; subsequent attempts give
// sleeping free-tier hosts (e.g. Render) plenty of time to spin up (~75s total).
const INITIAL_TIMEOUT_MS = 3_500;
const WAKE_TIMEOUT_MS = 8_000;
const MAX_RETRY_WINDOW_MS = 75_000;
const RETRY_DELAYS_MS = [1_500, 2_000, 3_000, 4_000, 5_000];

function getRetryDelay(attemptIndex: number): number {
  return RETRY_DELAYS_MS[Math.min(attemptIndex, RETRY_DELAYS_MS.length - 1)];
}

export function useBackendStatus(): BackendStatusState {
  const [status, setStatus] = useState<BackendAvailability>('checking');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [attempt, setAttempt] = useState(0);

  const everOnlineRef = useRef(false);
  const runningRef = useRef(false);
  const startTsRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const elapsedTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const clearTimers = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (elapsedTimerRef.current !== null) {
      window.clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const startProbeLoop = useCallback(
    (isManualRetry = false) => {
      if (!mountedRef.current) return;
      clearTimers();

      runningRef.current = true;
      startTsRef.current = Date.now();
      setElapsedSeconds(0);
      setAttempt(1);
      setStatus(everOnlineRef.current ? 'reconnecting' : isManualRetry ? 'waking' : 'checking');

      elapsedTimerRef.current = window.setInterval(() => {
        if (!mountedRef.current || !runningRef.current) return;
        setElapsedSeconds(Math.floor((Date.now() - startTsRef.current) / 1000));
      }, 1000);

      const runAttempt = async (attemptIdx: number) => {
        if (!mountedRef.current) return;
        const controller = new AbortController();
        abortRef.current = controller;

        const timeoutMs = attemptIdx === 0 && !isManualRetry ? INITIAL_TIMEOUT_MS : WAKE_TIMEOUT_MS;
        const ok = await checkBackendHealth(timeoutMs, controller.signal);

        if (!mountedRef.current || controller.signal.aborted) return;

        if (ok) {
          runningRef.current = false;
          everOnlineRef.current = true;
          clearTimers();
          setStatus('online');
          return;
        }

        const elapsedMs = Date.now() - startTsRef.current;
        if (elapsedMs >= MAX_RETRY_WINDOW_MS) {
          runningRef.current = false;
          clearTimers();
          setElapsedSeconds(Math.floor(elapsedMs / 1000));
          setStatus('unavailable');
          return;
        }

        setStatus(everOnlineRef.current ? 'reconnecting' : 'waking');
        setAttempt(attemptIdx + 2);
        const delay = getRetryDelay(attemptIdx);
        retryTimerRef.current = window.setTimeout(() => {
          runAttempt(attemptIdx + 1);
        }, delay);
      };

      runAttempt(0);
    },
    [clearTimers]
  );

  // Silent single check when returning to the tab while marked online
  const verifyIfOnline = useCallback(async () => {
    if (!mountedRef.current || runningRef.current) return;
    if (!everOnlineRef.current) {
      startProbeLoop(false);
      return;
    }
    const controller = new AbortController();
    const ok = await checkBackendHealth(INITIAL_TIMEOUT_MS, controller.signal);
    if (!mountedRef.current) return;
    if (!ok) {
      startProbeLoop(false);
    }
  }, [startProbeLoop]);

  useEffect(() => {
    mountedRef.current = true;
    startProbeLoop(false);

    const onOnline = () => {
      startProbeLoop(false);
    };
    const onOffline = () => {
      if (everOnlineRef.current) {
        clearTimers();
        runningRef.current = false;
        setStatus('reconnecting');
      }
    };
    const onVisibility = () => {
      if (!document.hidden && !runningRef.current) {
        verifyIfOnline();
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      mountedRef.current = false;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
      clearTimers();
    };
  }, [clearTimers, startProbeLoop, verifyIfOnline]);

  const retry = useCallback(() => {
    startProbeLoop(true);
  }, [startProbeLoop]);

  return {
    status,
    isOnline: status === 'online',
    elapsedSeconds,
    attempt,
    retry,
  };
}
