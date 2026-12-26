import { start } from './app.js';
const app = await start();
console.log(`Krikbuzz Live on http://localhost:${app.port}`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => app.close().finally(() => process.exit(0)));
