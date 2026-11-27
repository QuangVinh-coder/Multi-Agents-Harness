const TABS = [
  { id: 'COMMAND', label: 'COMMAND', icon: 'chat' },
  { id: 'LANES', label: 'LANES', icon: 'branches' },
  { id: 'MAILBOX', label: 'MAILBOX', icon: 'mail' },
  { id: 'USAGE', label: 'USAGE', icon: 'gauge' },
  { id: 'AUDIT', label: 'AUDIT', icon: 'shield' },
];

const CONTEXT_TIERS = [
  { name: 'Dự án', scope: 'AGENTS.md · CLAUDE.md' },
  { name: 'Luật dự án', scope: '.agents/rules/*.md' },
  { name: 'Kỹ năng dự án', scope: '.agents/skills/*/SKILL.md' },
];

const WORKFLOW_STEPS = [
  'Tạo ticket', 'Soạn plan', 'Rà soát độc lập', 'Duyệt Assignment Grant', 'Dispatch Lane',
  'Chuẩn bị diff', 'Ký QA_PASS', 'Ký CTO_APPROVE', 'Integrate',
];

function list(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([id, entry]) => (
      entry && typeof entry === 'object' ? { id, ...entry } : entry
    ));
  }
  return [];
}

function normalizeProject(project) {
  if (!project || typeof project !== 'object') return null;
  const metadata = project.rulesAndSkills ?? project.scan ?? project;
  const projectPath = project.projectPath ?? project.path ?? metadata.projectPath;
  const projectName = project.projectName ?? project.name ?? metadata.projectName ??
    projectPath?.split(/[\\/]+/).filter(Boolean).at(-1);
  if (!projectPath && !projectName && project.id == null && project.projectId == null) return null;
  const rules = list(metadata.rules).filter(name => typeof name === 'string');
  const skills = list(metadata.skills).filter(name => typeof name === 'string');
  return {
    ...project,
    projectPath,
    projectName: projectName ?? String(project.id ?? project.projectId),
    hasAgentsMd: metadata.hasAgentsMd === true,
    hasClaudeMd: metadata.hasClaudeMd === true,
    rulesCount: Number.isInteger(metadata.rulesCount) ? metadata.rulesCount : rules.length,
    skillsCount: Number.isInteger(metadata.skillsCount) ? metadata.skillsCount : skills.length,
    autoLoadedAt: metadata.autoLoadedAt ?? project.autoLoadedAt,
    rules,
    skills,
  };
}

function projectKey(project) {
  const path = project?.projectPath ?? project?.path;
  if (path) return `path:${String(path).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()}`;
  const identity = project?.projectId ?? project?.id ?? project?.projectName ?? project?.name;
  return identity == null ? null : `id:${identity}`;
}

function projectMatches(project, identity) {
  if (identity == null) return false;
  return [project.id, project.projectId, project.projectPath].some(value =>
    value != null && String(value) === String(identity),
  ) || projectKey(project) === projectKey({ projectPath: String(identity) });
}

export function buildWorkspaceViewModel(activeTab, fullState = {}) {
  const tab = TABS.some(entry => entry.id === activeTab) ? activeTab : 'COMMAND';
  const projects = list(fullState.projects).map(normalizeProject).filter(Boolean);
  const activeProject = normalizeProject(fullState.activeProject) ??
    projects.find(project => projectMatches(project, fullState.activeProjectId ?? fullState.activeProjectPath ?? fullState.activeProject)) ??
    normalizeProject(fullState.project) ?? projects[0] ?? null;
  const view = {
    tabs: TABS.map(entry => ({ ...entry })),
    activeTab: tab,
    activeProject,
    projects,
    rendersLaneRows: tab === 'LANES',
    rendersUsageCards: tab === 'USAGE',
  };

  switch (tab) {
    case 'COMMAND':
      view.tasks = list(fullState.tasks ?? fullState.tickets);
      view.assignmentGrant = fullState.assignmentGrant ?? null;
      break;
    case 'LANES':
      view.lanes = fullState.lanes ?? [];
      view.workflowSteps = fullState.workflowSteps ?? WORKFLOW_STEPS;
      break;
    case 'MAILBOX':
      view.mailbox = fullState.mailbox ?? fullState.messages ?? [];
      view.findings = fullState.findings ?? view.mailbox.findings ?? [];
      break;
    case 'USAGE':
      view.usage = fullState.usage ?? {};
      break;
    case 'AUDIT':
      view.contextTiers = Array.isArray(fullState.contextTiers) && fullState.contextTiers.length === 3
        ? fullState.contextTiers
        : CONTEXT_TIERS.map(tier => ({ ...tier }));
      view.auditEvents = fullState.auditEvents ?? [];
      break;
  }
  return view;
}

export function buildUiActionPayload(action, context = {}) {
  const task = context.task ?? {};
  const lane = context.lane ?? {};
  const tid = taskId(task) ?? lane.taskId ?? lane.ticketId ?? null;
  const grants = Array.isArray(context.grants) ? context.grants : [];
  const latestGrant = grants.filter((g) => String(g?.taskId ?? g?.ticketId ?? '') === String(tid)).at(-1)
    ?? context.grant
    ?? null;
  const grant = latestGrant;
  const lid = lane.laneId ?? lane.id ?? context.laneId ?? null;
  const rev = taskRevision(lane) ?? taskRevision(task) ?? null;
  const recommendedSlots = Array.isArray(task.recommendedSlots) && task.recommendedSlots.length > 0
    ? task.recommendedSlots
    : [
        { role: 'RESEARCHER', model: 'Gemini 4 Neon (High)', effort: 'high', workerCount: 1 },
        { role: 'LEAD_UI', model: 'gpt-6.2-sol', effort: 'xhigh', workerCount: 1 },
        { role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 },
        { role: 'TESTER', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 },
      ];
  switch (action) {
    case 'approveGrant':
      return {
        taskId: tid,
        ownerApprovalOlId: context.ownerApprovalOlId || 'OL-2026-11-26-A14',
        slots: recommendedSlots,
      };
    case 'dispatchLane': {
      const grantSlots = Array.isArray(grant?.slots) ? grant.slots : [];
      const slotPool = grantSlots.length > 0 ? grantSlots : recommendedSlots;
      const chosenSlot = slotPool.find((s) => s.role === 'EXECUTOR')
        || slotPool[0]
        || { role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 };
      const existingCount = Array.isArray(context.lanes)
        ? context.lanes.filter((l) => (l?.taskId ?? l?.ticketId) === tid).length
        : 0;
      return {
        taskId: tid,
        laneId: lid || `lane-${tid || 'task'}-${existingCount + 1}`,
        role: chosenSlot.role || 'EXECUTOR',
        model: chosenSlot.model || 'gpt-6.2-sol',
        effort: chosenSlot.effort || 'high',
        workerCount: Number.isInteger(chosenSlot.workerCount) ? chosenSlot.workerCount : 1,
      };
    }
    case 'mutateDiff':
      return {
        laneId: lid,
        newDiffSummary: context.newDiffSummary || `UI diff update ${Date.now()}`,
        actorSlotId: lane.activeSlotId || context.slotId || 'acc1-business',
      };
    case 'qaPass':
      return {
        laneId: lid,
        role: 'QA',
        domain: 'ui',
        actorId: context.actorId || 'qa-ui-reviewer',
        candidateRevision: rev,
        decision: 'PASS',
      };
    case 'ctoApprove':
      return {
        laneId: lid,
        role: 'CTO',
        domain: context.domain || 'ui',
        actorId: context.actorId || `cto-${context.domain || 'ui'}-reviewer`,
        candidateRevision: rev,
        decision: 'APPROVE',
      };
    case 'integrate':
      return {
        laneId: lid,
        expectedRevision: rev,
      };
    case 'switchAccount':
      return {
        targetWorkspace: context.slotId === 'acc1-business' ? 'PERSONAL' : 'BUSINESS',
      };
    case 'simulate429':
      return {
        laneId: lid ?? null,
      };
    case 'resetCooldown':
      return {
        workspaceType: context.workspaceType || 'ALL',
      };
    default:
      return { ...context };
  }
}

function taskId(task) {
  const id = task?.taskId ?? task?.ticketId ?? task?.id;
  return id == null ? null : String(id);
}

function taskTitle(task) {
  return task.title ?? task.name ?? task.prompt ?? taskId(task) ?? 'Cuộc chat';
}

function taskRevision(record) {
  const revision = record?.candidateRevision ?? record?.revisionId ?? record?.revision;
  return revision && typeof revision === 'object' ? revision.id ?? revision.revisionId : revision;
}


const MODES = [
  ['auto_orchestrate', 'Auto-Orchestrate'], ['plan_only', 'Plan Only'], ['workspace_write', 'Workspace Write'],
];
const EFFORTS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'XHigh']];
const FAST_MODES = [['auto_promo', 'Auto (Free Promo)'], ['always_on', 'Always ON'], ['off', 'OFF']];
const PROVIDERS = [['codex', 'Codex'], ['antigravity', 'Antigravity'], ['claude', 'Claude Code']];
const ROLES = ['Orchestrator', 'Researcher', 'Lead', 'Executor', 'Tester', 'CTO', 'Commenter'];
const LIVE_STATES = new Set(['RESERVED', 'RUNNING', 'START_UNKNOWN']);
const DONE_STATES = new Set(['EXITED', 'COMMITTED', 'FAILED_TO_START']);
const DEFAULT_PRESET = 'do-an-3-default';
const fallbackSlot = (provider, model, effort = 'high') => ({ provider, model, effort });
const neon = fallbackSlot('antigravity', 'gemini-4-neon');
const hydrogen = fallbackSlot('antigravity', 'gemini-4-hydrogen');
const sol = fallbackSlot('codex', 'gpt-6.2-sol');
const astra = fallbackSlot('codex', 'gpt-6.2-astra', 'medium');
const opus = fallbackSlot('claude', 'claude-opus-5.5');
const sonnet = fallbackSlot('claude', 'claude-sonnet-5.5');
const lead = { ...sol, effort: 'xhigh' };

