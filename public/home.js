const ADJ = ['brisk', 'quiet', 'amber', 'steady', 'lucky', 'bold', 'calm', 'clever', 'sunny', 'nimble', 'mellow', 'swift'];
const NOUN = ['heron', 'otter', 'falcon', 'maple', 'comet', 'badger', 'harbor', 'cedar', 'lynx', 'meadow', 'pebble', 'raven'];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

/** Room names: lowercase letters, digits and inner dashes (matches src/index.ts). */
export function slugify(text) {
  return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
}

const input = document.getElementById('slug');
// Show this site's own address in front of the room name (it differs when self-hosted).
const pre = document.querySelector('.slugrow .pre');
if (pre) pre.textContent = `${location.host}/r/`;
input.value = `${pick(ADJ)}-${pick(NOUN)}-${Math.floor(Math.random() * 90 + 10)}`;

document.getElementById('open').addEventListener('submit', (e) => {
  e.preventDefault();
  const s = slugify(input.value);
  if (!s) {
    input.focus();
    return;
  }
  location.href = `/r/${s}`;
});

let recent = [];
try { recent = JSON.parse(localStorage.getItem('cd-recent') || '[]'); } catch { /* storage blocked */ }
if (Array.isArray(recent) && recent.length) {
  const box = document.getElementById('recent');
  for (const s of recent) {
    if (typeof s !== 'string' || !/^[a-z0-9-]{1,40}$/.test(s)) continue;
    const a = document.createElement('a');
    a.href = `/r/${s}`;
    a.textContent = s;
    box.appendChild(a);
  }
  box.hidden = box.querySelectorAll('a').length === 0;
}
