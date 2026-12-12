#!/usr/bin/env node
// Builds dist/markets-monitor.html: the whole app in one file (CSS, JS and icon inlined).
// Usage: node tools/build.js
const fs = require('fs'), path = require('path');
const R = path.resolve(__dirname, '..');
let html = fs.readFileSync(path.join(R, 'index.html'), 'utf8');
const svg = fs.readFileSync(path.join(R, 'icons/icon.svg'), 'utf8');
const dataIcon = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, f) => `<style>\n${fs.readFileSync(path.join(R, f), 'utf8')}</style>`);
html = html.replace(/<script src="([^"]+)"><\/script>/g, (_, f) => `<script>\n${fs.readFileSync(path.join(R, f), 'utf8').replace(/<\/script/gi, '<\\/script')}</script>`);
html = html.replace(/<link rel="manifest"[^>]*>\n?/, '').replace(/<link rel="apple-touch-icon"[^>]*>\n?/, '')
  .replace(/<link rel="icon" href="[^"]+"/, `<link rel="icon" href="${dataIcon}"`);
fs.mkdirSync(path.join(R, 'dist'), { recursive: true });
fs.writeFileSync(path.join(R, 'dist/markets-monitor.html'), html);
console.log('Wrote dist/markets-monitor.html (' + (html.length / 1024).toFixed(1) + ' KB)');
