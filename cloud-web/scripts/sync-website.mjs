import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cloudWebDir = path.resolve(__dirname, '..');
const websiteDir = path.resolve(cloudWebDir, '../website');
const distDir = path.resolve(cloudWebDir, 'dist');

if (!fs.existsSync(websiteDir)) {
  throw new Error(`Website directory not found: ${websiteDir}`);
}
if (!fs.existsSync(distDir)) {
  throw new Error(`Dist directory not found: ${distDir}`);
}

const filesToCopy = ['index.html', 'styles.css', 'main.js'];
for (const file of filesToCopy) {
  const src = path.join(websiteDir, file);
  const dest = path.join(distDir, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dest);
  }
}

const assetsSrc = path.join(websiteDir, 'assets');
const assetsDest = path.join(distDir, 'assets');
if (fs.existsSync(assetsSrc)) {
  fs.cpSync(assetsSrc, assetsDest, { recursive: true, force: true });
}

console.log('Synced website static assets into cloud-web/dist');
