import type { Socket } from 'socket.io-client';
import { api, isDemo } from './api';
import { getSocket } from './realtime';
import type { IceServer } from './types';

export interface HuddleParticipant {
  socketId: string;
  userId: string;
  name: string;
  mic: boolean;
  camera: boolean;
  screen: boolean;
  stream?: MediaStream;
  connection?: RTCPeerConnectionState;
}

export interface HuddleState {
  status: 'connecting' | 'live' | 'ended' | 'error';
  selfId: string | null;
  participants: HuddleParticipant[];
  mic: boolean;
  camera: boolean;
  screen: boolean;
  error: string | null;
}

type Listener = (state: HuddleState) => void;

/**
 * Real multi-peer SyncUp over WebRTC.
 *
 * Signalling: Socket.io events relay SDP offers/answers and ICE candidates
 * through the Fastify server (`call:join`, `call:signal`, `call:leave`).
 * Media: peer-to-peer, with TURN credentials from `POST /calls`.
 */
export class HuddleSession {
  readonly callId: string;
  private socket: Socket | null;
  private iceServers: IceServer[];
  private listeners = new Set<Listener>();
  private peers = new Map<string, RTCPeerConnection>();
  private pendingIce = new Map<string, RTCIceCandidateInit[]>();
  private cameraTrack: MediaStreamTrack | null = null;
  private displayTrack: MediaStreamTrack | null = null;
  private closed = false;
  private handlers: Array<[string, (...args: any[]) => void]> = [];

  localStream: MediaStream | null = null;
  state: HuddleState = {
    status: 'connecting', selfId: null, participants: [],
    mic: true, camera: true, screen: false, error: null,
  };

