#!/usr/bin/env node
/*
 * Build the homepage:
 *   - read src/index.template.html & src/friends.template.html
 *   - render content/about.md, news.md, friends.md, publications/*.md
 *   - copy assets/ → dist/assets/
 *   - write dist/index.html & dist/friends/index.html with asset cache-busting hashes
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const yaml = require('js-yaml');
const { marked } = require('marked');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');

// ---------- helpers ----------

function read(p) { return fs.readFileSync(p, 'utf8'); }

function fileHash(relPath) {
  try {
    const buf = fs.readFileSync(path.join(ROOT, relPath));
    return crypto.createHash('md5').update(buf).digest('hex').slice(0, 8);
  } catch {
    return '';
  }
}

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { fm: {}, body: text };
  return {
    fm: yaml.load(m[1]) || {},
    body: (m[2] || '').trim(),
  };
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

/**
 * Light touch: ONLY prevent standalone trailing emoji symbols (🎉, 🎇, 💥, 🎓, 🌈)
 * from dropping onto a new line by themselves. Leave all words free to wrap naturally.
 */
function glueStandaloneEmoji(html) {
  if (!html) return '';
  return String(html)
    .split(/(<[^>]+>)/g)
    .map((part, idx) => (idx % 2 === 0
      ? part.replace(/\s+(?=[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}])/gu, '\u00A0')
      : part))
    .join('');
}

function md(text)       { return glueStandaloneEmoji(marked.parse(text || '')); }
function mdInline(text) { return glueStandaloneEmoji(marked.parseInline(text || '')); }

