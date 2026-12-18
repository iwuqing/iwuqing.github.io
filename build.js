#!/usr/bin/env node
/*
 * Build the homepage:
 *   - read src/index.template.html & src/friends.template.html
 *   - render content/about.md, news.md, friends.md, publications/*.md
 *   - apply anti-orphan / anti-lone-symbol typographic bindings
 *   - copy assets/ → dist/assets/
 *   - write dist/index.html & dist/friends/index.html
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { marked } = require('marked');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');

// ---------- helpers ----------

function read(p) { return fs.readFileSync(p, 'utf8'); }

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
 * HTML-safe anti-orphan & anti-lone-symbol binder:
 * - Prevents trailing emojis, dashes, '+' operators, dates, honorifics, or venue+year tokens
 *   from wrapping onto a new line as an isolated symbol or lone fragment.
 * - Binds the final two words of a block (across inline HTML tags) with \u00A0 so a single word
 *   never sits isolated on the last line.
 */
function polishTypography(html) {
  if (!html) return '';
  const parts = String(html).split(/(<[^>]+>)/g);

  for (let i = 0; i < parts.length; i += 2) {
    let t = parts[i];
    if (!t) continue;
    t = t.replace(/\s+(?=[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}])/gu, '\u00A0');
    t = t.replace(/\s+([—–])/g, '\u00A0$1');
    t = t.replace(/\s+\+\s+/g, '\u00A0+\u00A0');
    t = t.replace(/\b(Dr\.|Prof\.)\s+/g, '$1\u00A0');
    t = t.replace(/\b(Le)\s+(Lu)\b/g, '$1\u00A0$2');
    t = t.replace(/\b(Yuyao)\s+(Zhang)\b/g, '$1\u00A0$2');
    t = t.replace(/\b(Jan\.?|Feb\.?|Mar\.?|Apr\.?|May|Jun\.?|Jul\.?|Aug\.?|Sep\.?|Sept\.?|Oct\.?|Nov\.?|Dec\.?)\s+(\d)/g, '$1\u00A0$2');
    t = t.replace(/\b(ICLR|ICML|AAAI|NeurIPS|MICCAI|IEEE|ISBI|TCI|TMI|Top|TOP|Plan|3D|2D)\s+([A-Z0-9%])/g, '$1\u00A0$2');
    parts[i] = t;
  }

  let seenTrailingWord = false;
  for (let i = parts.length - 1; i >= 0; i -= 2) {
    const t = parts[i];
    if (!t) continue;
    if (!seenTrailingWord) {
      if (/\S/.test(t)) {
        seenTrailingWord = true;
        const m = t.match(/^(.*\S) +(\S+)$/s);
        if (m) {
          parts[i] = `${m[1]}\u00A0${m[2]}`;
          break;
        }
        if (/^ +\S/.test(t)) {
          parts[i] = t.replace(/^ +/, '\u00A0');
          break;
        }
      }
    } else {
      if (/ $/.test(t)) {
        parts[i] = t.replace(/ +$/, '\u00A0');
        break;
      }
      const m = t.match(/^(.*\S) +(\S*)$/s);
      if (m) {
        parts[i] = `${m[1]}\u00A0${m[2]}`;
        break;
      }
    }
  }

  return parts.join('');
}

function mdProse(text) {
  const raw = marked.parse(text || '');
  return raw.replace(/<p>([\s\S]*?)<\/p>/g, (_, inner) => `<p>${polishTypography(inner.trim())}</p>`);
}

function mdInline(text) {
  return polishTypography(marked.parseInline(text || ''));
}