  constructor(callId: string, iceServers: IceServer[]) {
    this.callId = callId;
    this.iceServers = iceServers;
    const socket = getSocket();
    if (!socket && !isDemo()) throw new Error('Realtime connection is not available. Sign in with the API online to start a huddle.');
    this.socket = socket;
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private emitState(patch: Partial<HuddleState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  private setParticipant(socketId: string, patch: Partial<HuddleParticipant>) {
    this.emitState({
      participants: this.state.participants.map((p) => (p.socketId === socketId ? { ...p, ...patch } : p)),
    });
  }

  async start(): Promise<MediaStream | null> {
    try {
      this.bindSignalling();
      try {
        this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      } catch (err) {
        try {
          this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          this.emitState({ error: 'Camera unavailable. Joined with audio only.' });
        } catch {
          this.localStream = null;
          this.emitState({ error: 'Microphone and camera unavailable. Joined in listen-only mode.' });
        }
      }
      if (this.closed) {
        this.localStream?.getTracks().forEach((track) => track.stop());
        return null;
      }
      this.cameraTrack = this.localStream?.getVideoTracks()[0] ?? null;
      this.emitState({
        mic: Boolean(this.localStream?.getAudioTracks().length),
        camera: Boolean(this.cameraTrack),
      });

      if (!this.socket) {
        // Demo workspace: local camera/mic preview only, nothing leaves the browser.
        this.emitState({
          status: 'live', selfId: 'local',
          participants: [{
            socketId: 'local', userId: 'me', name: 'You', mic: this.state.mic,
            camera: this.state.camera, screen: false, stream: this.localStream ?? undefined,
          }],
        });
        return this.localStream;
      }
      const ack = await this.emitWithAck('call:join', { callId: this.callId });
      if (this.closed) { this.socket.emit('call:leave', { callId: this.callId }); return null; }
      if (!ack?.ok) throw new Error(ack?.error ?? 'Could not join the call');
      const selfId: string = ack.self;
      const existing: HuddleParticipant[] = (ack.participants ?? []).map((p: any) => ({ ...p }));
      this.emitState({
        status: 'live',
        selfId,
        participants: [
          { socketId: selfId, userId: 'me', name: 'You', mic: this.state.mic, camera: this.state.camera, screen: false, stream: this.localStream ?? undefined },
          ...existing,
        ],
      });
      this.socket.emit('call:state', { callId: this.callId, mic: this.state.mic, camera: this.state.camera });
      // Newcomer initiates an offer to every participant already in the room.
      for (const peer of existing) await this.createOffer(peer.socketId);
      return this.localStream;
    } catch (err) {
      this.emitState({ status: 'error', error: (err as Error).message });
      return null;
    }
  }

  private bindSignalling() {
    if (!this.socket) return;
    const signal = async ({ from, data }: { from: string; data: any }) => {
      if (this.closed) return;
      try {
        if (data?.kind === 'offer') {
          const pc = this.ensurePeer(from);
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
          await this.flushIce(from);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          this.socket?.emit('call:signal', {
            callId: this.callId, target: from,
            data: { kind: 'answer', sdp: { type: answer.type, sdp: answer.sdp } },
          });
        } else if (data?.kind === 'answer') {
          const pc = this.peers.get(from);
          if (pc && pc.signalingState !== 'stable') {
            await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
            await this.flushIce(from);
          }
        } else if (data?.kind === 'ice' && data.candidate) {
          const pc = this.peers.get(from);
          if (pc?.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => undefined);
          } else {
            const queue = this.pendingIce.get(from) ?? [];
            queue.push(data.candidate);
            this.pendingIce.set(from, queue);
          }
        }
      } catch (err) {
        console.warn('[huddle] signal failed', err);
      }
    };

    const joined = ({ participant }: { participant: HuddleParticipant }) => {
      if (!participant || participant.socketId === this.state.selfId) return;
      if (this.state.participants.some((p) => p.socketId === participant.socketId)) return;
      this.emitState({ participants: [...this.state.participants, participant] });
      // The joining peer sends the offer; existing peers only prepare a connection.
      this.ensurePeer(participant.socketId);
    };

    const left = ({ socketId }: { socketId: string }) => {
      this.closePeer(socketId);
      this.emitState({ participants: this.state.participants.filter((p) => p.socketId !== socketId) });
    };

    const participantState = (payload: { socketId: string; mic: boolean; camera: boolean; screen: boolean }) => {
      this.setParticipant(payload.socketId, { mic: payload.mic, camera: payload.camera, screen: payload.screen });
    };

    const ended = () => {
      this.emitState({ status: 'ended' });
      this.teardownPeers();
    };

    const reconnect = () => { void this.rejoin(); };

    this.handlers = [
      ['call:signal', signal],
      ['call:participant-joined', joined],
      ['call:participant-left', left],
      ['call:participant-state', participantState],
      ['call:ended', ended],
      ['connect', reconnect],
    ];
    for (const [event, handler] of this.handlers) this.socket.on(event, handler);
  }

  private ensurePeer(socketId: string): RTCPeerConnection {
    let pc = this.peers.get(socketId);
    if (pc) return pc;
    pc = new RTCPeerConnection({ iceServers: this.iceServers as RTCIceServer[] });
    this.peers.set(socketId, pc);

    for (const track of this.localStream?.getTracks() ?? []) {
      pc.addTrack(track, this.localStream!);
    }
    if (!this.localStream?.getAudioTracks().length) pc.addTransceiver('audio', { direction: 'recvonly' });
    if (!this.localStream?.getVideoTracks().length) pc.addTransceiver('video', { direction: 'recvonly' });

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.socket?.emit('call:signal', {
        callId: this.callId, target: socketId,
        data: { kind: 'ice', candidate: event.candidate.toJSON() },
      });
    };

    pc.ontrack = (event) => {
      const [stream] = event.streams;
      if (!stream) return;
      const participant = this.state.participants.find((p) => p.socketId === socketId);
      this.emitState({
        participants: this.state.participants.map((p) =>
          p.socketId === socketId ? { ...p, stream } : p,
        ),
      });
      if (!participant) {
        this.emitState({
          participants: [...this.state.participants, {
            socketId, userId: socketId, name: 'Guest', mic: true, camera: true, screen: false, stream,
          }],
        });
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc!.connectionState;
      this.setParticipant(socketId, { connection: state });
      if (state === 'failed' && pc!.signalingState === 'stable') {
        void this.createOffer(socketId).catch(() => undefined);
      }
    };

    return pc;
  }

  private async createOffer(socketId: string) {
    const pc = this.ensurePeer(socketId);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.socket?.emit('call:signal', {
      callId: this.callId, target: socketId,
      data: { kind: 'offer', sdp: { type: offer.type, sdp: offer.sdp } },
    });
  }

  /** Socket.io reconnected (network blip): re-register with the call and
   * renegotiate with everyone already present under the new socket id. */
  private async rejoin() {
    if (this.closed || this.state.status !== 'live') return;
    this.teardownPeers();
    this.pendingIce.clear();
    try {
      const ack = await this.emitWithAck('call:join', { callId: this.callId });
      if (!ack?.ok) {
        this.emitState({ status: 'error', error: ack?.error ?? 'Lost the call' });
        return;
      }
      const selfId: string = ack.self;
      const existing: HuddleParticipant[] = ack.participants ?? [];
      this.emitState({
        selfId,
        participants: [
          { socketId: selfId, userId: 'me', name: 'You', mic: this.state.mic, camera: this.state.camera, screen: this.state.screen, stream: this.localStream ?? undefined },
          ...existing,
        ],
      });
      for (const peer of existing) await this.createOffer(peer.socketId);
    } catch (err) {
      console.warn('[huddle] rejoin failed', err);
    }
  }

  private async flushIce(socketId: string) {
    const queue = this.pendingIce.get(socketId) ?? [];
    const pc = this.peers.get(socketId);
    if (pc) {
      for (const candidate of queue) {
        await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => undefined);
      }
    }
    this.pendingIce.delete(socketId);
  }

