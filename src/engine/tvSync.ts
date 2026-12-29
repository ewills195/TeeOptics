import { joinRoom, type DataPayload, type MessageAction, type Room } from 'trystero';
import type {
  PlayerProfile,
  SwingClip,
  TvConnectionState,
  TvLiveStatusPayload,
  TvSessionSnapshotPayload,
  TvSyncDiagnostics,
  TvTransportKind,
} from '../types/baseball';

export const TV_SYNC_APP_ID = 'ewills195.github.io/TeeOptics/v1';
export const PAIRING_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 32 unambiguous chars (5 bits each)
export const MAX_CLIP_TRANSFER_BYTES = 12 * 1024 * 1024; // 12 MiB cap

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

// Serialize Trystero room teardown per (appId, roomId) so React StrictMode unmount+remount
// never hits Trystero 0.27's duplicate active-room throw.
const roomLifecycleQueue = new Map<string, Promise<void>>();

export function generatePairingCode(): string {
  const bytes = new Uint8Array(8);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 8; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += PAIRING_ALPHABET[bytes[i] & 31];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function normalizePairingCode(raw: string): string | null {
  const cleaned = raw.toUpperCase().replace(/[\s-]+/g, '');
  if (cleaned.length !== 8) return null;
  for (let i = 0; i < cleaned.length; i++) {
    if (!PAIRING_ALPHABET.includes(cleaned[i])) {
      return null;
    }
  }
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}`;
}

export function formatPairingCodeInput(raw: string): string {
  const stripped = raw
    .toUpperCase()
    .replace(/[^23456789ABCDEFGHJKLMNPQRSTUVWXYZ]/g, '')
    .slice(0, 8);
  if (stripped.length <= 4) return stripped;
  return `${stripped.slice(0, 4)}-${stripped.slice(4)}`;
}

export function splitPairingCode(normalized: string): { roomId: string; password: string } {
  const valid = normalizePairingCode(normalized);
  if (!valid) {
    throw new Error('Invalid pairing code format');
  }
  const compact = valid.replace('-', '');
  const first4 = compact.slice(0, 4);
  const last4 = compact.slice(4, 8);
  return {
    roomId: `cage-${first4}`,
    password: `${last4}:${first4}`,
  };
}

/**
 * Produces a pairing URL using the URL fragment (`#pair=XXXX-XXXX`), never a query parameter,
 * so the pairing code/secret is never sent in HTTP requests to GitHub Pages or server logs.
 */
export function buildPairingUrl(baseHref: string, code: string): string {
  const valid = normalizePairingCode(code);
  if (!valid) {
    throw new Error('Invalid pairing code');
  }
  const url = new URL(baseHref);
  url.search = '';
  url.hash = `pair=${valid}`;
  return url.toString();
}

export function parsePairingCodeFromHash(hash: string): string | null {
  if (!hash) return null;
  const trimmed = hash.startsWith('#') ? hash.slice(1) : hash;
  const match = /(?:^|&)pair=([^&]+)/i.exec(trimmed);
  if (!match?.[1]) return null;
  try {
    return normalizePairingCode(decodeURIComponent(match[1]));
  } catch {
    return null;
  }
}

export function formatProfileForTv(profile: PlayerProfile, maskName: boolean): string {
  if (!maskName) return profile.name;
  const parts = profile.name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'Player';
  return parts.map((part) => `${part[0].toUpperCase()}.`).join('');
}

/**
 * Prepares a SwingClip for direct peer-to-peer TV transfer.
 * Strips frame images when `includeVideoFrames` is false, and evenly subsamples
 * frames above `maxFrames` while keeping `contactFrameIndex` aligned to the impact frame.
 */
export function prepareClipForTvTransfer(
  clip: SwingClip,
  includeVideoFrames: boolean,
  maxFrames = 32,
): SwingClip {
  if (!includeVideoFrames) {
    return {
      ...clip,
      frames: [],
      storedFrameCount: 0,
    };
  }

  const total = clip.frames.length;
  if (total <= maxFrames || maxFrames < 2) {
    return {
      ...clip,
      storedFrameCount: total,
    };
  }

  const safeContact = Math.max(0, Math.min(total - 1, clip.contactFrameIndex));
  const selectedIndices = new Set<number>();
  selectedIndices.add(0);
  selectedIndices.add(total - 1);
  selectedIndices.add(safeContact);

  for (let i = 0; i < maxFrames; i++) {
    const idx = Math.round((i * (total - 1)) / (maxFrames - 1));
    selectedIndices.add(idx);
  }

  // If adding contact exceeded maxFrames, drop the furthest non-endpoint index
  const sorted = Array.from(selectedIndices).sort((a, b) => a - b);
  while (sorted.length > maxFrames) {
    let dropPos = 1;
    let smallestGap = Infinity;
    for (let i = 1; i < sorted.length - 1; i++) {
      if (sorted[i] === safeContact) continue;
      const gap = sorted[i + 1] - sorted[i - 1];
      if (gap < smallestGap) {
        smallestGap = gap;
        dropPos = i;
      }
    }
    sorted.splice(dropPos, 1);
  }

  const nextFrames = sorted.map((origIdx, newIdx) => {
    const frame = clip.frames[origIdx];
    return {
      ...frame,
      telemetry: {
        ...frame.telemetry,
        frameIndex: newIdx,
      },
    };
  });

  const nextContactIdx = Math.max(0, sorted.indexOf(safeContact));

  return {
    ...clip,
    frames: nextFrames,
    contactFrameIndex: nextContactIdx,
    storedFrameCount: nextFrames.length,
  };
}

export function encodeClipBinary(clip: SwingClip): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(clip));
}

