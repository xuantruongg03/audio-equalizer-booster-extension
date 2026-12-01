import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 4173);

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon'
};

const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    let safePath = decodeURIComponent(reqUrl.pathname);
    if (safePath === '/') {
        safePath = '/tests/browser-testbed.html';
    }

    const fullPath = path.resolve(ROOT_DIR, '.' + safePath);
    if (!fullPath.startsWith(ROOT_DIR)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
    }

    fs.stat(fullPath, (err, stat) => {
        if (err || !stat.isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found: ' + safePath);
            return;
        }

        const ext = path.extname(fullPath).toLowerCase();
        if (safePath === '/popup/popup.html' && reqUrl.searchParams.get('testHarness') === '1') {
            fs.readFile(fullPath, 'utf8', (readErr, html) => {
                if (readErr) {
                    res.writeHead(500);
                    res.end(readErr.message);
                    return;
                }
                const injected = html.replace('<head>', '<head>\n  <script src="/tests/chrome-mock.js"></script>');
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
                res.end(injected);
            });
            return;
        }

        res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'no-store'
        });
        fs.createReadStream(fullPath).pipe(res);
    });
});

server.listen(PORT, '127.0.0.1', () => {
    console.log(`[Test Server] Serving ${ROOT_DIR} at http://127.0.0.1:${PORT}/tests/browser-testbed.html`);
});