function formatDate(iso) {
  if (!iso) return '';
  const d = iso instanceof Date ? iso : new Date(String(iso) + 'T00:00:00Z');
  if (isNaN(d)) return String(iso);
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${months[d.getUTCMonth()]} ${dd}, ${d.getUTCFullYear()}`;
}

function isoKey(iso) {
  if (!iso) return '';
  const d = iso instanceof Date ? iso : new Date(String(iso) + 'T00:00:00Z');
  return isNaN(d) ? String(iso) : d.toISOString().slice(0, 10);
}

function readImageDimensions(relPath) {
  try {
    const abs = path.join(ROOT, relPath);
    const buf = fs.readFileSync(abs);
    if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker >= 0xc0 && marker <= 0xc3) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
  } catch {}
  return null;
}

function paperLinkIcon(text, url) {
  const t = String(text || '').trim();
  if (/^pdf$/i.test(t)) return 'far fa-file-pdf';
  if (/^code$/i.test(t)) return /github\.com/i.test(url || '') ? 'fab fa-github' : 'fas fa-code';
  if (/project|website|page/i.test(t)) return 'fas fa-globe';
  if (/video|talk/i.test(t)) return 'far fa-circle-play';
  if (/slide|ppt/i.test(t)) return 'fas fa-person-chalkboard';
  if (/data/i.test(t)) return 'fas fa-database';
  return 'fas fa-up-right-from-square';
}

const SHORT_INSTITUTIONS = [
  [/ShanghaiTech University/i, 'ShanghaiTech'],
  [/University of Michigan/i, 'UMich'],
  [/Yale University/i, 'Yale'],
  [/Massachusetts Institute of Technology/i, 'MIT'],
  [/Stanford University/i, 'Stanford'],
  [/Johns Hopkins University/i, 'JHU'],
  [/Tsinghua University/i, 'Tsinghua'],
  [/Peking University/i, 'PKU'],
  [/University of California,\s*Berkeley/i, 'UC Berkeley'],
];

function shortenInstitution(raw) {
  for (const [re, shortName] of SHORT_INSTITUTIONS) {
    if (re.test(raw)) return shortName;
  }
  return raw.replace(/\s+University$/i, '').trim() || raw;
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

// ---------- renderers ----------

function renderFriendsData() {
  const { fm, body } = parseFrontmatter(read(path.join(ROOT, 'content/friends.md')));
  const lines = body.split(/\r?\n/).filter(l => l.trim().startsWith('-'));

  const parsed = lines.map(line => {
    const m = line.match(/\[\*\*(.+?)\*\*\]\((.+?)\)\s*[—–-]\s*(.+)$/);
    if (m) {
      const fullAff = m[3].trim();
      const commaIdx = fullAff.indexOf(',');
      const rawInst = commaIdx !== -1 ? fullAff.slice(commaIdx + 1).trim() : fullAff;
      return {
        name: m[1].trim(),
        url: m[2].trim(),
        fullAff,
        shortInst: shortenInstitution(rawInst),
      };
    }
    return null;
  }).filter(Boolean);

  const sidebarHtml = parsed.length ? `
        <div class="sidebar-friends" aria-label="Friends">
          <h2 class="sidebar-friends-title">Friends</h2>
          <ul class="sidebar-friends-list">${parsed.map(f => `
            <li><a href="${esc(f.url)}" target="_blank" rel="noopener" title="${esc(f.fullAff)}">${esc(f.name)}</a>${f.shortInst ? `<span class="friend-inst"> · ${esc(f.shortInst)}</span>` : ''}</li>`).join('')}
          </ul>
        </div>` : '';

  const inner = marked.parse(body).replace(/^\s*<ul>\s*/, '').replace(/\s*<\/ul>\s*$/, '');
  return { sub: fm.description || '', list: inner, sidebarHtml };
}

function renderAbout(sidebarFriendsHtml) {
  const { fm, body } = parseFrontmatter(read(path.join(ROOT, 'content/about.md')));

  const topics = (fm.topics || []).map(t => `<li>${mdInline(t)}</li>`).join('');
  const socials = (fm.social || []).map(s => {
    if (s.popup) {
      return `<button type="button" class="social-popup" data-zoom-src="${esc(s.popup)}" data-zoom-alt="${esc(s.title || '')}" data-zoom-kind="qr" title="${esc(s.title || '')}" aria-label="${esc(s.title || '')}"><i class="${esc(s.icon)}" aria-hidden="true"></i></button>`;
    }
    return `<a href="${esc(s.url)}" target="_blank" rel="noopener" title="${esc(s.title || '')}" aria-label="${esc(s.title || '')}"><i class="${esc(s.icon)}" aria-hidden="true"></i></a>`;
  }).join('');

  const [emailUser, emailDomain] = (fm.email || '').split('@');
  const dims = fm.photo ? readImageDimensions(fm.photo) : null;
  const sizeAttrs = dims ? ` width="${dims.width}" height="${dims.height}"` : '';
  const cvEn = fm.cv_en || 'assets/pdf/CV_QingWu_EN.pdf';
  const cvCn = fm.cv_cn || '';
  const cvBlock = cvCn
    ? `<div class="profile-cv-block" aria-label="Curriculum Vitae">
          <h2 class="sidebar-section-title">Curriculum Vitae</h2>
          <div class="profile-cv-links">
            <a class="profile-cv" href="${esc(cvEn)}" target="_blank" rel="noopener" aria-label="Curriculum Vitae (English)">EN</a>
            <span class="cv-sep" aria-hidden="true">·</span>
            <a class="profile-cv" href="${esc(cvCn)}" target="_blank" rel="noopener" aria-label="Curriculum Vitae (Chinese)">CN</a>
          </div>
        </div>`
    : `<div class="profile-cv-block" aria-label="Curriculum Vitae">
          <div class="profile-cv-links">
            <a class="profile-cv" href="${esc(cvEn)}" target="_blank" rel="noopener">Curriculum Vitae</a>
          </div>
        </div>`;

  return {
    profile: `
      <aside class="profile" aria-label="Personal profile">
        <div class="profile-photo-frame"><img src="${esc(fm.photo)}" alt="Photo of ${esc(fm.name)}"${sizeAttrs} fetchpriority="high" decoding="async" /></div>
        <div class="profile-identity">
          <h1>${esc(fm.name || '')}${fm.name_cn ? `<span class="cn" lang="zh-CN">${esc(fm.name_cn)}</span>` : ''}</h1>
        </div>
        ${socials ? `<div class="social-row">${socials}</div>` : ''}
        ${fm.email ? `<div><button type="button" class="profile-email" data-copy-email="${esc(fm.email)}" title="Click to copy email">${esc(emailUser)} <span class="at">[at]</span> ${esc(emailDomain)}</button></div>` : ''}
        ${cvBlock}${sidebarFriendsHtml}
      </aside>`.trim(),
    about: `${md(body)}${topics ? `<ul class="topic-list">${topics}</ul>` : ''}`,
  };
}

function renderNews() {
  const raw = read(path.join(ROOT, 'content/news.md'));
  const chunks = raw.split(/^##\s+/m).slice(1);
  const items = chunks.map(chunk => {
    const nl = chunk.indexOf('\n');
    const date = (nl === -1 ? chunk : chunk.slice(0, nl)).trim();
    const body = (nl === -1 ? '' : chunk.slice(nl + 1)).trim();
    return { date, body };
  });
  items.sort((a, b) => (isoKey(a.date) < isoKey(b.date) ? 1 : -1));

  const rows = items.map(d => `
        <li>
          <span class="news-date">${esc(formatDate(d.date))}</span>
          <span class="news-body">${mdInline(d.body)}</span>
        </li>`);
  const latestCount = 6;
  return `<ul class="news-list">${rows.slice(0, latestCount).join('')}</ul>${rows.length > latestCount ? `
    <details class="news-archive">
      <summary>Earlier news<span>(${rows.length - latestCount})</span></summary>
      <ul class="news-list">${rows.slice(latestCount).join('')}</ul>
    </details>` : ''}`;
}

function renderPublications() {
  const listPath = path.join(ROOT, 'content/publications/_list.json');
  const list = JSON.parse(read(listPath));
  const files = list.publications || [];

  const visible = files
    .map(f => parseFrontmatter(read(path.join(ROOT, 'content/publications', f))).fm)
    .filter(p => p && p.selected === true);

  if (visible.length === 0) {
    return `<p class="loading">No publications marked as <code>selected: true</code>.</p>`;
  }

  return visible.map(p => {
    const authors = (p.authors || '').split(/,\s*/).map(name =>
      `<span class="author-item">${marked.parseInline(name)}</span>`
    ).join(', ');

    const [venue, ...notes] = p.badges || [];
    const venueText = venue?.text || p.venue || '';
    const label = esc(p.thumb_alt || p.title || '');
    const thumb = p.thumb ? `
        <button type="button" class="pub-thumb" data-zoom-src="${esc(p.thumb)}" data-zoom-alt="${label}" aria-label="Enlarge: ${label}">
          ${venueText ? `<span class="pub-venue-tag">${esc(venueText)}</span>` : ''}
          <img src="${esc(p.thumb)}" alt="" loading="lazy" />
        </button>` : '';

    // Atomic primary metadata cluster (PDF · Code, plus fallback venue if no thumbnail)
    const primaryParts = [];
    if (!p.thumb && venueText) primaryParts.push(`<span class="pub-venue">${esc(venueText)}</span>`);
    for (const l of (p.links || [])) {
      const icon = paperLinkIcon(l.text, l.url);
      primaryParts.push(`<a href="${esc(l.url)}" class="paper-link" target="_blank" rel="noopener"><i class="${icon}" aria-hidden="true"></i><span class="paper-link-text">${esc(l.text)}</span></a>`);
    }
    const primaryCluster = primaryParts.length
      ? `<span class="pub-meta-primary">${primaryParts.join('<span class="meta-dot" aria-hidden="true">·</span>')}</span>`
      : '';

    const distinctions = notes.map(b =>
      `<span class="pub-note">${esc(b.text)}</span>`
    ).join('');
    const metaRow = (primaryCluster || distinctions) ? `
          <div class="pub-meta">
            ${primaryCluster}${distinctions}
          </div>` : '';

    return `
      <article class="pub">${thumb}
        <div class="pub-body">
          <h3 class="pub-title">${esc(p.title || '')}</h3>
          <p class="pub-authors">${authors}</p>${metaRow}
        </div>
      </article>`;
  }).join('').trim();
}

// ---------- main ----------

function build() {
  const tStart = Date.now();
  console.log('▶ building…');

  const aboutFm = parseFrontmatter(read(path.join(ROOT, 'content/about.md'))).fm;
  const meta = {
    title:       aboutFm.page_title       || (aboutFm.name || 'Homepage'),
    description: aboutFm.page_description || `Personal academic homepage of ${aboutFm.name || ''} — Senior Algorithm Engineer at Ant Group Medical AI Lab.`,
    author:      aboutFm.name             || '',
  };

  const cssVer = fileHash('assets/css/style.css');
  const jsVer = fileHash('assets/js/main.js');
  const withAssetHashes = (html) => html
    .replace(/(assets\/css\/style\.css)(?=["'])/g, `$1?v=${cssVer}`)
    .replace(/(assets\/js\/main\.js)(?=["'])/g, `$1?v=${jsVer}`)
    .replace(/(assets\/(?:pdf|img)\/[^"']+\.(?:pdf|jpg|jpeg|png))(?=["'])/g, (m) => {
      const h = fileHash(m);
      return h ? `${m}?v=${h}` : m;
    });

  const tmpl = read(path.join(ROOT, 'src/index.template.html'));
  const friends = renderFriendsData();
  const about = renderAbout(friends.sidebarHtml);

  const rendered = withAssetHashes(tmpl
    .replaceAll('{{title}}',       esc(meta.title))
    .replaceAll('{{description}}', esc(meta.description))
    .replaceAll('{{author}}',      esc(meta.author))
    .replace('{{profile}}',        about.profile)
    .replace('{{about}}',          about.about)
    .replace('{{news}}',           renderNews())
    .replace('{{publications}}',   renderPublications()));

  const renderedFriends = withAssetHashes(read(path.join(ROOT, 'src/friends.template.html'))
    .replaceAll('{{title}}',       esc(`Friends | ${meta.author}`))
    .replaceAll('{{description}}', esc(friends.sub))
    .replaceAll('{{author}}',      esc(meta.author))
    .replace('{{friends_sub}}',    esc(friends.sub))
    .replace('{{friends}}',        friends.list));

  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });
  fs.writeFileSync(path.join(DIST, 'index.html'), rendered);
  fs.mkdirSync(path.join(DIST, 'friends'), { recursive: true });
  fs.writeFileSync(path.join(DIST, 'friends/index.html'), renderedFriends);
  copyDir(path.join(ROOT, 'assets'), path.join(DIST, 'assets'));
  fs.writeFileSync(path.join(DIST, '.nojekyll'), '');

  console.log(`✔ built dist/ in ${Date.now() - tStart}ms`);
}

if (require.main === module) build();

module.exports = { build };
