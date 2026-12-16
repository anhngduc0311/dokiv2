const { execFileSync, spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { userInfo } = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const { setTimeout: delay } = require('node:timers/promises');

const release = path.resolve(__dirname, '..');
const root = path.dirname(release);
const data = path.join(root, '.dokiv2-data');
const stateFile = path.join(data, 'secrets.json');
const databaseDir = path.join(data, 'postgres');
const appPort = 13000;
const dbPort = 15432;
const previousUrl = 'https://hello.hishopvn.com';
const siteDomain = 'dokitruyen.com';

let postgres;
let app;
let worker;
let workerTimer;
let listeners = [];
let stopping = false;

function ensureContainerUser() {
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  process.env.TMPDIR = data;
  try {
    userInfo();
    return;
  } catch (error) {
    if (error.info?.code !== 'ENOENT' || process.env.NSS_WRAPPER_PASSWD) throw error;
  }

  // Solare can assign a container UID with no corresponding /etc/passwd entry.
  const uid = process.getuid();
  const gid = process.getgid();
  const passwd = path.join(data, 'passwd');
  const group = path.join(data, 'group');
  const groups = fs.readFileSync('/etc/group', 'utf8').trimEnd();
  fs.writeFileSync(passwd, `${fs.readFileSync('/etc/passwd', 'utf8').trimEnd()}\ndokiruntime:x:${uid}:${gid}:DokiTruyen:${root}:/usr/sbin/nologin\n`, { mode: 0o600 });
  const groupExists = groups.split('\n').some(line => line.split(':')[2] === String(gid));
  fs.writeFileSync(group, groupExists ? `${groups}\n` : `${groups}\ndokiruntime:x:${gid}:\n`, { mode: 0o600 });

  const library = path.join(__dirname, 'libnss_wrapper.so');
  fs.accessSync(library, fs.constants.R_OK);
  process.execve(process.execPath, [process.execPath, __filename], {
    ...process.env,
    LD_PRELOAD: [library, process.env.LD_PRELOAD].filter(Boolean).join(':'),
    NSS_WRAPPER_PASSWD: passwd,
    NSS_WRAPPER_GROUP: group,
  });
}

function getSecrets() {
  if (!fs.existsSync(stateFile)) {
    if (fs.existsSync(path.join(databaseDir, 'PG_VERSION'))) {
      throw new Error('PostgreSQL exists but the runtime secrets file is missing');
    }
    const secrets = Object.fromEntries(['database', 'jwt', 'admin'].map(key => [key, randomBytes(32).toString('base64url')]));
    fs.writeFileSync(stateFile, JSON.stringify(secrets), { mode: 0o600, flag: 'wx' });
  }
  const secrets = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  if (['database', 'jwt', 'admin'].some(key => typeof secrets[key] !== 'string' || secrets[key].length < 32)) {
    throw new Error('DokiTruyen runtime secrets file is invalid');
  }
  return secrets;
}

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: release, env, stdio: ['ignore', 'inherit', 'inherit'] });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command} ${args[0]} exited with status ${code}`)));
  });
}

async function waitForApp() {
  for (let attempt = 0; attempt < 35; attempt += 1) {
    if (app.exitCode !== null || app.signalCode !== null) throw new Error('Next.js exited before becoming ready');
    try {
      const response = await fetch(`http://127.0.0.1:${appPort}/api/health`, { signal: AbortSignal.timeout(2500) });
      const health = await response.json();
      if (response.ok && health.status === 'healthy' && health.database === 'connected') return;
    } catch {
      // The app and its database schema are still starting.
    }
    await delay(900);
  }
  throw new Error('DokiTruyen did not pass its database health check');
}

function proxy(request, response) {
  const isTls = Boolean(request.socket.encrypted);
  const headers = { ...request.headers };
  delete headers['connection'];
  delete headers['transfer-encoding'];
  headers['x-forwarded-host'] = request.headers.host;
  headers['x-forwarded-proto'] = isTls ? 'https' : 'http';
  headers['x-forwarded-port'] = isTls ? '443' : '80';
  const upstream = http.request({ host: '127.0.0.1', port: appPort, method: request.method, path: request.url, headers }, result => {
    const responseHeaders = { ...result.headers };
    delete responseHeaders['connection'];
    delete responseHeaders['transfer-encoding'];
    response.writeHead(result.statusCode, responseHeaders);
    result.pipe(response);
  });
  upstream.on('error', () => {
    if (response.headersSent) response.destroy();
    else { response.writeHead(502); response.end('DokiTruyen is restarting.'); }
  });
  response.on('close', () => upstream.destroy());
  request.pipe(upstream);
}

function listen(server, port) {
  listeners.push(server);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', resolve);
  });
}

async function stop() {
  stopping = true;
  clearInterval(workerTimer);
  for (const server of listeners) {
    server.close();
    server.closeAllConnections();
  }
  app?.kill();
  worker?.kill();
  if (postgres) await postgres.stop().catch(() => {});
}

