// Shadow Architect dashboard
//
// Plain JavaScript, no build step. Server text is only ever put on the page with
// textContent (never HTML strings), so a malicious PR title or memory cannot inject
// markup. With ?preview=1, or when the server cannot be reached, it shows the
// bundled sample data and says so.

(function () {
  'use strict';

  var SEVERITY = {
    critical: { label: 'Critical', cls: 'crit' },
    warning: { label: 'Warning', cls: 'warn' },
    info: { label: 'Note', cls: 'info' },
    clear: { label: 'Nothing matched', cls: 'clear' },
  };
  var TYPE_LABEL = { incident: 'Incident', hotfix: 'Hotfix', arch_decision: 'Architecture decision', wont_fix: "Won't fix" };

  // ---------------------------------------------------------------- helpers

  // el('div', { class: 'x', text: 'hi', data: { k: 'v' }, onclick: fn }, child, 'text', ...)
  function el(tag, attrs) {
    var node = document.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (key) {
      var v = a[key];
      if (v === undefined || v === null || v === false) return;
      if (key === 'text') node.textContent = v;
      else if (key === 'class') node.className = v;
      else if (key === 'data') Object.keys(v).forEach(function (d) { node.dataset[d] = v[d]; });
      else if (key.slice(0, 2) === 'on' && typeof v === 'function') node.addEventListener(key.slice(2), v);
      else node.setAttribute(key, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }

  function append(node, child) {
    if (child === undefined || child === null || child === false) return;
    if (Array.isArray(child)) child.forEach(function (c) { append(node, c); });
    else node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }

  function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many || one + 's');
  }

  function formatDate(value) {
    if (!value) return '';
    var d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T00:00:00Z' : value);
    if (isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(d);
  }

  function typeLabel(type) {
    if (TYPE_LABEL[type]) return TYPE_LABEL[type];
    var t = String(type || '').replace(/_/g, ' ').trim();
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Memory';
  }

  function severityMark(severity) {
    var s = SEVERITY[severity] || SEVERITY.info;
    return el('span', { class: 'mark mark-' + s.cls, role: 'img', 'aria-label': s.label });
  }

  function severityWord(severity) {
    return (SEVERITY[severity] || SEVERITY.info).label;
  }

  // ------------------------------------------------------------------- data

  var state = { mode: 'loading', notice: '', status: null, reviews: [], memories: [], candidates: [] };
  // The admin token lives only in this variable: never in storage, the URL or the page source.
  var adminToken = '';

  function getJSON(url) {
    return fetch(url, { headers: { Accept: 'application/json' } }).then(function (res) {
      if (!res.ok) throw new Error(url + ' returned ' + res.status);
      return res.json();
    });
  }

  // The candidates list is an extra: if it cannot be read the rest of the dashboard still works.
  function optionalList(url) {
    return getJSON(url).then(function (v) { return Array.isArray(v) ? v : []; }, function () { return []; });
  }

  function loadSample(notice) {
    return Promise.all([getJSON('sample/status.json'), getJSON('sample/reviews.json'), getJSON('sample/memories.json'), optionalList('sample/candidates.json')]).then(function (r) {
      state = { mode: 'preview', notice: notice, status: r[0], reviews: r[1], memories: r[2], candidates: r[3] };
    });
  }

  function load() {
    var preview = new URLSearchParams(window.location.search).get('preview') === '1';
    if (preview) return loadSample('Preview: showing bundled sample data. No server is connected.');
    return Promise.all([getJSON('api/status'), getJSON('api/reviews'), getJSON('api/memories'), optionalList('api/candidates')])
      .then(function (r) {
        state = { mode: 'live', notice: '', status: r[0], reviews: r[1], memories: r[2], candidates: r[3] };
      })
      .catch(function () {
        return loadSample('Could not reach the server, so this is bundled sample data.');
      });
  }

  // ------------------------------------------------------------ strip + nav

  function renderStrip() {
    var strip = document.getElementById('strip');
    strip.textContent = '';
    var s = state.status;
    var parts = [];

    if (state.mode === 'preview') parts.push(el('strong', { text: state.notice }));
    if (s) {
      if (s.memories && s.memories.sampleData) {
        parts.push(el('span', { text: 'Sample data: ' + plural(s.memories.count, 'fictional memory', 'fictional memories') }));
      } else if (s.memories) {
        parts.push(el('span', { text: plural(s.memories.count, 'memory', 'memories') + ' from ' + s.memories.source }));
      }
      if (s.hindsight) {
        var h = s.hindsight;
        var text =
          h.mode === 'local-only' ? 'Hindsight not connected: local matching only'
          : h.mode === 'connected' ? 'Hindsight connected'
          : h.mode === 'error' ? 'Hindsight error' + (h.lastError ? ' (' + h.lastError + ')' : '')
          : 'Hindsight configured';
        parts.push(el('span', { text: text }));
      }
      if (s.groq) {
        parts.push(el('span', { text: s.groq.configured ? 'Summaries by ' + s.groq.model : 'Groq not set: comments list matches without a summary' }));
      }
    }
    parts.push(el('a', { href: '#/status', text: 'What is connected' }));
    append(strip, parts);

    var repo = s && s.github && s.github.repo;
    document.getElementById('tagline').textContent = repo
      ? 'Watching ' + repo + '. Warns on pull requests that touch code with a painful history.'
      : 'Warns on pull requests that touch code with a painful history.';
    document.getElementById('count-reviews').textContent = String(state.reviews.length);
    document.getElementById('count-memory').textContent = String(state.memories.length);
    var pending = pendingCandidates().length;
    document.getElementById('count-candidates').textContent = pending ? String(pending) : '';
  }

  function pendingCandidates() {
    return state.candidates.filter(function (c) { return c.status === 'pending'; });
  }

  function markNav(route) {
    document.querySelectorAll('nav a[data-route]').forEach(function (a) {
      if (a.dataset.route === route) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  // ---------------------------------------------------------------- routing

  function parseHash() {
    var parts = (window.location.hash || '#/reviews').replace(/^#\/?/, '').split('/');
    return { route: parts[0] || 'reviews', arg: parts[1] ? decodeURIComponent(parts.slice(1).join('/')) : '' };
  }

  function render() {
    var view = document.getElementById('view');
    var h = parseHash();
    view.textContent = '';
    markNav(h.route === 'memory' || h.route === 'status' || h.route === 'candidates' ? h.route : 'reviews');
    if (h.route === 'candidates') view.appendChild(renderCandidates());
    else if (h.route === 'memory') view.appendChild(renderMemoryBank(h.arg === 'map' ? 'map' : 'list'));
    else if (h.route === 'status') view.appendChild(renderStatus());
    else view.appendChild(renderReviews(h.arg));
    layoutNotes();
  }

  // ---------------------------------------------------------------- reviews

  function renderReviews(selectedId) {
    var root = el('div');
    if (state.reviews.length === 0) {
      root.appendChild(
        el('div', { class: 'empty' },
          el('h1', { text: 'No reviews yet' }),
          el('p', { text: 'Open or update a pull request in the watched repository and it will show up here.' }),
          el('p', { text: 'To see how reviews look first, run npm run demo and reload, or add ?preview=1 to the address.' })
        )
      );
      return root;
    }
    var review = state.reviews.filter(function (r) { return r.id === selectedId; })[0] || state.reviews[0];
    root.appendChild(renderReview(review));

    var others = state.reviews.filter(function (r) { return r !== review; });
    if (others.length) {
      root.appendChild(
        el('section', { class: 'others', 'aria-label': 'Other reviews' },
          el('h2', { text: 'Other reviews' }),
          el('ul', null, others.map(function (r) { return renderOtherReview(r); }))
        )
      );
    }
    return root;
  }

  function reviewSummary(r) {
    if (r.status === 'error') return 'Failed: ' + (r.error || 'unknown error');
    if (r.status === 'skipped') return 'Skipped: ' + (r.note || 'nothing to review');
    if (r.severity === 'clear') return 'Nothing matched';
    return plural(r.memories.length, 'memory', 'memories') + ' and ' + plural(r.directives.length, 'rule') + ' matched';
  }

  function renderOtherReview(r) {
    var link = el('a', { href: '#/reviews/' + encodeURIComponent(r.id) },
      el('span', { class: 'o-title' }, severityMark(r.status === 'error' ? 'critical' : r.severity), ' ', '#' + r.prNumber + ' ' + r.prTitle),
      el('span', { class: 'o-sub', text: (r.status === 'ok' && r.severity !== 'clear' ? severityWord(r.severity) + '. ' : '') + reviewSummary(r) + (r.sample ? ' (sample review)' : '') })
    );
    return el('li', null, link);
  }

  function verdict(r) {
    var sev = r.status === 'error' ? 'critical' : r.severity;
    var s = SEVERITY[sev] || SEVERITY.info;
    var head;
    var body;
    if (r.status === 'error') {
      head = 'Review failed';
      body = (r.error || 'Something went wrong.') + (r.annotations && r.annotations.length ? ' The analysis below finished before the failure.' : '');
    } else if (r.status === 'skipped') {
      head = 'Skipped';
      body = r.note || 'There was nothing to review.';
      s = SEVERITY.clear;
    } else if (r.severity === 'clear') {
      head = 'Nothing matched';
      body = 'Checked against ' + plural(r.memoriesChecked || 0, 'memory', 'memories') + '. That means nothing known, not that the change is risk-free.';
    } else {
      head = s.label;
      var found = [];
      if (r.memories.length) found.push(plural(r.memories.length, 'past incident or decision', 'past incidents or decisions'));
      if (r.directives.length) found.push(plural(r.directives.length, 'standing rule'));
      body = found.join(' and ') + ' match these changes. Read the margin notes before merging.';
    }
    return el('div', { class: 'verdict verdict-' + s.cls, role: 'group', 'aria-label': 'Verdict' }, el('strong', { text: head }), el('span', { text: body }));
  }

  function renderReview(r) {
    var repoOk = /^[\w.-]+\/[\w.-]+$/.test(r.repo || '');
    var prLabel = 'pull request #' + r.prNumber;
    var crumb = el('div', { class: 'crumb' });
    append(crumb, [r.repo + ', ', r.source === 'github' && repoOk
      ? el('a', { href: 'https://github.com/' + r.repo + '/pull/' + r.prNumber, rel: 'noopener noreferrer', target: '_blank', text: prLabel })
      : prLabel, r.sample ? ', sample review' : '']);

    var tags = [];
    tags.push(el('span', { class: 'tag', text: 'Reviewed ' + formatDate(r.timestamp) }));
    tags.push(el('span', { class: 'tag', text: plural(r.filesScanned || (r.files || []).length, 'file') + ' changed' }));
    var sumTag = summaryTag(r.summary);
    if (sumTag) tags.push(sumTag);
    tags.push(el('span', { class: 'tag', text: plural(r.memories.length, 'memory', 'memories') + ', ' + plural(r.directives.length, 'rule') }));
    if (r.commentPosted === true) tags.push(el('span', { class: 'tag', text: 'Comment posted to GitHub' }));
    if (r.commentPosted === null) tags.push(el('span', { class: 'tag', text: 'Sample: nothing was posted' }));
    if (r.processingTime) tags.push(el('span', { class: 'tag', text: 'Took ' + r.processingTime }));

    var root = el('article', { class: 'review', 'aria-label': 'Review of ' + prLabel },
      crumb,
      el('h1', { text: r.prTitle }),
      el('div', { class: 'meta' }, el('span', { text: r.prAuthor }), tags),
      verdict(r)
    );
    if (r.note && r.status === 'ok') root.appendChild(el('p', { class: 'notice', text: r.note }));

    var refl = renderReflection(r.reflection);
    if (refl) root.appendChild(refl);

    var files = r.files || [];
    var annotated = files.filter(function (f) { return (r.annotations || []).some(function (a) { return a.file === f.filename; }); });
    var plain = files.filter(function (f) { return annotated.indexOf(f) === -1; });

    annotated.forEach(function (f) { root.appendChild(renderFileBlock(r, f)); });

    if (plain.length) {
      root.appendChild(
        el('details', { class: 'plain' },
          el('summary', { text: plural(plain.length, 'other changed file') + ' with nothing matched' }),
          el('ul', null, plain.map(function (f) {
            return el('li', null, el('code', { text: f.filename }), el('span', { class: 'dim', text: '  +' + f.additions + ' -' + f.deletions + (f.patchState === 'missing' ? ', no text diff' : '') }));
          }))
        )
      );
    }
    return root;
  }

  function lineKey(line) {
    return line.type === 'del' ? 'old:' + line.oldNo : 'new:' + line.newNo;
  }

  var SUMMARY_WHY = {
    'cooling-down': 'summary service cooling down',
    'daily-cap': 'daily summary limit reached',
    disabled: 'summaries off',
    empty: 'model returned nothing usable',
    'unsafe-claim': 'model summary rejected',
  };

  // Says whether the model wrote a summary, so a missing one is never a mystery.
  function summaryTag(x) {
    if (!x) return null;
    if (x.status === 'ok') return el('span', { class: 'tag', text: 'Summary by ' + x.model });
    if (x.status === 'failed') return el('span', { class: 'tag', text: 'No summary: ' + (SUMMARY_WHY[x.reason] || x.reason) });
    if (x.reason === 'not-configured') return el('span', { class: 'tag', text: 'No summary: Groq not set' });
    return null;
  }

  var REFLECT_SKIP = {
    'not-configured': 'Hindsight is not connected, so no reflection was requested.',
    disabled: 'Hindsight reflection is turned off.',
    'no-signal': 'No strong match, so no reflect call was made and no credit was spent.',
    'already-reflected': 'This commit was already reflected on.',
    'daily-cap': 'The daily reflect limit was reached.',
  };

  // Hindsight's generated reflection. Always labelled, always text, never changes the verdict.
  function renderReflection(x) {
    if (!x) return null;
    if (x.status === 'ok') {
      var box = el('section', { class: 'reflection', 'aria-label': 'Hindsight reflection' },
        el('h2', { text: 'Hindsight reflection' }),
        el('p', { class: 'dim', text: 'Generated from team memory. The matches below come from Shadow Architect itself; this does not change the verdict.' }),
        el('p', { class: 'r-text', text: String(x.text || '').replace(/\*\*|__|`/g, '') })
      );
      if (x.basedOn && x.basedOn.length) {
        box.appendChild(el('p', { class: 'dim', text: 'Based on: ' + x.basedOn.join('; ') }));
      }
      return box;
    }
    var msg = x.status === 'failed'
      ? 'Hindsight reflection failed (' + x.reason + '). The matches below are unaffected.'
      : REFLECT_SKIP[x.reason] || 'Hindsight reflection was skipped.';
    return el('p', { class: 'dim reflection-note', text: msg });
  }

  function renderFileBlock(review, file) {
    var notes = (review.annotations || []).filter(function (a) { return a.file === file.filename; });
    var anchored = {};
    notes.forEach(function (a) { if (a.line !== null) anchored[(a.side || 'new') + ':' + a.line] = true; });

    var title = el('code', { text: file.filename });
    var head = el('h3', null, title);
    if (file.previousFilename) head.appendChild(el('span', { class: 'dim', text: '  renamed from ' + file.previousFilename }));
    var diff = el('div', { class: 'diff' }, head);

    var order = {}; // line key -> position in the diff, to sort the notes
    var position = 0;
    if (file.patchState === 'missing') {
      diff.appendChild(el('p', { class: 'nodiff', text: file.patchNote || 'No diff is available for this file.' }));
    } else if (!file.hunks || file.hunks.length === 0) {
      diff.appendChild(el('p', { class: 'nodiff', text: file.patchNote || 'No diff is stored for this file.' }));
    } else {
      file.hunks.forEach(function (hunk) {
        if (hunk.header) diff.appendChild(el('div', { class: 'hunk', text: 'in ' + hunk.header }));
        hunk.lines.forEach(function (line) {
          var key = lineKey(line);
          var hit = anchored[key];
          if (hit && order[key] === undefined) order[key] = position;
          position++;
          var no = line.type === 'del' ? line.oldNo : line.newNo;
          diff.appendChild(
            el('div', { class: 'ln ' + line.type + (hit ? ' hit' : ''), data: { key: key } },
              el('i', { text: String(no) }),
              el('span', { text: (line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ') + line.text })
            )
          );
        });
        if (hunk.trimmed) diff.appendChild(el('div', { class: 'hunk', text: 'Lines further from the match are not shown.' }));
      });
      if (file.patchNote) diff.appendChild(el('p', { class: 'nodiff', text: file.patchNote }));
    }

    var sorted = notes.slice().sort(function (a, b) {
      var pa = a.line === null ? -1 : order[(a.side || 'new') + ':' + a.line] === undefined ? 1e6 : order[(a.side || 'new') + ':' + a.line];
      var pb = b.line === null ? -1 : order[(b.side || 'new') + ':' + b.line] === undefined ? 1e6 : order[(b.side || 'new') + ':' + b.line];
      return pa - pb;
    });
    var column = el('div', { class: 'notes' }, sorted.map(function (a) { return renderNote(review, a); }));
    return el('section', { class: 'fileblock', 'aria-label': 'Notes for ' + file.filename }, diff, column);
  }

  function renderNote(review, a) {
    var anchor = a.line !== null ? (a.side || 'new') + ':' + a.line : '';
    var where = a.line !== null ? 'line ' + a.line + (a.side === 'old' ? ' (removed)' : '') : 'whole file';
    var note = el('aside', { class: 'note note-' + (SEVERITY[a.severity] || SEVERITY.info).cls, data: { anchor: anchor, kind: a.kind } });
    var reasons = el('ul', { class: 'why' }, (a.reasons || []).map(function (t) { return el('li', { text: t }); }));

    if (a.kind === 'directive') {
      var d = (review.directives || []).filter(function (x) { return x.id === a.refId; })[0];
      note.appendChild(el('div', { class: 'when' }, severityMark(a.severity), ' Standing rule, ' + where));
      note.appendChild(el('h4', { text: d ? d.text : a.refId }));
      note.appendChild(reasons);
      return note;
    }

    var m = (review.memories || []).filter(function (x) { return x.id === a.refId; })[0];
    if (!m) {
      note.appendChild(el('h4', { text: a.refId }));
      note.appendChild(reasons);
      return note;
    }
    var when = [typeLabel(m.type), formatDate(m.date), m.sample ? 'sample data' : ''].filter(Boolean).join(', ');
    note.appendChild(el('div', { class: 'when' }, severityMark(m.effectiveSeverity), ' ' + when + ', ' + where));
    note.appendChild(el('h4', { text: m.title }));
    if (m.description) note.appendChild(el('p', { text: m.description }));
    if (m.confidence !== 'high') {
      note.appendChild(el('p', { class: 'dim', text: m.confidence === 'low' ? 'Possible match only: low confidence.' : 'Related match: medium confidence.' }));
    }
    note.appendChild(reasons);
    if (m.resolution) note.appendChild(el('div', { class: 'safe' }, el('b', { text: 'Resolution: ' }), m.resolution));
    if (m.saferPath) note.appendChild(el('div', { class: 'safe' }, el('b', { text: 'Safer path: ' }), m.saferPath));
    return note;
  }

  // Puts each note level with its line. On narrow screens the CSS stacks them
  // under the diff instead, so there is nothing to measure.
  function layoutNotes() {
    var wide = window.matchMedia ? window.matchMedia('(min-width: 1001px)').matches : false;
    document.querySelectorAll('.fileblock').forEach(function (block) {
      var diff = block.querySelector('.diff');
      var column = block.querySelector('.notes');
      var notes = column.querySelectorAll('.note');
      if (!wide) {
        column.style.minHeight = '';
        notes.forEach(function (n) { n.style.top = ''; });
        return;
      }
      var lines = {};
      diff.querySelectorAll('.ln').forEach(function (ln) { lines[ln.dataset.key] = ln; });
      var cursor = 0;
      notes.forEach(function (n) {
        var target = n.dataset.anchor && lines[n.dataset.anchor];
        var desired = target ? target.offsetTop + target.offsetHeight / 2 - 22 : cursor;
        var top = Math.max(desired, cursor);
        n.style.top = top + 'px';
        n.classList.toggle('moved', Boolean(target) && top - desired > 30); // pushed down by a note above
        cursor = top + n.offsetHeight + 12;
      });
      column.style.minHeight = cursor + 'px';
    });
  }

  // ------------------------------------------------------------ memory bank

  function matches(memory, q) {
    if (!q) return true;
    var hay = [memory.title, memory.description, memory.resolution, (memory.files || []).join(' ')].join(' ').toLowerCase();
    return hay.indexOf(q) !== -1;
  }

  function renderMemoryBank(viewMode) {
    var root = el('div', { class: 'bank' });
    var sample = state.status && state.status.memories && state.status.memories.sampleData;
    root.appendChild(el('h1', { text: 'Memory bank' }));
    root.appendChild(
      el('p', { class: 'lede', text: sample
        ? 'These ' + state.memories.length + ' memories are fictional sample data. They show what a team would record: incidents, hotfixes and decisions tied to files.'
        : 'Incidents, hotfixes and decisions the matcher checks every pull request against.' })
    );

    if (state.memories.length === 0) {
      root.appendChild(el('p', { class: 'notice', text: 'No memories are loaded, so pull requests are not checked against any history. Run npm run seed for the sample set, or set DEMO_MODE=1.' }));
      return root;
    }

    var list = el('ul', { class: 'memories' });
    var tree = el('div', { class: 'tree' });
    var count = el('p', { class: 'dim', role: 'status' });
    var asMap = viewMode === 'map';
    var input = el('input', { type: 'search', id: 'filter', placeholder: 'Filter by title, file or text', 'aria-label': 'Filter memories' });

    function draw() {
      var q = input.value.trim().toLowerCase();
      var shown = state.memories
        .filter(function (m) { return matches(m, q); })
        .sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
      list.textContent = '';
      tree.textContent = '';
      if (asMap) tree.appendChild(renderFolderMap(shown));
      else shown.forEach(function (m) { list.appendChild(renderMemory(m)); });
      count.textContent = 'Showing ' + shown.length + ' of ' + state.memories.length;
      if (shown.length === 0) (asMap ? tree : list).appendChild(el(asMap ? 'p' : 'li', { class: 'dim', text: 'No memory matches that filter.' }));
    }
    input.addEventListener('input', draw);
    root.appendChild(el('div', { class: 'seg', role: 'group', 'aria-label': 'View' },
      el('a', { href: '#/memory', text: 'List', 'aria-current': asMap ? null : 'true' }),
      el('a', { href: '#/memory/map', text: 'Folder map', 'aria-current': asMap ? 'true' : null })
    ));
    root.appendChild(el('div', { class: 'filter' }, el('label', { for: 'filter', text: 'Filter' }), input, count));
    root.appendChild(asMap ? tree : list);
    draw();
    return root;
  }

  // Folder map: the repository's directories, each with the memories that touch something inside it.
  // A memory that names several files appears under each. Memories that name only functions are
  // listed separately, because there is no honest place for them in the tree.
  function buildTree(memories) {
    // Null-prototype maps: a path segment such as __proto__ or constructor is just a name.
    function newNode(name) { return { name: name, dirs: Object.create(null), files: Object.create(null), memories: [] }; }
    var root = newNode('');
    var loose = [];
    function note(node, m) { if (node.memories.indexOf(m) === -1) node.memories.push(m); }
    memories.forEach(function (m) {
      var paths = (m.files || []).filter(function (f) { return typeof f === 'string' && f; });
      if (!paths.length) { loose.push(m); return; }
      paths.forEach(function (p) {
        var parts = p.replace(/^\.?\//, '').split('/').filter(Boolean);
        var node = root;
        note(node, m);
        parts.forEach(function (part, i) {
          var last = i === parts.length - 1;
          var bucket = last ? node.files : node.dirs;
          if (!(part in bucket)) bucket[part] = newNode(part);
          node = bucket[part];
          note(node, m);
        });
      });
    });
    return { root: root, loose: loose };
  }

  var SEV_ORDER = ['critical', 'warning', 'info'];
  function worstSeverity(memories) {
    var best = 'info';
    memories.forEach(function (m) { if (SEV_ORDER.indexOf(m.severity) !== -1 && SEV_ORDER.indexOf(m.severity) < SEV_ORDER.indexOf(best)) best = m.severity; });
    return best;
  }

  function renderTreeNode(node, isFile, depth) {
    var summary = el('summary', null,
      severityMark(worstSeverity(node.memories)),
      el('span', { class: isFile ? 'fname' : 'dname', text: node.name + (isFile ? '' : '/') }),
      el('span', { class: 'm-meta', text: plural(node.memories.length, 'memory', 'memories') })
    );
    var body = el('div', { class: 'tree-body' });
    if (isFile) {
      body.appendChild(el('ul', { class: 'memories' }, node.memories.map(renderMemory)));
    } else {
      Object.keys(node.dirs).sort().forEach(function (k) { body.appendChild(renderTreeNode(node.dirs[k], false, depth + 1)); });
      Object.keys(node.files).sort().forEach(function (k) { body.appendChild(renderTreeNode(node.files[k], true, depth + 1)); });
    }
    return el('details', { class: 'tnode', open: depth < 2 && !isFile ? true : null }, summary, body);
  }

  function renderFolderMap(memories) {
    var wrap = el('div', { class: 'foldermap' });
    if (!memories.length) return wrap;
    var t = buildTree(memories);
    wrap.appendChild(el('p', { class: 'dim', text: 'Folders and files named by the memories. A memory that names several files shows under each of them.' }));
    Object.keys(t.root.dirs).sort().forEach(function (k) { wrap.appendChild(renderTreeNode(t.root.dirs[k], false, 0)); });
    Object.keys(t.root.files).sort().forEach(function (k) { wrap.appendChild(renderTreeNode(t.root.files[k], true, 0)); });
    if (t.loose.length) {
      wrap.appendChild(el('h2', { text: 'Not tied to a file' }));
      wrap.appendChild(el('ul', { class: 'memories' }, t.loose.map(renderMemory)));
    }
    return wrap;
  }

  function renderMemory(m) {
    var summary = el('summary', null,
      severityMark(m.severity),
      el('span', { class: 'm-title', text: m.title }),
      el('span', { class: 'm-meta', text: [severityWord(m.severity), typeLabel(m.type), formatDate(m.date)].filter(Boolean).join(', ') + (m.sample ? ', sample data' : '') })
    );
    var body = el('div', { class: 'm-body' });
    if (m.description) body.appendChild(el('p', { text: m.description }));
    if (m.resolution) body.appendChild(el('p', null, el('b', { text: 'Resolution: ' }), m.resolution));
    if (m.saferPath) body.appendChild(el('p', null, el('b', { text: 'Safer path: ' }), m.saferPath));
    if (m.files && m.files.length) body.appendChild(el('p', { class: 'files' }, m.files.map(function (f) { return el('code', { text: f }); })));
    return el('li', null, el('details', null, summary, body));
  }

  // ------------------------------------------------------------- candidates

  var SIGNAL_LABEL = { incident: 'Incident fix', revert: 'Revert', hotfix: 'Hotfix' };
  var ERROR_TEXT = {
    401: 'That admin token was not accepted.',
    429: 'Too many wrong tokens. Wait a few minutes and try again.',
    503: 'This server has no ADMIN_TOKEN set, so approving and rejecting are turned off.',
    404: 'This candidate no longer exists. The list has been refreshed.',
    409: 'Someone already decided this candidate. The list has been refreshed.',
  };

  function lines(text) {
    return String(text || '').split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
  }

  function postJSON(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + adminToken },
      body: JSON.stringify(body),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (json) {
        if (!res.ok) { var e = new Error(json.error || 'Request failed'); e.status = res.status; e.errors = json.errors || []; throw e; }
        return json;
      });
    });
  }

  function refreshAfterDecision() {
    return Promise.all([getJSON('api/status'), getJSON('api/memories'), optionalList('api/candidates')]).then(function (r) {
      state.status = r[0]; state.memories = r[1]; state.candidates = r[2];
      renderStrip();
      render();
    });
  }

  function field(label, control, hint) {
    return el('label', { class: 'f' }, el('span', { class: 'f-label', text: label }), control, hint ? el('span', { class: 'dim f-hint', text: hint }) : null);
  }

  function option(value, text, selected) {
    return el('option', { value: value, text: text, selected: selected ? true : null });
  }

  function renderCandidate(c, locked, tokenInput) {
    var d = c.draft || {};
    var sample = c.sample || state.mode === 'preview';
    var card = el('li', { class: 'cand' });
    var errBox = el('p', { class: 'err', role: 'alert' });

    card.appendChild(el('div', { class: 'cand-head' },
      severityMark(d.severity),
      el('span', { class: 'm-title', text: c.prTitle || d.title }),
      el('span', { class: 'm-meta', text: [SIGNAL_LABEL[c.signal] || 'Candidate', c.repo + ' #' + c.prNumber, c.mergedAt ? 'merged ' + formatDate(c.mergedAt) : '', c.sample ? 'sample data' : ''].filter(Boolean).join(', ') })
    ));
    if (c.reasons && c.reasons.length) card.appendChild(el('p', { class: 'dim', text: 'Why it is here: ' + c.reasons.join(' ') }));
    if (c.note) card.appendChild(el('p', { class: 'notice', text: c.note }));
    if (c.prUrl && /^https:\/\//.test(c.prUrl)) card.appendChild(el('p', null, el('a', { href: c.prUrl, rel: 'noopener noreferrer', target: '_blank', text: 'Open the pull request on GitHub' })));

    var title = el('input', { type: 'text', value: d.title || '', maxlength: '120' });
    var type = el('select', null, Object.keys(TYPE_LABEL).map(function (k) { return option(k, TYPE_LABEL[k], k === d.type); }));
    var severity = el('select', null, ['critical', 'warning', 'info'].map(function (k) { return option(k, SEVERITY[k].label, k === d.severity); }));
    var files = el('textarea', { rows: '3', spellcheck: 'false' }); files.value = (d.files || []).join('\n');
    var funcs = el('textarea', { rows: '2', spellcheck: 'false' }); funcs.value = (d.functions || []).join('\n');
    var description = el('textarea', { rows: '4' }); description.value = d.description || '';
    var resolution = el('textarea', { rows: '3', placeholder: 'What fixed it, in a sentence or two. Only you know this.' }); resolution.value = d.resolution || '';
    var safer = el('textarea', { rows: '2' }); safer.value = d.saferPath || '';
    var reason = el('input', { type: 'text', maxlength: '200', placeholder: 'Optional' });

    var approve = el('button', { type: 'button', class: 'btn primary', text: 'Approve and save as memory' });
    var reject = el('button', { type: 'button', class: 'btn', text: 'Reject' });
    var fields = [title, type, severity, files, funcs, description, resolution, safer, reason];

    function sync() {
      var off = locked || sample;
      fields.forEach(function (f) { f.disabled = !!(sample); });
      approve.disabled = off || !adminToken || !resolution.value.trim();
      reject.disabled = off || !adminToken;
    }
    [resolution].forEach(function (f) { f.addEventListener('input', sync); });
    if (tokenInput) tokenInput.addEventListener('input', sync);
    card.addEventListener('cand-sync', sync);

    function show(err) {
      var msg = ERROR_TEXT[err.status] || err.message || 'Something went wrong.';
      errBox.textContent = msg;
      if (err.errors && err.errors.length && err.status === 422) {
        errBox.appendChild(el('ul', null, err.errors.map(function (e) { return el('li', { text: String(e) }); })));
      }
      if (err.status === 404 || err.status === 409) refreshAfterDecision().catch(function () {});
    }
    function busy(on) { approve.disabled = on || approve.disabled; reject.disabled = on || reject.disabled; if (!on) sync(); }

    approve.addEventListener('click', function () {
      errBox.textContent = '';
      busy(true);
      postJSON('api/candidates/' + encodeURIComponent(c.id) + '/approve', {
        edits: { title: title.value, type: type.value, severity: severity.value, files: lines(files.value), functions: lines(funcs.value), description: description.value, resolution: resolution.value, saferPath: safer.value },
      }).then(function () { return refreshAfterDecision(); }, function (err) { show(err); busy(false); });
    });
    reject.addEventListener('click', function () {
      errBox.textContent = '';
      busy(true);
      postJSON('api/candidates/' + encodeURIComponent(c.id) + '/reject', { reason: reason.value }).then(function () { return refreshAfterDecision(); }, function (err) { show(err); busy(false); });
    });

    var form = el('div', { class: 'cand-form' },
      field('Title', title),
      el('div', { class: 'f-row' }, field('Type', type), field('Severity', severity)),
      field('Files this affects', files, 'One path per line. Lockfiles and images were already left out.'),
      field('Functions this affects', funcs, 'Optional. One name per line.'),
      field('What happened', description),
      field('Resolution (required)', resolution),
      field('Safer path', safer, 'Optional. What to do instead.'),
      field('Reason for rejecting', reason),
      el('div', { class: 'actions' }, approve, reject),
      errBox
    );
    card.appendChild(form);
    sync();
    return card;
  }

  function renderCandidates() {
    var root = el('div', { class: 'cands' });
    var preview = state.mode === 'preview';
    var pending = pendingCandidates();
    var decided = state.candidates.filter(function (c) { return c.status !== 'pending'; });

    root.appendChild(el('h1', { text: 'Candidates' }));
    root.appendChild(el('p', { class: 'lede', text: 'Merged pull requests that look like a revert, a hotfix or an incident fix. Nothing becomes a memory until you check it, write the resolution and approve it.' }));

    if (preview) {
      root.appendChild(el('p', { class: 'notice', text: 'Sample data: these two candidates are fictional and approving is turned off in preview.' }));
    }

    var tokenInput = el('input', { type: 'password', id: 'admin-token', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'admin-hint' });
    tokenInput.value = adminToken;
    if (!preview) {
      var enabled = state.status && state.status.admin && state.status.admin.tokenConfigured;
      root.appendChild(el('div', { class: 'tokenbox' },
        el('label', { for: 'admin-token', text: 'Admin token' }),
        tokenInput,
        el('p', { id: 'admin-hint', class: 'dim', text: enabled === false
          ? 'This server has no ADMIN_TOKEN set, so approving and rejecting are turned off. Set it in .env and restart.'
          : 'Needed to approve or reject. Kept in this tab only and never saved.' })
      ));
      tokenInput.addEventListener('input', function () {
        adminToken = tokenInput.value;
        root.querySelectorAll('.cand').forEach(function (c) { c.dispatchEvent(new Event('cand-sync')); });
      });
    }

    var locked = !preview && state.status && state.status.admin && state.status.admin.tokenConfigured === false;
    if (pending.length === 0) {
      root.appendChild(el('p', { class: 'dim', text: 'No candidates are waiting. When a revert, hotfix or incident-fix pull request is merged on a watched repository, it shows up here.' }));
    } else {
      var list = el('ul', { class: 'cand-list' });
      pending.forEach(function (c) { list.appendChild(renderCandidate(c, locked, preview ? null : tokenInput)); });
      root.appendChild(list);
    }

    if (decided.length) {
      root.appendChild(el('h2', { text: 'Decided' }));
      root.appendChild(el('ul', { class: 'decided' }, decided.map(function (c) {
        var d = c.draft || {};
        return el('li', null,
          el('strong', { text: c.status === 'approved' ? 'Approved' : 'Rejected' }),
          ' ' + (d.title || c.prTitle) + ' ',
          el('span', { class: 'dim', text: c.repo + ' #' + c.prNumber + (c.decision ? ', ' + c.decision : '') + (c.sample ? ', sample data' : '') })
        );
      })));
    }
    return root;
  }

  // ----------------------------------------------------------------- status

  function statusRow(name, stateText, help) {
    return el('div', { class: 'row' }, el('dt', { text: name }), el('dd', null, el('strong', { text: stateText }), help ? el('span', { class: 'dim', text: ' ' + help }) : null));
  }

  function renderStatus() {
    var s = state.status || {};
    var root = el('div', { class: 'statuspage' });
    root.appendChild(el('h1', { text: 'What is connected' }));
    root.appendChild(
      el('p', { class: 'lede', text: state.mode === 'preview'
        ? 'This is bundled sample data, so the values below describe a plain local install, not a running server.'
        : 'What this server is using right now. Secrets are never shown here.' })
    );

    var rows = [];
    var h = s.hindsight || {};
    rows.push(statusRow('Hindsight memory',
      h.mode === 'local-only' ? 'Not connected' : h.mode === 'connected' ? 'Connected' : h.mode === 'error' ? 'Error' + (h.lastError ? ' (' + h.lastError + ')' : '') : 'Configured',
      h.mode === 'local-only' ? 'Memories stay on this machine and no network calls are made. Set HINDSIGHT_API_KEY and HINDSIGHT_BANK_ID to connect.' : ''));
    if (h.reflect) {
      rows.push(statusRow('Hindsight reflection',
        h.reflect.enabled ? 'On, ' + h.reflect.usedToday + ' of ' + h.reflect.dailyCap + ' used today' : 'Off',
        h.reflect.enabled ? 'Runs only when the local matcher finds a strong match, once per pull request commit. Each call is billed by Hindsight.' : (h.mode === 'local-only' ? 'Needs a Hindsight connection.' : 'Turned off or the daily limit is 0.')));
    }
    var mem = s.memories || {};
    rows.push(statusRow('Memories', plural(mem.count || 0, 'memory', 'memories') + ' from ' + (mem.source || 'nowhere'),
      mem.sampleData ? 'All of them are fictional sample data.' : (mem.count ? '' : 'Run npm run seed, or set DEMO_MODE=1.')));
    var g = s.groq || {};
    var gState = !g.configured ? 'Not set'
      : g.state === 'cooling_down' ? 'Cooling down (' + g.cooldownSeconds + ' s) after ' + g.lastError
      : g.state === 'error' ? 'Last call failed (' + g.lastError + ')'
      : 'Groq, model ' + g.model + (g.dailyCap ? ', ' + g.callsToday + ' of ' + g.dailyCap + ' requests used today' : '');
    rows.push(statusRow('Summaries', gState, !g.configured
      ? 'Set GROQ_API_KEY. Without it, pull request comments list the matches without a written summary.'
      : g.state === 'cooling_down' || g.state === 'error' ? 'Comments are still posted: the matches are listed without a written summary until it recovers.' : ''));
    var gh = s.github || {};
    rows.push(statusRow('GitHub webhook', gh.webhookConfigured ? 'Secret configured' : 'Not configured', gh.webhookConfigured ? '' : 'Set GITHUB_WEBHOOK_SECRET. Until then the server rejects every webhook.'));
    rows.push(statusRow('GitHub comments', gh.tokenConfigured ? 'Token configured' : 'No token', gh.tokenConfigured ? '' : 'Set GITHUB_TOKEN so reviews can be posted.'));
    var adm = s.admin || {};
    rows.push(statusRow('Admin token', adm.tokenConfigured ? 'Set' : 'Not set', adm.tokenConfigured ? 'Approving candidates and adding memories over the API are enabled.' : 'Set ADMIN_TOKEN (16 or more characters) to enable approving candidates and POST /api/memories.'));
    var cq = s.candidates || {};
    rows.push(statusRow('Candidates', (cq.pending || 0) + ' waiting, ' + (cq.approved || 0) + ' approved, ' + (cq.rejected || 0) + ' rejected', 'Merged reverts, hotfixes and incident fixes wait here for review.'));
    rows.push(statusRow('Repository', gh.repo ? gh.repo + ' only' : 'Any repository that signs with the secret', gh.repo ? '' : 'Set GITHUB_OWNER and GITHUB_REPO to restrict reviews to one repository.'));
    root.appendChild(el('dl', { class: 'status' }, rows));

    if (s.warnings && s.warnings.length) {
      root.appendChild(el('h2', { text: 'Needs attention' }));
      root.appendChild(el('ul', { class: 'warnings' }, s.warnings.map(function (w) { return el('li', { text: w }); })));
    }
    return root;
  }

  // ------------------------------------------------------------------- init

  function init() {
    window.addEventListener('hashchange', function () { render(); document.getElementById('view').focus(); });
    window.addEventListener('resize', layoutNotes);
    var ready = load().then(function () {
      renderStrip();
      render();
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(layoutNotes);
    });
    window.ShadowArchitect = { ready: ready, state: function () { return state; } };
    return ready;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
