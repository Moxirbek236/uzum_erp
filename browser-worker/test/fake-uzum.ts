import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Seen {
  method: string;
  host: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const CHALLENGE = '<html><title>Just a moment...</title>Enable JavaScript and cookies to continue</html>';

/** *.uzum.uz o'rnida javob beradigan mahalliy HTTPS server. Haqiqiy Uzumga hech narsa ketmaydi. */
export class FakeUzum {
  readonly seen: Seen[] = [];
  originStatus = 200;
  originHits = 0;
  private server!: Server;

  async start(): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), 'fake-uzum-'));
    const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=uzum.uz',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    );
    this.server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const host = req.headers.host ?? '';
        const path = req.url ?? '';
        if (host === 'seller.uzum.uz') {
          this.originHits++;
          res.writeHead(this.originStatus, { 'content-type': 'text/html' });
          res.end(this.originStatus === 403 ? CHALLENGE : '<html>kabinet</html>');
          return;
        }
        const body = Buffer.concat(chunks).toString();
        this.seen.push({ method: req.method ?? '', host, path, headers: req.headers, body });
        const cors = {
          'access-control-allow-origin': 'https://seller.uzum.uz',
          'access-control-allow-credentials': 'true',
        };
        const json = (status: number, data: unknown, extra = {}) => {
          res.writeHead(status, { 'content-type': 'application/json', ...cors, ...extra });
          res.end(JSON.stringify(data));
        };
        if (path.endsWith('/challenge')) {
          // Haqiqiy Cloudflare kabi: CORS headerisiz
          res.writeHead(403, { 'content-type': 'text/html', server: 'cloudflare', 'cf-mitigated': 'challenge' });
          res.end(CHALLENGE);
        } else if (path.endsWith('/expired')) json(401, { error: 'invalid_token' });
        else if (path.endsWith('/slow')) setTimeout(() => json(200, {}), 5000);
        else if (path.endsWith('/drop')) req.socket.destroy();
        else if (path.endsWith('/redirect')) {
          res.writeHead(302, { location: 'https://example.com/', ...cors });
          res.end();
        } else if (path.endsWith('/pdf')) {
          res.writeHead(200, { 'content-type': 'application/pdf', ...cors });
          res.end(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x80]));
        } else if (path.endsWith('/text')) {
          res.writeHead(200, { 'content-type': 'text/plain', ...cors });
          res.end("oddiy matn: o'zbekcha ў");
        } else if (path === '/api/oauth/token') {
          json(200, { access_token: 'yangi' }, { 'set-cookie': ['sid=1; Path=/', 'x=2; Path=/'] });
        } else json(200, { id: '12345678901234567890', echo: body });
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
  }

  get chromiumOptions() {
    const { port } = this.server.address() as AddressInfo;
    return {
      args: [`--host-resolver-rules=MAP *.uzum.uz:443 127.0.0.1:${port}`, '--no-proxy-server'],
      ignoreHTTPSErrors: true,
    };
  }

  stop(): void {
    this.server.closeAllConnections();
    this.server.close();
  }
}