function prepareSiteTls() {
  const keyFile = path.join(root, '.dokitruyen-origin.key');
  const requestFile = path.join(root, 'dokitruyen-origin.csr');
  const certificateFile = path.join(root, 'dokitruyen-origin.pem');
  if (fs.existsSync(certificateFile)) {
    return tls.createSecureContext({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certificateFile) });
  }

  if (!fs.existsSync(keyFile)) {
    execFileSync('openssl', ['genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-out', keyFile]);
    fs.chmodSync(keyFile, 0o600);
  }
  if (!fs.existsSync(requestFile)) {
    execFileSync('openssl', ['req', '-new', '-key', keyFile, '-subj', '/CN=' + siteDomain, '-addext', 'subjectAltName=DNS:' + siteDomain, '-out', requestFile]);
  }
  console.log('Origin CSR ready: dokitruyen-origin.csr');
  return null;
}

async function main() {
  ensureContainerUser();
  const cert = fs.readFileSync(path.join(root, 'hello-origin.pem'));
  const key = fs.readFileSync(path.join(root, '.hello-origin.key'));
  const siteTls = prepareSiteTls();
  const appUrl = siteTls ? `https://${siteDomain}` : previousUrl;
  const secrets = getSecrets();
  const googleConfig = path.join(root, 'dokitruyen-google-client-id.txt');
  const googleClientId = fs.existsSync(googleConfig) ? fs.readFileSync(googleConfig, 'utf8').trim() : '';
  const mangaDexConfig = path.join(root, 'dokitruyen-mangadex-proxy-url.txt');
  const mangaDexProxyUrl = fs.existsSync(mangaDexConfig) ? fs.readFileSync(mangaDexConfig, 'utf8').trim() : '';
  const proxyVnConfig = path.join(root, 'dokitruyen-proxy-vn-api-key.txt');
  const proxyVnApiKey = fs.existsSync(proxyVnConfig) ? fs.readFileSync(proxyVnConfig, 'utf8').trim() : '';
  const proxyPoolConfig = path.join(root, 'dokitruyen-proxy-pool.txt');
  const proxyPool = fs.existsSync(proxyPoolConfig) ? fs.readFileSync(proxyPoolConfig, 'utf8').trim() : '';
  const env = {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_SITE_URL: appUrl,
    NEXT_PUBLIC_APP_URL: appUrl,
    GOOGLE_CLIENT_ID: googleClientId || process.env.GOOGLE_CLIENT_ID || '',
    MANGADEX_PROXY_URL: mangaDexProxyUrl || process.env.MANGADEX_PROXY_URL || '',
    PROXY_VN_API_KEY: proxyVnApiKey || process.env.PROXY_VN_API_KEY || '',
    PROXY_POOL: proxyPool || process.env.PROXY_POOL || '',
    DATABASE_DRIVER: 'postgres',
    DATABASE_URL: `postgresql://dokitruyen:${secrets.database}@127.0.0.1:${dbPort}/postgres`,
    JWT_KEY: secrets.jwt,
    ADMIN_EMAIL: 'admin@hello.hishopvn.com',
    ADMIN_PASSWORD: secrets.admin,
  };

  const readyFile = path.join(release, '.solare-build-ready');
  const previousBuild = fs.existsSync(readyFile) ? fs.readFileSync(readyFile, 'utf8').trim() : null;
  if (!previousBuild || (previousBuild !== appUrl && (siteTls || previousBuild !== 'ready'))) {
    if (!previousBuild) await run('npm', ['ci', '--include=dev', '--no-audit', '--no-fund'], env);
    await run('npm', ['run', 'build:standalone'], { ...env, NODE_OPTIONS: '--max-old-space-size=3000' });
    fs.writeFileSync(readyFile, appUrl + '\n');
  }

  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  postgres = new EmbeddedPostgres({
    databaseDir, port: dbPort, user: 'dokitruyen', password: secrets.database,
    persistent: true, authMethod: 'scram-sha-256', autoRehydrateSymlinks: true,
    postgresFlags: ['-h', '127.0.0.1', '-k', data],
  });
  if (!fs.existsSync(path.join(databaseDir, 'PG_VERSION'))) await postgres.initialise();
  await postgres.start();

  const runtime = { ...env, NODE_ENV: 'production', PORT: String(appPort), HOSTNAME: '127.0.0.1' };
  app = spawn(process.execPath, ['.next/standalone/server.js'], { cwd: release, env: runtime, stdio: ['ignore', 'inherit', 'inherit'] });
  app.on('error', error => console.error('Next.js could not start:', error.message));
  await waitForApp();
  await listen(http.createServer(proxy), Number(process.env.PORT || process.env.SERVER_PORT || 25783));
  await listen(https.createServer({
    key,
    cert,
    SNICallback(servername, callback) {
      callback(null, servername === siteDomain && siteTls ? siteTls : undefined);
    },
  }, proxy), 25678);
  console.log(`DokiTruyen is healthy at ${appUrl}`);

  function startWorker() {
    if (stopping || worker) return;
    worker = spawn(process.execPath, ['.next/worker.cjs'], { cwd: release, env: runtime, stdio: ['ignore', 'inherit', 'inherit'] });
    worker.on('error', error => { worker = undefined; console.error('Catalog worker could not start:', error.message); });
    worker.on('exit', () => { worker = undefined; });
  }
  startWorker();
  workerTimer = setInterval(startWorker, 60_000);
  app.once('exit', () => {
    if (!stopping) recover(new Error('Next.js stopped unexpectedly'));
  });
}

async function recover(error) {
  console.error('DokiTruyen setup failed:', error.message);
  await stop();
  require(path.join(root, 'hello-world.js'));
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, async () => { await stop(); process.exit(0); });
}
main().catch(recover);
