import type { ConnectionMode, RouteDiagnostics } from './protocol';

/** How long to attempt direct STUN-only ICE before falling back to TURN relay. */
export const STUN_ONLY_TIMEOUT_MS = 4_000;

function isTurnUrl(url: string): boolean {
  return /^turns?:/i.test(url.trim());
}

/** Returns true if any configured ICE server contains a turn: or turns: URL. */
export function hasTurnServer(iceServers: RTCIceServer[]): boolean {
  return iceServers.some((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.some(isTurnUrl);
  });
}

/** Filters turn:/turns: URLs out so Phase 1 ICE attempts direct P2P only. */
export function getStunOnlyIceServers(iceServers: RTCIceServer[]): RTCIceServer[] {
  const result: RTCIceServer[] = [];
  for (const server of iceServers) {
    const urls = (Array.isArray(server.urls) ? server.urls : [server.urls]).filter(
      (url) => !isTurnUrl(url)
    );
    if (urls.length > 0) {
      result.push({ ...server, urls });
    }
  }
  return result;
}

/**
 * Inspects RTCPeerConnection stats to honestly report whether traffic is
 * flowing directly peer-to-peer or through a TURN relay, plus route details
 * for the optional diagnostics panel.
 */
export async function detectRouteDiagnostics(
  pc: RTCPeerConnection
): Promise<RouteDiagnostics> {
  const empty: RouteDiagnostics = {
    mode: 'unknown',
    localCandidateType: null,
    remoteCandidateType: null,
    relayProtocol: null,
    roundTripTimeMs: null,
  };

  try {
    const stats = await pc.getStats();
    let selectedPairId: string | null = null;
    const candidates = new Map<
      string,
      { candidateType?: string; relayProtocol?: string }
    >();

    stats.forEach((report) => {
      if (report.type === 'transport' && report.selectedCandidatePairId) {
        selectedPairId = report.selectedCandidatePairId;
      }
      if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
        if (report.id) {
          candidates.set(report.id, {
            candidateType: report.candidateType,
            relayProtocol: report.relayProtocol,
          });
        }
      }
    });

    let activePair:
      | {
          localCandidateId?: string;
          remoteCandidateId?: string;
          currentRoundTripTime?: number;
        }
      | undefined;

    for (const report of stats.values()) {
      if (report.type === 'candidate-pair') {
        if (
          (selectedPairId && report.id === selectedPairId) ||
          (!selectedPairId && report.state === 'succeeded' && report.nominated)
        ) {
          activePair = report;
          break;
        }
      }
    }

    if (!activePair) return empty;

    const local = activePair.localCandidateId
      ? candidates.get(activePair.localCandidateId)
      : undefined;
    const remote = activePair.remoteCandidateId
      ? candidates.get(activePair.remoteCandidateId)
      : undefined;

    const localType = local?.candidateType ?? null;
    const remoteType = remote?.candidateType ?? null;
    const relayProtocol = local?.relayProtocol ?? remote?.relayProtocol ?? null;
    const roundTripTimeMs =
      typeof activePair.currentRoundTripTime === 'number' &&
      Number.isFinite(activePair.currentRoundTripTime)
        ? Math.round(activePair.currentRoundTripTime * 1000)
        : null;

    let mode: ConnectionMode = 'unknown';
    if (localType === 'relay' || remoteType === 'relay') {
      mode = 'relayed';
    } else if (localType || remoteType) {
      mode = 'direct';
    }

    return {
      mode,
      localCandidateType: localType,
      remoteCandidateType: remoteType,
      relayProtocol,
      roundTripTimeMs,
    };
  } catch {
    return empty;
  }
}

export async function detectConnectionMode(
  pc: RTCPeerConnection
): Promise<ConnectionMode> {
  const diag = await detectRouteDiagnostics(pc);
  return diag.mode;
}