function preset(label, ...slots) {
  return {
    label,
    roles: Object.fromEntries(slots.map((slot, i) => [ROLES[i].toUpperCase(), slot])),
  };
}

const FALLBACK_POLICY = {
  defaultPreset: DEFAULT_PRESET,
  providers: {
    antigravity: { models: {
      'gemini-4-neon': { label: 'Gemini 4 Neon', roles: ['ORCHESTRATOR', 'RESEARCHER', 'CTO'] },
      'gemini-4-argon': { label: 'Gemini 4 Argon', roles: ['ORCHESTRATOR', 'CTO'] },
      'gemini-4-hydrogen': { label: 'Gemini 4 Hydrogen', roles: ['COMMENTER'] },
      'gemini-4-carbon': { label: 'Gemini 4 Carbon', ownerLocked: true },
    } },
    codex: { models: {
      'gpt-6.2-sol': { label: 'GPT-6.2 Sol', roles: ['ORCHESTRATOR', 'LEAD', 'EXECUTOR', 'TESTER'] },
      'gpt-6.2-astra': { label: 'GPT-6.2 Astra', roles: ['ORCHESTRATOR', 'LEAD', 'CTO', 'TESTER'] },
    } },
    claude: { models: {
      'claude-opus-5.5': { label: 'Claude Opus 5.5', roles: ['ORCHESTRATOR', 'CTO'] },
      'claude-sonnet-5.5': { label: 'Claude Sonnet 5.5', roles: ['LEAD', 'EXECUTOR', 'TESTER'] },
    } },
  },
  presets: {
    [DEFAULT_PRESET]: preset('Do an 3 Default (Gemini + Codex)', neon, neon, lead, sol, sol, astra, hydrogen),
    'claude-codex-hybrid': preset('Claude Code + Codex Hybrid', opus, { ...opus, effort: 'medium' },
      lead, sol, sol, { ...opus, effort: 'medium' }),
    'all-codex': preset('All-Codex Team', astra, astra, lead, sol, sol, astra),
    'all-claude': preset('All-Claude Code Team', opus, { ...opus, effort: 'medium' },
      { ...opus, effort: 'medium' }, sonnet, sonnet, { ...opus, effort: 'medium' }),
  },
};

function h(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on') && typeof value === 'function') element.addEventListener(name.slice(2), value);
    else if (value !== false && value != null) element.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child == null) continue;
    if (child instanceof Node) element.append(child);
    else {
      const text = document.createTextNode('');
      text.textContent = String(child);
      element.append(text);
    }
  }
  return element;
}

const testId = value => ({ 'data-testid': value });
const row = (...children) => h('div', { class: 'row' }, children);
const muted = text => h('p', { class: 'muted' }, text);
const badge = text => h('span', { class: 'badge' }, text);
const button = (text, onclick, attrs = {}) => h('button', { type: 'button', onclick, ...attrs }, text);
const field = (text, input) => h('label', { class: 'field' }, text, input);
const options = selector => Object.entries(selector ?? {});
const endpoint = (pathname, query) => pathname + '?' + new URLSearchParams(query);

function select(label, choices, value, onchange, attrs = {}) {
  const input = h('select', { 'aria-label': label, onchange, ...attrs },
    choices.map(([id, text, disabled]) => h('option', { value: id, disabled }, text)));
  input.value = value;
  return input;
}

function submit(label, action, fields, attrs = {}) {
  const submitButton = h('button', { class: 'primary', type: 'submit' }, label);
  const error = h('p', { class: 'error', role: 'status', hidden: true });
  const form = h('form', { class: 'stack', ...attrs, onsubmit: async event => {
    event.preventDefault();
    if (submitButton.disabled) return;
    submitButton.disabled = true;
    error.hidden = true;
    try {
      await action(Object.fromEntries(new FormData(form)));
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally {
      submitButton.disabled = false;
    }
  } }, fields, error, submitButton);
  return form;
}

function vcsLabel(project) {
  return { plastic: 'Plastic', git: 'Git', none: 'Plain', plain: 'Plain' }[project?.vcsType] ?? 'Chưa xác định VCS';
}

function stackLabel(project) {
  return project?.stack && project.stack !== 'UNKNOWN' ? project.stack : 'Chưa xác định stack';
}

function table(headers, records) {
  return h('div', { class: 'table-scroll', tabindex: '0', 'aria-label': 'Bảng dữ liệu' },
    h('table', {}, h('thead', {}, h('tr', {}, headers.map(label => h('th', { scope: 'col' }, label)))),
      h('tbody', {}, records.map(record => h('tr', {}, record.map(cell => h('td', {}, cell)))))));
}

function usedPercent(window) {
  if (window?.usedPct === null) return null;
  if (Number.isFinite(window?.usedPct)) return window.usedPct;
  if (Number.isFinite(window?.remainingPct)) return 100 - window.remainingPct;
  return null;
}

function quotaWindow(label, sample) {
  const used = usedPercent(sample);
  const reset = sample?.resetAtUtc ?? sample?.resetsAtIso;
  return h('div', { class: 'quota-window' }, row(h('span', {}, label),
    h('span', { class: 'muted' }, used == null ? 'Chưa có số liệu live' : used + '% đã dùng')),
    used == null ? null : h('progress', { value: used, max: 100, 'aria-label': 'Quota ' + label }),
    reset && Number.isFinite(Date.parse(reset))
      ? h('p', { class: 'muted small' }, 'Reset ', h('time', { datetime: reset }, new Date(reset).toLocaleString('vi-VN')))
      : null);
}

function clientRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

// The server uses SHA-256 of the normalized project path as its project ID.
// This calculation also works on LAN HTTP, where Web Crypto digest is unavailable.
function sha256Hex(bytes) {
  const rounds = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const digest = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const data = new DataView(padded.buffer);
  data.setBigUint64(padded.length - 8, BigInt(bytes.length) * 8n);
  const schedule = new Uint32Array(64);
  const rotate = (word, bits) => (word >>> bits) | (word << (32 - bits));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) schedule[i] = data.getUint32(offset + i * 4);
    for (let i = 16; i < schedule.length; i++) {
      const x = schedule[i - 15];
      const y = schedule[i - 2];
      const sigma0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
      const sigma1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
      schedule[i] = schedule[i - 16] + sigma0 + schedule[i - 7] + sigma1;
    }
    let [a, b, c, d, e, f, g, h] = digest;
    for (let i = 0; i < schedule.length; i++) {
      const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const choose = (e & f) ^ (~e & g);
      const temp1 = h + sum1 + choose + rounds[i] + schedule[i];
      const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + sum0 + majority) >>> 0;
    }
    const block = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < digest.length; i++) digest[i] += block[i];
  }
  return Array.from(digest, word => word.toString(16).padStart(8, '0')).join('');
}

const CHAT_TURN = 'UI_CHAT_TURN';
const CHAT_REPLY = 'UI_CHAT_REPLY';
const CHAT_SAVED = 'Đã lưu tin nhắn vào phiên.';

function outgoingChatMessage(prompt) {
  const speaker = 'Bạn';
  const directive = /^\[orchestrator mode=([^\s]+) model=([^\s]*) effort=([^\s]+) fast=(on|off)\]\n/.exec(prompt);
  if (!directive) return { speaker, text: prompt };
  const [, mode, model, effort, fast] = directive;
  return { speaker, text: prompt.slice(directive[0].length),
    configuration: [mode, model, effort, 'fast=' + fast].join(' · ') };
}

function toggleSwitch(label, id) {
  const control = h('input', { type: 'checkbox', role: 'switch', disabled: true, ...testId(id) });
  return { control, label: h('label', { class: 'toggle-field' }, control, label) };
}

function qrGraphic({ size, pathData }) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  const side = size + 8;
  svg.setAttribute('class', 'remote-qr');
  svg.setAttribute('viewBox', '-4 -4 ' + side + ' ' + side);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Mã QR truy cập Agent Harness');
  svg.setAttribute('shape-rendering', 'crispEdges');
  const path = document.createElementNS(namespace, 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('d', pathData);
  svg.append(path);
  return svg;
}

function resizeComposer(prompt, handle, session) {
  const maxHeight = () => Math.max(56, Math.floor(window.innerHeight * .55));
  function setHeight(height) {
    const px = Math.max(56, Math.min(height, maxHeight()));
    prompt.style.height = px + 'px';
    handle.setAttribute('aria-valuemax', String(maxHeight()));
    handle.setAttribute('aria-valuenow', String(px));
    return px;
  }
  function grow() {
    prompt.style.height = '56px';
    const borders = prompt.offsetHeight - prompt.clientHeight;
    setHeight(Math.max(session.composerHeight ?? 56, prompt.scrollHeight + borders));
  }
  prompt.addEventListener('input', grow);
  handle.addEventListener('keydown', event => {
    const delta = { ArrowUp: 16, ArrowDown: -16 }[event.key];
    if (typeof delta !== 'number') return;
    event.preventDefault();
    session.composerHeight = setHeight(prompt.offsetHeight + delta);
  });
  let activeDrag;
  function beginDrag(event, pointer) {
    if (activeDrag || event.button !== 0 || pointer && !event.isPrimary) return;
    event.preventDefault();
    handle.focus();
    const { clientY, pointerId } = event;
    const start = prompt.offsetHeight;
    activeDrag = new AbortController();
    const options = { signal: activeDrag.signal };
    const matches = next => !pointer || next.pointerId === pointerId;
    function stop() {
      activeDrag.abort();
      activeDrag = null;
    }
    const finish = next => { if (matches(next)) stop(); };
    window.addEventListener(pointer ? 'pointermove' : 'mousemove', next => {
      if (matches(next) && prompt.isConnected) session.composerHeight = setHeight(start + clientY - next.clientY);
    }, options);
    window.addEventListener(pointer ? 'pointerup' : 'mouseup', finish, options);
    window.addEventListener('blur', stop, options);
    if (pointer) window.addEventListener('pointercancel', finish, options);
  }
  handle.addEventListener('pointerdown', event => beginDrag(event, true));
  handle.addEventListener('mousedown', event => beginDrag(event, false));
  return grow;
}

