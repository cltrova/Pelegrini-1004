import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { authorizeSimulator, createSimulatorMonthMiddleware } from './simulador-vps-local.mjs';

const { PORTAL_AUTH_URL, PORTAL_PUBLIC_KEY } = process.env;
if (!PORTAL_AUTH_URL || !PORTAL_PUBLIC_KEY) throw new Error('Autenticação do portal indisponível');

const execute = promisify(execFile);
const script = fileURLToPath(new URL('./simulador-mes-rsys.py', import.meta.url));
const handle = createSimulatorMonthMiddleware({
  authorize: authorizeSimulator(PORTAL_AUTH_URL, PORTAL_PUBLIC_KEY),
  readSnapshot: (company, monthStart) => execute('/usr/bin/python3', [script, company, monthStart],
    { timeout: 105_000, maxBuffer: 16 * 1024 * 1024 }),
});

createServer((request, response) => {
  void handle(request, response, () => response.writeHead(404).end()).catch(() => {
    if (response.headersSent) response.destroy();
    else response.writeHead(400).end();
  });
}).listen(8358, '127.0.0.1');
