'use strict';
// Local illustrative state only. No Cooker or provider API is called.
const menuButton = document.querySelector('.menu-toggle');
const mobileMenu = document.querySelector('#mobile-nav');
function closeMenu(restoreFocus = false) {
  menuButton.setAttribute('aria-expanded', 'false');
  menuButton.setAttribute('aria-label', 'Open navigation');
  menuButton.querySelector('use').setAttribute('href', '#i-menu');
  mobileMenu.hidden = true;
  if (restoreFocus) menuButton.focus();
}
menuButton.addEventListener('click', () => {
  if (menuButton.getAttribute('aria-expanded') === 'true') return closeMenu();
  mobileMenu.hidden = false;
  menuButton.setAttribute('aria-expanded', 'true');
  menuButton.setAttribute('aria-label', 'Close navigation');
  menuButton.querySelector('use').setAttribute('href', '#i-close');
});
mobileMenu.addEventListener('click', event => { if (event.target.closest('a')) closeMenu(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !mobileMenu.hidden) closeMenu(true); });
window.matchMedia('(min-width: 801px)').addEventListener('change', event => { if (event.matches) closeMenu(); });

const themeButton = document.querySelector('#theme-toggle');
const scheme = matchMedia('(prefers-color-scheme: light)');
let chosenTheme;
function readTheme() {
  try {
    const value = localStorage.getItem('cooker-site-theme');
    chosenTheme = value === 'light' || value === 'dark' ? value : undefined;
  } catch { /* Storage is optional. */ }
  applyTheme();
}
function applyTheme() {
  const light = chosenTheme ? chosenTheme === 'light' : scheme.matches;
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  document.querySelector('meta[name="theme-color"]').content = light ? '#f7f3ec' : '#0b0b0c';
  const label = light ? 'Use dark theme' : 'Use light theme';
  themeButton.title = label;
  themeButton.setAttribute('aria-label', label);
  themeButton.querySelector('use').setAttribute('href', light ? '#i-moon' : '#i-sun');
}
themeButton.addEventListener('click', () => {
  chosenTheme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme();
  try { localStorage.setItem('cooker-site-theme', chosenTheme); } catch { /* Keep the in-page selection. */ }
});
scheme.addEventListener('change', applyTheme);
window.addEventListener('pageshow', event => { if (event.persisted) readTheme(); });
readTheme();

// Illustrative dependencies only. Each edge comes from the same prerequisites
// as the step list and inspector. Source is context for the six editable stages.
const examples = {
  release: {
    title: 'Storefront release', kind: 'Sample run / #148', status: 'Waiting for review',
    selected: 'review', guide: 'https://cooker.draveniq.dev/docs#concepts',
    nodes: [
      { id: 'source', name: 'Source', icon: 'branch', state: 'main', waits: [],
        text: 'This example starts from a revision on main. A real release should identify the exact commit that produced the image.' },
      { id: 'build', name: 'Build image', icon: 'cube', state: 'Passed', waits: ['source'],
        text: 'The image is built once. Checkout tests and API tests can now run in parallel.' },
      { id: 'checkout', name: 'Checkout tests', icon: 'test', state: 'Passed', waits: ['build'],
        text: 'The checkout flow passed. Push image also needs the API tests to pass.' },
      { id: 'api', name: 'API tests', icon: 'test', state: 'Passed', waits: ['build'],
        text: 'The API checks passed independently of checkout. Both branches feed Push image.' },
      { id: 'push', name: 'Push image', icon: 'push', state: 'Passed', waits: ['checkout','api'],
        text: 'Both checks passed. The image is now in the sample registry, ready for review.' },
      { id: 'review', name: 'Review release', icon: 'review', state: 'Waiting', waits: ['push'],
        text: 'Both checks passed. A reviewer must approve the image before it can deploy to staging.' },
      { id: 'deploy', name: 'Deploy staging', icon: 'rocket', state: 'Blocked', waits: ['review'],
        text: 'Deployment is blocked by Review release. After approval, the configured adapter can deploy the reviewed image.' },
    ],
  },
  n8n: {
    title: 'n8n queue stack', kind: 'Sample plan / Compose', status: 'Startup order',
    selected: 'worker', guide: 'https://cooker.draveniq.dev/workspace#example/n8n',
    nodes: [
      { id: 'postgres', name: 'PostgreSQL', icon: 'db', state: 'Database', waits: [],
        text: 'Both n8n services depend on the database. The Compose health check determines when it is ready.' },
      { id: 'redis', name: 'Redis queue', icon: 'stack', state: 'Queue', waits: [],
        text: 'Redis holds queued work. It can start independently of PostgreSQL.' },
      { id: 'main', name: 'n8n main / web', icon: 'globe', state: 'Web service', waits: ['postgres','redis'],
        text: 'Main starts after both data services are ready and completes migrations before the worker starts.' },
      { id: 'worker', name: 'n8n worker', icon: 'terminal', state: 'Worker', waits: ['postgres','redis','main'],
        text: 'The worker requires PostgreSQL, Redis and n8n main. These arrows show startup order. No services are running in this sample.' },
    ],
  },
};
const graph = document.querySelector('#recipe-graph');
const tabs = [...document.querySelectorAll('[data-example]')];
const switchView = document.querySelector('.recipe-view');
let activeExample = 'release';
let listMode = false;

