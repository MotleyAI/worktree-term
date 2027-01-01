import { randomBytes } from 'node:crypto';
import WebSocket, { type RawData } from 'ws';
import { BROWSER_PROTOCOL_VERSION, decodeMessage, encodeMessage, type MessageOf } from '../protocol/index.js';
import { errorText } from './errors.js';

export type HubMessage = MessageOf<'hubToBrowser'>;
type BrowserMessage = MessageOf<'browserToHub'>;
type DaemonRequest = Extract<BrowserMessage, { t: 'host' }>['m'];
type DaemonEvent = Extract<HubMessage, { t: 'host' }>['m'];
type Unnumbered<T> = T extends unknown ? Omit<T, 'req'> : never;
/** A daemon request without its `req`, which the session numbers. */
export type DaemonRequestBody = Unnumbered<Extract<DaemonRequest, { req: number }>>;
/** A daemon's answer to a request. */
export type Reply = Extract<DaemonEvent, { t: 'done' | 'termCreated' }>;

export interface HubAddress {
  port: number;
  token: string;
  /** The package version, sent in `hello`. */
  version: string;
}

interface Pending {
  host: number;
  resolve: (reply: Reply) => void;
  reject: (error: Error) => void;
}

const textOf = (data: RawData): string => {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data).toString('utf8');
};

/** A browser-link session with the hub, as a page holds one. */
export class HubSession {
  /** Every message after `hello`. */
  onMessage: (message: HubMessage) => void = () => undefined;
  /** The session failed or closed before `close()`. */
  onEnd: (error: Error) => void = () => undefined;
  private socket: WebSocket | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextReq = 1;
  private greeted = false;
  private ended: Error | null = null;
  private refuseGreeting: (error: Error) => void = () => undefined;

  constructor(private readonly address: HubAddress) {}

  /** Connects and resolves once both sides said hello. */
  open(): Promise<void> {
    const own = `127.0.0.1:${String(this.address.port)}`;
    const socket = new WebSocket(`ws://${own}/ws`, ['wtd', `wtd.token.${this.address.token}`], {
      origin: `http://${own}`,
      perMessageDeflate: false,
    });
    this.socket = socket;
    return new Promise((resolve, reject) => {
      this.refuseGreeting = reject;
      socket.on('message', (data, isBinary) => {
        if (!isBinary) this.receive(textOf(data), resolve);
      });
      socket.once('unexpected-response', (_req, res) => {
        this.fail(new Error(`the hub refused the session with HTTP ${String(res.statusCode)}`));
      });
      socket.on('error', (error) => {
        this.fail(error);
      });
      socket.once('close', () => {
        this.fail(new Error('the hub session ended before the answer'));
      });
    });
  }

  /** Sends `body` to `host`'s daemon and resolves with its answer; a refusal rejects with its message. */
  request(host: number, body: DaemonRequestBody): Promise<Reply> {
    if (this.ended !== null) return Promise.reject(this.ended);
    const req = this.nextReq++;
    return new Promise((resolve, reject) => {
      this.pending.set(req, { host, resolve, reject });
      const m: DaemonRequest = { ...body, req };
      this.send({ t: 'host', host, m });
    });
  }

  close(): void {
    this.end(new Error('the hub session was closed'));
    this.socket?.close();
  }

  private send(message: BrowserMessage): void {
    this.socket?.send(encodeMessage('browserToHub', message));
  }

  private receive(text: string, greeted: () => void): void {
    if (this.ended !== null) return;
    let message: HubMessage;
    try {
      message = decodeMessage('hubToBrowser', text);
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(errorText(error)));
      return;
    }
    if (!this.greeted) {
      this.greet(message, greeted);
      return;
    }
    if (message.t === 'error' && message.req === null) {
      this.fail(new Error(`the hub ended the session: ${message.message}`));
      return;
    }
    if (!this.settle(message)) this.onMessage(message);
  }

  private greet(message: HubMessage, greeted: () => void): void {
    if (message.t !== 'hello') {
      this.fail(new Error(`the hub sent ${message.t} before hello`));
      return;
    }
    if (message.protocol !== BROWSER_PROTOCOL_VERSION) {
      this.fail(
        new Error(`the hub speaks browser protocol ${String(message.protocol)}, this wtd speaks ${String(BROWSER_PROTOCOL_VERSION)}`),
      );
      return;
    }
    this.greeted = true;
    this.send({
      t: 'hello',
      protocol: BROWSER_PROTOCOL_VERSION,
      version: this.address.version,
      instance: randomBytes(12).toString('base64url'),
    });
    greeted();
  }

  /** Settles the request `message` answers; false when it answers none of ours. */
  private settle(message: HubMessage): boolean {
    if (message.t === 'host') {
      const m = message.m;
      if (m.t !== 'done' && m.t !== 'error' && m.t !== 'termCreated') return false;
      if (m.req === null) return false;
      const pending = this.pending.get(m.req);
      if (pending?.host !== message.host) return false;
      this.pending.delete(m.req);
      if (m.t === 'error') pending.reject(new Error(m.message));
      else pending.resolve(m);
      return true;
    }
    if (message.t !== 'error' || message.req === null) return false;
    const pending = this.pending.get(message.req);
    if (pending === undefined) return false;
    this.pending.delete(message.req);
    pending.reject(new Error(message.message));
    return true;
  }

  private fail(error: Error): void {
    if (this.ended !== null) return;
    this.end(error);
    this.refuseGreeting(error);
    this.onEnd(error);
    this.socket?.terminate();
  }

  private end(error: Error): void {
    if (this.ended !== null) return;
    this.ended = error;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}