  private closePeer(socketId: string) {
    this.peers.get(socketId)?.close();
    this.peers.delete(socketId);
    this.pendingIce.delete(socketId);
  }

  private teardownPeers() {
    for (const socketId of Array.from(this.peers.keys())) this.closePeer(socketId);
    this.pendingIce.clear();
  }

  private emitWithAck(event: string, payload: any): Promise<any> {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; resolve({ ok: false, error: 'Signalling timed out' }); }
      }, 10_000);
      if (!this.socket) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: true, self: 'local', participants: [] });
        return;
      }
      this.socket.emit(event, payload, (ack: any) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ack ?? { ok: false, error: 'No response from server' });
      });
    });
  }

  toggleMic() {
    if (!this.localStream?.getAudioTracks().length) return;
    const enabled = !this.state.mic;
    for (const track of this.localStream?.getAudioTracks() ?? []) track.enabled = enabled;
    this.emitState({ mic: enabled });
    this.socket?.emit('call:state', { callId: this.callId, mic: enabled });
  }

  toggleCamera() {
    if (!this.localStream?.getVideoTracks().length) return;
    const enabled = !this.state.camera;
    for (const track of this.localStream?.getVideoTracks() ?? []) track.enabled = enabled;
    this.emitState({ camera: enabled });
    this.socket?.emit('call:state', { callId: this.callId, camera: enabled });
  }

  async shareScreen() {
    if (this.state.screen) return this.stopShare();
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const track = display.getVideoTracks()[0];
      this.displayTrack = track;
      for (const pc of this.peers.values()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        await sender?.replaceTrack(track);
      }
      track.onended = () => void this.stopShare();
      this.emitState({ screen: true });
      this.socket?.emit('call:state', { callId: this.callId, screen: true });
    } catch (error) {
      if ((error as Error).name !== 'NotAllowedError') this.emitState({ error: 'Screen sharing could not start.' });
    }
  }

  async stopShare() {
    this.displayTrack?.stop();
    this.displayTrack = null;
    const camera = this.cameraTrack ?? this.localStream?.getVideoTracks()[0] ?? null;
    for (const pc of this.peers.values()) {
      const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
      await sender?.replaceTrack(camera);
    }
    this.emitState({ screen: false });
    this.socket?.emit('call:state', { callId: this.callId, screen: false });
  }

  async leave(options: { end?: boolean } = {}) {
    if (this.closed) return;
    this.closed = true;
    this.socket?.emit(options.end ? 'call:end' : 'call:leave', { callId: this.callId });
    if (this.socket) for (const [event, handler] of this.handlers) this.socket.off(event, handler);
    this.teardownPeers();
    this.displayTrack?.stop();
    this.localStream?.getTracks().forEach((track) => track.stop());
    this.emitState({ status: 'ended' });
    if (options.end) await api.calls.end(this.callId).catch(() => undefined);
  }
}
