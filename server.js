const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const os = require('os');
const selfsigned = require('selfsigned');
const { WebSocketServer } = require('ws');

const USE_HTTP =
  process.env.USE_HTTP === '1' ||
  Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME);
const PORT = process.env.PORT || (USE_HTTP ? 8080 : 8443);
const PUBLIC_DIR = path.join(__dirname, 'public');
const VENDOR_MEDIAPIPE_DIR = path.join(__dirname, 'node_modules', '@mediapipe', 'tasks-vision');
const CERT_DIR = path.join(__dirname, 'certs');
const CAPTURES_DIR = path.join(__dirname, 'captures');

[PUBLIC_DIR, CERT_DIR, CAPTURES_DIR].forEach((dir) => {
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      console.warn(`Could not create ${dir}:`, err.message);
    }
  }
});

function getLocalIPs() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

function getOrCreateCert() {
  const keyPath = path.join(CERT_DIR, 'key.pem');
  const certPath = path.join(CERT_DIR, 'cert.pem');

  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return {
      key: fs.readFileSync(keyPath, 'utf8'),
      cert: fs.readFileSync(certPath, 'utf8'),
    };
  }

  const ips = getLocalIPs();
  const altNames = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    ...ips.map((ip) => ({ type: 7, ip })),
  ];

  const attrs = [{ name: 'commonName', value: 'Interactive-LED-Demo' }];
  const pems = selfsigned.generate(attrs, {
    days: 365,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [{ name: 'subjectAltName', altNames }],
  });

  try {
    fs.writeFileSync(keyPath, pems.private, 'utf8');
    fs.writeFileSync(certPath, pems.cert, 'utf8');
  } catch (err) {
    console.warn('Using in-memory SSL cert (could not persist to disk):', err.message);
  }
  return { key: pems.private, cert: pems.cert };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.tflite': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const serverHandler = (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath === '/api/info') {
    const ips = getLocalIPs();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        port: PORT,
        ips,
        hasIdleVideo: fs.existsSync(path.join(PUBLIC_DIR, 'idle.mp4')),
      })
    );
    return;
  }

  let filePath;
  let baseDir = PUBLIC_DIR;
  if (urlPath === '/' || urlPath === '/display') {
    filePath = path.join(PUBLIC_DIR, 'display.html');
  } else if (urlPath === '/phone') {
    filePath = path.join(PUBLIC_DIR, 'phone.html');
  } else if (urlPath.startsWith('/vendor/mediapipe/')) {
    baseDir = VENDOR_MEDIAPIPE_DIR;
    const safeRel = path.normalize(urlPath.slice('/vendor/mediapipe/'.length)).replace(/^(\.\.[/\\])+/, '');
    filePath = path.join(VENDOR_MEDIAPIPE_DIR, safeRel);
  } else {
    const safeRel = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
    filePath = path.join(PUBLIC_DIR, safeRel);
  }

  if (!filePath.startsWith(baseDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const stat = fs.statSync(filePath);

  // Support Range requests for MP4 video looping/seeking
  if (req.headers.range && (ext === '.mp4' || ext === '.webm')) {
    const range = req.headers.range;
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
  });
  fs.createReadStream(filePath).pipe(res);
};

const server = USE_HTTP
  ? http.createServer(serverHandler)
  : https.createServer(getOrCreateCert(), serverHandler);

const wss = new WebSocketServer({ server });

// Room-isolated clients: keyed by Wi-Fi public IP (or optional ?room=xyz)
const rooms = new Map();

function getClientRoomKey(req) {
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    const customRoom = parsed.searchParams.get('room');
    if (customRoom) {
      return `room:${customRoom.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    }
  } catch {}

  const fwd = req.headers['x-forwarded-for'];
  let ip = (typeof fwd === 'string' && fwd.length > 0)
    ? fwd.split(',')[0].trim()
    : (req.socket.remoteAddress || 'unknown');

  // Normalize IPv4-mapped IPv6 and localhost loopback so local tests match
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1' || ip === '127.0.0.1') ip = 'localhost';
  return `ip:${ip}`;
}

function getRoom(roomKey) {
  if (!rooms.has(roomKey)) {
    rooms.set(roomKey, { displays: new Set(), phones: new Set() });
  }
  return rooms.get(roomKey);
}

function broadcastTo(set, messageObj) {
  const payload = JSON.stringify(messageObj);
  for (const client of set) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
}

function sendStatus(roomKey) {
  const room = rooms.get(roomKey);
  if (!room) return;
  const status = {
    type: 'connection-status',
    phoneConnected: room.phones.size > 0,
    displayConnected: room.displays.size > 0,
  };
  broadcastTo(room.displays, status);
  broadcastTo(room.phones, status);
}

wss.on('connection', (ws, req) => {
  ws.role = null;
  ws.roomKey = getClientRoomKey(req);
  const room = getRoom(ws.roomKey);

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'register') {
      if (msg.role === 'display') {
        ws.role = 'display';
        room.displays.add(ws);
      } else if (msg.role === 'phone') {
        ws.role = 'phone';
        room.phones.add(ws);
      }
      sendStatus(ws.roomKey);
      return;
    }

    // Relay WebRTC signaling & state/photo messages ONLY within the same Wi-Fi/room
    if (ws.role === 'phone') {
      if (msg.type === 'photo' && msg.imageData) {
        try {
          const base64 = msg.imageData.replace(/^data:image\/\w+;base64,/, '');
          const filename = `capture_${Date.now()}.jpg`;
          fs.writeFileSync(path.join(CAPTURES_DIR, filename), Buffer.from(base64, 'base64'));
        } catch (err) {
          console.error('Failed to save capture:', err.message);
        }
      }
      broadcastTo(room.displays, msg);
    } else if (ws.role === 'display') {
      broadcastTo(room.phones, msg);
    }
  });

  ws.on('close', () => {
    room.displays.delete(ws);
    room.phones.delete(ws);
    if (room.displays.size === 0 && room.phones.size === 0) {
      rooms.delete(ws.roomKey);
    } else {
      sendStatus(ws.roomKey);
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = getLocalIPs();
  const proto = USE_HTTP ? 'http' : 'https';
  console.log('\n======================================================');
  console.log(`  Interactive LED Phone Demo Server Running (${proto.toUpperCase()})`);
  console.log('======================================================');
  console.log(`  LED Screen (Open on Laptop/TV):`);
  console.log(`    ${proto}://localhost:${PORT}`);
  console.log('');
  console.log(`  Phone Camera (Open on Phone over same Wi-Fi):`);
  if (ips.length > 0) {
    ips.forEach((ip) => console.log(`    ${proto}://${ip}:${PORT}/phone`));
  } else {
    console.log(`    ${proto}://<YOUR-PC-IP>:${PORT}/phone`);
  }
  console.log('======================================================\n');
});
