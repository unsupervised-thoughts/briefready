/* BriefReady frontend — landing, auth, dashboard, and API-backed brief workspace */
(() => {
  'use strict';

  const API_BASE = location.port === '3001' ? '' : 'http://127.0.0.1:3001';
  const SESSION_KEY = 'briefready_session_v2';
  const REFS_KEY = 'briefready_brief_refs_v2';
  const LOCAL_KEY = 'briefready_brief_local_v2';

  const SLOT_LABELS = {
    deliverable_type: 'Deliverable',
    page_count_sitemap: 'Pages or sitemap',
    core_features: 'Core features',
    content_ownership: 'Content and assets',
    visual_style: 'Visual style',
    timeline: 'Timeline',
    budget_hosting: 'Budget and hosting',
    definition_of_done: 'Definition of done',
  };

  const BANDS = {
    NOT_READY_HIGH_SCOPE_RISK: {
      label: 'High scope risk', cls: 'MISSING', color: '#f26a2c',
      note: 'Too many details are missing. Send clarification questions before you quote.',
    },
    NEEDS_CLARIFICATION: {
      label: 'Needs clarification', cls: 'UNCLEAR', color: '#cfa35c',
      note: 'Some details are still open. Resolve unclear items before you confirm scope.',
    },
    NEEDS_CLARIFICATION_CRITICAL_GAPS: {
      label: 'Critical gaps', cls: 'UNCLEAR', color: '#cfa35c',
      note: 'The score is strong, but budget or definition of done still needs an answer.',
    },
    READY: {
      label: 'Ready to share', cls: 'CONFIRMED', color: '#a7b792',
      note: 'All critical slots are resolved and the readiness threshold is met.',
    },
  };

  const PII_RULES = [
    { label: 'an email address', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, token: '[REDACTED_EMAIL]' },
    { label: 'a phone number', re: /\+?\b(?!\d{4}-\d{2}-\d{2}\b)\d[\d\s-]{8,}\d/g, token: '[REDACTED_PHONE]' },
    { label: 'an API key or secret', re: /\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,}|ghp_[A-Za-z0-9]{10,}|xoxb-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{12,}|(?:api[_-]?key|secret|token)\s*[:=]\s*['"]?[A-Za-z0-9_-]{8,}['"]?)\b/gi, token: '[REDACTED_SECRET]' },
  ];

  const SAMPLE_REPLY = 'We need user login and Stripe checkout. There is no rush, launching August 20 is fine. Budget is $4,000.';

  let session = readJson(SESSION_KEY, null);
  let dashboardTasks = [];
  let currentBrief = null;
  let currentMeta = null;
  let activeTab = 'brief';
  let lastReplyText = '';
  let pendingItemEdits = new Map();
  let pendingQuestionEdits = new Map();
  let freshOpen = null;
  let pendingNext = '';
  let loginMode = 'signin';
  let modalRedacted = false;
  let toastTimer = null;
  let dashLoadSeq = 0;

  const $ = (id) => document.getElementById(id);

  function make(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  }

  function saveSession() {
    if (session) writeJson(SESSION_KEY, session);
    else { try { localStorage.removeItem(SESSION_KEY); } catch {} }
  }

  function refsKey() {
    return `${REFS_KEY}_${session?.user?.id || 'guest'}`;
  }

  function getRefs() {
    const refs = readJson(refsKey(), []);
    return Array.isArray(refs) ? refs : [];
  }

  function setRefs(refs) {
    writeJson(refsKey(), refs);
  }

  function upsertRef(ref) {
    const refs = getRefs();
    const idx = refs.findIndex((item) => item.briefId === ref.briefId);
    if (idx >= 0) refs[idx] = { ...refs[idx], ...ref, missing: false };
    else refs.unshift(ref);
    setRefs(refs.slice(0, 40));
  }

  function titleFromText(text) {
    const raw = String(text || '').replace(/\s+/g, ' ').trim();
    if (!raw) return 'Untitled brief';
    const clean = raw.replace(/(?:^(?:hey|hi|hello)(?:\s+there)?|^dear\s+[^,!.?]{1,40})[\s!,.-]+/i, '').trim() || raw;
    const first = clean.split(/[.!?](?:\s|$)/)[0] || clean;
    return first.length > 72 ? `${first.slice(0, 69).trim()}…` : first;
  }

  function initials(name) {
    return String(name || 'U').trim().split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase() || 'U';
  }

  function timeAgo(ts) {
    if (!ts) return 'just now';
    const diff = Date.now() - ts;
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return `${Math.floor(diff / 60000)} min ago`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} hr ago`;
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function toast(message, kind = '') {
    const el = $('toast');
    el.textContent = message;
    el.className = `toast show${kind === 'error' ? ' error' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 3600);
  }

  function showFormError(id, message) {
    const el = $(id);
    if (!el) return;
    el.textContent = message || '';
    el.hidden = !message;
  }

  async function api(path, { method = 'GET', body, token } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      const error = new Error('Cannot reach the BriefReady API. Make sure the backend is running on port 3001.');
      error.status = 0;
      error.code = 'NETWORK';
      throw error;
    }
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok) {
      const error = new Error(data?.error?.message || `Request failed (${res.status}).`);
      error.status = res.status;
      error.code = data?.error?.code || 'REQUEST_FAILED';
      throw error;
    }
    return data;
  }

  /* ---------------- Routing and views ---------------- */

  function parseRoute() {
    const raw = location.hash.replace(/^#\/?/, '');
    const [pathPart, queryPart = ''] = raw.split('?');
    const parts = pathPart.split('/').filter(Boolean);
    return {
      path: `/${parts.join('/')}`,
      parts,
      query: new URLSearchParams(queryPart),
    };
  }

  function go(path) {
    const target = `#/${String(path).replace(/^\//, '')}`;
    if (location.hash === target) handleRoute();
    else location.hash = target;
  }

  function showView(name) {
    document.body.dataset.view = name;
    ['landing', 'login', 'dashboard', 'workspace'].forEach((view) => {
      const el = $(`view-${view}`);
      if (el) el.hidden = view !== name;
    });
    const loggedIn = Boolean(session);
    $('public-nav').hidden = loggedIn || name !== 'landing';
    $('public-actions').hidden = loggedIn || name === 'login';
    $('app-nav').hidden = !loggedIn;
    $('app-actions').hidden = !loggedIn;
    renderUser();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function renderUser() {
    if (!session?.user) return;
    $('user-name').textContent = session.user.name || session.user.email;
    $('user-avatar').textContent = initials(session.user.name || session.user.email);
  }

  function clearSession() {
    session = null;
    saveSession();
    dashboardTasks = [];
    currentBrief = null;
    currentMeta = null;
    pendingItemEdits = new Map();
    pendingQuestionEdits = new Map();
    renderUser();
  }

  function handleSessionExpired() {
    clearSession();
    pendingNext = '/dashboard';
    toast('Your session ended. Sign in again to continue.', 'error');
    go('/login');
  }

  async function handleRoute() {
    const route = parseRoute();
    if (route.path === '/') {
      if (session) { go('/dashboard'); return; }
      showView('landing');
      return;
    }
    if (route.path === '/login') {
      if (session) { go('/dashboard'); return; }
      setLoginMode(route.query.get('mode') === 'signup' ? 'signup' : 'signin');
      showView('login');
      return;
    }
    if (route.path === '/dashboard') {
      if (!requireLogin(route.path)) return;
      showView('dashboard');
      await loadDashboard();
      return;
    }
    if (route.parts[0] === 'brief' && route.parts[1]) {
      if (!requireLogin(route.path)) return;
      await openBriefFromRoute(decodeURIComponent(route.parts[1]));
      return;
    }
    go('/');
  }

  function requireLogin(path) {
    if (session) return true;
    pendingNext = path;
    toast('Sign in to open your workspace.', 'error');
    go('/login');
    return false;
  }

  function scrollToSection(id) {
    if (session) return;
    const run = () => {
      const el = $(id);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    if (parseRoute().path !== '/') {
      location.hash = '#/';
      setTimeout(run, 90);
    } else {
      run();
    }
  }

  /* ---------------- Sign in and create account ---------------- */

  function setLoginMode(mode) {
    loginMode = mode === 'signup' ? 'signup' : 'signin';
    const signup = loginMode === 'signup';
    $('tab-signin').classList.toggle('active', !signup);
    $('tab-signup').classList.toggle('active', signup);
    $('tab-signin').setAttribute('aria-selected', String(!signup));
    $('tab-signup').setAttribute('aria-selected', String(signup));
    $('name-field').hidden = !signup;
    $('auth-title').textContent = signup ? 'Create your workspace' : 'Welcome back';
    $('auth-subtitle').textContent = signup
      ? 'Start with a free local account. Your dashboard and sample tasks are ready right away.'
      : 'Open your dashboard and pick up where you left off.';
    $('auth-submit').innerHTML = `${signup ? 'Create account' : 'Sign in'} <span class="arrow" aria-hidden="true">→</span>`;
    $('auth-password').autocomplete = signup ? 'new-password' : 'current-password';
    $('auth-password').placeholder = signup ? 'At least 8 characters' : 'Your password';
    showFormError('auth-error', '');
  }

  async function submitAuth() {
    const signup = loginMode === 'signup';
    const name = $('auth-name').value.trim();
    const email = $('auth-email').value.trim();
    const password = $('auth-password').value;
    showFormError('auth-error', '');
    if (signup && name.length < 2) { showFormError('auth-error', 'Enter your name (at least 2 characters).'); $('auth-name').focus(); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { showFormError('auth-error', 'Enter a valid email address.'); $('auth-email').focus(); return; }
    if (signup && password.length < 8) { showFormError('auth-error', 'Use at least 8 characters for your password.'); $('auth-password').focus(); return; }
    if (!password) { showFormError('auth-error', 'Enter your password.'); $('auth-password').focus(); return; }

    const btn = $('auth-submit');
    const label = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = signup ? 'Creating account…' : 'Signing in…';
    try {
      const data = await api(`/api/v1/auth/${signup ? 'register' : 'login'}`, {
        method: 'POST',
        body: signup ? { name, email, password } : { email, password },
      });
      session = { token: data.token, user: data.user };
      saveSession();
      $('auth-password').value = '';
      toast(signup ? 'Account created. Welcome to BriefReady.' : `Welcome back, ${data.user.name.split(' ')[0]}.`);
      const next = pendingNext || '/dashboard';
      pendingNext = '';
      go(next);
    } catch (error) {
      showFormError('auth-error', error.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = label;
    }
  }

  async function signOut() {
    if (session?.token) {
      try { await api('/api/v1/auth/logout', { method: 'POST', token: session.token }); } catch {}
    }
    clearSession();
    pendingNext = '';
    toast('You are signed out.');
    go('/');
  }

  /* ---------------- Dashboard ---------------- */

  async function loadDashboard() {
    const seq = ++dashLoadSeq;
    const errorBox = $('dash-error');
    errorBox.hidden = true;
    $('task-list').replaceChildren(make('div', 'skeleton', 'Loading tasks from the backend…'));
    const name = session?.user?.name || 'there';
    $('dash-greeting').textContent = `Welcome back, ${name.split(' ')[0]}.`;
    try {
      const data = await api('/api/v1/dashboard', { token: session.token });
      if (seq !== dashLoadSeq) return;
      dashboardTasks = Array.isArray(data.tasks) ? data.tasks : [];
      if (data.user) {
        session.user = data.user;
        saveSession();
        renderUser();
      }
      renderTasks();
      await refreshRecentBriefs(seq);
    } catch (error) {
      if (seq !== dashLoadSeq) return;
      if (error.status === 401) { handleSessionExpired(); return; }
      $('task-list').replaceChildren();
      showDashboardError(error.message);
    }
  }

  function showDashboardError(message) {
    $('dash-error-text').textContent = message;
    $('dash-error').hidden = false;
    $('recent-briefs').replaceChildren();
    $('recent-briefs').append(make('div', 'skeleton', 'Briefs could not be loaded.'));
  }

  function taskIcon() {
    const wrap = make('span', 'task-icon');
    wrap.setAttribute('aria-hidden', 'true');
    wrap.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4.5h12v15H6z"/><path d="M9 9h6M9 12.5h6M9 16h3.5"/></svg>';
    return wrap;
  }

  function renderTasks() {
    const list = $('task-list');
    list.replaceChildren();
    if (!dashboardTasks.length) {
      list.append(make('div', 'skeleton', 'No sample tasks are available right now. Use "+ New brief" to start your own.'));
      return;
    }
    dashboardTasks.forEach((task) => {
      const card = make('article', `task-card tone-${task.tone || 'blush'}`);
      card.append(taskIcon());
      const body = make('div', 'task-body');
      body.append(make('span', 'task-kicker', task.kicker || 'Sample task'));
      body.append(make('h3', '', task.title));
      body.append(make('p', '', task.description));
      const btn = make('button', 'btn soft sm', task.cta || 'Start brief');
      btn.type = 'button';
      btn.addEventListener('click', async () => {
        const original = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Analysing…';
        try {
          const result = await createBrief(task.prompt, { suggestedReply: task.suggestedReply || '', focus: task.focus || 'brief' });
          openFreshBrief(result.brief, result.ref, task.focus);
        } catch (error) {
          btn.disabled = false;
          btn.textContent = original;
          if (error.status === 401) { handleSessionExpired(); return; }
          toast(error.message, 'error');
        }
      });
      card.append(body, btn);
      list.append(card);
    });
  }

  function renderStats() {
    const refs = getRefs().filter((ref) => !ref.missing);
    const total = refs.length;
    const scored = refs.length ? Math.round(refs.reduce((sum, ref) => sum + (Number(ref.score) || 0), 0) / refs.length) : 0;
    const ready = refs.filter((ref) => ref.band === 'READY').length;
    const questions = refs.reduce((sum, ref) => sum + (Number(ref.questionCount) || 0), 0);
    $('stat-total').textContent = String(total);
    $('stat-score').textContent = total ? String(scored) : '—';
    $('stat-ready').textContent = String(ready);
    $('stat-questions').textContent = String(questions);
    $('brief-count').textContent = String(total);
  }

  async function refreshRecentBriefs(seq = dashLoadSeq) {
    const refs = getRefs();
    renderStats();
    const list = $('recent-briefs');
    if (!refs.length) {
      list.replaceChildren(emptyBriefs());
      return;
    }
    list.replaceChildren(make('div', 'skeleton', 'Loading your briefs from the backend…'));
    const results = await Promise.all(refs.map(async (ref) => {
      try {
        const brief = await api(`/api/v1/briefs/${encodeURIComponent(ref.briefId)}`, { token: ref.accessToken });
        return { ref, brief };
      } catch (error) {
        return { ref, brief: null, error };
      }
    }));
    if (seq !== dashLoadSeq) return;
    const nextRefs = [];
    results.forEach(({ ref, brief, error }) => {
      if (brief) {
        nextRefs.push({
          ...ref,
          missing: false,
          title: titleFromText(brief.sourceText),
          score: brief.readiness?.score ?? 0,
          band: brief.readiness?.band || '',
          version: brief.version || 1,
          questionCount: (brief.questions || []).length,
        });
      } else if (error?.status !== 404 && error?.status !== 401) {
        // Keep the entry for temporary network errors, but prune briefs that
        // no longer exist in the current (in-memory) server session.
        nextRefs.push({ ...ref, missing: true });
      }
    });
    setRefs(nextRefs);
    renderStats();

    list.replaceChildren();
    if (!nextRefs.length) {
      list.append(emptyBriefs());
      return;
    }
    results.forEach(({ ref, brief, error }) => {
      if (!brief && (error?.status === 404 || error?.status === 401)) return;
      const item = make('div', 'recent-item');
      const main = make('div', 'recent-main');
      main.append(make('span', 'recent-title', ref.title || titleFromText(brief?.sourceText || '')));
      const meta = make('div', 'recent-meta');
      if (brief) {
        meta.append(make('span', 'tag ' + (BANDS[brief.readiness?.band]?.cls || 'UNCLEAR'), `${brief.readiness?.score ?? 0}/100`));
        meta.append(make('span', '', `v${brief.version}`));
        meta.append(make('span', '', `${timeAgo(ref.savedAt)}`));
      } else {
        const msg = error?.status === 401 || error?.status === 404 ? 'Not in this server session' : 'Could not load';
        meta.append(make('span', 'tag MISSING', msg));
      }
      main.append(meta);
      const actions = make('div', 'recent-actions');
      if (brief) {
        const open = make('button', 'btn soft xs', 'Open');
        open.type = 'button';
        open.addEventListener('click', () => go(`/brief/${ref.briefId}`));
        actions.append(open);
      }
      const del = make('button', 'icon-btn');
      del.type = 'button';
      del.setAttribute('aria-label', `Remove ${ref.title || 'brief'} from this dashboard`);
      del.title = 'Remove from dashboard list';
      del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4.5 7h15M9.5 7V4.5h5V7M7 7l.8 12h8.4L17 7M10.5 10.5v5M13.5 10.5v5"/></svg>';
      del.addEventListener('click', () => {
        setRefs(getRefs().filter((itemRef) => itemRef.briefId !== ref.briefId));
        renderStats();
        refreshRecentBriefs();
        toast('Removed from your dashboard list.');
      });
      actions.append(del);
      item.append(main, actions);
      list.append(item);
    });
  }

  function emptyBriefs() {
    const wrap = make('div', 'empty-state');
    wrap.append(make('strong', '', 'No briefs yet'));
    wrap.append(make('p', '', 'Start a sample task or paste your own client message. Your briefs will appear here.'));
    const btn = make('button', 'btn primary sm', '+ New brief');
    btn.type = 'button';
    btn.addEventListener('click', openBriefModal);
    wrap.append(btn);
    return wrap;
  }

  /* ---------------- Create a brief and open workspace ---------------- */

  async function createBrief(text, { redacted = false, suggestedReply = '', focus = 'brief' } = {}) {
    const brief = await api('/api/v1/analyze', {
      method: 'POST',
      body: { text, redacted: Boolean(redacted) },
      token: session?.token,
    });
    if (brief.redacted === undefined) brief.redacted = Boolean(redacted);
    const ref = {
      briefId: brief.briefId,
      accessToken: brief.accessToken,
      title: titleFromText(text),
      savedAt: Date.now(),
      score: brief.readiness?.score ?? 0,
      band: brief.readiness?.band || '',
      version: brief.version || 1,
      questionCount: (brief.questions || []).length,
      suggestedReply: suggestedReply || '',
      focus: focus || 'brief',
    };
    upsertRef(ref);
    return { brief, ref };
  }

  function openFreshBrief(brief, ref, focus) {
    freshOpen = {
      briefId: brief.briefId,
      brief,
      tab: focus === 'checklist' ? 'export' : focus === 'reply' ? 'reply' : 'brief',
    };
    go(`/brief/${brief.briefId}`);
  }

  async function openBriefFromRoute(briefId) {
    const meta = getRefs().find((ref) => ref.briefId === briefId);
    if (!meta) {
      toast('That brief is not in your dashboard list. Start a new one instead.', 'error');
      go('/dashboard');
      return;
    }
    if (freshOpen && freshOpen.briefId === briefId) {
      currentBrief = freshOpen.brief;
      currentMeta = { ...meta };
      activeTab = freshOpen.tab;
      freshOpen = null;
    } else {
      showView('workspace');
      $('brief-title').textContent = 'Loading brief…';
      $('brief-meta').textContent = '';
      $('fields').replaceChildren();
      $('source-box').replaceChildren();
      try {
        currentBrief = await api(`/api/v1/briefs/${encodeURIComponent(briefId)}`, { token: meta.accessToken });
        currentMeta = { ...meta };
        activeTab = 'brief';
      } catch (error) {
        if (error.status === 401) { toast('This brief token is no longer valid. Start a new brief.', 'error'); }
        else toast(error.message, 'error');
        go('/dashboard');
        return;
      }
    }
    pendingItemEdits = new Map();
    pendingQuestionEdits = new Map();
    lastReplyText = currentMeta.suggestedReply || '';
    $('reply-status').textContent = '';
    showView('workspace');
    renderWorkspace();
  }

  function syncMetaFromBrief() {
    if (!currentBrief || !currentMeta) return;
    currentMeta = {
      ...currentMeta,
      title: titleFromText(currentBrief.sourceText),
      score: currentBrief.readiness?.score ?? 0,
      band: currentBrief.readiness?.band || '',
      version: currentBrief.version || 1,
      questionCount: (currentBrief.questions || []).length,
      savedAt: Date.now(),
    };
    upsertRef(currentMeta);
  }

  /* ---------------- New brief modal ---------------- */

  function detectPII(text) {
    const found = [];
    for (const rule of PII_RULES) {
      const copy = new RegExp(rule.re.source, rule.re.flags);
      if (copy.test(text)) found.push(rule.label);
    }
    return found;
  }

  function redactText(text) {
    return PII_RULES.reduce((value, rule) => value.replace(new RegExp(rule.re.source, rule.re.flags), rule.token), text);
  }

  function openBriefModal() {
    modalRedacted = false;
    $('new-brief-text').value = '';
    showFormError('modal-error', '');
    $('modal-pii').hidden = true;
    $('modal-pii').className = 'alert';
    $('brief-modal').hidden = false;
    document.body.classList.add('modal-open');
    updateModalPII();
    setTimeout(() => $('new-brief-text').focus(), 30);
  }

  function closeBriefModal() {
    $('brief-modal').hidden = true;
    document.body.classList.remove('modal-open');
  }

  function updateModalPII() {
    const text = $('new-brief-text').value;
    const found = detectPII(text);
    const box = $('modal-pii');
    const btn = $('modal-analyse');
    if (found.length) {
      box.hidden = false;
      box.className = 'alert';
      $('pii-text').textContent = `Privacy check: this message looks like it includes ${found.join(', ')}. Redact it before analysis.`;
      $('redact-pii-btn').hidden = false;
      btn.disabled = true;
    } else {
      btn.disabled = !text.trim();
      if (modalRedacted) {
        box.hidden = false;
        box.className = 'alert ok';
        $('pii-text').textContent = 'Personal data redacted. The cleaned request is ready to analyse.';
        $('redact-pii-btn').hidden = true;
      } else {
        box.hidden = true;
        $('redact-pii-btn').hidden = true;
      }
    }
  }

  async function analyseFromModal() {
    const text = $('new-brief-text').value.trim();
    showFormError('modal-error', '');
    if (!text) { showFormError('modal-error', 'Paste a client request first.'); return; }
    if (detectPII(text).length) { showFormError('modal-error', 'Redact personal data before analysis.'); return; }
    const btn = $('modal-analyse');
    const label = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = 'Analysing request…';
    try {
      const { brief, ref } = await createBrief(text, { redacted: modalRedacted });
      closeBriefModal();
      openFreshBrief(brief, ref, 'brief');
    } catch (error) {
      if (error.status === 401) { closeBriefModal(); handleSessionExpired(); return; }
      showFormError('modal-error', error.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = label;
      updateModalPII();
    }
  }

  /* ---------------- Workspace ---------------- */

  function renderWorkspace() {
    if (!currentBrief) return;
    const b = currentBrief;
    syncMetaFromBrief();
    const meta = BANDS[b.readiness?.band] || BANDS.NOT_READY_HIGH_SCOPE_RISK;
    $('brief-kicker').textContent = `Brief workspace · v${b.version}`;
    $('brief-title').textContent = currentMeta.title;
    $('brief-meta').replaceChildren(
      make('span', 'tag ' + meta.cls, `${b.readiness?.score ?? 0}/100 · ${meta.label}`),
      make('span', '', `${b.items.length} details`),
      make('span', '', `${b.questions.length} open questions`),
      make('span', '', b.redacted ? 'Personal data redacted' : 'Original request text'),
    );
    const degraded = $('degraded-note');
    if (b.degradedMode) {
      degraded.hidden = false;
      degraded.textContent = 'Local demo analysis: no AI provider is configured, so BriefReady used its rule-based extractor and server memory. Add OPENROUTER_API_KEY and FIRESTORE_PROJECT_ID to the backend environment for full AI and Firestore storage.';
    } else {
      degraded.hidden = true;
    }
    const pendingRecs = (b.recommendations || []).filter((rec) => rec.status === 'pending').length;
    $('reply-count').textContent = pendingRecs ? String(pendingRecs) : '';
    renderTabs();
    renderTab(activeTab);
  }

  function renderTabs() {
    document.querySelectorAll('[data-tab]').forEach((btn) => {
      const active = btn.dataset.tab === activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('tab-brief').hidden = activeTab !== 'brief';
    $('tab-reply').hidden = activeTab !== 'reply';
    $('tab-export').hidden = activeTab !== 'export';
  }

  function selectTab(tab) {
    if (!['brief', 'reply', 'export'].includes(tab)) return;
    if (tab !== 'reply' && $('reply-input')) lastReplyText = $('reply-input').value;
    activeTab = tab;
    renderTabs();
    renderTab(activeTab);
  }

  function renderTab(tab) {
    if (tab === 'brief') renderBriefTab();
    if (tab === 'reply') renderReplyTab();
    if (tab === 'export') renderExportTab();
  }

  function updateSaveState() {
    const count = pendingItemEdits.size;
    const state = $('save-state');
    const btn = $('save-items-btn');
    state.textContent = count ? `${count} unsaved change${count === 1 ? '' : 's'}` : 'All changes saved';
    state.classList.toggle('dirty', count > 0);
    btn.disabled = count === 0;
  }

  function renderSource(b) {
    const box = $('source-box');
    const text = b.sourceText || '';
    const spans = [];
    (b.items || []).forEach((item) => {
      if (item.evidenceReplyId !== null && item.evidenceReplyId !== undefined) return;
      if (!Number.isInteger(item.startChar) || !Number.isInteger(item.endChar)) return;
      if (item.endChar <= item.startChar) return;
      const slice = text.slice(item.startChar, item.endChar);
      if (!slice) return;
      spans.push({ start: item.startChar, end: item.endChar, cls: 'hl-' + (item.status === 'NEEDS_REVIEW' ? 'NEEDS_REVIEW' : item.status), itemId: item.id, label: `${SLOT_LABELS[item.slotKey] || 'Detail'}: ${item.status}` });
    });
    (b.vagueTerms || []).forEach((term) => {
      if (!Number.isInteger(term.startChar) || !Number.isInteger(term.endChar)) return;
      if (term.endChar <= term.startChar) return;
      if (text.slice(term.startChar, term.endChar) !== term.text) return;
      spans.push({ start: term.startChar, end: term.endChar, cls: 'hl-vague', label: `Vague language: ${term.explanation}` });
    });
    spans.sort((a, c) => a.start - c.start || c.end - a.end);
    const nodes = [];
    let cursor = 0;
    spans.forEach((span) => {
      if (span.start < cursor) return;
      if (span.start > cursor) nodes.push(document.createTextNode(text.slice(cursor, span.start)));
      const mark = document.createElement('mark');
      mark.className = span.cls;
      mark.textContent = text.slice(span.start, span.end);
      mark.title = span.label;
      if (span.itemId) {
        mark.dataset.itemId = span.itemId;
        mark.addEventListener('click', () => {
          const field = $(`field-${span.itemId}`);
          if (!field) return;
          field.scrollIntoView({ behavior: 'smooth', block: 'center' });
          field.classList.add('hl-pulse');
          setTimeout(() => field.classList.remove('hl-pulse'), 1300);
        });
      }
      nodes.push(mark);
      cursor = span.end;
    });
    if (cursor < text.length) nodes.push(document.createTextNode(text.slice(cursor)));
    box.replaceChildren(...(nodes.length ? nodes : [document.createTextNode(text)]));
  }

  function renderBriefTab() {
    const b = currentBrief;
    if (!b) return;
    const band = BANDS[b.readiness?.band] || BANDS.NOT_READY_HIGH_SCOPE_RISK;
    $('rev-pill').textContent = `v${b.version}`;
    $('score-val').textContent = String(b.readiness?.score ?? 0);
    const badge = $('gate-badge');
    badge.textContent = band.label;
    badge.className = `tag ${band.cls}`;
    const fill = $('meter-fill');
    fill.style.width = `${Math.max(0, Math.min(100, b.readiness?.score ?? 0))}%`;
    fill.style.backgroundColor = band.color;
    $('gate-note').textContent = band.note;

    renderSource(b);

    const vagueCard = $('vague-card');
    const vagueList = $('vague-list');
    if ((b.vagueTerms || []).length) {
      vagueCard.hidden = false;
      vagueList.replaceChildren(...b.vagueTerms.map((term) => {
        const li = make('li');
        li.append(make('b', '', `“${term.text}” `), document.createTextNode(term.explanation));
        return li;
      }));
    } else {
      vagueCard.hidden = true;
      vagueList.replaceChildren();
    }

    const counts = { CONFIRMED: 0, UNCLEAR: 0, NEEDS_REVIEW: 0, MISSING: 0 };
    (b.items || []).forEach((item) => { counts[item.status] = (counts[item.status] || 0) + 1; });
    const labels = { CONFIRMED: 'confirmed', UNCLEAR: 'unclear', NEEDS_REVIEW: 'needs review', MISSING: 'missing' };
    $('summary-bar').replaceChildren(...Object.entries(counts).filter(([, n]) => n > 0).map(([status, n]) => make('span', 'tag ' + status, `${n} ${labels[status] || status}`)));

    const wrap = $('fields');
    wrap.replaceChildren();
    if (!(b.items || []).length) {
      wrap.append(make('div', 'empty-state', 'No details were extracted from this message.'));
      updateSaveState();
      return;
    }
    b.items.forEach((item) => {
      const field = make('div', 'field-card');
      field.id = `field-${item.id}`;
      const top = make('div', 'field-top');
      const left = make('div', 'field-top-left');
      const label = make('label', '', SLOT_LABELS[item.slotKey] || item.slotKey);
      label.htmlFor = `input-${item.id}`;
      left.append(label);
      if (Number.isInteger(item.startChar) && item.evidenceReplyId === null) {
        left.append(make('span', 'provenance-chip', `[${item.startChar}, ${item.endChar})`));
      } else if (item.evidenceReplyId) {
        left.append(make('span', 'provenance-chip', 'from client reply'));
      } else if (item.editedByUser) {
        left.append(make('span', 'provenance-chip', 'edited by you'));
      }
      const tag = make('span', 'tag ' + (item.status === 'NEEDS_REVIEW' ? 'NEEDS_REVIEW' : item.status), item.status.replace('_', ' '));
      top.append(left, tag);
      field.append(top);

      const input = make('input');
      input.type = 'text';
      input.id = `input-${item.id}`;
      input.value = pendingItemEdits.has(item.id) ? pendingItemEdits.get(item.id) : item.value;
      input.placeholder = 'To be confirmed';
      input.autocomplete = 'off';
      input.addEventListener('input', () => {
        if (input.value === item.value) pendingItemEdits.delete(item.id);
        else pendingItemEdits.set(item.id, input.value);
        updateSaveState();
      });
      field.append(input);

      if (item.quote) {
        field.append(make('p', 'field-quote', `${item.evidenceReplyId ? 'Client reply' : 'Client message'} quote: “${item.quote}”`));
      }
      if (item.explanation) field.append(make('p', 'field-explain', item.explanation));
      if (item.candidateQuote) field.append(make('p', 'field-quote', `Candidate quote could not be verified: “${item.candidateQuote}”`));
      wrap.append(field);
    });
    updateSaveState();
  }

  async function saveItemEdits() {
    if (!pendingItemEdits.size) return;
    const updates = [];
    for (const [id, value] of pendingItemEdits.entries()) {
      if (!value.trim()) {
        toast('A detail cannot be empty. Use “To be confirmed” to leave it open.', 'error');
        const emptyItem = currentBrief.items.find((item) => item.id === id);
        if (emptyItem) $(`input-${id}`)?.focus();
        return;
      }
      updates.push({ id, value: value.trim() });
    }
    const btn = $('save-items-btn');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      const updated = await api(`/api/v1/briefs/${encodeURIComponent(currentBrief.briefId)}`, {
        method: 'PATCH',
        token: currentMeta.accessToken,
        body: { version: currentBrief.version, itemUpdates: updates },
      });
      currentBrief = updated;
      pendingItemEdits = new Map();
      syncMetaFromBrief();
      toast(`Saved. The brief is now at version ${updated.version}.`);
      renderWorkspace();
    } catch (error) {
      if (error.status === 409) toast('This brief changed on the server. Reload it, then apply your edit again.', 'error');
      else toast(error.message, 'error');
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  /* ---------------- Reply and recommendations ---------------- */

  function renderReplyTab() {
    $('reply-input').value = lastReplyText || '';
    $('reply-status').textContent = '';
    renderRecommendations();
  }

  function renderRecommendations() {
    const b = currentBrief;
    const recs = b.recommendations || [];
    const pending = recs.filter((rec) => rec.status === 'pending').length;
    $('rec-count').textContent = String(pending);

    const hlWrap = $('reply-hl-wrap');
    const hl = $('reply-highlights');
    const replyText = $('reply-input').value || lastReplyText || '';
    const spans = [];
    if (replyText) {
      recs.forEach((rec) => {
        const idx = replyText.toLowerCase().indexOf(String(rec.quote || '').toLowerCase());
        if (idx >= 0 && rec.quote) {
          spans.push({ start: idx, end: idx + rec.quote.length, cls: 'hl-' + rec.type });
        }
      });
    }
    spans.sort((a, c) => a.start - c.start);
    if (spans.length) {
      const nodes = [];
      let cursor = 0;
      spans.forEach((span) => {
        if (span.start < cursor) return;
        if (span.start > cursor) nodes.push(document.createTextNode(replyText.slice(cursor, span.start)));
        const mark = document.createElement('mark');
        mark.className = span.cls;
        mark.textContent = replyText.slice(span.start, span.end);
        nodes.push(mark);
        cursor = span.end;
      });
      if (cursor < replyText.length) nodes.push(document.createTextNode(replyText.slice(cursor)));
      hl.replaceChildren(...nodes);
      hlWrap.hidden = false;
    } else {
      hlWrap.hidden = true;
      hl.replaceChildren();
    }

    const list = $('rec-list');
    list.replaceChildren();
    if (!recs.length) {
      const empty = make('div', 'empty-state');
      empty.append(make('strong', '', 'No reply checks yet'));
      empty.append(make('p', '', 'Paste what the client said next and run a reply check. Recommendations will appear here.'));
      list.append(empty);
      return;
    }

    recs.forEach((rec) => {
      const resolved = rec.status !== 'pending';
      const item = make('article', `rec-item ${rec.type}${resolved ? ' resolved' : ''}`);
      const head = make('div', 'rec-head');
      head.append(make('strong', '', rec.type === 'contradiction' ? 'Possible contradiction' : 'Follow-on gap'));
      head.append(make('span', 'tag ' + (rec.status === 'accepted' ? 'CONFIRMED' : rec.status === 'dismissed' ? 'MISSING' : rec.type === 'contradiction' ? 'MISSING' : 'EDITED'), rec.status === 'pending' ? (rec.type === 'contradiction' ? 'Contradiction' : 'Gap') : rec.status));
      item.append(head);
      item.append(make('span', 'rec-slot', SLOT_LABELS[rec.slotKey] || 'Brief detail'));
      item.append(make('span', 'rec-quote', `“${rec.quote}”`));
      item.append(make('p', 'rec-rationale', rec.rationale));
      if (!resolved) {
        const actions = make('div', 'rec-actions');
        const accept = make('button', 'btn primary xs', 'Accept');
        accept.type = 'button';
        const dismiss = make('button', 'btn soft xs', 'Dismiss');
        dismiss.type = 'button';
        accept.addEventListener('click', () => resolveRecommendation(rec.id, 'accepted', accept));
        dismiss.addEventListener('click', () => resolveRecommendation(rec.id, 'dismissed', dismiss));
        actions.append(accept, dismiss);
        item.append(actions);
      }
      list.append(item);
    });
  }

  function blockIfUnsaved(message) {
    if (!pendingItemEdits.size && !pendingQuestionEdits.size) return false;
    toast(message, 'error');
    return true;
  }

  async function reconcileReply() {
    if (!currentBrief) return;
    const reply = $('reply-input').value.trim();
    lastReplyText = $('reply-input').value;
    const status = $('reply-status');
    if (!reply) {
      status.textContent = 'Paste the client reply first.';
      $('reply-input').focus();
      return;
    }
    if (blockIfUnsaved('You have unsaved edits. Save them before reconciling a reply.')) return;
    const btn = $('reconcile-btn');
    const label = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = 'Checking reply…';
    status.textContent = 'Sending the reply to the backend…';
    try {
      const updated = await api(`/api/v1/briefs/${encodeURIComponent(currentBrief.briefId)}/reconcile`, {
        method: 'POST',
        token: currentMeta.accessToken,
        body: { replyText: reply },
      });
      const wasDegraded = Boolean(updated.replyDegraded);
      delete updated.replyDegraded;
      const beforeCount = (currentBrief.recommendations || []).length;
      currentBrief = updated;
      syncMetaFromBrief();
      toast(`Reply checked. The brief is now at version ${updated.version}.`);
      renderWorkspace();
      $('reply-status').textContent = wasDegraded
        ? 'Reply checked with the local rule-based engine. Review the cards below.'
        : 'Reply checked. Review the cards below.';
      const newCount = (updated.recommendations || []).length - beforeCount;
      if (!newCount) $('reply-status').textContent += ' No new gaps or contradictions were found in this reply.';
    } catch (error) {
      if (error.status === 401) { handleSessionExpired(); return; }
      if (error.status === 409) status.textContent = 'The brief changed on the server. Reload it, then try the reply again.';
      else status.textContent = error.message;
      toast(error.message, 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = label;
    }
  }

  async function resolveRecommendation(recId, status, btn) {
    if (blockIfUnsaved('Save or clear your unsaved edits before applying a recommendation.')) return;
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      const updated = await api(`/api/v1/briefs/${encodeURIComponent(currentBrief.briefId)}`, {
        method: 'PATCH',
        token: currentMeta.accessToken,
        body: { version: currentBrief.version, recommendationUpdates: [{ id: recId, status }] },
      });
      currentBrief = updated;
      syncMetaFromBrief();
      renderWorkspace();
      toast(status === 'accepted' ? `Accepted. The brief is now at version ${updated.version}.` : 'Dismissed. The brief was not changed.');
    } catch (error) {
      if (error.status === 401) { handleSessionExpired(); return; }
      toast(error.status === 409 ? 'This brief changed on the server. Reload it and try again.' : error.message, 'error');
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  /* ---------------- Checklist, questions, and export ---------------- */

  function getAllLocal() {
    const all = readJson(LOCAL_KEY, {});
    return all && typeof all === 'object' ? all : {};
  }

  function getLocalState(briefId) {
    const all = getAllLocal();
    const local = all[briefId] || {};
    return {
      doneItems: Array.isArray(local.doneItems) ? local.doneItems : [],
      custom: Array.isArray(local.custom) ? local.custom : [],
      selectedQuestions: Array.isArray(local.selectedQuestions) ? local.selectedQuestions : null,
    };
  }

  function saveLocalState(briefId, state) {
    const all = getAllLocal();
    all[briefId] = state;
    writeJson(LOCAL_KEY, all);
  }

  function selectedQuestionIds(b) {
    const local = getLocalState(b.briefId);
    const allIds = (b.questions || []).map((q) => q.id);
    if (local.selectedQuestions === null) return new Set(allIds);
    return new Set(local.selectedQuestions.filter((id) => allIds.includes(id)));
  }

  function questionText(q) {
    return pendingQuestionEdits.has(q.id) ? pendingQuestionEdits.get(q.id) : q.text;
  }

  function updateQuestionSaveState() {
    const count = pendingQuestionEdits.size;
    $('save-questions-btn').disabled = count === 0;
    const state = $('q-save-state');
    state.textContent = count ? `${count} unsaved edit${count === 1 ? '' : 's'}` : 'All changes saved';
    state.classList.toggle('dirty', count > 0);
  }

  function rebuildPacketFromQuestions() {
    const b = currentBrief;
    if (!b) return;
    const selected = selectedQuestionIds(b);
    const lines = (b.questions || [])
      .filter((q) => selected.has(q.id))
      .map((q, idx) => `${idx + 1}. [Priority ${q.priorityScore}] ${(pendingQuestionEdits.has(q.id) ? pendingQuestionEdits.get(q.id) : q.text).trim()}`)
      .filter((line) => !line.endsWith('] '));
    $('qs').value = lines.length ? lines.join('\n') : 'All key brief details are confirmed. No client questions are open.';
  }

  function renderExportTab() {
    const b = currentBrief;
    if (!b) return;
    $('msg').textContent = '';
    const local = getLocalState(b.briefId);
    const doneItems = new Set(local.doneItems);
    const checklist = $('checklist');
    checklist.replaceChildren();

    (b.items || []).forEach((item) => {
      const row = make('div', 'check-row');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = doneItems.has(item.id);
      box.setAttribute('aria-label', `Mark ${SLOT_LABELS[item.slotKey] || 'detail'} as done`);
      box.addEventListener('change', () => {
        const state = getLocalState(b.briefId);
        const done = new Set(state.doneItems);
        if (box.checked) done.add(item.id); else done.delete(item.id);
        state.doneItems = [...done];
        saveLocalState(b.briefId, state);
        updateCheckCount();
      });
      const content = make('div', 'check-content');
      const title = make('div', 'check-title');
      title.append(document.createTextNode(SLOT_LABELS[item.slotKey] || item.slotKey));
      title.append(make('span', 'tag ' + (item.status === 'NEEDS_REVIEW' ? 'NEEDS_REVIEW' : item.status), item.status.replace('_', ' ')));
      content.append(title, make('div', 'check-value', item.value || 'To be confirmed'));
      row.append(box, content);
      checklist.append(row);
    });

    const custom = local.custom.map((entry, index) => ({ ...entry, index }));
    custom.forEach((entry) => {
      const row = make('div', 'check-row');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = Boolean(entry.done);
      box.setAttribute('aria-label', 'Mark custom deliverable as done');
      box.addEventListener('change', () => {
        const state = getLocalState(b.briefId);
        const idx = state.custom.findIndex((c) => c.id === entry.id);
        if (idx >= 0) { state.custom[idx].done = box.checked; saveLocalState(b.briefId, state); updateCheckCount(); }
      });
      const content = make('div', 'check-content');
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'check-val-input';
      input.value = entry.text;
      input.setAttribute('aria-label', 'Edit custom deliverable');
      input.addEventListener('input', () => {
        const state = getLocalState(b.briefId);
        const idx = state.custom.findIndex((c) => c.id === entry.id);
        if (idx >= 0) { state.custom[idx].text = input.value; saveLocalState(b.briefId, state); }
      });
      content.append(input);
      const del = make('button', 'btn soft xs', 'Remove');
      del.type = 'button';
      del.addEventListener('click', () => {
        const state = getLocalState(b.briefId);
        state.custom = state.custom.filter((c) => c.id !== entry.id);
        saveLocalState(b.briefId, state);
        renderExportTab();
      });
      row.append(box, content, del);
      checklist.append(row);
    });
    updateCheckCount();

    // Questions
    const qList = $('q-list');
    qList.replaceChildren();
    const selected = selectedQuestionIds(b);
    $('q-count').textContent = String(b.questions.length);
    if (!(b.questions || []).length) {
      const empty = make('div', 'empty-state');
      empty.append(make('strong', '', 'No open questions'));
      empty.append(make('p', '', 'Every slot has an answer. You can still add notes to the packet below.'));
      qList.append(empty);
    }
    (b.questions || []).forEach((q) => {
      const row = make('div', 'q-row');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = selected.has(q.id);
      box.setAttribute('aria-label', `Include question: ${q.text}`);
      const score = make('span', 'q-score', `P${q.priorityScore}`);
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'q-text-input';
      input.value = questionText(q);
      input.setAttribute('aria-label', 'Question for the client');
      box.addEventListener('change', () => {
        const state = getLocalState(b.briefId);
        const allIds = b.questions.map((item) => item.id);
        const next = new Set(state.selectedQuestions === null ? allIds : state.selectedQuestions.filter((id) => allIds.includes(id)));
        if (box.checked) next.add(q.id); else next.delete(q.id);
        state.selectedQuestions = [...next];
        saveLocalState(b.briefId, state);
        rebuildPacketFromQuestions();
      });
      input.addEventListener('input', () => {
        if (input.value === q.text) pendingQuestionEdits.delete(q.id);
        else pendingQuestionEdits.set(q.id, input.value);
        updateQuestionSaveState();
        rebuildPacketFromQuestions();
      });
      row.append(box, score, input);
      qList.append(row);
    });
    updateQuestionSaveState();
    rebuildPacketFromQuestions();
  }

  function updateCheckCount() {
    if (!currentBrief) return;
    const local = getLocalState(currentBrief.briefId);
    const done = local.doneItems.length + local.custom.filter((c) => c.done).length;
    const total = currentBrief.items.length + local.custom.length;
    $('check-count').textContent = `${done}/${total}`;
  }

  async function saveQuestionEdits() {
    if (!pendingQuestionEdits.size) return;
    const updates = [];
    for (const [id, text] of pendingQuestionEdits.entries()) {
      if (!text.trim()) { toast('A question cannot be empty.', 'error'); return; }
      updates.push({ id, text: text.trim() });
    }
    const btn = $('save-questions-btn');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      const updated = await api(`/api/v1/briefs/${encodeURIComponent(currentBrief.briefId)}`, {
        method: 'PATCH',
        token: currentMeta.accessToken,
        body: { version: currentBrief.version, questionUpdates: updates },
      });
      currentBrief = updated;
      pendingQuestionEdits = new Map();
      syncMetaFromBrief();
      renderWorkspace();
      toast(`Question edits saved. The brief is now at version ${updated.version}.`);
    } catch (error) {
      if (error.status === 401) { handleSessionExpired(); return; }
      toast(error.status === 409 ? 'This brief changed on the server. Reload it and try again.' : error.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Save question edits';
    }
  }

  function buildMarkdown() {
    if (!currentBrief) return '';
    const b = currentBrief;
    const local = getLocalState(b.briefId);
    const done = new Set(local.doneItems);
    const band = BANDS[b.readiness?.band] || BANDS.NOT_READY_HIGH_SCOPE_RISK;
    const lines = [
      `# Client brief — ${currentMeta.title}`,
      `Version ${b.version} · Readiness ${b.readiness?.score ?? 0}/100 (${band.label})`,
      '',
      '## Client message',
      b.sourceText,
      '',
      '## Extracted details',
      ...b.items.map((item) => `- [${done.has(item.id) ? 'x' : ' '}] **${SLOT_LABELS[item.slotKey] || item.slotKey}:** ${item.value || 'To be confirmed'} [${item.status}]`),
      ...local.custom.map((entry) => `- [${entry.done ? 'x' : ' '}] ${entry.text}`),
      '',
      '## Client questions',
      $('qs')?.value || 'No questions selected.',
      '',
    ];
    return lines.join('\n');
  }

  async function copyText(text, textareaId, okMessage) {
    try {
      await navigator.clipboard.writeText(text);
      $('msg').textContent = okMessage;
    } catch {
      if (textareaId && $(textareaId)) {
        $(textareaId).focus();
        $(textareaId).select();
        $('msg').textContent = 'Press Ctrl/Cmd+C to copy the selected text.';
      } else {
        $('msg').textContent = 'Clipboard access was blocked. Use Download .md instead.';
      }
    }
  }

  function downloadMarkdown() {
    const blob = new Blob([buildMarkdown()], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `briefready-${String(currentBrief.briefId).slice(0, 8)}.md`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $('msg').textContent = 'Markdown file downloaded.';
  }

  function buildPrintReport() {
    const b = currentBrief;
    const report = $('print-report');
    const local = getLocalState(b.briefId);
    const done = new Set(local.doneItems);
    const band = BANDS[b.readiness?.band] || BANDS.NOT_READY_HIGH_SCOPE_RISK;

    const title = make('h1', '', currentMeta.title);
    const meta = make('p', `BriefReady · v${b.version} · Readiness ${b.readiness?.score ?? 0}/100 (${band.label})`, 'pr-meta');
    const srcH = make('h2', '', 'Client message');
    const srcQ = make('div', b.sourceText, 'pr-quote');
    const briefH = make('h2', '', 'Extracted details');
    const table = make('table', '', 'pr-table');
    const thead = make('thead');
    const thr = make('tr');
    ['Slot', 'Value', 'Done', 'Status', 'Source quote'].forEach((text) => thr.append(make('th', '', text)));
    thead.append(thr);
    const tbody = make('tbody');
    b.items.forEach((item) => {
      const tr = make('tr');
      tr.append(
        make('td', '', SLOT_LABELS[item.slotKey] || item.slotKey),
        make('td', '', item.value || 'To be confirmed'),
        make('td', '', done.has(item.id) ? 'Yes' : 'No'),
        make('td', '', item.status),
        make('td', '', item.quote || '—'),
      );
      tbody.append(tr);
    });
    local.custom.forEach((entry) => {
      const tr = make('tr');
      tr.append(make('td', '', 'Custom deliverable'), make('td', '', entry.text), make('td', '', entry.done ? 'Yes' : 'No'), make('td', '', 'LOCAL'), make('td', '', '—'));
      tbody.append(tr);
    });
    table.append(thead, tbody);
    const qH = make('h2', '', 'Client questions');
    const qBox = make('div', $('qs').value, 'pr-quote');
    report.replaceChildren(title, meta, srcH, srcQ, briefH, table, qH, qBox);
  }

  function exportPdf() {
    buildPrintReport();
    window.print();
  }

  /* ---------------- Reload and events ---------------- */

  async function reloadBrief() {
    if (!currentBrief || !currentMeta) return;
    if ((pendingItemEdits.size || pendingQuestionEdits.size) && !window.confirm('Reload the brief and discard your unsaved edits?')) return;
    try {
      const updated = await api(`/api/v1/briefs/${encodeURIComponent(currentBrief.briefId)}`, { token: currentMeta.accessToken });
      currentBrief = updated;
      pendingItemEdits = new Map();
      pendingQuestionEdits = new Map();
      syncMetaFromBrief();
      renderWorkspace();
      toast(`Reloaded brief at version ${updated.version}.`);
    } catch (error) {
      if (error.status === 401) { handleSessionExpired(); return; }
      toast(error.message, 'error');
    }
  }

  function bindEvents() {
    // Global navigation buttons and scroll links.
    document.addEventListener('click', (event) => {
      const goBtn = event.target.closest('[data-go]');
      if (goBtn) {
        event.preventDefault();
        go(goBtn.dataset.go);
        return;
      }
      const scrollBtn = event.target.closest('[data-scroll]');
      if (scrollBtn) {
        event.preventDefault();
        scrollToSection(scrollBtn.dataset.scroll);
      }
    });

    $('brand-btn').addEventListener('click', () => {
      if (session) go('/dashboard');
      else {
        if (parseRoute().path === '/') window.scrollTo({ top: 0, behavior: 'smooth' });
        else go('/');
      }
    });

    // Auth.
    $('tab-signin').addEventListener('click', () => setLoginMode('signin'));
    $('tab-signup').addEventListener('click', () => setLoginMode('signup'));
    $('auth-form').addEventListener('submit', (event) => { event.preventDefault(); submitAuth(); });
    $('auth-back').addEventListener('click', () => go('/'));
    $('demo-fill').addEventListener('click', () => {
      setLoginMode('signin');
      $('auth-email').value = 'demo@briefready.app';
      $('auth-password').value = 'demo1234';
      submitAuth();
    });
    $('sign-out-btn').addEventListener('click', signOut);

    // Dashboard.
    $('dash-new-brief').addEventListener('click', openBriefModal);
    $('nav-new-brief').addEventListener('click', openBriefModal);
    $('ws-new-brief').addEventListener('click', openBriefModal);
    $('refresh-dash').addEventListener('click', () => loadDashboard());
    $('dash-retry-btn').addEventListener('click', () => loadDashboard());

    // Modal.
    $('modal-close').addEventListener('click', closeBriefModal);
    $('modal-cancel').addEventListener('click', closeBriefModal);
    $('brief-modal').addEventListener('click', (event) => { if (event.target === $('brief-modal')) closeBriefModal(); });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !$('brief-modal').hidden) closeBriefModal();
    });
    $('new-brief-text').addEventListener('input', () => {
      modalRedacted = false;
      showFormError('modal-error', '');
      $('modal-pii').hidden = true;
      updateModalPII();
    });
    document.querySelectorAll('[data-brief-sample]').forEach((btn) => {
      btn.addEventListener('click', () => {
        modalRedacted = false;
        $('new-brief-text').value = btn.dataset.briefSample;
        showFormError('modal-error', '');
        updateModalPII();
        $('new-brief-text').focus();
      });
    });
    $('redact-pii-btn').addEventListener('click', () => {
      $('new-brief-text').value = redactText($('new-brief-text').value);
      modalRedacted = true;
      $('modal-pii').hidden = true;
      updateModalPII();
      toast('Personal data redacted.');
    });
    $('modal-analyse').addEventListener('click', analyseFromModal);

    // Workspace tabs.
    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => selectTab(btn.dataset.tab));
    });
    $('next-reply-btn').addEventListener('click', () => selectTab('reply'));
    $('reload-brief').addEventListener('click', reloadBrief);

    // Brief tab.
    $('save-items-btn').addEventListener('click', saveItemEdits);

    // Reply tab.
    $('reply-input').addEventListener('input', () => { lastReplyText = $('reply-input').value; });
    $('sample-reply-btn').addEventListener('click', () => {
      lastReplyText = SAMPLE_REPLY;
      $('reply-input').value = SAMPLE_REPLY;
      $('reply-input').focus();
      renderRecommendations();
      $('reply-status').textContent = 'Sample reply inserted. Click “Reconcile reply” to check it against this brief.';
    });
    $('reconcile-btn').addEventListener('click', reconcileReply);

    // Export tab.
    $('add-check-btn').addEventListener('click', () => {
      const input = $('new-check-input');
      const text = input.value.trim();
      if (!text) { input.focus(); return; }
      const state = getLocalState(currentBrief.briefId);
      state.custom.push({ id: `custom-${Date.now()}`, text, done: false });
      saveLocalState(currentBrief.briefId, state);
      input.value = '';
      renderExportTab();
    });
    $('new-check-input').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); $('add-check-btn').click(); }
    });
    $('save-questions-btn').addEventListener('click', saveQuestionEdits);
    $('copy-q').addEventListener('click', () => copyText($('qs').value, 'qs', 'Question packet copied to clipboard.'));
    $('copy-brief').addEventListener('click', () => copyText(buildMarkdown(), null, 'Whole brief copied to clipboard.'));
    $('download').addEventListener('click', downloadMarkdown);
    $('export-pdf').addEventListener('click', exportPdf);
  }

  function initAboutMotion() {
    const reduce = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const statement = $('about-statement');
    if (statement) {
      statement.querySelectorAll('.say-text').forEach((chunk) => {
        const parts = chunk.textContent.split(/(\s+)/).filter(Boolean);
        chunk.replaceChildren(...parts.map((part) => (/^\s+$/.test(part) ? document.createTextNode(part) : make('span', 'wd', part))));
      });
      const words = [...statement.querySelectorAll('.wd')];
      if (reduce) {
        words.forEach((word) => word.classList.add('on'));
      } else {
        let ticking = false;
        const update = () => {
          ticking = false;
          const rect = statement.getBoundingClientRect();
          const start = window.innerHeight * 0.95;
          const end = window.innerHeight * 0.2;
          const progress = Math.max(0, Math.min(1, (start - rect.top) / (start - end)));
          const lit = Math.ceil(progress * words.length);
          words.forEach((word, index) => word.classList.toggle('on', index < lit));
        };
        const onScroll = () => {
          if (ticking) return;
          ticking = true;
          window.requestAnimationFrame(update);
        };
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onScroll);
        update();
      }
    }

    const stats = $('about-stats');
    if (!stats) return;
    const numbers = [...stats.querySelectorAll('b[data-count]')];
    if (reduce || !('IntersectionObserver' in window)) {
      numbers.forEach((node) => { node.textContent = node.dataset.count; });
      return;
    }
    numbers.forEach((node) => { node.textContent = '0'; });
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      const started = performance.now();
      const duration = 1400;
      const tick = (now) => {
        const progress = Math.min(1, (now - started) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        numbers.forEach((node) => { node.textContent = String(Math.round(Number(node.dataset.count) * eased)); });
        if (progress < 1) window.requestAnimationFrame(tick);
      };
      window.requestAnimationFrame(tick);
    }, { threshold: 0.4 });
    observer.observe(stats);
  }

  async function init() {
    bindEvents();
    if (!location.hash) {
      try { history.replaceState(null, '', `${location.pathname}${location.search}#/`); } catch { location.hash = '#/'; }
    }
    if (session?.token) {
      try {
        const data = await api('/api/v1/auth/me', { token: session.token });
        session.user = data.user;
        saveSession();
      } catch (error) {
        if (error.status === 401) clearSession();
      }
    }
    renderUser();
    await handleRoute();
    initAboutMotion();
  }

  window.addEventListener('hashchange', () => { handleRoute(); });
  init();
})();
