import { loadConfig } from './config.js';
import { createServer } from './server.js';

const config = loadConfig();
const { app, pool, probe } = createServer(config);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    app.log.info({ event: 'worker.stopping', signal });
    void app.close().then(() => process.exit(0));
  });
}

await app.listen({ host: '0.0.0.0', port: config.port });
try {
  await pool.start();
  if (config.startupProbe) await probe();
} catch (err) {
  // Jarayon ishlab turaveradi: /ready 503 qaytaradi, har daqiqada qayta uriniladi
  app.log.error({ event: 'browser.start_failed', reason: (err as Error).message });
}