function selectStep(id) {
  const example = examples[activeExample];
  const node = example.nodes.find(n => n.id === id);
  if (!node) return;
  example.selected = id;
  graph.querySelectorAll('[data-step]').forEach(button => {
    const selected = button.dataset.step === id;
    button.setAttribute('aria-pressed', String(selected));
    if (selected) button.setAttribute('aria-describedby', 'step-description step-requires');
    else button.removeAttribute('aria-describedby');
  });
  graph.querySelectorAll('[data-edge-target]').forEach(path => {
    const selected = path.dataset.edgeTarget === id;
    path.classList.toggle('selected-edge', selected);
    path.setAttribute('marker-end', selected ? 'url(#recipe-selected-arrow)' : 'url(#recipe-arrow)');
  });
  document.querySelector('#step-kind').textContent = node.state;
  document.querySelector('#step-title').textContent = node.name;
  document.querySelector('#step-description').textContent = node.text;
  document.querySelector('#step-requires').textContent = requirements(node);
}

function requirements(node) {
  const names = node.waits.map(id => examples[activeExample].nodes.find(n => n.id === id).name);
  return names.length ? 'Requires ' + names.join(' + ') : 'No prerequisites';
}

// Position wires from measured button edges after resize, zoom and font loading.
// The two direct dependencies of the n8n worker travel around the main service.
function drawEdges() {
  if (listMode) return;
  const bounds = graph.getBoundingClientRect();
  if (!bounds.width) return;
  const vertical = getComputedStyle(graph).getPropertyValue('--vertical').trim() === '1';
  for (const line of graph.querySelectorAll('[data-edge-target]')) {
    const rect = key => graph.querySelector('[data-step="' + key + '"]').getBoundingClientRect();
    const a = rect(line.dataset.from);
    const b = rect(line.dataset.edgeTarget);
    const bypass = line.dataset.edgeTarget === 'worker' && line.dataset.from !== 'main';
    const side = line.dataset.from === 'postgres' ? -1 : 1;
    let x, y, endX, endY, d;
    if (vertical) {
      x = a.left + a.width / 2 - bounds.left;
      y = a.bottom - bounds.top;
      endX = b.left + b.width / 2 - bounds.left;
      endY = b.top - bounds.top - 3;
      if (bypass) {
        x += side * a.width * .31;
        endX += side * b.width * .43;
      } else if (Math.abs(x - endX) > 1 && a.width < b.width) {
        endX += Math.sign(x - endX) * b.width * .18;
      } else if (Math.abs(x - endX) > 1 && a.width > b.width) {
        x += Math.sign(endX - x) * a.width * .18;
      }
      const mid = (y + endY) / 2;
      d = 'M' + x + ' ' + y + ' C' + x + ' ' + mid + ' ' + endX + ' ' + mid + ' ' + endX + ' ' + endY;
    } else {
      x = a.right - bounds.left;
      y = a.top + a.height / 2 - bounds.top;
      endX = b.left - bounds.left - 3;
      endY = b.top + b.height / 2 - bounds.top;
      if (bypass) {
        y += side * 21;
        endX = b.left + b.width / 2 - bounds.left;
        endY = (side < 0 ? b.top - 3 : b.bottom + 3) - bounds.top;
        d = 'M' + x + ' ' + y + ' H' + (endX - 12) + ' Q' + endX + ' ' + y + ' ' + endX + ' ' + (y - side * 12) + ' V' + endY;
      } else {
        if (Math.abs(y - endY) > 1) {
          const delta = Math.sign(endY - y) * 14;
          if (line.dataset.edgeTarget === 'push' || line.dataset.edgeTarget === 'main') endY -= delta;
          else y += delta;
        }
        const mid = (x + endX) / 2;
        d = 'M' + x + ' ' + y + ' C' + mid + ' ' + y + ' ' + mid + ' ' + endY + ' ' + endX + ' ' + endY;
      }
    }
    line.setAttribute('d', d);
  }
}
const resize = new ResizeObserver(drawEdges);

