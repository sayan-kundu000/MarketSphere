import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.cwd(), 'apps/web/public/images');
fs.mkdirSync(dir, { recursive: true });

const items = [
  ['headphones-black', '#0f172a', '#38bdf8', 'ANC Headphones', 'Matte Black'],
  ['headphones-silver', '#334155', '#a5f3fc', 'ANC Headphones', 'Arctic Silver'],
  ['keyboard-slate', '#1e293b', '#818cf8', 'Mechanical 75%', 'Slate Pro'],
  ['chair-graphite', '#18181b', '#34d399', 'Ergonomic Chair', 'Graphite Mesh'],
  ['dock-alu', '#1e293b', '#f59e0b', '11-in-1 Dock', 'Thunderbolt 4'],
  ['watch-obsidian', '#09090b', '#fb7185', 'GPS Watch', 'Obsidian 44mm'],
  ['espresso-steel', '#27272a', '#fbbf24', 'Espresso Brewer', '15-Bar PID'],
  ['cable-pack', '#1e1b4b', '#22d3ee', '240W USB-C Pack', 'Braided Duo'],
  ['default-product', '#0f172a', '#60a5fa', 'MarketSphere', 'Verified SKU'],
];

for (const [name, c1, c2, title, sub] of items) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c1}"/>
      <stop offset="100%" stop-color="#020617"/>
    </linearGradient>
  </defs>
  <rect width="600" height="400" rx="24" fill="url(#g)"/>
  <circle cx="480" cy="90" r="110" fill="${c2}" fill-opacity="0.16"/>
  <circle cx="120" cy="330" r="90" fill="${c2}" fill-opacity="0.1"/>
  <rect x="48" y="48" width="136" height="28" rx="14" fill="${c2}" fill-opacity="0.22"/>
  <text x="116" y="67" text-anchor="middle" font-family="system-ui,sans-serif" font-size="13" font-weight="700" fill="${c2}">MARKETSPHERE</text>
  <text x="48" y="210" font-family="system-ui,sans-serif" font-size="36" font-weight="800" fill="#f8fafc">${title}</text>
  <text x="48" y="252" font-family="system-ui,sans-serif" font-size="20" font-weight="500" fill="${c2}">${sub}</text>
  <rect x="48" y="292" width="140" height="6" rx="3" fill="${c2}"/>
</svg>`;
  fs.writeFileSync(path.join(dir, `${name}.svg`), svg);
}
console.log('Generated 9 SVG assets in', dir);
