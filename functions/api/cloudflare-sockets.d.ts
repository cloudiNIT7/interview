/**
 * Minimal type surface for Cloudflare's TCP socket API.
 *
 * Declared locally rather than pulling in @cloudflare/workers-types, which would
 * collide with the DOM lib this project also relies on.
 */
declare module 'cloudflare:sockets' {
  export interface SocketOptions {
    /** `'off'` plaintext, `'on'` implicit TLS, `'starttls'` upgradeable. */
    secureTransport?: 'off' | 'on' | 'starttls';
    allowHalfOpen?: boolean;
  }

  export interface SocketAddress {
    hostname: string;
    port: number;
  }

  export interface Socket {
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<Uint8Array>;
    readonly closed: Promise<void>;
    close(): Promise<void>;
    /** Only valid when the socket was opened with `secureTransport: 'starttls'`. */
    startTls(): Socket;
  }

  export function connect(address: SocketAddress | string, options?: SocketOptions): Socket;
}