function setExample(key) {
  const example = examples[key];
  activeExample = key;
  tabs.forEach(tab => {
    const selected = tab.dataset.example === key;
    tab.setAttribute('aria-selected',String(selected));
    tab.tabIndex = selected ? 0 : -1;
  });
  document.querySelector('#recipe-panel').setAttribute('aria-labelledby','example-' + key);
  document.querySelector('#recipe-kind').textContent = example.kind;
  document.querySelector('#workflow-title').textContent = example.title;
  document.querySelector('#recipe-state').textContent = example.status;
  document.querySelectorAll('[data-editor]').forEach(link => { link.hidden = link.dataset.editor !== key; });
  const guide = document.querySelector('#step-guide');
  guide.href = example.guide;
  guide.textContent = key === 'release' ? 'Pipeline guide ↗' : 'n8n guide ↗';
  resize.disconnect();
  graph.dataset.layout = key;
  // Every string below belongs to the two static examples above.
  const lines = example.nodes.flatMap(node => node.waits.map(from =>
    `<path data-from="${from}" data-edge-target="${node.id}"/>`
  ));
  const cards = example.nodes.map(node =>
    `<button class="recipe-node" type="button" data-step="${node.id}" aria-pressed="false">
      <svg class="icon" aria-hidden="true"><use href="#i-${node.icon}"/></svg>
      <strong>${node.name}</strong><span class="sample-state">${node.state}</span>
      <span class="list-requires">${requirements(node)}</span>
    </button>`
  );
  const arrow = id => `<marker id="${id}" markerUnits="userSpaceOnUse" markerWidth="11" markerHeight="14" refX="9" refY="7" orient="auto">
    <path d="M2 1L9 7L2 13"/></marker>`;
  graph.innerHTML = `<svg class="recipe-edges" aria-hidden="true">
    <defs>${arrow('recipe-arrow')}${arrow('recipe-selected-arrow')}</defs>${lines.join('')}</svg>${cards.join('')}`;
  graph.querySelectorAll('[data-step]').forEach(button => {
    button.addEventListener('click',() => selectStep(button.dataset.step));
    resize.observe(button);
  });
  resize.observe(graph);
  selectStep(example.selected);
  drawEdges();
}
switchView.addEventListener('click', () => {
  listMode = !listMode;
  graph.classList.toggle('is-list', listMode);
  switchView.querySelector('span').textContent = listMode ? 'Graph' : 'Step list';
  switchView.querySelector('use').setAttribute('href', listMode ? '#i-branch' : '#i-list');
  drawEdges();
});
document.querySelector('.hero-actions .primary').addEventListener('click', () => {
  if (activeExample !== 'release') setExample('release');
  selectStep('review');
  document.querySelector('#workflow').focus({ preventScroll: true });
});

tabs.forEach((tab,index) => {
  tab.addEventListener('click',() => setExample(tab.dataset.example));
  tab.addEventListener('keydown',event => {
    let target;
    if (event.key === 'ArrowRight') target = (index+1)%tabs.length;
    else if (event.key === 'ArrowLeft') target = (index+tabs.length-1)%tabs.length;
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = tabs.length-1;
    else return;
    event.preventDefault(); setExample(tabs[target].dataset.example); tabs[target].focus();
  });
});
setExample('release');
const copyButton = document.querySelector('#copy-command');
copyButton.addEventListener('click',async () => {
  const code = document.querySelector('#setup-command'); const status = document.querySelector('#copy-status');
  copyButton.disabled = true;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(code.textContent);
    copyButton.querySelector('span').textContent = 'Copied'; status.textContent = 'Commands copied. Paste them into your terminal when ready.';
  } catch {
    const range = document.createRange(); range.selectNodeContents(code);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    code.parentElement.focus(); status.textContent = 'Clipboard unavailable. Commands selected—use your browser’s Copy action.';
  } finally { copyButton.disabled = false; }
});