function formatDate(iso) {
  if (!iso) return '';
  const d = iso instanceof Date ? iso : new Date(String(iso) + 'T00:00:00Z');
  if (isNaN(d)) return String(iso);
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${months[d.getUTCMonth()]}\u00A0${dd},\u00A0${d.getUTCFullYear()}`;
}

function isoKey(iso) {
  if (!iso) return '';
  const d = iso instanceof Date ? iso : new Date(String(iso) + 'T00:00:00Z');
  return isNaN(d) ? String(iso) : d.toISOString().slice(0, 10);
}

function readPngDimensions(relPath) {
  try {
    const abs = path.join(ROOT, relPath);
    const buf = fs.readFileSync(abs);
    if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
  } catch {}
  return null;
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
            <li><a href="${esc(f.url)}" target="_blank" rel="noopener" title="${esc(f.fullAff)}">${esc(f.name)}</a>${f.shortInst ? `<span class="friend-inst">\u00A0·\u00A0${esc(f.shortInst)}</span>` : ''}</li>`).join('')}
          </ul>
        </div>` : '';

  const html = mdProse(body);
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
  const [role, ...affiliation] = String(fm.tagline || '').split(/\s*·\s*/);
  const dims = fm.photo ? readPngDimensions(fm.photo) : null;
  const sizeAttrs = dims ? ` width="${dims.width}" height="${dims.height}"` : '';

  return {
    profile: `
      <aside class="profile" aria-label="Personal profile">
        <img class="profile-photo" src="${esc(fm.photo)}" alt="Photo of ${esc(fm.name)}"${sizeAttrs} fetchpriority="high" decoding="async" />
        <div class="profile-identity">
          <h1>${esc(fm.name || '')}${fm.name_cn ? `<span class="cn">${esc(fm.name_cn)}</span>` : ''}</h1>
          <p class="profile-role">${mdInline(role)}</p>
          ${affiliation.length ? `<p class="profile-affiliation">${mdInline(affiliation.join(' · '))}</p>` : ''}
        </div>
        ${socials ? `<div class="social-row">${socials}</div>` : ''}
        ${fm.email ? `<div><button type="button" class="profile-email" data-copy-email="${esc(fm.email)}" title="Click to copy email">${esc(emailUser)}\u00A0<span class="at">[at]</span>\u00A0${esc(emailDomain)}</button></div>` : ''}
        <div><a class="profile-cv" href="assets/pdf/WQ_CV.pdf" target="_blank" rel="noopener">Curriculum\u00A0Vitae</a></div>${sidebarFriendsHtml}
      </aside>`.trim(),
    about: `${mdProse(body)}${topics ? `<ul class="topic-list">${topics}</ul>` : ''}`,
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
      <summary>Earlier\u00A0news<span>(${rows.length - latestCount})</span></summary>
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
    const authorTokens = (p.authors || '').split(/,\s*/).map(name =>
      `<span class="author-item">${marked.parseInline(name)}</span>`
    );
    const authors = authorTokens.length >= 4
      ? authorTokens.slice(0, -2).join(', ') + ', ' + authorTokens.slice(-2).join(',\u00A0')
      : authorTokens.join(', ');

    const [venue, ...notes] = p.badges || [];
    const label = esc(p.thumb_alt || p.title || '');
    const thumb = p.thumb ? `
        <button type="button" class="pub-thumb" data-zoom-src="${esc(p.thumb)}" data-zoom-alt="${label}" aria-label="Enlarge: ${label}">
          <img src="${esc(p.thumb)}" alt="" loading="lazy" />
        </button>` : '';

    // Atomic primary metadata cluster (Venue · PDF · Code) so '·' never dangles on line wrap
    const primaryParts = [];
    const venueText = venue?.text || p.venue || '';
    if (venueText) primaryParts.push(`<span class="pub-venue">${polishTypography(esc(venueText))}</span>`);
    for (const l of (p.links || [])) {
      primaryParts.push(`<a href="${esc(l.url)}" class="paper-link" target="_blank" rel="noopener">${esc(l.text)}</a>`);
    }
    const primaryCluster = `<span class="pub-meta-primary">${primaryParts.join('<span class="meta-dot" aria-hidden="true">·</span>')}</span>`;

    const distinctions = notes.map(b =>
      `<span class="pub-note">${polishTypography(esc(b.text))}</span>`
    ).join('');

    return `
      <article class="pub">${thumb}
        <div class="pub-body">
          <h3 class="pub-title">${polishTypography(esc(p.title || ''))}</h3>
          <p class="pub-authors">${authors}</p>
          <div class="pub-meta">
            ${primaryCluster}${distinctions}
          </div>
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

  const tmpl = read(path.join(ROOT, 'src/index.template.html'));
  const friends = renderFriendsData();
  const about = renderAbout(friends.sidebarHtml);

  const rendered = tmpl
    .replaceAll('{{title}}',       esc(meta.title))
    .replaceAll('{{description}}', esc(meta.description))
    .replaceAll('{{author}}',      esc(meta.author))
    .replace('{{profile}}',        about.profile)
    .replace('{{about}}',          about.about)
    .replace('{{news}}',           renderNews())
    .replace('{{publications}}',   renderPublications());

  const renderedFriends = read(path.join(ROOT, 'src/friends.template.html'))
    .replaceAll('{{title}}',       esc(`Friends | ${meta.author}`))
    .replaceAll('{{description}}', esc(friends.sub))
    .replaceAll('{{author}}',      esc(meta.author))
    .replace('{{friends_sub}}',    esc(friends.sub))
    .replace('{{friends}}',        friends.list);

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