function newWorkspace() {
  return {
    session: { task: null, messages: [], draft: '' }, sessions: new Map(),
    network: null, workers: new Map(), conflicts: new Map(), steeringResults: new Set(),
    historyQuery: '', routing: null, mode: MODES[0][0], model: '', effort: 'high', fast: false,
  };
}

function mount(root) {
  let token = null;
  let state = {};
  let project = null;
  let workspaces = new Map();
  let workspace = newWorkspace();
  let policy = FALLBACK_POLICY;
  let accountPool;
  let panelName = null;
  let panelOpener = null;
  let panelLifetime;
  const notices = new Set();
  const deletingTasks = new Set();
  let mobileOpen = false;
  let ui;

  async function request(path, body, signal) {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(path, {
      headers, signal, cache: 'no-store', credentials: 'same-origin',
      method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok || data?.ok === false) {
      const messages = {
        INVALID_PROJECT_PATH: 'Không mở được thư mục. Kiểm tra đường dẫn dự án trên máy.',
        ERR_AUTH_DIR_NOT_ALLOWED: 'Chọn thư mục xác thực trong phạm vi đã cấu hình cho Harness.',
        ERR_PROFILE_ALREADY_EXISTS: 'Thư mục xác thực này đã có profile cho loại workspace đã chọn.',
        ERR_TASK_NOT_FOUND: 'Phiên này đã được xóa hoặc không còn tồn tại.',
        ERR_PICK_FOLDER_WINDOWS_REQUIRED: 'Hộp thoại chọn thư mục cần máy chủ Windows. Bạn vẫn có thể dán đường dẫn.',
        ERR_PICK_FOLDER_FAILED: 'Không mở được hộp thoại trên máy chủ Windows. Bạn vẫn có thể dán đường dẫn.',
        ERR_REMOTE_WEB_BIND_FAILED: 'Không mở được cổng Remote Access trên máy chủ.',
        ERR_INVALID_REMOTE_INSTANCE_NAME: 'Tên phiên chỉ được dùng chữ không dấu, số, dấu chấm, gạch dưới và gạch ngang.',
        ERR_KEEPAWAKE_SCRIPT_NOT_FOUND: 'Máy chủ chưa có SmartKeepAwake_Worker.ps1 trong thư mục Scripts.',
      };
      const error = new Error(Object.hasOwn(messages, data?.error)
        ? messages[data.error] : 'Yêu cầu chưa hoàn tất (HTTP ' + response.status + ').');
      error.code = data?.error;
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function renderLogin() {
    const password = h('input', {
      id: 'login-password', name: 'password', type: 'password', autocomplete: 'current-password', required: true,
    });
    const login = submit('Đăng nhập', async ({ password }) => {
      let auth;
      try {
        auth = await request('/api/auth/login', { username: 'owner', password, workspaceType: 'BUSINESS' });
      } catch (error) {
        throw new Error(error.code === 'UNAUTHORIZED' ? 'Khóa đăng nhập không hợp lệ.' : error.message);
      }
      token = auth.token;
      try {
        [state, policy] = await Promise.all([
          request('/api/state'), request('/api/model-policy').catch(() => FALLBACK_POLICY),
        ]);
      } catch (error) {
        token = null;
        throw error;
      }
      accountPool = { usage: new Map(), profiles: [], profileFast: new Map(), legacyUsage: null };
      mountShell();
      activateProject(normalizeProject(state.activeProject ?? state.projects?.[0]));
      void refreshProfiles().catch(() => {});
    }, [h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, 'H'),
      h('h1', {}, 'Agent Harness'), muted('Nhập khóa đăng nhập cục bộ để mở workspace.'), field('Khóa đăng nhập', password)],
    { id: 'login-form', class: 'login-card stack' });
    root.replaceChildren(h('main', { class: 'login-screen' }, login));
    password.focus();
  }

  async function logout() {
    const logoutRequest = request('/api/auth/logout', {}).catch(() => {});
    disconnectProject();
    closePanel(false);
    token = null;
    state = {};
    workspaces = new Map();
    workspace = newWorkspace();
    policy = FALLBACK_POLICY;
    accountPool = null;
    notices.clear();
    deletingTasks.clear();
    document.title = 'Agent Harness';
    renderLogin();
    await logoutRequest;
  }

  function mountShell() {
    const projects = h('section', { class: 'stack project-section', ...testId('sidebar-projects') });
    const historyList = h('ul', { class: 'thread-list' });
    const historySearch = h('input', {
      type: 'search', 'aria-label': 'Tìm đoạn chat', placeholder: 'Tìm đoạn chat…',
      oninput: event => { workspace.historyQuery = event.target.value; drawHistory(); },
      ...testId('chat-history-search'),
    });
    const history = h('section', { class: 'stack chat-history', 'aria-labelledby': 'chat-history-heading',
      ...testId('chat-history') }, h('h2', { id: 'chat-history-heading' }, 'Lịch sử đoạn chat'), historySearch, historyList);
    const accounts = h('div', { class: 'stack accounts' });
    const projectHeading = h('div', { class: 'project-heading' });
    const connection = h('span', { class: 'connection', role: 'status' }, 'Standby');
    const layers = h('div', { class: 'realtime' });
    const chat = h('section', { class: 'chat-stream', 'aria-label': 'Hội thoại', ...testId('chat-stream') });
    const composer = h('div', { class: 'composer-dock' });
    const panel = h('div', { class: 'panel-host' });
    const dev = button('Developer / Audit', event => openPanel('audit', event.currentTarget), {
      class: 'quiet', 'aria-expanded': 'false', ...testId('btn-toggle-dev-drawer'),
    });
    const accountsNav = button('Accounts & Usage', event => openPanel('usage', event.currentTarget),
      testId('nav-accounts-usage'));
    const sidebar = h('aside', { class: 'sidebar', id: 'workspace-sidebar' },
      h('div', { class: 'sidebar-top stack' },
        h('div', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, 'H'), 'Agent Harness'),
        button('+ New Session', () => startSession(), { class: 'new-session', ...testId('btn-new-session') }),
        history,
        projects,
        h('nav', { class: 'sidebar-nav', 'aria-label': 'Workspace' },
          accountsNav,
          button('Rules & Skills', event => openPanel('rules', event.currentTarget), testId('nav-rules-skills')),
          button('Automation & Remote', event => openPanel('remote', event.currentTarget), testId('nav-automation-remote')),
          button('Role Routing Matrix', event => openPanel('routing', event.currentTarget), testId('nav-role-routing')))),
      h('footer', { class: 'sidebar-footer stack' },
        h('details', { ...testId('account-quota-panel'), open: true },
          h('summary', {}, 'Account & Quota'), accounts),
        h('div', { class: 'sidebar-footer-actions' }, dev, button('Đăng xuất', logout, { class: 'quiet' }))));
    const mobileButton = button('Workspace', () => setMobile(!mobileOpen), {
      class: 'mobile-switch', 'aria-expanded': 'false', 'aria-controls': 'workspace-sidebar',
    });
    const shell = h('div', { class: 'shell', onkeydown: event => {
      if (event.key === 'Escape' && panelName) closePanel();
      else if (event.key === 'Escape' && mobileOpen) setMobile(false);
    } }, sidebar, h('main', { class: 'chat-workspace' },
      h('header', { class: 'workspace-top' }, mobileButton, projectHeading, connection), layers, chat, composer, panel));
    ui = { shell, projects, historyList, historySearch, accounts, accountsNav, projectHeading,
      connection, layers, chat, composer, panel, dev, mobileButton };
    root.replaceChildren(shell);
    setMobile(false);
  }

  function setMobile(open) {
    mobileOpen = open;
    ui.shell.classList.toggle('mobile-open', open);
    ui.mobileButton.setAttribute('aria-expanded', String(open));
  }

  function tasksForProject(tasks = state.tasks ?? []) {
    if (!project) return [];
    return tasks.filter(task => projectMatches(project, task.projectPath ?? task.projectContext?.projectPath));
  }

  function cacheTask(task) {
    state.tasks = [...(state.tasks ?? []).filter(item => taskId(item) !== taskId(task)), task];
  }

  function drawProjects() {
    const projects = (state.projects ?? []).map(normalizeProject).filter(Boolean);
    const active = projectKey(project);
    ui.projects.replaceChildren(h('h2', { class: 'section-label' }, 'Workspace / Projects'),
      button('+ Open Project', event => openPanel('project', event.currentTarget), { class: 'outline' }),
      h('ul', { class: 'project-list' }, projects.map(item => {
        const selected = projectKey(item) === active;
        return h('li', {},
          button(item.projectName, () => {
            if (!selected) activateProject(item);
            setMobile(false);
          }, { class: 'project-button', 'aria-pressed': String(selected) }),
          h('div', { class: 'project-badges' }, badge(vcsLabel(item)), badge(stackLabel(item))));
      })));
  }

  function drawHistory() {
    const target = workspace;
    const query = target.historyQuery.trim().toLocaleLowerCase('vi');
    const tasks = tasksForProject().filter(task => taskId(task) && task.status !== 'DISCARDED' &&
      [taskTitle(task), task.status].some(value => String(value).toLocaleLowerCase('vi').includes(query))).toReversed();
    ui.historyList.replaceChildren(...tasks.map(task => {
      const id = taskId(task);
      const open = button('', () => startSession(task), {
        class: 'thread-button', 'aria-current': String(taskId(target.session.task) === id),
      });
      open.append(h('span', {}, taskTitle(task)),
        h('span', { class: 'thread-meta' }, task.status || 'Chưa rõ trạng thái',
          task.createdAt && Number.isFinite(Date.parse(task.createdAt))
            ? [' · ', h('time', { datetime: task.createdAt }, new Date(task.createdAt).toLocaleString('vi-VN'))] : null));
      const error = h('p', { class: 'error', role: 'status' });
      const confirm = h('div', { class: 'row thread-confirm', hidden: true });
      const remove = button('Xóa', () => {
        error.textContent = '';
        confirm.hidden = false;
        remove.hidden = true;
        approve.focus();
      }, { class: 'quiet thread-delete', 'aria-label': 'Xóa ' + taskTitle(task), disabled: deletingTasks.has(id) });
      const approve = button('Xóa phiên', async () => {
        if (deletingTasks.has(id)) return;
        if (target.sessions.get(id)?.sending) {
          error.textContent = 'Đợi yêu cầu gửi tin nhắn hoàn tất trước khi xóa phiên.';
          return;
        }
        const loginToken = token;
        deletingTasks.add(id);
        approve.disabled = cancel.disabled = true;
        error.textContent = '';
        try {
          const result = await request('/api/tasks/delete', { taskId: id });
          if (token !== loginToken) return;
          if (!result.deleted) throw new Error('Máy chủ chưa xác nhận đã xóa phiên.');
          state.tasks = (state.tasks ?? []).filter(item => taskId(item) !== id);
          state.messages = (state.messages ?? []).filter(message => message.taskId !== id);
          target.sessions.delete(id);
          for (const [key, worker] of target.workers) {
            if (worker.taskId === id) target.workers.delete(key);
          }
          for (const [key, conflict] of target.conflicts) {
            if (conflict.taskId === id) target.conflicts.delete(key);
          }
          if (taskId(target.session.task) === id) {
            target.session = { task: null, messages: [], draft: '' };
            if (workspace === target) { drawChat(); drawComposer(); }
          }
          if (workspace === target) {
            drawHistory();
            drawRealtime();
            ui.historySearch.focus();
          }
          if (panelName === 'remote') ui.refreshVoiceQueue?.();
        } catch (failure) {
          error.textContent = failure.status === 409
            ? 'Không thể xóa phiên đã tích hợp, đã lưu trữ hoặc còn worker đang chạy (409).' : failure.message;
        } finally {
          approve.disabled = cancel.disabled = false;
          if (token === loginToken) {
            deletingTasks.delete(id);
            for (const entry of ui.historyList.querySelectorAll('.thread-entry')) {
              if (entry.dataset.taskId === id) entry.querySelector('.thread-delete').disabled = false;
            }
          }
        }
      });
      const cancel = button('Giữ phiên', () => { confirm.hidden = true; remove.hidden = false; remove.focus(); });
      confirm.append(approve, cancel);
      return h('li', { class: 'thread-entry', 'data-task-id': id }, open, remove, confirm, error);
    }));
    if (!tasks.length) ui.historyList.append(h('li', { class: 'muted small' },
      query ? 'Không tìm thấy đoạn chat.' : 'Chưa có đoạn chat trong dự án.'));
  }

  function activateProject(next) {
    disconnectProject();
    closePanel(false);
    project = next;
    const key = projectKey(next);
    if (!workspaces.has(key)) workspaces.set(key, newWorkspace());
    workspace = workspaces.get(key);
    ui.projectHeading.replaceChildren(h('h1', {}, project?.projectName ?? 'Workspace'),
      project?.projectPath ? h('p', { class: 'path', title: project.projectPath }, project.projectPath) : null,
      project ? row(badge(vcsLabel(project)), badge(stackLabel(project)), badge('Rules · Skills')) : null);
    drawProjects();
    ui.historySearch.value = workspace.historyQuery;
    drawHistory();
    drawAccounts();
    drawComposer();
    drawChat();
    drawRealtime();
    void connectProject();
  }

  function startSession(task = null) {
    if (task) {
      const id = taskId(task);
      if (!workspace.sessions.has(id)) {
        const original = outgoingChatMessage(task.prompt ?? taskTitle(task));
        const status = original.configuration ? 'Đã tạo công việc · ' : 'Trạng thái phiên · ';
        const messages = [original, { speaker: 'Orchestrator', text: status + task.status }];
        // The state endpoint returns mailbox rows in insertion order.
        for (const message of state.messages ?? []) {
          if (message.taskId !== id || message.laneId != null) continue;
          if (message.msgType === CHAT_TURN && message.fromActor === 'OWNER' && message.toActor === 'ORCHESTRATOR') {
            messages.push(outgoingChatMessage(message.body));
            if (message.dataPayload?.route === 'mailbox') messages.push({ speaker: 'Orchestrator', text: CHAT_SAVED });
          } else if (message.msgType === CHAT_REPLY && message.fromActor === 'ORCHESTRATOR' && message.toActor === 'OWNER') {
            messages.push({ speaker: 'Orchestrator', text: message.body });
          }
        }
        workspace.sessions.set(id, { task, messages, draft: '' });
      }
      workspace.session = workspace.sessions.get(id);
    } else {
      workspace.session = { task: null, messages: [], draft: '' };
      workspace.workers = new Map([...workspace.workers].filter(([, run]) => LIVE_STATES.has(run.state)));
    }
    drawHistory();
    drawChat();
    drawRealtime();
    drawComposer();
    setMobile(false);
    ui.composer.querySelector('textarea')?.focus();
  }


  function modelsFor(role, providerId = null, currentModel = '') {
    const presetModels = new Set(Object.values(policy.presets).map(preset => preset.roles?.[role]?.model));
    return options(policy.providers).flatMap(([provider, info]) =>
      options(info.models).filter(([id, model]) =>
        (!providerId || providerId === provider) &&
        (model.ownerLocked || model.roles?.includes(role) || presetModels.has(id) || id === currentModel))
        .map(([id, model]) => ({ id, provider, ...model })));
  }

  function modelChoices(models) {
    return models.map(model => [
      model.id, model.label + (model.ownerLocked ? ' · OWNER-LOCKED' : ''), model.ownerLocked,
    ]);
  }

  function drawComposer() {
    const selected = workspace;
    const session = selected.session;
    const available = modelsFor('ORCHESTRATOR');
    const suggested = (selected.routing?.roles ?? policy.presets[policy.defaultPreset]?.roles)?.ORCHESTRATOR;
    if (!available.some(model => model.id === selected.model && !model.ownerLocked)) {
      selected.model = suggested?.model ?? available.find(model => !model.ownerLocked)?.id ?? '';
    }
    const prompt = h('textarea', {
      name: 'prompt', id: 'composer-prompt', rows: '2', placeholder: 'Nhắn cho Orchestrator…',
      'aria-label': 'Nhắn cho Orchestrator', oninput: event => { session.draft = event.target.value; },
      onkeydown: event => {
        if (event.key === 'Enter' && event.ctrlKey && !event.isComposing) {
          event.preventDefault();
          event.target.form.requestSubmit();
        }
      },
    });
    const handle = h('div', { class: 'composer-resizer', tabindex: '0', role: 'separator',
      'aria-orientation': 'horizontal', 'aria-controls': 'composer-prompt', 'aria-valuemin': '56',
      'aria-label': 'Điều chỉnh chiều cao ô chat' });
    prompt.value = session.draft;
    const fast = button('⚡ Fast', () => {
      selected.fast = !selected.fast;
      syncFast();
    }, { class: 'fast-toggle', ...testId('composer-fast-toggle') });
    function syncFast() {
      const codex = available.find(model => model.id === selected.model)?.provider === 'codex';
      fast.hidden = !codex;
      fast.disabled = !codex;
      fast.setAttribute('aria-pressed', String(codex && selected.fast));
    }
    syncFast();
    const model = select('Orchestrator Model', modelChoices(available), selected.model, event => {
      selected.model = event.target.value;
      syncFast();
    }, testId('composer-model'));
    const effort = select('Effort', EFFORTS, selected.effort,
      event => { selected.effort = event.target.value; }, testId('composer-effort'));
    const mode = select('Mode', MODES, selected.mode,
      event => { selected.mode = event.target.value; }, testId('composer-mode'));
    const send = h('button', {
      type: 'submit', class: 'primary send', disabled: Boolean(session.sending), ...testId('btn-send-chat'),
    }, 'Gửi', h('span', { 'aria-hidden': 'true' }, ' ↑'));
    const form = h('form', { class: 'composer', ...testId('chat-composer'), onsubmit: event => {
      event.preventDefault();
      const text = prompt.value.trim();
      if (!text || session.sending) return;
      session.draft = prompt.value = '';
      grow();
      session.sending = send.disabled = true;
      void sendChat(selected, session, project, text).finally(() => {
        session.sending = send.disabled = false;
        if (workspace === selected && workspace.session === session) {
          const currentSend = ui.composer.querySelector('button[type=submit]');
          if (currentSend) currentSend.disabled = false;
        }
      });
    } }, handle, prompt, h('div', { class: 'composer-controls' },
      field('Mode', mode), h('div', { class: 'composer-models' },
        field('Orchestrator Model', model), field('Effort', effort), fast, send)));
    ui.composer.replaceChildren(form, h('p', { class: 'composer-footnote' }, 'Ctrl+Enter để gửi.'));
    const grow = resizeComposer(prompt, handle, session);
    grow();
  }

  function drawChat(scrollToBottom = true) {
    const session = workspace.session;
    const initial = !session.messages.length;
    const view = initial ? h('div', { class: 'chat-empty' },
      h('div', { class: 'chat-glyph', 'aria-hidden': 'true' }, '◇'),
      h('h2', {}, 'Chúng ta xây gì tiếp theo?'),
      muted('Mô tả một việc bạn muốn Orchestrator xử lý trong workspace.'),
      h('div', { class: 'suggestions' }, [
        'Khảo sát cấu trúc dự án', 'Lập kế hoạch cho tính năng mới', 'Tóm tắt công việc đang chạy',
      ].map(text => button(text, () => {
        const input = ui.composer.querySelector('textarea');
        input.value = text;
        input.dispatchEvent(new Event('input'));
        input.focus();
      })))) : h('div', { class: 'messages', role: 'log', 'aria-label': 'Tin nhắn' },
      session.messages.map(({ speaker, text, configuration }) =>
        h('article', { class: speaker === 'Bạn' ? 'message outgoing' : 'message' },
          h('h3', {}, speaker), h('p', {}, text), configuration && badge(configuration))));
    ui.chat.replaceChildren(view);
    if (scrollToBottom && !initial) ui.chat.scrollTop = ui.chat.scrollHeight;
  }

  function applySteering(target, event) {
    if (!event?.steeringId) return;
    if (event.kind === 'SCOPE_CONFLICT' && event.state === 'AWAITING_OWNER' && !event.decision) {
      target.conflicts.set(event.steeringId, event);
    } else {
      target.conflicts.delete(event.steeringId);
    }
  }

  async function saveChatMessage(loginToken, fields) {
    const { message } = await request('/api/mailbox/send', fields);
    if (token !== loginToken) return null;
    state.messages ??= [];
    state.messages.push(message);
    return message;
  }

  async function sendChat(target, session, selectedProject, text) {
    const loginToken = token;
    const { mode, model, effort, fast: fastEnabled } = target;
    const selectedProvider = modelsFor('ORCHESTRATOR').find(item => item.id === model)?.provider;
    const effectiveFast = selectedProvider === 'codex' && fastEnabled;
    const fast = effectiveFast ? 'on' : 'off';
    const directive = `[orchestrator mode=${mode} model=${model} effort=${effort} fast=${fast}]\n${text}`;
    session.messages.push(outgoingChatMessage(directive));
    drawChat();
    let savedTurn;
    let outcome;
    try {
      const status = target.network?.status;
      if (session.task) {
        const id = taskId(session.task);
        const steering = status?.supervisorState === 'ACTIVE';
        savedTurn = await saveChatMessage(loginToken, {
          taskId: id, msgType: CHAT_TURN, fromActor: 'OWNER', toActor: 'ORCHESTRATOR', body: directive,
          dataPayload: { route: steering ? 'steering' : 'mailbox' },
        });
        if (!savedTurn) return;
        if (steering) {
          const result = await request('/api/steering', {
            orchestratorGeneration: status.orchestratorGeneration, requestId: clientRequestId(),
            taskId: id, body: directive, kind: 'NEXT_STEP',
          });
          if (token !== loginToken) return;
          for (const item of result.steering ?? []) applySteering(target, item);
          applySteering(target, result);
          outcome = result.warning ?? (result.state === 'PENDING' || result.state === 'WAITING_WORKERS'
            ? 'Đã xếp yêu cầu vào hàng đợi. Worker hiện tại tiếp tục chạy.' : 'Đã chuyển yêu cầu điều chỉnh.');
          const reply = await saveChatMessage(loginToken, {
            taskId: id, replyTo: savedTurn.msgId, msgType: CHAT_REPLY, fromActor: 'ORCHESTRATOR', toActor: 'OWNER',
            body: outcome,
          });
          if (!reply) return;
        } else {
          outcome = CHAT_SAVED;
        }
      } else {
        const result = await request('/api/tasks', {
          clientRequestId: clientRequestId(), title: text.slice(0, 90), prompt: directive,
          taskType: 'UI_ONLY', projectPath: selectedProject?.projectPath ?? null,
        });
        if (token !== loginToken) return;
        session.task = result.task;
        target.sessions.set(taskId(result.task), session);
        cacheTask(result.task);
        if (workspace === target) drawHistory();
        outcome = 'Đã tạo công việc · ' + result.task.status;
      }
      session.messages.push({ speaker: 'Orchestrator', text: outcome });
    } catch (error) {
      if (token !== loginToken) return;
      const feedback = outcome ? outcome + ' Chưa lưu được phản hồi. ' + error.message
        : savedTurn ? 'Đã lưu tin nhắn vào phiên, nhưng chưa chuyển được yêu cầu điều chỉnh. ' + error.message
          : error.message + ' Bạn có thể gửi lại.';
      session.messages.push({ speaker: 'Orchestrator', text: feedback });
    }
    if (workspace === target) {
      if (workspace.session === session) drawChat();
      drawRealtime();
    }
  }

  function drawRealtime() {
    const network = workspace.network;
    const target = workspace;
    const live = [...target.workers.values()].filter(run => LIVE_STATES.has(run.state));
    const completed = [...target.workers.values()].filter(run => DONE_STATES.has(run.state));
    const strip = live.length || completed.length ? h('section', {
      class: 'lanes-strip', 'aria-label': 'Lanes Realtime', ...testId('lanes-realtime-strip'),
    }, live.length ? row(h('strong', {}, 'Lanes Realtime'), live.map(run =>
      h('span', { class: 'worker' }, run.laneId + ' · ' + run.state))) : h('p', {
      class: 'lanes-summary', ...testId('lanes-realtime-summary'),
    }, 'Lanes Realtime · ' + completed.length + ' worker đã kết thúc · ' + completed.at(-1).state)) : null;
    const conflict = target.conflicts.values().next().value;
    function resolve(label, decision, id) {
      return button(label, async () => {
        network.resolving = conflict.steeringId;
        network.decisionError = '';
        drawRealtime();
        try {
          const result = await request('/api/steering/resolve', {
            orchestratorGeneration: network.status?.orchestratorGeneration ?? conflict.generation,
            steeringId: conflict.steeringId, decision,
          }, network.controller.signal);
          applySteering(target, result);
          const session = target.sessions.get(conflict.taskId);
          session?.messages.push({ speaker: 'Orchestrator', text: 'Đã ghi nhận quyết định · ' + label });
          if (workspace === target && target.session === session) drawChat();
        } catch (error) {
          network.decisionError = error.message;
        } finally {
          network.resolving = null;
          if (workspace === target && target.network === network) drawRealtime();
        }
      }, { disabled: !network || network.resolving === conflict.steeringId, ...testId(id) });
    }
    const banner = conflict ? h('section', { class: 'conflict-banner', ...testId('scope-conflict-banner') },
      h('p', { role: 'status' }, 'SCOPE_CONFLICT · ',
        network?.decisionError || conflict.warning || 'Hướng mới xung đột với worker đang chạy.'),
      row(resolve('Dừng worker & áp hướng mới', 'STOP_AND_APPLY', 'btn-conflict-stop'),
        resolve('Để chạy xong rồi vá', 'FINISH_THEN_PATCH', 'btn-conflict-finish'))) : null;
    ui.layers.replaceChildren(...[strip, banner].filter(Boolean));
  }

  function setLive(live) {
    ui.connection.textContent = live ? 'Live' : 'Standby';
    ui.connection.classList.toggle('is-live', live);
  }

  function notifyTab(kind, id) {
    const key = kind + ':' + id;
    if (!id || notices.has(key)) return;
    notices.add(key);
    document.title = '(' + notices.size + ') ' + kind + ' · Agent Harness';
  }

  function disconnectProject() {
    workspace.network?.controller.abort();
    workspace.network = null;
    if (ui?.shell.isConnected) setLive(false);
  }

  async function connectProject() {
    if (!project?.projectPath || !policy.projectId || workspace.network) return;
    const target = workspace;
    const path = project.projectPath;
    const windowsPath = /^(?:[a-z]:\\|\\\\)/i.test(path);
    const rootKey = windowsPath ? path.toLowerCase() : path;
    const projectId = sha256Hex(new TextEncoder().encode(rootKey));
    if (!token || projectId !== policy.projectId) return;

    const controller = new AbortController();
    const network = { controller, projectId, cursor: '', status: null };
    target.network = network;
    const query = { projectId };
    const refreshStatus = async () => {
      const data = await request(endpoint('/api/orchestration/status', query), undefined, controller.signal);
      if (workspace !== target || target.network !== network) return;
      network.status = data;
      const previous = target.workers;
      target.workers = new Map(data.workers.filter(run => previous.has(run.runId) || LIVE_STATES.has(run.state))
        .map(run => [run.runId, run]));
      target.conflicts.clear();
      data.steering.forEach(item => applySteering(target, item));
      for (const item of data.readySteering ?? []) {
        const session = target.sessions.get(item.taskId);
        if (!target.steeringResults.has(item.steeringId) && session) {
          target.steeringResults.add(item.steeringId);
          session.messages.push({ speaker: 'Orchestrator', text: 'Đã tiếp nhận hướng điều chỉnh.' });
          if (target.session === session) drawChat();
        }
      }
      drawRealtime();
    };

    async function onEvent(type, data) {
      if (type.startsWith('worker-')) {
        target.workers.set(data.runId, data);
        drawRealtime();
        if (DONE_STATES.has(data.state)) {
          notifyTab('Worker đã kết thúc', data.runId);
          await refreshStatus();
        }
      } else if (type === 'steering-routed' || type === 'steering-resolved') {
        applySteering(target, data);
        if (type === 'steering-routed' && target.conflicts.has(data.steeringId)) {
          notifyTab('SCOPE_CONFLICT', data.steeringId);
        }
        drawRealtime();
        if (data.state === 'READY' || data.state === 'PENDING' &&
          ![...target.workers.values()].some(run => run.taskId === data.taskId && LIVE_STATES.has(run.state))) {
          await refreshStatus();
        }
      } else if (type === 'orchestrator-state') {
        network.status = data;
      } else if (type === 'profile-usage') {
        accountPool.usage.set(data.profileId, data);
        drawAccounts();
      } else if (type === 'profile-registered') {
        cacheProfile(data);
        drawAccounts();
      } else if (type === 'resync-required') {
        await Promise.all([refreshProfiles().catch(() => {}), refreshStatus()]);
      }
    }

    let backoff = 300;
    while (!controller.signal.aborted) {
      try {
        const headers = { Authorization: 'Bearer ' + token, Accept: 'text/event-stream' };
        if (network.cursor) headers['Last-Event-ID'] = network.cursor;
        const response = await fetch(endpoint('/api/events/stream', query), { headers, signal: controller.signal });
        if (controller.signal.aborted) break;
        if (response.status === 503 || response.status === 403 || response.status === 401) {
          const error = await response.json().catch(() => ({}));
          if (error.error === 'ERR_M32_NOT_CONFIGURED' || response.status !== 503) break;
        }
        if (!response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
          await response.body?.cancel();
          throw new Error('Luồng sự kiện tạm thời gián đoạn.');
        }
        setLive(true);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        try {
          if (!network.cursor) await refreshStatus();
          while (!controller.signal.aborted) {
            const chunk = await reader.read();
            if (chunk.done) break;
            backoff = 300;
            buffer += decoder.decode(chunk.value, { stream: true });
            let boundary;
            while ((boundary = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, boundary).split('\n');
              buffer = buffer.slice(boundary + 2);
              if (controller.signal.aborted) break;
              const type = frame.find(line => line.startsWith('event: '))?.slice(7);
              const payload = frame.filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
              const cursor = frame.find(line => line.startsWith('id: '))?.slice(4);
              if (type && payload) await onEvent(type, JSON.parse(payload));
              if (cursor) network.cursor = cursor;
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      } catch {
        if (controller.signal.aborted) break;
      }
      if (!controller.signal.aborted) {
        setLive(false);
        await new Promise(resolve => {
          function finish() {
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', finish);
            resolve();
          }
          const timer = setTimeout(finish, backoff);
          controller.signal.addEventListener('abort', finish, { once: true });
        });
        backoff = Math.min(backoff * 2, 4000);
      }
    }
    if (target.network === network && workspace === target) {
      setLive(false);
      target.network = null;
      drawAccounts();
    }
  }

  function cacheProfile(profile) {
    accountPool.profiles = [...accountPool.profiles.filter(item => item.profileId !== profile.profileId), profile];
  }

  async function refreshProfiles() {
    const target = accountPool;
    if (!policy.projectId) return;
    const data = await request(endpoint('/api/account-profiles', { projectId: policy.projectId }));
    if (target !== accountPool) return;
    const current = new Set(target.profiles.map(profile => profile.profileId));
    target.profiles = [...target.profiles, ...data.profiles.filter(profile => !current.has(profile.profileId))];
    drawAccounts();
  }

  function profileFastSelector(profile, attrs = {}) {
    const target = accountPool;
    const saved = profile.fastMode ?? profile.defaultFastMode ?? 'auto_promo';
    const preference = h('p', { class: 'muted small', hidden: !target.profileFast.has(profile.profileId) },
      'Lựa chọn trong phiên · Profile đã lưu ' + (FAST_MODES.find(([id]) => id === saved)?.[1] ?? saved));
    return [field('⚡ Fast 1.5x', select('⚡ Fast 1.5x · ' + profile.profileId, FAST_MODES,
      target.profileFast.get(profile.profileId) ?? saved, event => {
        if (event.target.value === saved) target.profileFast.delete(profile.profileId);
        else target.profileFast.set(profile.profileId, event.target.value);
        preference.hidden = !target.profileFast.has(profile.profileId);
      }, attrs)), preference];
  }

  function drawAccounts() {
    const target = accountPool;
    const projectId = policy.projectId;
    const profiles = target.profiles;
    const legacy = target.legacyUsage?.codex?.liveProbe;
    const legacyWindows = [legacy?.primaryWindow, legacy?.secondaryWindow];
    const forMinutes = minutes => legacy?.liveVerified
      ? legacyWindows.find(window => window?.windowDurationMins === minutes) : null;
    const refresh = button('Làm mới', async () => {
      refresh.disabled = true;
      feedback.textContent = '';
      try {
        if (projectId && profiles.length) {
          const updates = await Promise.allSettled(profiles.map(profile => request(endpoint('/api/account-profiles/usage',
            { projectId, profileId: profile.profileId }))));
          if (accountPool !== target) return;
          updates.forEach((update, i) => target.usage.set(profiles[i].profileId,
            update.status === 'fulfilled' ? update.value : null));
        } else {
          target.legacyUsage = await request('/api/usage');
        }
        if (accountPool === target) drawAccounts();
      } catch (error) {
        target.legacyUsage = null;
        if (accountPool === target && feedback.isConnected) feedback.textContent = error.message;
      } finally {
        refresh.disabled = false;
      }
    });
    const feedback = h('p', { class: 'muted', role: 'status' });
    const cards = profiles.map(profile => {
      const sample = target.usage.get(profile.profileId);
      return h('article', { class: 'account-card' }, h('strong', {}, profile.profileId),
        muted((PROVIDERS.find(([id]) => id === profile.provider)?.[1] ?? profile.provider) + ' · ' + profile.workspaceType),
        quotaWindow('5h', sample?.windows?.['5h']), quotaWindow('7d', sample?.windows?.['7d']),
        profile.provider === 'codex' ? profileFastSelector(profile, testId('profile-fast-mode')) : null);
    });
    ui.accounts.replaceChildren(row(button('+ Add account', event => openPanel('account', event.currentTarget),
      { disabled: !projectId, ...testId('btn-add-account') }), refresh), feedback,
      ...(cards.length ? cards : [h('article', { class: 'account-card' },
        h('strong', {}, 'Quota cục bộ'),
        quotaWindow('5h', forMinutes(300)), quotaWindow('7d', forMinutes(10080)))]));
  }

  function drawAccountsUsage(body) {
    const groups = h('div', { class: 'stack', ...testId('discovered-accounts') });
    const feedback = h('p', { class: 'muted', role: 'status' });
    const signal = panelLifetime.signal;
    const refresh = button('Làm mới tất cả', () => load(true), testId('refresh-discovered-accounts'));
    body.append(row(button('+ Add account', event => openPanel('account', event.currentTarget), {
      class: 'primary', disabled: !policy.projectId, ...testId('btn-usage-add-account'),
    }), refresh), feedback, groups);

    function card(account) {
      const fast = account.supportsFastMode
        ? account.profileId ? profileFastSelector(account) : badge('⚡ Fast 1.5x')
        : null;
      return h('article', { class: 'account-card' },
        h('strong', {}, account.profileId ?? account.workspaceName ?? account.agentName),
        account.emailMasked ? muted(account.emailMasked) : null,
        row(h('span', { class: 'badge account-source' }, account.source),
          badge(account.workspaceType === 'BUSINESS' || account.workspaceType === 'PERSONAL'
            ? account.workspaceType : 'Chưa rõ workspace'),
          account.status ? badge(account.status) : null),
        quotaWindow('5h', account.windows?.['5h']), quotaWindow('7d', account.windows?.['7d']), fast);
    }

    async function load(forceRefresh = false) {
      refresh.disabled = true;
      feedback.textContent = 'Đang đọc tài khoản và số liệu sử dụng…';
      try {
        const route = '/api/accounts/discovered' + (forceRefresh ? '?refresh=1' : '');
        const data = await request(route, undefined, signal);
        groups.replaceChildren(...data.agents.map(agent =>
          h('section', { class: 'panel-card stack', 'data-provider': agent.provider },
            h('h3', {}, agent.agentName ?? agent.provider),
            h('div', { class: 'usage-grid' }, [...agent.discoveredAccounts, ...agent.registeredProfiles].map(card)))));
        feedback.textContent = data.agents.length ? '' : 'Chưa có Agent.';
      } catch (error) {
        if (!signal.aborted) feedback.textContent = error.message;
      } finally {
        refresh.disabled = false;
      }
    }
    void load();
  }

  function closePanel(restoreFocus = true) {
    if (!panelName) return;
    panelLifetime.abort();
    panelName = null;
    ui.refreshVoiceQueue = null;
    ui.dev.setAttribute('aria-expanded', 'false');
    panelOpener?.setAttribute('aria-expanded', 'false');
    ui.panel.replaceChildren();
    if (restoreFocus) {
      if (ui.mobileButton.offsetWidth) ui.mobileButton.focus();
      else if (panelOpener?.isConnected) panelOpener.focus();
      else ui.accountsNav.focus();
    }
    panelOpener = null;
  }

  function openPanel(name, opener) {
    if (name === panelName) {
      closePanel();
      return;
    }
    closePanel(false);
    panelName = name;
    panelLifetime = new AbortController();
    panelOpener = opener;
    setMobile(false);
    opener.setAttribute('aria-expanded', 'true');
    const titles = {
      project: 'Open Project', rules: 'Rules & Skills', remote: 'Automation & Remote', usage: 'Accounts & Usage',
      routing: 'Role Routing Matrix', account: 'Add account', audit: 'Developer / Audit',
    };
    const body = h('div', { class: 'panel-body stack' });
    const close = button('Đóng', () => closePanel(), { class: 'quiet' });
    ui.panel.replaceChildren(h('section', {
      class: name === 'usage' ? 'panel panel-accounts' : 'panel',
      role: 'region', 'aria-label': titles[name], ...(name === 'audit' ? testId('dev-audit-drawer') : {}),
    }, h('header', { class: 'panel-heading' }, h('h2', {}, titles[name]), close), body));
    const renderPanel = {
      project: drawOpenProject, rules: drawRules, remote: drawRemote, usage: drawAccountsUsage,
      routing: drawRouting, account: drawAddAccount, audit: drawAudit,
    }[name];
    renderPanel(body);
    (body.querySelector('input,select,textarea') ?? close).focus();
  }

  function drawOpenProject(body) {
    const pathInput = h('input', { name: 'projectPath', required: true, spellcheck: 'false',
      placeholder: 'Đường dẫn thư mục trên máy', ...testId('project-path') });
    body.append(submit('Mở dự án', async ({ projectPath }) => {
      const loginToken = token;
      const result = await request('/api/projects/open', { projectPath: projectPath.trim() });
      if (token !== loginToken || !body.isConnected) return;
      const opened = normalizeProject(result.project);
      state.projects = [...(state.projects ?? []).filter(item => projectKey(item) !== projectKey(opened)), opened];
      activateProject(opened);
    }, folderField('Đường dẫn dự án', 'Chọn thư mục trên Windows...', pathInput, 'browse-project'),
    testId('form-open-project')));
  }

  function folderField(label, browseLabel, input, id) {
    const feedback = h('p', { class: 'error', role: 'status' });
    const signal = panelLifetime.signal;
    const browse = button(browseLabel, async () => {
      browse.disabled = true;
      feedback.textContent = '';
      try {
        const result = await request('/api/system/pick-folder', { title: label }, signal);
        if (!signal.aborted && result.cancelled === false && result.path) {
          input.value = result.path;
          input.focus();
        }
      } catch (error) {
        if (!signal.aborted) feedback.textContent = error.message;
      } finally {
        browse.disabled = false;
      }
    }, { class: 'outline', ...testId(id) });
    return [field(label, input), browse, feedback];
  }

  function drawRules(body) {
    if (!project?.projectPath) {
      body.append(muted('Chọn một dự án để xem tệp cấu hình.'));
      return;
    }
    const projectPath = project.projectPath;
    const signal = panelLifetime.signal;
    const inheritance = toggleSwitch('Kế thừa Harness Global Core', 'rules-inheritance');
    const status = h('p', { class: 'error', role: 'status' });
    const content = h('div', { class: 'stack', ...testId('rules-merge') }, muted('Đang đọc luật và kỹ năng…'));
    body.append(inheritance.label, status, content);

    function group(title, entries, projectLocal = false) {
      return h('section', { class: 'panel-card stack' }, h('h3', {}, title),
        ['rules', 'skills'].map(kind => {
          const files = entries[kind];
          return [h('h4', {}, (kind === 'rules' ? 'Rules' : 'Skills') + ' · ' + files.length),
            files.length ? h('ul', { class: 'file-list' }, files.map(item => h('li', { class: 'row' },
              h('code', {}, projectLocal
                ? kind === 'rules' ? '.agents/rules/' + item.name : '.agents/skills/' + item.name + '/SKILL.md'
                : item.key),
              item.overlap ? h('span', { class: 'badge merge-overlap' }, 'Trùng tên · Đã gộp cả 2') : null)))
              : muted('Chưa có tệp.')];
        }));
    }

    let current;
    function render(data) {
      current = data.inheritGlobalCore;
      inheritance.control.checked = current;
      const hasOverlap = data.overlapRules.length || data.overlapSkills.length;
      content.replaceChildren(
        h('ul', { class: 'file-list' },
          h('li', {}, data.hasAgentsMd ? 'AGENTS.md · Đã phát hiện' : 'AGENTS.md · Chưa tìm thấy'),
          h('li', {}, data.hasClaudeMd ? 'CLAUDE.md · Đã phát hiện' : 'CLAUDE.md · Chưa tìm thấy')),
        muted('Các tệp dự án được giữ nguyên. Khi nội dung xung đột, ưu tiên luật nghiệp vụ dự án.'),
        hasOverlap ? h('p', { class: 'merge-overlap' }, 'Có mục trùng tên. Danh sách đã gộp giữ cả hai nguồn.') : null,
        h('div', { class: 'merge-columns' }, group('Harness Global Core', data.globalCore),
          group('Project-Local', data.projectLocal, true)),
        group('Danh sách đã gộp', data.merged));
    }
    inheritance.control.addEventListener('change', async () => {
      const inheritGlobalCore = inheritance.control.checked;
      inheritance.control.disabled = true;
      status.textContent = '';
      try {
        render(await request('/api/project/rules-and-skills/inheritance', { projectPath, inheritGlobalCore }, signal));
      } catch (error) {
        inheritance.control.checked = current;
        if (!signal.aborted) status.textContent = error.message;
      } finally {
        inheritance.control.disabled = false;
      }
    });
    void request(endpoint('/api/project/rules-and-skills/merged', { projectPath }), undefined, signal)
      .then(data => {
        render(data);
        inheritance.control.disabled = false;
      }).catch(error => {
        if (!signal.aborted) content.replaceChildren(h('p', { class: 'error', role: 'status' }, error.message));
      });
  }

  function drawRemoteWeb(body, signal) {
    const remote = toggleSwitch('Remote Access (Tailscale / LAN)', 'remote-web-access');
    const status = h('p', { role: 'status', class: 'muted' }, 'Đang đọc trạng thái…');
    const info = h('div', { class: 'stack', ...testId('remote-web-info') });
    body.append(h('section', { class: 'stack panel-card' }, h('h3', {}, 'Truy cập từ điện thoại'),
      remote.label, status, info));

    let enabled = false;
    function render(data) {
      enabled = remote.control.checked = data.enabled;
      status.textContent = enabled ? 'Remote Access đang bật.' : 'Remote Access đang tắt.';
      info.replaceChildren();
      if (!enabled) return;
      if (data.preferredUrl) {
        const url = h('input', { class: 'remote-url', value: data.preferredUrl,
          readonly: true, 'aria-label': 'URL truy cập', ...testId('remote-preferred-url') });
        const copyFeedback = h('p', { class: 'muted', role: 'status' });
        const copy = button('Copy URL', async () => {
          try {
            if (navigator.clipboard) {
              await navigator.clipboard.writeText(url.value);
            } else {
              url.select();
              if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
            }
            copyFeedback.textContent = 'Đã sao chép URL.';
          } catch {
            url.select();
            copyFeedback.textContent = 'Hãy sao chép URL đang được chọn.';
          }
        });
        info.append(h('h4', {}, 'URL truy cập'), row(url, copy), copyFeedback);
      }
      if (!data.preferredUrl || data.preferredUrl === data.localUrl) {
        info.append(muted('Chưa tìm thấy địa chỉ Tailscale hoặc LAN. Kiểm tra kết nối mạng của máy chủ.'));
      }
      for (const [label, urls] of [['Tailscale', data.tailscaleUrls], ['LAN', data.lanUrls]]) {
        if (urls.length) info.append(h('h4', {}, label),
          h('ul', { class: 'file-list' }, urls.map(url => h('li', {}, h('code', {}, url)))));
      }
      if (data.qrSvg) info.append(qrGraphic(data.qrSvg));
      const instructions = data.pwaInstructions;
      const steps = Array.isArray(instructions) ? instructions
        : String(instructions ?? '').split(/,\s+(?=quét mã QR)|\.\s+(?=Khi đã vào Harness)/);
      info.append(h('h4', {}, 'Thêm vào màn hình chính'),
        h('ol', { class: 'remote-steps' }, (steps.length === 3 ? steps : [
          'Kết nối điện thoại với Tailscale hoặc mạng LAN tin cậy.',
          'Mở URL hoặc quét mã QR, rồi đăng nhập bằng khóa Owner.',
          'Mở menu trình duyệt và chọn “Thêm vào màn hình chính”.',
        ]).map(step => h('li', {}, step))),
        steps.length !== 3 && typeof instructions === 'string' ? muted(instructions) : null);
    }
    remote.control.addEventListener('change', async () => {
      remote.control.disabled = true;
      try {
        render(await request('/api/remote/web-access', { enabled: remote.control.checked }, signal));
      } catch (error) {
        remote.control.checked = enabled;
        if (!signal.aborted) status.textContent = error.message;
      } finally {
        remote.control.disabled = false;
      }
    });
    void request('/api/remote/web-access', undefined, signal).then(data => {
      render(data);
      remote.control.disabled = false;
    }).catch(error => { if (!signal.aborted) status.textContent = error.message; });
  }

  function recordVoice(transcript, signal) {
    const unsupported = 'Trình duyệt chưa hỗ trợ nhận giọng nói. Bạn vẫn có thể nhập hoặc dán bản chép lời.';
    const hint = h('p', { class: 'muted', role: 'status' },
      window.SpeechRecognition || window.webkitSpeechRecognition ? '' : unsupported);
    let recognition;
    const mic = button('🎙 Nói tiếng Việt', () => {
      const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!Recognition) {
        hint.textContent = unsupported;
        return;
      }
      try {
        recognition = new Recognition();
        recognition.lang = 'vi-VN';
        recognition.onresult = event => {
          if (signal.aborted) return;
          const text = [...event.results].map(result => result[0].transcript).join(' ').trim();
          transcript.value = [transcript.value.trim(), text].filter(Boolean).join(' ');
          hint.textContent = 'Kiểm tra bản chép lời trước khi tạo bản nháp.';
        };
        recognition.onerror = () => {
          if (!signal.aborted) hint.textContent = 'Không nhận được giọng nói. Kiểm tra quyền mic hoặc nhập bản chép lời.';
        };
        recognition.onend = () => {
          recognition = null;
          mic.disabled = false;
          if (hint.textContent === 'Đang nghe tiếng Việt…') hint.textContent = 'Đã dừng nghe. Bạn có thể thử lại.';
        };
        recognition.start();
        mic.disabled = true;
        hint.textContent = 'Đang nghe tiếng Việt…';
      } catch {
        recognition = null;
        hint.textContent = 'Không mở được mic. Kiểm tra quyền mic hoặc nhập bản chép lời.';
      }
    }, testId('voice-recognition'));
    signal.addEventListener('abort', () => recognition?.abort(), { once: true });
    return [mic, hint];
  }

  function drawRemote(body) {
    const signal = panelLifetime.signal;
    drawRemoteWeb(body, signal);
    const bridgeStatus = h('p', { class: 'muted', role: 'status' }, 'Đang đọc trạng thái bridge…');
    const awakeStatus = h('p', { class: 'muted', role: 'status' }, 'Đang đọc trạng thái SmartKeepAwake…');
    const instance = h('input', { placeholder: 'AgentHarness', maxlength: 64, spellcheck: 'false',
      ...testId('remote-instance-name') });
    function showBridge(data) {
      bridgeStatus.textContent = data.cliVerified
        ? [data.daemonStatus, data.instanceName].filter(Boolean).join(' · ')
        : 'Chưa xác minh được trạng thái bridge.';
    }
    function controls(route, status, startLabel, stopLabel, id, payload, onSuccess) {
      const actions = row();
      for (const [action, label] of [['start', startLabel], ['stop', stopLabel]]) {
        actions.append(button(label, async () => {
          for (const item of actions.children) item.disabled = true;
          try {
            onSuccess(await request(route, payload(action), signal), action);
          } catch (error) {
            if (!signal.aborted) status.textContent = error.message;
          } finally {
            for (const item of actions.children) item.disabled = false;
          }
        }, { disabled: true, ...testId(id + '-' + action) }));
      }
      return actions;
    }
    const bridgeActions = controls('/api/remote/control', bridgeStatus,
      'Bật Remote Bridge', 'Tắt Remote Bridge', 'remote-bridge', action => ({
        action, ...(action === 'start' && instance.value.trim() ? { instanceName: instance.value.trim() } : {}),
      }), result => showBridge(result.status));
    const awakeActions = controls('/api/remote/keep-awake', awakeStatus,
      'Bật SmartKeepAwake', 'Tắt SmartKeepAwake', 'keep-awake', action => ({ action }),
      (_result, action) => { awakeStatus.textContent = action === 'start' ? 'Đã yêu cầu bật.' : 'Đã yêu cầu tắt.'; });
    body.append(h('section', { class: 'panel-card stack' }, h('h3', {}, 'SmartKeepAwake'),
      awakeStatus, awakeActions), h('section', { class: 'panel-card stack' }, h('h3', {}, 'agy remote-control'),
      bridgeStatus, field('Tên phiên (tùy chọn)', instance), bridgeActions));
    const queue = h('section', { class: 'stack' });
    const transcript = h('textarea', { name: 'transcriptText', required: true, minlength: '3',
      placeholder: 'Nhập bản chép lời tiếng Việt…', rows: '3' });
    body.append(h('h3', {}, 'Voice-to-Ticket tiếng Việt'),
      submit('Tạo bản nháp', async ({ transcriptText }) => {
        const result = await request('/api/tickets/voice-draft', {
          clientRequestId: clientRequestId(), transcriptText, locale: 'vi-VN', projectPath: project?.projectPath ?? null,
        }, signal);
        cacheTask(result.task);
        drawHistory();
        transcript.value = '';
        await loadQueue();
      }, [field('Bản chép lời', transcript), recordVoice(transcript, signal)]), queue);

    async function loadQueue() {
      const data = await request('/api/remote/pending-approvals', undefined, signal);
      if (!body.isConnected) return;
      queue.replaceChildren(muted('Yêu cầu chờ duyệt · ' + data.totalPendingCount),
        ...tasksForProject(data.draftVoiceTickets).map(task => {
          const error = h('p', { class: 'error', role: 'status' });
          const actions = row();
          for (const [label, url] of [['Xác nhận', '/api/tickets/confirm-draft'], ['Hủy nháp', '/api/tickets/discard-draft']]) {
            actions.append(button(label, async () => {
              for (const item of actions.children) item.disabled = true;
              try {
                const result = await request(url, { taskId: taskId(task) }, signal);
                cacheTask(result.task);
                drawHistory();
                await loadQueue();
              } catch (failure) {
                error.textContent = failure.message;
              } finally {
                for (const item of actions.children) item.disabled = false;
              }
            }));
          }
          return h('article', { class: 'panel-card stack' }, h('h4', {}, task.title), h('p', {}, task.prompt), actions, error);
        }));
    }

    void request('/api/remote/status', undefined, signal).then(data => {
      showBridge(data);
      awakeStatus.textContent = data.keepAwake?.active ? 'Đang hoạt động' : 'Standby';
    }).catch(error => {
      if (!signal.aborted) bridgeStatus.textContent = awakeStatus.textContent = error.message;
    }).finally(() => {
      for (const button of [...bridgeActions.children, ...awakeActions.children]) button.disabled = false;
    });
    ui.refreshVoiceQueue = () => { void loadQueue().catch(error => {
      if (!signal.aborted) queue.replaceChildren(h('p', { class: 'error', role: 'status' }, error.message));
    }); };
    ui.refreshVoiceQueue();
  }

  function drawRouting(body) {
    const target = workspace;
    const presetId = target.routing?.presetId ?? policy.defaultPreset;
    const roles = target.routing?.roles ?? policy.presets[presetId]?.roles ?? {};
    const presets = [...options(policy.presets).map(([id, item]) => [id, item.label]), ['custom', 'Custom']];
    function applyRouting(nextPreset, nextRoles) {
      target.routing = { presetId: nextPreset, roles: nextRoles };
      const orchestrator = nextRoles.ORCHESTRATOR;
      if (orchestrator?.model) {
        target.model = orchestrator.model;
        target.effort = orchestrator.effort;
      }
      drawRouting(body);
      drawComposer();
    }
    const presetSelect = select('Preset', presets, presetId, event => {
      const next = event.target.value;
      applyRouting(next, policy.presets[next]?.roles ?? roles);
      body.querySelector('[data-testid="preset-selector"]')?.focus();
    }, testId('preset-selector'));
    const records = ROLES.map(role => {
      const key = role.toUpperCase();
      const slot = roles[key] ?? {};
      const models = slot.provider ? modelsFor(key, slot.provider, slot.model) : [];
      const providerChoices = PROVIDERS.filter(([id]) =>
        id === slot.provider || modelsFor(key, id).some(model => !model.ownerLocked));
      function change(next, label) {
        applyRouting('custom', { ...roles, [key]: next });
        body.querySelector('[aria-label="' + label + '"]')?.focus();
      }
      const provider = select(role + ' Provider', [['', 'Chưa gán'], ...providerChoices], slot.provider ?? '', event => {
        const next = event.target.value;
        const model = next ? modelsFor(key, next).find(candidate => !candidate.ownerLocked) : null;
        change(next ? { provider: next, model: model?.id ?? '', effort: slot.effort ?? 'high' } : {}, role + ' Provider');
      });
      const model = select(role + ' Model', [['', 'Chưa gán'], ...modelChoices(models)], slot.model ?? '',
        event => change({ ...slot, model: event.target.value }, role + ' Model'), {
          disabled: !slot.provider, ...testId('routing-model-' + key),
        });
      const effort = select(role + ' Effort', EFFORTS, slot.effort ?? 'high',
        event => change({ ...slot, effort: event.target.value }, role + ' Effort'), { disabled: !slot.provider });
      return [h('strong', { 'data-role': key }, role), provider, model, effort];
    });
    body.replaceChildren(field('Preset', presetSelect), table(['Vai', 'Provider', 'Model', 'Effort'], records),
      muted('Cấu hình trong phiên giao diện. Assignment Grant vẫn được duyệt riêng.'));
  }

  function drawAddAccount(body) {
    const projectId = policy.projectId;
    if (!projectId) return;
    const target = accountPool;
    const fromUsage = panelOpener?.dataset.testid === 'btn-usage-add-account';
    const providerChoices = options(policy.providers).map(([id, item]) =>
      [id, item.displayName ?? PROVIDERS.find(([known]) => known === id)?.[1] ?? id]);
    const provider = select('Provider', providerChoices, 'codex', () => {
      fastField.hidden = provider.value !== 'codex';
    }, { name: 'provider' });
    const fastField = field('⚡ Fast 1.5x', select('Fast Mode', FAST_MODES, 'auto_promo', () => {}, { name: 'fastMode' }));
    const authDir = h('input', { name: 'authDir', spellcheck: 'false',
      placeholder: 'Để trống để tự tạo trong <dataDir>/profiles/' });
    body.append(submit('Thêm tài khoản', async fields => {
      const directory = fields.authDir.trim();
      const result = await request('/api/account-profiles', {
        projectId, profileId: fields.profileId.trim(), provider: fields.provider,
        ...(directory ? { authDir: directory } : { autoCreateAuthDir: true }),
        workspaceType: fields.workspaceType,
        fastMode: fields.provider === 'codex' ? fields.fastMode : 'off',
      });
      if (accountPool !== target) return;
      cacheProfile(result.profile);
      drawAccounts();
      if (!body.isConnected) return;
      if (fromUsage) {
        openPanel('usage', ui.accountsNav);
      } else {
        closePanel(false);
        (ui.mobileButton.offsetWidth ? ui.mobileButton :
          ui.accounts.querySelector('[data-testid="btn-add-account"]'))?.focus();
      }
    }, [
      field('Tên profile', h('input', { name: 'profileId', required: true, maxlength: '80', pattern: '[A-Za-z0-9][A-Za-z0-9_\\-]*' })),
      field('Provider', provider),
      folderField('Thư mục xác thực (tùy chọn)', 'Chọn thư mục...', authDir, 'browse-auth-dir'),
      field('Workspace', select('Workspace', [['BUSINESS', 'BUSINESS'], ['PERSONAL', 'PERSONAL']], 'BUSINESS', () => {},
        { name: 'workspaceType' })),
      fastField,
    ], testId('form-add-account')));
  }

  function drawAudit(body) {
    const signal = panelLifetime.signal;
    const doctor = h('section', { class: 'stack panel-card', ...testId('startup-doctor') },
      h('h3', {}, 'Startup Doctor'));
    const diagnostics = h('div', { class: 'stack' }, muted('Đang đọc chẩn đoán…'));
    doctor.append(diagnostics);
    const log = h('div', { class: 'stack' });
    body.append(doctor, h('h3', {}, 'Audit log'), log);
    void request('/api/startup/doctor', undefined, signal).then(data => {
      diagnostics.replaceChildren(h('p', {}, 'Stack · ' + data.stack),
        table(['Công cụ', 'Trạng thái', 'Phiên bản'],
          data.tools.map(tool => [tool.name, tool.status, tool.version ?? '—'])),
        ...data.guidance.map(item => h('p', { class: 'muted' }, item.message)));
    }).catch(error => {
      if (!signal.aborted) diagnostics.replaceChildren(h('p', { class: 'error', role: 'status' }, error.message));
    });
    void request('/api/audit', undefined, signal).then(data => {
      const events = (data.auditEvents ?? []).slice(-50).reverse();
      log.replaceChildren(events.length ? table(['Thời điểm', 'Vai', 'Sự kiện'],
        events.map(event => [event.createdAt, event.actorId, event.action])) : muted('Chưa có sự kiện.'));
    }).catch(error => { if (!signal.aborted) log.replaceChildren(muted(error.message)); });
  }

  renderLogin();
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('app');
  if (root) mount(root);
}

