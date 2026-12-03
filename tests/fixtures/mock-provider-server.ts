import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export type MockProviderBody = Record<string, any>;

export type MockProviderHandler = (
  body: MockProviderBody,
  req: IncomingMessage,
  res: ServerResponse,
) => unknown | Promise<unknown>;

export interface MockProviderServer {
  baseUrl: string;
  port: number;
  server: Server;
  close(): Promise<void>;
}

/**
 * Starts a loopback-only mock LLM HTTP server for integration tests.
 * Returning `undefined` leaves the response open (useful for cancellation tests);
 * otherwise JSON-serializes the returned payload with HTTP 200.
 * Any error thrown inside the handler is rethrown when `close()` is called.
 */
export async function startMockProviderServer(
  handler: MockProviderHandler,
): Promise<MockProviderServer> {
  let failure: unknown;
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      const body: MockProviderBody = raw.length > 0 ? JSON.parse(raw) : {};
      const payload = await handler(body, req, res);
      if (res.writableEnded || payload === undefined) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    } catch (error) {
      failure = error;
      if (!res.headersSent) res.writeHead(500);
      if (!res.writableEnded) res.end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Mock provider server failed to bind an ephemeral loopback port');
  }

  let closed = false;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    port: address.port,
    server,
    async close() {
      if (!closed) {
        closed = true;
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      }
      if (failure) {
        const error = failure;
        failure = undefined;
        throw error;
      }
    },
  };
}