export function decodeClipBinary(bytes: Uint8Array): SwingClip | null {
  try {
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_CLIP_TRANSFER_BYTES) {
      return null;
    }
    const text = new TextDecoder('utf-8').decode(bytes);
    const parsed: unknown = JSON.parse(text);
    if (!isValidSwingClip(parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isValidSwingClip(val: unknown): val is SwingClip {
  if (!val || typeof val !== 'object') return false;
  const c = val as Partial<SwingClip>;
  if (typeof c.id !== 'string' || typeof c.swingNumber !== 'number') return false;
  if (typeof c.timestampIso !== 'string') return false;
  if (c.handedness !== 'RHH' && c.handedness !== 'LHH') return false;
  if (c.launchDirection !== 'right' && c.launchDirection !== 'left') return false;
  if (!c.teePoint || typeof c.teePoint.x !== 'number' || typeof c.teePoint.y !== 'number') return false;
  if (typeof c.contactFrameIndex !== 'number') return false;
  if (!Array.isArray(c.frames) || !Array.isArray(c.barrelTrail) || !Array.isArray(c.ballTrail)) return false;
  if (!c.metrics || typeof c.metrics.exitVelocityMph !== 'number' || typeof c.metrics.batSpeedMph !== 'number') {
    return false;
  }
  return true;
}

export type TvSyncRole = 'phone' | 'tv';

interface HelloMessage {
  role: TvSyncRole;
  nonce: string;
  ts: number;
}

interface ControlMessage {
  cmd: 'clear' | 'request-sync' | 'bye';
  msgId: string;
  ts: number;
}

interface LocalBroadcastEnvelope {
  senderId: string;
  channel: 'hello' | 'status' | 'session' | 'clip' | 'ctrl';
  msgId: string;
  payload: unknown;
}

export interface TvSyncCallbacks {
  onStateChange?: (state: TvConnectionState, detail?: string) => void;
  onDiagnosticsChange?: (diag: TvSyncDiagnostics) => void;
  onStatus?: (status: TvLiveStatusPayload) => void;
  onSession?: (snapshot: TvSessionSnapshotPayload) => void;
  onClip?: (clip: SwingClip, byteLength: number) => void;
  onTransferProgress?: (progress: number, direction: 'send' | 'receive') => void;
  onClearTv?: () => void;
  onSyncRequested?: () => void;
}

function makeMsgId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function createInitialDiagnostics(): TvSyncDiagnostics {
  return {
    transport: 'none',
    encryptedSignaling: true,
    dtlsVerified: false,
    maxUsersLocked: true,
    lastTransferBytes: 0,
    lastLatencyMs: null,
  };
}

export class TvSyncSession {
  public readonly role: TvSyncRole;
  public readonly code: string;

  private readonly callbacks: TvSyncCallbacks;
  private readonly senderId = makeMsgId();
  private readonly seenMsgIds = new Set<string>();
  private readonly seenClipKeys = new Set<string>();

  private room: Room | null = null;
  private roomKey: string | null = null;
  private bc: BroadcastChannel | null = null;

  private helloAction: MessageAction<DataPayload> | null = null;
  private statusAction: MessageAction<DataPayload> | null = null;
  private sessionAction: MessageAction<DataPayload> | null = null;
  private clipAction: MessageAction<DataPayload> | null = null;
  private ctrlAction: MessageAction<DataPayload> | null = null;

  private state: TvConnectionState = 'disconnected';
  private diagnostics: TvSyncDiagnostics = createInitialDiagnostics();

  private lockedWebRtcPeerId: string | null = null;
  private lockedLocalSenderId: string | null = null;
  private localTabConnected = false;
  private webrtcConnected = false;
  private disposed = false;

  constructor(role: TvSyncRole, rawCode: string, callbacks: TvSyncCallbacks = {}) {
    const valid = normalizePairingCode(rawCode);
    if (!valid) {
      throw new Error('Pairing code must be 8 valid characters (XXXX-XXXX).');
    }
    this.role = role;
    this.code = valid;
    this.callbacks = callbacks;
  }

  public getState(): TvConnectionState {
    return this.state;
  }

  public getDiagnostics(): TvSyncDiagnostics {
    return { ...this.diagnostics };
  }

  public async connect(): Promise<void> {
    if (this.disposed) return;
    this.updateState(this.role === 'tv' ? 'waiting' : 'connecting', 'Opening encrypted pairing channel…');

    // 1. Same-origin BroadcastChannel for instant dual-tab testing on one machine
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.bc = new BroadcastChannel(`teeoptics-local-v1:${this.code}`);
        this.bc.onmessage = (ev: MessageEvent<LocalBroadcastEnvelope>) => {
          this.handleLocalBroadcast(ev.data);
        };
        this.postLocal('hello', { role: this.role, nonce: this.senderId, ts: Date.now() } satisfies HelloMessage);
      } catch {
        this.bc = null;
      }
    }

    // 2. Direct peer-to-peer WebRTC via Trystero 0.27 (AES-256-GCM PBKDF2 signaling, no TURN relay)
    const { roomId, password } = splitPairingCode(this.code);
    const key = `${TV_SYNC_APP_ID}:${roomId}`;
    this.roomKey = key;

    const priorLeave = roomLifecycleQueue.get(key);
    if (priorLeave) {
      await priorLeave.catch(() => {});
    }
    if (this.disposed) return;

    try {
      const room = joinRoom(
        {
          appId: TV_SYNC_APP_ID,
          password,
          maxUsers: 2,
          identity: 'none', // Ephemeral ECDSA P-256 keys — zero disk storage
          maxReceiveBytes: MAX_CLIP_TRANSFER_BYTES,
          rtcConfig: {
            iceServers: DEFAULT_STUN_SERVERS,
          },
        },
        roomId,
      );
      this.room = room;
      this.attachRoomHandlers(room);
    } catch (err) {
      if (!this.localTabConnected) {
        const msg = err instanceof Error ? err.message : 'Unable to start encrypted pairing session.';
        this.updateState('error', msg);
      }
    }
  }

  private attachRoomHandlers(room: Room): void {
    const hello = room.makeAction('hello');
    const status = room.makeAction('status');
    const session = room.makeAction('session');
    const clip = room.makeAction('clip');
    const ctrl = room.makeAction('ctrl');

    this.helloAction = hello;
    this.statusAction = status;
    this.sessionAction = session;
    this.clipAction = clip;
    this.ctrlAction = ctrl;

    room.onPeerJoin(({ peerId }) => {
      if (this.disposed) return;
      // 1-to-1 lock: ignore any additional peer while already locked to another WebRTC peer
      if (this.lockedWebRtcPeerId && this.lockedWebRtcPeerId !== peerId) {
        return;
      }
      void hello.send(
        { role: this.role, nonce: this.senderId, ts: Date.now() },
        { target: peerId },
      ).catch(() => {});
      void this.inspectWebRtcTransport(room, peerId);
    });

    room.onPeerLeave(({ peerId }) => {
      if (this.lockedWebRtcPeerId === peerId) {
        this.lockedWebRtcPeerId = null;
        this.webrtcConnected = false;
        this.recomputeConnectionState('Peer disconnected — waiting to reconnect.');
      }
    });

    room.onError((err) => {
      if (this.disposed) return;
      const peerCount = Object.keys(room.getPeers()).length;
      if (err.code === 'room-full' && peerCount === 0 && !this.localTabConnected) {
        this.updateState('error', 'This pairing code is already locked to another device.');
      } else if (err.code === 'decrypt-failed' && peerCount === 0 && !this.localTabConnected) {
        this.updateState('error', 'Pairing code mismatch — verify all 8 characters on the TV.');
      } else if (err.code === 'relay-failed' && peerCount === 0 && !this.localTabConnected) {
        this.updateState('error', 'Could not reach signaling relays. Check Wi-Fi internet access.');
      } else if (err.code === 'peer-connect-failed' && peerCount === 0 && !this.localTabConnected) {
        this.updateState(
          'error',
          'Direct Wi-Fi peer connection failed. Make sure phone and Fire TV are on the same Wi-Fi (no client isolation).',
        );
      }
    });

    hello.onMessage((data, { peerId }) => {
      if (this.disposed || !isHelloMessage(data)) return;
      if (data.role === this.role) return; // Require opposite role (phone <-> tv)
      if (this.lockedWebRtcPeerId && this.lockedWebRtcPeerId !== peerId) return;

      this.lockedWebRtcPeerId = peerId;
      this.webrtcConnected = true;
      this.diagnostics = {
        ...this.diagnostics,
        dtlsVerified: true,
        encryptedSignaling: true,
        maxUsersLocked: true,
        lastLatencyMs: Math.max(0, Math.min(5000, Date.now() - data.ts)),
      };
      this.recomputeConnectionState();
      void this.inspectWebRtcTransport(room, peerId);

      // Respond with hello so initiator locks immediately too
      void hello.send(
        { role: this.role, nonce: this.senderId, ts: Date.now() },
        { target: peerId },
      ).catch(() => {});

      if (this.role === 'tv') {
        void this.requestSync();
      } else {
        this.callbacks.onSyncRequested?.();
      }
    });

    status.onMessage((data, { peerId }) => {
      if (this.disposed || !this.isAuthorizedWebRtcPeer(peerId)) return;
      if (this.localTabConnected) return; // Prefer local-tab channel when both are active
      if (!data || typeof data !== 'object') return;
      this.callbacks.onStatus?.(data as unknown as TvLiveStatusPayload);
    });

    session.onMessage((data, { peerId }) => {
      if (this.disposed || !this.isAuthorizedWebRtcPeer(peerId)) return;
      if (this.localTabConnected) return;
      if (!data || typeof data !== 'object') return;
      this.callbacks.onSession?.(data as unknown as TvSessionSnapshotPayload);
    });

    clip.onReceive(({ peerId, byteLength }) => {
      if (this.disposed) return false;
      if (!this.isAuthorizedWebRtcPeer(peerId)) return false;
      return byteLength > 0 && byteLength <= MAX_CLIP_TRANSFER_BYTES;
    });

    clip.onReceiveProgress((progress, { peerId }) => {
      if (this.disposed || !this.isAuthorizedWebRtcPeer(peerId)) return;
      this.callbacks.onTransferProgress?.(progress, 'receive');
    });

    clip.onMessage((data, { peerId, metadata }) => {
      if (this.disposed || !this.isAuthorizedWebRtcPeer(peerId)) return;
      if (!(data instanceof Uint8Array)) return;
      const metaObj = metadata && typeof metadata === 'object' ? (metadata as { clipId?: string; sentAt?: number }) : {};
      const dedupeKey = metaObj.clipId ? `clip:${metaObj.clipId}:${metaObj.sentAt ?? ''}` : '';
      if (dedupeKey && this.seenClipKeys.has(dedupeKey)) return;
      if (dedupeKey) this.seenClipKeys.add(dedupeKey);

      const decoded = decodeClipBinary(data);
      if (!decoded) return;
      this.diagnostics = {
        ...this.diagnostics,
        lastTransferBytes: data.byteLength,
        lastLatencyMs:
          typeof metaObj.sentAt === 'number'
            ? Math.max(0, Math.min(30000, Date.now() - metaObj.sentAt))
            : this.diagnostics.lastLatencyMs,
      };
      this.callbacks.onDiagnosticsChange?.({ ...this.diagnostics });
      this.callbacks.onClip?.(decoded, data.byteLength);
    });

    ctrl.onMessage((data, { peerId }) => {
      if (this.disposed || !this.isAuthorizedWebRtcPeer(peerId)) return;
      if (!isControlMessage(data)) return;
      if (!this.markSeen(data.msgId)) return;
      this.handleControlCommand(data);
    });
  }

  private handleLocalBroadcast(env: LocalBroadcastEnvelope | null | undefined): void {
    if (this.disposed || !env || env.senderId === this.senderId) return;

    if (env.channel === 'hello' && isHelloMessage(env.payload)) {
      if (env.payload.role === this.role) return;
      if (this.lockedLocalSenderId && this.lockedLocalSenderId !== env.senderId) return;

      const isNew = !this.localTabConnected;
      this.lockedLocalSenderId = env.senderId;
      this.localTabConnected = true;
      this.diagnostics = {
        ...this.diagnostics,
        transport: 'local-tab',
        dtlsVerified: false,
        maxUsersLocked: true,
        lastLatencyMs: Math.max(0, Math.min(5000, Date.now() - env.payload.ts)),
      };
      this.recomputeConnectionState();

      if (isNew) {
        this.postLocal('hello', { role: this.role, nonce: this.senderId, ts: Date.now() } satisfies HelloMessage);
        if (this.role === 'tv') {
          void this.requestSync();
        } else {
          this.callbacks.onSyncRequested?.();
        }
      }
      return;
    }

    if (this.lockedLocalSenderId !== env.senderId) return;
    if (!this.markSeen(env.msgId)) return;

    if (env.channel === 'status' && env.payload && typeof env.payload === 'object') {
      this.callbacks.onStatus?.(env.payload as TvLiveStatusPayload);
    } else if (env.channel === 'session' && env.payload && typeof env.payload === 'object') {
      this.callbacks.onSession?.(env.payload as TvSessionSnapshotPayload);
    } else if (env.channel === 'clip' && env.payload instanceof Uint8Array) {
      const decoded = decodeClipBinary(env.payload);
      if (decoded) {
        this.diagnostics = {
          ...this.diagnostics,
          lastTransferBytes: env.payload.byteLength,
        };
        this.callbacks.onDiagnosticsChange?.({ ...this.diagnostics });
        this.callbacks.onTransferProgress?.(1, 'receive');
        this.callbacks.onClip?.(decoded, env.payload.byteLength);
      }
    } else if (env.channel === 'ctrl' && isControlMessage(env.payload)) {
      if (env.payload.cmd === 'bye') {
        this.lockedLocalSenderId = null;
        this.localTabConnected = false;
        this.recomputeConnectionState('Peer tab closed.');
      } else {
        this.handleControlCommand(env.payload);
      }
    }
  }

  private handleControlCommand(msg: ControlMessage): void {
    if (msg.cmd === 'clear') {
      this.callbacks.onClearTv?.();
    } else if (msg.cmd === 'request-sync') {
      this.callbacks.onSyncRequested?.();
    }
  }

  private async inspectWebRtcTransport(room: Room, peerId: string): Promise<void> {
    const peerInfo = room.getPeers()[peerId];
    const pc = peerInfo?.connection;
    if (!pc || typeof pc.getStats !== 'function') {
      if (!this.localTabConnected && this.webrtcConnected) {
        this.diagnostics = { ...this.diagnostics, transport: 'webrtc-direct' };
        this.callbacks.onDiagnosticsChange?.({ ...this.diagnostics });
      }
      return;
    }

    try {
      const stats = await pc.getStats();
      let selectedPairId: string | undefined;
      let localCandidateId: string | undefined;
      let localCandidateType: string | undefined;

      stats.forEach((report) => {
        if (report.type === 'transport' && typeof report.selectedCandidatePairId === 'string') {
          selectedPairId = report.selectedCandidatePairId;
        }
      });

      if (selectedPairId) {
        const pair = stats.get(selectedPairId) as { localCandidateId?: string } | undefined;
        localCandidateId = pair?.localCandidateId;
      } else {
        stats.forEach((report) => {
          const r = report as { type?: string; state?: string; nominated?: boolean; localCandidateId?: string };
          if (r.type === 'candidate-pair' && (r.nominated || r.state === 'succeeded') && !localCandidateId) {
            localCandidateId = r.localCandidateId;
          }
        });
      }

      if (localCandidateId) {
        const cand = stats.get(localCandidateId) as { candidateType?: string } | undefined;
        localCandidateType = cand?.candidateType;
      }

      if (!this.localTabConnected && this.webrtcConnected) {
        const transport: TvTransportKind =
          localCandidateType === 'host' ? 'webrtc-lan' : 'webrtc-direct';
        this.diagnostics = {
          ...this.diagnostics,
          transport,
          dtlsVerified: true,
        };
        this.callbacks.onDiagnosticsChange?.({ ...this.diagnostics });
      }
    } catch {
      if (!this.localTabConnected && this.webrtcConnected) {
        this.diagnostics = { ...this.diagnostics, transport: 'webrtc-direct', dtlsVerified: true };
        this.callbacks.onDiagnosticsChange?.({ ...this.diagnostics });
      }
    }
  }

  private isAuthorizedWebRtcPeer(peerId: string): boolean {
    return Boolean(this.lockedWebRtcPeerId && this.lockedWebRtcPeerId === peerId);
  }

  private markSeen(msgId: string): boolean {
    if (this.seenMsgIds.has(msgId)) return false;
    this.seenMsgIds.add(msgId);
    if (this.seenMsgIds.size > 400) {
      const oldest = this.seenMsgIds.values().next().value;
      if (oldest) this.seenMsgIds.delete(oldest);
    }
    return true;
  }

  private recomputeConnectionState(fallbackDetail?: string): void {
    if (this.localTabConnected) {
      this.diagnostics = { ...this.diagnostics, transport: 'local-tab' };
      this.callbacks.onDiagnosticsChange?.({ ...this.diagnostics });
      this.updateState('paired', 'Paired via local browser tab link.');
      return;
    }
    if (this.webrtcConnected) {
      this.callbacks.onDiagnosticsChange?.({ ...this.diagnostics });
      this.updateState('paired', 'Paired directly over encrypted WebRTC.');
      return;
    }
    this.diagnostics = { ...this.diagnostics, transport: 'none', dtlsVerified: false };
    this.callbacks.onDiagnosticsChange?.({ ...this.diagnostics });
    this.updateState(
      this.role === 'tv' ? 'waiting' : 'connecting',
      fallbackDetail ?? (this.role === 'tv' ? 'Waiting for phone to pair…' : 'Searching for Fire TV…'),
    );
  }

  private updateState(next: TvConnectionState, detail?: string): void {
    this.state = next;
    this.callbacks.onStateChange?.(next, detail);
  }

  private postLocal(channel: LocalBroadcastEnvelope['channel'], payload: unknown): void {
    if (!this.bc) return;
    try {
      const env: LocalBroadcastEnvelope = {
        senderId: this.senderId,
        channel,
        msgId: makeMsgId(),
        payload,
      };
      this.bc.postMessage(env);
    } catch {
      // Ignore BroadcastChannel errors
    }
  }

  public async sendStatus(payload: TvLiveStatusPayload): Promise<void> {
    if (this.disposed) return;
    if (this.localTabConnected) {
      this.postLocal('status', payload);
      return;
    }
    if (this.statusAction && this.lockedWebRtcPeerId) {
      await this.statusAction
        .send(payload as unknown as never, { target: this.lockedWebRtcPeerId })
        .catch(() => {});
    }
  }

  public async sendSession(payload: TvSessionSnapshotPayload): Promise<void> {
    if (this.disposed) return;
    if (this.localTabConnected) {
      this.postLocal('session', payload);
      return;
    }
    if (this.sessionAction && this.lockedWebRtcPeerId) {
      await this.sessionAction
        .send(payload as unknown as never, { target: this.lockedWebRtcPeerId })
        .catch(() => {});
    }
  }

  public async sendClip(
    clip: SwingClip,
    options?: { includeVideoFrames?: boolean; onProgress?: (progress: number) => void },
  ): Promise<boolean> {
    if (this.disposed) return false;
    const includeFrames = options?.includeVideoFrames ?? true;
    const prepared = prepareClipForTvTransfer(clip, includeFrames, 32);
    const bytes = encodeClipBinary(prepared);
    if (bytes.byteLength > MAX_CLIP_TRANSFER_BYTES) {
      return false;
    }

    this.diagnostics = { ...this.diagnostics, lastTransferBytes: bytes.byteLength };
    this.callbacks.onDiagnosticsChange?.({ ...this.diagnostics });

    if (this.localTabConnected) {
      this.postLocal('clip', bytes);
      options?.onProgress?.(1);
      this.callbacks.onTransferProgress?.(1, 'send');
      return true;
    }

    if (this.clipAction && this.lockedWebRtcPeerId) {
      const sentAt = Date.now();
      await this.clipAction.send(bytes, {
        target: this.lockedWebRtcPeerId,
        metadata: { clipId: prepared.id, sentAt },
        onProgress: (p) => {
          options?.onProgress?.(p);
          this.callbacks.onTransferProgress?.(p, 'send');
        },
      });
      return true;
    }
    return false;
  }

  public async sendClearTv(): Promise<void> {
    if (this.disposed) return;
    const msg: ControlMessage = { cmd: 'clear', msgId: makeMsgId(), ts: Date.now() };
    if (this.localTabConnected) {
      this.postLocal('ctrl', msg);
      return;
    }
    if (this.ctrlAction && this.lockedWebRtcPeerId) {
      await this.ctrlAction.send(msg as unknown as never, { target: this.lockedWebRtcPeerId }).catch(() => {});
    }
  }

  public async requestSync(): Promise<void> {
    if (this.disposed) return;
    const msg: ControlMessage = { cmd: 'request-sync', msgId: makeMsgId(), ts: Date.now() };
    if (this.localTabConnected) {
      this.postLocal('ctrl', msg);
      return;
    }
    if (this.ctrlAction && this.lockedWebRtcPeerId) {
      await this.ctrlAction.send(msg as unknown as never, { target: this.lockedWebRtcPeerId }).catch(() => {});
    }
  }

  public async disconnect(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;

    if (this.bc) {
      if (this.localTabConnected) {
        this.postLocal('ctrl', { cmd: 'bye', msgId: makeMsgId(), ts: Date.now() } satisfies ControlMessage);
      }
      this.bc.close();
      this.bc = null;
    }

    const room = this.room;
    const key = this.roomKey;
    this.room = null;
    this.helloAction = null;
    this.statusAction = null;
    this.sessionAction = null;
    this.clipAction = null;
    this.ctrlAction = null;
    this.lockedWebRtcPeerId = null;
    this.lockedLocalSenderId = null;
    this.localTabConnected = false;
    this.webrtcConnected = false;

    if (room && key) {
      const prev = roomLifecycleQueue.get(key) ?? Promise.resolve();
      const next = prev
        .catch(() => {})
        .then(() => room.leave())
        .catch(() => {});
      roomLifecycleQueue.set(key, next);
      await next;
      if (roomLifecycleQueue.get(key) === next) {
        roomLifecycleQueue.delete(key);
      }
    }

    this.diagnostics = createInitialDiagnostics();
    this.callbacks.onDiagnosticsChange?.({ ...this.diagnostics });
    this.updateState('disconnected', 'Disconnected');
  }
}

function isHelloMessage(val: unknown): val is HelloMessage {
  if (!val || typeof val !== 'object') return false;
  const h = val as Partial<HelloMessage>;
  return (h.role === 'phone' || h.role === 'tv') && typeof h.nonce === 'string' && typeof h.ts === 'number';
}

function isControlMessage(val: unknown): val is ControlMessage {
  if (!val || typeof val !== 'object') return false;
  const c = val as Partial<ControlMessage>;
  return (
    (c.cmd === 'clear' || c.cmd === 'request-sync' || c.cmd === 'bye') &&
    typeof c.msgId === 'string' &&
    typeof c.ts === 'number'
  );
}
